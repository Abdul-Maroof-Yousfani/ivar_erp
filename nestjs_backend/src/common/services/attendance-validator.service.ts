import { Injectable, Logger } from '@nestjs/common';
import { ParsedRecord } from './csv-parser.service';
import {
    getAppTimezone,
    getAttendanceField,
    normalizeAttendanceCell,
    parseAttendanceDate,
    parseAttendanceTimeOrDateTime,
} from '../utils/attendance-upload.util';

export interface ValidationError {
    row: number;
    field: string;
    value: any;
    reason: string;
    employeeId?: string;
    employeeName?: string;
    date?: string;
}

export interface ValidationResult {
    isValid: boolean;
    errors: ValidationError[];
}

const REFERENCE_DATE = new Date(Date.UTC(2026, 0, 1));

@Injectable()
export class AttendanceValidatorService {
    private readonly logger = new Logger(AttendanceValidatorService.name);

    /**
     * Validate a single attendance record
     */
    validateRecord(record: ParsedRecord): ValidationResult {
        const errors: ValidationError[] = [];
        const { row, data } = record;

        const rawEmployeeId = getAttendanceField(data, [
            'employeeId',
            'employeeID',
            'Employee ID',
            'EmployeeID',
            'employee_id',
            'ID',
            'id',
        ]);
        const employeeId = normalizeAttendanceCell(rawEmployeeId) ?? undefined;
        const employeeName =
            normalizeAttendanceCell(
                getAttendanceField(data, ['employeeName', 'Employee Name', 'name']),
            ) ?? undefined;

        const rawDate = getAttendanceField(data, ['date', 'Date', 'DATE']);
        const parsedDate = parseAttendanceDate(rawDate);
        const formattedDate = parsedDate
            ? parsedDate.toISOString().split('T')[0]
            : normalizeAttendanceCell(rawDate) ?? undefined;

        const err = (field: string, value: any, reason: string): ValidationError => ({
            row,
            field,
            value,
            reason,
            employeeId,
            employeeName,
            date: formattedDate,
        });

        if (!employeeId) {
            errors.push(err('EmployeeID', rawEmployeeId, 'Employee ID is required.'));
        }

        if (rawDate === undefined || rawDate === null || (typeof rawDate === 'string' && !normalizeAttendanceCell(rawDate))) {
            errors.push(err('Date', rawDate, 'Attendance Date is required.'));
        } else if (!parsedDate) {
            errors.push(err('Date', rawDate, 'Invalid Date format. Use YYYY-MM-DD or DD-MM-YYYY.'));
        }

        const refDate = parsedDate ?? REFERENCE_DATE;
        const tz = getAppTimezone();

        const checkIn = getAttendanceField(data, [
            'checkIn',
            'Check In',
            'CheckIn',
            'CLOCK_IN',
            'Clock In',
            'clock_in',
        ]);
        if (checkIn !== undefined && checkIn !== null) {
            const parsedCheckIn = parseAttendanceTimeOrDateTime(checkIn, refDate, tz);
            if (!parsedCheckIn) {
                errors.push(
                    err(
                        'CheckIn',
                        checkIn,
                        'Invalid Check In format. Use HH:MM, HH:MM AM/PM, or YYYY-MM-DD HH:MM:SS.',
                    ),
                );
            }
        }

        const checkOut = getAttendanceField(data, [
            'checkOut',
            'Check Out',
            'CheckOut',
            'CLOCK_OUT',
            'Clock Out',
            'clock_out',
        ]);
        if (checkOut !== undefined && checkOut !== null) {
            const parsedCheckOut = parseAttendanceTimeOrDateTime(checkOut, refDate, tz);
            if (!parsedCheckOut) {
                errors.push(
                    err(
                        'CheckOut',
                        checkOut,
                        'Invalid Check Out format. Use HH:MM, HH:MM AM/PM, or YYYY-MM-DD HH:MM:SS.',
                    ),
                );
            }
        }

        return {
            isValid: errors.length === 0,
            errors,
        };
    }

    validateRecords(records: ParsedRecord[]): ValidationError[] {
        const errors: ValidationError[] = [];
        for (const record of records) {
            const result = this.validateRecord(record);
            if (!result.isValid) {
                errors.push(...result.errors);
            }
        }
        return errors;
    }

    checkInternalDuplicates(
        records: ParsedRecord[],
        seenKeys?: Map<string, number>,
    ): ValidationError[] {
        const errors: ValidationError[] = [];
        const fileSeen = seenKeys ?? new Map<string, number>();

        for (const record of records) {
            const data = record.data;
            const rawEmpId = getAttendanceField(data, [
                'employeeId',
                'employeeID',
                'Employee ID',
                'EmployeeID',
                'employee_id',
                'ID',
                'id',
            ]);
            const empId = normalizeAttendanceCell(rawEmpId);
            const rawDate = getAttendanceField(data, ['date', 'Date', 'DATE']);
            const parsedDate = parseAttendanceDate(rawDate);

            if (empId && parsedDate) {
                const dateStr = parsedDate.toISOString().split('T')[0];
                const key = `${empId.toLowerCase()}_${dateStr}`;
                const firstRow = fileSeen.get(key);
                if (firstRow !== undefined) {
                    errors.push({
                        row: record.row,
                        field: 'EmployeeID+Date',
                        value: key,
                        employeeId: empId,
                        date: dateStr,
                        reason: `Duplicate Attendance record for same Employee and Date found in file (first seen at row ${firstRow})`,
                    });
                } else {
                    fileSeen.set(key, record.row);
                }
            }
        }

        return errors;
    }
}
