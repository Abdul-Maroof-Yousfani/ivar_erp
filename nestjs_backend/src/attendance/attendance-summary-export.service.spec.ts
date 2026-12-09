import * as ExcelJS from 'exceljs';
import { AttendanceSummaryExportService } from './attendance-summary-export.service';

describe('AttendanceSummaryExportService', () => {
  const sampleRows = [
    {
      id: 'emp-1',
      employeeId: 'EMP-001',
      employeeName: 'Ali Raza',
      department: 'dept-1',
      departmentName: 'Engineering',
      subDepartment: 'sub-1',
      subDepartmentName: 'Backend',
      designationName: 'Senior Engineer',
      days: 8,
      scheduleDays: 6,
      offDays: 2,
      present: 5,
      presentOnHoliday: 1,
      leaves: 0,
      absents: 1,
      late: 2,
      halfDay: 0,
      shortDays: 1,
      scheduleTime: '48h',
      actualWorkedTime: '42h 30m',
      breakTime: '3h',
      absentTime: '8h',
      overtimeBeforeTime: '0h',
      overtimeAfterTime: '2h 15m',
      shortExcessTime: '-5h 30m',
    },
    {
      id: 'emp-2',
      employeeId: 'EMP-002',
      employeeName: 'Sara Khan',
      department: 'dept-1',
      departmentName: 'Engineering',
      subDepartment: 'sub-1',
      subDepartmentName: 'Backend',
      designationName: 'QA Lead',
      days: 8,
      scheduleDays: 6,
      offDays: 2,
      present: 6,
      presentOnHoliday: 0,
      leaves: 1,
      absents: 0,
      late: 0,
      halfDay: 1,
      shortDays: 0,
      scheduleTime: '48h',
      actualWorkedTime: '50h',
      breakTime: '2h 30m',
      absentTime: '0h',
      overtimeBeforeTime: '0h',
      overtimeAfterTime: '4h',
      shortExcessTime: '2h',
    },
  ];

  function createService(rows = sampleRows) {
    const attendanceService: any = {
      getProgressSummary: jest.fn().mockResolvedValue({
        status: true,
        data: rows,
      }),
    };
    const prisma: any = {
      department: {
        findUnique: jest.fn().mockResolvedValue({ name: 'Engineering' }),
      },
      subDepartment: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };
    return {
      service: new AttendanceSummaryExportService(attendanceService, prisma),
      attendanceService,
    };
  }

  function createMockRes() {
    const headers: Record<string, string> = {};
    const res: any = {
      statusCode: 200,
      body: undefined as any,
      headers,
      header: jest.fn((k: string, v: string) => {
        headers[k] = v;
      }),
      status: jest.fn((code: number) => {
        res.statusCode = code;
        return res;
      }),
      send: jest.fn((payload: any) => {
        res.body = payload;
        return res;
      }),
    };
    return res;
  }

  it('generates a styled Excel workbook mentioning the from-to date range, colorful headers, semantic fills, and totals', async () => {
    const { service } = createService();
    const res = createMockRes();

    await service.streamSummaryExcel(
      {
        departmentId: 'dept-1',
        dateFrom: '2026-12-01',
        dateTo: '2026-12-08',
      },
      res,
    );

    expect(res.headers['Content-Type']).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(res.headers['Content-Disposition']).toBe(
      'attachment; filename="attendance_progress_summary_2026-12-01_to_2026-12-08.xlsx"',
    );
    expect(Buffer.isBuffer(res.body) || res.body instanceof Uint8Array).toBe(true);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const sheet = wb.getWorksheet('Attendance Summary');
    expect(sheet).toBeDefined();

    // Row 2: Title banner
    expect(sheet!.getRow(2).getCell(2).value).toBe(
      'EMPLOYEE ATTENDANCE PROGRESS SUMMARY',
    );
    expect((sheet!.getRow(2).getCell(2).fill as any)?.fgColor?.argb).toBe(
      'FF1E3A5F',
    );

    // Row 3: From-To date period banner
    const periodText = String(sheet!.getRow(3).getCell(2).value);
    expect(periodText).toContain('01 Dec 2026 to 08 Dec 2026');
    expect(periodText).toContain('Department: Engineering');
    expect(periodText).toContain('Employees: 2');
    expect((sheet!.getRow(3).getCell(2).fill as any)?.fgColor?.argb).toBe(
      'FFDBEAFE',
    );

    // Row 5: Header row has colorful fills (Present header is green #15803D)
    const presentColIndex = 11; // col 1 is margin + 9 prior cols -> col 11 is Present
    expect(sheet!.getRow(5).getCell(presentColIndex).value).toBe('Present');
    expect(
      (sheet!.getRow(5).getCell(presentColIndex).fill as any)?.fgColor?.argb,
    ).toBe('FF15803D');

    // Row 6: First employee Present cell has green highlight fill
    expect(sheet!.getRow(6).getCell(presentColIndex).value).toBe(5);
    expect(
      (sheet!.getRow(6).getCell(presentColIndex).fill as any)?.fgColor?.argb,
    ).toBe('FFDCFCE7');

    // Row 8: Totals row sums Present (5 + 6 = 11) and formats Worked Time (42h 30m + 50h = 92h 30m)
    const totalsRow = sheet!.getRow(8);
    expect(totalsRow.getCell(3).value).toBe('TOTAL');
    expect((totalsRow.getCell(presentColIndex).value as any)?.result).toBe(11);
    expect(totalsRow.getCell(19).value).toBe('92h 30m');

    // Row 10: Footer also mentions From - To date
    const footerText = String(sheet!.getRow(10).getCell(2).value);
    expect(footerText).toContain('From 01 Dec 2026 To 08 Dec 2026');
  });

  it('respects selected columns filter', async () => {
    const { service } = createService();
    const res = createMockRes();

    await service.streamSummaryExcel(
      {
        dateFrom: '2026-12-01',
        dateTo: '2026-12-08',
        columns: 'sNo,employee,present,absents',
      },
      res,
    );

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const sheet = wb.getWorksheet('Attendance Summary');
    const headers = [2, 3, 4, 5].map((c) => sheet!.getRow(5).getCell(c).value);
    expect(headers).toEqual(['#', 'Employee', 'Present', 'Absent']);
    expect(sheet!.getRow(5).getCell(6).value).toBeNull();
  });
});
