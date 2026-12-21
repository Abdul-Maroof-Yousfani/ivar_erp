import type { AllowanceHead } from "@/lib/actions/allowance";
import type {
    AttendanceBreakup,
    BreakupAmountItem,
    OvertimeBreakupItem,
    PayrollReportRow,
} from "./columns";

export interface SalarySheetInputRow {
    id?: string;
    employeeId: string;
    employeeName?: string;
    employeeCode?: string;
    employee?: {
        id?: string;
        employeeId?: string;
        employeeName?: string;
        department?: { name?: string | null } | string | null;
    } | null;
    basicSalary?: number | string;
    attendanceDeduction?: number | string;
    loanDeduction?: number | string;
    advanceSalaryDeduction?: number | string;
    providentFundDeduction?: number | string;
    taxDeduction?: number | string;
    overtimeAmount?: number | string;
    bonusAmount?: number | string;
    leaveEncashmentAmount?: number | string;
    grossSalary?: number | string;
    netSalary?: number | string;
    workingDays?: number;
    totalDaysInMonth?: number;
    salaryBreakup?: BreakupAmountItem[];
    allowanceBreakup?: BreakupAmountItem[];
    deductionBreakup?: BreakupAmountItem[];
    attendanceBreakup?: AttendanceBreakup | null;
    overtimeBreakup?: OvertimeBreakupItem[];
    payroll?: {
        month?: string;
        year?: string;
    };
    hasZeroAttendance?: boolean;
    zeroAttendanceMessage?: string;
}

export interface DynamicAllowanceColumn {
    key: string;
    label: string;
}

export interface SalarySheetRow<T extends SalarySheetInputRow = PayrollReportRow> {
    id: string;
    sno: number;
    employeeCode: string;
    name: string;
    department: string;
    baseSalary: number;
    allowanceByKey: Record<string, number>;
    perDayAmount: number;
    numberOfLeaves: number;
    leavesDeduction: number;
    loanInstallment: number;
    divideHours: number;
    overtimeHours: number;
    overtimeAmount: number;
    bonusAmount: number;
    leaveEncashmentAmount: number;
    totalSalary: number;
    netPayables: number;
    advanceDeduction: number;
    pettyBuyer: number;
    finalNetSalary: number;
    taxDeduction: number;
    otherDeductions: number;
    raw: T;
}

export interface SalarySheetTotals {
    baseSalary: number;
    allowanceTotalsByKey: Record<string, number>;
    perDayAmount: number;
    numberOfLeaves: number;
    leavesDeduction: number;
    loanInstallment: number;
    divideHours: number;
    overtimeHours: number;
    overtimeAmount: number;
    bonusAmount: number;
    leaveEncashmentAmount: number;
    totalSalary: number;
    netPayables: number;
    advanceDeduction: number;
    pettyBuyer: number;
    finalNetSalary: number;
    taxDeduction: number;
    totalDeductions: number;
}

const MONTH_NAMES_UPPER = [
    "JAN",
    "FEB",
    "MAR",
    "APR",
    "MAY",
    "JUN",
    "JUL",
    "AUG",
    "SEP",
    "OCT",
    "NOV",
    "DEC",
];

export function formatSheetNumber(value: number, blankIfZero = false, maxDecimals = 0): string {
    if (blankIfZero && value === 0) return "";
    const hasFraction = maxDecimals > 0 && Math.abs(value - Math.round(value)) > 0.0001;
    return value.toLocaleString(undefined, {
        minimumFractionDigits: hasFraction ? Math.min(2, maxDecimals) : 0,
        maximumFractionDigits: maxDecimals,
    });
}

function getDepartmentName(dept?: { name?: string | null } | string | null): string {
    if (!dept) return "";
    if (typeof dept === "string") return dept;
    return dept.name || "";
}

export function buildSalarySheet<T extends SalarySheetInputRow>(
    records: T[],
    monthYear?: string,
    allowanceHeads: AllowanceHead[] = []
): {
    sheetTitle: string;
    monthAbbr: string;
    shortYear: string;
    allowanceColumns: DynamicAllowanceColumn[];
    hasBonus: boolean;
    hasLeaveEncashment: boolean;
    rows: SalarySheetRow<T>[];
    totals: SalarySheetTotals;
} {
    const [fallbackYear, fallbackMonth] = (monthYear || "").split("-");
    const effectiveMonth =
        fallbackMonth || records[0]?.payroll?.month || String(new Date().getMonth() + 1).padStart(2, "0");
    const effectiveYear = fallbackYear || records[0]?.payroll?.year || String(new Date().getFullYear());

    const monthIndex = parseInt(effectiveMonth, 10) - 1;
    const monthAbbr = MONTH_NAMES_UPPER[monthIndex] || effectiveMonth;
    const shortYear = String(effectiveYear).slice(-2);
    const sheetTitle = `Salary Sheet M/O ${monthAbbr}-${shortYear}`;

    // Build dynamic allowance column list from active AllowanceHeads + any names in allowanceBreakup
    const allowanceColMap = new Map<string, string>();
    for (const head of allowanceHeads) {
        const cleanName = (head.name || "").trim();
        if (cleanName && !allowanceColMap.has(cleanName.toLowerCase())) {
            allowanceColMap.set(cleanName.toLowerCase(), cleanName);
        }
    }
    for (const row of records) {
        const breakup = row.allowanceBreakup || [];
        for (const item of breakup) {
            const cleanName = (item?.name || "").trim();
            if (cleanName && !allowanceColMap.has(cleanName.toLowerCase())) {
                allowanceColMap.set(cleanName.toLowerCase(), cleanName);
            }
        }
    }
    const allowanceColumns: DynamicAllowanceColumn[] = Array.from(allowanceColMap.entries()).map(
        ([key, label]) => ({ key, label })
    );

    const hasBonus = records.some((r) => Number(r.bonusAmount || 0) !== 0);
    const hasLeaveEncashment = records.some((r) => Number(r.leaveEncashmentAmount || 0) !== 0);

    const allowanceTotalsByKey: Record<string, number> = {};
    for (const col of allowanceColumns) {
        allowanceTotalsByKey[col.key] = 0;
    }

    const totals: SalarySheetTotals = {
        baseSalary: 0,
        allowanceTotalsByKey,
        perDayAmount: 0,
        numberOfLeaves: 0,
        leavesDeduction: 0,
        loanInstallment: 0,
        divideHours: 0,
        overtimeHours: 0,
        overtimeAmount: 0,
        bonusAmount: 0,
        leaveEncashmentAmount: 0,
        totalSalary: 0,
        netPayables: 0,
        advanceDeduction: 0,
        pettyBuyer: 0,
        finalNetSalary: 0,
        taxDeduction: 0,
        totalDeductions: 0,
    };

    const rows: SalarySheetRow<T>[] = records.map((row, index) => {
        const emp = row.employee;
        const salaryBreakup: BreakupAmountItem[] = row.salaryBreakup || [];
        const allowanceBreakup: BreakupAmountItem[] = row.allowanceBreakup || [];
        const overtimeBreakup: OvertimeBreakupItem[] = row.overtimeBreakup || [];
        const deductionBreakup: BreakupAmountItem[] = row.deductionBreakup || [];
        const attBreakup: AttendanceBreakup = row.attendanceBreakup || {};

        const rowYear = Number(row.payroll?.year || effectiveYear);
        const rowMonth = Number(row.payroll?.month || effectiveMonth);
        const daysInMonth =
            rowYear > 0 && rowMonth > 0
                ? new Date(rowYear, rowMonth, 0).getDate() || 30
                : 30;

        const baseSalary =
            salaryBreakup.length > 0
                ? salaryBreakup.reduce((sum, b) => sum + Number(b.amount || 0), 0)
                : Number(row.basicSalary || 0);

        const allowanceByKey: Record<string, number> = {};
        for (const col of allowanceColumns) {
            allowanceByKey[col.key] = 0;
        }
        let totalDynamicAllowances = 0;
        for (const item of allowanceBreakup) {
            const key = (item?.name || "").trim().toLowerCase();
            const amt = Number(item?.amount || 0);
            if (key && key in allowanceByKey) {
                allowanceByKey[key] += amt;
                totals.allowanceTotalsByKey[key] += amt;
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
            (sum, ot) => sum + Number(ot.weekdayHours || 0) + Number(ot.holidayHours || 0),
            0
        );
        const overtimeAmount = Number(row.overtimeAmount || 0);

        const advanceDeduction = Number(row.advanceSalaryDeduction || 0);
        const pettyBuyer = deductionBreakup
            .filter((d) => /petty/i.test(d.name || ""))
            .reduce((sum, d) => sum + Number(d.amount || 0), 0);

        const taxDeduction = Number(row.taxDeduction || 0);
        const otherDeductions =
            deductionBreakup
                .filter((d) => !/petty/i.test(d.name || ""))
                .reduce((sum, d) => sum + Number(d.amount || 0), 0) +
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
        const netPayables = Math.round(Number(row.netSalary || 0) + advanceDeduction + pettyBuyer);

        totals.baseSalary += baseSalary;
        totals.perDayAmount += perDayAmount;
        totals.numberOfLeaves += numberOfLeaves;
        totals.leavesDeduction += leavesDeduction;
        totals.loanInstallment += loanInstallment;
        totals.divideHours += divideHours;
        totals.overtimeHours += overtimeHours;
        totals.overtimeAmount += overtimeAmount;
        totals.bonusAmount += bonusAmount;
        totals.leaveEncashmentAmount += leaveEncashmentAmount;
        totals.totalSalary += totalSalary;
        totals.netPayables += netPayables;
        totals.advanceDeduction += advanceDeduction;
        totals.pettyBuyer += pettyBuyer;
        totals.finalNetSalary += finalNetSalary;
        totals.taxDeduction += taxDeduction;
        totals.totalDeductions +=
            leavesDeduction + loanInstallment + advanceDeduction + pettyBuyer + otherDeductions;

        return {
            id: row.id || row.employeeId,
            sno: index + 1,
            employeeCode: emp?.employeeId || row.employeeCode || "",
            name: emp?.employeeName || row.employeeName || "",
            department: getDepartmentName(emp?.department),
            baseSalary,
            allowanceByKey,
            perDayAmount,
            numberOfLeaves,
            leavesDeduction,
            loanInstallment,
            divideHours,
            overtimeHours,
            overtimeAmount,
            bonusAmount,
            leaveEncashmentAmount,
            totalSalary,
            netPayables,
            advanceDeduction,
            pettyBuyer,
            finalNetSalary,
            taxDeduction,
            otherDeductions,
            raw: row,
        };
    });

    return {
        sheetTitle,
        monthAbbr,
        shortYear,
        allowanceColumns,
        hasBonus,
        hasLeaveEncashment,
        rows,
        totals,
    };
}
