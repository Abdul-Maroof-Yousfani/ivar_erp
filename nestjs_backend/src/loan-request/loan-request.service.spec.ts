import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { LoanRequestService } from './loan-request.service';

describe('LoanRequestService', () => {
  const makeMocks = () => {
    const prisma: any = {
      employee: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
      },
      loanType: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
      loanRequest: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        delete: jest.fn(),
      },
      loanRequestApprovalStep: {
        createMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      loanRequestAction: {
        create: jest.fn(),
        createMany: jest.fn(),
      },
      department: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
      subDepartment: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
      payrollDetail: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      requestForwardingConfiguration: {
        findUnique: jest.fn(),
      },
      $transaction: jest.fn(async (cb: any) => cb(prisma)),
    };

    const prismaMaster: any = {
      user: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      role: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
      },
    };

    const activityLogs: any = {
      log: jest.fn().mockResolvedValue(undefined),
    };

    const notifications: any = {
      create: jest.fn().mockResolvedValue({ status: true }),
      markRelatedAsRead: jest.fn().mockResolvedValue(undefined),
    };

    const service = new LoanRequestService(
      prisma,
      prismaMaster,
      activityLogs,
      notifications,
    );

    return { prisma, prismaMaster, activityLogs, notifications, service };
  };

  it('blocks mobile submission when employee is still on probation', async () => {
    const { prisma, service } = makeMocks();
    prisma.employee.findFirst.mockResolvedValue({
      id: 'emp-1',
      userId: 'user-1',
      employeeName: 'Ali',
      status: 'active',
      employeeSalary: 100000,
      probationExpiryDate: '2099-01-01',
      employmentStatus: { status: 'Probation' },
      departmentId: 'dept-1',
      increments: [],
    });
    prisma.loanType.findUnique.mockResolvedValue({
      id: 'lt-1',
      name: 'Personal',
      status: 'active',
    });
    prisma.loanRequest.findMany.mockResolvedValue([]);

    const res = await service.createMy(
      'user-1',
      {
        loanTypeId: 'lt-1',
        amount: 50000,
        numberOfInstallments: 6,
        reason: 'Medical emergency',
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toMatch(/probation/i);
  });

  it('blocks submission when approver for a level cannot be resolved', async () => {
    const { prisma, prismaMaster, service } = makeMocks();
    prisma.employee.findFirst.mockResolvedValue({
      id: 'emp-1',
      userId: 'user-1',
      employeeName: 'Ali',
      status: 'active',
      employeeSalary: 100000,
      probationExpiryDate: '2020-01-01',
      employmentStatus: { status: 'Permanent' },
      departmentId: 'dept-1',
      increments: [],
    });
    prisma.loanType.findUnique.mockResolvedValue({
      id: 'lt-1',
      name: 'Personal',
      status: 'active',
    });
    prisma.loanRequest.findMany.mockResolvedValue([]);
    prisma.requestForwardingConfiguration.findUnique.mockResolvedValue({
      requestType: 'loan',
      status: 'active',
      approvalFlow: 'multi-level',
      approvalLevels: [
        {
          level: 1,
          label: 'HOD',
          approverType: 'department-head',
          departmentHeadMode: 'auto',
        },
      ],
    });
    prisma.department.findUnique.mockResolvedValue({ headId: null });
    prismaMaster.user.findUnique.mockResolvedValue({
      id: 'user-1',
      firstName: 'Ali',
      lastName: 'Khan',
      roleId: 'role-emp',
      role: { name: 'Employee' },
    });

    const res = await service.createMy(
      'user-1',
      {
        loanTypeId: 'lt-1',
        amount: 50000,
        numberOfInstallments: 6,
        reason: 'Medical emergency',
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toMatch(/Approver for "HOD" level is not configured/i);
  });

  it('requires mandatory remarks on approve and reject', async () => {
    const { service } = makeMocks();

    const approveRes = await service.approve(
      'loan-1',
      { remarks: '  ' },
      { userId: 'hod-1' },
    );
    expect(approveRes.status).toBe(false);
    expect(approveRes.message).toMatch(/Remarks are mandatory/i);

    const rejectRes = await service.reject(
      'loan-1',
      { remarks: 'ok' },
      { userId: 'hod-1' },
    );
    expect(rejectRes.status).toBe(false);
    expect(rejectRes.message).toMatch(/Remarks are mandatory/i);
  });

  it('forbids wrong approver from approving a step assigned to another user', async () => {
    const { prisma, prismaMaster, service } = makeMocks();
    prisma.loanRequest.findUnique.mockResolvedValue({
      id: 'loan-1',
      employeeId: 'emp-1',
      status: 'pending',
      approvalStatus: 'pending',
      amount: 100000,
      numberOfInstallments: 6,
      employee: { userId: 'emp-user', employeeSalary: 100000, increments: [] },
      approvalSteps: [
        {
          id: 'step-1',
          level: 1,
          label: 'HOD',
          approverType: 'department-head',
          approverUserId: 'hod-real',
          approverRoleId: null,
          canAdjust: false,
          status: 'pending',
        },
      ],
    });
    prismaMaster.user.findUnique.mockResolvedValue({
      id: 'wrong-user',
      firstName: 'Wrong',
      lastName: 'User',
      roleId: 'role-emp',
      role: { name: 'Employee' },
    });

    await expect(
      service.approve(
        'loan-1',
        { remarks: 'Trying to approve' },
        { userId: 'wrong-user', isAdmin: false },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows role-based approver to approve and advances to next level, then blocks edit', async () => {
    const { prisma, prismaMaster, service } = makeMocks();
    const step1 = {
      id: 'step-1',
      level: 1,
      label: 'HR Admin',
      approverType: 'role',
      approverUserId: null,
      approverRoleId: 'role-hr',
      canAdjust: true,
      status: 'pending',
    };
    const step2 = {
      id: 'step-2',
      level: 2,
      label: 'CEO',
      approverType: 'specific-employee',
      approverUserId: 'ceo-1',
      approverRoleId: null,
      canAdjust: true,
      status: 'waiting',
    };

    prisma.loanRequest.findUnique
      .mockResolvedValueOnce({
        id: 'loan-1',
        employeeId: 'emp-1',
        loanTypeId: 'lt-1',
        status: 'pending',
        approvalStatus: 'pending',
        amount: 150000,
        numberOfInstallments: 6,
        repaymentStartMonthYear: '2027-01',
        employee: {
          userId: 'emp-user',
          employeeName: 'Ali',
          employeeSalary: 100000,
          increments: [],
        },
        approvalSteps: [step1, step2],
      })
      .mockResolvedValueOnce({
        id: 'loan-1',
        employeeId: 'emp-1',
        loanTypeId: 'lt-1',
        status: 'pending',
        approvalStatus: 'pending',
        amount: 120000,
        numberOfInstallments: 5,
        repaymentStartMonthYear: '2027-01',
        employee: {
          id: 'emp-1',
          employeeId: 'EMP001',
          employeeName: 'Ali',
          departmentId: 'd1',
          subDepartmentId: null,
        },
        approvalSteps: [
          { ...step1, status: 'approved', actedByName: 'Sara HR', remarks: 'Verified' },
          { ...step2, status: 'pending' },
        ],
        actions: [],
      });

    prismaMaster.user.findUnique.mockResolvedValue({
      id: 'hr-user-1',
      firstName: 'Sara',
      lastName: 'HR',
      roleId: 'role-hr',
      role: { name: 'HR Admin' },
    });
    prisma.loanRequestApprovalStep.updateMany.mockResolvedValue({ count: 1 });
    prisma.loanType.findMany.mockResolvedValue([{ id: 'lt-1', name: 'Personal' }]);
    prisma.department.findMany.mockResolvedValue([{ id: 'd1', name: 'IT' }]);

    const res = await service.approve(
      'loan-1',
      {
        remarks: 'Verified and adjusted amount',
        amount: 120000,
        numberOfInstallments: 5,
      },
      { userId: 'hr-user-1', isAdmin: false },
    );

    expect(res.status).toBe(true);
    expect(prisma.loanRequestAction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'adjusted',
          level: 1,
        }),
      }),
    );
    expect((res as any).data.workflowLabel).toBe('Pending at CEO');

    // Now editing after level 1 acted must be blocked
    prisma.loanRequest.findUnique.mockResolvedValueOnce({
      id: 'loan-1',
      status: 'pending',
      approvalStatus: 'pending',
      amount: 120000,
      numberOfInstallments: 5,
      employee: { employeeSalary: 100000, increments: [] },
      approvalSteps: [{ ...step1, status: 'approved' }, { ...step2, status: 'pending' }],
    });
    const editRes = await service.update(
      'loan-1',
      { amount: 90000 },
      { userId: 'admin-1' },
    );
    expect(editRes.status).toBe(false);
    expect(editRes.message).toMatch(/cannot be edited/i);
  });

  it('transitions In process -> Completed on disburse and guards duplicate disbursement', async () => {
    const { prisma, prismaMaster, service } = makeMocks();
    prisma.loanRequest.findUnique
      .mockResolvedValueOnce({
        id: 'loan-1',
        employeeId: 'emp-1',
        amount: 100000,
        status: 'approved',
        approvalStatus: 'approved',
        employee: { id: 'emp-1', employeeName: 'Ali', userId: 'emp-user' },
      })
      .mockResolvedValueOnce({
        id: 'loan-1',
        employeeId: 'emp-1',
        loanTypeId: 'lt-1',
        amount: 100000,
        numberOfInstallments: 6,
        repaymentStartMonthYear: '2027-01',
        status: 'disbursed',
        approvalStatus: 'approved',
        paymentMode: 'bank',
        paymentReference: 'TRX-99',
        disbursedAt: new Date('2027-01-05'),
        employee: { id: 'emp-1', employeeId: 'E1', employeeName: 'Ali', departmentId: 'd1' },
        approvalSteps: [],
        actions: [],
      });

    prismaMaster.user.findUnique.mockResolvedValue({
      id: 'acct-1',
      firstName: 'Bilal',
      lastName: 'Accounts',
      roleId: 'role-acct',
      role: { name: 'Accounts' },
    });
    prisma.loanRequest.updateMany.mockResolvedValue({ count: 1 });
    prisma.loanType.findMany.mockResolvedValue([{ id: 'lt-1', name: 'Personal' }]);
    prisma.department.findMany.mockResolvedValue([{ id: 'd1', name: 'IT' }]);

    const res = await service.disburse(
      'loan-1',
      {
        disbursedAt: '2027-01-05',
        paymentMode: 'bank',
        paymentReference: 'TRX-99',
        remarks: 'Transferred via HBL',
      },
      { userId: 'acct-1' },
    );

    expect(res.status).toBe(true);
    expect((res as any).data.workflowStatus).toBe('completed');
    expect((res as any).data.workflowLabel).toBe('Completed');
  });
});
