import { LeaveEncashmentService } from './leave-encashment.service';

describe('LeaveEncashmentService (Mobile & Web Workflow)', () => {
  const empUserId = 'user-emp-1';
  const hrUserId = 'user-hr-1';
  const ceoUserId = 'user-ceo-1';
  const otherUserId = 'user-other-1';
  const empRecordId = 'emp-uuid-1';
  const leaveTypeId = 'lt-annual';

  let prisma: any;
  let prismaMaster: any;
  let activityLogs: any;
  let notifications: any;
  let leaveApplication: any;
  let service: LeaveEncashmentService;

  const baseEmployee = {
    id: empRecordId,
    employeeId: 'IVAR-001',
    employeeName: 'Ali Khan',
    userId: empUserId,
    departmentId: 'dept-1',
    subDepartmentId: 'sub-1',
    reportingManager: null,
    employeeSalary: 100000,
  };

  const baseBalance = {
    status: true,
    data: {
      employeeId: empRecordId,
      employeeName: 'Ali Khan',
      leaveBalances: [
        {
          leaveTypeId,
          leaveTypeName: 'Annual Leave',
          totalLeaves: 20,
          usedLeaves: 4,
          encashedLeaves: 2,
          pendingEncashmentLeaves: 1,
          remainingLeaves: 14,
          availableLeaves: 13,
        },
      ],
    },
  };

  beforeEach(() => {
    prisma = {
      employee: {
        findFirst: jest.fn().mockResolvedValue(baseEmployee),
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([baseEmployee]),
      },
      requestForwardingConfiguration: {
        findUnique: jest.fn().mockResolvedValue({
          requestType: 'leave-encashment',
          approvalFlow: 'multi-level',
          status: 'active',
          approvalLevels: [
            {
              level: 1,
              approverType: 'specific-employee',
              specificEmployeeId: 'hr-emp-id',
            },
            {
              level: 2,
              approverType: 'specific-employee',
              specificEmployeeId: 'ceo-emp-id',
            },
          ],
        }),
      },
      leaveEncashment: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      payroll: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      leaveEncashmentAction: {
        create: jest.fn().mockResolvedValue({ id: 'act-1' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      leaveType: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: leaveTypeId, name: 'Annual Leave' }]),
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: leaveTypeId, name: 'Annual Leave' }),
      },
      department: {
        findUnique: jest.fn().mockResolvedValue({ id: 'dept-1', name: 'IT' }),
        findMany: jest.fn().mockResolvedValue([{ id: 'dept-1', name: 'IT' }]),
      },
      subDepartment: {
        findUnique: jest.fn().mockResolvedValue({ id: 'sub-1', name: 'Dev' }),
        findMany: jest.fn().mockResolvedValue([{ id: 'sub-1', name: 'Dev' }]),
      },
      $transaction: jest.fn(async (cb: any) => cb(prisma)),
    };

    // Map specificEmployeeId lookups for level 1 (HR) & level 2 (CEO)
    prisma.employee.findUnique.mockImplementation(({ where }: any) => {
      if (where.id === 'hr-emp-id')
        return Promise.resolve({ userId: hrUserId });
      if (where.id === 'ceo-emp-id')
        return Promise.resolve({ userId: ceoUserId });
      if (where.id === empRecordId) return Promise.resolve(baseEmployee);
      return Promise.resolve(null);
    });

    prismaMaster = {
      user: {
        findUnique: jest.fn().mockImplementation(({ where }: any) => {
          if (where.id === empUserId)
            return Promise.resolve({
              id: empUserId,
              firstName: 'Ali',
              lastName: 'Khan',
              email: 'ali@ivar.test',
              role: { name: 'Employee' },
            });
          if (where.id === hrUserId)
            return Promise.resolve({
              id: hrUserId,
              firstName: 'Sara',
              lastName: 'HR',
              email: 'sara@ivar.test',
              role: { name: 'HR Admin' },
            });
          if (where.id === ceoUserId)
            return Promise.resolve({
              id: ceoUserId,
              firstName: 'Ahmed',
              lastName: 'CEO',
              email: 'ceo@ivar.test',
              role: { name: 'CEO' },
            });
          return Promise.resolve(null);
        }),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({ id: 'admin-user-1' }),
      },
    };

    activityLogs = { log: jest.fn().mockResolvedValue(undefined) };
    notifications = {
      create: jest.fn().mockResolvedValue(undefined),
      markRelatedAsRead: jest.fn().mockResolvedValue(undefined),
    };
    leaveApplication = {
      getLeaveBalance: jest.fn().mockResolvedValue(baseBalance),
    };

    service = new LeaveEncashmentService(
      prisma,
      prismaMaster,
      activityLogs,
      notifications,
      leaveApplication,
    );
  });

  it('returns eligibility with server-computed perDayAmount and available leaves', async () => {
    const res: any = await service.getMyEligibility(empUserId);
    expect(res.status).toBe(true);
    expect(res.data.perDayAmount).toBe(3287.67);
    expect(res.data.leaveBalances[0]).toMatchObject({
      leaveTypeId,
      remainingLeaves: 14,
      pendingEncashmentLeaves: 1,
      availableForEncashment: 13,
    });
  });

  it('rejects createMy when requested days exceed available balance', async () => {
    const res = await service.createMy(
      empUserId,
      { leaveTypeId, days: 15, note: 'Too many' },
      { userId: empUserId },
    );
    expect(res.status).toBe(false);
    expect(res.message).toContain('Insufficient leave balance');
    expect(prisma.leaveEncashment.create).not.toHaveBeenCalled();
  });

  it('rejects createMy when no active request forwarding configuration exists', async () => {
    prisma.requestForwardingConfiguration.findUnique.mockResolvedValue(null);
    const res = await service.createMy(
      empUserId,
      { leaveTypeId, days: 3 },
      { userId: empUserId },
    );
    expect(res.status).toBe(false);
    expect(res.message).toContain('approval flow is not configured');
  });

  it('creates mobile request in submitted state, calculates amount on server, and notifies HR Admin', async () => {
    // existing pending inside tx = 1 day (matching baseBalance.pendingEncashmentLeaves)
    prisma.leaveEncashment.findMany.mockResolvedValue([{ encashmentDays: 1 }]);
    const createdRow = {
      id: 'enc-1',
      employeeId: empRecordId,
      leaveTypeId,
      employeeNote: 'Need cash',
      source: 'mobile',
      encashmentDays: 5,
      encashmentAmount: 16438.36,
      grossSalary: 100000,
      annualSalary: 1200000,
      perDayAmount: 3287.67,
      paymentMonth: '01',
      paymentYear: '2027',
      paymentMonthYear: '2027-01',
      approval1: hrUserId,
      approval1Status: 'pending',
      approval2: ceoUserId,
      approval2Status: 'pending',
      approvalStatus: 'pending',
      status: 'pending',
      reviewStartedAt: null,
      createdById: empUserId,
      createdAt: new Date(),
      updatedAt: new Date(),
      employee: baseEmployee,
      actions: [
        {
          id: 'act-1',
          action: 'submitted',
          level: null,
          actorName: 'Ali Khan',
          actorRole: 'Employee',
          remarks: 'Need cash',
          createdAt: new Date(),
        },
      ],
    };
    prisma.leaveEncashment.create.mockResolvedValue(createdRow);
    prisma.leaveEncashment.findUnique.mockResolvedValue(createdRow);

    const res: any = await service.createMy(
      empUserId,
      { leaveTypeId, days: 5, note: 'Need cash' },
      { userId: empUserId },
    );

    expect(res.status).toBe(true);
    expect(res.data.workflowStatus).toBe('submitted');
    expect(res.data.amount).toBe(16438.36);
    expect(prisma.leaveEncashment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          source: 'mobile',
          encashmentDays: 5,
          encashmentAmount: 16438.36,
          approval1: hrUserId,
          approval2: ceoUserId,
        }),
      }),
    );
    // Notify L1 approver + Employee confirmation
    expect(notifications.create).toHaveBeenCalledTimes(2);
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: hrUserId,
        category: 'leave-encashment',
        channels: ['inApp', 'push'],
      }),
    );
  });

  it('defaults createMy paymentMonthYear to current month when current payroll is not confirmed, and next month when confirmed', async () => {
    const now = new Date();
    const curMonth = String(now.getMonth() + 1).padStart(2, '0');
    const curYear = String(now.getFullYear());
    const curPeriod = `${curYear}-${curMonth}`;

    const nextDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const nextMonth = String(nextDate.getMonth() + 1).padStart(2, '0');
    const nextYear = String(nextDate.getFullYear());
    const nextPeriod = `${nextYear}-${nextMonth}`;

    prisma.leaveEncashment.findMany.mockResolvedValue([]);
    prisma.leaveEncashment.create.mockImplementation(async ({ data }: any) => ({
      id: 'enc-period-test',
      ...data,
      employee: baseEmployee,
      actions: [],
    }));
    prisma.leaveEncashment.findUnique.mockImplementation(async () => ({
      id: 'enc-period-test',
      employeeId: empRecordId,
      leaveTypeId,
      encashmentDays: 2,
      encashmentAmount: 6575.34,
      paymentMonth: curMonth,
      paymentYear: curYear,
      paymentMonthYear: curPeriod,
      approval1: hrUserId,
      approval1Status: 'pending',
      approval2: ceoUserId,
      approval2Status: 'pending',
      approvalStatus: 'pending',
      status: 'pending',
      source: 'mobile',
      employee: baseEmployee,
      actions: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    }));

    // 1. Current month payroll not generated yet -> uses current month
    prisma.payroll.findFirst.mockResolvedValue(null);
    await service.createMy(empUserId, { leaveTypeId, days: 2 }, { userId: empUserId });
    expect(prisma.leaveEncashment.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentMonth: curMonth,
          paymentYear: curYear,
          paymentMonthYear: curPeriod,
        }),
      }),
    );

    // 2. Current month payroll confirmed -> moves to next month
    prisma.payroll.findFirst
      .mockResolvedValueOnce({ status: 'confirmed' })
      .mockResolvedValueOnce(null);
    await service.createMy(empUserId, { leaveTypeId, days: 2 }, { userId: empUserId });
    expect(prisma.leaveEncashment.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentMonth: nextMonth,
          paymentYear: nextYear,
          paymentMonthYear: nextPeriod,
        }),
      }),
    );
  });

  it('transitions submitted -> pending_hr_admin on startReview and notifies employee', async () => {
    const existing = {
      id: 'enc-1',
      employeeId: empRecordId,
      approval1: hrUserId,
      approval1Status: 'pending',
      approval2: ceoUserId,
      approval2Status: 'pending',
      approvalStatus: 'pending',
      status: 'pending',
      reviewStartedAt: null,
      createdById: empUserId,
      employee: baseEmployee,
      actions: [],
    };
    prisma.leaveEncashment.findUnique
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce({ ...existing, reviewStartedAt: new Date() });

    const forbidden = await service.startReview('enc-1', {
      userId: otherUserId,
    });
    expect(forbidden.status).toBe(false);
    expect(forbidden.message).toBe('Forbidden');

    const res: any = await service.startReview('enc-1', { userId: hrUserId });
    expect(res.status).toBe(true);
    expect(res.data.workflowStatus).toBe('pending_hr_admin');
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: empUserId }),
    );
  });

  it('enforces payment month on HR Admin mobile approval, supports editing days with audit details, and forwards to CEO', async () => {
    const existing = {
      id: 'enc-1',
      employeeId: empRecordId,
      leaveTypeId,
      source: 'mobile',
      encashmentDays: 5,
      encashmentAmount: 16438.36,
      perDayAmount: 3287.67,
      paymentMonth: '01',
      paymentYear: '2027',
      paymentMonthYear: '2027-01',
      approval1: hrUserId,
      approval1Status: 'pending',
      approval2: ceoUserId,
      approval2Status: 'pending',
      approvalStatus: 'pending',
      status: 'pending',
      reviewStartedAt: null,
      createdById: empUserId,
      employee: baseEmployee,
    };
    prisma.leaveEncashment.findUnique.mockResolvedValue(existing);

    // Missing paymentMonth / paymentYear for mobile request at L1
    const missingMonth = await service.approve(
      'enc-1',
      { remarks: 'Checked' },
      { userId: hrUserId },
    );
    expect(missingMonth.status).toBe(false);
    expect(missingMonth.message).toContain(
      'Payment month and year are required',
    );

    // Out-of-order level 2 blocked
    const prematureCeo = await service.approveLevel(
      'enc-1',
      2,
      { remarks: 'Direct CEO' },
      { userId: ceoUserId },
    );
    expect(prematureCeo.status).toBe(false);
    expect(prematureCeo.message).toContain('level 1 must be completed first');

    const updatedRow = {
      ...existing,
      encashmentDays: 4,
      encashmentAmount: 13150.68,
      paymentMonth: '03',
      paymentYear: '2027',
      paymentMonthYear: '2027-03',
      approval1Status: 'approved',
    };
    prisma.leaveEncashment.update.mockResolvedValue(updatedRow);
    prisma.leaveEncashmentAction.findMany.mockResolvedValue([
      {
        id: 'a2',
        action: 'approved',
        level: 1,
        actorName: 'Sara HR',
        actorRole: 'HR Admin',
        remarks: 'Approved 4 days',
        createdAt: new Date(),
      },
    ]);

    const res: any = await service.approve(
      'enc-1',
      {
        days: 4,
        paymentMonth: '03',
        paymentYear: '2027',
        remarks: 'Approved 4 days',
      },
      { userId: hrUserId },
    );

    expect(res.status).toBe(true);
    expect(res.data.workflowStatus).toBe('pending_ceo');
    expect(prisma.leaveEncashmentAction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          level: 1,
          action: 'approved',
          remarks: 'Approved 4 days',
          details: expect.objectContaining({
            before: expect.objectContaining({ days: 5 }),
            after: expect.objectContaining({
              days: 4,
              paymentMonthYear: '2027-03',
            }),
          }),
        }),
      }),
    );
    // Notifies CEO + Employee, and marks HR notification read
    expect(notifications.markRelatedAsRead).toHaveBeenCalledWith(hrUserId, {
      entityType: 'LeaveEncashment',
      entityId: 'enc-1',
    });
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: ceoUserId }),
    );
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: empUserId }),
    );
  });

  it('completes workflow on CEO approval and marks status active for payroll', async () => {
    const existing = {
      id: 'enc-1',
      employeeId: empRecordId,
      leaveTypeId,
      source: 'mobile',
      encashmentDays: 4,
      encashmentAmount: 13150.68,
      paymentMonth: '03',
      paymentYear: '2027',
      paymentMonthYear: '2027-03',
      approval1: hrUserId,
      approval1Status: 'approved',
      approval2: ceoUserId,
      approval2Status: 'pending',
      approvalStatus: 'pending',
      status: 'pending',
      createdById: empUserId,
      employee: baseEmployee,
    };
    prisma.leaveEncashment.findUnique.mockResolvedValue(existing);
    prisma.leaveEncashment.update.mockResolvedValue({
      ...existing,
      approval2Status: 'approved',
      approvalStatus: 'approved',
      status: 'active',
    });

    const res: any = await service.approve(
      'enc-1',
      { remarks: 'Final OK' },
      { userId: ceoUserId },
    );

    expect(res.status).toBe(true);
    expect(res.data.workflowStatus).toBe('completed');
    expect(prisma.leaveEncashment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          approvalStatus: 'approved',
          status: 'active',
        }),
      }),
    );
  });

  it('requires rejection reason, stops workflow on reject, and blocks self-approval', async () => {
    const selfReq = {
      id: 'enc-self',
      employeeId: empRecordId,
      approval1: empUserId,
      approval1Status: 'pending',
      approvalStatus: 'pending',
      status: 'pending',
      employee: baseEmployee,
    };
    prisma.leaveEncashment.findUnique.mockResolvedValue(selfReq);

    const selfAttempt = await service.approve(
      'enc-self',
      { remarks: 'Self' },
      { userId: empUserId },
    );
    expect(selfAttempt.status).toBe(false);
    expect(selfAttempt.message).toContain('cannot approve or reject your own');

    const hrReq = { ...selfReq, approval1: hrUserId };
    prisma.leaveEncashment.findUnique.mockResolvedValue(hrReq);

    const missingReason = await service.reject(
      'enc-self',
      {},
      { userId: hrUserId },
    );
    expect(missingReason.status).toBe(false);
    expect(missingReason.message).toContain('Rejection reason is required');

    prisma.leaveEncashment.update.mockResolvedValue({
      ...hrReq,
      approval1Status: 'rejected',
      approvalStatus: 'rejected',
      status: 'rejected',
      rejectionReason: 'Year end freeze',
    });
    const rejected: any = await service.reject(
      'enc-self',
      { remarks: 'Year end freeze' },
      { userId: hrUserId },
    );
    expect(rejected.status).toBe(true);
    expect(rejected.data.workflowStatus).toBe('rejected');
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: empUserId,
        title: 'Leave encashment rejected',
      }),
    );
  });

  it('allows employee cancel only before HR Admin approval, and blocks unauthorized access/updates/deletes', async () => {
    prisma.leaveEncashment.findFirst.mockResolvedValue({
      id: 'enc-1',
      employeeId: empRecordId,
      approval1: hrUserId,
      approval1Status: 'approved',
      approvalStatus: 'pending',
      status: 'pending',
    });
    const tooLate = await service.cancelMy(
      empUserId,
      'enc-1',
      {},
      { userId: empUserId },
    );
    expect(tooLate.status).toBe(false);
    expect(tooLate.message).toContain('no longer be cancelled');

    // Ownership on get()
    prisma.leaveEncashment.findUnique.mockResolvedValue({
      id: 'enc-1',
      createdById: empUserId,
      approval1: hrUserId,
      approval2: ceoUserId,
      employee: baseEmployee,
      actions: [],
    });
    const forbiddenGet = await service.get('enc-1', {
      userId: otherUserId,
      roleName: 'employee',
    });
    expect(forbiddenGet.status).toBe(false);
    expect(forbiddenGet.message).toBe('Forbidden');

    // Workflow bypass blocked on update() for non-admin
    prisma.leaveEncashment.findUnique.mockResolvedValue({
      id: 'enc-1',
      employeeId: empRecordId,
      approvalStatus: 'approved',
      status: 'active',
    });
    const bypass = await service.update(
      'enc-1',
      { status: 'cancelled' },
      { userId: otherUserId, isAdmin: false },
    );
    expect(bypass.status).toBe(false);
    expect(bypass.message).toContain('Cannot edit a approved');

    // Delete approved record blocked
    const delApproved = await service.remove('enc-1', {
      userId: hrUserId,
      isAdmin: true,
    });
    expect(delApproved.status).toBe(false);
    expect(delApproved.message).toContain('Cannot delete an approved');
  });

  it('auto-skips Level 1 and routes directly to Level 2 (CEO/Admin) when HR Admin requests own leave encashment', async () => {
    const hrEmployee = {
      ...baseEmployee,
      id: 'hr-emp-id',
      userId: hrUserId,
      employeeName: 'Sara HR',
    };
    prisma.employee.findFirst.mockResolvedValue(hrEmployee);
    prisma.leaveEncashment.findMany.mockResolvedValue([]);

    const createdRow = {
      id: 'enc-hr-self',
      employeeId: 'hr-emp-id',
      leaveTypeId,
      source: 'mobile',
      encashmentDays: 2,
      encashmentAmount: 6575.34,
      paymentMonth: '01',
      paymentYear: '2027',
      paymentMonthYear: '2027-01',
      approval1: hrUserId,
      approval1Status: 'auto-approved',
      approval2: ceoUserId,
      approval2Status: 'pending',
      approvalStatus: 'pending',
      status: 'pending',
      createdById: hrUserId,
      createdAt: new Date(),
      updatedAt: new Date(),
      employee: hrEmployee,
      actions: [
        {
          id: 'a1',
          action: 'submitted',
          level: null,
          actorName: 'Sara HR',
          actorRole: 'HR Admin',
          createdAt: new Date(),
        },
        {
          id: 'a2',
          action: 'approved',
          level: 1,
          actorName: 'System',
          actorRole: 'System',
          remarks: 'Level 1 skipped (requester is Level 1 approver)',
          createdAt: new Date(),
        },
      ],
    };
    prisma.leaveEncashment.create.mockResolvedValue(createdRow);
    prisma.leaveEncashment.findUnique.mockResolvedValue(createdRow);

    const res: any = await service.createMy(
      hrUserId,
      { leaveTypeId, days: 2 },
      { userId: hrUserId },
    );

    expect(res.status).toBe(true);
    expect(res.data.workflowStatus).toBe('pending_ceo');
    expect(prisma.leaveEncashment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          approval1Status: 'auto-approved',
          approval2: ceoUserId,
          approval2Status: 'pending',
        }),
      }),
    );
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ceoUserId,
        actionType: 'leave-encashment.pending-approval',
        actionPayload: expect.objectContaining({ level: 2 }),
      }),
    );
  });
});
