import { Process, Processor } from '@nestjs/bull';
import { Logger } from '@nestjs/common';
import type { Job } from 'bull';
import { PrismaService } from '../../database/prisma.service';
import { CsvParserService, ParsedRecord } from '../../common/services/csv-parser.service';
import { MasterDataService } from '../../common/services/master-data.service';
import { EmployeeValidatorService } from '../../common/services/employee-validator.service';
import { EmployeeUploadEventsService } from '../../employee/employee-upload-events.service';
import { NotificationsService } from '../../notifications/notifications.service';
import * as fs from 'fs';
import * as path from 'path';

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
        reason: string;
        data: any;
    }>;
}

@Processor('employee-upload')
export class EmployeeUploadProcessor {
    private readonly logger = new Logger(EmployeeUploadProcessor.name);

    constructor(
        private readonly csvParser: CsvParserService,
        private readonly validator: EmployeeValidatorService,
        private readonly eventsService: EmployeeUploadEventsService,
        private readonly notificationsService: NotificationsService,
    ) { }

    @Process()
    async handleUpload(job: Job<any>): Promise<void> {
        let { uploadId, filename, userId, tenantId, tenantDbUrl, mode } = job.data;
        mode = mode || 'import';

        this.logger.log(`[Job ${job.id}] ${mode.toUpperCase()} phase started for ${filename} (Upload ID: ${uploadId})`);

        const prisma = new PrismaService({ tenantId, tenantDbUrl } as any);
        const tenantMasterData = new MasterDataService(prisma);

        const ext = filename.split('.').pop();
        const filePath = path.join(process.cwd(), 'uploads', 'bulk', `upload-${uploadId}.${ext}`);
        if (!fs.existsSync(filePath)) {
            this.logger.error(`[Job ${job.id}] File not found on disk: ${filePath}`);
            throw new Error(`Upload file not found on disk at ${filePath}`);
        }

        try {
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
            const importErrors: any[] = [];

            if (mode === 'import') {
                await tenantMasterData.warmCache();
                
                const uploadRecord = await prisma.bulkUpload.findUnique({
                    where: { id: uploadId },
                    select: { errors: true, totalRecords: true }
                });
                
                const allValidationErrors = (Array.isArray(uploadRecord?.errors) ? uploadRecord.errors : []) as any[];
                const invalidRows = new Set(allValidationErrors.map(e => e.row));
                const totalToBeProcessed = (uploadRecord?.totalRecords || 0) - invalidRows.size;

                progress.totalRecords = uploadRecord?.totalRecords || 0;
                progress.failedRecords = invalidRows.size;
                progress.successRecords = 0; // Reset success count for import phase so it doesn't show validation count

                const startTime = Date.now();
                let importBatch: ParsedRecord[] = [];
                const importErrors: any[] = [];
                
                await this.csvParser.parseFileFromPath(filePath, filename, async (record) => {
                    totalRecordsCount++;
                    if (invalidRows.has(record.row)) return;

                    importBatch.push(record);

                    if (importBatch.length >= 500) {
                        await this.processBatch(importBatch, progress, uploadId, prisma, tenantMasterData, importErrors, userId);
                        importBatch = [];

                        await new Promise(resolve => setImmediate(resolve));

                        const now = Date.now();
                        if (now - lastEmitTime > 200) {
                            lastEmitTime = now;
                            const elapsedSec = (now - startTime) / 1000;
                            const recsPerSec = Math.round(progress.processedRecords / (elapsedSec || 1));
                            const currentProgress = totalToBeProcessed > 0 ? Math.round((progress.processedRecords / totalToBeProcessed) * 100) : 0;
                            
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
                        }
                    }
                });

                if (importBatch.length > 0) {
                    await this.processBatch(importBatch, progress, uploadId, prisma, tenantMasterData, importErrors, userId);
                }

                // If import phase had errors (like unique constraint violation), write them so user sees exact reason
                if (importErrors.length > 0) {
                    const errorReportPath = path.join(process.cwd(), 'uploads', 'bulk', `errors-${uploadId}.jsonl`);
                    const lines = importErrors.map(e => JSON.stringify(e)).join('\n') + '\n';
                    fs.writeFileSync(errorReportPath, lines);

                    await prisma.bulkUpload.update({
                        where: { id: uploadId },
                        data: {
                            errors: importErrors as any
                        }
                    });
                }
            } else {
                // Validation Mode
                this.eventsService.emit({ uploadId, type: 'status', data: { message: 'Loading master data...' } });
                await tenantMasterData.warmCache(); // Pre-warm for validation too as we need names

                this.eventsService.emit({ uploadId, type: 'status', data: { message: 'Streaming validation scan...' } });

                let validationBatch: ParsedRecord[] = [];
                const previewErrors: any[] = [];
                const invalidRowSet = new Set<number>();
                const MAX_PREVIEW_ERRORS = 100;

                const errorReportPath = path.join(process.cwd(), 'uploads', 'bulk', `errors-${uploadId}.jsonl`);
                const errorReportTmp = errorReportPath + '.tmp';
                const errorFileStream = fs.createWriteStream(errorReportTmp, { flags: 'w' });

                const writeError = (e: any): Promise<void> => {
                    if (previewErrors.length < MAX_PREVIEW_ERRORS) previewErrors.push(e);
                    invalidRowSet.add(e.row);
                    const line = JSON.stringify(e) + '\n';
                    const ok = errorFileStream.write(line);
                    if (!ok) return new Promise(resolve => errorFileStream.once('drain', resolve));
                    return Promise.resolve();
                };

                await this.csvParser.parseFileFromPath(filePath, filename, async (record) => {
                    totalRecordsCount++;
                    validationBatch.push(record);

                    if (validationBatch.length >= 1000) {
                        const batchErrors = this.validator.validateRecords(validationBatch);
                        for (const e of batchErrors) await writeError(e);

                        // DB Uniqueness Check
                        const dbErrors = await this.checkDbUniqueness(validationBatch, prisma);
                        for (const e of dbErrors) await writeError(e);

                        // Location Existence Check (never auto-create new locations)
                        const locErrors = await this.checkLocationExistence(validationBatch, tenantMasterData);
                        for (const e of locErrors) await writeError(e);

                        validationBatch = [];

                        await new Promise(resolve => setImmediate(resolve));
                        
                        const now = Date.now();
                        if (now - lastEmitTime > 1000) {
                            lastEmitTime = now;
                            this.eventsService.emit({
                                uploadId,
                                type: 'progress',
                                data: {
                                    progress: 10,
                                    processedRecords: totalRecordsCount,
                                    failedRecords: invalidRowSet.size,
                                    status: 'validating',
                                    message: `Validating: ${totalRecordsCount.toLocaleString()} rows scanned...`
                                }
                            });
                        }
                    }
                });

                if (validationBatch.length > 0) {
                    const batchErrors = this.validator.validateRecords(validationBatch);
                    for (const e of batchErrors) await writeError(e);
                    
                    // DB Uniqueness Check
                    const dbErrors = await this.checkDbUniqueness(validationBatch, prisma);
                    for (const e of dbErrors) await writeError(e);

                    // Location Existence Check (never auto-create new locations)
                    const locErrors = await this.checkLocationExistence(validationBatch, tenantMasterData);
                    for (const e of locErrors) await writeError(e);
                }
                
                await new Promise<void>((resolve, reject) =>
                    errorFileStream.end((err: any) => err ? reject(err) : resolve())
                );
                fs.renameSync(errorReportTmp, errorReportPath);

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

                await this.notificationsService.create({
                    userId,
                    title: 'Employee Validation Completed',
                    message: `Bulk validation finished: ${totalValidRows} valid rows, ${totalInvalidRows} invalid.`,
                    category: 'system',
                    priority: 'normal',
                    channels: ['inApp']
                });

                await job.progress(100);
                this.eventsService.emit({
                    uploadId,
                    type: 'completed',
                    data: { 
                        status: 'validated', 
                        progress: 100,
                        successRecords: totalValidRows,
                        failedRecords: totalInvalidRows,
                        totalRecords: totalRecordsCount
                    }
                });
                return;
            }

            await prisma.bulkUpload.update({
                where: { id: uploadId },
                data: {
                    status: 'completed',
                    message: `Import completed successfully: ${progress.successRecords} employees added.`,
                    successRecords: progress.successRecords,
                    failedRecords: progress.failedRecords,
                    processedRecords: progress.processedRecords,
                    completedAt: new Date(),
                },
            });

            await this.notificationsService.create({
                userId,
                title: 'Employee Import Completed',
                message: `Bulk import finished: ${progress.successRecords} added, ${progress.failedRecords} failed.`,
                category: 'system',
                priority: 'high',
                channels: ['inApp']
            });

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
                    errors: importErrors.length > 0 ? importErrors : undefined,
                    message: `Import completed: ${progress.successRecords} added, ${progress.failedRecords} failed.`,
                }
            });

        } catch (error) {
            this.logger.error(`[Job ${job.id}] FAILED: ${error.message}`);
            try {
                await prisma.bulkUpload.update({
                    where: { id: uploadId },
                    data: { status: 'failed', completedAt: new Date(), message: `Error: ${error.message}` },
                });
                this.eventsService.emit({ uploadId, type: 'failed', data: { message: error.message } });
            } catch (e) { }
        }
    }

    private isBlankValue(val: any): boolean {
        if (val === null || val === undefined) return true;
        const s = String(val).trim().toLowerCase();
        return s === '' || s === 'n/a' || s === 'na' || s === 'null' || s === 'undefined' || s === '-';
    }

    private pickField(data: Record<string, any>, ...keys: string[]): string | undefined {
        for (const key of keys) {
            const val = data[key];
            if (!this.isBlankValue(val)) {
                return String(val).trim();
            }
        }
        return undefined;
    }

    private pickRawField(data: Record<string, any>, ...keys: string[]): any {
        for (const key of keys) {
            const val = data[key];
            if (val !== undefined && val !== null && !this.isBlankValue(val)) {
                return val;
            }
        }
        return undefined;
    }

    private parseDateValue(val: any): Date | null {
        if (this.isBlankValue(val)) return null;
        if (val instanceof Date) {
            return isNaN(val.getTime()) ? null : val;
        }
        const str = String(val).trim();
        const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(str);
        if (dmy) {
            const p1 = Number(dmy[1]);
            const p2 = Number(dmy[2]);
            const year = Number(dmy[3]);
            const day = p2 > 12 ? p2 : p1;
            const month = p2 > 12 ? p1 : p2;
            const d = new Date(Date.UTC(year, month - 1, day));
            return isNaN(d.getTime()) ? null : d;
        }
        const parsed = new Date(str);
        if (isNaN(parsed.getTime())) return null;

        // Date-only strings with month names (e.g. "01-Dec-2026") parse in local timezone;
        // normalize to UTC midnight so they never shift 1 day back when stored in Postgres.
        const hasTimeOrZone = /\d{1,2}:\d{2}|GMT|UTC|Z$/i.test(str);
        if (!hasTimeOrZone && !/^\d{4}-\d{2}-\d{2}$/.test(str)) {
            return new Date(Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()));
        }
        return parsed;
    }

    private parseYesNo(val: any): boolean | undefined {
        if (this.isBlankValue(val)) return undefined;
        if (typeof val === 'boolean') return val;
        const s = String(val).trim().toLowerCase();
        if (['yes', 'true', '1'].includes(s)) return true;
        if (['no', 'false', '0'].includes(s)) return false;
        return undefined;
    }

    private parseSalaryValue(data: Record<string, any>): number | undefined {
        const raw = data.employeeSalary ?? data['Employee Salary'] ?? data['employee_salary'] ?? data['EmployeeSalary'] ?? data['Salary'] ?? data.salary ?? data['salary'] ?? data['Compensation'] ?? data['compensation'];
        if (raw === 0 || raw === '0') return 0;
        if (this.isBlankValue(raw)) return undefined;
        const cleaned = String(raw).replace(/,/g, '').trim();
        const num = Number(cleaned);
        return isNaN(num) ? undefined : num;
    }

    private async processBatch(batch: ParsedRecord[], progress: UploadProgress, uploadId: string, prisma: PrismaService, tenantMasterData: MasterDataService, importErrors: any[], userId?: string): Promise<void> {
        for (const record of batch) {
            try {
                const employeeId = this.pickField(record.data, 'employeeId', 'employeeID', 'Employee ID', 'EmployeeID');
                if (!employeeId) {
                    throw new Error('Employee ID is required.');
                }

                const existing = await prisma.employee.findUnique({ where: { employeeId } });

                if (existing) {
                    const { updateData, qualifications, newLocationId, newCityId, newStateId } =
                        await this.prepareEmployeeUpdateData(record, existing, tenantMasterData, prisma);

                    if (Object.keys(updateData).length > 0 || (qualifications && qualifications.length > 0)) {
                        await prisma.$transaction(async (tx) => {
                            if (qualifications && qualifications.length > 0) {
                                await tx.employeeQualification.deleteMany({ where: { employeeId: existing.id } });
                            }

                            await tx.employee.update({
                                where: { id: existing.id },
                                data: {
                                    ...updateData,
                                    ...(qualifications && qualifications.length > 0
                                        ? { qualifications: { create: qualifications } }
                                        : {}),
                                },
                            });

                            if (newLocationId && newLocationId !== existing.locationId) {
                                await tx.employeeTransferHistory.create({
                                    data: {
                                        employeeId: existing.id,
                                        transferDate: new Date(),
                                        previousLocationId: existing.locationId,
                                        newLocationId,
                                        previousCityId: existing.cityId,
                                        newCityId: newCityId ?? existing.cityId,
                                        previousStateId: existing.stateId,
                                        newStateId: newStateId ?? existing.stateId,
                                        reason: 'Bulk upload location update',
                                        createdById: userId || 'system',
                                    },
                                });
                            }
                        });
                    }
                } else {
                    const employeeData = await this.prepareEmployeeData(record, tenantMasterData, prisma);
                    const { qualifications, ...basicData } = employeeData;
                    await prisma.employee.create({
                        data: {
                            ...basicData,
                            employeeId,
                            qualifications: qualifications && qualifications.length > 0 ? {
                                create: qualifications
                            } : undefined
                        }
                    });
                }
                progress.successRecords++;
            } catch (error) {
                let errorMessage = error.message;

                // Handle Prisma Unique Constraint Errors (P2002)
                if (error.code === 'P2002') {
                    const target = (error.meta?.target as string[]) || [];
                    const rowEmpId = this.pickField(record.data, 'employeeId', 'employeeID', 'Employee ID', 'EmployeeID') || '';

                    if (target.includes('officialEmail')) {
                        errorMessage = `Conflict: Email '${this.pickField(record.data, 'officialEmail', 'Official Email') || ''}' is already in use by another employee.`;
                    } else if (target.includes('cnicNumber')) {
                        errorMessage = `Conflict: CNIC Number '${this.pickField(record.data, 'cnicNumber', 'CNIC Number', 'CNIC') || ''}' is already registered to another employee.`;
                    } else if (target.includes('employeeId')) {
                        errorMessage = `Conflict: Employee ID '${rowEmpId}' already exists.`;
                    } else {
                        errorMessage = `Conflict: Unique constraint failed on field: ${target.join(', ')}`;
                    }
                }

                this.logger.warn(`Failed row ${record.row}: ${errorMessage}`);
                importErrors.push({
                    row: record.row,
                    employeeId: this.pickField(record.data, 'employeeId', 'employeeID', 'Employee ID', 'EmployeeID') || 'N/A',
                    employeeName: this.pickField(record.data, 'employeeName', 'Employee Name', 'name') || 'N/A',
                    field: 'Import Error',
                    reason: errorMessage
                });
                progress.failedRecords++;
            }
            progress.processedRecords++;
        }
    }

    /**
     * Build a partial update payload for an existing employee.
     * Only non-blank fields present in the uploaded row are updated so omitted or blank
     * columns (e.g. when re-uploading an exported sheet to update Location) never wipe data.
     */
    private async prepareEmployeeUpdateData(
        record: ParsedRecord,
        existing: any,
        tenantMasterData: MasterDataService,
        prisma: PrismaService,
    ): Promise<{
        updateData: Record<string, any>;
        qualifications: any[];
        newLocationId?: string;
        newCityId?: string;
        newStateId?: string;
    }> {
        const { data } = record;
        const updateData: Record<string, any> = {};

        const deptName = this.pickField(data, 'department', 'Department');
        const subDeptName = this.pickField(data, 'subDepartment', 'Sub Department', 'Sub-Department');
        const desigName = this.pickField(data, 'designation', 'Designation');
        const gradeName = this.pickField(data, 'employeeGrade', 'Employee Grade', 'Grade', 'grade');
        const maritalName = this.pickField(data, 'maritalStatus', 'Marital Status');
        const empStatusName = this.pickField(data, 'employmentStatus', 'Employment Status');
        const locName = this.pickField(data, 'branch', 'Branch', 'Branch/Location', 'location', 'Location');
        const whPolicyName = this.pickField(data, 'workingHoursPolicy', 'Working Hours Policy', 'working_hours_policy', 'Policy');
        const leavesPolicyName = this.pickField(data, 'leavesPolicy', 'Leaves Policy', 'leaves_policy');
        const allocationName = this.pickField(data, 'allocation', 'Allocation');
        const qualName = this.pickField(data, 'qualification', 'Qualification');
        const instName = this.pickField(data, 'institute', 'Institute');
        const countryName = this.pickField(data, 'country', 'Country');
        const stateName = this.pickField(data, 'state', 'province', 'State', 'Province', 'State/Province', 'Province/State');
        const cityName = this.pickField(data, 'city', 'City');

        const [
            deptId,
            desigId,
            gradeId,
            maritalId,
            empStatusId,
            locId,
            whPolicyId,
            leavesPolicyId,
            allocationId,
            qualificationId,
            instituteId,
            resolvedCountryId,
        ] = await Promise.all([
            deptName ? tenantMasterData.getOrCreateDepartment(deptName) : Promise.resolve(null),
            desigName ? tenantMasterData.getOrCreateDesignation(desigName) : Promise.resolve(null),
            gradeName ? tenantMasterData.getOrCreateEmployeeGrade(gradeName) : Promise.resolve(null),
            maritalName ? tenantMasterData.getOrCreateMaritalStatus(maritalName) : Promise.resolve(null),
            empStatusName ? tenantMasterData.getOrCreateEmploymentStatus(empStatusName) : Promise.resolve(null),
            locName ? tenantMasterData.findLocationByName(locName) : Promise.resolve(null),
            whPolicyName ? tenantMasterData.getOrCreateWorkingHoursPolicy(whPolicyName) : Promise.resolve(null),
            leavesPolicyName ? tenantMasterData.getOrCreateLeavesPolicy(leavesPolicyName) : Promise.resolve(null),
            allocationName ? tenantMasterData.getOrCreateAllocation(allocationName) : Promise.resolve(null),
            qualName ? tenantMasterData.getOrCreateQualification(qualName) : Promise.resolve(null),
            instName ? tenantMasterData.getOrCreateInstitute(instName) : Promise.resolve(null),
            countryName ? tenantMasterData.findCountryByName(countryName) : Promise.resolve(null),
        ]);

        if (locName && !locId) {
            throw new Error(`Location '${locName}' does not exist in master data.`);
        }

        const effectiveCountryId = resolvedCountryId || existing.countryId;
        const effectiveDeptId = deptId || existing.departmentId;

        const [subDeptId, stateId] = await Promise.all([
            subDeptName && effectiveDeptId
                ? tenantMasterData.getOrCreateSubDepartment(subDeptName, effectiveDeptId)
                : Promise.resolve(null),
            stateName && effectiveCountryId
                ? tenantMasterData.getOrCreateState(stateName, effectiveCountryId)
                : Promise.resolve(null),
        ]);

        const effectiveStateId = stateId || existing.stateId;
        const cityId = cityName && effectiveStateId && effectiveCountryId
            ? await tenantMasterData.getOrCreateCity(cityName, effectiveStateId, effectiveCountryId)
            : null;

        const employeeName = this.pickField(data, 'employeeName', 'Employee Name', 'name');
        if (employeeName) updateData.employeeName = employeeName;

        const fatherHusbandName = this.pickField(data, 'fatherHusbandName', 'Father / Husband Name', 'Father/Husband Name', 'Father/Husband');
        if (fatherHusbandName) updateData.fatherHusbandName = fatherHusbandName;

        const attendanceId = this.pickField(data, 'attendanceId', 'Attendance ID');
        if (attendanceId) updateData.attendanceId = attendanceId;

        const cnicNumber = this.pickField(data, 'cnicNumber', 'CNIC Number', 'CNIC', 'cnic', 'CNICNumber');
        if (cnicNumber) updateData.cnicNumber = cnicNumber;

        const cnicExpiryDate = this.parseDateValue(this.pickRawField(data, 'cnicExpiryDate', 'CNIC Expiry Date', 'CNIC Expiry'));
        if (cnicExpiryDate) updateData.cnicExpiryDate = cnicExpiryDate;

        const lifetimeCnic = this.parseYesNo(this.pickRawField(data, 'lifetimeCnic', 'Lifetime CNIC'));
        if (lifetimeCnic !== undefined) updateData.lifetimeCnic = lifetimeCnic;

        const joiningDate = this.parseDateValue(this.pickRawField(data, 'joiningDate', 'Joining Date', 'Joining-Date'));
        if (joiningDate) updateData.joiningDate = joiningDate;

        const probationExpiryDate = this.parseDateValue(this.pickRawField(data, 'probationExpiryDate', 'Probation Expiry Date', 'Probation Expiry'));
        if (probationExpiryDate) updateData.probationExpiryDate = probationExpiryDate;

        const dateOfBirth = this.parseDateValue(this.pickRawField(data, 'dateOfBirth', 'Date of Birth', 'Date-Of-Birth'));
        if (dateOfBirth) updateData.dateOfBirth = dateOfBirth;

        const gender = this.pickField(data, 'gender', 'Gender');
        if (gender) updateData.gender = gender;

        const nationality = this.pickField(data, 'nationality', 'Nationality');
        if (nationality) updateData.nationality = nationality;

        const contactNumber = this.pickField(data, 'contactNumber', 'Contact Number');
        if (contactNumber) updateData.contactNumber = contactNumber;

        const emergencyContactNumber = this.pickField(data, 'emergencyContactNumber', 'Emergency Contact', 'Emergency Contact Number');
        if (emergencyContactNumber) updateData.emergencyContactNumber = emergencyContactNumber;

        const emergencyContactPerson = this.pickField(data, 'emergencyContactPerson', 'Emergency Person', 'Emergency Contact Person');
        if (emergencyContactPerson) updateData.emergencyContactPerson = emergencyContactPerson;

        const personalEmail = this.pickField(data, 'personalEmail', 'Personal Email');
        if (personalEmail) updateData.personalEmail = personalEmail;

        const officialEmail = this.pickField(data, 'officialEmail', 'Official Email');
        if (officialEmail) updateData.officialEmail = officialEmail;

        const area = this.pickField(data, 'area', 'Area');
        if (area) updateData.area = area;

        const currentAddress = this.pickField(data, 'currentAddress', 'Current Address');
        if (currentAddress) updateData.currentAddress = currentAddress;

        const permanentAddress = this.pickField(data, 'permanentAddress', 'Permanent Address');
        if (permanentAddress) updateData.permanentAddress = permanentAddress;

        const daysOff = this.pickField(data, 'daysOff', 'Days Off');
        if (daysOff) updateData.daysOff = daysOff;

        const reportingManager = this.pickField(data, 'reportingManager', 'Reporting Manager');
        if (reportingManager) updateData.reportingManager = reportingManager;

        const allowRemoteAttendance = this.parseYesNo(this.pickRawField(data, 'allowRemoteAttendance', 'Remote Attendance'));
        if (allowRemoteAttendance !== undefined) updateData.allowRemoteAttendance = allowRemoteAttendance;

        const overtimeApplicable = this.parseYesNo(this.pickRawField(data, 'overtimeApplicable', 'Overtime'));
        if (overtimeApplicable !== undefined) updateData.overtimeApplicable = overtimeApplicable;

        const eobi = this.parseYesNo(this.pickRawField(data, 'eobi', 'EOBI'));
        if (eobi !== undefined) updateData.eobi = eobi;

        const eobiNumber = this.pickField(data, 'eobiNumber', 'EOBI Number');
        if (eobiNumber) updateData.eobiNumber = eobiNumber;

        const providentFund = this.parseYesNo(this.pickRawField(data, 'providentFund', 'Provident Fund'));
        if (providentFund !== undefined) updateData.providentFund = providentFund;

        const salary = this.parseSalaryValue(data);
        if (salary !== undefined) updateData.employeeSalary = salary;

        const bankName = this.pickField(data, 'bankName', 'Bank Name');
        if (bankName) updateData.bankName = bankName;

        const accountNumber = this.pickField(data, 'accountNumber', 'Account Number');
        if (accountNumber) updateData.accountNumber = accountNumber;

        const accountTitle = this.pickField(data, 'accountTitle', 'Account Title');
        if (accountTitle) updateData.accountTitle = accountTitle;

        const status = this.pickField(data, 'status', 'Status');
        if (status) updateData.status = status.toLowerCase();

        if (deptId) updateData.department = { connect: { id: deptId } };
        if (subDeptId) updateData.subDepartment = { connect: { id: subDeptId } };
        if (desigId) updateData.designation = { connect: { id: desigId } };
        if (gradeId) updateData.employeeGrade = { connect: { id: gradeId } };
        if (maritalId) updateData.maritalStatus = { connect: { id: maritalId } };
        if (empStatusId) updateData.employmentStatus = { connect: { id: empStatusId } };
        if (locId) updateData.location = { connect: { id: locId } };
        if (whPolicyId) updateData.workingHoursPolicy = { connect: { id: whPolicyId } };
        if (leavesPolicyId) updateData.leavesPolicy = { connect: { id: leavesPolicyId } };
        if (allocationId) updateData.allocation = { connect: { id: allocationId } };
        if (resolvedCountryId) updateData.country = { connect: { id: resolvedCountryId } };
        if (stateId) updateData.state = { connect: { id: stateId } };
        if (cityId) updateData.city = { connect: { id: cityId } };

        const passingYearRaw = this.pickField(data, 'passingYear', 'Passing Year');
        const gradeCgpa = this.pickField(data, 'grade', 'Grade/CGPA');
        const qualifications = qualificationId ? [
            {
                qualification: { connect: { id: qualificationId } },
                institute: instituteId ? { connect: { id: instituteId } } : undefined,
                year: passingYearRaw ? parseInt(passingYearRaw, 10) : null,
                grade: gradeCgpa ?? null,
                city: (cityId || existing.cityId) ? { connect: { id: cityId || existing.cityId } } : undefined,
                state: effectiveStateId ? { connect: { id: effectiveStateId } } : undefined,
            }
        ] : [];

        return {
            updateData,
            qualifications,
            newLocationId: locId ?? undefined,
            newCityId: cityId ?? undefined,
            newStateId: stateId ?? undefined,
        };
    }

    private async prepareEmployeeData(record: ParsedRecord, tenantMasterData: MasterDataService, prisma: PrismaService): Promise<any> {
        const { data } = record;

        // Auto-fallback country if not provided or empty
        let countryName = this.pickField(data, 'country', 'Country') || 'Pakistan';

        let countryId = await tenantMasterData.findCountryByName(countryName);
        if (!countryId) {
            const firstCountry = await prisma.country.findFirst();
            countryId = firstCountry ? firstCountry.id : null;
        }

        const createLocName = this.pickField(data, 'branch', 'Branch', 'Branch/Location', 'location', 'Location');
        const [
            deptId, designationId, resolvedGradeId, maritalId, empStatusId, locId, resolvedWhPolicyId, resolvedLeavesPolicyId, allocationId,
            qualificationId, instituteId
        ] = await Promise.all([
            tenantMasterData.getOrCreateDepartment(this.pickField(data, 'department', 'Department') || ''),
            tenantMasterData.getOrCreateDesignation(this.pickField(data, 'designation', 'Designation') || ''),
            tenantMasterData.getOrCreateEmployeeGrade(this.pickField(data, 'employeeGrade', 'Employee Grade', 'Grade', 'grade') || ''),
            tenantMasterData.getOrCreateMaritalStatus(this.pickField(data, 'maritalStatus', 'Marital Status') || ''),
            tenantMasterData.getOrCreateEmploymentStatus(this.pickField(data, 'employmentStatus', 'Employment Status') || ''),
            createLocName ? tenantMasterData.findLocationByName(createLocName) : Promise.resolve(null),
            tenantMasterData.getOrCreateWorkingHoursPolicy(this.pickField(data, 'workingHoursPolicy', 'Working Hours Policy', 'working_hours_policy', 'Policy') || ''),
            tenantMasterData.getOrCreateLeavesPolicy(this.pickField(data, 'leavesPolicy', 'Leaves Policy', 'leaves_policy') || ''),
            tenantMasterData.getOrCreateAllocation(this.pickField(data, 'allocation', 'Allocation') || ''),
            tenantMasterData.getOrCreateQualification(this.pickField(data, 'qualification', 'Qualification') || ''),
            tenantMasterData.getOrCreateInstitute(this.pickField(data, 'institute', 'Institute') || ''),
        ]);

        if (createLocName && !locId) {
            throw new Error(`Location '${createLocName}' does not exist in master data.`);
        }

        let gradeId = resolvedGradeId;
        if (!gradeId) {
            const firstGrade = await prisma.employeeGrade.findFirst();
            gradeId = firstGrade ? firstGrade.id : await tenantMasterData.getOrCreateEmployeeGrade('General');
        }

        let whPolicyId = resolvedWhPolicyId;
        if (!whPolicyId) {
            const firstWh = await prisma.workingHoursPolicy.findFirst();
            whPolicyId = firstWh ? firstWh.id : await tenantMasterData.getOrCreateWorkingHoursPolicy('Standard Policy');
        }

        let leavesPolicyId = resolvedLeavesPolicyId;
        if (!leavesPolicyId) {
            const firstLeaves = await prisma.leavesPolicy.findFirst();
            leavesPolicyId = firstLeaves ? firstLeaves.id : await tenantMasterData.getOrCreateLeavesPolicy('Standard Policy');
        }

        const rawState = this.pickField(data, 'state', 'province', 'State', 'Province', 'State/Province', 'Province/State') || 'Sindh';
        const [subDeptId, resolvedStateId] = await Promise.all([
            tenantMasterData.getOrCreateSubDepartment(this.pickField(data, 'subDepartment', 'Sub Department', 'Sub-Department') || '', deptId),
            countryId ? tenantMasterData.getOrCreateState(rawState, countryId) : null,
        ]);

        let stateId = resolvedStateId;
        if (!stateId && countryId) {
            const firstState = await prisma.state.findFirst({ where: { countryId } });
            stateId = firstState ? firstState.id : null;
        }

        const rawCity = this.pickField(data, 'city', 'City') || 'Karachi';
        let cityId = (stateId && rawCity && countryId) ? await tenantMasterData.getOrCreateCity(rawCity, stateId, countryId) : null;
        if (!cityId) {
            const firstCity = await prisma.city.findFirst();
            cityId = firstCity ? firstCity.id : null;
        }

        // CNIC formatting and extraction
        let cnicString = this.pickField(data, 'cnicNumber', 'CNIC Number', 'CNIC', 'cnic', 'CNICNumber') || '';
        if (!cnicString) {
            const rowEmpId = this.pickField(data, 'employeeId', 'employeeID', 'Employee ID', 'EmployeeID') || String(record.row);
            const digitsOnly = (rowEmpId + record.row).replace(/\D/g, '').padEnd(13, '0').slice(0, 13);
            cnicString = `${digitsOnly.slice(0, 5)}-${digitsOnly.slice(5, 12)}-${digitsOnly.slice(12, 13)}`;
        }

        const passingYearRaw = this.pickField(data, 'passingYear', 'Passing Year');
        const gradeCgpa = this.pickField(data, 'grade', 'Grade/CGPA');
        const statusVal = this.pickField(data, 'status', 'Status');

        return {
            employeeName: this.pickField(data, 'employeeName', 'Employee Name', 'name') || 'Unnamed Employee',
            fatherHusbandName: this.pickField(data, 'fatherHusbandName', 'Father / Husband Name', 'Father/Husband Name', 'Father/Husband') || '',
            attendanceId: this.pickField(data, 'attendanceId', 'Attendance ID') || this.pickField(data, 'employeeId', 'employeeID', 'Employee ID', 'EmployeeID') || '',
            cnicNumber: cnicString,
            cnicExpiryDate: this.parseDateValue(this.pickRawField(data, 'cnicExpiryDate', 'CNIC Expiry Date', 'CNIC Expiry')),
            lifetimeCnic: this.parseYesNo(this.pickRawField(data, 'lifetimeCnic', 'Lifetime CNIC')) ?? false,
            joiningDate: this.parseDateValue(this.pickRawField(data, 'joiningDate', 'Joining Date', 'Joining-Date')) || new Date(),
            probationExpiryDate: this.parseDateValue(this.pickRawField(data, 'probationExpiryDate', 'Probation Expiry Date', 'Probation Expiry')),
            dateOfBirth: this.parseDateValue(this.pickRawField(data, 'dateOfBirth', 'Date of Birth', 'Date-Of-Birth')),
            gender: this.pickField(data, 'gender', 'Gender') || 'male',
            contactNumber: this.pickField(data, 'contactNumber', 'Contact Number') || '',
            emergencyContactNumber: this.pickField(data, 'emergencyContactNumber', 'Emergency Contact', 'Emergency Contact Number') ?? null,
            emergencyContactPerson: this.pickField(data, 'emergencyContactPerson', 'Emergency Person', 'Emergency Contact Person') ?? null,
            personalEmail: this.pickField(data, 'personalEmail', 'Personal Email') ?? null,
            officialEmail: this.pickField(data, 'officialEmail', 'Official Email') ?? null,
            area: this.pickField(data, 'area', 'Area') ?? null,
            currentAddress: this.pickField(data, 'currentAddress', 'Current Address') ?? null,
            permanentAddress: this.pickField(data, 'permanentAddress', 'Permanent Address') ?? null,
            daysOff: this.pickField(data, 'daysOff', 'Days Off') ?? null,
            reportingManager: this.pickField(data, 'reportingManager', 'Reporting Manager') ?? null,
            allowRemoteAttendance: this.parseYesNo(this.pickRawField(data, 'allowRemoteAttendance', 'Remote Attendance')) ?? false,
            overtimeApplicable: this.parseYesNo(this.pickRawField(data, 'overtimeApplicable', 'Overtime')) ?? false,
            eobi: this.parseYesNo(this.pickRawField(data, 'eobi', 'EOBI')) ?? false,
            eobiNumber: this.pickField(data, 'eobiNumber', 'EOBI Number') ?? null,
            providentFund: this.parseYesNo(this.pickRawField(data, 'providentFund', 'Provident Fund')) ?? false,
            employeeSalary: this.parseSalaryValue(data) ?? 0,
            bankName: this.pickField(data, 'bankName', 'Bank Name') ?? null,
            accountNumber: this.pickField(data, 'accountNumber', 'Account Number') ?? null,
            accountTitle: this.pickField(data, 'accountTitle', 'Account Title') ?? null,
            status: statusVal ? statusVal.toLowerCase() : 'active',
            department: deptId ? { connect: { id: deptId } } : undefined,
            subDepartment: subDeptId ? { connect: { id: subDeptId } } : undefined,
            designation: designationId ? { connect: { id: designationId } } : undefined,
            employeeGrade: gradeId ? { connect: { id: gradeId } } : undefined,
            maritalStatus: maritalId ? { connect: { id: maritalId } } : undefined,
            employmentStatus: empStatusId ? { connect: { id: empStatusId } } : undefined,
            location: locId ? { connect: { id: locId } } : undefined,
            workingHoursPolicy: whPolicyId ? { connect: { id: whPolicyId } } : undefined,
            leavesPolicy: leavesPolicyId ? { connect: { id: leavesPolicyId } } : undefined,
            allocation: allocationId ? { connect: { id: allocationId } } : undefined,
            country: countryId ? { connect: { id: countryId } } : undefined,
            state: stateId ? { connect: { id: stateId } } : undefined,
            city: cityId ? { connect: { id: cityId } } : undefined,
            nationality: this.pickField(data, 'nationality', 'Nationality') || 'Pakistani',
            qualifications: qualificationId ? [
                {
                    qualification: { connect: { id: qualificationId } },
                    institute: instituteId ? { connect: { id: instituteId } } : undefined,
                    year: passingYearRaw ? parseInt(passingYearRaw, 10) : null,
                    grade: gradeCgpa ?? null,
                    city: cityId ? { connect: { id: cityId } } : undefined,
                    state: stateId ? { connect: { id: stateId } } : undefined
                }
            ] : []
        };
    }

    private async checkDbUniqueness(records: ParsedRecord[], prisma: PrismaService): Promise<any[]> {
        const errors: any[] = [];
        const emails = records.map(r => this.pickField(r.data, 'officialEmail', 'Official Email')).filter(Boolean) as string[];
        const cnics = records.map(r => this.pickField(r.data, 'cnicNumber', 'CNIC Number', 'CNIC', 'cnic', 'CNICNumber')).filter(Boolean) as string[];

        if (emails.length === 0 && cnics.length === 0) return [];

        const [existingEmails, existingCnics] = await Promise.all([
            emails.length > 0 ? prisma.employee.findMany({
                where: { officialEmail: { in: emails, mode: 'insensitive' } },
                select: { officialEmail: true, employeeId: true }
            }) : [],
            cnics.length > 0 ? prisma.employee.findMany({
                where: { cnicNumber: { in: cnics } },
                select: { cnicNumber: true, employeeId: true }
            }) : []
        ]);

        const emailConflicts = new Map<string, string>(existingEmails.map(e => [e.officialEmail!.toLowerCase(), e.employeeId!] as [string, string]));
        const cnicConflicts = new Map<string, string>(existingCnics.map(e => [e.cnicNumber!, e.employeeId!] as [string, string]));

        for (const record of records) {
            const data = record.data;
            const empId = this.pickField(data, 'employeeId', 'employeeID', 'Employee ID', 'EmployeeID') || '';
            const email = (this.pickField(data, 'officialEmail', 'Official Email') || '').toLowerCase();
            const cnic = this.pickField(data, 'cnicNumber', 'CNIC Number', 'CNIC', 'cnic', 'CNICNumber') || '';
            const empName = this.pickField(data, 'employeeName', 'Employee Name', 'name');

            if (email && emailConflicts.has(email) && emailConflicts.get(email) !== empId) {
                errors.push({
                    row: record.row,
                    field: 'OfficialEmail',
                    value: email,
                    reason: ` Email is already in use by another employee `,
                    employeeId: empId,
                    employeeName: empName
                });
            }

            if (cnic && cnicConflicts.has(cnic) && cnicConflicts.get(cnic) !== empId) {
                errors.push({
                    row: record.row,
                    field: 'CNICNumber',
                    value: cnic,
                    reason: ` CNIC is already registered to another employee `,
                    employeeId: empId,
                    employeeName: empName
                });
            }
        }

        return errors;
    }

    private async checkLocationExistence(records: ParsedRecord[], tenantMasterData: MasterDataService): Promise<any[]> {
        const errors: any[] = [];
        for (const record of records) {
            const locName = this.pickField(record.data, 'branch', 'Branch', 'Branch/Location', 'location', 'Location');
            if (!locName) continue;

            const locId = await tenantMasterData.findLocationByName(locName);
            if (!locId) {
                errors.push({
                    row: record.row,
                    field: 'Location',
                    value: locName,
                    reason: `Location '${locName}' does not exist in master data.`,
                    employeeId: this.pickField(record.data, 'employeeId', 'employeeID', 'Employee ID', 'EmployeeID') || '',
                    employeeName: this.pickField(record.data, 'employeeName', 'Employee Name', 'name'),
                });
            }
        }
        return errors;
    }
}
