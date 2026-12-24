import { Decimal } from '@prisma/client/runtime/client';
import { getAppTimezone, zonedWallClockToUtcDate } from './attendance-upload.util';

export const POST_MIDNIGHT_CHECKOUT_CUTOFF_MINUTES = 4 * 60 + 30; // 04:30 AM

const DAY_NAMES = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

export interface CheckInPolicyEvaluation {
  isDayOff: boolean;
  startTime: string;
  endTime: string;
  startBreak: string | null;
  endBreak: string | null;
  expectedHours: number;
  lateMinutes: number;
  isHalfDayArrival: boolean;
}

export interface CalculatedAttendanceMetrics {
  workingHours: Decimal;
  overtimeHours: Decimal;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  breakDuration: number;
  isHalfDayArrival: boolean;
}

export function parseTimeToHours(timeStr: string): number {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours + minutes / 60;
}

export function formatTimeInTimezone(
  date: Date,
  timeZone: string = getAppTimezone(),
): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const hours = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minutes = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hours}:${minutes}`;
}

export function formatCalendarDateInTimezone(
  date: Date,
  timeZone: string = getAppTimezone(),
): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Returns true when the wall-clock time in `timeZone` falls in [00:00, 04:30] AM.
 */
export function isWithinPostMidnightCheckoutWindow(
  date: Date,
  timeZone: string = getAppTimezone(),
): boolean {
  const [hours, minutes] = formatTimeInTimezone(date, timeZone)
    .split(':')
    .map(Number);
  return hours * 60 + minutes <= POST_MIDNIGHT_CHECKOUT_CUTOFF_MINUTES;
}

/**
 * Returns true when an attendance record has check-in without check-out and
 * the 04:30 AM post-midnight cutoff on the following calendar day has passed.
 */
export function isMissingCheckoutPastCutoff(
  attendanceDate: Date,
  checkIn: Date | string | null | undefined,
  checkOut: Date | string | null | undefined,
  now: Date = new Date(),
  timeZone: string = getAppTimezone(),
): boolean {
  if (!checkIn || checkOut) return false;
  const normalized = normalizeCalendarDate(attendanceDate);
  const nextDay = new Date(normalized);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const nextDayStr = nextDay.toISOString().split('T')[0];
  const nowDateStr = formatCalendarDateInTimezone(now, timeZone);

  if (nowDateStr > nextDayStr) return true;
  if (nowDateStr === nextDayStr) {
    return !isWithinPostMidnightCheckoutWindow(now, timeZone);
  }
  return false;
}

/**
 * Returns true when a record should be treated as missing-checkout (and counted as absent
 * until corrected via attendance request / check-out update).
 */
export function isEffectiveMissingCheckout(
  attendance:
    | {
        date: Date | string;
        status?: string | null;
        checkIn?: Date | string | null;
        checkOut?: Date | string | null;
      }
    | null
    | undefined,
  now: Date = new Date(),
  timeZone: string = getAppTimezone(),
): boolean {
  if (!attendance) return false;
  if (attendance.checkOut) return false;
  const statusLower = (attendance.status || '').toLowerCase();
  if (statusLower === 'missing-checkout' || statusLower === 'missing checkout') {
    return true;
  }
  if (
    statusLower === 'absent' ||
    statusLower === 'on-leave' ||
    statusLower === 'onleave' ||
    statusLower === 'leave' ||
    statusLower === 'holiday' ||
    statusLower === 'weekend' ||
    statusLower === 'weekly-off' ||
    statusLower === 'not-joined'
  ) {
    return false;
  }
  return isMissingCheckoutPastCutoff(
    new Date(attendance.date),
    attendance.checkIn,
    attendance.checkOut,
    now,
    timeZone,
  );
}

/**
 * When a time-only post-midnight check-out (00:00..04:30) is combined with the
 * check-in calendar date, it falls before check-in on the same day. Advance it
 * by one calendar day in `timeZone` so it stays linked to the check-in day.
 */
export function resolvePostMidnightCheckOut(
  checkIn: Date | null | undefined,
  checkOut: Date | null | undefined,
  timeZone: string = getAppTimezone(),
): Date | null {
  if (!checkOut) return null;
  if (!checkIn) return checkOut;

  if (
    checkOut.getTime() < checkIn.getTime() &&
    formatCalendarDateInTimezone(checkIn, timeZone) ===
      formatCalendarDateInTimezone(checkOut, timeZone) &&
    !isWithinPostMidnightCheckoutWindow(checkIn, timeZone) &&
    isWithinPostMidnightCheckoutWindow(checkOut, timeZone)
  ) {
    const [year, month, day] = formatCalendarDateInTimezone(checkOut, timeZone)
      .split('-')
      .map(Number);
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(checkOut);
    const hour = parseInt(
      parts.find((p) => p.type === 'hour')?.value ?? '0',
      10,
    );
    const minute = parseInt(
      parts.find((p) => p.type === 'minute')?.value ?? '0',
      10,
    );
    const second = parseInt(
      parts.find((p) => p.type === 'second')?.value ?? '0',
      10,
    );

    return zonedWallClockToUtcDate(
      year,
      month,
      day + 1,
      hour,
      minute,
      second,
      timeZone,
    );
  }

  return checkOut;
}

/**
 * Normalize a date input to UTC midnight preserving the intended calendar day.
 */
export function normalizeCalendarDate(input: string | Date): Date {
  const date = new Date(new Date(input).getTime() + 12 * 60 * 60 * 1000);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

/**
 * Find an active holiday matching a UTC calendar date (ignoring year, supporting Dec-Jan wrap).
 */
export function findHolidayForUtcDate(holidays: any[], utcDate: Date): any | null {
  const targetMD = (utcDate.getUTCMonth() + 1) * 100 + utcDate.getUTCDate();
  return (
    holidays.find((holiday) => {
      if (holiday?.isDeleted) return false;
      const from = new Date(
        new Date(holiday.dateFrom).getTime() + 12 * 60 * 60 * 1000,
      );
      const to = new Date(
        new Date(holiday.dateTo).getTime() + 12 * 60 * 60 * 1000,
      );
      const fromMD = (from.getUTCMonth() + 1) * 100 + from.getUTCDate();
      const toMD = (to.getUTCMonth() + 1) * 100 + to.getUTCDate();
      if (fromMD <= toMD) {
        return targetMD >= fromMD && targetMD <= toMD;
      }
      return targetMD >= fromMD || targetMD <= toMD;
    }) || null
  );
}

/**
 * Resolve a day-level override entry from either array-grouped or object-mapped dayOverrides.
 */
export function getDayOverrideConfig(policy: any, dayName: string): any | null {
  if (!policy?.dayOverrides) return null;
  if (Array.isArray(policy.dayOverrides)) {
    return (
      policy.dayOverrides.find(
        (g: any) => Array.isArray(g?.days) && g.days.includes(dayName),
      ) || null
    );
  }
  if (typeof policy.dayOverrides === 'object') {
    return (policy.dayOverrides as any)[dayName] || null;
  }
  return null;
}

export function isWeeklyOffForPolicy(policy: any, utcDate: Date): boolean {
  const dayName = DAY_NAMES[utcDate.getUTCDay()];
  let isOff = utcDate.getUTCDay() === 0 || utcDate.getUTCDay() === 6;
  if (policy) {
    const dayConfig = getDayOverrideConfig(policy, dayName);
    if (dayConfig) {
      isOff = dayConfig.enabled === false || dayConfig.dayType === 'off';
    }
  }
  return isOff;
}

/**
 * Evaluate check-in arrival against WorkingHoursPolicy (late minutes & half-day cutoff).
 */
export function evaluateCheckInAgainstPolicy(
  policy: any,
  date: Date,
  checkIn: Date,
  timeZone: string = getAppTimezone(),
): CheckInPolicyEvaluation {
  const dayName = DAY_NAMES[date.getUTCDay()];

  let startTime = policy.startWorkingHours;
  let endTime = policy.endWorkingHours;
  let startBreak = policy.startBreakTime || null;
  let endBreak = policy.endBreakTime || null;
  let expectedHours =
    parseTimeToHours(endTime) - parseTimeToHours(startTime);
  if (expectedHours < 0) expectedHours += 24;
  let isDayOff = dayName === 'saturday' || dayName === 'sunday';

  let hasHoursOverride = false;
  const override = getDayOverrideConfig(policy, dayName);
  if (override) {
    if (override.enabled === false || override.dayType === 'off') {
      isDayOff = true;
    } else if (override.enabled) {
      isDayOff = false;
      if (override.overrideHours) {
        hasHoursOverride = true;
        startTime = override.startTime || startTime;
        endTime = override.endTime || endTime;
        expectedHours =
          parseTimeToHours(endTime) - parseTimeToHours(startTime);
        if (expectedHours < 0) expectedHours += 24;
      }
      if (
        override.overrideBreak &&
        override.startBreakTime &&
        override.endBreakTime
      ) {
        startBreak = override.startBreakTime;
        endBreak = override.endBreakTime;
      }
    }
  }
  if (isDayOff) {
    expectedHours = 0;
  }

  const checkInHours = parseTimeToHours(formatTimeInTimezone(checkIn, timeZone));
  const startHours = parseTimeToHours(startTime);
  const lateThresholdHours =
    !hasHoursOverride && policy.lateStartTime
      ? parseTimeToHours(policy.lateStartTime)
      : startHours;

  const lateMinutes = isDayOff
    ? 0
    : Math.max(0, Math.round((checkInHours - lateThresholdHours) * 60));

  const isHalfDayArrival =
    !isDayOff &&
    !!policy.halfDayStartTime &&
    checkInHours > parseTimeToHours(policy.halfDayStartTime);

  return {
    isDayOff,
    startTime,
    endTime,
    startBreak,
    endBreak,
    expectedHours,
    lateMinutes,
    isHalfDayArrival,
  };
}

/**
 * Calculate working hours, overtime, late minutes, early leave, and break duration
 * using an already-resolved WorkingHoursPolicy (or null for default elapsed hours).
 */
export function calculateAttendanceMetricsWithPolicy(
  policy: any | null,
  date: Date,
  checkIn: Date,
  checkOut: Date,
  timeZone: string = getAppTimezone(),
): CalculatedAttendanceMetrics {
  if (!policy) {
    const hours = (checkOut.getTime() - checkIn.getTime()) / (1000 * 60 * 60);
    return {
      workingHours: new Decimal(Math.max(0, hours)),
      overtimeHours: new Decimal(0),
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      breakDuration: 0,
      isHalfDayArrival: false,
    };
  }

  const evaluated = evaluateCheckInAgainstPolicy(policy, date, checkIn, timeZone);

  const checkInHours = parseTimeToHours(formatTimeInTimezone(checkIn, timeZone));
  const checkOutHours = parseTimeToHours(formatTimeInTimezone(checkOut, timeZone));
  const startHours = parseTimeToHours(evaluated.startTime);
  const endHours = parseTimeToHours(evaluated.endTime);
  const breakStartHours = evaluated.startBreak
    ? parseTimeToHours(evaluated.startBreak)
    : null;
  const breakEndHours = evaluated.endBreak
    ? parseTimeToHours(evaluated.endBreak)
    : null;

  let spanHours = checkOutHours - checkInHours;
  if (spanHours < 0 && checkOut.getTime() > checkIn.getTime()) {
    spanHours += 24;
  }
  const effectiveCheckOutHours = checkInHours + Math.max(0, spanHours);

  let breakDuration = 0;
  if (breakStartHours !== null && breakEndHours !== null) {
    let effectiveBreakEnd = breakEndHours;
    if (effectiveBreakEnd < breakStartHours) effectiveBreakEnd += 24;
    const overlapStart = Math.max(checkInHours, breakStartHours);
    const overlapEnd = Math.min(effectiveCheckOutHours, effectiveBreakEnd);
    breakDuration = Math.max(0, overlapEnd - overlapStart) * 60;
  }

  let effectiveShiftEnd = endHours;
  if (effectiveShiftEnd < startHours) effectiveShiftEnd += 24;
  const earlyLeaveMinutes = evaluated.isDayOff
    ? 0
    : Math.max(0, (effectiveShiftEnd - effectiveCheckOutHours) * 60);

  const totalHours = Math.max(0, spanHours) - breakDuration / 60;
  const workingHours = new Decimal(Math.max(0, totalHours));

  let overtimeHours = new Decimal(0);
  if (evaluated.isDayOff) {
    if (policy.gazzetedOvertimeRate && Number(policy.gazzetedOvertimeRate) > 0) {
      overtimeHours = new Decimal(
        Math.max(0, totalHours - evaluated.expectedHours),
      );
    }
  } else if (
    policy.otStartsAt &&
    policy.overtimeRate &&
    Number(policy.overtimeRate) > 0
  ) {
    let otStartsAtHours = parseTimeToHours(policy.otStartsAt);
    if (otStartsAtHours < startHours) otStartsAtHours += 24;
    const otStart = Math.max(checkInHours, otStartsAtHours);
    overtimeHours = new Decimal(Math.max(0, effectiveCheckOutHours - otStart));
  }

  return {
    workingHours,
    overtimeHours,
    lateMinutes: evaluated.lateMinutes,
    earlyLeaveMinutes: Math.round(earlyLeaveMinutes),
    breakDuration: Math.round(breakDuration),
    isHalfDayArrival: evaluated.isHalfDayArrival,
  };
}
