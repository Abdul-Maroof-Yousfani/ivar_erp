import 'dotenv/config';
import * as crypto from 'crypto';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient as ManagementClient } from '@prisma/management-client';
import { PrismaClient as TenantClient } from '@prisma/client';

function decrypt(encryptedText: string, masterKeyString: string): string {
  const masterKey = Buffer.from(masterKeyString.slice(0, 32), 'utf-8');
  const [ivHex, tagHex, encrypted] = encryptedText.split(':');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    masterKey,
    Buffer.from(ivHex, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

async function backfillTenant(tenantUrl: string, userMap: Map<string, string>) {
  const pool = new Pool({ connectionString: tenantUrl });
  const prisma = new TenantClient({ adapter: new PrismaPg(pool) } as any);

  try {
    const loans = await prisma.loanRequest.findMany({
      include: {
        employee: { select: { employeeName: true } },
        approvalSteps: true,
        actions: true,
      },
    });

    let updatedCount = 0;
    for (const loan of loans) {
      const updates: any = {};
      if (loan.requestedAmount == null) updates.requestedAmount = loan.amount;
      if (loan.requestedInstallments == null && loan.numberOfInstallments != null) {
        updates.requestedInstallments = loan.numberOfInstallments;
      }
      if (
        (loan.status === 'disbursed' || loan.status === 'completed') &&
        !loan.disbursedAt
      ) {
        updates.disbursedAt = loan.updatedAt;
      }

      if (Object.keys(updates).length > 0) {
        await prisma.loanRequest.update({ where: { id: loan.id }, data: updates });
        updatedCount++;
      }

      if (loan.approvalSteps.length === 0) {
        const stepsToCreate: any[] = [];
        if (loan.approval1 || loan.approval1Status) {
          stepsToCreate.push({
            loanRequestId: loan.id,
            level: 1,
            label: 'Level 1',
            approverType: 'legacy',
            approverUserId: loan.approval1 || null,
            status:
              loan.approval1Status === 'auto-approved'
                ? 'approved'
                : loan.approval1Status || 'pending',
            actedById:
              loan.approval1Status === 'approved' ||
              loan.approval1Status === 'rejected'
                ? loan.approval1
                : null,
            actedByName: loan.approval1 ? userMap.get(loan.approval1) || null : null,
            actedAt: loan.approval1Date || null,
          });
        }
        if (loan.approval2 || loan.approval2Status) {
          const l1Done =
            loan.approval1Status === 'approved' ||
            loan.approval1Status === 'auto-approved';
          stepsToCreate.push({
            loanRequestId: loan.id,
            level: 2,
            label: 'Level 2',
            approverType: 'legacy',
            approverUserId: loan.approval2 || null,
            status:
              loan.approval2Status === 'approved' ||
              loan.approval2Status === 'rejected'
                ? loan.approval2Status
                : l1Done
                  ? 'pending'
                  : 'waiting',
            actedById:
              loan.approval2Status === 'approved' ||
              loan.approval2Status === 'rejected'
                ? loan.approval2
                : null,
            actedByName: loan.approval2 ? userMap.get(loan.approval2) || null : null,
            actedAt: loan.approval2Date || null,
          });
        }
        if (stepsToCreate.length > 0) {
          await prisma.loanRequestApprovalStep.createMany({ data: stepsToCreate });
        }
      }

      if (loan.actions.length === 0) {
        const actionsToCreate: any[] = [
          {
            loanRequestId: loan.id,
            level: null,
            action: 'submitted',
            remarks: loan.reason,
            actorUserId: loan.createdById || 'system',
            actorName:
              (loan.createdById && userMap.get(loan.createdById)) ||
              loan.employee?.employeeName ||
              'Employee',
            actorRole: 'Employee',
            createdAt: loan.createdAt,
          },
        ];

        if (loan.approval1Status === 'approved' && loan.approval1Date) {
          actionsToCreate.push({
            loanRequestId: loan.id,
            level: 1,
            action: 'approved',
            remarks: loan.remarks || null,
            actorUserId: loan.approval1 || loan.approvedById || 'system',
            actorName:
              (loan.approval1 && userMap.get(loan.approval1)) || 'Approver',
            actorRole: 'Level 1',
            createdAt: loan.approval1Date,
          });
        }

        if (loan.approval2Status === 'approved' && loan.approval2Date) {
          actionsToCreate.push({
            loanRequestId: loan.id,
            level: 2,
            action: 'approved',
            remarks: loan.remarks || null,
            actorUserId: loan.approval2 || loan.approvedById || 'system',
            actorName:
              (loan.approval2 && userMap.get(loan.approval2)) || 'Approver',
            actorRole: 'Level 2',
            createdAt: loan.approval2Date,
          });
        }

        if (loan.status === 'rejected') {
          actionsToCreate.push({
            loanRequestId: loan.id,
            level: loan.rejectedAtLevel || 1,
            action: 'rejected',
            remarks: loan.rejectionReason || loan.remarks || null,
            actorUserId: loan.approvedById || 'system',
            actorName:
              (loan.approvedById && userMap.get(loan.approvedById)) || 'Approver',
            actorRole: 'Approver',
            createdAt: loan.approvedAt || loan.updatedAt,
          });
        }

        if (loan.status === 'disbursed' || loan.status === 'completed') {
          actionsToCreate.push({
            loanRequestId: loan.id,
            level: null,
            action: 'disbursed',
            remarks: 'Legacy disbursed loan',
            actorUserId: loan.updatedById || 'system',
            actorName:
              (loan.updatedById && userMap.get(loan.updatedById)) || 'Accounts',
            actorRole: 'Accounts',
            createdAt: loan.disbursedAt || loan.updatedAt,
          });
        }

        await prisma.loanRequestAction.createMany({ data: actionsToCreate });
      }
    }

    console.log(`   ✅ Backfilled ${loans.length} loans (${updatedCount} updated)`);
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

async function main() {
  const managementUrl = process.env.DATABASE_URL_MANAGEMENT;
  const masterKey = process.env.MASTER_ENCRYPTION_KEY;
  if (!managementUrl || !masterKey) {
    throw new Error('DATABASE_URL_MANAGEMENT and MASTER_ENCRYPTION_KEY required');
  }

  const pool = new Pool({ connectionString: managementUrl });
  const management = new ManagementClient({ adapter: new PrismaPg(pool) } as any);

  try {
    const [companies, users] = await Promise.all([
      management.company.findMany({ where: { status: 'active' } }),
      management.user.findMany({
        select: { id: true, firstName: true, lastName: true, email: true },
      }),
    ]);

    const userMap = new Map(
      users.map((u) => [
        u.id,
        `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'User',
      ]),
    );

    for (const company of companies) {
      console.log(`👉 Backfilling tenant: ${company.name} (${company.code})`);
      let url = company.dbUrl;
      if (company.dbPassword) {
        try {
          const pw = encodeURIComponent(decrypt(company.dbPassword, masterKey));
          url = `postgresql://${company.dbUser}:${pw}@${company.dbHost || 'localhost'}:${company.dbPort || 5432}/${company.dbName}?schema=public`;
        } catch {
          // fallback to dbUrl
        }
      }
      if (!url) continue;
      await backfillTenant(url, userMap);
    }
  } finally {
    await management.$disconnect();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Backfill failed:', err);
  process.exit(1);
});
