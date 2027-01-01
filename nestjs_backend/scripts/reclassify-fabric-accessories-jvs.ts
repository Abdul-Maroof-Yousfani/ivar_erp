import 'dotenv/config';
import * as crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ManagementClient } from '@prisma/management-client';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { generateNextJvNumber, generateNextFolioNumber } from '../src/common/utils/voucher-number.util';

function decrypt(encryptedText: string, masterKeyString: string): string {
  const masterKey = Buffer.from(masterKeyString.slice(0, 32), 'utf-8');
  const [ivHex, authTagHex, encrypted] = encryptedText.split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

async function reclassifyTenant(dbUrl: string, label: string) {
  const pool = new Pool({ connectionString: dbUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter } as any);

  try {
    const marker = '[RECLASS-FABRIC-ACC-ASSETS]';
    const existing = await prisma.journalVoucher.findFirst({
      where: { description: { contains: marker }, status: 'approved' },
    });
    if (existing) {
      console.log(`[${label}] Already reclassified via ${existing.jvNo}. Skipping.`);
      return;
    }

    const [fabricAsset, accAsset] = await Promise.all([
      prisma.chartOfAccount.findFirst({ where: { code: '35010003', isActive: true } }),
      prisma.chartOfAccount.findFirst({ where: { code: '35010004', isActive: true } }),
    ]);

    if (!fabricAsset || !accAsset) {
      console.log(`[${label}] Missing 35010003 FABRIC or 35010004 ACCESSORIES account — skipping.`);
      return;
    }

    const misclassified = await prisma.$queryRaw<
      Array<{
        invoice_number: string;
        purchase_type: string;
        jv_no: string;
        account_id: string;
        account_code: string;
        debit: string;
      }>
    >`
      SELECT pi.invoice_number, pi.purchase_type, jv."jvNo" AS jv_no,
             coa.id AS account_id, coa.code AS account_code, d.debit::text
      FROM "purchase_invoices" pi
      JOIN "JournalVoucher" jv ON jv.description LIKE '%' || pi.invoice_number || '%' AND jv.status = 'approved'
      JOIN "JournalVoucherDetail" d ON d."journalVoucherId" = jv.id
      JOIN "ChartOfAccount" coa ON coa.id = d."accountId"
      WHERE pi.purchase_type IN ('FABRIC PURCHASED', 'ACCESSORIES PURCHASED')
        AND pi.status = 'APPROVED'
        AND coa.type = 'INCOME'
        AND d.debit > 0
      ORDER BY pi.invoice_number
    `;

    if (misclassified.length === 0) {
      console.log(`[${label}] No misclassified Fabric/Accessories Purchase JVs found.`);
      return;
    }

    let fabricTotal = 0;
    let accTotal = 0;
    const creditByIncomeAcc = new Map<string, { code: string; amount: number }>();

    for (const row of misclassified) {
      const amt = Number(row.debit || 0);
      if (amt <= 0) continue;
      if (row.purchase_type === 'FABRIC PURCHASED') fabricTotal += amt;
      else accTotal += amt;

      const prev = creditByIncomeAcc.get(row.account_id);
      if (prev) prev.amount += amt;
      else creditByIncomeAcc.set(row.account_id, { code: row.account_code, amount: amt });
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      const jvNo = await generateNextJvNumber(tx, now);
      const folio = await generateNextFolioNumber(tx, now);
      const description = `${marker} Reclassify ${misclassified.length} Fabric/Accessories purchase JVs from Other Income (50/5001) to Current Assets`;

      const jvLines: Array<{ accountId: string; debit: number; credit: number; narration: string }> = [];
      if (fabricTotal > 0) {
        jvLines.push({
          accountId: fabricAsset.id,
          debit: Number(fabricTotal.toFixed(2)),
          credit: 0,
          narration: 'Reclassify historical Fabric purchases to 35010003 FABRIC',
        });
      }
      if (accTotal > 0) {
        jvLines.push({
          accountId: accAsset.id,
          debit: Number(accTotal.toFixed(2)),
          credit: 0,
          narration: 'Reclassify historical Accessories purchases to 35010004 ACCESSORIES',
        });
      }
      for (const [accId, info] of creditByIncomeAcc.entries()) {
        jvLines.push({
          accountId: accId,
          debit: 0,
          credit: Number(info.amount.toFixed(2)),
          narration: `Reverse misclassified purchases from account ${info.code}`,
        });
      }

      const jv = await tx.journalVoucher.create({
        data: {
          jvNo,
          folio,
          jvDate: now,
          description,
          status: 'approved',
          details: {
            create: jvLines.map((l) => ({
              accountId: l.accountId,
              debit: l.debit,
              credit: l.credit,
              narration: l.narration,
              refBillNo: marker,
              taxType: 'Taxable',
            })),
          },
        },
      });

      for (const l of jvLines) {
        const coa = await tx.chartOfAccount.findUnique({ where: { id: l.accountId } });
        if (!coa) continue;
        const delta =
          coa.type === 'ASSET' || coa.type === 'EXPENSE'
            ? l.debit - l.credit
            : l.credit - l.debit;
        const newBal = Number(coa.balance) + delta;
        await tx.chartOfAccount.update({
          where: { id: coa.id },
          data: { balance: { increment: delta } },
        });
        await tx.accountTransaction.create({
          data: {
            accountId: coa.id,
            debit: l.debit,
            credit: l.credit,
            balanceAfter: newBal,
            sourceType: 'JOURNAL_VOUCHER',
            sourceId: jv.id,
            sourceRef: jvNo,
            narration: l.narration,
            refBillNo: marker,
            taxType: 'Taxable',
            description,
            transactionDate: now,
          },
        });
      }

      console.log(`[${label}] Created Reclassification JV ${jvNo}: Fabric Dr=${fabricTotal}, Accessories Dr=${accTotal}`);
    });
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

async function main() {
  const managementUrl = process.env.DATABASE_URL_MANAGEMENT || process.env.DATABASE_URL;
  const masterKey = process.env.MASTER_ENCRYPTION_KEY;
  if (!managementUrl || !masterKey) {
    throw new Error('DATABASE_URL_MANAGEMENT / MASTER_ENCRYPTION_KEY required in .env');
  }

  const mPool = new Pool({ connectionString: managementUrl });
  const mAdapter = new PrismaPg(mPool);
  const management = new ManagementClient({ adapter: mAdapter } as any);

  try {
    const companies = await management.company.findMany({ where: { status: 'active' } });
    for (const company of companies) {
      let connectionString = company.dbUrl;
      if (company.dbPassword) {
        const decPass = encodeURIComponent(decrypt(company.dbPassword, masterKey));
        connectionString = `postgresql://${company.dbUser}:${decPass}@${company.dbHost || 'localhost'}:${company.dbPort || 5432}/${company.dbName}?schema=public`;
      }
      if (connectionString) {
        await reclassifyTenant(connectionString, `${company.code} (${company.dbName})`);
      }
    }
  } finally {
    await management.$disconnect();
    await mPool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
