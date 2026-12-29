import {
  calcEncashment,
  currentPaymentPeriod,
  deriveWorkflowStatus,
  getPendingLevel,
  isValidDays,
  nextPaymentPeriod,
  validatePaymentPeriod,
} from './leave-encashment.workflow';

describe('leave-encashment.workflow', () => {
  describe('deriveWorkflowStatus', () => {
    it('returns submitted when created and review has not started', () => {
      expect(
        deriveWorkflowStatus({
          status: 'pending',
          approvalStatus: 'pending',
          approval1Status: 'pending',
          reviewStartedAt: null,
        }),
      ).toBe('submitted');
    });

    it('returns pending_hr_admin once review has started at level 1', () => {
      expect(
        deriveWorkflowStatus({
          status: 'pending',
          approvalStatus: 'pending',
          approval1Status: 'pending',
          reviewStartedAt: new Date(),
        }),
      ).toBe('pending_hr_admin');
    });

    it('returns pending_ceo when level 1 is approved and level 2 is pending', () => {
      expect(
        deriveWorkflowStatus({
          status: 'pending',
          approvalStatus: 'pending',
          approval1Status: 'approved',
          approval2: 'ceo-user',
          approval2Status: 'pending',
        }),
      ).toBe('pending_ceo');
    });

    it('returns completed when approvalStatus is approved', () => {
      expect(
        deriveWorkflowStatus({
          status: 'active',
          approvalStatus: 'approved',
          approval1Status: 'approved',
          approval2Status: 'approved',
        }),
      ).toBe('completed');
    });

    it('returns rejected and cancelled accurately', () => {
      expect(
        deriveWorkflowStatus({
          status: 'rejected',
          approvalStatus: 'rejected',
        }),
      ).toBe('rejected');

      expect(
        deriveWorkflowStatus({
          status: 'cancelled',
          approvalStatus: 'cancelled',
        }),
      ).toBe('cancelled');
    });
  });

  describe('getPendingLevel', () => {
    it('returns 1, then 2, then null when completed/rejected/cancelled', () => {
      expect(
        getPendingLevel({
          approvalStatus: 'pending',
          approval1Status: 'pending',
          approval2: 'ceo-1',
          approval2Status: 'pending',
        }),
      ).toBe(1);

      expect(
        getPendingLevel({
          approvalStatus: 'pending',
          approval1Status: 'approved',
          approval2: 'ceo-1',
          approval2Status: 'pending',
        }),
      ).toBe(2);

      expect(
        getPendingLevel({
          approvalStatus: 'approved',
          approval1Status: 'approved',
          approval2: 'ceo-1',
          approval2Status: 'approved',
        }),
      ).toBeNull();

      expect(
        getPendingLevel({
          status: 'cancelled',
          approvalStatus: 'cancelled',
          approval1Status: 'pending',
        }),
      ).toBeNull();
    });
  });

  describe('calcEncashment & validation helpers', () => {
    it('computes annual, perDay (gross * 12 / 365), and total amount', () => {
      const res = calcEncashment(100000, 5);
      expect(res.annualSalary).toBe(1200000);
      expect(res.perDayAmount).toBe(3287.67);
      expect(res.encashmentAmount).toBe(16438.36);
    });

    it('computes current and next payment period across year boundary', () => {
      expect(currentPaymentPeriod(new Date(2026, 11, 29))).toEqual({
        paymentMonth: '12',
        paymentYear: '2026',
        paymentMonthYear: '2026-12',
      });
      expect(nextPaymentPeriod(new Date(2026, 11, 15))).toEqual({
        paymentMonth: '01',
        paymentYear: '2027',
        paymentMonthYear: '2027-01',
      });
    });

    it('validates payment period and days', () => {
      expect(validatePaymentPeriod('02', '2027')).toBe(true);
      expect(validatePaymentPeriod('13', '2027')).toBe(false);
      expect(validatePaymentPeriod('2', '2027')).toBe(false);

      expect(isValidDays(5)).toBe(true);
      expect(isValidDays(2.5)).toBe(true);
      expect(isValidDays(1.25)).toBe(true);
      expect(isValidDays(0)).toBe(false);
      expect(isValidDays(-1)).toBe(false);
      expect(isValidDays(1.234)).toBe(false);
    });
  });
});
