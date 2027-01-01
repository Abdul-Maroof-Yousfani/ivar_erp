import 'dotenv/config';
import * as crypto from 'crypto';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient as ManagementClient } from '@prisma/management-client';
import { PrismaClient as TenantClient } from '@prisma/client';

/**
 * Cleanup Attendance & Payroll for a given month/year (default: Feb 2027: 2027-02-01..2027-02-28).
 *
 * Usage (from nestjs_backend/):
 *   Dry run (shows counts without deleting):
 *     bun scripts/cleanup-feb-2027.ts
 *
 *   Delete for all active tenants:
 *     bun scripts/cleanup-feb-2027.ts --confirm
 *
 *   Delete for a specific tenant and/or employee code:
 *     bun scripts/cleanup-feb-2027.ts --tenant=ivar --employee=IVAR-0003 --confirm
 *     bun scripts/cleanup-feb-2027.ts --month=02 --year=2027 --confirm
 */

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

function getArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

async function cleanupTenant(args: {
  tenantUrl: string;
  month: string;
  year: string;
  employeeCode?: string;
  confirm: boolean;
}) {
  const { tenantUrl, month, year, employeeCode, confirm } = args;
  const monthNum = Number(month);
  const yearNum = Number(year);
  const monthPadded = String(monthNum).padStart(2, '0');
  const monthUnpadded = String(monthNum);
  const monthYear = `${year}-${monthPadded}`;

  // Matches payroll.service.ts attendance query boundaries
  const attendanceStart = new Date(
    Date.UTC(yearNum, monthNum - 1, 1) - 12 * 60 * 60 * 1000,
  );
  const attendanceEnd = new Date(
    Date.UTC(yearNum, monthNum, 0, 23, 59, 59, 999),
  );

  const pool = new Pool({ connectionString: tenantUrl });
  const prisma = new TenantClient({ adapter: new PrismaPg(pool) } as any);

  try {
    let targetEmployeeId: string | undefined;
    if (employeeCode) {
      const emp = await prisma.employee.findUnique({
        where: { employeeId: employeeCode },
        select: { id: true, employeeId: true, employeeName: true },
      });
      if (!emp) {
        console.log(`   ⚠️  Employee "${employeeCode}" not found in this tenant, skipping.`);
        return;
      }
      targetEmployeeId = emp.id;
      console.log(`   🎯 Target employee: ${emp.employeeName} (${emp.employeeId})`);
    }

    const attendanceWhere: any = {
      date: { gte: attendanceStart, lte: attendanceEnd },
      ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
    };

    const payrolls = await prisma.payroll.findMany({
      where: {
        year: String(yearNum),
        month: { in: [monthPadded, monthUnpadded] },
      },
      include: { details: { select: { id: true, employeeId: true } } },
    });
    const payrollIds = payrolls.map((p) => p.id);

    const attendanceCount = await prisma.attendance.count({
      where: attendanceWhere,
    });
    const payrollDetailCount = payrollIds.length
      ? await prisma.payrollDetail.count({
          where: {
            payrollId: { in: payrollIds },
            ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
          },
        })
      : 0;
    const eobiCount = await prisma.eOBIContribution.count({
      where: {
        OR: [
          ...(payrollIds.length ? [{ payrollId: { in: payrollIds } }] : []),
          { month: { in: [monthPadded, monthUnpadded] }, year: String(yearNum) },
          { monthYear },
        ],
        ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
      },
    });

    console.log(
      `   📊 Found: Attendance=${attendanceCount}, PayrollHeaders=${payrolls.length}, PayrollDetails=${payrollDetailCount}, EOBIContributions=${eobiCount}`,
    );

    if (!confirm) {
      console.log('   ℹ️  Dry-run only. Re-run with --confirm to delete.');
      return;
    }

    await prisma.$transaction(async (tx) => {
      const delAtt = await tx.attendance.deleteMany({ where: attendanceWhere });

      const delEobi = await tx.eOBIContribution.deleteMany({
        where: {
          OR: [
            ...(payrollIds.length ? [{ payrollId: { in: payrollIds } }] : []),
            { month: { in: [monthPadded, monthUnpadded] }, year: String(yearNum) },
            { monthYear },
          ],
          ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
        },
      });

      let delSSCount = 0;
      if (targetEmployeeId) {
        const regs = await tx.socialSecurityEmployeeRegistration.findMany({
          where: { employeeId: targetEmployeeId },
          select: { id: true },
        });
        const regIds = regs.map((r) => r.id);
        if (regIds.length > 0) {
          const delSS = await tx.socialSecurityContribution.deleteMany({
            where: {
              employeeRegistrationId: { in: regIds },
              month: { in: [monthPadded, monthUnpadded] },
              year: String(yearNum),
            },
          });
          delSSCount = delSS.count;
        }
      } else {
        const delSS = await tx.socialSecurityContribution.deleteMany({
          where: {
            month: { in: [monthPadded, monthUnpadded] },
            year: String(yearNum),
          },
        });
        delSSCount = delSS.count;
      }

      let delDetailsCount = 0;
      let delPayrollsCount = 0;

      if (payrollIds.length > 0) {
        if (targetEmployeeId) {
          const delDetails = await tx.payrollDetail.deleteMany({
            where: {
              payrollId: { in: payrollIds },
              employeeId: targetEmployeeId,
            },
          });
          delDetailsCount = delDetails.count;

          for (const pid of payrollIds) {
            const remaining = await tx.payrollDetail.count({
              where: { payrollId: pid },
            });
            if (remaining === 0) {
              await tx.payroll.delete({ where: { id: pid } });
              delPayrollsCount++;
            } else {
              const agg = await tx.payrollDetail.aggregate({
                where: { payrollId: pid },
                _sum: { netSalary: true },
              });
              await tx.payroll.update({
                where: { id: pid },
                data: { totalAmount: agg._sum.netSalary || 0 },
              });
            }
          }
        } else {
          const delPayrolls = await tx.payroll.deleteMany({
            where: { id: { in: payrollIds } },
          });
          delPayrollsCount = delPayrolls.count;
          delDetailsCount = payrollDetailCount;
        }
      }

      console.log(
        `   ✅ Deleted: Attendance=${delAtt.count}, PayrollHeaders=${delPayrollsCount}, PayrollDetails=${delDetailsCount}, EOBI=${delEobi.count}, SocialSecurity=${delSSCount}`,
      );
    });
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

async function main() {
  const month = getArg('month') || '02';
  const year = getArg('year') || '2027';
  const tenantCode = getArg('tenant');
  const employeeCode = getArg('employee');
  const confirm = hasFlag('confirm');

  console.log(
    `\n🧹 Cleanup Target: Month=${month}/${year}${employeeCode ? `, Employee=${employeeCode}` : ' (All employees)'}${tenantCode ? `, Tenant=${tenantCode}` : ' (All active tenants)'} | Mode=${confirm ? 'DELETE' : 'DRY-RUN'}\n`,
  );

  const managementUrl = process.env.DATABASE_URL_MANAGEMENT;
  const masterKey = process.env.MASTER_ENCRYPTION_KEY;

  if (!managementUrl || !masterKey) {
    // Fallback to single DATABASE_URL if running against direct tenant DB
    if (process.env.DATABASE_URL) {
      console.log('👉 Using DATABASE_URL from .env');
      await cleanupTenant({
        tenantUrl: process.env.DATABASE_URL,
        month,
        year,
        employeeCode,
        confirm,
      });
      return;
    }
    throw new Error('DATABASE_URL_MANAGEMENT and MASTER_ENCRYPTION_KEY (or DATABASE_URL) are required');
  }

  const pool = new Pool({ connectionString: managementUrl });
  const management = new ManagementClient({ adapter: new PrismaPg(pool) } as any);

  try {
    const companies = await management.company.findMany({
      where: {
        status: 'active',
        ...(tenantCode ? { code: tenantCode } : {}),
      },
    });

    if (companies.length === 0) {
      console.log('⚠️  No matching active tenants found.');
      return;
    }

    for (const company of companies) {
      console.log(`👉 Tenant: ${company.name} (${company.code})`);
      let url = company.dbUrl;
      if (company.dbPassword) {
        try {
          const pw = encodeURIComponent(decrypt(company.dbPassword, masterKey));
          url = `postgresql://${company.dbUser}:${pw}@${company.dbHost || 'localhost'}:${company.dbPort || 5432}/${company.dbName}?schema=public`;
        } catch {
          // fallback to dbUrl
        }
      }
      if (!url) {
        console.log(`   ❌ Missing DB connection string for ${company.code}`);
        continue;
      }
      await cleanupTenant({
        tenantUrl: url,
        month,
        year,
        employeeCode,
        confirm,
      });
    }
  } finally {
    await management.$disconnect();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('❌ Cleanup failed:', err);
  process.exit(1);
});
