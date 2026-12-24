import { Decimal } from '@prisma/client/runtime/client';
import { AttendanceService } from '../attendance/attendance.service';
import { PayrollService } from '../payroll/payroll.service';

describe('HR Working Hours Policy Rules (Attendance & Payroll)', () => {
  const createOfficePolicy = (overrides: Record<string, any> = {}) => ({
    id: 'policy-office-1',
    name: 'Office Shift 1 (9:00 AM - 5:00 PM)',
    startWorkingHours: '09:00',
    endWorkingHours: '17:00',
    startBreakTime: null,
    endBreakTime: null,
    halfDayStartTime: '12:00',
    lateStartTime: '09:15',
    lateDeductionType: 'every-3-lates',
    applyDeductionAfterLates: 1,
    lateDeductionPercent: 100,
    monthlyRequiredHours: null,
    halfDayDeductionType: 'percentage',
    applyDeductionAfterHalfDays: 0,
    halfDayDeductionAmount: 50,
    shortDayDeductionType: null,
    applyDeductionAfterShortDays: null,
    shortDayDeductionAmount: null,
    overtimeRate: 1.5,
    gazzetedOvertimeRate: 2,
    otStartsAt: '18:00',
    dayOverrides: [
      {
        days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
        enabled: true,
        overrideHours: false,
        startTime: '',
        endTime: '',
        overrideBreak: false,
        startBreakTime: '',
        endBreakTime: '',
        dayType: 'full',
      },
      {
        days: ['saturday'],
        enabled: true,
        overrideHours: true,
        startTime: '10:00',
        endTime: '14:00',
        overrideBreak: false,
        startBreakTime: '',
        endBreakTime: '',
        dayType: 'half',
      },
      {
        days: ['sunday'],
        enabled: false,
        overrideHours: false,
        startTime: '',
        endTime: '',
        overrideBreak: false,
        startBreakTime: '',
        endBreakTime: '',
        dayType: 'off',
      },
    ],
    status: 'active',
    isDefault: false,
    ...overrides,
  });

  const makeAttendanceService = (policy: any) => {
    const prismaMock: any = {
      employee: {
        findUnique: jest.fn().mockResolvedValue({ workingHoursPolicyId: policy.id }),
      },
      workingHoursPolicyAssignment: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      workingHoursPolicy: {
        findUnique: jest.fn().mockResolvedValue(policy),
      },
    };
    const activityLogsMock: any = { log: jest.fn() };
    const notificationsMock: any = {
      hasNotificationForEntity: jest.fn(),
      create: jest.fn(),
    };
    return new AttendanceService(prismaMock, activityLogsMock, notificationsMock);
  };

  const makePayrollService = (attendanceRows: any[], holidays: any[] = []) => {
    const prismaMock: any = {
      attendance: {
        findMany: jest.fn().mockResolvedValue(attendanceRows),
      },
      overtimeRequest: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const dummy: any = {};
    return new PayrollService(
      prismaMock,
      dummy,
      dummy,
      dummy,
      dummy,
      dummy,
      dummy,
    );
  };

  describe('AttendanceService policy evaluation', () => {
    it('enforces grace cutoff (lateStartTime), halfDayStartTime, dayOverrides, and otStartsAt', async () => {
      const policy = createOfficePolicy();
      const service = makeAttendanceService(policy) as any;

      // Monday 2026-11-30
      const monday = new Date('2026-11-30T00:00:00.000Z');

      // Within grace (09:10) -> 0 late minutes
      const onTime = await service.calculateOvertime(
        'emp-1',
        monday,
        new Date(2026, 10, 30, 9, 10),
        new Date(2026, 10, 30, 17, 30),
      );
      expect(onTime.lateMinutes).toBe(0);
      expect(onTime.isHalfDayArrival).toBe(false);
      // 17:30 is before otStartsAt (18:00), so regular OT is 0
      expect(Number(onTime.overtimeHours)).toBe(0);

      // After grace (09:30) and checkout at 19:30 -> 15 late mins, 1.5h OT
      const lateWithOt = await service.calculateOvertime(
        'emp-1',
        monday,
        new Date(2026, 10, 30, 9, 30),
        new Date(2026, 10, 30, 19, 30),
      );
      expect(lateWithOt.lateMinutes).toBe(15);
      expect(lateWithOt.isHalfDayArrival).toBe(false);
      expect(Number(lateWithOt.overtimeHours)).toBeCloseTo(1.5, 5);

      // Arrival after halfDayStartTime (12:30 > 12:00) -> isHalfDayArrival = true
      const halfDay = await service.calculateOvertime(
        'emp-1',
        monday,
        new Date(2026, 10, 30, 12, 30),
        new Date(2026, 10, 30, 17, 0),
      );
      expect(halfDay.isHalfDayArrival).toBe(true);

      // Saturday 2026-11-28 (overrideHours 10:00 - 14:00)
      const saturday = new Date('2026-11-28T00:00:00.000Z');
      const satEval = service.evaluateCheckInPolicy(
        policy,
        saturday,
        new Date(2026, 10, 28, 10, 10),
      );
      expect(satEval.isDayOff).toBe(false);
      expect(satEval.expectedHours).toBe(4);
      expect(satEval.lateMinutes).toBe(10);

      // Sunday 2026-11-29 (disabled / off day)
      const sunday = new Date('2026-11-29T00:00:00.000Z');
      const sunOt = await service.calculateOvertime(
        'emp-1',
        sunday,
        new Date(2026, 10, 29, 10, 0),
        new Date(2026, 10, 29, 15, 0),
      );
      expect(sunOt.lateMinutes).toBe(0);
      expect(Number(sunOt.workingHours)).toBe(5);
      expect(Number(sunOt.overtimeHours)).toBe(5);
    });

    it('subtracts break duration only for overlapping break window', async () => {
      const policy = createOfficePolicy({
        startBreakTime: '13:00',
        endBreakTime: '14:00',
      });
      const service = makeAttendanceService(policy) as any;
      const monday = new Date('2026-11-30T00:00:00.000Z');

      // Full shift spanning 13:00-14:00 break -> 8 - 1 = 7h
      const fullDay = await service.calculateOvertime(
        'emp-1',
        monday,
        new Date(2026, 10, 30, 9, 0),
        new Date(2026, 10, 30, 17, 0),
      );
      expect(fullDay.breakDuration).toBe(60);
      expect(Number(fullDay.workingHours)).toBe(7);

      // Morning-only work before break (09:00-12:00) -> 3h, 0m break
      const morningOnly = await service.calculateOvertime(
        'emp-1',
        monday,
        new Date(2026, 10, 30, 9, 0),
        new Date(2026, 10, 30, 12, 0),
      );
      expect(morningOnly.breakDuration).toBe(0);
      expect(Number(morningOnly.workingHours)).toBe(3);
    });

    it('disables regular overtime when otStartsAt or overtimeRate is null', async () => {
      const policy = createOfficePolicy({ otStartsAt: null });
      const service = makeAttendanceService(policy) as any;
      const monday = new Date('2026-11-30T00:00:00.000Z');

      const result = await service.calculateOvertime(
        'emp-1',
        monday,
        new Date(2026, 10, 30, 9, 0),
        new Date(2026, 10, 30, 20, 0),
      );
      expect(Number(result.overtimeHours)).toBe(0);
    });

    it('calculates 3:00 PM - 12:00 AM shift metrics accurately for post-midnight check-outs up to 4:30 AM', async () => {
      const policy = createOfficePolicy({
        startWorkingHours: '15:00',
        endWorkingHours: '00:00',
        lateStartTime: '15:15',
        halfDayStartTime: '19:00',
        otStartsAt: '00:00',
      });
      const service = makeAttendanceService(policy) as any;
      const monday = new Date('2026-11-30T00:00:00.000Z');

      // 3:00 PM Nov 30 -> 12:30 AM Dec 1 (9.5h working, 0.5h OT, 0 early leave)
      const halfPastMidnight = await service.calculateOvertime(
        'emp-1',
        monday,
        new Date('2026-11-30T10:00:00.000Z'), // 15:00 PKT
        new Date('2026-11-30T19:30:00.000Z'), // 00:30 PKT next day
      );
      expect(halfPastMidnight.lateMinutes).toBe(0);
      expect(halfPastMidnight.earlyLeaveMinutes).toBe(0);
      expect(Number(halfPastMidnight.workingHours)).toBeCloseTo(9.5, 4);
      expect(Number(halfPastMidnight.overtimeHours)).toBeCloseTo(0.5, 4);

      // 3:00 PM Nov 30 -> 4:30 AM Dec 1 (13.5h working, 4.5h OT, 0 early leave)
      const fourThirtyAm = await service.calculateOvertime(
        'emp-1',
        monday,
        new Date('2026-11-30T10:00:00.000Z'), // 15:00 PKT
        new Date('2026-11-30T23:30:00.000Z'), // 04:30 PKT next day
      );
      expect(fourThirtyAm.lateMinutes).toBe(0);
      expect(fourThirtyAm.earlyLeaveMinutes).toBe(0);
      expect(Number(fourThirtyAm.workingHours)).toBeCloseTo(13.5, 4);
      expect(Number(fourThirtyAm.overtimeHours)).toBeCloseTo(4.5, 4);
    });
  });

  describe('PayrollService deductions & overtime calculation', () => {
    it('calculates every-3-lates after 1st late and half-day from 1st half-day', async () => {
      const policy = createOfficePolicy();
      const attendances = [
        // 4 lates in Nov 2026 -> 1 exempted, 3 chargeable -> 1 day deduction
        { date: new Date('2026-11-02T00:00:00.000Z'), status: 'present', lateMinutes: 10 },
        { date: new Date('2026-11-03T00:00:00.000Z'), status: 'present', lateMinutes: 15 },
        { date: new Date('2026-11-04T00:00:00.000Z'), status: 'late', lateMinutes: 20 },
        { date: new Date('2026-11-05T00:00:00.000Z'), status: 'present', lateMinutes: 5 },
        // 1 half-day -> 50% of 1 day salary
        { date: new Date('2026-11-06T00:00:00.000Z'), status: 'half-day', lateMinutes: 190 },
      ];
      const service = makePayrollService(attendances) as any;
      const effectiveStart = new Date(2026, 10, 1, 0, 0, 0, 0);
      const effectiveEnd = new Date(2026, 10, 30, 23, 59, 59, 999);

      const res = await service.calculateAttendanceDeductions(
        { id: 'emp-1', leaveApplications: [], overtimeApplicable: true },
        '11',
        '2026',
        policy,
        [],
        new Decimal(30000), // Nov 2026 has 25 working days (5 Sundays off) -> perDay = 1200
        [],
        effectiveStart,
        effectiveEnd,
        30,
      );

      expect(res.attendanceBreakup.late.count).toBe(4);
      expect(res.attendanceBreakup.late.chargeableCount).toBe(3);
      expect(res.attendanceBreakup.late.amount).toBe(1200);
      expect(res.attendanceBreakup.halfDay.count).toBe(1);
      expect(res.attendanceBreakup.halfDay.amount).toBe(600);
      expect(res.attendanceDeduction.toNumber()).toBe(1800);
    });

    it('treats missing-checkout records as absent in payroll deductions until corrected via attendance request', async () => {
      const policy = createOfficePolicy();
      const attendances = [
        {
          date: new Date('2026-11-02T00:00:00.000Z'),
          status: 'missing-checkout',
          checkIn: new Date('2026-11-02T10:00:00.000Z'),
          checkOut: null,
          lateMinutes: 0,
        },
        {
          date: new Date('2026-11-03T00:00:00.000Z'),
          status: 'present',
          checkIn: new Date('2026-11-03T10:00:00.000Z'),
          checkOut: null, // open past 04:30 AM cutoff -> missing checkout -> absent
          lateMinutes: 0,
        },
      ];
      const service = makePayrollService(attendances) as any;
      const effectiveStart = new Date(2026, 10, 1, 0, 0, 0, 0);
      const effectiveEnd = new Date(2026, 10, 30, 23, 59, 59, 999);

      const res = await service.calculateAttendanceDeductions(
        { id: 'emp-1', leaveApplications: [], overtimeApplicable: true },
        '11',
        '2026',
        policy,
        [],
        new Decimal(30000), // perDay = 1200
        [],
        effectiveStart,
        effectiveEnd,
        30,
      );

      expect(res.attendanceBreakup.absent.count).toBe(2);
      expect(res.attendanceBreakup.absent.amount).toBe(2400);
      expect(res.attendanceDeduction.toNumber()).toBe(2400);
    });

    it('calculates monthly-hours shortfall and respects year-2000 recurring holidays', async () => {
      const shopPolicy = createOfficePolicy({
        id: 'policy-shop-1',
        name: 'Shop Shift 1 (12:00 PM - 9:00 PM)',
        startWorkingHours: '12:00',
        endWorkingHours: '21:00',
        halfDayStartTime: null,
        lateStartTime: null,
        lateDeductionType: 'monthly-hours',
        applyDeductionAfterLates: null,
        lateDeductionPercent: null,
        monthlyRequiredHours: null,
        halfDayDeductionType: null,
        applyDeductionAfterHalfDays: null,
        halfDayDeductionAmount: null,
        otStartsAt: '21:00',
        overtimeRate: 1.5,
        gazzetedOvertimeRate: 2,
      });

      // Nov 9 is stored as year 2000 recurring holiday (Iqbal Day)
      const holidays = [
        {
          id: 'hol-1',
          name: 'Iqbal Day',
          dateFrom: new Date('2000-11-09T00:00:00.000Z'),
          dateTo: new Date('2000-11-09T00:00:00.000Z'),
          isDeleted: false,
        },
      ];

      const attendances = [
        // Worked 8h on Nov 2 (Monday, 9h shift) -> 1h short
        {
          id: 'att-1',
          date: new Date('2026-11-02T00:00:00.000Z'),
          status: 'present',
          workingHours: new Decimal(8),
          overtimeHours: new Decimal(0),
          checkIn: new Date(2026, 10, 2, 13, 0),
          checkOut: new Date(2026, 10, 2, 21, 0),
        },
        // Worked 5h on Nov 9 (Public Holiday!) -> should NOT add short hours, should pay Gazzeted OT
        {
          id: 'att-2',
          date: new Date('2026-11-09T00:00:00.000Z'),
          status: 'present',
          workingHours: new Decimal(5),
          overtimeHours: new Decimal(5),
          checkIn: new Date(2026, 10, 9, 12, 0),
          checkOut: new Date(2026, 10, 9, 17, 0),
        },
        // Worked 9h on Nov 30 (last day of month) -> must be included in query
        {
          id: 'att-3',
          date: new Date('2026-11-30T00:00:00.000Z'),
          status: 'present',
          workingHours: new Decimal(9),
          overtimeHours: new Decimal(0),
          checkIn: new Date(2026, 10, 30, 12, 0),
          checkOut: new Date(2026, 10, 30, 21, 0),
        },
      ];

      const service = makePayrollService(attendances, holidays) as any;
      const effectiveStart = new Date(2026, 10, 1, 0, 0, 0, 0);
      const effectiveEnd = new Date(2026, 10, 30, 23, 59, 59, 999);

      const ded = await service.calculateAttendanceDeductions(
        { id: 'emp-1', leaveApplications: [], overtimeApplicable: true },
        '11',
        '2026',
        shopPolicy,
        [],
        new Decimal(27000), // Nov 2026 has 24 working days (5 Sun + Nov 9 holiday) -> perDay = 1125 -> hourly = 125
        holidays,
        effectiveStart,
        effectiveEnd,
        30,
      );

      expect(ded.attendanceBreakup.shortHours.expectedHours).toBe(18);
      expect(ded.attendanceBreakup.shortHours.workedHours).toBe(17);
      expect(ded.attendanceBreakup.shortHours.shortHours).toBe(1);
      expect(ded.attendanceBreakup.shortHours.amount).toBe(125);

      const ot = await service.calculateOvertime(
        { id: 'emp-1', overtimeApplicable: true },
        '11',
        '2026',
        shopPolicy,
        [],
        new Decimal(27000), // 24 working days, 9h shift -> hourlyRate = 27000 / 24 / 9 = 125
        new Date(2026, 10, 1),
        new Date(2026, 10, 30),
        holidays,
      );

      // Nov 9 (5h * 125 * 2x = 1250)
      expect(ot.overtimeAmount.toNumber()).toBe(1250);
      expect(ot.overtimeBreakup).toHaveLength(1);
      expect(ot.overtimeBreakup[0].type).toBe('holiday');
    });

    it('nets daily hours and pays monthly surplus overtime for 6h and 9h shop policies', async () => {
      const shopPolicy6h = createOfficePolicy({
        id: 'policy-shop-6h',
        name: 'Shop Shift (6 Hours)',
        startWorkingHours: '12:00',
        endWorkingHours: '18:00',
        halfDayStartTime: null,
        lateStartTime: null,
        lateDeductionType: 'monthly-hours',
        applyDeductionAfterLates: null,
        lateDeductionPercent: null,
        monthlyRequiredHours: null,
        halfDayDeductionType: null,
        applyDeductionAfterHalfDays: null,
        halfDayDeductionAmount: null,
        otStartsAt: '18:00',
        overtimeRate: 1.5,
        gazzetedOvertimeRate: 2,
      });

      const attendances = [
        // Mon Nov 2: worked 5h (1h short)
        {
          id: 'att-1',
          date: new Date('2026-11-02T00:00:00.000Z'),
          status: 'present',
          workingHours: new Decimal(5),
          overtimeHours: new Decimal(0),
          checkIn: new Date(2026, 10, 2, 13, 0),
          checkOut: new Date(2026, 10, 2, 18, 0),
        },
        // Tue Nov 3: worked 10h (4h extra -> 1h covers Nov 2 short, 3h net surplus!)
        {
          id: 'att-2',
          date: new Date('2026-11-03T00:00:00.000Z'),
          status: 'present',
          workingHours: new Decimal(10),
          overtimeHours: new Decimal(4),
          checkIn: new Date(2026, 10, 3, 12, 0),
          checkOut: new Date(2026, 10, 3, 22, 0),
        },
      ];

      const service = makePayrollService(attendances) as any;
      const effectiveStart = new Date(2026, 10, 1, 0, 0, 0, 0);
      const effectiveEnd = new Date(2026, 10, 30, 23, 59, 59, 999);

      // Total expected = 2 * 6 = 12h, Total worked = 5 + 10 = 15h -> shortHours = 0, surplus = 3h
      const ded = await service.calculateAttendanceDeductions(
        { id: 'emp-1', leaveApplications: [], overtimeApplicable: true },
        '11',
        '2026',
        shopPolicy6h,
        [],
        new Decimal(18000), // perDay = 600 -> 6h shift hourly = 100
        [],
        effectiveStart,
        effectiveEnd,
        30,
      );

      expect(ded.attendanceBreakup.shortHours.expectedHours).toBe(12);
      expect(ded.attendanceBreakup.shortHours.workedHours).toBe(15);
      expect(ded.attendanceBreakup.shortHours.shortHours).toBe(0);
      expect(ded.attendanceBreakup.shortHours.amount).toBe(0);
      expect(ded.attendanceDeduction.toNumber()).toBe(0);

      const ot = await service.calculateOvertime(
        { id: 'emp-1', leaveApplications: [], overtimeApplicable: true },
        '11',
        '2026',
        shopPolicy6h,
        [],
        new Decimal(18000), // 25 working days, 6h shift -> hourlyRate = 18000 / 25 / 6 = 120
        new Date(2026, 10, 1),
        new Date(2026, 10, 30),
        [],
        effectiveStart,
        effectiveEnd,
        30,
      );

      // 3h surplus * 120 * 1.5x = 540
      expect(ot.overtimeAmount.toNumber()).toBe(540);
      expect(ot.overtimeBreakup).toHaveLength(1);
      expect(ot.overtimeBreakup[0].type).toBe('monthly_surplus');
      expect(ot.overtimeBreakup[0].weekdayHours).toBe(3);
    });

    it('calculates fixed monthlyRequiredHours shortfall and surplus correctly', async () => {
      const fixedShopPolicy = createOfficePolicy({
        id: 'policy-shop-fixed',
        name: 'Shop Fixed 15h Test',
        startWorkingHours: '12:00',
        endWorkingHours: '21:00',
        halfDayStartTime: null,
        lateStartTime: null,
        lateDeductionType: 'monthly-hours',
        monthlyRequiredHours: 15,
        halfDayDeductionType: null,
        otStartsAt: null,
        overtimeRate: 2,
        gazzetedOvertimeRate: 2,
      });

      const attendances = [
        {
          id: 'att-1',
          date: new Date('2026-11-02T00:00:00.000Z'),
          status: 'present',
          workingHours: new Decimal(10),
          overtimeHours: new Decimal(0),
          checkIn: new Date(2026, 10, 2, 12, 0),
          checkOut: new Date(2026, 10, 2, 22, 0),
        },
        {
          id: 'att-2',
          date: new Date('2026-11-03T00:00:00.000Z'),
          status: 'present',
          workingHours: new Decimal(9),
          overtimeHours: new Decimal(0),
          checkIn: new Date(2026, 10, 3, 12, 0),
          checkOut: new Date(2026, 10, 3, 21, 0),
        },
      ];

      const service = makePayrollService(attendances) as any;
      const effectiveStart = new Date(2026, 10, 1, 0, 0, 0, 0);
      const effectiveEnd = new Date(2026, 10, 30, 23, 59, 59, 999);

      // Required = 15h, Worked = 19h -> surplus = 4h, 25 working days & 9h shift rate = 27000/25/9 = 120 -> OT = 4 * 120 * 2 = 960
      const ot = await service.calculateOvertime(
        { id: 'emp-1', leaveApplications: [], overtimeApplicable: true },
        '11',
        '2026',
        fixedShopPolicy,
        [],
        new Decimal(27000),
        new Date(2026, 10, 1),
        new Date(2026, 10, 30),
        [],
        effectiveStart,
        effectiveEnd,
        30,
      );

      expect(ot.overtimeAmount.toNumber()).toBe(960);
      expect(ot.overtimeBreakup[0].weekdayHours).toBe(4);
    });
  });
});
