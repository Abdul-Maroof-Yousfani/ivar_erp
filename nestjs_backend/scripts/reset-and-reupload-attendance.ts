/**
 * ============================================================================
 * IVAR ERP - ATTENDANCE RESET & CSV RE-UPLOAD SCRIPT
 * ============================================================================
 *
 * Purpose:
 *   1. Removes old Attendance records and stale AttendanceWarning records
 *      (plus linked Master DB warning notifications).
 *   2. Parses the Attendance Journey CSV (or standard bulk CSV) and extracts
 *      Employee ID, Date, Check In, Check Out (and Notes).
 *   3. Re-calculates workingHours, overtimeHours, lateMinutes, earlyLeaveMinutes,
 *      breakDuration, and status using each employee's CURRENT WorkingHoursPolicy
 *      / WorkingHoursPolicyAssignment and active Holidays.
 *   4. Re-evaluates and issues AttendanceWarning records ONLY on the 3rd late
 *      arrival per month (for policies with lateDeductionType === 'every-3-lates').
 *
 * Safety:
 *   - 100% Read-Only DRY-RUN by default. Mutates DB ONLY when `--commit` is passed.
 *   - Tenant DB delete + insert + warning rebuild run inside an atomic transaction.
 *   - Multi-tenant safe: requires `--tenant <code|dbName|name>` if multiple active
 *     companies exist and none uniquely matches 'ivar' (falls back to DATABASE_URL).
 *
 * Usage:
 *   Dry-run (preview only):
 *     bun scripts/reset-and-reupload-attendance.ts
 *     bun scripts/reset-and-reupload-attendance.ts --tenant ivar --csv scripts/data/ivar-attendance-dec-2026.csv
 *
 *   Live commit:
 *     bun scripts/reset-and-reupload-attendance.ts --commit
 *     bun scripts/reset-and-reupload-attendance.ts --tenant ivar --commit
 *
 * Optional flags:
 *   --csv <path>          Path to CSV file (default: scripts/data/ivar-attendance-dec-2026.csv)
 *   --tenant <identifier> Target company code, dbName, or name in Management DB
 *   --scope-csv-dates     Only delete Attendance within CSV min..max dates and Warnings in CSV months
 *                         (default deletes ALL Attendance and AttendanceWarning records)
 *   --skip-empty-times    Skip rows where both Check In and Check Out are '-' even if status is 'On Time'
 *   --no-notes            Do not copy Notes from CSV
 *   --ignore-joining-date Allow dates before employee.joiningDate
 *   --notify              Also create in-app Notification rows in Master DB for new 3rd-late warnings
 *   --commit              Execute changes (without this flag, runs in dry-run preview mode)
 * ============================================================================
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as dotenv from 'dotenv';
import { parse as parseCsv } from 'csv-parse/sync';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/client';
import { PrismaClient as ManagementClient } from '@prisma/management-client';
import {
  getAppTimezone,
  getAttendanceField,
  normalizeAttendanceCell,
  parseAttendanceDate,
  parseAttendanceTimeOrDateTime,
} from '../src/common/utils/attendance-upload.util';
import {
  calculateAttendanceMetricsWithPolicy,
  evaluateCheckInAgainstPolicy,
  findHolidayForUtcDate,
  isWeeklyOffForPolicy,
  resolvePostMidnightCheckOut,
} from '../src/common/utils/attendance-policy.util';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const TWO_LATE_WARNING_TITLE = 'IVAR WARNING LETTER';
const TWO_LATE_WARNING_MESSAGE = `Dear Employee,
Our attendance records show that you reported late to work on three (3) occasions. Repeated late arrival breaks company attendance policy. It disturbs daily operations and is unfair to colleagues who report on time. This letter is a formal warning and will be kept in your personal record.
You are required to follow these instructions from now on:
1.\tBe at your workplace and mark your attendance before the official reporting time every day.
2.\tIf an emergency may make you late, tell your line manager and HR before your reporting time. Notice given after you are already late will not be accepted.
3.\tAny late arrival, short leave or absence must be requested and approved through the HRMS in advance.
4.\tAttendance must be marked by you personally. Proxy attendance is strictly prohibited.
Please note: If you are late again, salary will be deducted as per company policy and a final warning will be issued. Any further violation after that may lead to strict disciplinary action, which can include suspension or termination.
We value you as part of our team and expect immediate improvement in your punctuality.
Please acknowledge this letter in the HRMS.
Regards,
Human Resources Department`;

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const PLACEHOLDER_NOTES = new Set([
  'absent',
  'weekly off',
  'not joined yet',
  'quaid-e-azam day',
  'holiday',
]);

interface CliOptions {
  csvPath: string;
  tenant: string | null;
  commit: boolean;
  scopeCsvDates: boolean;
  skipEmptyTimes: boolean;
  noNotes: boolean;
  ignoreJoiningDate: boolean;
  notify: boolean;
}

function getArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const eqPrefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(eqPrefix));
  return found ? found.slice(eqPrefix.length) : null;
}

function parseArgs(): CliOptions {
  const csvArg =
    getArgValue('--csv') ||
    path.resolve(__dirname, 'data/ivar-attendance-dec-2026.csv');
  return {
    csvPath: path.resolve(process.cwd(), csvArg),
    tenant: getArgValue('--tenant'),
    commit: process.argv.includes('--commit'),
    scopeCsvDates: process.argv.includes('--scope-csv-dates'),
    skipEmptyTimes: process.argv.includes('--skip-empty-times'),
    noNotes: process.argv.includes('--no-notes'),
    ignoreJoiningDate: process.argv.includes('--ignore-joining-date'),
    notify: process.argv.includes('--notify'),
  };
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

/**
 * Deterministic UTC date parser for DD-MMM-YYYY (e.g. "01-Dec-2026")
 * plus fallback to ERP's parseAttendanceDate for YYYY-MM-DD, DD-MM-YYYY, etc.
 */
function parseCsvDateUtc(rawValue: unknown): Date | null {
  if (rawValue === null || rawValue === undefined) return null;
  const raw = String(rawValue).trim();
  if (!raw) return null;

  const dMonY = /^(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{4})$/.exec(raw);
  if (dMonY) {
    const day = parseInt(dMonY[1], 10);
    const month = MONTH_MAP[dMonY[2].toLowerCase()];
    const year = parseInt(dMonY[3], 10);
    if (month && day >= 1 && day <= 31 && year >= 1900 && year <= 2100) {
      const dt = new Date(Date.UTC(year, month - 1, day));
      if (
        dt.getUTCFullYear() === year &&
        dt.getUTCMonth() === month - 1 &&
        dt.getUTCDate() === day
      ) {
        return dt;
      }
    }
    return null;
  }

  return parseAttendanceDate(rawValue);
}

function readJourneyCsv(filePath: string): Array<Record<string, string>> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`CSV file not found: ${filePath}`);
  }

  const rawContent = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
  const lines = rawContent.split(/\r?\n/);

  // Journey exports have 2 banner lines + blank line before the column header row.
  const headerIdx = lines.findIndex((line) => {
    const lower = line.toLowerCase();
    return (
      (lower.includes('employee id') || lower.includes('employeeid')) &&
      lower.includes('date')
    );
  });

  if (headerIdx === -1) {
    throw new Error(
      'Could not find header row containing "Employee ID" and "Date" in CSV.',
    );
  }

  const csvBody = lines.slice(headerIdx).join('\n');
  return parseCsv(csvBody, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
  }) as Array<Record<string, string>>;
}

async function resolveDatabaseClients(tenantArg: string | null): Promise<{
  tenantPrisma: PrismaClient;
  tenantPool: Pool;
  managementClient: ManagementClient | null;
  managementPool: Pool | null;
  tenantLabel: string;
  tenantId: string | null;
}> {
  const managementUrl = process.env.DATABASE_URL_MANAGEMENT;
  const masterKey = process.env.MASTER_ENCRYPTION_KEY;

  if (managementUrl && masterKey) {
    const managementPool = new Pool({ connectionString: managementUrl });
    const managementClient = new ManagementClient({
      adapter: new PrismaPg(managementPool),
    } as any);

    let companies: Array<any> = [];
    let managementAvailable = false;

    try {
      companies = await managementClient.company.findMany({
        where: { status: 'active' },
        orderBy: { createdAt: 'asc' },
      });
      managementAvailable = true;
    } catch (err: any) {
      await managementClient.$disconnect().catch(() => {});
      await managementPool.end().catch(() => {});
      console.warn(
        `⚠️ Management DB lookup skipped (${err.message}). Falling back to DATABASE_URL...`,
      );
    }

    if (managementAvailable && companies.length === 0) {
      await managementClient.$disconnect().catch(() => {});
      await managementPool.end().catch(() => {});
    }

    if (managementAvailable && companies.length > 0) {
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
          await managementClient.$disconnect().catch(() => {});
          await managementPool.end().catch(() => {});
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
          await managementClient.$disconnect().catch(() => {});
          await managementPool.end().catch(() => {});
          throw new Error(
            `Multiple active companies found. Re-run with --tenant <code>:\n${available}`,
          );
        }
      }

      let connectionString = target.dbUrl || '';
      if (target.dbPassword && target.dbUser && target.dbName) {
        const decPass = encodeURIComponent(
          decryptPassword(target.dbPassword, masterKey),
        );
        connectionString = `postgresql://${target.dbUser}:${decPass}@${target.dbHost || 'localhost'}:${target.dbPort || 5432}/${target.dbName}?schema=public`;
      }

      if (!connectionString) {
        await managementClient.$disconnect().catch(() => {});
        await managementPool.end().catch(() => {});
        throw new Error(
          `No DB connection details configured for company ${target.code}`,
        );
      }

      const tenantPool = new Pool({ connectionString });
      const tenantPrisma = new PrismaClient({
        adapter: new PrismaPg(tenantPool),
      } as any);
      try {
        await tenantPrisma.$connect();
      } catch (err) {
        await tenantPrisma.$disconnect().catch(() => {});
        await tenantPool.end().catch(() => {});
        await managementClient.$disconnect().catch(() => {});
        await managementPool.end().catch(() => {});
        throw err;
      }

      return {
        tenantPrisma,
        tenantPool,
        managementClient,
        managementPool,
        tenantLabel: `${target.name} (code=${target.code}, db=${target.dbName})`,
        tenantId: target.tenantId || null,
      };
    }
  }

  const fallbackUrl = process.env.DATABASE_URL;
  if (!fallbackUrl) {
    throw new Error('Neither Management DB nor DATABASE_URL is configured.');
  }
  const tenantPool = new Pool({ connectionString: fallbackUrl });
  const tenantPrisma = new PrismaClient({
    adapter: new PrismaPg(tenantPool),
  } as any);
  await tenantPrisma.$connect();

  const dbNameMatch = /\/([^/?]+)(?:\?|$)/.exec(fallbackUrl);
  return {
    tenantPrisma,
    tenantPool,
    managementClient: null,
    managementPool: null,
    tenantLabel: `DATABASE_URL (${dbNameMatch?.[1] || 'default'})`,
    tenantId: null,
  };
}

function resolvePolicyForDate(
  employee: { id: string; workingHoursPolicyId: string | null },
  utcDate: Date,
  policyMap: Map<string, any>,
  assignmentsByEmpMap: Map<string, any[]>,
): any | null {
  const assignments = assignmentsByEmpMap.get(employee.id) || [];
  const targetYmd = utcDate.toISOString().split('T')[0];

  const matchingAssignment = assignments.find((a) => {
    const startYmd = new Date(a.startDate).toISOString().split('T')[0];
    const endYmd = new Date(a.endDate).toISOString().split('T')[0];
    return startYmd <= targetYmd && endYmd >= targetYmd;
  });

  if (matchingAssignment?.workingHoursPolicyId) {
    const assigned = policyMap.get(matchingAssignment.workingHoursPolicyId);
    if (assigned) return assigned;
  }

  if (employee.workingHoursPolicyId) {
    return policyMap.get(employee.workingHoursPolicyId) || null;
  }

  return null;
}

function isLateRecordForWarning(
  status?: string | null,
  lateMinutes?: number | null,
): boolean {
  if (
    status === 'absent' ||
    status === 'half-day' ||
    status === 'halfday' ||
    status === 'short-day'
  ) {
    return false;
  }
  return (
    status === 'late' ||
    (lateMinutes !== null && lateMinutes !== undefined && lateMinutes > 0)
  );
}

interface PreparedRow {
  employeeUuid: string;
  employeeCode: string;
  employeeName: string;
  date: Date;
  dateStr: string;
  yearMonth: string;
  checkIn: Date | null;
  checkOut: Date | null;
  status: string;
  workingHours: Decimal | null;
  overtimeHours: Decimal | null;
  lateMinutes: number | null;
  earlyLeaveMinutes: number | null;
  breakDuration: number | null;
  notes: string | null;
  kind: 'both_times' | 'checkin_only' | 'checkout_only' | 'manual_on_time';
}

async function main() {
  const options = parseArgs();
  const timeZone = getAppTimezone();

  console.log('====================================================================');
  console.log(`IVAR ERP - Attendance Reset & CSV Re-Upload (${options.commit ? 'LIVE COMMIT' : 'DRY-RUN'})`);
  console.log('====================================================================');
  console.log(`CSV Path          : ${options.csvPath}`);
  console.log(`Timezone          : ${timeZone}`);
  console.log(`Delete Scope      : ${options.scopeCsvDates ? 'CSV date range only' : 'ALL Attendance & AttendanceWarnings'}`);
  console.log(`Empty-Time OnTime : ${options.skipEmptyTimes ? 'Skip' : 'Preserve as present (checkIn/Out = null)'}`);
  console.log(`Master Notify     : ${options.notify ? 'Create Notification rows for 3rd-late warnings' : 'Off (DB AttendanceWarning only)'}`);

  const csvRows = readJourneyCsv(options.csvPath);
  console.log(`CSV Rows Loaded   : ${csvRows.length}`);

  const {
    tenantPrisma,
    tenantPool,
    managementClient,
    managementPool,
    tenantLabel,
  } = await resolveDatabaseClients(options.tenant);

  console.log(`Target Tenant DB  : ${tenantLabel}`);
  console.log('--------------------------------------------------------------------');

  try {
    const [allEmployees, activeHolidays, allPolicies, allAssignments] =
      await Promise.all([
        tenantPrisma.employee.findMany({
          select: {
            id: true,
            userId: true,
            employeeId: true,
            employeeName: true,
            joiningDate: true,
            workingHoursPolicyId: true,
          },
        }),
        tenantPrisma.holiday.findMany({
          where: { status: 'active' },
        }),
        tenantPrisma.workingHoursPolicy.findMany(),
        tenantPrisma.workingHoursPolicyAssignment.findMany({
          orderBy: { createdAt: 'desc' },
        }),
      ]);

    const employeeByCode = new Map<string, (typeof allEmployees)[0]>();
    for (const emp of allEmployees) {
      const code = String(emp.employeeId).trim();
      employeeByCode.set(code, emp);
      employeeByCode.set(code.toLowerCase(), emp);
    }

    const policyMap = new Map<string, any>(allPolicies.map((p) => [p.id, p]));
    const assignmentsByEmpMap = new Map<string, any[]>();
    for (const a of allAssignments) {
      const list = assignmentsByEmpMap.get(a.employeeId) || [];
      list.push(a);
      assignmentsByEmpMap.set(a.employeeId, list);
    }

    const preparedByKey = new Map<string, PreparedRow>();
    const missingEmployees = new Set<string>();
    const skippedReasons: Record<string, number> = {};
    const errors: Array<{ rowNum: number; employeeId: string; date: string; reason: string }> = [];
    const csvDates: Date[] = [];
    const csvYearMonths = new Set<string>();

    const bumpSkip = (reason: string) => {
      skippedReasons[reason] = (skippedReasons[reason] || 0) + 1;
    };

    for (let i = 0; i < csvRows.length; i++) {
      const row = csvRows[i];
      const rowNum = i + 1;

      const empCode =
        normalizeAttendanceCell(
          getAttendanceField(row, [
            'Employee ID',
            'employeeId',
            'employeeID',
            'EmployeeID',
            'employee_id',
            'ID',
            'id',
          ]),
        ) || '';

      const rawDate = getAttendanceField(row, ['Date', 'date', 'DATE']);
      const date = parseCsvDateUtc(rawDate);

      if (!empCode || !date) {
        errors.push({
          rowNum,
          employeeId: empCode || 'N/A',
          date: String(rawDate || 'N/A'),
          reason: !empCode ? 'Missing Employee ID' : `Invalid date: ${rawDate}`,
        });
        continue;
      }

      const dateStr = date.toISOString().split('T')[0];
      const yearMonth = dateStr.slice(0, 7);
      csvDates.push(date);
      csvYearMonths.add(yearMonth);

      const employee =
        employeeByCode.get(empCode) || employeeByCode.get(empCode.toLowerCase());
      if (!employee) {
        missingEmployees.add(empCode);
        bumpSkip('Employee not found in DB');
        continue;
      }

      const rawCheckIn = getAttendanceField(row, [
        'Check In',
        'checkIn',
        'CheckIn',
        'CLOCK_IN',
        'Clock In',
        'clock_in',
      ]);
      const rawCheckOut = getAttendanceField(row, [
        'Check Out',
        'checkOut',
        'CheckOut',
        'CLOCK_OUT',
        'Clock Out',
        'clock_out',
      ]);

      const parsedIn = parseAttendanceTimeOrDateTime(rawCheckIn, date, timeZone);
      if (!parsedIn) {
        errors.push({
          rowNum,
          employeeId: empCode,
          date: dateStr,
          reason: `Invalid Check In format: ${rawCheckIn}`,
        });
        continue;
      }

      const parsedOut = parseAttendanceTimeOrDateTime(rawCheckOut, date, timeZone);
      if (!parsedOut) {
        errors.push({
          rowNum,
          employeeId: empCode,
          date: dateStr,
          reason: `Invalid Check Out format: ${rawCheckOut}`,
        });
        continue;
      }

      const checkIn = parsedIn.date;
      const checkOut = resolvePostMidnightCheckOut(checkIn, parsedOut.date, timeZone);

      const checkInStatusRaw =
        normalizeAttendanceCell(
          getAttendanceField(row, ['Check-in Status', 'checkInStatus', 'Status', 'status']),
        ) || '';
      const checkInStatusLower = checkInStatusRaw.toLowerCase();

      let kind: PreparedRow['kind'];
      if (checkIn && checkOut) {
        kind = 'both_times';
      } else if (checkIn) {
        kind = 'checkin_only';
      } else if (checkOut) {
        kind = 'checkout_only';
      } else {
        if (!options.skipEmptyTimes && checkInStatusLower === 'on time') {
          kind = 'manual_on_time';
        } else {
          bumpSkip(`Empty times (${checkInStatusRaw || 'No status'})`);
          continue;
        }
      }

      if (!options.ignoreJoiningDate && employee.joiningDate) {
        const jd = new Date(employee.joiningDate);
        const joiningDateStr = `${jd.getUTCFullYear()}-${String(jd.getUTCMonth() + 1).padStart(2, '0')}-${String(jd.getUTCDate()).padStart(2, '0')}`;
        if (dateStr < joiningDateStr) {
          bumpSkip('Before employee joiningDate');
          continue;
        }
      }

      const policy = resolvePolicyForDate(
        employee,
        date,
        policyMap,
        assignmentsByEmpMap,
      );
      const holiday = findHolidayForUtcDate(activeHolidays, date);
      const isWeeklyOff = isWeeklyOffForPolicy(policy, date);
      const isOnHolidayOrOff = !!holiday || isWeeklyOff;

      let status = 'present';
      let workingHours: Decimal | null = null;
      let overtimeHours: Decimal | null = null;
      let lateMinutes: number | null = null;
      let earlyLeaveMinutes: number | null = null;
      let breakDuration: number | null = null;

      if (checkIn && checkOut) {
        const calculated = calculateAttendanceMetricsWithPolicy(
          policy,
          date,
          checkIn,
          checkOut,
          timeZone,
        );
        workingHours = calculated.workingHours;
        lateMinutes = calculated.lateMinutes;
        earlyLeaveMinutes = calculated.earlyLeaveMinutes;
        breakDuration = calculated.breakDuration;

        if (isOnHolidayOrOff) {
          overtimeHours =
            policy?.gazzetedOvertimeRate && Number(policy.gazzetedOvertimeRate) > 0
              ? workingHours
              : new Decimal(0);
          status = 'present';
        } else {
          overtimeHours = calculated.overtimeHours;
          if (calculated.isHalfDayArrival) {
            status = 'half-day';
          }
        }
      } else if (checkIn && !isOnHolidayOrOff && policy) {
        const evaluated = evaluateCheckInAgainstPolicy(
          policy,
          date,
          checkIn,
          timeZone,
        );
        lateMinutes = evaluated.lateMinutes;
        if (evaluated.isHalfDayArrival) {
          status = 'half-day';
        }
      }

      let notes: string | null = null;
      if (!options.noNotes) {
        const rawNotes = normalizeAttendanceCell(
          getAttendanceField(row, ['Notes', 'notes']),
        );
        if (rawNotes && !PLACEHOLDER_NOTES.has(rawNotes.toLowerCase())) {
          notes = rawNotes;
        }
      }

      const uniqueKey = `${employee.id}|${dateStr}`;
      preparedByKey.set(uniqueKey, {
        employeeUuid: employee.id,
        employeeCode: employee.employeeId,
        employeeName: employee.employeeName,
        date,
        dateStr,
        yearMonth,
        checkIn,
        checkOut,
        status,
        workingHours,
        overtimeHours,
        lateMinutes,
        earlyLeaveMinutes,
        breakDuration,
        notes,
        kind,
      });
    }

    const preparedRows = Array.from(preparedByKey.values());
    const minDate =
      csvDates.length > 0
        ? new Date(Math.min(...csvDates.map((d) => d.getTime())))
        : null;
    const maxDate =
      csvDates.length > 0
        ? new Date(Math.max(...csvDates.map((d) => d.getTime())))
        : null;
    const yearMonthList = Array.from(csvYearMonths).sort();

    // Inspect existing DB rows that will be deleted
    const attendanceDeleteWhere =
      options.scopeCsvDates && minDate && maxDate
        ? { date: { gte: minDate, lte: maxDate } }
        : {};
    const warningDeleteWhere =
      options.scopeCsvDates && yearMonthList.length > 0
        ? { yearMonth: { in: yearMonthList } }
        : {};

    const [
      totalExistingAttendances,
      scopedExistingAttendances,
      existingWarnings,
    ] = await Promise.all([
      tenantPrisma.attendance.count(),
      tenantPrisma.attendance.count({ where: attendanceDeleteWhere }),
      tenantPrisma.attendanceWarning.findMany({
        where: warningDeleteWhere,
        select: {
          id: true,
          employeeId: true,
          yearMonth: true,
          warningType: true,
          lateCount: true,
          lateDates: true,
          notificationId: true,
          employee: { select: { employeeId: true, employeeName: true } },
        },
      }),
    ]);

    let existingMasterNotifsCount = 0;
    const existingWarningIds = existingWarnings.map((w) => w.id);
    const existingNotifIds = existingWarnings
      .map((w) => w.notificationId)
      .filter((id): id is string => Boolean(id));

    if (managementClient && existingWarningIds.length > 0) {
      existingMasterNotifsCount = await managementClient.notification.count({
        where: {
          OR: [
            ...(existingNotifIds.length > 0
              ? [{ id: { in: existingNotifIds } }]
              : []),
            {
              entityType: 'AttendanceWarning',
              entityId: { in: existingWarningIds },
            },
          ],
        },
      });
    }

    // Re-evaluate 3rd-late warnings on the prepared dataset
    const latesByEmpMonth = new Map<string, PreparedRow[]>();
    for (const r of preparedRows) {
      if (isLateRecordForWarning(r.status, r.lateMinutes)) {
        const key = `${r.employeeUuid}|${r.yearMonth}`;
        const arr = latesByEmpMonth.get(key) || [];
        arr.push(r);
        latesByEmpMonth.set(key, arr);
      }
    }

    interface PlannedWarning {
      employeeUuid: string;
      userId: string | null;
      employeeCode: string;
      employeeName: string;
      policyName: string;
      yearMonth: string;
      lateCount: number;
      lateDates: string[];
      thirdLateDate: string;
    }

    const plannedWarnings: PlannedWarning[] = [];
    for (const [key, lateRows] of latesByEmpMonth.entries()) {
      lateRows.sort((a, b) => a.dateStr.localeCompare(b.dateStr));
      if (lateRows.length < 3) continue;

      const [employeeUuid, yearMonth] = key.split('|');
      const thirdRow = lateRows[2];
      const emp =
        employeeByCode.get(thirdRow.employeeCode) ||
        employeeByCode.get(thirdRow.employeeCode.toLowerCase());
      if (!emp) continue;

      const policy = resolvePolicyForDate(
        emp,
        thirdRow.date,
        policyMap,
        assignmentsByEmpMap,
      );

      if (
        !policy ||
        policy.lateDeductionType !== 'every-3-lates' ||
        !policy.lateDeductionPercent ||
        Number(policy.lateDeductionPercent) <= 0
      ) {
        continue;
      }

      plannedWarnings.push({
        employeeUuid,
        userId: emp.userId || null,
        employeeCode: emp.employeeId,
        employeeName: emp.employeeName,
        policyName: policy.name || 'Unnamed Policy',
        yearMonth,
        lateCount: lateRows.length,
        lateDates: lateRows.map((r) => r.dateStr),
        thirdLateDate: lateRows[2].dateStr,
      });
    }

    plannedWarnings.sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));

    // Summary report
    const byKind = {
      both_times: preparedRows.filter((r) => r.kind === 'both_times').length,
      checkin_only: preparedRows.filter((r) => r.kind === 'checkin_only').length,
      checkout_only: preparedRows.filter((r) => r.kind === 'checkout_only').length,
      manual_on_time: preparedRows.filter((r) => r.kind === 'manual_on_time').length,
    };
    const lateCount = preparedRows.filter((r) =>
      isLateRecordForWarning(r.status, r.lateMinutes),
    ).length;
    const halfDayCount = preparedRows.filter((r) => r.status === 'half-day').length;

    console.log('\n📊 PREPARATION SUMMARY');
    console.log(`  CSV Date Range          : ${minDate?.toISOString().split('T')[0] || 'N/A'} to ${maxDate?.toISOString().split('T')[0] || 'N/A'}`);
    console.log(`  Records to Upload       : ${preparedRows.length}`);
    console.log(`    - Both Check In & Out : ${byKind.both_times}`);
    console.log(`    - Check In only       : ${byKind.checkin_only}`);
    console.log(`    - Check Out only      : ${byKind.checkout_only}`);
    console.log(`    - Manual On-Time (-)  : ${byKind.manual_on_time}`);
    console.log(`  Recalculated Metrics    : ${lateCount} late arrivals, ${halfDayCount} half-days`);
    console.log(`  Skipped Rows Breakdown  :`);
    for (const [reason, count] of Object.entries(skippedReasons)) {
      console.log(`    - ${reason}: ${count}`);
    }
    if (missingEmployees.size > 0) {
      console.log(`  ⚠️ Employees missing in DB (${missingEmployees.size}): ${Array.from(missingEmployees).join(', ')}`);
    }
    if (errors.length > 0) {
      console.log(`  ❌ Parse Errors (${errors.length}):`);
      errors.slice(0, 15).forEach((e) =>
        console.log(`    Row ${e.rowNum} [${e.employeeId} | ${e.date}]: ${e.reason}`),
      );
    }

    console.log('\n🗑️  EXISTING DATA TO REMOVE');
    console.log(`  Total Attendance in DB  : ${totalExistingAttendances}`);
    console.log(`  Attendance to Delete    : ${scopedExistingAttendances}`);
    console.log(`  Warnings to Delete      : ${existingWarnings.length}`);
    for (const w of existingWarnings) {
      console.log(
        `    - ${w.employee?.employeeId || w.employeeId} (${w.employee?.employeeName || 'N/A'}) | ${w.yearMonth} | lates=${w.lateCount} | dates=${JSON.stringify(w.lateDates)}`,
      );
    }
    if (managementClient) {
      console.log(`  Master Notifs to Delete : ${existingMasterNotifsCount}`);
    }

    console.log('\n⚠️  NEW WARNING LETTERS TO ISSUE (ON 3RD LATE)');
    console.log(`  Total Warnings Planned  : ${plannedWarnings.length}`);
    for (const pw of plannedWarnings) {
      console.log(
        `    - ${pw.employeeCode} (${pw.employeeName}) | Policy: ${pw.policyName} | Total Lates: ${pw.lateCount} | 3rd Late: ${pw.thirdLateDate} | All: ${pw.lateDates.join(', ')}`,
      );
    }

    if (!options.commit) {
      console.log('\n====================================================================');
      console.log('🟡 DRY-RUN COMPLETE — No database changes were made.');
      console.log('   Review the summary above, then re-run with `--commit` to execute.');
      console.log('====================================================================');
      return;
    }

    console.log('\n🚀 EXECUTING LIVE TRANSACTION...');

    const createdWarnings: Array<{
      warningId: string;
      userId: string | null;
      employeeUuid: string;
      yearMonth: string;
      lateCount: number;
      lateDates: string[];
    }> = [];

    await tenantPrisma.$transaction(
      async (tx) => {
        const deletedWarningsRes = await tx.attendanceWarning.deleteMany({
          where: warningDeleteWhere,
        });
        const deletedAttRes = await tx.attendance.deleteMany({
          where: attendanceDeleteWhere,
        });

        console.log(
          `  ✔ Deleted ${deletedAttRes.count} Attendance rows and ${deletedWarningsRes.count} AttendanceWarning rows.`,
        );

        const CHUNK_SIZE = 500;
        let insertedCount = 0;
        for (let idx = 0; idx < preparedRows.length; idx += CHUNK_SIZE) {
          const chunk = preparedRows.slice(idx, idx + CHUNK_SIZE);
          const res = await tx.attendance.createMany({
            data: chunk.map((r) => ({
              employeeId: r.employeeUuid,
              date: r.date,
              checkIn: r.checkIn,
              checkOut: r.checkOut,
              status: r.status,
              isRemote: false,
              workingHours: r.workingHours,
              overtimeHours: r.overtimeHours,
              lateMinutes: r.lateMinutes,
              earlyLeaveMinutes: r.earlyLeaveMinutes,
              breakDuration: r.breakDuration,
              notes: r.notes,
              createdById: 'system-csv-reupload',
            })),
          });
          insertedCount += res.count;
        }
        console.log(`  ✔ Inserted ${insertedCount} recalculated Attendance rows.`);

        for (const pw of plannedWarnings) {
          const created = await tx.attendanceWarning.create({
            data: {
              employeeId: pw.employeeUuid,
              userId: pw.userId,
              yearMonth: pw.yearMonth,
              warningType: 'LATE_ARRIVAL_2',
              lateCount: pw.lateCount,
              lateDates: pw.lateDates,
              title: TWO_LATE_WARNING_TITLE,
              message: TWO_LATE_WARNING_MESSAGE,
            },
          });
          createdWarnings.push({
            warningId: created.id,
            userId: pw.userId,
            employeeUuid: pw.employeeUuid,
            yearMonth: pw.yearMonth,
            lateCount: pw.lateCount,
            lateDates: pw.lateDates,
          });
        }
        console.log(`  ✔ Created ${createdWarnings.length} AttendanceWarning rows (3rd-late rule).`);
      },
      { maxWait: 20000, timeout: 120000 },
    );

    if (managementClient) {
      if (existingWarningIds.length > 0) {
        const delNotifRes = await managementClient.notification.deleteMany({
          where: {
            OR: [
              ...(existingNotifIds.length > 0
                ? [{ id: { in: existingNotifIds } }]
                : []),
              {
                entityType: 'AttendanceWarning',
                entityId: { in: existingWarningIds },
              },
            ],
          },
        });
        console.log(
          `  ✔ Cleaned up ${delNotifRes.count} stale Notification rows in Master DB.`,
        );
      }

      if (options.notify) {
        let notifCreated = 0;
        for (const cw of createdWarnings) {
          if (!cw.userId) continue;
          const notif = await managementClient.notification.create({
            data: {
              userId: cw.userId,
              title: TWO_LATE_WARNING_TITLE,
              message: TWO_LATE_WARNING_MESSAGE,
              category: 'attendance_warning',
              priority: 'urgent',
              actionType: 'attendance.warning-letter',
              actionPayload: JSON.stringify({
                warningId: cw.warningId,
                employeeId: cw.employeeUuid,
                yearMonth: cw.yearMonth,
                lateCount: cw.lateCount,
                lateDates: cw.lateDates,
              }),
              entityType: 'AttendanceWarning',
              entityId: cw.warningId,
              deliveryChannels: 'inApp',
              status: 'unread',
            },
          });
          await tenantPrisma.attendanceWarning.update({
            where: { id: cw.warningId },
            data: { notificationId: notif.id },
          });
          notifCreated++;
        }
        console.log(`  ✔ Created ${notifCreated} in-app Notification rows in Master DB.`);
      }
    }

    console.log('\n====================================================================');
    console.log('✅ COMMIT COMPLETED SUCCESSFULLY!');
    console.log('====================================================================');
  } finally {
    await tenantPrisma.$disconnect().catch(() => {});
    await tenantPool.end().catch(() => {});
    if (managementClient) {
      await managementClient.$disconnect().catch(() => {});
    }
    if (managementPool) {
      await managementPool.end().catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('\n❌ Script failed:', err);
  process.exit(1);
});
