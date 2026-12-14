/**
 * Shared date, time, and column normalization helpers for attendance bulk validation and import.
 * Ensures validation and background import use identical parsing and timezone semantics.
 */

const NA_VALUES = new Set(['n/a', 'n / a', 'null', 'none', '-', 'na']);

export function getAppTimezone(): string {
  return process.env.APP_TIMEZONE || process.env.TZ || 'Asia/Karachi';
}

export function normalizeAttendanceCell(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return null; // caller handles Date separately
  const trimmed = String(value).trim();
  if (!trimmed || NA_VALUES.has(trimmed.toLowerCase())) {
    return null;
  }
  return trimmed;
}

export function getAttendanceField(
  data: Record<string, any> | null | undefined,
  keys: string[],
): any {
  if (!data) return undefined;
  for (const key of keys) {
    if (data[key] !== undefined && data[key] !== null) {
      if (typeof data[key] === 'string') {
        if (data[key].trim() !== '') return data[key];
      } else {
        return data[key];
      }
    }
  }
  // Fallback: case-insensitive, whitespace-insensitive match
  const normalizedTargets = new Set(
    keys.map((k) => k.toLowerCase().replace(/[\s_]+/g, '')),
  );
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' && v.trim() === '') continue;
    if (normalizedTargets.has(k.toLowerCase().replace(/[\s_]+/g, ''))) {
      return v;
    }
  }
  return undefined;
}

function isValidCalendarYMD(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Parse an attendance Date value (YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, YYYY/MM/DD,
 * Excel serial number, or Date) into UTC midnight Date.
 */
export function parseAttendanceDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;

  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    // Ignore Excel 1899/1900 epoch time-only Dates if passed as Date column
    if (value.getUTCFullYear() <= 1900) return null;
    return new Date(
      Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
    );
  }

  const raw = String(value).trim();
  if (!raw || NA_VALUES.has(raw.toLowerCase())) return null;

  // Excel serial number (e.g., 46357 -> 2026-12-01)
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const serial = Math.floor(Number(raw));
    if (!Number.isFinite(serial) || serial < 1) return null;
    const ms = Math.round((serial - 25569) * 86400 * 1000);
    const dt = new Date(ms);
    if (isNaN(dt.getTime())) return null;
    return new Date(
      Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()),
    );
  }

  // YYYY-MM-DD or YYYY/MM/DD (optionally followed by T... or space...)
  const ymdMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (ymdMatch) {
    const year = parseInt(ymdMatch[1], 10);
    const month = parseInt(ymdMatch[2], 10);
    const day = parseInt(ymdMatch[3], 10);
    if (!isValidCalendarYMD(year, month, day)) return null;
    return new Date(Date.UTC(year, month - 1, day));
  }

  // DD-MM-YYYY or DD/MM/YYYY
  const dmyMatch = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[T\s].*)?$/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10);
    const year = parseInt(dmyMatch[3], 10);
    if (!isValidCalendarYMD(year, month, day)) return null;
    return new Date(Date.UTC(year, month - 1, day));
  }

  // Fallback for textual dates like "01 Dec 2026"
  if (/[a-zA-Z]/.test(raw)) {
    const parsed = new Date(raw);
    if (!isNaN(parsed.getTime())) {
      const shifted = new Date(parsed.getTime() + 12 * 60 * 60 * 1000);
      return new Date(
        Date.UTC(
          shifted.getUTCFullYear(),
          shifted.getUTCMonth(),
          shifted.getUTCDate(),
        ),
      );
    }
  }

  return null;
}

export interface ParsedHMS {
  hour: number;
  minute: number;
  second: number;
}

/**
 * Parse 12-hour (e.g. "10:22 AM", "7:21 PM", "12:05:30 am") or 24-hour ("09:00", "9:00", "18:30:00")
 * time string into 24-hour { hour, minute, second }.
 */
export function parseTimeStringToHMS(timeStr: string): ParsedHMS | null {
  const trimmed = timeStr.trim();
  if (!trimmed) return null;

  // 12-hour AM/PM format
  const ampmMatch = trimmed.match(
    /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i,
  );
  if (ampmMatch) {
    let hour = parseInt(ampmMatch[1], 10);
    const minute = parseInt(ampmMatch[2], 10);
    const second = ampmMatch[3] ? parseInt(ampmMatch[3], 10) : 0;
    const period = ampmMatch[4].toUpperCase();

    if (hour < 1 || hour > 12 || minute < 0 || minute > 59 || second < 0 || second > 59) {
      return null;
    }

    if (period === 'AM' && hour === 12) {
      hour = 0;
    } else if (period === 'PM' && hour !== 12) {
      hour += 12;
    }

    return { hour, minute, second };
  }

  // 24-hour format
  const h24Match = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (h24Match) {
    const hour = parseInt(h24Match[1], 10);
    const minute = parseInt(h24Match[2], 10);
    const second = h24Match[3] ? parseInt(h24Match[3], 10) : 0;

    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
      return null;
    }

    return { hour, minute, second };
  }

  return null;
}

/**
 * Convert wall-clock date/time components in an IANA timezone (e.g. "Asia/Karachi")
 * into an exact UTC Date instant without depending on process.env.TZ.
 */
export function zonedWallClockToUtcDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string = getAppTimezone(),
): Date {
  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const getOffsetMs = (utcMs: number): number => {
    const parts = formatter.formatToParts(new Date(utcMs));
    const lookup = (type: Intl.DateTimeFormatPartTypes) =>
      parseInt(parts.find((p) => p.type === type)?.value || '0', 10);
    const tzAsUtcMs = Date.UTC(
      lookup('year'),
      lookup('month') - 1,
      lookup('day'),
      lookup('hour'),
      lookup('minute'),
      lookup('second'),
    );
    return tzAsUtcMs - utcMs;
  };

  // Two passes handle DST transitions accurately
  const offset1 = getOffsetMs(targetUtcMs);
  const candidate = targetUtcMs - offset1;
  const offset2 = getOffsetMs(candidate);
  return new Date(targetUtcMs - offset2);
}

/**
 * Parse Check In / Check Out cell value into an optional UTC Date instant.
 * Returns `{ isEmpty: true, date: null }` when empty/N/A,
 * `{ isEmpty: false, date: Date }` when valid,
 * or `null` when invalid.
 */
export function parseAttendanceTimeOrDateTime(
  value: unknown,
  attendanceDate: Date,
  timeZone: string = getAppTimezone(),
): { isEmpty: boolean; date: Date | null } | null {
  if (value === null || value === undefined) {
    return { isEmpty: true, date: null };
  }

  const baseY = attendanceDate.getUTCFullYear();
  const baseM = attendanceDate.getUTCMonth() + 1;
  const baseD = attendanceDate.getUTCDate();

  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    // Excel time-only cells arrive as 1899-12-30 / 1899-12-31 in local components
    if (value.getFullYear() <= 1900) {
      return {
        isEmpty: false,
        date: zonedWallClockToUtcDate(
          baseY,
          baseM,
          baseD,
          value.getHours(),
          value.getMinutes(),
          value.getSeconds(),
          timeZone,
        ),
      };
    }
    return { isEmpty: false, date: value };
  }

  const raw = String(value).trim();
  if (!raw || NA_VALUES.has(raw.toLowerCase())) {
    return { isEmpty: true, date: null };
  }

  // Excel serial time fraction (0 <= n < 1) or Excel serial datetime (n >= 1)
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0) return null;

    if (num < 1) {
      const totalSeconds = Math.round(num * 86400) % 86400;
      const hour = Math.floor(totalSeconds / 3600);
      const minute = Math.floor((totalSeconds % 3600) / 60);
      const second = totalSeconds % 60;
      return {
        isEmpty: false,
        date: zonedWallClockToUtcDate(
          baseY,
          baseM,
          baseD,
          hour,
          minute,
          second,
          timeZone,
        ),
      };
    }

    const serialDate = Math.floor(num);
    const frac = num - serialDate;
    const baseMs = Math.round((serialDate - 25569) * 86400 * 1000);
    const dt = new Date(baseMs);
    if (isNaN(dt.getTime())) return null;
    const totalSeconds = Math.round(frac * 86400) % 86400;
    const hour = Math.floor(totalSeconds / 3600);
    const minute = Math.floor((totalSeconds % 3600) / 60);
    const second = totalSeconds % 60;
    return {
      isEmpty: false,
      date: zonedWallClockToUtcDate(
        dt.getUTCFullYear(),
        dt.getUTCMonth() + 1,
        dt.getUTCDate(),
        hour,
        minute,
        second,
        timeZone,
      ),
    };
  }

  // Time-only string: "10:22 AM", "07:21 PM", "09:00", "9:00", "18:30:00"
  const hms = parseTimeStringToHMS(raw);
  if (hms) {
    return {
      isEmpty: false,
      date: zonedWallClockToUtcDate(
        baseY,
        baseM,
        baseD,
        hms.hour,
        hms.minute,
        hms.second,
        timeZone,
      ),
    };
  }

  // Explicit ISO / date-time with timezone offset (Z or ±HH:MM)
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const parsed = new Date(raw);
    if (!isNaN(parsed.getTime())) {
      return { isEmpty: false, date: parsed };
    }
    return null;
  }

  // Date + Time without timezone: "YYYY-MM-DD HH:MM(:SS)? (AM/PM)?" or "DD-MM-YYYY ..."
  const dateTimeMatch = raw.match(
    /^(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})[T\s]+(.+)$/,
  );
  if (dateTimeMatch) {
    const dtPart = parseAttendanceDate(dateTimeMatch[1]);
    const tmPart = parseTimeStringToHMS(dateTimeMatch[2]);
    if (dtPart && tmPart) {
      return {
        isEmpty: false,
        date: zonedWallClockToUtcDate(
          dtPart.getUTCFullYear(),
          dtPart.getUTCMonth() + 1,
          dtPart.getUTCDate(),
          tmPart.hour,
          tmPart.minute,
          tmPart.second,
          timeZone,
        ),
      };
    }
  }

  return null;
}
