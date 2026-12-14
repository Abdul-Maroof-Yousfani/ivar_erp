import { WorkingHoursPolicyService } from './working-hours-policy.service';

describe('WorkingHoursPolicyService - bulkAssignDefaultPolicy', () => {
  const samplePolicy = {
    id: 'policy-1',
    name: 'Day Shift',
    startWorkingHours: '09:00',
    endWorkingHours: '18:00',
  };

  const makeService = (overrides: {
    policy?: typeof samplePolicy | null;
    employees?: Array<{ id: string; employeeId: string; employeeName: string }>;
    updateCount?: number;
    assignmentOverlap?: Array<{ employeeId: string }>;
    createdAssignments?: any[];
  } = {}) => {
    const prismaMock: any = {
      workingHoursPolicy: {
        findFirst: jest.fn().mockResolvedValue(
          overrides.policy !== undefined ? overrides.policy : samplePolicy,
        ),
      },
      employee: {
        findMany: jest.fn().mockResolvedValue(overrides.employees ?? []),
        updateMany: jest
          .fn()
          .mockResolvedValue({ count: overrides.updateCount ?? 0 }),
      },
      workingHoursPolicyAssignment: {
        findMany: jest.fn().mockResolvedValue(overrides.assignmentOverlap ?? []),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: 'assign-1',
          ...data,
          employee: {
            id: data.employeeId,
            employeeId: 'EMP-001',
            employeeName: 'Ali',
            departmentId: 'dept-1',
          },
          workingHoursPolicy: samplePolicy,
        })),
      },
      $transaction: jest.fn((ops: Array<Promise<any>>) => Promise.all(ops)),
    };

    const activityLogsMock: any = {
      log: jest.fn().mockResolvedValue(undefined),
    };
    const masterDeleteGuardMock: any = {};

    const service = new WorkingHoursPolicyService(
      prismaMock,
      activityLogsMock,
      activityLogsMock,
      masterDeleteGuardMock,
    );

    return { service, prismaMock, activityLogsMock };
  };

  const ctx = {
    userId: 'user-1',
    ipAddress: '127.0.0.1',
    userAgent: 'jest',
  };

  it('updates default workingHoursPolicyId for selected employeeIds', async () => {
    const employees = [
      { id: 'emp-1', employeeId: 'EMP-001', employeeName: 'Ali' },
      { id: 'emp-2', employeeId: 'EMP-002', employeeName: 'Sara' },
    ];
    const { service, prismaMock, activityLogsMock } = makeService({
      employees,
      updateCount: 2,
    });

    const result = await service.bulkAssignDefaultPolicy(
      {
        employeeIds: ['emp-1', 'emp-2', 'emp-1'],
        workingHoursPolicyId: 'policy-1',
      },
      ctx,
    );

    expect(prismaMock.employee.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['emp-1', 'emp-2'] } },
      select: { id: true, employeeId: true, employeeName: true },
      orderBy: { employeeName: 'asc' },
    });
    expect(prismaMock.employee.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['emp-1', 'emp-2'] } },
      data: { workingHoursPolicyId: 'policy-1' },
    });
    expect(result).toEqual({
      status: true,
      message: 'Default policy "Day Shift" updated for 2 employee(s)',
      data: {
        updatedCount: 2,
        policy: samplePolicy,
      },
    });
    expect(activityLogsMock.log).toHaveBeenCalledTimes(1);
  });

  it('updates default workingHoursPolicyId for active employees in a department and subDepartment', async () => {
    const employees = [
      { id: 'emp-3', employeeId: 'EMP-003', employeeName: 'Zain' },
    ];
    const { service, prismaMock } = makeService({
      employees,
      updateCount: 1,
    });

    const result = await service.bulkAssignDefaultPolicy(
      {
        departmentId: 'dept-1',
        subDepartmentId: 'sub-1',
        workingHoursPolicyId: 'policy-1',
      },
      ctx,
    );

    expect(prismaMock.employee.findMany).toHaveBeenCalledWith({
      where: {
        status: 'active',
        departmentId: 'dept-1',
        subDepartmentId: 'sub-1',
      },
      select: { id: true, employeeId: true, employeeName: true },
      orderBy: { employeeName: 'asc' },
    });
    expect(prismaMock.employee.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['emp-3'] } },
      data: { workingHoursPolicyId: 'policy-1' },
    });
    expect(result.status).toBe(true);
    expect(result.data?.updatedCount).toBe(1);
  });

  it('returns failure without updating employees when policy does not exist', async () => {
    const { service, prismaMock } = makeService({ policy: null });

    const result = await service.bulkAssignDefaultPolicy(
      { employeeIds: ['emp-1'], workingHoursPolicyId: 'missing' },
      ctx,
    );

    expect(result).toEqual({
      status: false,
      message: 'Working hours policy not found',
    });
    expect(prismaMock.employee.updateMany).not.toHaveBeenCalled();
  });

  it('returns failure without updating employees when target criteria are missing or empty', async () => {
    const { service, prismaMock } = makeService({ employees: [] });

    const noTargetResult = await service.bulkAssignDefaultPolicy(
      { workingHoursPolicyId: 'policy-1' },
      ctx,
    );
    expect(noTargetResult).toEqual({
      status: false,
      message: 'Please select at least one employee or a specific department',
    });

    const noEmployeesResult = await service.bulkAssignDefaultPolicy(
      { departmentId: 'dept-empty', workingHoursPolicyId: 'policy-1' },
      ctx,
    );
    expect(noEmployeesResult).toEqual({
      status: false,
      message: 'No active employees found for the selected criteria',
    });
    expect(prismaMock.employee.updateMany).not.toHaveBeenCalled();
  });

  it('preserves date-range bulkCreateAssignments behavior via resolvePolicyAndTargets', async () => {
    const employees = [
      { id: 'emp-1', employeeId: 'EMP-001', employeeName: 'Ali' },
    ];
    const { service, prismaMock } = makeService({ employees });

    const result = await service.bulkCreateAssignments(
      {
        employeeIds: ['emp-1'],
        workingHoursPolicyId: 'policy-1',
        startDate: '2026-12-15',
        endDate: '2026-12-20',
      },
      ctx,
    );

    expect(result.status).toBe(true);
    expect(result.data?.created).toHaveLength(1);
    expect(result.data?.skipped).toEqual([]);
    expect(prismaMock.employee.updateMany).not.toHaveBeenCalled();
  });
});
