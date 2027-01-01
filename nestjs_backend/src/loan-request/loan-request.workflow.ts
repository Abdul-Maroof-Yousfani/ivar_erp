/**
 * Pure helpers for the dynamic Loan Request workflow & IVAR policy rules.
 * No database or NestJS runtime dependencies so all rules can be unit-tested directly.
 */

export const MAX_LOAN_SALARY_MULTIPLIER = 2;
export const MAX_LOAN_INSTALLMENTS = 6;
export const MIN_REMARKS_LENGTH = 3;

export type LoanWorkflowStatus =
  | 'pending'
  | 'in_process'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export interface LoanStepLike {
  id?: string;
  level: number;
  label: string;
  approverType: string;
  approverUserId?: string | null;
  approverRoleId?: string | null;
  canAdjust?: boolean;
  status: string; // waiting | pending | approved | rejected | skipped | cancelled
  actedById?: string | null;
  actedByName?: string | null;
  remarks?: string | null;
  actedAt?: Date | string | null;
}

export interface LoanActionLike {
  id: string;
  level?: number | null;
  action: string;
  remarks?: string | null;
  actorUserId?: string;
  actorName: string;
  actorRole: string;
  details?: any;
  createdAt: Date | string;
}

export interface LoanRecordLike {
  status?: string | null;
  approvalStatus?: string | null;
  rejectedAtLevel?: number | null;
  createdAt?: Date | string | null;
  disbursedAt?: Date | string | null;
  cancelledAt?: Date | string | null;
  approval1?: string | null;
  approval1Status?: string | null;
  approval1Date?: Date | string | null;
  approval2?: string | null;
  approval2Status?: string | null;
  approval2Date?: Date | string | null;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function validateMonthYear(value?: string | null): boolean {
  if (!value) return false;
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function defaultRepaymentStartPeriod(from: Date = new Date()): string {
  const next = new Date(from.getFullYear(), from.getMonth() + 1, 1);
  const month = String(next.getMonth() + 1).padStart(2, '0');
  return `${next.getFullYear()}-${month}`;
}

export function isProbationCompleted(args: {
  employmentStatusName?: string | null;
  probationExpiryDate?: Date | string | null;
  now?: Date;
}): boolean {
  const statusName = (args.employmentStatusName || '').trim().toLowerCase();
  if (statusName === 'probation' || statusName === 'on probation') {
    return false;
  }
  if (args.probationExpiryDate) {
    const expiry = new Date(args.probationExpiryDate);
    if (!Number.isNaN(expiry.getTime())) {
      const now = args.now || new Date();
      // Compare date boundaries (probation must have expired on or before today)
      const expiryDay = Date.UTC(
        expiry.getUTCFullYear(),
        expiry.getUTCMonth(),
        expiry.getUTCDate(),
      );
      const todayDay = Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
      );
      if (expiryDay > todayDay) {
        return false;
      }
    }
  }
  return true;
}

export interface LoanPolicyValidationInput {
  salary: number;
  amount: number;
  numberOfInstallments?: number | null;
  employeeStatus?: string | null;
  employmentStatusName?: string | null;
  probationExpiryDate?: Date | string | null;
  hasActiveOrPendingLoan?: boolean;
  activeLoanMessage?: string;
  now?: Date;
}

export interface LoanPolicyValidationResult {
  valid: boolean;
  errors: string[];
  maxLoanAmount: number;
  maxInstallments: number;
}

export function validateLoanPolicy(
  input: LoanPolicyValidationInput,
): LoanPolicyValidationResult {
  const errors: string[] = [];
  const salary = Number(input.salary || 0);
  const maxLoanAmount = round2(Math.max(0, salary) * MAX_LOAN_SALARY_MULTIPLIER);

  if (input.employeeStatus && input.employeeStatus !== 'active') {
    errors.push('Only active employees can apply for a loan.');
  }

  if (
    !isProbationCompleted({
      employmentStatusName: input.employmentStatusName,
      probationExpiryDate: input.probationExpiryDate,
      now: input.now,
    })
  ) {
    errors.push(
      'Loan requests are only allowed after completing your probation period.',
    );
  }

  if (input.hasActiveOrPendingLoan) {
    errors.push(
      input.activeLoanMessage ||
        'You already have an active or pending loan. Only one active loan is allowed at a time.',
    );
  }

  if (!(salary > 0)) {
    errors.push('Employee salary is not configured.');
  } else {
    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      errors.push('Loan amount must be greater than 0.');
    } else if (amount > maxLoanAmount + 1e-6) {
      errors.push(
        `Requested amount exceeds the maximum eligible limit of ${MAX_LOAN_SALARY_MULTIPLIER}x salary (PKR ${maxLoanAmount.toLocaleString('en-US')}).`,
      );
    }
  }

  const inst = input.numberOfInstallments;
  if (
    inst === undefined ||
    inst === null ||
    !Number.isInteger(Number(inst)) ||
    Number(inst) < 1 ||
    Number(inst) > MAX_LOAN_INSTALLMENTS
  ) {
    errors.push(
      `Number of installments must be a whole number between 1 and ${MAX_LOAN_INSTALLMENTS} months.`,
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    maxLoanAmount,
    maxInstallments: MAX_LOAN_INSTALLMENTS,
  };
}

export function validateAdjustmentValues(args: {
  salary: number;
  amount?: number;
  numberOfInstallments?: number;
  repaymentStartMonthYear?: string;
}): string | null {
  const maxLoanAmount = round2(
    Math.max(0, Number(args.salary || 0)) * MAX_LOAN_SALARY_MULTIPLIER,
  );
  if (args.amount !== undefined) {
    const amt = Number(args.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      return 'Adjusted amount must be greater than 0.';
    }
    if (maxLoanAmount > 0 && amt > maxLoanAmount + 1e-6) {
      return `Adjusted amount cannot exceed ${MAX_LOAN_SALARY_MULTIPLIER}x salary (PKR ${maxLoanAmount.toLocaleString('en-US')}).`;
    }
  }
  if (args.numberOfInstallments !== undefined) {
    const inst = Number(args.numberOfInstallments);
    if (!Number.isInteger(inst) || inst < 1 || inst > MAX_LOAN_INSTALLMENTS) {
      return `Number of installments must be between 1 and ${MAX_LOAN_INSTALLMENTS} months.`;
    }
  }
  if (
    args.repaymentStartMonthYear !== undefined &&
    args.repaymentStartMonthYear !== '' &&
    !validateMonthYear(args.repaymentStartMonthYear)
  ) {
    return 'Repayment start month must be in YYYY-MM format.';
  }
  return null;
}

export function normalizeLegacySteps(rec: LoanRecordLike): LoanStepLike[] {
  const steps: LoanStepLike[] = [];
  if (rec.approval1 || rec.approval1Status) {
    steps.push({
      level: 1,
      label: 'Level 1',
      approverType: 'legacy',
      approverUserId: rec.approval1 || null,
      status:
        rec.approval1Status === 'auto-approved'
          ? 'approved'
          : rec.approval1Status || 'pending',
      actedAt: rec.approval1Date || null,
    });
  }
  if (rec.approval2 || rec.approval2Status) {
    const l1Done =
      rec.approval1Status === 'approved' ||
      rec.approval1Status === 'auto-approved';
    steps.push({
      level: 2,
      label: 'Level 2',
      approverType: 'legacy',
      approverUserId: rec.approval2 || null,
      status:
        rec.approval2Status === 'approved' ||
        rec.approval2Status === 'rejected'
          ? rec.approval2Status
          : l1Done
            ? 'pending'
            : 'waiting',
      actedAt: rec.approval2Date || null,
    });
  }
  return steps;
}

export function getEffectiveSteps(
  rec: LoanRecordLike,
  steps?: LoanStepLike[] | null,
): LoanStepLike[] {
  if (steps && steps.length > 0) {
    return [...steps].sort((a, b) => a.level - b.level);
  }
  return normalizeLegacySteps(rec);
}

export function getCurrentStep(
  steps: LoanStepLike[],
): LoanStepLike | null {
  const sorted = [...steps].sort((a, b) => a.level - b.level);
  return sorted.find((s) => s.status === 'pending') || null;
}

export function deriveWorkflowStatus(
  rec: LoanRecordLike,
  steps?: LoanStepLike[] | null,
): { workflowStatus: LoanWorkflowStatus; workflowLabel: string } {
  if (rec.status === 'cancelled' || rec.approvalStatus === 'cancelled') {
    return { workflowStatus: 'cancelled', workflowLabel: 'Cancelled' };
  }

  const effectiveSteps = getEffectiveSteps(rec, steps);

  if (rec.status === 'rejected' || rec.approvalStatus === 'rejected') {
    const rejectedStep =
      effectiveSteps.find((s) => s.status === 'rejected') ||
      effectiveSteps.find((s) => s.level === rec.rejectedAtLevel);
    return {
      workflowStatus: 'rejected',
      workflowLabel: rejectedStep
        ? `Rejected by ${rejectedStep.label}`
        : 'Rejected',
    };
  }

  if (rec.status === 'disbursed' || rec.status === 'completed') {
    return { workflowStatus: 'completed', workflowLabel: 'Completed' };
  }

  if (rec.status === 'approved' || rec.approvalStatus === 'approved') {
    return { workflowStatus: 'in_process', workflowLabel: 'In process' };
  }

  const current = getCurrentStep(effectiveSteps);
  if (current) {
    return {
      workflowStatus: 'pending',
      workflowLabel: `Pending at ${current.label}`,
    };
  }

  return { workflowStatus: 'pending', workflowLabel: 'Submitted' };
}

export function hasAnyApprovalDecision(steps: LoanStepLike[]): boolean {
  return steps.some(
    (s) => s.status === 'approved' || s.status === 'rejected',
  );
}

export function canCancelLoan(
  rec: LoanRecordLike,
  steps?: LoanStepLike[] | null,
): boolean {
  const { workflowStatus } = deriveWorkflowStatus(rec, steps);
  if (workflowStatus !== 'pending') return false;
  const effectiveSteps = getEffectiveSteps(rec, steps);
  return !hasAnyApprovalDecision(effectiveSteps);
}

export function canEditLoan(
  rec: LoanRecordLike,
  steps?: LoanStepLike[] | null,
): boolean {
  return canCancelLoan(rec, steps);
}

export type TimelineStepState =
  | 'done'
  | 'current'
  | 'rejected'
  | 'skipped'
  | 'upcoming'
  | 'cancelled';

export interface TimelineEntry {
  key: string;
  level?: number | null;
  title: string;
  state: TimelineStepState;
  actor?: { name: string; role: string } | null;
  assignee?: { name: string; role: string } | null;
  remarks?: string | null;
  adjustments?: Record<string, { from: unknown; to: unknown }> | null;
  at?: Date | string | null;
}

export function buildTimeline(args: {
  record: LoanRecordLike;
  steps: LoanStepLike[];
  actions: LoanActionLike[];
  assigneeNameMap?: Map<string, string>;
  createdByName?: string | null;
  reason?: string | null;
}): TimelineEntry[] {
  const { record, actions, assigneeNameMap, createdByName, reason } = args;
  const effectiveSteps = getEffectiveSteps(record, args.steps);
  const { workflowStatus } = deriveWorkflowStatus(record, effectiveSteps);
  const isTerminated =
    workflowStatus === 'rejected' || workflowStatus === 'cancelled';

  const sortedActions = [...actions].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );

  const submitAction = sortedActions.find((a) => a.action === 'submitted');
  const disburseAction = sortedActions.find((a) => a.action === 'disbursed');

  const timeline: TimelineEntry[] = [
    {
      key: 'submitted',
      level: null,
      title: 'Submitted',
      state: 'done',
      actor: {
        name: submitAction?.actorName || createdByName || 'Employee',
        role: submitAction?.actorRole || 'Employee',
      },
      remarks: submitAction?.remarks ?? reason ?? null,
      at: submitAction?.createdAt || record.createdAt || null,
    },
  ];

  for (const step of effectiveSteps) {
    let state: TimelineStepState = 'upcoming';
    if (step.status === 'approved') state = 'done';
    else if (step.status === 'rejected') state = 'rejected';
    else if (step.status === 'skipped') state = 'skipped';
    else if (step.status === 'pending') state = isTerminated ? 'cancelled' : 'current';
    else if (step.status === 'cancelled' || isTerminated) state = 'cancelled';

    const adjustmentActions = sortedActions.filter(
      (a) => a.action === 'adjusted' && a.level === step.level && a.details,
    );
    const adjustments =
      adjustmentActions.length > 0
        ? adjustmentActions.reduce(
            (acc, a) => ({ ...acc, ...(a.details || {}) }),
            {} as Record<string, { from: unknown; to: unknown }>,
          )
        : null;

    const stepAction = [...sortedActions]
      .reverse()
      .find(
        (a) =>
          a.level === step.level &&
          ['approved', 'rejected', 'skipped'].includes(a.action),
      );

    const assigneeName = step.approverUserId
      ? assigneeNameMap?.get(step.approverUserId) || null
      : null;

    timeline.push({
      key: `level_${step.level}`,
      level: step.level,
      title: step.label,
      state,
      actor:
        step.status === 'approved' ||
        step.status === 'rejected' ||
        step.status === 'skipped'
          ? {
              name:
                step.actedByName ||
                stepAction?.actorName ||
                assigneeName ||
                step.label,
              role: stepAction?.actorRole || step.label,
            }
          : null,
      assignee:
        state === 'current' || state === 'upcoming'
          ? {
              name: assigneeName || step.label,
              role: step.label,
            }
          : null,
      remarks: step.remarks ?? stepAction?.remarks ?? null,
      adjustments,
      at: step.actedAt || stepAction?.createdAt || null,
    });
  }

  let processingState: TimelineStepState = 'upcoming';
  if (workflowStatus === 'completed') processingState = 'done';
  else if (workflowStatus === 'in_process') processingState = 'current';
  else if (isTerminated) processingState = 'cancelled';

  timeline.push({
    key: 'processing',
    level: null,
    title: 'Processing',
    state: processingState,
    actor: disburseAction
      ? {
          name: disburseAction.actorName,
          role: disburseAction.actorRole || 'Accounts',
        }
      : null,
    remarks: disburseAction?.remarks ?? null,
    at: disburseAction?.createdAt || record.disbursedAt || null,
  });

  timeline.push({
    key: 'completed',
    level: null,
    title: 'Completed',
    state:
      workflowStatus === 'completed'
        ? 'done'
        : isTerminated
          ? 'cancelled'
          : 'upcoming',
    actor:
      workflowStatus === 'completed' && disburseAction
        ? {
            name: disburseAction.actorName,
            role: disburseAction.actorRole || 'Accounts',
          }
        : null,
    remarks:
      workflowStatus === 'completed' ? 'Loan issued' : null,
    at:
      workflowStatus === 'completed'
        ? record.disbursedAt || disburseAction?.createdAt || null
        : null,
  });

  return timeline;
}

export function diffAdjustments(
  before: {
    amount: number;
    numberOfInstallments?: number | null;
    repaymentStartMonthYear?: string | null;
  },
  after: {
    amount: number;
    numberOfInstallments?: number | null;
    repaymentStartMonthYear?: string | null;
  },
): Record<string, { from: unknown; to: unknown }> | null {
  const diff: Record<string, { from: unknown; to: unknown }> = {};
  if (round2(before.amount) !== round2(after.amount)) {
    diff.amount = { from: round2(before.amount), to: round2(after.amount) };
  }
  if (
    (before.numberOfInstallments ?? null) !==
    (after.numberOfInstallments ?? null)
  ) {
    diff.numberOfInstallments = {
      from: before.numberOfInstallments ?? null,
      to: after.numberOfInstallments ?? null,
    };
  }
  if (
    (before.repaymentStartMonthYear ?? null) !==
    (after.repaymentStartMonthYear ?? null)
  ) {
    diff.repaymentStartMonthYear = {
      from: before.repaymentStartMonthYear ?? null,
      to: after.repaymentStartMonthYear ?? null,
    };
  }
  return Object.keys(diff).length > 0 ? diff : null;
}

/**
 * Computes per-loan repayment progress based on confirmed payroll periods (fixes employee-wide aggregation).
 */
export function computeLoanProgress(args: {
  amount: number;
  status: string;
  numberOfInstallments?: number | null;
  repaymentStartMonthYear?: string | null;
  confirmedEmployeePayrollPeriods?: Set<string>;
}): {
  paidAmount: number;
  remainingBalance: number;
  paidInstallments: number;
  totalInstallments: number;
  isRepaid: boolean;
} {
  const amount = round2(Math.max(0, Number(args.amount || 0)));
  const totalInstallments = Math.max(1, Number(args.numberOfInstallments || 1));

  if (args.status === 'completed') {
    return {
      paidAmount: amount,
      remainingBalance: 0,
      paidInstallments: totalInstallments,
      totalInstallments,
      isRepaid: true,
    };
  }

  if (args.status !== 'disbursed') {
    return {
      paidAmount: 0,
      remainingBalance: amount,
      paidInstallments: 0,
      totalInstallments,
      isRepaid: false,
    };
  }

  if (
    !args.repaymentStartMonthYear ||
    !validateMonthYear(args.repaymentStartMonthYear) ||
    !args.confirmedEmployeePayrollPeriods ||
    args.confirmedEmployeePayrollPeriods.size === 0
  ) {
    return {
      paidAmount: 0,
      remainingBalance: amount,
      paidInstallments: 0,
      totalInstallments,
      isRepaid: false,
    };
  }

  const [startYear, startMonth] = args.repaymentStartMonthYear
    .split('-')
    .map(Number);

  let paidInstallments = 0;
  for (let i = 0; i < totalInstallments; i++) {
    const dt = new Date(startYear, startMonth - 1 + i, 1);
    const period = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    if (args.confirmedEmployeePayrollPeriods.has(period)) {
      paidInstallments++;
    }
  }

  const paidAmount =
    paidInstallments >= totalInstallments
      ? amount
      : round2((amount / totalInstallments) * paidInstallments);
  const remainingBalance = round2(Math.max(0, amount - paidAmount));

  return {
    paidAmount,
    remainingBalance,
    paidInstallments,
    totalInstallments,
    isRepaid: remainingBalance <= 0.01,
  };
}
