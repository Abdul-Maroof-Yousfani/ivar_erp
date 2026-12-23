import * as XLSX from 'xlsx';
import { CsvParserService } from '../../common/services/csv-parser.service';
import { AttendanceValidatorService } from '../../common/services/attendance-validator.service';
import {
  parseAttendanceDate,
  parseAttendanceTimeOrDateTime,
} from '../../common/utils/attendance-upload.util';
import { AttendanceUploadProcessor } from './attendance-upload.processor';

describe('Attendance Bulk Upload (Parser, Validator, Timezone & Calculations)', () => {
  describe('attendance-upload.util', () => {
    it('parses YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, and Excel serial dates to UTC midnight', () => {
      expect(parseAttendanceDate('2026-12-01')?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
      expect(parseAttendanceDate('01-12-2026')?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
      expect(parseAttendanceDate('20/12/2026')?.toISOString()).toBe('2026-12-20T00:00:00.000Z');
      expect(parseAttendanceDate(46357)?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
      expect(parseAttendanceDate('2026-02-30')).toBeNull();
    });

    it('parses 12-hour AM/PM and 24-hour times in Asia/Karachi timezone accurately', () => {
      const date = parseAttendanceDate('2026-12-01')!;

      const checkIn = parseAttendanceTimeOrDateTime('10:22 AM', date, 'Asia/Karachi');
      expect(checkIn?.date?.toISOString()).toBe('2026-12-01T05:22:00.000Z');

      const checkOut = parseAttendanceTimeOrDateTime('07:21 PM', date, 'Asia/Karachi');
      expect(checkOut?.date?.toISOString()).toBe('2026-12-01T14:21:00.000Z');

      const singleDigit = parseAttendanceTimeOrDateTime('9:05', date, 'Asia/Karachi');
      expect(singleDigit?.date?.toISOString()).toBe('2026-12-01T04:05:00.000Z');

      const midnightAm = parseAttendanceTimeOrDateTime('12:05 AM', date, 'Asia/Karachi');
      expect(midnightAm?.date?.toISOString()).toBe('2026-11-30T19:05:00.000Z');

      const noonPm = parseAttendanceTimeOrDateTime('12:00 PM', date, 'Asia/Karachi');
      expect(noonPm?.date?.toISOString()).toBe('2026-12-01T07:00:00.000Z');

      const empty = parseAttendanceTimeOrDateTime('', date, 'Asia/Karachi');
      expect(empty).toEqual({ isEmpty: true, date: null });

      expect(parseAttendanceTimeOrDateTime('13:45 PM', date, 'Asia/Karachi')).toBeNull();
      expect(parseAttendanceTimeOrDateTime('25:00', date, 'Asia/Karachi')).toBeNull();
    });

    it('parses Excel numeric time fractions and 1899 time-only Date cells', () => {
      const date = parseAttendanceDate('2026-12-01')!;
      // 10:22 AM = (10*60 + 22) / 1440 = 622 / 1440
      const frac = 622 / 1440;
      const fromFrac = parseAttendanceTimeOrDateTime(frac, date, 'Asia/Karachi');
      expect(fromFrac?.date?.toISOString()).toBe('2026-12-01T05:22:00.000Z');

      const excelTimeDate = new Date(1899, 11, 30, 19, 21, 0);
      const fromExcelDate = parseAttendanceTimeOrDateTime(excelTimeDate, date, 'Asia/Karachi');
      expect(fromExcelDate?.date?.toISOString()).toBe('2026-12-01T14:21:00.000Z');
    });
  });

  describe('AttendanceValidatorService', () => {
    const validator = new AttendanceValidatorService();

    it('accepts client CSV rows with AM/PM times and missing check-in or check-out', () => {
      const records = [
        {
          row: 2,
          data: {
            'Employee ID': 'IVAR-0001',
            Date: '2026-12-01',
            'Check In': '10:22 AM',
            'Check Out': '07:21 PM',
            Notes: '',
          },
        },
        {
          row: 4,
          data: {
            'Employee ID': 'IVAR-0001',
            Date: '2026-12-03',
            'Check In': '10:40 AM',
            'Check Out': '',
            Notes: 'Check-out missing',
          },
        },
        {
          row: 158,
          data: {
            'Employee ID': 'IVAR-0017',
            Date: '2026-12-08',
            'Check In': '',
            'Check Out': '10:06 PM',
            Notes: 'Check-in missing',
          },
        },
      ];

      expect(validator.validateRecords(records)).toEqual([]);
      expect(validator.checkInternalDuplicates(records)).toEqual([]);
    });

    it('detects duplicates across multiple batches when seenKeys map is shared', () => {
      const seenKeys = new Map<string, number>();
      const batch1 = [
        { row: 2, data: { 'Employee ID': 'IVAR-0001', Date: '2026-12-01' } },
      ];
      const batch2 = [
        { row: 1005, data: { 'Employee ID': 'ivar-0001', Date: '01-12-2026' } },
      ];

      expect(validator.checkInternalDuplicates(batch1, seenKeys)).toEqual([]);
      const dups = validator.checkInternalDuplicates(batch2, seenKeys);
      expect(dups).toHaveLength(1);
      expect(dups[0].row).toBe(1005);
      expect(dups[0].reason).toContain('row 2');
    });
  });

  describe('CsvParserService Excel time preservation', () => {
    it('preserves Excel time cells instead of zeroing them to midnight', async () => {
      const parser = new CsvParserService();
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([
        ['Employee ID', 'Date', 'Check In', 'Check Out'],
        ['IVAR-0001', 46357, 622 / 1440, (19 * 60 + 21) / 1440],
      ]);
      ws['B2'].t = 'n';
      ws['B2'].z = 'yyyy-mm-dd';
      ws['C2'].t = 'n';
      ws['C2'].z = 'hh:mm AM/PM';
      ws['D2'].t = 'n';
      ws['D2'].z = 'hh:mm AM/PM';
      XLSX.utils.book_append_sheet(wb, ws, 'Attendance Import');
      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

      const rows = await parser.parseExcel(buffer);
      expect(rows).toHaveLength(1);
      expect(rows[0].data['Date']).toBeInstanceOf(Date);
      expect((rows[0].data['Date'] as Date).toISOString()).toBe('2026-12-01T00:00:00.000Z');
      expect(rows[0].data['Check In']).toBe('10:22:00');
      expect(rows[0].data['Check Out']).toBe('19:21:00');
    });
  });

  describe('AttendanceUploadProcessor.processBatch calculations & timezone', () => {
    it('computes workingHours, lateMinutes, breakDuration, and stores UTC times for Asia/Karachi', async () => {
      const csvParser = new CsvParserService();
      const validator = new AttendanceValidatorService();
      const eventsService: any = { emit: jest.fn() };
      const processor = new AttendanceUploadProcessor(csvParser, validator, eventsService);

      const policy = {
        id: 'pol-1',
        startWorkingHours: '09:00',
        endWorkingHours: '18:00',
        lateStartTime: '09:15',
        halfDayStartTime: '12:00',
        startBreakTime: '13:00',
        endBreakTime: '14:00',
        otStartsAt: '18:30',
        overtimeRate: 1.5,
        gazzetedOvertimeRate: 0,
        dayOverrides: null,
      };

      const upsertMock = jest.fn().mockResolvedValue({});
      const prismaMock: any = {
        attendance: { upsert: upsertMock },
      };

      const ctx: any = {
        employeeByCodeMap: new Map([
          [
            'IVAR-0001',
            {
              id: 'emp-uuid-1',
              employeeId: 'IVAR-0001',
              joiningDate: new Date('2026-01-01T00:00:00Z'),
              workingHoursPolicyId: 'pol-1',
            },
          ],
          [
            'IVAR-0006',
            {
              id: 'emp-uuid-6',
              employeeId: 'IVAR-0006',
              joiningDate: new Date('2026-01-01T00:00:00Z'),
              workingHoursPolicyId: 'pol-1',
            },
          ],
        ]),
        activeHolidays: [],
        policyMap: new Map([['pol-1', policy]]),
        assignmentsByEmpMap: new Map(),
        timeZone: 'Asia/Karachi',
        userId: 'user-1',
      };

      const progress: any = {
        totalRecords: 3,
        processedRecords: 0,
        successRecords: 0,
        failedRecords: 0,
        skippedRecords: 0,
        errors: [],
      };

      await (processor as any).processBatch(
        [
          {
            row: 2,
            data: {
              'Employee ID': 'IVAR-0001',
              Date: '2026-12-01',
              'Check In': '10:22 AM',
              'Check Out': '07:21 PM',
              Notes: '',
            },
          },
          {
            row: 4,
            data: {
              'Employee ID': 'IVAR-0001',
              Date: '2026-12-03',
              'Check In': '10:40 AM',
              'Check Out': '',
              Notes: 'Check-out missing',
            },
          },
          {
            row: 46,
            data: {
              'Employee ID': 'IVAR-0006',
              Date: '2026-12-02',
              'Check In': '01:27 PM',
              'Check Out': '07:30 PM',
              Notes: '',
            },
          },
        ],
        progress,
        'uploads/bulk/test-errors.jsonl',
        prismaMock,
        ctx,
      );

      expect(progress.successRecords).toBe(3);
      expect(progress.failedRecords).toBe(0);
      expect(upsertMock).toHaveBeenCalledTimes(3);

      // Row 2: 10:22 AM - 07:21 PM (8h 59m span minus 1h break = 7.9833h; 67 mins late from 09:15; 51 mins OT after 18:30)
      const firstCall = upsertMock.mock.calls[0][0].create;
      expect(firstCall.checkIn.toISOString()).toBe('2026-12-01T05:22:00.000Z');
      expect(firstCall.checkOut.toISOString()).toBe('2026-12-01T14:21:00.000Z');
      expect(firstCall.status).toBe('present');
      expect(firstCall.lateMinutes).toBe(67);
      expect(firstCall.breakDuration).toBe(60);
      expect(Number(firstCall.workingHours)).toBeCloseTo(7.9833, 3);
      expect(Number(firstCall.overtimeHours)).toBeCloseTo(0.85, 2);

      // Row 4: Check-out missing -> workingHours null, lateMinutes still evaluated
      const secondCall = upsertMock.mock.calls[1][0].create;
      expect(secondCall.checkIn.toISOString()).toBe('2026-12-03T05:40:00.000Z');
      expect(secondCall.checkOut).toBeNull();
      expect(secondCall.workingHours).toBeNull();
      expect(secondCall.lateMinutes).toBe(85);
      expect(secondCall.notes).toBe('Check-out missing');

      // Row 46: 01:27 PM arrival > halfDayStartTime (12:00) -> status 'half-day'
      const thirdCall = upsertMock.mock.calls[2][0].create;
      expect(thirdCall.status).toBe('half-day');
    });

    it('resolves time-only post-midnight check-outs up to 04:30 AM onto the next day for check-in day calculations', async () => {
      const csvParser = new CsvParserService();
      const validator = new AttendanceValidatorService();
      const eventsService: any = { emit: jest.fn() };
      const processor = new AttendanceUploadProcessor(csvParser, validator, eventsService);

      const policy = {
        id: 'pol-night',
        startWorkingHours: '15:00',
        endWorkingHours: '00:00',
        lateStartTime: '15:15',
        halfDayStartTime: '19:00',
        startBreakTime: null,
        endBreakTime: null,
        otStartsAt: '00:00',
        overtimeRate: 1.5,
        gazzetedOvertimeRate: 0,
        dayOverrides: null,
      };

      const upsertMock = jest.fn().mockResolvedValue({});
      const prismaMock: any = {
        attendance: { upsert: upsertMock },
      };

      const ctx: any = {
        employeeByCodeMap: new Map([
          [
            'IVAR-0001',
            {
              id: 'emp-uuid-1',
              employeeId: 'IVAR-0001',
              joiningDate: new Date('2026-01-01T00:00:00Z'),
              workingHoursPolicyId: 'pol-night',
            },
          ],
        ]),
        activeHolidays: [],
        policyMap: new Map([['pol-night', policy]]),
        assignmentsByEmpMap: new Map(),
        timeZone: 'Asia/Karachi',
        userId: 'user-1',
      };

      const progress: any = {
        totalRecords: 2,
        processedRecords: 0,
        successRecords: 0,
        failedRecords: 0,
        skippedRecords: 0,
        errors: [],
      };

      await (processor as any).processBatch(
        [
          {
            row: 2,
            data: {
              'Employee ID': 'IVAR-0001',
              Date: '2026-12-01',
              'Check In': '03:00 PM',
              'Check Out': '12:30 AM',
            },
          },
          {
            row: 3,
            data: {
              'Employee ID': 'IVAR-0001',
              Date: '2026-12-02',
              'Check In': '03:00 PM',
              'Check Out': '04:30 AM',
            },
          },
        ],
        progress,
        'uploads/bulk/test-errors.jsonl',
        prismaMock,
        ctx,
      );

      expect(progress.successRecords).toBe(2);
      expect(progress.failedRecords).toBe(0);

      const firstCall = upsertMock.mock.calls[0][0].create;
      expect(firstCall.checkIn.toISOString()).toBe('2026-12-01T10:00:00.000Z');
      expect(firstCall.checkOut.toISOString()).toBe('2026-12-01T19:30:00.000Z'); // 2026-12-02 00:30 PKT
      expect(Number(firstCall.workingHours)).toBeCloseTo(9.5, 4);
      expect(Number(firstCall.overtimeHours)).toBeCloseTo(0.5, 4);

      const secondCall = upsertMock.mock.calls[1][0].create;
      expect(secondCall.checkIn.toISOString()).toBe('2026-12-02T10:00:00.000Z');
      expect(secondCall.checkOut.toISOString()).toBe('2026-12-02T23:30:00.000Z'); // 2026-12-03 04:30 PKT
      expect(Number(secondCall.workingHours)).toBeCloseTo(13.5, 4);
      expect(Number(secondCall.overtimeHours)).toBeCloseTo(4.5, 4);
    });
  });
});
