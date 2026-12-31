import { Injectable, Logger } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { PrismaService } from '../prisma/prisma.service';
import { PayrollService } from './payroll.service';

export interface PayrollReportExportOpts {
  month?: string;
  year?: string;
  departmentId?: string;
  subDepartmentId?: string;
  employeeId?: string;
  locationId?: string;
  search?: string;
}

const MONTH_NAMES_UPPER = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
];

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

@Injectable()
export class PayrollReportExportService {
  private readonly logger = new Logger(PayrollReportExportService.name);

  constructor(
    private readonly payrollService: PayrollService,
    private readonly prisma: PrismaService,
  ) {}

  async streamSalarySheetExcel(
    opts: PayrollReportExportOpts,
    res: any,
  ): Promise<void> {
    const [rawRecords, activeAllowanceHeads] = await Promise.all([
      this.payrollService.getPayrollReport({
        month: opts.month,
        year: opts.year,
        departmentId: opts.departmentId,
        subDepartmentId: opts.subDepartmentId,
        employeeId: opts.employeeId,
        locationId: opts.locationId,
      }),
      this.prisma.allowanceHead.findMany({
        where: { isDeleted: false, status: 'active' },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true },
      }),
    ]);

    const searchTerm = (opts.search || '').trim().toLowerCase();
    const records = searchTerm
      ? rawRecords.filter((r: any) => {
          const name = (r.employee?.employeeName || '').toLowerCase();
          const code = (r.employee?.employeeId || '').toLowerCase();
          const dept = (r.employee?.department?.name || '').toLowerCase();
          return (
            name.includes(searchTerm) ||
            code.includes(searchTerm) ||
            dept.includes(searchTerm)
          );
        })
      : rawRecords;

    if (!records || records.length === 0) {
      res
        .status(404)
        .send({ status: false, message: 'No payroll records found to export.' });
      return;
    }

    // Build dynamic allowance column list from active AllowanceHeads + any names in allowanceBreakup
    const allowanceColMap = new Map<string, string>();
    for (const head of activeAllowanceHeads) {
      const cleanName = (head.name || '').trim();
      if (cleanName && !allowanceColMap.has(cleanName.toLowerCase())) {
        allowanceColMap.set(cleanName.toLowerCase(), cleanName);
      }
    }
    for (const rec of records as any[]) {
      const breakup = Array.isArray(rec.allowanceBreakup)
        ? rec.allowanceBreakup
        : [];
      for (const item of breakup) {
        const cleanName = (item?.name || '').trim();
        if (cleanName && !allowanceColMap.has(cleanName.toLowerCase())) {
          allowanceColMap.set(cleanName.toLowerCase(), cleanName);
        }
      }
    }
    const dynamicAllowanceCols = Array.from(allowanceColMap.entries()).map(
      ([key, label]) => ({ key, label }),
    );

    const hasBonus = (records as any[]).some(
      (r) => Number(r.bonusAmount || 0) !== 0,
    );
    const hasLeaveEncashment = (records as any[]).some(
      (r) => Number(r.leaveEncashmentAmount || 0) !== 0,
    );

    const effectiveMonth =
      opts.month && opts.month !== 'all'
        ? opts.month
        : records[0]?.payroll?.month ||
          String(new Date().getMonth() + 1).padStart(2, '0');
    const effectiveYear =
      opts.year && opts.year !== 'all'
        ? opts.year
        : records[0]?.payroll?.year || String(new Date().getFullYear());

    const monthIndex = parseInt(effectiveMonth, 10) - 1;
    const monthAbbr = MONTH_NAMES_UPPER[monthIndex] || effectiveMonth;
    const shortYear = String(effectiveYear).slice(-2);
    const sheetTitle = `Salary Sheet M/O ${monthAbbr}-${shortYear}`;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'IVAR ERP';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet(`Salary Sheet ${monthAbbr}-${shortYear}`, {
      views: [{ state: 'frozen', ySplit: 4 }],
      pageSetup: {
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
      },
    });

    interface ColSpec {
      key: string;
      header: string;
      width: number;
      kind: 'text' | 'center' | 'int' | 'decimal' | 'finalNet';
    }

    const colSpecs: ColSpec[] = [
      { key: 'sno', header: 'S.no', width: 7, kind: 'center' },
      { key: 'name', header: 'Name', width: 24, kind: 'text' },
      { key: 'department', header: 'DEPARTMENT', width: 20, kind: 'text' },
      { key: 'baseSalary', header: 'NET SALARY', width: 14, kind: 'int' },
      ...dynamicAllowanceCols.map((c) => ({
        key: `allow_${c.key}`,
        header: c.label.toUpperCase(),
        width: Math.max(15, Math.min(24, c.label.length + 4)),
        kind: 'int' as const,
      })),
      { key: 'perDayAmount', header: 'Per Day Amount', width: 15, kind: 'decimal' },
      { key: 'numberOfLeaves', header: ' Number\nOf Leaves', width: 13, kind: 'decimal' },
      { key: 'leavesDeduction', header: 'Leaves Deduction', width: 15, kind: 'int' },
      { key: 'loanInstallment', header: 'Loan Installment', width: 15, kind: 'int' },
      { key: 'divideHours', header: 'DIVIDE \nHOURS', width: 12, kind: 'decimal' },
      { key: 'overtimeHours', header: 'Overtime\nhours', width: 12, kind: 'decimal' },
      { key: 'overtimeAmount', header: 'Overtime\nAmount', width: 15, kind: 'decimal' },
      ...(hasBonus
        ? [{ key: 'bonusAmount', header: 'BONUS', width: 13, kind: 'int' as const }]
        : []),
      ...(hasLeaveEncashment
        ? [
            {
              key: 'leaveEncashmentAmount',
              header: 'LEAVE\nENCASHMENT',
              width: 15,
              kind: 'int' as const,
            },
          ]
        : []),
      { key: 'taxDeduction', header: 'TAX', width: 13, kind: 'decimal' },
      { key: 'totalSalary', header: 'TOTAL\nSALARY', width: 16, kind: 'decimal' },
      { key: 'netPayables', header: 'NET PAYABLES', width: 15, kind: 'int' },
      { key: 'advance', header: 'ADVANCE', width: 13, kind: 'int' },
      { key: 'pettyBuyer', header: 'PETTY BUYER', width: 14, kind: 'int' },
      { key: 'netSalary', header: 'NET SALARY', width: 15, kind: 'finalNet' },
    ];

    // Column A is an empty left margin matching the salary sheet layout; B..lastCol are report columns
    sheet.columns = [
      { key: 'margin', width: 4 },
      ...colSpecs.map((c) => ({ key: c.key, width: c.width })),
    ];

    const lastCol = 1 + colSpecs.length; // 1-based Excel column index of final column

    // Row 1: blank top margin row
    const spacerTop = sheet.addRow([]);
    spacerTop.height = 10;

    // Row 2: Title Banner (B2:lastCol2)
    const titleRow = sheet.addRow(['', sheetTitle]);
    titleRow.height = 28;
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
        bottom: { style: 'thin', color: { argb: 'FF1E3A5F' } },
        left: col === 2 ? { style: 'thin', color: { argb: 'FF1E3A5F' } } : undefined,
        right:
          col === lastCol ? { style: 'thin', color: { argb: 'FF1E3A5F' } } : undefined,
      };
    }

    // Row 3: blank spacer row between title and headers
    const spacerMid = sheet.addRow([]);
    spacerMid.height = 8;

    // Row 4: Column headers
    const headerRow = sheet.addRow(['', ...colSpecs.map((c) => c.header)]);
    headerRow.height = 34;
    for (let idx = 0; idx < colSpecs.length; idx++) {
      const col = 2 + idx;
      const spec = colSpecs[idx];
      const cell = headerRow.getCell(col);
      cell.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD9E2F3' },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: spec.kind === 'text' ? 'left' : 'center',
        wrapText: true,
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF64748B' } },
        bottom: { style: 'medium', color: { argb: 'FF475569' } },
        left: { style: 'thin', color: { argb: 'FF64748B' } },
        right: { style: 'thin', color: { argb: 'FF64748B' } },
      };
    }

    const BORDER_CELL: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };

    const sumTotals: Record<string, number> = {};
    for (const spec of colSpecs) {
      if (spec.kind !== 'text' && spec.kind !== 'center') {
        sumTotals[spec.key] = 0;
      }
    }

    const blankIfZero = (v: number): number | null => (v !== 0 ? v : null);
    const firstDataRowNum = 5;

    records.forEach((row: any, i: number) => {
      const emp = row.employee || {};
      const salaryBreakup = Array.isArray(row.salaryBreakup) ? row.salaryBreakup : [];
      const allowanceBreakup = Array.isArray(row.allowanceBreakup)
        ? row.allowanceBreakup
        : [];
      const overtimeBreakup = Array.isArray(row.overtimeBreakup)
        ? row.overtimeBreakup
        : [];
      const deductionBreakup = Array.isArray(row.deductionBreakup)
        ? row.deductionBreakup
        : [];
      const attBreakup = row.attendanceBreakup || {};

      const rowYear = Number(row.payroll?.year || effectiveYear);
      const rowMonth = Number(row.payroll?.month || effectiveMonth);
      const daysInMonth =
        rowYear > 0 && rowMonth > 0
          ? new Date(rowYear, rowMonth, 0).getDate() || 30
          : 30;

      const baseSalary =
        salaryBreakup.length > 0
          ? salaryBreakup.reduce((sum: number, b: any) => sum + Number(b.amount || 0), 0)
          : Number(row.basicSalary || 0);

      const allowanceByKey: Record<string, number> = {};
      for (const c of dynamicAllowanceCols) {
        allowanceByKey[c.key] = 0;
      }
      let totalDynamicAllowances = 0;
      for (const item of allowanceBreakup) {
        const key = (item?.name || '').trim().toLowerCase();
        const amt = Number(item?.amount || 0);
        if (key && key in allowanceByKey) {
          allowanceByKey[key] += amt;
        }
        totalDynamicAllowances += amt;
      }

      const bonusAmount = Number(row.bonusAmount || 0);
      const leaveEncashmentAmount = Number(row.leaveEncashmentAmount || 0);
      const rateDaysDivisor =
        Number(row.workingDays || 0) > 0 ? Number(row.workingDays) : daysInMonth;
      const perDayAmount = rateDaysDivisor > 0 ? baseSalary / rateDaysDivisor : 0;

      const numberOfLeaves =
        Number(attBreakup.absent?.count || 0) +
        Number(attBreakup.sandwichAbsent?.count || 0) +
        Number(attBreakup.halfDay?.count || 0) * 0.5 +
        Number(attBreakup.shortDay?.count || 0) * 0.5 +
        Math.floor(Number(attBreakup.late?.chargeableCount || 0) / 3);

      const leavesDeduction = Number(row.attendanceDeduction || 0);
      const loanInstallment = Number(row.loanDeduction || 0);
      const divideHours = Number(attBreakup.shortHours?.shortHours || 0);

      const overtimeHours = overtimeBreakup.reduce(
        (sum: number, ot: any) =>
          sum + Number(ot.weekdayHours || 0) + Number(ot.holidayHours || 0),
        0,
      );
      const overtimeAmount = Number(row.overtimeAmount || 0);

      const advanceDeduction = Number(row.advanceSalaryDeduction || 0);
      const pettyBuyer = deductionBreakup
        .filter((d: any) => /petty/i.test(d.name || ''))
        .reduce((sum: number, d: any) => sum + Number(d.amount || 0), 0);

      const taxDeduction = Number(row.taxDeduction || 0);
      const otherDeductions =
        deductionBreakup
          .filter((d: any) => !/petty/i.test(d.name || ''))
          .reduce((sum: number, d: any) => sum + Number(d.amount || 0), 0) +
        taxDeduction +
        Number(row.providentFundDeduction || 0);

      const totalSalary =
        baseSalary +
        totalDynamicAllowances +
        bonusAmount +
        leaveEncashmentAmount +
        overtimeAmount -
        leavesDeduction -
        loanInstallment -
        otherDeductions;

      const finalNetSalary = Math.round(Number(row.netSalary || 0));
      const netPayables = Math.round(
        Number(row.netSalary || 0) + advanceDeduction + pettyBuyer,
      );

      const rawNumericMap: Record<string, number> = {
        baseSalary,
        perDayAmount,
        numberOfLeaves,
        leavesDeduction,
        loanInstallment,
        divideHours,
        overtimeHours,
        overtimeAmount,
        bonusAmount,
        leaveEncashmentAmount,
        taxDeduction,
        totalSalary,
        netPayables,
        advance: advanceDeduction,
        pettyBuyer,
        netSalary: finalNetSalary,
      };
      for (const c of dynamicAllowanceCols) {
        rawNumericMap[`allow_${c.key}`] = allowanceByKey[c.key] || 0;
      }

      for (const key of Object.keys(sumTotals)) {
        sumTotals[key] += rawNumericMap[key] || 0;
      }

      const rowValues: Array<string | number | null> = [''];
      for (const spec of colSpecs) {
        if (spec.key === 'sno') {
          rowValues.push(i + 1);
        } else if (spec.key === 'name') {
          rowValues.push(emp.employeeName || '');
        } else if (spec.key === 'department') {
          rowValues.push(emp.department?.name || '');
        } else {
          const val = rawNumericMap[spec.key] || 0;
          const keepZero =
            spec.key === 'baseSalary' ||
            spec.key === 'perDayAmount' ||
            spec.key === 'leavesDeduction' ||
            spec.key === 'totalSalary' ||
            spec.key === 'netPayables' ||
            spec.key === 'netSalary';
          rowValues.push(keepZero ? val : blankIfZero(val));
        }
      }

      const dataRow = sheet.addRow(rowValues);
      dataRow.height = 20;
      const isEven = i % 2 === 0;

      for (let idx = 0; idx < colSpecs.length; idx++) {
        const col = 2 + idx;
        const spec = colSpecs[idx];
        const cell = dataRow.getCell(col);
        cell.border = BORDER_CELL;
        const isFinal = spec.kind === 'finalNet';
        cell.font = {
          size: 10,
          bold: isFinal,
          color: { argb: isFinal ? 'FF166534' : 'FF0F172A' },
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: {
            argb: isFinal ? 'FFF0FDF4' : isEven ? 'FFFFFFFF' : 'FFF8FAFC',
          },
        };

        if (spec.kind === 'center') {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        } else if (spec.kind === 'text') {
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
          cell.numFmt = spec.kind === 'decimal' ? '#,##0.00' : '#,##0';
        }
      }
    });

    const lastDataRowNum = firstDataRowNum + records.length - 1;

    // Blank spacer row before totals
    const spacerBeforeTotals = sheet.addRow([]);
    spacerBeforeTotals.height = 10;

    // Totals Row with dynamic Excel SUM formulas + cached results
    const totalsRow = sheet.addRow(['', '', 'TOTAL']);
    totalsRow.height = 24;

    for (let idx = 0; idx < colSpecs.length; idx++) {
      const col = 2 + idx;
      const spec = colSpecs[idx];
      const cell = totalsRow.getCell(col);
      const isFinal = spec.kind === 'finalNet';

      if (spec.kind !== 'text' && spec.kind !== 'center') {
        const letter = getExcelColLetter(col);
        cell.value = {
          formula: `SUM(${letter}${firstDataRowNum}:${letter}${lastDataRowNum})`,
          result: sumTotals[spec.key] || 0,
        };
        cell.numFmt = spec.kind === 'decimal' ? '#,##0.00' : '#,##0';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else if (spec.key === 'name') {
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }

      cell.font = {
        bold: true,
        size: 10,
        color: { argb: isFinal ? 'FF166534' : 'FF0F172A' },
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: isFinal ? 'FFDCFCE7' : 'FFD9E2F3' },
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF475569' } },
        bottom: { style: 'double', color: { argb: 'FF0F172A' } },
        left: { style: 'thin', color: { argb: 'FF94A3B8' } },
        right: { style: 'thin', color: { argb: 'FF94A3B8' } },
      };
    }

    const fileName = `salary-sheet-${monthAbbr}-${shortYear}.xlsx`;
    res.header(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.header('Content-Disposition', `attachment; filename="${fileName}"`);
    res.header('Cache-Control', 'no-cache');

    const buffer = await workbook.xlsx.writeBuffer();
    res.send(buffer);

    this.logger.log(
      `Exported Salary Sheet Excel (${fileName}) with ${records.length} employees and ${dynamicAllowanceCols.length} dynamic allowance columns`,
    );
  }
}
