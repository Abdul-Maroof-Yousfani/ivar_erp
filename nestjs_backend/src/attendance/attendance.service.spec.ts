import {
  AttendanceService,
  TWO_LATE_WARNING_MESSAGE,
  TWO_LATE_WARNING_TITLE,
} from './attendance.service';
import { AttendanceJourneyExportService } from './attendance-journey-export.service';

describe('AttendanceService - Geofence Validation (checkIn / checkOut)', () => {
  const employeeUuid = 'd746f3dc-23a1-472a-9a6f-9cacde25efe9';
  const headOfficeLocation = {
    id: '450404de-0ba0-41ca-a29e-e494177ee65c',
    name: 'Head Office (Karachi)',
    latitude: 24.8450603,
    longitude: 67.0982435,
    geoFenceEnabled: true,
    geoFenceRadius: 20,
  };

  let prisma: any;
  let service: AttendanceService;

  beforeEach(() => {
    prisma = {
      employee: {
        findUnique: jest.fn(),
      },
      attendance: {
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const activityLogs: any = { log: jest.fn() };
    const notifications: any = {};
    service = new AttendanceService(prisma, activityLogs, notifications);

    jest
      .spyOn(service, 'create')
      .mockResolvedValue({ status: true, data: { id: 'att-new' } } as any);
    jest
      .spyOn(service, 'update')
      .mockResolvedValue({ status: true, data: { id: 'att-1' } } as any);
  });

  it('blocks checkOut when outside geofence radius and allowRemoteAttendance is false', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: 'Current Location',
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: headOfficeLocation,
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
        latitude: 24.8320318,
        longitude: 67.1720031,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toContain('outside the allowed Head Office (Karachi) radius');
    expect(service.update).not.toHaveBeenCalled();
  });

  it('blocks checkOut when GPS coordinates are missing and geofence is enabled', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: null,
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: headOfficeLocation,
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toContain('GPS location (latitude & longitude) is required');
    expect(service.update).not.toHaveBeenCalled();
  });

  it('allows checkOut when inside geofence radius', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: null,
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: headOfficeLocation,
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
        latitude: 24.8450651,
        longitude: 67.0982528,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(service.update).toHaveBeenCalledTimes(1);
  });

  it('allows checkOut from anywhere when allowRemoteAttendance is true', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: null,
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: true,
      location: headOfficeLocation,
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
        latitude: 24.8320318,
        longitude: 67.1720031,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(service.update).toHaveBeenCalledTimes(1);
  });

  it('allows checkOut when geoFenceEnabled is false on assigned location', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: null,
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: { ...headOfficeLocation, geoFenceEnabled: false },
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
        latitude: 24.8320318,
        longitude: 67.1720031,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(service.update).toHaveBeenCalledTimes(1);
  });

  it('blocks checkIn when outside geofence radius and allowRemoteAttendance is false', async () => {
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: headOfficeLocation,
    });

    const res = await service.checkIn(
      {
        employeeId: employeeUuid,
        latitude: 24.8320318,
        longitude: 67.1720031,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toContain('outside the allowed Head Office (Karachi) radius');
    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
  });
});

describe('AttendanceService - getMonthlySummary', () => {
  const employeeUuid = 'd746f3dc-23a1-472a-9a6f-9cacde25efe9';
  let prisma: any;
  let service: AttendanceService;

  beforeEach(() => {
    prisma = {
      employee: { findUnique: jest.fn() },
      holiday: { findMany: jest.fn().mockResolvedValue([]) },
      attendance: { findMany: jest.fn().mockResolvedValue([]) },
      leaveApplication: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const activityLogs: any = { log: jest.fn() };
    const notifications: any = {};
    service = new AttendanceService(prisma, activityLogs, notifications);
  });

  it('sets isCheckedIn=true with checkIn timestamp and formatted checkInTime when checked in, and false/null otherwise', async () => {
    prisma.employee.findUnique.mockResolvedValue({ id: employeeUuid });

    const checkInDate = new Date(2026, 11, 1, 9, 30, 0);
    const checkOutDate = new Date(2026, 11, 1, 18, 0, 0);

    // Match how getMonthlySummary keys dates via toISOString().split('T')[0]
    const day1 = new Date(2026, 11, 1);
    day1.setHours(0, 0, 0, 0);

    prisma.attendance.findMany.mockResolvedValue([
      {
        date: day1,
        status: 'Present',
        checkIn: checkInDate,
        checkOut: checkOutDate,
        lateMinutes: 0,
        workingHours: '8.50',
      },
    ]);

    const res: any = await service.getMonthlySummary({
      employeeId: employeeUuid,
      dateFrom: new Date(2026, 11, 1),
      dateTo: new Date(2026, 11, 2),
    });

    expect(res.status).toBe(true);
    expect(res.data).toHaveLength(1);
    const records = res.data[0].records;
    expect(records).toHaveLength(2);

    expect(records[0].isCheckedIn).toBe(true);
    expect(records[0].checkIn).toEqual(checkInDate);
    expect(records[0].checkInTime).toBe('09:30 AM');

    expect(records[1].isCheckedIn).toBe(false);
    expect(records[1].checkIn).toBeNull();
    expect(records[1].checkInTime).toBeNull();
  });

  it('returns currentStatus.isCheckedIn=true and canCheckOut=true at 1:00 AM PKT when yesterday has open or post-midnight check-in', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    jest.useFakeTimers();
    try {
      prisma.employee.findUnique.mockResolvedValue({ id: employeeUuid });

      const prevDate = new Date('2026-12-23T00:00:00.000Z');
      const prevCheckIn = new Date('2026-12-23T10:00:00.000Z'); // 15:00 PKT Dec 23

      // 2026-12-23 20:00:00 UTC === 2026-12-24 01:00:00 PKT
      jest.setSystemTime(new Date('2026-12-23T20:00:00.000Z'));

      prisma.attendance.findMany
        .mockResolvedValueOnce([]) // range query for 2026-12-24
        .mockResolvedValueOnce([
          {
            date: prevDate,
            status: 'present',
            checkIn: prevCheckIn,
            checkOut: null,
          },
        ]);

      const openRes: any = await service.getMonthlySummary({
        employeeId: employeeUuid,
        dateFrom: new Date('2026-12-24T00:00:00.000Z'),
        dateTo: new Date('2026-12-24T00:00:00.000Z'),
      });

      expect(openRes.status).toBe(true);
      expect(openRes.currentStatus).toEqual(
        expect.objectContaining({
          isCheckedIn: true,
          canCheckOut: true,
          isPostMidnightCarryover: true,
          attendanceDate: '2026-12-23',
          checkIn: prevCheckIn,
          checkInTime: '03:00 PM',
          checkOut: null,
          checkOutTime: null,
        }),
      );

      // Multiple check-out case: already checked out at 12:30 AM today, still before 04:30 AM -> canCheckOut remains true
      // 2026-12-23 21:00:00 UTC === 2026-12-24 02:00:00 PKT
      jest.setSystemTime(new Date('2026-12-23T21:00:00.000Z'));
      const firstPostMidnightOut = new Date('2026-12-23T19:30:00.000Z'); // 00:30 PKT Dec 24
      prisma.attendance.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            date: prevDate,
            status: 'present',
            checkIn: prevCheckIn,
            checkOut: firstPostMidnightOut,
          },
        ]);

      const multiOutRes: any = await service.getMonthlySummary({
        employeeId: employeeUuid,
        dateFrom: new Date('2026-12-24T00:00:00.000Z'),
        dateTo: new Date('2026-12-24T00:00:00.000Z'),
      });

      expect(multiOutRes.currentStatus).toEqual(
        expect.objectContaining({
          isCheckedIn: true,
          canCheckOut: true,
          isPostMidnightCarryover: true,
          attendanceDate: '2026-12-23',
          checkOut: firstPostMidnightOut,
          checkOutTime: '12:30 AM',
        }),
      );

      // Past 04:30 AM cutoff (04:31 AM PKT === 2026-12-23T23:31:00.000Z) -> carryover ends
      jest.setSystemTime(new Date('2026-12-23T23:31:00.000Z'));
      prisma.attendance.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            date: prevDate,
            status: 'present',
            checkIn: prevCheckIn,
            checkOut: null,
          },
        ]);

      const expiredRes: any = await service.getMonthlySummary({
        employeeId: employeeUuid,
        dateFrom: new Date('2026-12-24T00:00:00.000Z'),
        dateTo: new Date('2026-12-24T00:00:00.000Z'),
      });

      expect(expiredRes.currentStatus).toEqual(
        expect.objectContaining({
          isCheckedIn: false,
          canCheckOut: false,
          isPostMidnightCarryover: false,
          attendanceDate: '2026-12-24',
        }),
      );

      // Summary record for 2026-12-23 at 04:31 AM PKT marks missing-checkout as absent until fixed via attendance request
      prisma.attendance.findMany
        .mockResolvedValueOnce([
          {
            date: prevDate,
            status: 'present',
            checkIn: prevCheckIn,
            checkOut: null,
            lateMinutes: 0,
            workingHours: null,
          },
        ])
        .mockResolvedValueOnce([]);

      const summaryMissingRes: any = await service.getMonthlySummary({
        employeeId: employeeUuid,
        dateFrom: new Date('2026-12-23T00:00:00.000Z'),
        dateTo: new Date('2026-12-23T00:00:00.000Z'),
      });

      expect(summaryMissingRes.data[0].presentDays).toBe(0);
      expect(summaryMissingRes.data[0].absentDays).toBe(1);
      expect(summaryMissingRes.data[0].records[0].status).toBe('missing-checkout');
    } finally {
      jest.useRealTimers();
      process.env.APP_TIMEZONE = originalTz;
    }
  });
});

describe('AttendanceService - list (single and multiple employees)', () => {
  let prisma: any;
  let service: AttendanceService;

  beforeEach(() => {
    prisma = {
      employee: { findMany: jest.fn() },
      attendance: { findMany: jest.fn().mockResolvedValue([]) },
      holiday: { findMany: jest.fn().mockResolvedValue([]) },
      leaveApplication: { findMany: jest.fn().mockResolvedValue([]) },
      workingHoursPolicyAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      workingHoursPolicy: { findMany: jest.fn().mockResolvedValue([]) },
      department: { findMany: jest.fn().mockResolvedValue([]) },
      subDepartment: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const activityLogs: any = { log: jest.fn() };
    const notifications: any = {};
    service = new AttendanceService(prisma, activityLogs, notifications);
  });

  it('generates merged daily records for multiple comma-separated employeeIds with department info', async () => {
    const emp1 = {
      id: 'emp-uuid-1',
      employeeId: 'EMP-001',
      employeeName: 'Alice',
      departmentId: 'dept-1',
      subDepartmentId: null,
      workingHoursPolicyId: null,
      joiningDate: new Date('2026-01-01T00:00:00.000Z'),
    };
    const emp2 = {
      id: 'emp-uuid-2',
      employeeId: 'EMP-002',
      employeeName: 'Bob',
      departmentId: 'dept-1',
      subDepartmentId: null,
      workingHoursPolicyId: null,
      joiningDate: new Date('2026-01-01T00:00:00.000Z'),
    };

    prisma.employee.findMany.mockResolvedValue([emp1, emp2]);
    prisma.department.findMany.mockResolvedValue([{ id: 'dept-1', name: 'Engineering' }]);
    prisma.attendance.findMany.mockResolvedValue([
      {
        id: 'att-1',
        employeeId: emp1.id,
        date: new Date('2026-12-01T00:00:00.000Z'),
        status: 'present',
        checkIn: new Date('2026-12-01T09:00:00.000Z'),
        checkOut: new Date('2026-12-01T17:00:00.000Z'),
        workingHours: 8,
        overtimeHours: 0,
        notes: null,
      },
    ]);

    const res = await service.list({
      employeeId: 'emp-uuid-1,emp-uuid-2',
      dateFrom: new Date('2026-12-01T00:00:00.000Z'),
      dateTo: new Date('2026-12-02T00:00:00.000Z'),
    });

    expect(res.status).toBe(true);
    expect(prisma.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['emp-uuid-1', 'emp-uuid-2'] } },
      }),
    );
    expect(res.data).toHaveLength(4);
    expect(res.data[0].employee.employeeName).toBe('Alice');
    expect(res.data[0].employee.departmentName).toBe('Engineering');
    expect(res.data[0].status).toBe('present');
    expect(res.data[1].employee.employeeName).toBe('Alice');
    expect(res.data[1].status).toBe('absent');
    expect(res.data[2].employee.employeeName).toBe('Bob');
    expect(res.data[2].status).toBe('absent');
  });

  it('supports departmentId filter without explicit employeeId', async () => {
    prisma.employee.findMany.mockResolvedValue([
      {
        id: 'emp-uuid-1',
        employeeId: 'EMP-001',
        employeeName: 'Alice',
        departmentId: 'dept-1',
        subDepartmentId: null,
        workingHoursPolicyId: null,
        joiningDate: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const res = await service.list({
      departmentId: 'dept-1',
      dateFrom: new Date('2026-12-01T00:00:00.000Z'),
      dateTo: new Date('2026-12-01T00:00:00.000Z'),
    });

    expect(res.status).toBe(true);
    expect(prisma.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'active', departmentId: 'dept-1' },
      }),
    );
    expect(res.data).toHaveLength(1);
    expect(res.data[0].employee.employeeId).toBe('EMP-001');
  });

  it('supports allEmployees=true without employeeId or departmentId', async () => {
    prisma.employee.findMany.mockResolvedValue([
      {
        id: 'emp-uuid-1',
        employeeId: 'EMP-001',
        employeeName: 'Alice',
        departmentId: null,
        subDepartmentId: null,
        workingHoursPolicyId: null,
        joiningDate: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const res = await service.list({
      allEmployees: true,
      dateFrom: new Date('2026-12-01T00:00:00.000Z'),
      dateTo: new Date('2026-12-01T00:00:00.000Z'),
    });

    expect(res.status).toBe(true);
    expect(prisma.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'active' },
      }),
    );
    expect(res.data).toHaveLength(1);
  });
});

describe('AttendanceService - Server-Time Enforcement (checkIn / checkOut)', () => {
  const employeeUuid = 'd746f3dc-23a1-472a-9a6f-9cacde25efe9';
  let prisma: any;
  let service: AttendanceService;
  const originalTz = process.env.APP_TIMEZONE;

  beforeEach(() => {
    jest.useFakeTimers();
    process.env.APP_TIMEZONE = 'Asia/Karachi';

    prisma = {
      employee: {
        findUnique: jest.fn().mockResolvedValue({
          id: employeeUuid,
          allowRemoteAttendance: true,
          location: null,
        }),
      },
      attendance: {
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const activityLogs: any = { log: jest.fn() };
    const notifications: any = {};
    service = new AttendanceService(prisma, activityLogs, notifications);

    jest
      .spyOn(service, 'create')
      .mockResolvedValue({ status: true, data: { id: 'att-new' } } as any);
    jest
      .spyOn(service, 'update')
      .mockResolvedValue({ status: true, data: { id: 'att-1' } } as any);
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalTz === undefined) {
      delete process.env.APP_TIMEZONE;
    } else {
      process.env.APP_TIMEZONE = originalTz;
    }
  });

  it('ignores spoofed client date and checkInTime and enforces server time in business timezone', async () => {
    // 2026-12-09 19:30:00 UTC === 2026-12-10 00:30:00 Asia/Karachi (+05:00)
    const serverNow = new Date('2026-12-09T19:30:00.000Z');
    jest.setSystemTime(serverNow);
    prisma.attendance.findUnique.mockResolvedValue(null);

    const res = await service.checkIn(
      {
        employeeId: employeeUuid,
        date: '2026-12-01',
        checkInTime: '2026-12-01T08:00:00.000Z',
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(prisma.attendance.findUnique).toHaveBeenCalledWith({
      where: {
        employeeId_date: {
          employeeId: employeeUuid,
          date: new Date('2026-12-10T00:00:00.000Z'),
        },
      },
    });
    expect(service.create).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: employeeUuid,
        date: new Date('2026-12-10T00:00:00.000Z'),
        checkIn: serverNow,
        status: 'present',
      }),
      { userId: 'user-1' },
    );
  });

  it('blocks duplicate checkIn when checkIn is already recorded for today', async () => {
    const serverNow = new Date('2026-12-10T04:00:00.000Z');
    jest.setSystemTime(serverNow);
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      date: new Date('2026-12-10T00:00:00.000Z'),
      checkIn: new Date('2026-12-10T03:55:00.000Z'),
      checkOut: null,
      status: 'present',
    });

    const res = await service.checkIn(
      {
        employeeId: employeeUuid,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toBe('Already checked in for today.');
    expect(service.update).not.toHaveBeenCalled();
    expect(service.create).not.toHaveBeenCalled();
  });

  it('allows checkIn on a pre-generated row where checkIn is null and marks absent as present', async () => {
    const serverNow = new Date('2026-12-10T04:00:00.000Z');
    jest.setSystemTime(serverNow);
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-pre',
      employeeId: employeeUuid,
      date: new Date('2026-12-10T00:00:00.000Z'),
      checkIn: null,
      checkOut: null,
      status: 'absent',
      isRemote: false,
      location: null,
      notes: null,
    });

    const res = await service.checkIn(
      {
        employeeId: employeeUuid,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(service.update).toHaveBeenCalledWith(
      'att-pre',
      expect.objectContaining({
        checkIn: serverNow,
        status: 'present',
      }),
      { userId: 'user-1' },
    );
  });

  it('allows new checkIn between 12:00 AM and 04:30 AM PKT on today when previous day has no open record', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    try {
      // 2026-12-23 20:00:00 UTC === 2026-12-24 01:00:00 Asia/Karachi (+05:00)
      const serverNow = new Date('2026-12-23T20:00:00.000Z');
      jest.setSystemTime(serverNow);

      prisma.attendance.findUnique
        .mockResolvedValueOnce(null) // today (2026-12-24)
        .mockResolvedValueOnce({
          id: 'att-prev-closed',
          employeeId: employeeUuid,
          date: new Date('2026-12-23T00:00:00.000Z'),
          checkIn: new Date('2026-12-23T04:00:00.000Z'),
          checkOut: new Date('2026-12-23T12:00:00.000Z'),
        });

      const res = await service.checkIn(
        { employeeId: employeeUuid },
        { userId: 'user-1' },
      );

      expect(res.status).toBe(true);
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: employeeUuid,
          date: new Date('2026-12-24T00:00:00.000Z'),
          checkIn: serverNow,
          status: 'present',
        }),
        { userId: 'user-1' },
      );
    } finally {
      process.env.APP_TIMEZONE = originalTz;
    }
  });

  it('blocks new checkIn between 12:00 AM and 04:30 AM PKT when previous shift is still open', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    try {
      // 2026-12-23 21:00:00 UTC === 2026-12-24 02:00:00 Asia/Karachi (+05:00)
      const serverNow = new Date('2026-12-23T21:00:00.000Z');
      jest.setSystemTime(serverNow);

      prisma.attendance.findUnique
        .mockResolvedValueOnce(null) // today (2026-12-24)
        .mockResolvedValueOnce({
          id: 'att-prev-open',
          employeeId: employeeUuid,
          date: new Date('2026-12-23T00:00:00.000Z'),
          checkIn: new Date('2026-12-23T10:00:00.000Z'),
          checkOut: null,
          status: 'present',
        });

      const res = await service.checkIn(
        { employeeId: employeeUuid },
        { userId: 'user-1' },
      );

      expect(res.status).toBe(false);
      expect(res.message).toBe('Please check out from your previous shift first.');
      expect(service.create).not.toHaveBeenCalled();
      expect(prisma.attendance.update).not.toHaveBeenCalled();
    } finally {
      process.env.APP_TIMEZONE = originalTz;
    }
  });

  it('marks previous open shift as missing-checkout after 04:30 AM PKT and allows today checkIn', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    try {
      // 2026-12-23 23:31:00 UTC === 2026-12-24 04:31:00 Asia/Karachi (+05:00)
      const serverNow = new Date('2026-12-23T23:31:00.000Z');
      jest.setSystemTime(serverNow);

      prisma.attendance.findUnique
        .mockResolvedValueOnce(null) // today (2026-12-24)
        .mockResolvedValueOnce({
          id: 'att-prev-open',
          employeeId: employeeUuid,
          date: new Date('2026-12-23T00:00:00.000Z'),
          checkIn: new Date('2026-12-23T10:00:00.000Z'),
          checkOut: null,
          status: 'present',
        });

      const res = await service.checkIn(
        { employeeId: employeeUuid },
        { userId: 'user-1' },
      );

      expect(res.status).toBe(true);
      expect(prisma.attendance.update).toHaveBeenCalledWith({
        where: { id: 'att-prev-open' },
        data: {
          status: 'missing-checkout',
          updatedById: 'user-1',
        },
      });
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: employeeUuid,
          date: new Date('2026-12-24T00:00:00.000Z'),
          checkIn: serverNow,
          status: 'present',
        }),
        { userId: 'user-1' },
      );
    } finally {
      process.env.APP_TIMEZONE = originalTz;
    }
  });

  it('ignores spoofed client date and checkOutTime and enforces server time', async () => {
    const serverNow = new Date('2026-12-10T12:30:00.000Z');
    const existingCheckIn = new Date('2026-12-10T04:00:00.000Z');
    jest.setSystemTime(serverNow);

    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      date: new Date('2026-12-10T00:00:00.000Z'),
      checkIn: existingCheckIn,
      checkOut: null,
      location: null,
      notes: null,
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
        date: '2026-12-05',
        checkOutTime: '2026-12-10T20:00:00.000Z',
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(prisma.attendance.findUnique).toHaveBeenCalledWith({
      where: {
        employeeId_date: {
          employeeId: employeeUuid,
          date: new Date('2026-12-10T00:00:00.000Z'),
        },
      },
    });
    expect(service.update).toHaveBeenCalledWith(
      'att-1',
      expect.objectContaining({
        checkIn: existingCheckIn,
        checkOut: serverNow,
      }),
      { userId: 'user-1' },
    );
  });

  it('ignores spoofed client date on post-midnight checkOut and attaches using server time (12:30 AM PKT)', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    try {
      // 2026-12-23 19:30:00 UTC === 2026-12-24 00:30:00 PKT
      const serverNow = new Date('2026-12-23T19:30:00.000Z');
      const prevCheckIn = new Date('2026-12-23T10:00:00.000Z'); // 15:00 PKT Dec 23
      jest.setSystemTime(serverNow);

      prisma.attendance.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'att-prev-client',
          employeeId: employeeUuid,
          date: new Date('2026-12-23T00:00:00.000Z'),
          checkIn: prevCheckIn,
          checkOut: null,
          location: null,
          notes: null,
        });

      const res = await service.checkOut(
        {
          employeeId: employeeUuid,
          date: '2026-12-20',
          checkOutTime: '2026-12-20T12:00:00.000Z',
        },
        { userId: 'user-1' },
      );

      expect(res.status).toBe(true);
      expect(prisma.attendance.findUnique).toHaveBeenNthCalledWith(1, {
        where: {
          employeeId_date: {
            employeeId: employeeUuid,
            date: new Date('2026-12-24T00:00:00.000Z'),
          },
        },
      });
      expect(prisma.attendance.findUnique).toHaveBeenNthCalledWith(2, {
        where: {
          employeeId_date: {
            employeeId: employeeUuid,
            date: new Date('2026-12-23T00:00:00.000Z'),
          },
        },
      });
      expect(service.update).toHaveBeenCalledWith(
        'att-prev-client',
        expect.objectContaining({
          checkIn: prevCheckIn,
          checkOut: serverNow,
        }),
        { userId: 'user-1' },
      );
    } finally {
      process.env.APP_TIMEZONE = originalTz;
    }
  });

  it('rejects checkOut when today record has no checkIn yet', async () => {
    const serverNow = new Date('2026-12-10T12:30:00.000Z');
    jest.setSystemTime(serverNow);

    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-pre',
      employeeId: employeeUuid,
      date: new Date('2026-12-10T00:00:00.000Z'),
      checkIn: null,
      checkOut: null,
    });

    const res = await service.checkOut(
      { employeeId: employeeUuid },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toBe(
      'Check-in record not found for today. Please check in first.',
    );
    expect(service.update).not.toHaveBeenCalled();
  });

  it('links post-midnight checkOut at 12:30 AM PKT to previous day open check-in', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    try {
      // 2026-12-10 19:30:00 UTC === 2026-12-11 00:30:00 Asia/Karachi (+05:00)
      const serverNow = new Date('2026-12-10T19:30:00.000Z');
      const prevCheckIn = new Date('2026-12-10T10:00:00.000Z'); // 15:00 PKT on Dec 10
      jest.setSystemTime(serverNow);

      prisma.attendance.findUnique
        .mockResolvedValueOnce(null) // 2026-12-11 has no record
        .mockResolvedValueOnce({
          id: 'att-prev',
          employeeId: employeeUuid,
          date: new Date('2026-12-10T00:00:00.000Z'),
          checkIn: prevCheckIn,
          checkOut: null,
          location: null,
          notes: null,
        });

      const res = await service.checkOut(
        { employeeId: employeeUuid },
        { userId: 'user-1' },
      );

      expect(res.status).toBe(true);
      expect(prisma.attendance.findUnique).toHaveBeenNthCalledWith(1, {
        where: {
          employeeId_date: {
            employeeId: employeeUuid,
            date: new Date('2026-12-11T00:00:00.000Z'),
          },
        },
      });
      expect(prisma.attendance.findUnique).toHaveBeenNthCalledWith(2, {
        where: {
          employeeId_date: {
            employeeId: employeeUuid,
            date: new Date('2026-12-10T00:00:00.000Z'),
          },
        },
      });
      expect(service.update).toHaveBeenCalledWith(
        'att-prev',
        expect.objectContaining({
          checkIn: prevCheckIn,
          checkOut: serverNow,
        }),
        { userId: 'user-1' },
      );
    } finally {
      process.env.APP_TIMEZONE = originalTz;
    }
  });

  it('links post-midnight checkOut at 04:30 AM PKT inclusive to previous day open check-in', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    try {
      // 2026-12-10 23:30:00 UTC === 2026-12-11 04:30:00 Asia/Karachi (+05:00)
      const serverNow = new Date('2026-12-10T23:30:00.000Z');
      const prevCheckIn = new Date('2026-12-10T10:00:00.000Z');
      jest.setSystemTime(serverNow);

      prisma.attendance.findUnique
        .mockResolvedValueOnce({
          id: 'att-today-empty',
          employeeId: employeeUuid,
          date: new Date('2026-12-11T00:00:00.000Z'),
          checkIn: null,
          checkOut: null,
        })
        .mockResolvedValueOnce({
          id: 'att-prev',
          employeeId: employeeUuid,
          date: new Date('2026-12-10T00:00:00.000Z'),
          checkIn: prevCheckIn,
          checkOut: null,
          location: null,
          notes: null,
        });

      const res = await service.checkOut(
        { employeeId: employeeUuid },
        { userId: 'user-1' },
      );

      expect(res.status).toBe(true);
      expect(service.update).toHaveBeenCalledWith(
        'att-prev',
        expect.objectContaining({
          checkIn: prevCheckIn,
          checkOut: serverNow,
        }),
        { userId: 'user-1' },
      );
    } finally {
      process.env.APP_TIMEZONE = originalTz;
    }
  });

  it('rejects post-midnight checkOut after 04:30 AM PKT (04:31 AM) when today has no check-in', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    try {
      // 2026-12-10 23:31:00 UTC === 2026-12-11 04:31:00 Asia/Karachi (+05:00)
      const serverNow = new Date('2026-12-10T23:31:00.000Z');
      jest.setSystemTime(serverNow);

      prisma.attendance.findUnique.mockResolvedValueOnce(null);

      const res = await service.checkOut(
        { employeeId: employeeUuid },
        { userId: 'user-1' },
      );

      expect(res.status).toBe(false);
      expect(res.message).toBe(
        'Check-in record not found for today. Please check in first.',
      );
      expect(prisma.attendance.findUnique).toHaveBeenCalledTimes(1);
      expect(service.update).not.toHaveBeenCalled();
    } finally {
      process.env.APP_TIMEZONE = originalTz;
    }
  });

  it('does not overwrite yesterday completed daytime check-out during post-midnight window', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    try {
      // 2026-12-10 20:00:00 UTC === 2026-12-11 01:00:00 Asia/Karachi (+05:00)
      const serverNow = new Date('2026-12-10T20:00:00.000Z');
      jest.setSystemTime(serverNow);

      prisma.attendance.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'att-prev-closed',
          employeeId: employeeUuid,
          date: new Date('2026-12-10T00:00:00.000Z'),
          checkIn: new Date('2026-12-10T04:00:00.000Z'), // 09:00 PKT Dec 10
          checkOut: new Date('2026-12-10T12:00:00.000Z'), // 17:00 PKT Dec 10
        });

      const res = await service.checkOut(
        { employeeId: employeeUuid },
        { userId: 'user-1' },
      );

      expect(res.status).toBe(false);
      expect(res.message).toBe(
        'Check-in record not found for today. Please check in first.',
      );
      expect(service.update).not.toHaveBeenCalled();
    } finally {
      process.env.APP_TIMEZONE = originalTz;
    }
  });

  it('allows updating a post-midnight check-out recorded earlier in the same post-midnight window', async () => {
    const originalTz = process.env.APP_TIMEZONE;
    process.env.APP_TIMEZONE = 'Asia/Karachi';
    try {
      // 2026-12-10 20:15:00 UTC === 2026-12-11 01:15:00 Asia/Karachi (+05:00)
      const serverNow = new Date('2026-12-10T20:15:00.000Z');
      const prevCheckIn = new Date('2026-12-10T10:00:00.000Z'); // 15:00 PKT Dec 10
      const firstPostMidnightOut = new Date('2026-12-10T19:30:00.000Z'); // 00:30 PKT Dec 11
      jest.setSystemTime(serverNow);

      prisma.attendance.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'att-prev-post-midnight',
          employeeId: employeeUuid,
          date: new Date('2026-12-10T00:00:00.000Z'),
          checkIn: prevCheckIn,
          checkOut: firstPostMidnightOut,
          location: null,
          notes: null,
        });

      const res = await service.checkOut(
        { employeeId: employeeUuid },
        { userId: 'user-1' },
      );

      expect(res.status).toBe(true);
      expect(service.update).toHaveBeenCalledWith(
        'att-prev-post-midnight',
        expect.objectContaining({
          checkIn: prevCheckIn,
          checkOut: serverNow,
        }),
        { userId: 'user-1' },
      );
    } finally {
      process.env.APP_TIMEZONE = originalTz;
    }
  });
});

describe('AttendanceService - 2-Late Warning Letter, Mobile APIs & HR Report', () => {
  const employeeUuid = 'emp-uuid-warn-1';
  const userId = 'user-warn-1';
  let prisma: any;
  let notifications: any;
  let service: AttendanceService;

  beforeEach(() => {
    prisma = {
      employee: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
      },
      workingHoursPolicyAssignment: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      workingHoursPolicy: {
        findUnique: jest.fn(),
      },
      attendance: {
        findMany: jest.fn(),
      },
      attendanceWarning: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        findFirst: jest.fn(),
      },
    };
    const activityLogs: any = { log: jest.fn() };
    notifications = {
      create: jest.fn().mockResolvedValue({ status: true, data: { id: 'notif-1' } }),
      sendPushToUser: jest.fn().mockResolvedValue({
        sent: true,
        successCount: 1,
        failureCount: 0,
        tokenCount: 1,
      }),
      hasNotificationForEntity: jest.fn().mockResolvedValue(false),
      markRead: jest.fn().mockResolvedValue({ status: true }),
      markRelatedAsRead: jest.fn().mockResolvedValue(undefined),
    };
    service = new AttendanceService(prisma, activityLogs, notifications);
  });

  it('does not issue warning on 2nd late arrival, and issues IVAR WARNING LETTER + push on 3rd late arrival', async () => {
    prisma.employee.findUnique
      .mockResolvedValueOnce({ workingHoursPolicyId: 'pol-1' })
      .mockResolvedValueOnce({ workingHoursPolicyId: 'pol-1' })
      .mockResolvedValueOnce({
        userId,
        employeeName: 'Ali Khan',
        employeeId: 'EMP-101',
      });
    prisma.workingHoursPolicy.findUnique.mockResolvedValue({
      id: 'pol-1',
      lateDeductionType: 'every-3-lates',
      lateDeductionPercent: 100,
    });
    prisma.attendance.findMany
      .mockResolvedValueOnce([
        { date: new Date('2026-12-03T00:00:00.000Z') },
        { date: new Date('2026-12-09T00:00:00.000Z') },
      ])
      .mockResolvedValueOnce([
        { date: new Date('2026-12-03T00:00:00.000Z') },
        { date: new Date('2026-12-09T00:00:00.000Z') },
        { date: new Date('2026-12-12T00:00:00.000Z') },
      ]);
    prisma.attendanceWarning.findUnique.mockResolvedValue(null);
    prisma.attendanceWarning.create.mockResolvedValue({
      id: 'warn-1',
      employeeId: employeeUuid,
      userId,
      yearMonth: '2026-12',
      warningType: 'LATE_ARRIVAL_2',
      lateCount: 3,
      lateDates: ['2026-12-03', '2026-12-09', '2026-12-12'],
      title: TWO_LATE_WARNING_TITLE,
      message: TWO_LATE_WARNING_MESSAGE,
    });
    prisma.attendanceWarning.update.mockResolvedValue({ id: 'warn-1' });

    // 2nd late: should NOT issue warning
    await (service as any).checkAndSendLateArrivalNotice(
      employeeUuid,
      new Date('2026-12-09T00:00:00.000Z'),
    );
    expect(prisma.attendanceWarning.create).not.toHaveBeenCalled();

    // 3rd late: should issue warning + push
    await (service as any).checkAndSendLateArrivalNotice(
      employeeUuid,
      new Date('2026-12-12T00:00:00.000Z'),
    );

    expect(prisma.attendanceWarning.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        employeeId: employeeUuid,
        userId,
        yearMonth: '2026-12',
        warningType: 'LATE_ARRIVAL_2',
        lateCount: 3,
        lateDates: ['2026-12-03', '2026-12-09', '2026-12-12'],
        title: TWO_LATE_WARNING_TITLE,
        message: TWO_LATE_WARNING_MESSAGE,
      }),
    });
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId,
        title: TWO_LATE_WARNING_TITLE,
        entityType: 'AttendanceWarning',
        entityId: 'warn-1',
      }),
    );
    expect(notifications.sendPushToUser).toHaveBeenCalledWith(
      userId,
      expect.objectContaining({
        title: TWO_LATE_WARNING_TITLE,
        data: expect.objectContaining({
          type: 'ATTENDANCE_WARNING',
          warningId: 'warn-1',
        }),
      }),
    );
    expect(prisma.attendanceWarning.update).toHaveBeenCalledWith({
      where: { id: 'warn-1' },
      data: expect.objectContaining({
        notificationId: 'notif-1',
        pushSent: true,
      }),
    });
  });

  it('does not send duplicate warning or 3-late notice on 3rd late', async () => {
    prisma.employee.findUnique
      .mockResolvedValueOnce({ workingHoursPolicyId: 'pol-1' })
      .mockResolvedValueOnce({
        userId,
        employeeName: 'Ali Khan',
        employeeId: 'EMP-101',
      });
    prisma.workingHoursPolicy.findUnique.mockResolvedValue({
      id: 'pol-1',
      lateDeductionType: 'every-3-lates',
      lateDeductionPercent: 100,
    });
    prisma.attendance.findMany.mockResolvedValue([
      { date: new Date('2026-12-03T00:00:00.000Z') },
      { date: new Date('2026-12-09T00:00:00.000Z') },
      { date: new Date('2026-12-12T00:00:00.000Z') },
    ]);
    prisma.attendanceWarning.findUnique.mockResolvedValue({ id: 'warn-1' });

    await (service as any).checkAndSendLateArrivalNotice(
      employeeUuid,
      new Date('2026-12-12T00:00:00.000Z'),
    );

    expect(prisma.attendanceWarning.create).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
    expect(notifications.sendPushToUser).not.toHaveBeenCalled();
  });

  it('returns employee warnings and unread summary via getMyWarnings', async () => {
    prisma.employee.findFirst.mockResolvedValue({
      id: employeeUuid,
      userId,
      employeeId: 'EMP-101',
      employeeName: 'Ali Khan',
    });
    const unreadWarning = {
      id: 'warn-1',
      employeeId: employeeUuid,
      title: TWO_LATE_WARNING_TITLE,
      isRead: false,
    };
    prisma.attendanceWarning.findMany.mockResolvedValue([unreadWarning]);
    prisma.attendanceWarning.count.mockResolvedValue(1);

    const res = await service.getMyWarnings({ userId });

    expect(res.status).toBe(true);
    expect(res.data?.unreadCount).toBe(1);
    expect(res.data?.latestUnread).toEqual(unreadWarning);
    expect(res.data?.warnings).toHaveLength(1);
  });

  it('marks own warning as read and syncs linked notification via markWarningAsRead', async () => {
    prisma.employee.findFirst.mockResolvedValue({
      id: employeeUuid,
      userId,
      employeeId: 'EMP-101',
      employeeName: 'Ali Khan',
    });
    prisma.attendanceWarning.findUnique.mockResolvedValue({
      id: 'warn-1',
      employeeId: employeeUuid,
      userId,
      notificationId: 'notif-1',
      isRead: false,
    });
    prisma.attendanceWarning.update.mockResolvedValue({
      id: 'warn-1',
      isRead: true,
      readAt: new Date('2026-12-09T10:00:00.000Z'),
    });

    const res = await service.markWarningAsRead('warn-1', { userId });

    expect(res.status).toBe(true);
    expect(res.data?.isRead).toBe(true);
    expect(notifications.markRead).toHaveBeenCalledWith(userId, 'notif-1');
    expect(notifications.markRelatedAsRead).toHaveBeenCalledWith(userId, {
      entityType: 'AttendanceWarning',
      entityId: 'warn-1',
    });
  });

  it('rejects markWarningAsRead when warning belongs to another employee', async () => {
    prisma.employee.findFirst.mockResolvedValue({
      id: 'other-emp',
      userId: 'other-user',
      employeeId: 'EMP-999',
      employeeName: 'Other User',
    });
    prisma.attendanceWarning.findUnique.mockResolvedValue({
      id: 'warn-1',
      employeeId: employeeUuid,
      userId,
      isRead: false,
    });

    const res = await service.markWarningAsRead('warn-1', { userId: 'other-user' });

    expect(res.status).toBe(false);
    expect(res.message).toContain('not authorized');
    expect(prisma.attendanceWarning.update).not.toHaveBeenCalled();
  });

  it('returns HR report rows and summary counts via getWarningsReport', async () => {
    prisma.attendanceWarning.findMany.mockResolvedValue([
      {
        id: 'warn-1',
        employeeId: employeeUuid,
        yearMonth: '2026-12',
        warningType: 'LATE_ARRIVAL_2',
        lateCount: 2,
        lateDates: ['2026-12-03', '2026-12-09'],
        title: TWO_LATE_WARNING_TITLE,
        message: TWO_LATE_WARNING_MESSAGE,
        isRead: true,
        readAt: new Date('2026-12-09T12:00:00.000Z'),
        pushSent: true,
        pushSentAt: new Date('2026-12-09T09:30:00.000Z'),
        pushError: null,
        issuedAt: new Date('2026-12-09T09:30:00.000Z'),
        employee: {
          id: employeeUuid,
          employeeId: 'EMP-101',
          employeeName: 'Ali Khan',
          departmentId: 'dept-1',
          subDepartmentId: null,
          designationId: 'des-1',
          contactNumber: '03001234567',
          officialEmail: 'ali@ivar.com',
          department: { id: 'dept-1', name: 'Operations' },
          subDepartment: null,
          designation: { id: 'des-1', name: 'Coordinator' },
        },
      },
    ]);

    const res = await service.getWarningsReport({ yearMonth: '2026-12' });

    expect(res.status).toBe(true);
    expect(res.summary).toEqual({ total: 1, read: 1, unread: 0, pushSent: 1 });
    expect(res.data?.[0]).toEqual(
      expect.objectContaining({
        employeeId: 'EMP-101',
        employeeName: 'Ali Khan',
        departmentName: 'Operations',
        isRead: true,
        pushSent: true,
      }),
    );
  });
});

describe('AttendanceService - Employee Journey Report & Mobile/PDF Export', () => {
  const employeeUuid = 'emp-journey-1';
  const userId = 'user-journey-1';
  let prisma: any;
  let service: AttendanceService;

  beforeEach(() => {
    prisma = {
      employee: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
      },
      attendance: { findMany: jest.fn().mockResolvedValue([]) },
      holiday: { findMany: jest.fn().mockResolvedValue([]) },
      leaveApplication: { findMany: jest.fn().mockResolvedValue([]) },
      workingHoursPolicyAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      workingHoursPolicy: { findMany: jest.fn().mockResolvedValue([]) },
      department: { findMany: jest.fn().mockResolvedValue([]) },
      subDepartment: { findMany: jest.fn().mockResolvedValue([]) },
      attendanceWarning: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const activityLogs: any = { log: jest.fn() };
    const notifications: any = {};
    service = new AttendanceService(prisma, activityLogs, notifications);
  });

  it('computes all Employee Journey fields including Day, Notes, H:MM Working Hours, Warning Letter Status, and Remarks', async () => {
    prisma.employee.findMany.mockResolvedValue([
      {
        id: employeeUuid,
        employeeId: 'IVAR-0003',
        employeeName: 'Kashan Ali',
        departmentId: 'dept-erp',
        subDepartmentId: null,
        workingHoursPolicyId: null,
        joiningDate: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);
    prisma.department.findMany.mockResolvedValue([
      { id: 'dept-erp', name: 'ERP' },
    ]);
    prisma.attendance.findMany.mockResolvedValue([
      {
        id: 'att-dec-1',
        employeeId: employeeUuid,
        date: new Date('2026-12-01T00:00:00.000Z'),
        status: 'present',
        checkIn: new Date('2026-12-01T05:25:00.000Z'),
        checkOut: new Date('2026-12-01T15:00:00.000Z'),
        workingHours: 9.5833,
        overtimeHours: 1,
        lateMinutes: 0,
        earlyLeaveMinutes: 0,
        notes: 'Client visit completed',
      },
      {
        id: 'att-dec-3',
        employeeId: employeeUuid,
        date: new Date('2026-12-03T00:00:00.000Z'),
        status: 'late',
        checkIn: new Date('2026-12-03T05:31:00.000Z'),
        checkOut: new Date('2026-12-03T13:00:00.000Z'),
        workingHours: 7.4833,
        overtimeHours: 0,
        lateMinutes: 1,
        earlyLeaveMinutes: 0,
        notes: 'Traffic delay',
      },
      {
        id: 'att-dec-7',
        employeeId: employeeUuid,
        date: new Date('2026-12-07T00:00:00.000Z'),
        status: 'late',
        checkIn: new Date('2026-12-07T05:32:00.000Z'),
        checkOut: new Date('2026-12-07T12:59:00.000Z'),
        workingHours: 7.45,
        overtimeHours: 0,
        lateMinutes: 2,
        earlyLeaveMinutes: 1,
        notes: 'Informed manager',
      },
    ]);
    prisma.attendanceWarning.findMany.mockResolvedValue([
      {
        id: 'warn-dec',
        employeeId: employeeUuid,
        yearMonth: '2026-12',
        warningType: 'LATE_ARRIVAL_2',
        lateCount: 3,
        lateDates: ['2026-12-03', '2026-12-04', '2026-12-07'],
        isRead: false,
        issuedAt: new Date('2026-12-07T05:35:00.000Z'),
      },
    ]);

    const res: any = await service.getEmployeeJourneyReport({
      employeeId: employeeUuid,
      dateFrom: '2026-12-01',
      dateTo: '2026-12-07',
    });

    expect(res.status).toBe(true);
    expect(res.data.records).toHaveLength(7);

    const dec1 = res.data.records.find((r: any) => r.date === '2026-12-01');
    expect(dec1).toEqual(
      expect.objectContaining({
        employeeId: 'IVAR-0003',
        employeeName: 'Kashan Ali',
        departmentName: 'ERP',
        dateFormatted: '01-Dec-2026',
        day: 'Tuesday',
        workingHoursFormatted: '9:35',
        lateMinutes: 0,
        checkInStatus: 'On Time',
        earlyCheckoutMinutes: 0,
        overtimeMinutes: 60,
        warningLetterIssued: false,
        warningLetterStatus: 'Not Issued (Confirm)',
        remarks: '',
        notes: 'Client visit completed',
      }),
    );

    const dec3 = res.data.records.find((r: any) => r.date === '2026-12-03');
    expect(dec3).toEqual(
      expect.objectContaining({
        day: 'Thursday',
        workingHoursFormatted: '7:29',
        lateMinutes: 1,
        checkInStatus: 'Late',
        warningLetterIssued: false,
        warningLetterStatus: 'Not Issued (Confirm)',
        remarks: 'Late arrival',
        notes: 'Traffic delay',
      }),
    );

    const dec7 = res.data.records.find((r: any) => r.date === '2026-12-07');
    expect(dec7).toEqual(
      expect.objectContaining({
        day: 'Monday',
        workingHoursFormatted: '7:27',
        lateMinutes: 2,
        earlyCheckoutMinutes: 1,
        checkInStatus: 'Late',
        warningLetterIssued: true,
        warningLetterAcknowledged: false,
        warningLetterStatus: 'Warning Letter Issued (Unread)',
        remarks: 'Late arrival - review warning policy',
        notes: 'Informed manager',
      }),
    );
  });

  it('returns PDF download path and HRMS web portal URL for mobile app via getMyEmployeeJourneyReport', async () => {
    prisma.employee.findFirst.mockResolvedValue({
      id: employeeUuid,
      userId,
      employeeId: 'IVAR-0003',
      employeeName: 'Kashan Ali',
    });
    prisma.employee.findMany.mockResolvedValue([
      {
        id: employeeUuid,
        employeeId: 'IVAR-0003',
        employeeName: 'Kashan Ali',
        departmentId: null,
        subDepartmentId: null,
        workingHoursPolicyId: null,
        joiningDate: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const res: any = await service.getMyEmployeeJourneyReport(
      { userId },
      { dateFrom: '2026-12-01', dateTo: '2026-12-15' },
    );

    expect(res.status).toBe(true);
    expect(res.data.actions.pdfDownloadPath).toBe(
      '/api/attendances/journey/my/pdf?dateFrom=2026-12-01&dateTo=2026-12-15',
    );
    expect(res.data.actions.webPortalUrl).toContain(
      `/hr/attendance/view?employeeId=${employeeUuid}&fromDate=2026-12-01&toDate=2026-12-15`,
    );
  });

  it('builds PDF HTML template with IVAR banner, Day & Notes columns, and yellow highlights', () => {
    const exporter = new AttendanceJourneyExportService();
    const html = exporter.buildHtmlReport({
      dateFrom: '2026-12-01',
      dateTo: '2026-12-07',
      dateFromFormatted: '01-Dec-2026',
      dateToFormatted: '07-Dec-2026',
      summary: {
        totalDays: 1,
        employeeCount: 1,
        present: 1,
        absent: 0,
        lateDays: 1,
        earlyCheckouts: 1,
        leaves: 0,
        holidays: 0,
        weeklyOffs: 0,
        warningLettersIssued: 1,
        totalWorkingMinutes: 447,
        totalOvertimeMinutes: 0,
      },
      records: [
        {
          serialNo: 1,
          id: 'att-dec-7',
          employeeUuid,
          employeeId: 'IVAR-0003',
          employeeName: 'Kashan Ali',
          departmentName: 'ERP',
          date: '2026-12-07',
          dateFormatted: '07-Dec-2026',
          day: 'Monday',
          checkInFormatted: '10:32 AM',
          checkOutFormatted: '05:59 PM',
          workingHours: 7.45,
          workingMinutes: 447,
          workingHoursFormatted: '7:27',
          lateMinutes: 2,
          checkInStatus: 'Late',
          earlyCheckoutMinutes: 1,
          overtimeMinutes: 0,
          warningLetterIssued: true,
          warningLetterAcknowledged: false,
          warningLetterStatus: 'Warning Letter Issued (Unread)',
          remarks: 'Late arrival - review warning policy',
          notes: 'Informed manager',
          status: 'late',
        },
      ],
    });

    expect(html).toContain('IVAR - EMPLOYEE ATTENDANCE JOURNEY');
    expect(html).toContain('<th>Day</th>');
    expect(html).toContain('<th>Notes</th>');
    expect(html).toContain('<th>Warning Letter Status</th>');
    expect(html).toContain('Monday');
    expect(html).toContain('Informed manager');
    expect(html).toContain('background-color:#ffff00; color:#dc2626; font-weight:700;');
    expect(html).toContain('Warning Letter Issued');
  });

  it('builds CSV export buffer with Day and Notes columns and queues background job with ExportHistory', async () => {
    const queueMock: any = { add: jest.fn().mockResolvedValue({}) };
    const prismaMock: any = {
      getTenantId: jest.fn().mockReturnValue('tenant-1'),
      getTenantDbUrl: jest.fn().mockReturnValue('postgres://tenant'),
      exportHistory: { create: jest.fn().mockResolvedValue({}) },
    };
    const exporter = new AttendanceJourneyExportService(
      queueMock,
      prismaMock,
    );

    const csv = exporter
      .buildJourneyCsvBuffer({
        dateFrom: '2026-12-01',
        dateTo: '2026-12-07',
        dateFromFormatted: '01-Dec-2026',
        dateToFormatted: '07-Dec-2026',
        summary: {
          totalDays: 1,
          employeeCount: 1,
          present: 1,
          absent: 0,
          lateDays: 1,
          earlyCheckouts: 0,
          leaves: 0,
          holidays: 0,
          weeklyOffs: 0,
          warningLettersIssued: 1,
          totalWorkingMinutes: 447,
          totalOvertimeMinutes: 0,
        },
        records: [
          {
            serialNo: 1,
            id: 'att-dec-7',
            employeeUuid,
            employeeId: 'IVAR-0003',
            employeeName: 'Kashan Ali',
            departmentName: 'ERP',
            date: '2026-12-07',
            dateFormatted: '07-Dec-2026',
            day: 'Monday',
            checkInFormatted: '10:32 AM',
            checkOutFormatted: '05:59 PM',
            workingHours: 7.45,
            workingMinutes: 447,
            workingHoursFormatted: '7:27',
            lateMinutes: 2,
            checkInStatus: 'Late',
            earlyCheckoutMinutes: 0,
            overtimeMinutes: 0,
            warningLetterIssued: true,
            warningLetterAcknowledged: true,
            warningLetterStatus: 'Warning Letter Issued (Acknowledged)',
            remarks: 'Late arrival - review warning policy',
            notes: 'Informed manager',
            status: 'late',
          },
        ],
      })
      .toString('utf-8');

    expect(csv).toContain('"Employee ID","Employee Name","Department","Date","Day"');
    expect(csv).toContain('"Warning Letter Status","Remarks","Notes"');
    expect(csv).toContain('"Monday"');
    expect(csv).toContain('"Warning Letter Issued (Acknowledged)"');
    expect(csv).toContain('"Informed manager"');

    const queued = await exporter.queueExport({
      userId,
      employeeId: employeeUuid,
      dateFrom: '2026-12-01',
      dateTo: '2026-12-07',
      format: 'csv',
    });

    expect(queued.jobId).toBeTruthy();
    expect(prismaMock.exportHistory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          id: queued.jobId,
          userId,
          moduleName: 'EMPLOYEE_JOURNEY_REPORT',
          status: 'PENDING',
        }),
      }),
    );
    expect(queueMock.add).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: queued.jobId,
        userId,
        format: 'csv',
      }),
      expect.objectContaining({ jobId: queued.jobId }),
    );
  });

  it('generates a valid PDF buffer via pdfkit without launching Chromium', async () => {
    const exporter = new AttendanceJourneyExportService();
    const pdfBuffer = await exporter.generateJourneyPdfBuffer({
      dateFrom: '2026-12-01',
      dateTo: '2026-12-07',
      dateFromFormatted: '01-Dec-2026',
      dateToFormatted: '07-Dec-2026',
      summary: {
        totalDays: 1,
        employeeCount: 1,
        present: 1,
        absent: 0,
        lateDays: 1,
        earlyCheckouts: 1,
        leaves: 0,
        holidays: 0,
        weeklyOffs: 0,
        warningLettersIssued: 1,
        totalWorkingMinutes: 447,
        totalOvertimeMinutes: 0,
      },
      records: [
        {
          serialNo: 1,
          id: 'att-dec-7',
          employeeUuid,
          employeeId: 'IVAR-0003',
          employeeName: 'Kashan Ali',
          departmentName: 'ERP',
          date: '2026-12-07',
          dateFormatted: '07-Dec-2026',
          day: 'Monday',
          checkInFormatted: '10:32 AM',
          checkOutFormatted: '05:59 PM',
          workingHours: 7.45,
          workingMinutes: 447,
          workingHoursFormatted: '7:27',
          lateMinutes: 2,
          checkInStatus: 'Late',
          earlyCheckoutMinutes: 1,
          overtimeMinutes: 0,
          warningLetterIssued: true,
          warningLetterAcknowledged: false,
          warningLetterStatus: 'Warning Letter Issued (Unread)',
          remarks: 'Late arrival - review warning policy',
          notes: 'Informed manager',
          status: 'late',
        },
      ],
    });

    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdfBuffer.length).toBeGreaterThan(1000);
  });
});
