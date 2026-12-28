import { LeaveApplicationService } from './leave-application.service';

describe('LeaveApplicationService - getLeaveBalance with encashment', () => {
  it('deducts approved encashments, reserves pending encashments, and ignores legacy records without leaveTypeId', async () => {
    const prisma: any = {
      employee: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'emp-1',
          employeeName: 'Ali',
          leavesPolicyId: 'pol-1',
        }),
      },
      leavesPolicy: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pol-1',
          name: 'Standard',
          leaveTypes: [{ leaveTypeId: 'lt-annual', numberOfLeaves: 20 }],
        }),
      },
      leaveApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            leaveTypeId: 'lt-annual',
            fromDate: new Date('2026-06-01'),
            toDate: new Date('2026-06-02'),
            dayType: 'fullDay',
          },
        ]),
      },
      leaveEncashment: {
        findMany: jest.fn().mockResolvedValue([
          { leaveTypeId: 'lt-annual', encashmentDays: 3, approvalStatus: 'approved' },
          { leaveTypeId: 'lt-annual', encashmentDays: 2, approvalStatus: 'pending' },
        ]),
      },
      leaveType: {
        findMany: jest.fn().mockResolvedValue([{ id: 'lt-annual', name: 'Annual Leave' }]),
      },
    };

    const service = new LeaveApplicationService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
    );

    const res: any = await service.getLeaveBalance('emp-1');
    expect(res.status).toBe(true);
    expect(prisma.leaveEncashment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          leaveTypeId: { not: null },
        }),
      }),
    );
    expect(res.data.leaveBalances[0]).toMatchObject({
      totalLeaves: 20,
      usedLeaves: 2,
      encashedLeaves: 3,
      pendingEncashmentLeaves: 2,
      remainingLeaves: 15, // 20 - 2 used - 3 encashed
      availableLeaves: 13, // 15 - 2 pending encashment
    });
  });
});
