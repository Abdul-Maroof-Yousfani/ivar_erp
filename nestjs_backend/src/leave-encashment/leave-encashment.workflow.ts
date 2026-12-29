/**
 * Pure helpers for the Leave Encashment workflow (no DB / Nest dependencies).
 *
 * Client workflow (IVAR – Attachment B):
 *   Employee -> HR Admin review -> CEO approval -> Completed
 * Status shown to employee:
 *   Submitted -> Pending at HR Admin -> Pending at CEO -> Completed / Rejected
 */

export type EncashmentWorkflowStatus =
  | 'submitted'
  | 'pending_hr_admin'
  | 'pending_ceo'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export const WORKFLOW_LABELS: Record<EncashmentWorkflowStatus, string> = {
  submitted: 'Submitted',
  pending_hr_admin: 'Pending at HR Admin',
  pending_ceo: 'Pending at CEO',
  completed: 'Completed',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

/** Default human readable role for each approval level (used when role name is unknown). */
export const LEVEL_ROLE_LABELS: Record<number, string> = {
  1: 'HR Admin',
  2: 'CEO',
};

export interface WorkflowRecordLike {
  status?: string | null;
  approvalStatus?: string | null;
  approval1Status?: string | null;
  approval2?: string | null;
  approval2Status?: string | null;
  reviewStartedAt?: Date | string | null;
}

const isLevelDone = (s?: string | null) =>
  s === 'approved' || s === 'auto-approved';

export function deriveWorkflowStatus(
  rec: WorkflowRecordLike,
): EncashmentWorkflowStatus {
  if (rec.status === 'cancelled' || rec.approvalStatus === 'cancelled') {
    return 'cancelled';
  }
  if (rec.approvalStatus === 'rejected' || rec.status === 'rejected') {
    return 'rejected';
  }
  if (rec.approvalStatus === 'approved') return 'completed';

  if (!isLevelDone(rec.approval1Status)) {
    return rec.reviewStartedAt ? 'pending_hr_admin' : 'submitted';
  }
  // Level 1 done, still not approved => waiting for level 2 (CEO)
  return 'pending_ceo';
}

/** Which approval level (1/2) is currently pending, or null when finished. */
export function getPendingLevel(rec: {
  approvalStatus?: string | null;
  status?: string | null;
  approval1Status?: string | null;
  approval2?: string | null;
  approval2Status?: string | null;
}): 1 | 2 | null {
  if (
    rec.approvalStatus === 'approved' ||
    rec.approvalStatus === 'rejected' ||
    rec.approvalStatus === 'cancelled' ||
    rec.status === 'cancelled'
  ) {
    return null;
  }
  if (!isLevelDone(rec.approval1Status)) return 1;
  if (rec.approval2 && rec.approval2Status !== 'approved') return 2;
  return null;
}

export const round2 = (n: number) =>
  Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Client confirmed formula: perDay = (gross * 12) / 365 ; amount = days * perDay
 */
export function calcEncashment(gross: number, days: number) {
  const annualSalary = round2(gross * 12);
  const perDayAmount = round2((gross * 12) / 365);
  const encashmentAmount = round2(days * ((gross * 12) / 365));
  return { annualSalary, perDayAmount, encashmentAmount };
}

/** Current payment month = month of `from`. */
export function currentPaymentPeriod(from: Date = new Date()) {
  const paymentMonth = String(from.getMonth() + 1).padStart(2, '0');
  const paymentYear = String(from.getFullYear());
  return {
    paymentMonth,
    paymentYear,
    paymentMonthYear: `${paymentYear}-${paymentMonth}`,
  };
}

/** Default payment month = month after `from` (HR Admin can change at approval). */
export function nextPaymentPeriod(from: Date = new Date()) {
  const d = new Date(from.getFullYear(), from.getMonth() + 1, 1);
  const paymentMonth = String(d.getMonth() + 1).padStart(2, '0');
  const paymentYear = String(d.getFullYear());
  return {
    paymentMonth,
    paymentYear,
    paymentMonthYear: `${paymentYear}-${paymentMonth}`,
  };
}

export function validatePaymentPeriod(month?: string, year?: string): boolean {
  if (!month || !year) return false;
  return /^(0[1-9]|1[0-2])$/.test(month) && /^\d{4}$/.test(year);
}

/** days must be > 0 with at most 2 decimals */
export function isValidDays(days: unknown): days is number {
  if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) {
    return false;
  }
  return Math.abs(days * 100 - Math.round(days * 100)) < 1e-6;
}
