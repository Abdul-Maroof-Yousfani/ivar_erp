import {
  buildTimeline,
  canCancelLoan,
  canEditLoan,
  computeLoanProgress,
  deriveWorkflowStatus,
  diffAdjustments,
  getCurrentStep,
  validateAdjustmentValues,
  validateLoanPolicy,
  type LoanStepLike,
} from './loan-request.workflow';

describe('loan-request.workflow', () => {
  const baseSteps = (): LoanStepLike[] => [
    {
      level: 1,
      label: 'HOD',
      approverType: 'department-head',
      approverUserId: 'hod-1',
      status: 'pending',
    },
    {
      level: 2,
      label: 'HR Admin',
      approverType: 'role',
      approverRoleId: 'role-hr',
      canAdjust: true,
      status: 'waiting',
    },
    {
      level: 3,
      label: 'CEO',
      approverType: 'specific-employee',
      approverUserId: 'ceo-1',
      canAdjust: true,
      status: 'waiting',
    },
  ];

  describe('validateLoanPolicy (IVAR rules)', () => {
    it('passes when probation completed, amount <= 2x salary, installments <= 6, and no active loan', () => {
      const res = validateLoanPolicy({
        salary: 100000,
        amount: 200000,
        numberOfInstallments: 6,
        employeeStatus: 'active',
        employmentStatusName: 'Permanent',
        probationExpiryDate: '2026-01-01',
        hasActiveOrPendingLoan: false,
        now: new Date('2026-12-29T00:00:00Z'),
      });
      expect(res.valid).toBe(true);
      expect(res.errors).toEqual([]);
      expect(res.maxLoanAmount).toBe(200000);
      expect(res.maxInstallments).toBe(6);
    });

    it('rejects employees still on probation (by status or future probationExpiryDate)', () => {
      const byStatus = validateLoanPolicy({
        salary: 100000,
        amount: 50000,
        numberOfInstallments: 3,
        employmentStatusName: 'Probation',
      });
      expect(byStatus.valid).toBe(false);
      expect(byStatus.errors[0]).toMatch(/probation/i);

      const byDate = validateLoanPolicy({
        salary: 100000,
        amount: 50000,
        numberOfInstallments: 3,
        employmentStatusName: 'Permanent',
        probationExpiryDate: '2027-03-01',
        now: new Date('2026-12-29T00:00:00Z'),
      });
      expect(byDate.valid).toBe(false);
      expect(byDate.errors[0]).toMatch(/probation/i);
    });

    it('rejects amount > 2x salary and installments > 6', () => {
      const res = validateLoanPolicy({
        salary: 50000,
        amount: 120000,
        numberOfInstallments: 12,
        employmentStatusName: 'Permanent',
      });
      expect(res.valid).toBe(false);
      expect(res.errors).toHaveLength(2);
    });

    it('rejects when employee already has an active or pending loan', () => {
      const res = validateLoanPolicy({
        salary: 100000,
        amount: 50000,
        numberOfInstallments: 6,
        hasActiveOrPendingLoan: true,
      });
      expect(res.valid).toBe(false);
      expect(res.errors[0]).toMatch(/active or pending loan/i);
    });
  });

  describe('deriveWorkflowStatus & dynamic steps', () => {
    it('shows Pending at HOD, then Pending at HR Admin, then Pending at CEO, then In process, then Completed', () => {
      const steps = baseSteps();
      expect(deriveWorkflowStatus({ status: 'pending' }, steps)).toEqual({
        workflowStatus: 'pending',
        workflowLabel: 'Pending at HOD',
      });
      expect(getCurrentStep(steps)?.level).toBe(1);

      steps[0].status = 'approved';
      steps[1].status = 'pending';
      expect(deriveWorkflowStatus({ status: 'pending' }, steps)).toEqual({
        workflowStatus: 'pending',
        workflowLabel: 'Pending at HR Admin',
      });

      steps[1].status = 'approved';
      steps[2].status = 'pending';
      expect(deriveWorkflowStatus({ status: 'pending' }, steps)).toEqual({
        workflowStatus: 'pending',
        workflowLabel: 'Pending at CEO',
      });

      steps[2].status = 'approved';
      expect(
        deriveWorkflowStatus(
          { status: 'approved', approvalStatus: 'approved' },
          steps,
        ),
      ).toEqual({
        workflowStatus: 'in_process',
        workflowLabel: 'In process',
      });

      expect(
        deriveWorkflowStatus(
          { status: 'disbursed', approvalStatus: 'approved' },
          steps,
        ),
      ).toEqual({
        workflowStatus: 'completed',
        workflowLabel: 'Completed',
      });
    });

    it('shows Rejected by {label} when any step rejects', () => {
      const steps = baseSteps();
      steps[0].status = 'approved';
      steps[1].status = 'rejected';
      expect(
        deriveWorkflowStatus(
          { status: 'rejected', approvalStatus: 'rejected', rejectedAtLevel: 2 },
          steps,
        ),
      ).toEqual({
        workflowStatus: 'rejected',
        workflowLabel: 'Rejected by HR Admin',
      });
    });

    it('allows cancel and edit only before level 1 acts', () => {
      const steps = baseSteps();
      expect(canCancelLoan({ status: 'pending' }, steps)).toBe(true);
      expect(canEditLoan({ status: 'pending' }, steps)).toBe(true);

      steps[0].status = 'approved';
      steps[1].status = 'pending';
      expect(canCancelLoan({ status: 'pending' }, steps)).toBe(false);
      expect(canEditLoan({ status: 'pending' }, steps)).toBe(false);
    });
  });

  describe('buildTimeline & adjustments', () => {
    it('builds full timeline with remarks, adjustments, and cancelled downstream steps after rejection', () => {
      const steps = baseSteps();
      steps[0] = {
        ...steps[0],
        status: 'approved',
        actedByName: 'Bilal Shah',
        remarks: 'Recommended',
        actedAt: '2026-12-28T10:00:00Z',
      };
      steps[1] = {
        ...steps[1],
        status: 'rejected',
        actedByName: 'Sara Ahmed',
        remarks: 'Incomplete justification',
        actedAt: '2026-12-28T12:00:00Z',
      };

      const timeline = buildTimeline({
        record: {
          status: 'rejected',
          approvalStatus: 'rejected',
          rejectedAtLevel: 2,
          createdAt: '2026-12-28T09:00:00Z',
        },
        steps,
        actions: [
          {
            id: 'a1',
            action: 'submitted',
            actorName: 'Ali Khan',
            actorRole: 'Employee',
            remarks: 'Medical',
            createdAt: '2026-12-28T09:00:00Z',
          },
          {
            id: 'a2',
            level: 1,
            action: 'adjusted',
            actorName: 'Bilal Shah',
            actorRole: 'HOD',
            details: { amount: { from: 200000, to: 150000 } },
            createdAt: '2026-12-28T09:59:00Z',
          },
        ],
      });

      expect(timeline.map((t) => [t.key, t.state])).toEqual([
        ['submitted', 'done'],
        ['level_1', 'done'],
        ['level_2', 'rejected'],
        ['level_3', 'cancelled'],
        ['processing', 'cancelled'],
        ['completed', 'cancelled'],
      ]);
      expect(timeline[1].adjustments).toEqual({
        amount: { from: 200000, to: 150000 },
      });
      expect(timeline[2].remarks).toBe('Incomplete justification');
    });

    it('computes adjustment diffs and enforces policy caps on adjustment', () => {
      expect(
        validateAdjustmentValues({
          salary: 100000,
          amount: 250000,
        }),
      ).toMatch(/2x salary/i);
      expect(
        validateAdjustmentValues({
          salary: 100000,
          numberOfInstallments: 7,
        }),
      ).toMatch(/1 and 6/);
      expect(
        diffAdjustments(
          { amount: 200000, numberOfInstallments: 6, repaymentStartMonthYear: '2027-01' },
          { amount: 150000, numberOfInstallments: 5, repaymentStartMonthYear: '2027-01' },
        ),
      ).toEqual({
        amount: { from: 200000, to: 150000 },
        numberOfInstallments: { from: 6, to: 5 },
      });
    });
  });

  describe('computeLoanProgress', () => {
    it('tracks paid installments per loan using confirmed payroll periods', () => {
      const periods = new Set(['2027-01', '2027-02']);
      const progress = computeLoanProgress({
        amount: 60000,
        status: 'disbursed',
        numberOfInstallments: 6,
        repaymentStartMonthYear: '2027-01',
        confirmedEmployeePayrollPeriods: periods,
      });
      expect(progress).toEqual({
        paidAmount: 20000,
        remainingBalance: 40000,
        paidInstallments: 2,
        totalInstallments: 6,
        isRepaid: false,
      });

      const full = computeLoanProgress({
        amount: 60000,
        status: 'disbursed',
        numberOfInstallments: 2,
        repaymentStartMonthYear: '2027-01',
        confirmedEmployeePayrollPeriods: periods,
      });
      expect(full.isRepaid).toBe(true);
      expect(full.remainingBalance).toBe(0);
    });
  });
});
