"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import {
    DynamicAllowanceColumn,
    SalarySheetInputRow,
    SalarySheetRow,
    SalarySheetTotals,
    formatSheetNumber,
} from "./salary-sheet";

interface SalarySheetTableProps<T extends SalarySheetInputRow> {
    sheetTitle: string;
    totalCount: number;
    allowanceColumns: DynamicAllowanceColumn[];
    hasBonus: boolean;
    hasLeaveEncashment: boolean;
    rows: SalarySheetRow<T>[];
    totals: SalarySheetTotals;
    isLoading?: boolean;
    emptyMessage?: string;
    renderNameExtra?: (row: SalarySheetRow<T>) => React.ReactNode;
    renderLeavesDeductionExtra?: (row: SalarySheetRow<T>) => React.ReactNode;
}

const TH_BASE =
    "border-b border-r border-slate-300 dark:border-slate-700 bg-[#d9e2f3] dark:bg-slate-800 px-2.5 py-2 text-[11px] font-bold uppercase leading-tight text-slate-900 dark:text-slate-100 whitespace-nowrap select-none";
const TD_NUM_BASE =
    "border-b border-r border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-right text-xs tabular-nums whitespace-nowrap";
const TFOOT_NUM_BASE =
    "border-t-2 border-b-2 border-r border-slate-400 dark:border-slate-600 bg-[#d9e2f3] dark:bg-slate-800 px-2.5 py-2 text-right text-xs font-bold tabular-nums whitespace-nowrap text-slate-900 dark:text-slate-100";

export function SalarySheetTable<T extends SalarySheetInputRow>({
    sheetTitle,
    totalCount,
    allowanceColumns,
    hasBonus,
    hasLeaveEncashment,
    rows,
    totals,
    isLoading = false,
    emptyMessage = "No records found.",
    renderNameExtra,
    renderLeavesDeductionExtra,
}: SalarySheetTableProps<T>) {
    const totalColSpan =
        17 +
        allowanceColumns.length +
        (hasBonus ? 1 : 0) +
        (hasLeaveEncashment ? 1 : 0);

    return (
        <div className="rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden bg-white dark:bg-card shadow-sm">
            <div className="bg-[#1e3a5f] text-white px-4 py-2.5 font-bold text-sm tracking-wide flex items-center justify-between">
                <span>{sheetTitle}</span>
                {totalCount > 0 && (
                    <span className="text-xs font-normal text-slate-200">
                        {totalCount} {totalCount === 1 ? "Employee" : "Employees"}
                    </span>
                )}
            </div>

            <div className="overflow-x-auto">
                <table className="w-full border-separate border-spacing-0 text-xs">
                    <thead>
                        <tr>
                            <th className={`${TH_BASE} text-center w-12 sticky left-0 z-20`}>S.no</th>
                            <th className={`${TH_BASE} text-left min-w-[170px] sticky left-12 z-20`}>Name</th>
                            <th className={`${TH_BASE} text-left min-w-[140px]`}>DEPARTMENT</th>
                            <th className={`${TH_BASE} text-center`}>NET SALARY</th>
                            {allowanceColumns.map((col) => (
                                <th key={col.key} className={`${TH_BASE} text-center`}>
                                    {col.label.toUpperCase()}
                                </th>
                            ))}
                            <th className={`${TH_BASE} text-center`}>Per Day Amount</th>
                            <th className={`${TH_BASE} text-center`}>
                                <div>Number</div>
                                <div>Of Leaves</div>
                            </th>
                            <th className={`${TH_BASE} text-center`}>Leaves Deduction</th>
                            <th className={`${TH_BASE} text-center`}>Loan Installment</th>
                            <th className={`${TH_BASE} text-center`}>
                                <div>DIVIDE</div>
                                <div>HOURS</div>
                            </th>
                            <th className={`${TH_BASE} text-center`}>
                                <div>Overtime</div>
                                <div>hours</div>
                            </th>
                            <th className={`${TH_BASE} text-center`}>
                                <div>Overtime</div>
                                <div>Amount</div>
                            </th>
                            {hasBonus && <th className={`${TH_BASE} text-center`}>BONUS</th>}
                            {hasLeaveEncashment && (
                                <th className={`${TH_BASE} text-center`}>
                                    <div>LEAVE</div>
                                    <div>ENCASHMENT</div>
                                </th>
                            )}
                            <th className={`${TH_BASE} text-center`}>TAX</th>
                            <th className={`${TH_BASE} text-center`}>
                                <div>TOTAL</div>
                                <div>SALARY</div>
                            </th>
                            <th className={`${TH_BASE} text-center`}>NET PAYABLES</th>
                            <th className={`${TH_BASE} text-center`}>ADVANCE</th>
                            <th className={`${TH_BASE} text-center`}>PETTY BUYER</th>
                            <th className={`${TH_BASE} text-center border-r-0`}>NET SALARY</th>
                        </tr>
                    </thead>
                    <tbody>
                        {isLoading ? (
                            <tr>
                                <td colSpan={totalColSpan} className="py-12 text-center text-muted-foreground">
                                    <div className="inline-flex items-center gap-2">
                                        <Loader2 className="w-4 h-4 animate-spin" />
                                        Loading salary sheet...
                                    </div>
                                </td>
                            </tr>
                        ) : rows.length === 0 ? (
                            <tr>
                                <td colSpan={totalColSpan} className="py-12 text-center text-muted-foreground">
                                    {emptyMessage}
                                </td>
                            </tr>
                        ) : (
                            rows.map((row, idx) => {
                                const rowBg =
                                    idx % 2 === 0
                                        ? "bg-white dark:bg-card"
                                        : "bg-slate-50/80 dark:bg-muted/20";
                                return (
                                    <tr key={row.id} className={`${rowBg} hover:bg-blue-50/50 dark:hover:bg-muted/40 transition-colors`}>
                                        <td className={`border-b border-r border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-center w-12 sticky left-0 z-10 ${rowBg}`}>
                                            {row.sno}
                                        </td>
                                        <td className={`border-b border-r border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-medium text-left whitespace-nowrap sticky left-12 z-10 ${rowBg}`}>
                                            <div>{row.name}</div>
                                            {renderNameExtra?.(row)}
                                        </td>
                                        <td className="border-b border-r border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-left whitespace-nowrap">
                                            {row.department}
                                        </td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.baseSalary)}</td>
                                        {allowanceColumns.map((col) => (
                                            <td key={col.key} className={TD_NUM_BASE}>
                                                {formatSheetNumber(row.allowanceByKey[col.key] || 0, true)}
                                            </td>
                                        ))}
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.perDayAmount, false, 2)}</td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.numberOfLeaves, true, 2)}</td>
                                        <td className={TD_NUM_BASE}>
                                            <div>{formatSheetNumber(row.leavesDeduction)}</div>
                                            {renderLeavesDeductionExtra?.(row)}
                                        </td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.loanInstallment, true)}</td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.divideHours, true, 2)}</td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.overtimeHours, true, 2)}</td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.overtimeAmount, true, 2)}</td>
                                        {hasBonus && (
                                            <td className={TD_NUM_BASE}>{formatSheetNumber(row.bonusAmount, true)}</td>
                                        )}
                                        {hasLeaveEncashment && (
                                            <td className={TD_NUM_BASE}>
                                                {formatSheetNumber(row.leaveEncashmentAmount, true)}
                                            </td>
                                        )}
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.taxDeduction, true, 2)}</td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.totalSalary, false, 2)}</td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.netPayables)}</td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.advanceDeduction, true)}</td>
                                        <td className={TD_NUM_BASE}>{formatSheetNumber(row.pettyBuyer, true)}</td>
                                        <td className={`${TD_NUM_BASE} border-r-0 font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/30`}>
                                            {formatSheetNumber(row.finalNetSalary)}
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                    {rows.length > 0 && (
                        <tfoot>
                            <tr>
                                <td className="border-t-2 border-b-2 border-r border-slate-400 dark:border-slate-600 bg-[#d9e2f3] dark:bg-slate-800 px-2.5 py-2 sticky left-0 z-10" />
                                <td className="border-t-2 border-b-2 border-r border-slate-400 dark:border-slate-600 bg-[#d9e2f3] dark:bg-slate-800 px-2.5 py-2 text-left text-xs font-bold text-slate-900 dark:text-slate-100 sticky left-12 z-10">
                                    TOTAL
                                </td>
                                <td className="border-t-2 border-b-2 border-r border-slate-400 dark:border-slate-600 bg-[#d9e2f3] dark:bg-slate-800 px-2.5 py-2" />
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.baseSalary)}</td>
                                {allowanceColumns.map((col) => (
                                    <td key={col.key} className={TFOOT_NUM_BASE}>
                                        {formatSheetNumber(totals.allowanceTotalsByKey[col.key] || 0)}
                                    </td>
                                ))}
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.perDayAmount, false, 2)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.numberOfLeaves, false, 2)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.leavesDeduction)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.loanInstallment)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.divideHours, false, 2)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.overtimeHours, false, 2)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.overtimeAmount, false, 2)}</td>
                                {hasBonus && (
                                    <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.bonusAmount)}</td>
                                )}
                                {hasLeaveEncashment && (
                                    <td className={TFOOT_NUM_BASE}>
                                        {formatSheetNumber(totals.leaveEncashmentAmount)}
                                    </td>
                                )}
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.taxDeduction, false, 2)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.totalSalary, false, 2)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.netPayables)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.advanceDeduction)}</td>
                                <td className={TFOOT_NUM_BASE}>{formatSheetNumber(totals.pettyBuyer)}</td>
                                <td className={`${TFOOT_NUM_BASE} border-r-0 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300`}>
                                    {formatSheetNumber(totals.finalNetSalary)}
                                </td>
                            </tr>
                        </tfoot>
                    )}
                </table>
            </div>
        </div>
    );
}
