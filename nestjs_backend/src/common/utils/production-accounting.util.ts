import { AccountType } from '@prisma/client';
import { AccountingService, JournalLine } from '../../finance/accounting/accounting.service';
import { FinanceAccountConfigService } from '../../finance/finance-account-config/finance-account-config.service';
import { AccountRoleKey } from '../../finance/finance-account-config/dto/finance-account-config.dto';
import {
  generateNextFolioNumber,
  generateNextJvNumber,
} from './voucher-number.util';

export type ManufacturingAccountRole =
  | AccountRoleKey.FABRIC_ASSET
  | AccountRoleKey.ACCESSORIES_ASSET
  | AccountRoleKey.WIP_VENDOR_STOCK
  | AccountRoleKey.FINISHED_GOODS_ASSET
  | AccountRoleKey.B_GRADE_STOCK_ASSET
  | AccountRoleKey.INVENTORY_SHORTAGE;

interface AccountFallbackSpec {
  codes: string[];
  names: string[];
  type: AccountType;
  autoCreate?: {
    code: string;
    name: string;
    parentCodes: string[];
  };
}

const MANUFACTURING_ACCOUNT_FALLBACKS: Record<
  ManufacturingAccountRole,
  AccountFallbackSpec
> = {
  [AccountRoleKey.FABRIC_ASSET]: {
    codes: ['35010003'],
    names: ['FABRIC'],
    type: 'ASSET',
  },
  [AccountRoleKey.ACCESSORIES_ASSET]: {
    codes: ['35010004'],
    names: ['ACCESSORIES'],
    type: 'ASSET',
  },
  [AccountRoleKey.WIP_VENDOR_STOCK]: {
    codes: ['35010009'],
    names: ['WIP - VENDOR STOCK', 'WIP VENDOR STOCK', 'WORK IN PROGRESS'],
    type: 'ASSET',
    autoCreate: {
      code: '35010009',
      name: 'WIP - VENDOR STOCK',
      parentCodes: ['3501', '35'],
    },
  },
  [AccountRoleKey.FINISHED_GOODS_ASSET]: {
    codes: ['35010001'],
    names: ['IVAR WAREHOUSE STOCK', 'FINISHED GOODS'],
    type: 'ASSET',
  },
  [AccountRoleKey.B_GRADE_STOCK_ASSET]: {
    codes: ['35010005'],
    names: ['B STOCK', 'B-GRADE STOCK', 'B GRADE STOCK'],
    type: 'ASSET',
  },
  [AccountRoleKey.INVENTORY_SHORTAGE]: {
    codes: ['52010020', '60040002'],
    names: ['STOCK LOSS EXPENSE', 'INVENTORY SHORTAGE'],
    type: 'EXPENSE',
  },
};

/**
 * Resolve a manufacturing / inventory ChartOfAccount ID:
 * 1. Check FinanceAccountConfig mapping first (if configured).
 * 2. Fallback to standard IVAR COA codes / names.
 * 3. For WIP_VENDOR_STOCK only, auto-create leaf ASSET account 35010009 under group 3501 if missing.
 */
export async function resolveManufacturingAccount(
  tx: any,
  financeConfig: FinanceAccountConfigService | undefined,
  role: ManufacturingAccountRole,
): Promise<string | null> {
  if (financeConfig) {
    const configured = await financeConfig.resolveAccountOptional(role, tx);
    if (configured) return configured;
  }

  const spec = MANUFACTURING_ACCOUNT_FALLBACKS[role];
  if (!spec) return null;

  const found = await tx.chartOfAccount.findFirst({
    where: {
      type: spec.type,
      isGroup: false,
      isActive: true,
      OR: [
        ...spec.codes.map((code) => ({ code })),
        ...spec.names.map((name) => ({
          name: { equals: name, mode: 'insensitive' },
        })),
      ],
    },
    select: { id: true },
  });

  if (found?.id) return found.id;

  if (spec.autoCreate) {
    const parent = await tx.chartOfAccount.findFirst({
      where: {
        code: { in: spec.autoCreate.parentCodes },
        type: spec.type,
        isActive: true,
      },
      orderBy: { code: 'desc' },
      select: { id: true },
    });

    if (parent) {
      let code = spec.autoCreate.code;
      let codeExists = await tx.chartOfAccount.findFirst({
        where: { code },
        select: { id: true },
      });
      if (codeExists) {
        // Pick a non-colliding code under 3501
        const siblings = await tx.chartOfAccount.findMany({
          where: { parentId: parent.id },
          select: { code: true },
        });
        const numericCodes = siblings
          .map((s: { code: string }) => parseInt(s.code, 10))
          .filter((n: number) => !isNaN(n));
        const nextNum =
          numericCodes.length > 0 ? Math.max(...numericCodes) + 1 : 35010009;
        code = String(nextNum);
        codeExists = await tx.chartOfAccount.findFirst({
          where: { code },
          select: { id: true },
        });
      }

      if (!codeExists) {
        const created = await tx.chartOfAccount.create({
          data: {
            code,
            name: spec.autoCreate.name,
            type: spec.type,
            parentId: parent.id,
            isGroup: false,
            isActive: true,
          },
          select: { id: true },
        });
        return created.id;
      }
    }
  }

  return null;
}

/**
 * Create an approved Journal Voucher and post its lines to the General Ledger atomically.
 * Skips silently if there are no non-zero lines, any line is missing an accountId, or Dr != Cr cannot be reconciled.
 */
export async function postManufacturingJv(
  tx: any,
  accounting: AccountingService | undefined,
  params: {
    date: Date;
    description: string;
    refBillNo: string;
    lines: Array<{
      accountId: string | null;
      tagAccountId?: string | null;
      debit: number;
      credit: number;
      narration: string;
      refBillNo?: string;
    }>;
  },
) {
  if (!accounting) return null;

  const nonZero = params.lines
    .map((l) => ({
      ...l,
      debit: Number((Number(l.debit) || 0).toFixed(2)),
      credit: Number((Number(l.credit) || 0).toFixed(2)),
    }))
    .filter((l) => l.debit > 0 || l.credit > 0);

  if (nonZero.length < 2) return null;
  if (nonZero.some((l) => !l.accountId)) return null;

  const totalDr = Number(nonZero.reduce((s, l) => s + l.debit, 0).toFixed(2));
  const totalCr = Number(nonZero.reduce((s, l) => s + l.credit, 0).toFixed(2));
  const diff = Number((totalDr - totalCr).toFixed(2));

  // Only auto-adjust tiny rounding differences (<= 0.05)
  if (Math.abs(diff) > 0.05) {
    return null;
  }
  if (diff !== 0) {
    const target = [...nonZero]
      .reverse()
      .find((l) => (diff > 0 ? l.credit > 0 : l.debit > 0));
    if (target) {
      if (diff > 0) target.credit = Number((target.credit + diff).toFixed(2));
      else target.debit = Number((target.debit - diff).toFixed(2));
    }
  }

  // Merge duplicate accountId+side lines so JVs stay concise and clean
  const mergedMap = new Map<
    string,
    {
      accountId: string;
      tagAccountId: string | null;
      debit: number;
      credit: number;
      narration: string;
      refBillNo: string;
    }
  >();

  for (const l of nonZero) {
    const side = l.debit > 0 ? 'DR' : 'CR';
    const key = `${l.accountId}::${l.tagAccountId || ''}::${side}`;
    const existing = mergedMap.get(key);
    if (existing) {
      existing.debit = Number((existing.debit + l.debit).toFixed(2));
      existing.credit = Number((existing.credit + l.credit).toFixed(2));
    } else {
      mergedMap.set(key, {
        accountId: l.accountId!,
        tagAccountId: l.tagAccountId || null,
        debit: l.debit,
        credit: l.credit,
        narration: l.narration,
        refBillNo: l.refBillNo || params.refBillNo,
      });
    }
  }

  const finalLines = Array.from(mergedMap.values());
  const jvNo = await generateNextJvNumber(tx, params.date);
  const folio = await generateNextFolioNumber(tx, params.date);

  const createdJv = await tx.journalVoucher.create({
    data: {
      jvNo,
      folio,
      jvDate: params.date,
      description: params.description,
      status: 'approved',
      details: {
        create: finalLines.map((l) => ({
          accountId: l.accountId,
          tagAccountId: l.tagAccountId,
          debit: l.debit,
          credit: l.credit,
          narration: l.narration,
          refBillNo: l.refBillNo,
          taxType: 'Taxable',
        })),
      },
    },
    include: { details: true },
  });

  const journalLines: JournalLine[] = finalLines.map((l) => ({
    accountId: l.accountId,
    tagAccountId: l.tagAccountId || undefined,
    debit: l.debit,
    credit: l.credit,
    narration: l.narration,
    refBillNo: l.refBillNo,
    taxType: 'Taxable',
  }));

  await accounting.postLines(
    journalLines,
    {
      sourceType: 'JOURNAL_VOUCHER',
      sourceId: createdJv.id,
      sourceRef: createdJv.jvNo,
      description: params.description,
      transactionDate: params.date,
    },
    tx,
  );

  return createdJv;
}
