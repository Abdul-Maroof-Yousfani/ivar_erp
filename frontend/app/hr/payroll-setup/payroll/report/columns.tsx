"use client";

import { ColumnDef } from "@tanstack/react-table";
import { DynamicAllowanceColumn, formatSheetNumber, SalarySheetRow } from "./salary-sheet";

export interface BreakupAmountItem {
    id?: string;
    name?: string;
    amount?: number | string;
}

export interface OvertimeBreakupItem {
    id?: string;
    title?: string;
    weekdayHours?: number | string;
    holidayHours?: number | string;
    amount?: number | string;
}

export interface AttendanceBreakup {
    absent?: { count?: number | string; amount?: number | string };
    sandwichAbsent?: { count?: number | string; amount?: number | string };
    late?: { count?: number | string; chargeableCount?: number | string; amount?: number | string };
    halfDay?: { count?: number | string; amount?: number | string };
    shortDay?: { count?: number | string; amount?: number | string };
    shortHours?: { shortHours?: number | string; amount?: number | string };
    leave?: { count?: number | string; amount?: number | string };
}

export interface TaxBreakup {
    taxableIncome?: number | string;
    fixedAmountTax?: number | string;
    percentageTax?: number | string;
}

export type PayrollReportRow = {
    id: string;
    employeeId: string;
    employee: {
        id?: string;
        employeeId: string;
        employeeName: string;
        department: { name: string };
        subDepartment: { name: string } | null;
        designation: { name: string };
        country: { name: string };
        state: { name: string };
        city: { name: string };
        branch: { name: string };
    };
    basicSalary: number;
    totalAllowances: number;
    totalDeductions: number;
    attendanceDeduction: number;
    loanDeduction: number;
    advanceSalaryDeduction: number;
    eobiDeduction: number;
    providentFundDeduction: number;
    taxDeduction: number;
    overtimeAmount: number;
    bonusAmount: number;
    leaveEncashmentAmount: number;
    socialSecurityContributionAmount: number;
    grossSalary: number;
    netSalary: number;
    salaryBreakup: BreakupAmountItem[];
    allowanceBreakup: BreakupAmountItem[];
    deductionBreakup: BreakupAmountItem[];
    taxBreakup: TaxBreakup | null;
    attendanceBreakup: AttendanceBreakup | null;
    overtimeBreakup: OvertimeBreakupItem[];
    bonusBreakup: BreakupAmountItem[];
    incrementBreakup: BreakupAmountItem[];
    accountNumber: string | null;
    bankName: string | null;
    paymentMode: string | null;
    paymentStatus: string;
    payroll: {
        month: string;
        year: string;
    };
};

export function getSalarySheetColumns(
    allowanceColumns: DynamicAllowanceColumn[] = []
): ColumnDef<SalarySheetRow>[] {
    return [
        { accessorKey: "sno", header: "S.no" },
        { accessorKey: "name", header: "Name" },
        { accessorKey: "department", header: "DEPARTMENT" },
        {
            accessorKey: "baseSalary",
            header: "NET SALARY",
            cell: ({ row }) => formatSheetNumber(row.original.baseSalary),
        },
        ...allowanceColumns.map<ColumnDef<SalarySheetRow>>((col) => ({
            id: `allowance_${col.key}`,
            header: col.label.toUpperCase(),
            cell: ({ row }) => formatSheetNumber(row.original.allowanceByKey[col.key] || 0, true),
        })),
        {
            accessorKey: "perDayAmount",
            header: "Per Day Amount",
            cell: ({ row }) => formatSheetNumber(row.original.perDayAmount, false, 2),
        },
        {
            accessorKey: "numberOfLeaves",
            header: "Number Of Leaves",
            cell: ({ row }) => formatSheetNumber(row.original.numberOfLeaves, true, 2),
        },
        {
            accessorKey: "leavesDeduction",
            header: "Leaves Deduction",
            cell: ({ row }) => formatSheetNumber(row.original.leavesDeduction),
        },
        {
            accessorKey: "loanInstallment",
            header: "Loan Installment",
            cell: ({ row }) => formatSheetNumber(row.original.loanInstallment, true),
        },
        {
            accessorKey: "divideHours",
            header: "DIVIDE HOURS",
            cell: ({ row }) => formatSheetNumber(row.original.divideHours, true, 2),
        },
        {
            accessorKey: "overtimeHours",
            header: "Overtime hours",
            cell: ({ row }) => formatSheetNumber(row.original.overtimeHours, true, 2),
        },
        {
            accessorKey: "overtimeAmount",
            header: "Overtime Amount",
            cell: ({ row }) => formatSheetNumber(row.original.overtimeAmount, true, 2),
        },
        {
            accessorKey: "taxDeduction",
            header: "TAX",
            cell: ({ row }) => formatSheetNumber(row.original.taxDeduction, true, 2),
        },
        {
            accessorKey: "totalSalary",
            header: "TOTAL SALARY",
            cell: ({ row }) => formatSheetNumber(row.original.totalSalary, false, 2),
        },
        {
            accessorKey: "netPayables",
            header: "NET PAYABLES",
            cell: ({ row }) => formatSheetNumber(row.original.netPayables),
        },
        {
            accessorKey: "advanceDeduction",
            header: "ADVANCE",
            cell: ({ row }) => formatSheetNumber(row.original.advanceDeduction, true),
        },
        {
            accessorKey: "pettyBuyer",
            header: "PETTY BUYER",
            cell: ({ row }) => formatSheetNumber(row.original.pettyBuyer, true),
        },
        {
            accessorKey: "finalNetSalary",
            header: "NET SALARY",
            cell: ({ row }) => formatSheetNumber(row.original.finalNetSalary),
        },
    ];
}

export const columns: ColumnDef<SalarySheetRow>[] = getSalarySheetColumns();
