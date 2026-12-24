/**
 * ============================================================================
 * IVAR ERP - DISPATCH PENDING WARNING LETTER NOTIFICATIONS & FIREBASE PUSHES
 * ============================================================================
 *
 * Purpose:
 *   Finds AttendanceWarning records where `pushSent = false` (e.g. after running
 *   reset-and-reupload-attendance.ts) and:
 *     1. Creates an in-app Notification row in Master DB if `notificationId` is null
 *        (skip with `--skip-inapp`).
 *     2. Dispatches a Firebase FCM push notification via FirebasePushService to all
 *        active device tokens (`UserFcmToken`) for the employee's `userId`.
 *     3. Updates `AttendanceWarning` with `notificationId`, `pushSent`, `pushSentAt`,
 *        and `pushError`.
 *
 * Safety:
 *   - 100% Read-Only DRY-RUN by default. Dispatches only when `--commit` is passed.
 *
 * Usage:
 *   Dry-run (preview pending warnings & active FCM token counts):
 *     bun scripts/dispatch-pending-warning-pushes.ts
 *     bun scripts/dispatch-pending-warning-pushes.ts --tenant ivar --year-month 2026-12
 *
 *   Live commit (send notifications + FCM pushes):
 *     bun scripts/dispatch-pending-warning-pushes.ts --commit
 *
 * Optional flags:
 *   --tenant <identifier>   Target company code, dbName, or name in Management DB
 *   --year-month <YYYY-MM>  Filter AttendanceWarnings by yearMonth (e.g. 2026-12)
 *   --skip-inapp            Only send Firebase FCM push (do not create Master Notification rows)
 *   --commit                Execute dispatches (without this flag, runs in dry-run mode)
 * ============================================================================
 */

import * as path from 'path';
import * as crypto from 'crypto';
import * as dotenv from 'dotenv';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ManagementClient } from '@prisma/management-client';
import { FirebasePushService } from '../src/notifications/firebase-push.service';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const PUSH_BODY_TEXT =
  'Our attendance records show you reported late on three (3) occasions. Please open HRMS to review and acknowledge this formal warning.';

function getArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const eqPrefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(eqPrefix));
  return found ? found.slice(eqPrefix.length) : null;
}

function decryptPassword(encryptedText: string, masterKeyString: string): string {
  if (!masterKeyString || masterKeyString.length < 32) {
    throw new Error('MASTER_ENCRYPTION_KEY must be at least 32 characters');
  }
  const masterKey = Buffer.from(masterKeyString.slice(0, 32), 'utf-8');
  const parts = encryptedText.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted text format');
  }
  const iv = Buffer.from(parts[0], 'hex');
  const authTag = Buffer.from(parts[1], 'hex');
  const encrypted = parts[2];

  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

async function resolveClients(tenantArg: string | null): Promise<{
  tenantPrisma: PrismaClient;
  tenantPool: Pool;
  managementClient: ManagementClient;
  managementPool: Pool;
  tenantLabel: string;
}> {
  const managementUrl = process.env.DATABASE_URL_MANAGEMENT;
  const masterKey = process.env.MASTER_ENCRYPTION_KEY;

  if (!managementUrl) {
    throw new Error('DATABASE_URL_MANAGEMENT is required for notifications & FCM tokens.');
  }

  const managementPool = new Pool({ connectionString: managementUrl });
  const managementClient = new ManagementClient({
    adapter: new PrismaPg(managementPool),
  } as any);

  await managementClient.$connect();

  let connectionString = process.env.DATABASE_URL || '';
  let tenantLabel = 'DATABASE_URL fallback';

  if (masterKey) {
    const companies = await managementClient.company.findMany({
      where: { status: 'active' },
      orderBy: { createdAt: 'asc' },
    });

    if (companies.length > 0) {
      let target: (typeof companies)[0] | undefined;

      if (tenantArg) {
        const needle = tenantArg.trim().toLowerCase();
        target = companies.find(
          (c) =>
            c.code.toLowerCase() === needle ||
            c.dbName.toLowerCase() === needle ||
            c.name.toLowerCase() === needle,
        );
        if (!target) {
          const available = companies
            .map((c) => `  - ${c.name} (code: ${c.code}, db: ${c.dbName})`)
            .join('\n');
          throw new Error(
            `No active company matched --tenant "${tenantArg}". Available:\n${available}`,
          );
        }
      } else if (companies.length === 1) {
        target = companies[0];
      } else {
        const ivarMatches = companies.filter(
          (c) =>
            c.code.toLowerCase() === 'ivar' ||
            c.name.toLowerCase().includes('ivar') ||
            c.dbName.toLowerCase().includes('ivar'),
        );
        if (ivarMatches.length === 1) {
          target = ivarMatches[0];
        } else {
          const available = companies
            .map((c) => `  - ${c.name} (code: ${c.code}, db: ${c.dbName})`)
            .join('\n');
          throw new Error(
            `Multiple active companies found. Re-run with --tenant <code>:\n${available}`,
          );
        }
      }

      if (target.dbPassword && target.dbUser && target.dbName) {
        const decPass = encodeURIComponent(
          decryptPassword(target.dbPassword, masterKey),
        );
        connectionString = `postgresql://${target.dbUser}:${decPass}@${target.dbHost || 'localhost'}:${target.dbPort || 5432}/${target.dbName}?schema=public`;
      } else if (target.dbUrl) {
        connectionString = target.dbUrl;
      }

      tenantLabel = `${target.name} (code=${target.code}, db=${target.dbName})`;
    }
  }

  if (!connectionString) {
    throw new Error('Could not resolve tenant database connection string.');
  }

  const tenantPool = new Pool({ connectionString });
  const tenantPrisma = new PrismaClient({
    adapter: new PrismaPg(tenantPool),
  } as any);
  await tenantPrisma.$connect();

  return {
    tenantPrisma,
    tenantPool,
    managementClient,
    managementPool,
    tenantLabel,
  };
}

async function main() {
  const isCommit = process.argv.includes('--commit');
  const skipInApp = process.argv.includes('--skip-inapp');
  const tenantArg = getArgValue('--tenant');
  const yearMonth = getArgValue('--year-month');

  console.log('====================================================================');
  console.log(`IVAR ERP - Dispatch Pending Warning Pushes (${isCommit ? 'LIVE COMMIT' : 'DRY-RUN'})`);
  console.log('====================================================================');

  const {
    tenantPrisma,
    tenantPool,
    managementClient,
    managementPool,
    tenantLabel,
  } = await resolveClients(tenantArg);

  try {
    const firebasePush = new FirebasePushService(managementClient as any);
    const fcmConfigured = firebasePush.isConfigured();

    console.log(`Target Tenant DB  : ${tenantLabel}`);
    console.log(`Year-Month Filter : ${yearMonth || 'All'}`);
    console.log(`In-App Notifs     : ${skipInApp ? 'Skip' : 'Create if missing'}`);
    console.log(`Firebase FCM      : ${fcmConfigured ? 'Configured ✔' : 'NOT CONFIGURED ❌'}`);
    console.log('--------------------------------------------------------------------');

    const where: any = { pushSent: false };
    if (yearMonth) {
      where.yearMonth = yearMonth;
    }

    const pendingWarnings = await tenantPrisma.attendanceWarning.findMany({
      where,
      orderBy: [{ yearMonth: 'asc' }, { issuedAt: 'asc' }],
      include: {
        employee: {
          select: {
            id: true,
            userId: true,
            employeeId: true,
            employeeName: true,
          },
        },
      },
    });

    console.log(`Pending Warnings (pushSent=false): ${pendingWarnings.length}\n`);

    if (pendingWarnings.length === 0) {
      console.log('✅ No pending warning letters to dispatch.');
      return;
    }

    const userIds = Array.from(
      new Set(
        pendingWarnings
          .map((w) => w.userId || w.employee?.userId)
          .filter((id): id is string => Boolean(id)),
      ),
    );

    const fcmTokenDelegate = (managementClient as any).userFcmToken;
    const activeTokens: Array<{ userId: string; platform: string | null; deviceName: string | null }> =
      userIds.length > 0 && fcmTokenDelegate
        ? await fcmTokenDelegate.findMany({
            where: { userId: { in: userIds }, isActive: true },
            select: { userId: true, platform: true, deviceName: true },
          })
        : [];

    const tokensByUser = new Map<string, typeof activeTokens>();
    for (const t of activeTokens) {
      const list = tokensByUser.get(t.userId) || [];
      list.push(t);
      tokensByUser.set(t.userId, list);
    }

    for (const w of pendingWarnings) {
      const effectiveUserId = w.userId || w.employee?.userId || null;
      const userTokens = effectiveUserId ? tokensByUser.get(effectiveUserId) || [] : [];
      const empCode = w.employee?.employeeId || w.employeeId;
      const empName = w.employee?.employeeName || 'Unknown';
      const notifStatus = w.notificationId ? 'exists' : skipInApp ? 'skip' : 'will create';

      console.log(
        `  - ${empCode} (${empName}) | ${w.yearMonth} | lates=${w.lateCount} | userId=${effectiveUserId || 'NONE'} | FCM tokens=${userTokens.length} | inAppNotif=${notifStatus}`,
      );
    }

    if (!isCommit) {
      console.log('\n====================================================================');
      console.log('🟡 DRY-RUN COMPLETE — No notifications or pushes were sent.');
      console.log('   Re-run with `--commit` to dispatch.');
      console.log('====================================================================');
      return;
    }

    console.log('\n🚀 DISPATCHING...');
    let sentCount = 0;
    let failedCount = 0;
    let noUserCount = 0;
    let inAppCreatedCount = 0;

    for (const w of pendingWarnings) {
      const empCode = w.employee?.employeeId || w.employeeId;
      const empName = w.employee?.employeeName || 'Unknown';
      const effectiveUserId = w.userId || w.employee?.userId || null;

      if (!effectiveUserId) {
        noUserCount++;
        await tenantPrisma.attendanceWarning.update({
          where: { id: w.id },
          data: { pushError: 'No linked userId on employee/warning' },
        });
        console.log(`  ⚠️ ${empCode} (${empName}): skipped — no userId linked`);
        continue;
      }

      let notificationId = w.notificationId || null;
      if (!notificationId && !skipInApp) {
        try {
          const notif = await managementClient.notification.create({
            data: {
              userId: effectiveUserId,
              title: w.title,
              message: w.message,
              category: 'attendance_warning',
              priority: 'urgent',
              actionType: 'attendance.warning-letter',
              actionPayload: JSON.stringify({
                warningId: w.id,
                employeeId: w.employeeId,
                yearMonth: w.yearMonth,
                lateCount: w.lateCount,
                lateDates: w.lateDates,
              }),
              entityType: 'AttendanceWarning',
              entityId: w.id,
              deliveryChannels: 'inApp',
              status: 'unread',
            },
          });
          notificationId = notif.id;
          inAppCreatedCount++;
        } catch (err: any) {
          console.warn(
            `  ⚠️ ${empCode} (${empName}): failed creating in-app notification: ${err?.message || err}`,
          );
        }
      }

      const pushRes = await firebasePush.sendToUser(effectiveUserId, {
        title: w.title,
        body: PUSH_BODY_TEXT,
        data: {
          type: 'ATTENDANCE_WARNING',
          warningId: w.id,
          warningType: w.warningType,
          yearMonth: w.yearMonth,
          employeeId: w.employeeId,
          lateCount: String(w.lateCount),
        },
      });

      const pushSent = Boolean(pushRes.sent);
      const pushSentAt = pushSent ? new Date() : null;
      const pushError = pushSent ? null : pushRes.error || 'Push dispatch failed';

      await tenantPrisma.attendanceWarning.update({
        where: { id: w.id },
        data: {
          userId: effectiveUserId,
          notificationId,
          pushSent,
          pushSentAt,
          pushError,
        },
      });

      if (pushSent) {
        sentCount++;
        console.log(
          `  ✔ ${empCode} (${empName}): Push SENT (${pushRes.successCount}/${pushRes.tokenCount} devices)`,
        );
      } else {
        failedCount++;
        console.log(
          `  ❌ ${empCode} (${empName}): Push NOT SENT (${pushError})`,
        );
      }
    }

    console.log('\n====================================================================');
    console.log(
      `✅ DISPATCH FINISHED: Push Sent=${sentCount}, Push Not Sent/Failed=${failedCount}, No UserId=${noUserCount}, In-App Notifs Created=${inAppCreatedCount}`,
    );
    console.log('====================================================================');
  } finally {
    await tenantPrisma.$disconnect().catch(() => {});
    await tenantPool.end().catch(() => {});
    await managementClient.$disconnect().catch(() => {});
    await managementPool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error('\n❌ Script failed:', err);
  process.exit(1);
});
