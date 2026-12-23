import { Process, Processor } from '@nestjs/bull';
import { Logger } from '@nestjs/common';
import type { Job } from 'bull';
import { Decimal } from '@prisma/client/runtime/client';
import { PrismaService } from '../../database/prisma.service';
import { CsvParserService, ParsedRecord } from '../../common/services/csv-parser.service';
import { AttendanceValidatorService } from '../../common/services/attendance-validator.service';
import { AttendanceUploadEventsService } from '../../attendance/attendance-upload-events.service';
import {
    getAppTimezone,
    getAttendanceField,
    normalizeAttendanceCell,
    parseAttendanceDate,
    parseAttendanceTimeOrDateTime,
} from '../../common/utils/attendance-upload.util';
import {
    calculateAttendanceMetricsWithPolicy,
    evaluateCheckInAgainstPolicy,
    findHolidayForUtcDate,
    isWeeklyOffForPolicy,
    resolvePostMidnightCheckOut,
} from '../../common/utils/attendance-policy.util';
import * as fs from 'fs';
import * as path from 'path';
import { createInterface } from 'readline';

export interface UploadProgress {
    totalRecords: number;
    processedRecords: number;
    successRecords: number;
    failedRecords: number;
    skippedRecords: number;
    recsPerSec?: number;
    memoryUsageMB?: number;
    errors: Array<{
        row: number;
        field?: string;
        employeeId?: string;
        date?: string;
        reason: string;
        data?: any;
    }>;
}

interface ImportLookupContext {
    employeeByCodeMap: Map<string, {
        id: string;
        employeeId: string;
        joiningDate: Date | null;
        workingHoursPolicyId: string | null;
    }>;
    activeHolidays: any[];
    policyMap: Map<string, any>;
    assignmentsByEmpMap: Map<string, any[]>;
    timeZone: string;
    userId: string;
}

@Processor('attendance-upload')
export class AttendanceUploadProcessor {
    private readonly logger = new Logger(AttendanceUploadProcessor.name);

    constructor(
        private readonly csvParser: CsvParserService,
        private readonly validator: AttendanceValidatorService,
        private readonly eventsService: AttendanceUploadEventsService,
    ) { }

    @Process()
    async handleUpload(job: Job<any>): Promise<void> {
        let { uploadId, filename, userId, tenantId, tenantDbUrl, mode } = job.data;
        mode = mode || 'import';

        this.logger.log(`[Job ${job.id}] ${mode.toUpperCase()} phase started for ${filename} (Upload ID: ${uploadId})`);

        const prisma = new PrismaService({ tenantId, tenantDbUrl } as any);

        const ext = filename.split('.').pop();
        const filePath = path.join(process.cwd(), 'uploads', 'bulk', `upload-${uploadId}.${ext}`);
        const errorFilePath = path.join(process.cwd(), 'uploads', 'bulk', `errors-${uploadId}.jsonl`);

        try {
            if (!fs.existsSync(filePath)) {
                this.logger.error(`[Job ${job.id}] File not found on disk: ${filePath}`);
                throw new Error(`Upload file not found on disk at ${filePath}`);
            }

            await prisma.bulkUpload.update({
                where: { id: uploadId },
                data: { status: mode === 'validate' ? 'validating' : 'processing' },
            });

            this.eventsService.emit({
                uploadId,
                type: 'status',
                data: {
                    status: mode === 'validate' ? 'validating' : 'processing',
                    message: mode === 'validate' ? 'Reading file...' : 'Starting Import...',
                    progress: 1,
                }
            });

            const progress: UploadProgress = {
                totalRecords: 0,
                processedRecords: 0,
                successRecords: 0,
                failedRecords: 0,
                skippedRecords: 0,
                errors: [],
            };

            let totalRecordsCount = 0;
            let lastEmitTime = Date.now();

            if (mode === 'import') {
                const uploadRecord = await prisma.bulkUpload.findUnique({
                    where: { id: uploadId },
                    select: { errors: true, totalRecords: true }
                });

                const invalidRows = await this.loadInvalidRowSet(errorFilePath, uploadRecord?.errors);
                const totalToBeProcessed = Math.max(0, (uploadRecord?.totalRecords || 0) - invalidRows.size);

                progress.totalRecords = uploadRecord?.totalRecords || 0;
                progress.failedRecords = invalidRows.size;
                progress.successRecords = 0;

                const lookupContext = await this.buildImportContext(prisma, userId || 'system');

                const startTime = Date.now();
                let importBatch: ParsedRecord[] = [];

                const emitProgress = async (force = false) => {
                    const now = Date.now();
                    if (!force && now - lastEmitTime <= 200) return;
                    lastEmitTime = now;
                    const elapsedSec = Math.max(0.1, (now - startTime) / 1000);
                    const recsPerSec = Math.round(progress.processedRecords / elapsedSec);
                    const currentProgress = totalToBeProcessed > 0
                        ? Math.min(99, Math.round((progress.processedRecords / totalToBeProcessed) * 100))
                        : 99;

                    await job.progress(currentProgress);
                    this.eventsService.emit({
                        uploadId,
                        type: 'progress',
                        data: {
                            progress: currentProgress,
                            processedRecords: progress.processedRecords,
                            successRecords: progress.successRecords,
                            failedRecords: progress.failedRecords,
                            recsPerSec,
                            status: 'processing'
                        }
                    });
                };

                await this.csvParser.parseFileFromPath(filePath, filename, async (record) => {
                    totalRecordsCount++;
                    if (invalidRows.has(record.row)) return;

                    importBatch.push(record);

                    if (importBatch.length >= 500) {
                        await this.processBatch(importBatch, progress, errorFilePath, prisma, lookupContext);
                        importBatch = [];
                        await new Promise(resolve => setImmediate(resolve));
                        await emitProgress();
                    }
                });

                if (importBatch.length > 0) {
                    await this.processBatch(importBatch, progress, errorFilePath, prisma, lookupContext);
                    await emitProgress(true);
                }

                if (progress.totalRecords === 0 && totalRecordsCount > 0) {
                    progress.totalRecords = totalRecordsCount;
                }
            } else {
                // Validation Mode
                this.eventsService.emit({ uploadId, type: 'status', data: { message: 'Streaming validation scan...' } });

                let validationBatch: ParsedRecord[] = [];
                const previewErrors: any[] = [];
                const invalidRowSet = new Set<number>();
                const seenKeys = new Map<string, number>();

                const errorDir = path.dirname(errorFilePath);
                if (!fs.existsSync(errorDir)) {
                    fs.mkdirSync(errorDir, { recursive: true });
                }
                const errorStream = fs.createWriteStream(errorFilePath, { flags: 'w' });

                const validateBatchChunk = (batch: ParsedRecord[]) => {
                    const batchErrors = this.validator.validateRecords(batch);
                    const dupErrors = this.validator.checkInternalDuplicates(batch, seenKeys);
                    const allBatchErrors = [...batchErrors, ...dupErrors];

                    for (const err of allBatchErrors) {
                        invalidRowSet.add(err.row);
                        errorStream.write(JSON.stringify(err) + '\n');
                        if (previewErrors.length < 50) previewErrors.push(err);
                    }
                };

                await this.csvParser.parseFileFromPath(filePath, filename, async (record) => {
                    totalRecordsCount++;
                    validationBatch.push(record);

                    if (validationBatch.length >= 1000) {
                        validateBatchChunk(validationBatch);
                        validationBatch = [];

                        const now = Date.now();
                        if (now - lastEmitTime > 500) {
                            lastEmitTime = now;
                            this.eventsService.emit({
                                uploadId,
                                type: 'status',
                                data: {
                                    message: `Validating... (${totalRecordsCount} rows checked)`,
                                    progress: 50,
                                }
                            });
                        }
                    }
                });

                if (validationBatch.length > 0) {
                    validateBatchChunk(validationBatch);
                }

                await new Promise<void>((resolve, reject) => {
                    errorStream.on('error', reject);
                    errorStream.end(() => resolve());
                });

                const totalInvalidRows = invalidRowSet.size;
                const totalValidRows = totalRecordsCount - totalInvalidRows;

                await prisma.bulkUpload.update({
                    where: { id: uploadId },
                    data: {
                        status: 'validated',
                        totalRecords: totalRecordsCount,
                        failedRecords: totalInvalidRows,
                        successRecords: totalValidRows,
                        errors: previewErrors as any,
                        message: `Validation complete: ${totalValidRows} valid, ${totalInvalidRows} invalid rows.`,
                        completedAt: new Date(),
                    },
                });

                await job.progress(100);
                this.eventsService.emit({
                    uploadId,
                    type: 'completed',
                    data: {
                        status: 'validated',
                        progress: 100,
                        totalRecords: totalRecordsCount,
                        successRecords: totalValidRows,
                        failedRecords: totalInvalidRows,
                        errors: previewErrors
                    }
                });
                return;
            }

            const existingPreviewErrors = await this.loadPreviewErrors(errorFilePath, 50);

            await prisma.bulkUpload.update({
                where: { id: uploadId },
                data: {
                    status: 'completed',
                    message: `Import completed: ${progress.successRecords} attendance records processed, ${progress.failedRecords} failed.`,
                    totalRecords: progress.totalRecords,
                    successRecords: progress.successRecords,
                    failedRecords: progress.failedRecords,
                    processedRecords: progress.processedRecords,
                    errors: existingPreviewErrors as any,
                    completedAt: new Date(),
                },
            });

            await job.progress(100);
            this.eventsService.emit({
                uploadId,
                type: 'completed',
                data: {
                    status: 'completed',
                    progress: 100,
                    successRecords: progress.successRecords,
                    failedRecords: progress.failedRecords,
                    processedRecords: progress.processedRecords,
                    totalRecords: progress.totalRecords,
                    errors: existingPreviewErrors,
                    message: `Import completed: ${progress.successRecords} added/updated, ${progress.failedRecords} failed.`,
                }
            });

        } catch (error) {
            this.logger.error(`[Job ${job.id}] Failed: ${error.message}`, error.stack);

            await prisma.bulkUpload.update({
                where: { id: uploadId },
                data: {
                    status: 'failed',
                    message: `Critical Error: ${error.message}`,
                    completedAt: new Date(),
                },
            }).catch(() => undefined);

            this.eventsService.emit({
                uploadId,
                type: 'failed',
                data: { status: 'failed', message: error.message }
            });

            throw error;
        } finally {
            await prisma.$disconnect().catch(() => undefined);
        }
    }

    private async loadInvalidRowSet(errorFilePath: string, fallbackErrors: any): Promise<Set<number>> {
        const invalidRows = new Set<number>();
        if (fs.existsSync(errorFilePath)) {
            const rl = createInterface({ input: fs.createReadStream(errorFilePath), crlfDelay: Infinity });
            for await (const line of rl) {
                if (!line.trim()) continue;
                try {
                    const parsed = JSON.parse(line);
                    if (typeof parsed?.row === 'number') {
                        invalidRows.add(parsed.row);
                    }
                } catch {
                    // ignore malformed error line
                }
            }
            return invalidRows;
        }

        const list = Array.isArray(fallbackErrors) ? fallbackErrors : [];
        for (const e of list) {
            if (typeof e?.row === 'number') invalidRows.add(e.row);
        }
        return invalidRows;
    }

    private async loadPreviewErrors(errorFilePath: string, limit = 50): Promise<any[]> {
        if (!fs.existsSync(errorFilePath)) return [];
        const preview: any[] = [];
        const rl = createInterface({ input: fs.createReadStream(errorFilePath), crlfDelay: Infinity });
        for await (const line of rl) {
            if (!line.trim()) continue;
            try {
                preview.push(JSON.parse(line));
                if (preview.length >= limit) break;
            } catch {
                // ignore malformed error line
            }
        }
        return preview;
    }

    private async buildImportContext(prisma: PrismaService, userId: string): Promise<ImportLookupContext> {
        const [allEmps, activeHolidays, allPolicies, allAssignments] = await Promise.all([
            prisma.employee.findMany({
                select: {
                    id: true,
                    employeeId: true,
                    joiningDate: true,
                    workingHoursPolicyId: true,
                },
            }),
            prisma.holiday.findMany({
                where: { status: 'active' },
            }),
            prisma.workingHoursPolicy.findMany(),
            prisma.workingHoursPolicyAssignment.findMany({
                orderBy: { createdAt: 'desc' },
            }),
        ]);

        const employeeByCodeMap = new Map<string, {
            id: string;
            employeeId: string;
            joiningDate: Date | null;
            workingHoursPolicyId: string | null;
        }>();
        for (const emp of allEmps) {
            const code = String(emp.employeeId).trim();
            employeeByCodeMap.set(code, emp);
            employeeByCodeMap.set(code.toLowerCase(), emp);
        }

        const policyMap = new Map<string, any>(allPolicies.map((p) => [p.id, p]));

        const assignmentsByEmpMap = new Map<string, any[]>();
        for (const assignment of allAssignments) {
            const list = assignmentsByEmpMap.get(assignment.employeeId) || [];
            list.push(assignment);
            assignmentsByEmpMap.set(assignment.employeeId, list);
        }

        return {
            employeeByCodeMap,
            activeHolidays,
            policyMap,
            assignmentsByEmpMap,
            timeZone: getAppTimezone(),
            userId,
        };
    }

    private resolvePolicyForDate(
        employee: { id: string; workingHoursPolicyId: string | null },
        date: Date,
        ctx: ImportLookupContext,
    ): any | null {
        const assignments = ctx.assignmentsByEmpMap.get(employee.id) || [];
        const dateStart = new Date(date);
        dateStart.setHours(0, 0, 0, 0);
        const dateEnd = new Date(date);
        dateEnd.setHours(23, 59, 59, 999);

        const matchingAssignment = assignments.find((a) => {
            const start = new Date(a.startDate);
            const end = new Date(a.endDate);
            return start <= dateEnd && end >= dateStart;
        });

        if (matchingAssignment?.workingHoursPolicyId) {
            const assigned = ctx.policyMap.get(matchingAssignment.workingHoursPolicyId);
            if (assigned) return assigned;
        }

        if (employee.workingHoursPolicyId) {
            return ctx.policyMap.get(employee.workingHoursPolicyId) || null;
        }

        return null;
    }

    private async processBatch(
        batch: ParsedRecord[],
        progress: UploadProgress,
        errorFilePath: string,
        prisma: PrismaService,
        ctx: ImportLookupContext,
    ): Promise<void> {
        for (const record of batch) {
            const data = record.data;
            const empIdRaw = getAttendanceField(data, [
                'employeeId',
                'employeeID',
                'Employee ID',
                'EmployeeID',
                'employee_id',
                'ID',
                'id',
            ]);
            const empIdString = normalizeAttendanceCell(empIdRaw) || '';
            const rawDate = getAttendanceField(data, ['date', 'Date', 'DATE']);
            let formattedDateStr = normalizeAttendanceCell(rawDate) || '';

            try {
                if (!empIdString) {
                    throw new Error('Employee ID is required.');
                }

                const employee =
                    ctx.employeeByCodeMap.get(empIdString) ||
                    ctx.employeeByCodeMap.get(empIdString.toLowerCase());

                if (!employee) {
                    throw new Error(`Employee with ID ${empIdString} not found in database.`);
                }

                const date = parseAttendanceDate(rawDate);
                if (!date) {
                    throw new Error(`Invalid date format: ${rawDate}`);
                }
                const dateStr = date.toISOString().split('T')[0];
                formattedDateStr = dateStr;

                // Joining date guard
                if (employee.joiningDate) {
                    const jd = new Date(employee.joiningDate);
                    const joiningDateStr = `${jd.getUTCFullYear()}-${String(jd.getUTCMonth() + 1).padStart(2, '0')}-${String(jd.getUTCDate()).padStart(2, '0')}`;
                    if (dateStr < joiningDateStr) {
                        throw new Error(`Date ${dateStr} is before employee joining date (${joiningDateStr}).`);
                    }
                }

                const rawCheckIn = getAttendanceField(data, [
                    'checkIn',
                    'Check In',
                    'CheckIn',
                    'CLOCK_IN',
                    'Clock In',
                    'clock_in',
                ]);
                const parsedCheckIn = parseAttendanceTimeOrDateTime(rawCheckIn, date, ctx.timeZone);
                if (!parsedCheckIn) {
                    throw new Error(`Invalid Check In time format: ${rawCheckIn}`);
                }
                const checkIn = parsedCheckIn.date;

                const rawCheckOut = getAttendanceField(data, [
                    'checkOut',
                    'Check Out',
                    'CheckOut',
                    'CLOCK_OUT',
                    'Clock Out',
                    'clock_out',
                ]);
                const parsedCheckOut = parseAttendanceTimeOrDateTime(rawCheckOut, date, ctx.timeZone);
                if (!parsedCheckOut) {
                    throw new Error(`Invalid Check Out time format: ${rawCheckOut}`);
                }
                const checkOut = resolvePostMidnightCheckOut(
                    checkIn,
                    parsedCheckOut.date,
                    ctx.timeZone,
                );

                const notes = normalizeAttendanceCell(getAttendanceField(data, ['notes', 'Notes']));
                const location = normalizeAttendanceCell(getAttendanceField(data, ['location', 'Location']));
                const rawIsRemote = normalizeAttendanceCell(getAttendanceField(data, ['isRemote', 'IsRemote', 'is_remote']));
                const isRemote = rawIsRemote ? ['true', 'yes', '1'].includes(rawIsRemote.toLowerCase()) : false;

                const rawLat = normalizeAttendanceCell(getAttendanceField(data, ['latitude', 'Latitude']));
                const rawLng = normalizeAttendanceCell(getAttendanceField(data, ['longitude', 'Longitude']));
                const latitude = rawLat && !isNaN(Number(rawLat)) ? new Decimal(Number(rawLat)) : null;
                const longitude = rawLng && !isNaN(Number(rawLng)) ? new Decimal(Number(rawLng)) : null;

                const policy = this.resolvePolicyForDate(employee, date, ctx);
                const holiday = findHolidayForUtcDate(ctx.activeHolidays, date);
                const isWeeklyOff = isWeeklyOffForPolicy(policy, date);
                const isOnHolidayOrOff = !!holiday || isWeeklyOff;

                let status = normalizeAttendanceCell(getAttendanceField(data, ['status', 'Status']))?.toLowerCase() || 'present';
                let workingHours: Decimal | null = null;
                let overtimeHours: Decimal | null = null;
                let lateMinutes: number | null = null;
                let earlyLeaveMinutes: number | null = null;
                let breakDuration: number | null = null;

                if (checkIn && checkOut) {
                    const calculated = calculateAttendanceMetricsWithPolicy(
                        policy,
                        date,
                        checkIn,
                        checkOut,
                        ctx.timeZone,
                    );
                    workingHours = calculated.workingHours;
                    lateMinutes = calculated.lateMinutes;
                    earlyLeaveMinutes = calculated.earlyLeaveMinutes;
                    breakDuration = calculated.breakDuration;

                    if (isOnHolidayOrOff) {
                        overtimeHours =
                            policy?.gazzetedOvertimeRate && Number(policy.gazzetedOvertimeRate) > 0
                                ? workingHours
                                : new Decimal(0);
                        status = 'present';
                    } else {
                        overtimeHours = calculated.overtimeHours;
                        if (calculated.isHalfDayArrival && (status === 'present' || status === 'late')) {
                            status = 'half-day';
                        }
                    }
                } else if (checkIn && !isOnHolidayOrOff && policy) {
                    const evaluated = evaluateCheckInAgainstPolicy(
                        policy,
                        date,
                        checkIn,
                        ctx.timeZone,
                    );
                    lateMinutes = evaluated.lateMinutes;
                    if (evaluated.isHalfDayArrival && (status === 'present' || status === 'late')) {
                        status = 'half-day';
                    }
                }

                const commonFields = {
                    checkIn,
                    checkOut,
                    status,
                    isRemote,
                    location,
                    latitude,
                    longitude,
                    workingHours,
                    overtimeHours,
                    lateMinutes,
                    earlyLeaveMinutes,
                    breakDuration,
                    notes,
                };

                await prisma.attendance.upsert({
                    where: {
                        employeeId_date: {
                            employeeId: employee.id,
                            date,
                        },
                    },
                    update: {
                        ...commonFields,
                        updatedById: ctx.userId,
                    },
                    create: {
                        employeeId: employee.id,
                        date,
                        ...commonFields,
                        createdById: ctx.userId,
                    },
                });

                progress.successRecords++;
            } catch (error) {
                this.logger.warn(`Failed row ${record.row}: ${error.message}`);
                progress.failedRecords++;
                const errObj = {
                    row: record.row,
                    field: 'System',
                    reason: error.message,
                    employeeId: empIdString || undefined,
                    date: formattedDateStr || undefined,
                };
                if (progress.errors.length < 50) {
                    progress.errors.push({ ...errObj, data: record.data });
                }

                fs.mkdirSync(path.dirname(errorFilePath), { recursive: true });
                fs.appendFileSync(errorFilePath, JSON.stringify(errObj) + '\n');
            }
            progress.processedRecords++;
        }
    }
}
