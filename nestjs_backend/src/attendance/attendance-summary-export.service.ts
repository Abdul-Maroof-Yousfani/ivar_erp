import { Injectable, Logger } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { AttendanceService } from './attendance.service';
import { PrismaService } from '../prisma/prisma.service';

export interface AttendanceSummaryExportOpts {
  employeeId?: string;
  departmentId?: string;
  subDepartmentId?: string;
  dateFrom?: string;
  dateTo?: string;
  columns?: string;
}

interface SummaryColSpec {
  groupKey: string;
  key: string;
  header: string;
  width: number;
  kind: 'center' | 'text' | 'count' | 'time' | 'shortExcess';
  headerBg: string;
  semantic?:
    | 'present'
    | 'holiday'
    | 'leaves'
    | 'absent'
    | 'late'
    | 'halfDay'
    | 'shortDays'
    | 'workedTime'
    | 'absentTime'
    | 'overtime'
    | 'shortExcess';
  getValue: (row: any, index: number) => string | number;
}

const MONTH_NAMES_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function parseDateParam(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (isoDateOnly) {
    const year = Number(isoDateOnly[1]);
    const month = Number(isoDateOnly[2]) - 1;
    const day = Number(isoDateOnly[3]);
    return new Date(year, month, day);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

function formatDisplayDate(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = MONTH_NAMES_SHORT[date.getMonth()] || '';
  const year = date.getFullYear();
  return `${day} ${month} ${year}`;
}

function formatFileDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getExcelColLetter(colNum: number): string {
  let num = colNum;
  let result = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    num = Math.floor((num - 1) / 26);
  }
  return result;
}

/** Parses formatted duration strings like "8h", "8h 30m", "-2h 15m" into total minutes. */
function parseFormattedDurationToMinutes(value: string | undefined): number {
  if (!value || value === '0h') return 0;
  const trimmed = value.trim();
  const isNegative = trimmed.startsWith('-');
  const clean = isNegative ? trimmed.slice(1).trim() : trimmed;

  const hoursMatch = /(\d+)\s*h/i.exec(clean);
  const minsMatch = /(\d+)\s*m/i.exec(clean);
  const hours = hoursMatch ? Number(hoursMatch[1]) : 0;
  const mins = minsMatch ? Number(minsMatch[1]) : 0;
  const total = hours * 60 + mins;
  return isNegative ? -total : total;
}

function formatMinutesToDuration(totalMinutes: number): string {
  if (totalMinutes === 0) return '0h';
  const sign = totalMinutes < 0 ? '-' : '';
  const abs = Math.abs(Math.round(totalMinutes));
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  if (mins === 0) return `${sign}${hours}h`;
  return `${sign}${hours}h ${mins}m`;
}

const ALL_COLUMN_SPECS: SummaryColSpec[] = [
  {
    groupKey: 'sNo',
    key: 'sNo',
    header: '#',
    width: 6,
    kind: 'center',
    headerBg: 'FF1E3A5F',
    getValue: (_row, index) => index + 1,
  },
  {
    groupKey: 'employee',
    key: 'employeeName',
    header: 'Employee',
    width: 24,
    kind: 'text',
    headerBg: 'FF1E3A5F',
    getValue: (row) => row.employeeName || '-',
  },
  {
    groupKey: 'empDetail',
    key: 'employeeId',
    header: 'Employee ID',
    width: 14,
    kind: 'center',
    headerBg: 'FF1E3A5F',
    getValue: (row) => row.employeeId || '-',
  },
  {
    groupKey: 'empDetail',
    key: 'departmentName',
    header: 'Department',
    width: 18,
    kind: 'text',
    headerBg: 'FF1E3A5F',
    getValue: (row) => row.departmentName || '-',
  },
  {
    groupKey: 'empDetail',
    key: 'subDepartmentName',
    header: 'Sub Department',
    width: 18,
    kind: 'text',
    headerBg: 'FF1E3A5F',
    getValue: (row) => row.subDepartmentName || '-',
  },
  {
    groupKey: 'empDetail',
    key: 'designationName',
    header: 'Designation',
    width: 20,
    kind: 'text',
    headerBg: 'FF1E3A5F',
    getValue: (row) => row.designationName || '-',
  },
  {
    groupKey: 'days',
    key: 'days',
    header: 'Days',
    width: 9,
    kind: 'count',
    headerBg: 'FF334155',
    getValue: (row) => Number(row.days ?? 0),
  },
  {
    groupKey: 'scheduleDays',
    key: 'scheduleDays',
    header: 'Scheduled\nDays',
    width: 12,
    kind: 'count',
    headerBg: 'FF334155',
    getValue: (row) => Number(row.scheduleDays ?? 0),
  },
  {
    groupKey: 'offDays',
    key: 'offDays',
    header: 'Off\nDays',
    width: 10,
    kind: 'count',
    headerBg: 'FF475569',
    getValue: (row) => Number(row.offDays ?? 0),
  },
  {
    groupKey: 'present',
    key: 'present',
    header: 'Present',
    width: 11,
    kind: 'count',
    headerBg: 'FF15803D',
    semantic: 'present',
    getValue: (row) => Number(row.present ?? 0),
  },
  {
    groupKey: 'presentOnHoliday',
    key: 'presentOnHoliday',
    header: 'Holiday\nWork',
    width: 11,
    kind: 'count',
    headerBg: 'FFB45309',
    semantic: 'holiday',
    getValue: (row) => Number(row.presentOnHoliday ?? 0),
  },
  {
    groupKey: 'leaves',
    key: 'leaves',
    header: 'Leaves',
    width: 10,
    kind: 'count',
    headerBg: 'FF1D4ED8',
    semantic: 'leaves',
    getValue: (row) => Number(row.leaves ?? 0),
  },
  {
    groupKey: 'absents',
    key: 'absents',
    header: 'Absent',
    width: 10,
    kind: 'count',
    headerBg: 'FFB91C1C',
    semantic: 'absent',
    getValue: (row) => Number(row.absents ?? 0),
  },
  {
    groupKey: 'late',
    key: 'late',
    header: 'Late',
    width: 9,
    kind: 'count',
    headerBg: 'FFA16207',
    semantic: 'late',
    getValue: (row) => Number(row.late ?? 0),
  },
  {
    groupKey: 'halfDay',
    key: 'halfDay',
    header: 'Half\nDay',
    width: 10,
    kind: 'count',
    headerBg: 'FFC2410C',
    semantic: 'halfDay',
    getValue: (row) => Number(row.halfDay ?? 0),
  },
  {
    groupKey: 'shortDays',
    key: 'shortDays',
    header: 'Short\nDays',
    width: 10,
    kind: 'count',
    headerBg: 'FF9A3412',
    semantic: 'shortDays',
    getValue: (row) => Number(row.shortDays ?? 0),
  },
  {
    groupKey: 'scheduleTime',
    key: 'scheduleTime',
    header: 'Scheduled\nTime',
    width: 13,
    kind: 'time',
    headerBg: 'FF475569',
    getValue: (row) => row.scheduleTime || '0h',
  },
  {
    groupKey: 'actualWorkedTime',
    key: 'actualWorkedTime',
    header: 'Worked\nTime',
    width: 13,
    kind: 'time',
    headerBg: 'FF166534',
    semantic: 'workedTime',
    getValue: (row) => row.actualWorkedTime || '0h',
  },
  {
    groupKey: 'breakTime',
    key: 'breakTime',
    header: 'Break\nTime',
    width: 11,
    kind: 'time',
    headerBg: 'FF475569',
    getValue: (row) => row.breakTime || '0h',
  },
  {
    groupKey: 'absentTime',
    key: 'absentTime',
    header: 'Absent\nTime',
    width: 12,
    kind: 'time',
    headerBg: 'FFB91C1C',
    semantic: 'absentTime',
    getValue: (row) => row.absentTime || '0h',
  },
  {
    groupKey: 'overtimeBeforeTime',
    key: 'overtimeBeforeTime',
    header: 'OT\nBefore',
    width: 11,
    kind: 'time',
    headerBg: 'FFB45309',
    semantic: 'overtime',
    getValue: (row) => row.overtimeBeforeTime || '0h',
  },
  {
    groupKey: 'overtimeAfterTime',
    key: 'overtimeAfterTime',
    header: 'OT\nAfter',
    width: 11,
    kind: 'time',
    headerBg: 'FFB45309',
    semantic: 'overtime',
    getValue: (row) => row.overtimeAfterTime || '0h',
  },
  {
    groupKey: 'shortExcessTime',
    key: 'shortExcessTime',
    header: 'Short/Excess\nTime',
    width: 14,
    kind: 'shortExcess',
    headerBg: 'FF0F766E',
    semantic: 'shortExcess',
    getValue: (row) => row.shortExcessTime || '0h',
  },
];

@Injectable()
export class AttendanceSummaryExportService {
  private readonly logger = new Logger(AttendanceSummaryExportService.name);

  constructor(
    private readonly attendanceService: AttendanceService,
    private readonly prisma: PrismaService,
  ) {}

  private getSemanticStyle(
    spec: SummaryColSpec,
    val: string | number,
  ): { fillArgb?: string; fontArgb?: string; bold?: boolean } {
    if (!spec.semantic) return {};

    if (typeof val === 'number') {
      if (val === 0) {
        return { fontArgb: 'FF94A3B8' };
      }
      switch (spec.semantic) {
        case 'present':
          return { fillArgb: 'FFDCFCE7', fontArgb: 'FF166534', bold: true };
        case 'holiday':
          return { fillArgb: 'FFFEF3C7', fontArgb: 'FF92400E', bold: true };
        case 'leaves':
          return { fillArgb: 'FFDBEAFE', fontArgb: 'FF1E40AF', bold: true };
        case 'absent':
          return { fillArgb: 'FFFEE2E2', fontArgb: 'FF991B1B', bold: true };
        case 'late':
          return { fillArgb: 'FFFEF9C3', fontArgb: 'FF854D0E', bold: true };
        case 'halfDay':
        case 'shortDays':
          return { fillArgb: 'FFFFEDD5', fontArgb: 'FF9A3412', bold: true };
        default:
          return {};
      }
    }

    const strVal = String(val || '0h').trim();
    if (strVal === '0h') {
      return { fontArgb: 'FF94A3B8' };
    }

    switch (spec.semantic) {
      case 'workedTime':
        return { fillArgb: 'FFF0FDF4', fontArgb: 'FF166534', bold: true };
      case 'absentTime':
        return { fillArgb: 'FFFEF2F2', fontArgb: 'FFB91C1C', bold: true };
      case 'overtime':
        return { fillArgb: 'FFFFFBEB', fontArgb: 'FFB45309', bold: true };
      case 'shortExcess': {
        const isNegative = strVal.startsWith('-');
        return isNegative
          ? { fillArgb: 'FFFEF2F2', fontArgb: 'FFB91C1C', bold: true }
          : { fillArgb: 'FFF0FDF4', fontArgb: 'FF166534', bold: true };
      }
      default:
        return {};
    }
  }

  async streamSummaryExcel(
    opts: AttendanceSummaryExportOpts,
    res: any,
  ): Promise<void> {
    const defaultFrom = new Date(
      new Date().getFullYear(),
      new Date().getMonth(),
      1,
    );
    const defaultTo = new Date();
    const dateFrom = parseDateParam(opts.dateFrom, defaultFrom);
    const dateTo = parseDateParam(opts.dateTo, defaultTo);

    const selectedGroupSet = opts.columns
      ? new Set(
          opts.columns
            .split(',')
            .map((c) => c.trim())
            .filter(Boolean),
        )
      : null;

    const colSpecs = selectedGroupSet
      ? ALL_COLUMN_SPECS.filter((c) => selectedGroupSet.has(c.groupKey))
      : ALL_COLUMN_SPECS;

    if (colSpecs.length === 0) {
      res
        .status(400)
        .send({ status: false, message: 'Please select at least one column to export.' });
      return;
    }

    const deptId =
      opts.departmentId && opts.departmentId !== 'all'
        ? opts.departmentId
        : undefined;
    const subDeptId =
      opts.subDepartmentId && opts.subDepartmentId !== 'all'
        ? opts.subDepartmentId
        : undefined;

    const [summaryRes, departmentRecord, subDepartmentRecord] =
      await Promise.all([
        this.attendanceService.getProgressSummary({
          employeeId: opts.employeeId,
          departmentId: deptId,
          subDepartmentId: subDeptId,
          dateFrom,
          dateTo,
        }),
        deptId
          ? this.prisma.department.findUnique({
              where: { id: deptId },
              select: { name: true },
            })
          : Promise.resolve(null),
        subDeptId
          ? this.prisma.subDepartment.findUnique({
              where: { id: subDeptId },
              select: { name: true },
            })
          : Promise.resolve(null),
      ]);

    if (!summaryRes.status) {
      res.status(500).send({
        status: false,
        message: summaryRes.message || 'Failed to load attendance summary.',
      });
      return;
    }

    const rows = summaryRes.data || [];
    if (rows.length === 0) {
      res.status(404).send({
        status: false,
        message: 'No attendance summary records found for the selected filters.',
      });
      return;
    }

    const fromDisplay = formatDisplayDate(dateFrom);
    const toDisplay = formatDisplayDate(dateTo);
    const fromFileTag = formatFileDate(dateFrom);
    const toFileTag = formatFileDate(dateTo);

    const deptLabel = departmentRecord?.name || 'All Departments';
    const subDeptLabel = subDepartmentRecord?.name
      ? `  |  Sub Department: ${subDepartmentRecord.name}`
      : '';

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'IVAR ERP';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Attendance Summary', {
      views: [{ state: 'frozen', ySplit: 5 }],
      pageSetup: {
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
      },
    });

    // Column A is a narrow left margin; B..lastCol hold report columns
    sheet.columns = [
      { key: 'margin', width: 3 },
      ...colSpecs.map((c) => ({ key: c.key, width: c.width })),
    ];

    const lastCol = 1 + colSpecs.length;

    // Row 1: Top spacer
    const spacerTop = sheet.addRow([]);
    spacerTop.height = 8;

    // Row 2: Title Banner (B2:lastCol2)
    const titleRow = sheet.addRow(['', 'EMPLOYEE ATTENDANCE PROGRESS SUMMARY']);
    titleRow.height = 30;
    sheet.mergeCells(2, 2, 2, lastCol);
    for (let col = 2; col <= lastCol; col++) {
      const cell = titleRow.getCell(col);
      cell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1E3A5F' },
      };
      cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF1E3A5F' } },
        left: col === 2 ? { style: 'thin', color: { argb: 'FF1E3A5F' } } : undefined,
        right:
          col === lastCol
            ? { style: 'thin', color: { argb: 'FF1E3A5F' } }
            : undefined,
      };
    }

    // Row 3: Date Range & Filter Info Banner (B3:lastCol3)
    const periodBannerText = `Summary Period: ${fromDisplay} to ${toDisplay}   |   Department: ${deptLabel}${subDeptLabel}   |   Employees: ${rows.length}`;
    const periodRow = sheet.addRow(['', periodBannerText]);
    periodRow.height = 24;
    sheet.mergeCells(3, 2, 3, lastCol);
    for (let col = 2; col <= lastCol; col++) {
      const cell = periodRow.getCell(col);
      cell.font = { bold: true, size: 10, color: { argb: 'FF1E3A5F' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFDBEAFE' },
      };
      cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      cell.border = {
        bottom: { style: 'medium', color: { argb: 'FF2563EB' } },
        left: col === 2 ? { style: 'thin', color: { argb: 'FF93C5FD' } } : undefined,
        right:
          col === lastCol
            ? { style: 'thin', color: { argb: 'FF93C5FD' } }
            : undefined,
      };
    }

    // Row 4: Spacer between banner and table headers
    const spacerMid = sheet.addRow([]);
    spacerMid.height = 8;

    // Row 5: Color-coded Table Header Row
    const headerRow = sheet.addRow(['', ...colSpecs.map((c) => c.header)]);
    headerRow.height = 32;
    for (let idx = 0; idx < colSpecs.length; idx++) {
      const col = 2 + idx;
      const spec = colSpecs[idx];
      const cell = headerRow.getCell(col);
      cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: spec.headerBg },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: spec.kind === 'text' ? 'left' : 'center',
        wrapText: true,
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF0F172A' } },
        bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
    }

    const BORDER_CELL: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    };

    const countSums: Record<string, number> = {};
    const minuteSums: Record<string, number> = {};
    for (const spec of colSpecs) {
      if (spec.kind === 'count') countSums[spec.key] = 0;
      if (spec.kind === 'time' || spec.kind === 'shortExcess') {
        minuteSums[spec.key] = 0;
      }
    }

    const firstDataRowNum = 6;

    rows.forEach((row: any, rowIndex: number) => {
      const rowValues: Array<string | number> = [''];
      for (const spec of colSpecs) {
        const val = spec.getValue(row, rowIndex);
        rowValues.push(val);

        if (spec.kind === 'count') {
          countSums[spec.key] += Number(val || 0);
        } else if (spec.kind === 'time' || spec.kind === 'shortExcess') {
          minuteSums[spec.key] += parseFormattedDurationToMinutes(String(val));
        }
      }

      const dataRow = sheet.addRow(rowValues);
      dataRow.height = 21;
      const isEven = rowIndex % 2 === 0;
      const baseFill = isEven ? 'FFFFFFFF' : 'FFF8FAFC';

      for (let idx = 0; idx < colSpecs.length; idx++) {
        const col = 2 + idx;
        const spec = colSpecs[idx];
        const cell = dataRow.getCell(col);
        const val = rowValues[idx + 1];
        const semanticStyle = this.getSemanticStyle(spec, val);

        cell.border = BORDER_CELL;
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: semanticStyle.fillArgb || baseFill },
        };
        cell.font = {
          size: 10,
          bold: semanticStyle.bold ?? spec.key === 'employeeName',
          color: { argb: semanticStyle.fontArgb || 'FF0F172A' },
        };

        if (spec.kind === 'text') {
          cell.alignment = { vertical: 'middle', horizontal: 'left' };
        } else {
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
        }

        if (spec.kind === 'count') {
          cell.numFmt = '#,##0';
        }
      }
    });

    const lastDataRowNum = firstDataRowNum + rows.length - 1;

    // Totals Row
    const totalsValues: Array<string | number> = [''];
    for (let idx = 0; idx < colSpecs.length; idx++) {
      const spec = colSpecs[idx];
      if (spec.key === 'employeeName') {
        totalsValues.push('TOTAL');
      } else if (spec.key === 'sNo' && !colSpecs.some((c) => c.key === 'employeeName')) {
        totalsValues.push('TOTAL');
      } else if (spec.kind === 'count') {
        totalsValues.push(countSums[spec.key] || 0);
      } else if (spec.kind === 'time' || spec.kind === 'shortExcess') {
        totalsValues.push(formatMinutesToDuration(minuteSums[spec.key] || 0));
      } else {
        totalsValues.push('');
      }
    }
    if (
      !colSpecs.some(
        (c) => c.key === 'employeeName' || c.key === 'sNo',
      ) &&
      totalsValues.length > 1
    ) {
      totalsValues[1] = 'TOTAL';
    }

    const totalsRow = sheet.addRow(totalsValues);
    totalsRow.height = 24;

    for (let idx = 0; idx < colSpecs.length; idx++) {
      const col = 2 + idx;
      const spec = colSpecs[idx];
      const cell = totalsRow.getCell(col);

      if (spec.kind === 'count') {
        const letter = getExcelColLetter(col);
        cell.value = {
          formula: `SUM(${letter}${firstDataRowNum}:${letter}${lastDataRowNum})`,
          result: countSums[spec.key] || 0,
        };
        cell.numFmt = '#,##0';
      }

      cell.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD9E2F3' },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: spec.kind === 'text' ? 'left' : 'center',
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF475569' } },
        bottom: { style: 'double', color: { argb: 'FF0F172A' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } },
      };
    }

    // Footer metadata note
    const spacerBottom = sheet.addRow([]);
    spacerBottom.height = 6;

    const generatedAt = new Date().toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const footerRow = sheet.addRow([
      '',
      `Attendance Summary From ${fromDisplay} To ${toDisplay}   •   Generated on ${generatedAt}   •   IVAR ERP`,
    ]);
    footerRow.height = 18;
    sheet.mergeCells(footerRow.number, 2, footerRow.number, lastCol);
    const footerCell = footerRow.getCell(2);
    footerCell.font = { italic: true, size: 9, color: { argb: 'FF64748B' } };
    footerCell.alignment = { vertical: 'middle', horizontal: 'left' };

    const fileName = `attendance_progress_summary_${fromFileTag}_to_${toFileTag}.xlsx`;
    res.header(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.header('Content-Disposition', `attachment; filename="${fileName}"`);
    res.header('Cache-Control', 'no-cache');

    const buffer = await workbook.xlsx.writeBuffer();
    res.send(buffer);

    this.logger.log(
      `Exported Attendance Summary Excel (${fileName}) for ${rows.length} employees (${fromDisplay} to ${toDisplay})`,
    );
  }
}
