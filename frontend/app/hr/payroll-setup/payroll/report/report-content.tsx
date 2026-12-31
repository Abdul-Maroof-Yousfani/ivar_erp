"use client";

import { useState, useTransition, useMemo, useEffect, useCallback, useRef } from "react";
import { type PayrollReportRow } from "./columns";
import { buildSalarySheet, formatSheetNumber } from "./salary-sheet";
import { SalarySheetTable } from "./salary-sheet-table";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MonthYearPicker } from "@/components/ui/month-year-picker";
import {
    Printer,
    FileSpreadsheet,
    Search,
    Loader2,
    X,
    ChevronFirst,
    ChevronLeft,
    ChevronRight,
    ChevronLast,
} from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { getPayrollReport } from "@/lib/actions/payroll";
import { type AllowanceHead } from "@/lib/actions/allowance";
import { Department, SubDepartment, getSubDepartmentsByDepartment } from "@/lib/actions/department";
import { EmployeeSelect } from "@/components/employees/employee-select";
import { Autocomplete } from "@/components/ui/autocomplete";
import { useAuth } from "@/components/providers/auth-provider";
import { useRouter } from "next/navigation";
import { getApiBaseUrl } from "@/lib/utils";

interface ReportContentProps {
    initialDepartments: Department[];
    initialAllowanceHeads?: AllowanceHead[];
}

export function ReportContent({
    initialDepartments,
    initialAllowanceHeads = [],
}: ReportContentProps) {
    const { user, isAdmin, hasPermission } = useAuth();
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    const [isExporting, setIsExporting] = useState(false);
    const [data, setData] = useState<PayrollReportRow[]>([]);
    const [subDepartments, setSubDepartments] = useState<SubDepartment[]>([]);
    const [loadingSubDepartments, setLoadingSubDepartments] = useState(false);
    const [employeeSearch, setEmployeeSearch] = useState("");
    const [pageIndex, setPageIndex] = useState(0);
    const [pageSize, setPageSize] = useState<number>(25);

    // If user is not admin and doesn't have create permission, redirect or restrict view
    const canViewAll = isAdmin() || hasPermission("payroll.create");

    useEffect(() => {
        // Double protection: If user shouldn't be here, redirect them to Payslips
        if (user && !canViewAll) {
            router.push("/hr/payroll-setup/payroll/payslips");
        }
    }, [user, canViewAll, router]);

    const [filters, setFilters] = useState({
        departmentId: "all",
        subDepartmentId: "all",
        monthYear: format(new Date(), "yyyy-MM"),
        employeeId: "all",
    });

    const hasAutoLoadedRef = useRef(false);

    const handleDepartmentChange = async (val: string) => {
        setFilters(prev => ({ ...prev, departmentId: val, subDepartmentId: "all", employeeId: "all" }));
        if (val !== "all") {
            setLoadingSubDepartments(true);
            try {
                const result = await getSubDepartmentsByDepartment(val);
                if (result.status && result.data) {
                    setSubDepartments(result.data);
                }
            } catch (error) {
                console.error(error);
            } finally {
                setLoadingSubDepartments(false);
            }
        } else {
            setSubDepartments([]);
        }
    };

    const fetchReport = useCallback((silent = false) => {
        startTransition(async () => {
            if (!filters.monthYear) {
                if (!silent) toast.error("Please select a month/year");
                return;
            }

            // Enforce employee restriction in search
            const effectiveEmployeeId = !canViewAll && user?.employeeId ? user.employeeId : filters.employeeId;

            try {
                const [year, month] = filters.monthYear.split("-");
                const result = await getPayrollReport({
                    month,
                    year,
                    departmentId: filters.departmentId,
                    subDepartmentId: filters.subDepartmentId,
                    employeeId: effectiveEmployeeId,
                });

                if (result.status && result.data) {
                    // Double check data filtering on client side
                    const filteredData = !canViewAll && user?.employeeId
                        ? result.data.filter((row: PayrollReportRow) => row.employee?.id === user.employeeId || row.employeeId === user.employeeId)
                        : result.data;

                    setData(filteredData);
                    setPageIndex(0);

                    if (!silent) {
                        if (filteredData.length === 0) {
                            toast.info("No records found for the selected filters.");
                        } else {
                            toast.success(`Found ${filteredData.length} records`);
                        }
                    }
                } else {
                    console.error("Failed to fetch data:", result.message);
                    if (!silent) toast.error("Failed to fetch report data");
                    setData([]);
                }
            } catch (error) {
                console.error("Search error:", error);
                if (!silent) toast.error("Failed to fetch report data");
                setData([]);
            }
        });
    }, [filters, canViewAll, user]);

    useEffect(() => {
        if (user && canViewAll && !hasAutoLoadedRef.current) {
            hasAutoLoadedRef.current = true;
            fetchReport(true);
        }
    }, [user, canViewAll, fetchReport]);

    const handleSearch = () => fetchReport(false);

    const filteredRawData = useMemo(() => {
        const term = employeeSearch.trim().toLowerCase();
        if (!term) return data;
        return data.filter((row) => {
            const empName = (row.employee?.employeeName || "").toLowerCase();
            const empCode = (row.employee?.employeeId || "").toLowerCase();
            const deptName = (row.employee?.department?.name || "").toLowerCase();
            return empName.includes(term) || empCode.includes(term) || deptName.includes(term);
        });
    }, [data, employeeSearch]);

    const salarySheet = useMemo(
        () => buildSalarySheet(filteredRawData, filters.monthYear, initialAllowanceHeads),
        [filteredRawData, filters.monthYear, initialAllowanceHeads]
    );

    const totalCount = salarySheet.rows.length;
    const effectivePageSize = pageSize === -1 ? Math.max(totalCount, 1) : pageSize;
    const totalPages = Math.max(1, Math.ceil(totalCount / effectivePageSize));
    const safePageIndex = Math.min(pageIndex, totalPages - 1);

    const visibleRows = useMemo(() => {
        if (pageSize === -1) return salarySheet.rows;
        const start = safePageIndex * effectivePageSize;
        return salarySheet.rows.slice(start, start + effectivePageSize);
    }, [salarySheet.rows, pageSize, safePageIndex, effectivePageSize]);

    const handlePrint = () => {
        if (salarySheet.rows.length === 0) {
            toast.error("No data to print");
            return;
        }
        const printWindow = window.open("", "_blank");
        if (!printWindow) return;

        const { sheetTitle, allowanceColumns, hasBonus, hasLeaveEncashment, rows, totals } =
            salarySheet;

        const printContent = `
      <html>
        <head>
          <title>${sheetTitle}</title>
          <style>
            body { font-family: Arial, sans-serif; font-size: 9px; margin: 12px; color: #0f172a; }
            .title-banner {
              background-color: #1e3a5f;
              color: #ffffff;
              font-size: 13px;
              font-weight: bold;
              padding: 8px 12px;
              border: 1px solid #1e3a5f;
              margin-bottom: 6px;
            }
            table { width: 100%; border-collapse: collapse; }
            th, td { border: 1px solid #94a3b8; padding: 4px 5px; font-size: 8.5px; }
            th {
              background-color: #d9e2f3;
              color: #0f172a;
              font-weight: bold;
              text-align: center;
              vertical-align: middle;
              line-height: 1.2;
              text-transform: uppercase;
            }
            th.text-left, td.text-left { text-align: left; }
            td.text-center { text-align: center; }
            td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
            tbody tr:nth-child(even) { background-color: #f8fafc; }
            td.final-net { background-color: #f0fdf4; color: #166534; font-weight: bold; }
            tfoot td {
              background-color: #d9e2f3;
              font-weight: bold;
              border-top: 2px solid #475569;
              border-bottom: 3px double #0f172a;
            }
            tfoot td.final-net { background-color: #dcfce7; color: #166534; }
            @media print {
              body { margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
              @page { size: landscape; margin: 6mm; }
            }
          </style>
        </head>
        <body>
          <div class="title-banner">${sheetTitle}</div>
          <table>
            <thead>
              <tr>
                <th>S.no</th>
                <th class="text-left">Name</th>
                <th class="text-left">DEPARTMENT</th>
                <th>NET SALARY</th>
                ${allowanceColumns.map((c) => `<th>${c.label.toUpperCase()}</th>`).join("")}
                <th>Per Day Amount</th>
                <th>Number<br/>Of Leaves</th>
                <th>Leaves Deduction</th>
                <th>Loan Installment</th>
                <th>DIVIDE<br/>HOURS</th>
                <th>Overtime<br/>hours</th>
                <th>Overtime<br/>Amount</th>
                ${hasBonus ? "<th>BONUS</th>" : ""}
                ${hasLeaveEncashment ? "<th>LEAVE<br/>ENCASHMENT</th>" : ""}
                <th>TAX</th>
                <th>TOTAL<br/>SALARY</th>
                <th>NET PAYABLES</th>
                <th>ADVANCE</th>
                <th>PETTY BUYER</th>
                <th>NET SALARY</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                  .map(
                      (r) => `
                <tr>
                  <td class="text-center">${r.sno}</td>
                  <td class="text-left"><b>${r.name}</b></td>
                  <td class="text-left">${r.department}</td>
                  <td class="num">${formatSheetNumber(r.baseSalary)}</td>
                  ${allowanceColumns
                      .map((c) => `<td class="num">${formatSheetNumber(r.allowanceByKey[c.key] || 0, true)}</td>`)
                      .join("")}
                  <td class="num">${formatSheetNumber(r.perDayAmount, false, 2)}</td>
                  <td class="num">${formatSheetNumber(r.numberOfLeaves, true, 2)}</td>
                  <td class="num">${formatSheetNumber(r.leavesDeduction)}</td>
                  <td class="num">${formatSheetNumber(r.loanInstallment, true)}</td>
                  <td class="num">${formatSheetNumber(r.divideHours, true, 2)}</td>
                  <td class="num">${formatSheetNumber(r.overtimeHours, true, 2)}</td>
                  <td class="num">${formatSheetNumber(r.overtimeAmount, true, 2)}</td>
                  ${hasBonus ? `<td class="num">${formatSheetNumber(r.bonusAmount, true)}</td>` : ""}
                  ${hasLeaveEncashment ? `<td class="num">${formatSheetNumber(r.leaveEncashmentAmount, true)}</td>` : ""}
                  <td class="num">${formatSheetNumber(r.taxDeduction, true, 2)}</td>
                  <td class="num">${formatSheetNumber(r.totalSalary, false, 2)}</td>
                  <td class="num">${formatSheetNumber(r.netPayables)}</td>
                  <td class="num">${formatSheetNumber(r.advanceDeduction, true)}</td>
                  <td class="num">${formatSheetNumber(r.pettyBuyer, true)}</td>
                  <td class="num final-net">${formatSheetNumber(r.finalNetSalary)}</td>
                </tr>`
                  )
                  .join("")}
            </tbody>
            <tfoot>
              <tr>
                <td></td>
                <td class="text-left">TOTAL</td>
                <td></td>
                <td class="num">${formatSheetNumber(totals.baseSalary)}</td>
                ${allowanceColumns
                    .map((c) => `<td class="num">${formatSheetNumber(totals.allowanceTotalsByKey[c.key] || 0)}</td>`)
                    .join("")}
                <td class="num">${formatSheetNumber(totals.perDayAmount, false, 2)}</td>
                <td class="num">${formatSheetNumber(totals.numberOfLeaves, false, 2)}</td>
                <td class="num">${formatSheetNumber(totals.leavesDeduction)}</td>
                <td class="num">${formatSheetNumber(totals.loanInstallment)}</td>
                <td class="num">${formatSheetNumber(totals.divideHours, false, 2)}</td>
                <td class="num">${formatSheetNumber(totals.overtimeHours, false, 2)}</td>
                <td class="num">${formatSheetNumber(totals.overtimeAmount, false, 2)}</td>
                ${hasBonus ? `<td class="num">${formatSheetNumber(totals.bonusAmount)}</td>` : ""}
                ${hasLeaveEncashment ? `<td class="num">${formatSheetNumber(totals.leaveEncashmentAmount)}</td>` : ""}
                <td class="num">${formatSheetNumber(totals.taxDeduction, false, 2)}</td>
                <td class="num">${formatSheetNumber(totals.totalSalary, false, 2)}</td>
                <td class="num">${formatSheetNumber(totals.netPayables)}</td>
                <td class="num">${formatSheetNumber(totals.advanceDeduction)}</td>
                <td class="num">${formatSheetNumber(totals.pettyBuyer)}</td>
                <td class="num final-net">${formatSheetNumber(totals.finalNetSalary)}</td>
              </tr>
            </tfoot>
          </table>
        </body>
      </html>
    `;
        printWindow.document.write(printContent);
        printWindow.document.close();
        printWindow.print();
    };

    const handleExportExcel = async () => {
        if (data.length === 0) {
            toast.error("No data to export");
            return;
        }

        if (!filters.monthYear) {
            toast.error("Please select a month/year");
            return;
        }

        setIsExporting(true);
        try {
            const [year, month] = filters.monthYear.split("-");
            const effectiveEmployeeId = !canViewAll && user?.employeeId ? user.employeeId : filters.employeeId;

            const queryParams = new URLSearchParams();
            if (month) queryParams.append("month", month);
            if (year) queryParams.append("year", year);
            if (filters.departmentId && filters.departmentId !== "all") {
                queryParams.append("departmentId", filters.departmentId);
            }
            if (filters.subDepartmentId && filters.subDepartmentId !== "all") {
                queryParams.append("subDepartmentId", filters.subDepartmentId);
            }
            if (effectiveEmployeeId && effectiveEmployeeId !== "all") {
                queryParams.append("employeeId", effectiveEmployeeId);
            }
            if (employeeSearch.trim()) {
                queryParams.append("search", employeeSearch.trim());
            }

            const baseClean = getApiBaseUrl().replace(/\/+$/, "");
            const exportUrl = baseClean.endsWith("/api")
                ? `${baseClean}/payroll/report/export?${queryParams.toString()}`
                : `${baseClean}/api/payroll/report/export?${queryParams.toString()}`;

            const response = await fetch(exportUrl, {
                method: "GET",
                credentials: "include",
            });

            if (!response.ok) {
                const errData = await response.json().catch(() => ({}));
                throw new Error(errData?.message || "Failed to export Excel salary sheet");
            }

            const blob = await response.blob();
            const disposition = response.headers.get("content-disposition") || "";
            const filenameMatch = disposition.match(/filename="?([^"]+)"?/i);
            const fallbackName = `salary-sheet-${salarySheet.monthAbbr}-${salarySheet.shortYear}.xlsx`;
            const fileName = filenameMatch?.[1] || fallbackName;

            const objectUrl = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = objectUrl;
            link.download = fileName;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(objectUrl);

            toast.success(`Exported ${filteredRawData.length} records to Excel`);
        } catch (error: unknown) {
            console.error("Export Excel error:", error);
            const message = error instanceof Error ? error.message : "Failed to export Excel salary sheet";
            toast.error(message);
        } finally {
            setIsExporting(false);
        }
    };

    const { sheetTitle, allowanceColumns, hasBonus, hasLeaveEncashment, totals } = salarySheet;

    return (
        <div className="space-y-6">
            <Card>
                <CardHeader>
                    <CardTitle>View Payroll Report</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-4">
                        {canViewAll && (
                            <>
                                <div className="space-y-2">
                                    <Label>Department</Label>
                                    <Autocomplete
                                        options={initialDepartments.map(d => ({ value: d.id, label: d.name }))}
                                        value={filters.departmentId}
                                        onValueChange={handleDepartmentChange}
                                        placeholder="All Departments"
                                        searchPlaceholder="Search department..."
                                    />
                                </div>

                                <div className="space-y-2">
                                    <Label>Sub Department</Label>
                                    <Autocomplete
                                        options={subDepartments.map(d => ({ value: d.id, label: d.name }))}
                                        value={filters.subDepartmentId}
                                        onValueChange={(val) => setFilters(p => ({ ...p, subDepartmentId: val || "all", employeeId: "all" }))}
                                        disabled={filters.departmentId === "all" || loadingSubDepartments}
                                        placeholder="All Sub Departments"
                                        searchPlaceholder="Search sub department..."
                                        isLoading={loadingSubDepartments}
                                    />
                                </div>

                                <div className="space-y-2">
                                    <Label>Employee</Label>
                                    <EmployeeSelect
                                        value={filters.employeeId}
                                        onValueChange={(val) => setFilters(p => ({ ...p, employeeId: val || "all" }))}
                                        departmentId={filters.departmentId}
                                        subDepartmentId={filters.subDepartmentId}
                                        includeAllOption
                                        selectedLabel={filters.employeeId === "all" ? "All Employees" : undefined}
                                        placeholder="All Employees"
                                        searchPlaceholder="Search employee..."
                                    />
                                </div>
                            </>
                        )}

                        <div className="space-y-2">
                            <Label>Month/Year</Label>
                            <MonthYearPicker
                                value={filters.monthYear}
                                onChange={(val) => setFilters(p => ({ ...p, monthYear: val as string }))}
                                multiple={false}
                                placeholder="Select month and year"
                            />
                        </div>

                        <div className="flex items-end gap-2">
                            <Button onClick={handleSearch} disabled={isPending} className="w-full">
                                {isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Search className="w-4 h-4 mr-2" />}
                                Search
                            </Button>
                        </div>
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
                        <div className="relative w-full sm:w-72">
                            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                            <Input
                                value={employeeSearch}
                                onChange={(e) => {
                                    setEmployeeSearch(e.target.value);
                                    setPageIndex(0);
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter" && data.length === 0) {
                                        e.preventDefault();
                                        fetchReport(false);
                                    }
                                }}
                                placeholder="Search by Employee Name..."
                                className="pl-9 pr-8 h-9"
                            />
                            {employeeSearch && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setEmployeeSearch("");
                                        setPageIndex(0);
                                    }}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                    aria-label="Clear employee search"
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            )}
                        </div>

                        <div className="flex items-center justify-end gap-2">
                            <Button variant="outline" size="sm" onClick={handlePrint} disabled={salarySheet.rows.length === 0}>
                                <Printer className="w-4 h-4 mr-2" /> Print
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={handleExportExcel}
                                disabled={isExporting || data.length === 0}
                                className="border-emerald-600/30 text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/30"
                            >
                                {isExporting ? (
                                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                ) : (
                                    <FileSpreadsheet className="w-4 h-4 mr-2" />
                                )}
                                {isExporting ? "Exporting..." : "Export Excel"}
                            </Button>
                        </div>
                    </div>

                    {/* Excel Salary Sheet Table View */}
                    <SalarySheetTable
                        sheetTitle={sheetTitle}
                        totalCount={totalCount}
                        allowanceColumns={allowanceColumns}
                        hasBonus={hasBonus}
                        hasLeaveEncashment={hasLeaveEncashment}
                        rows={visibleRows}
                        totals={totals}
                        isLoading={isPending}
                        emptyMessage={
                            data.length === 0
                                ? "Select Month/Year and click Search to view the Salary Sheet."
                                : "No employees match your search."
                        }
                    />

                    {/* Pagination Bar */}
                    {totalCount > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                            <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                <span>Rows per page</span>
                                <Select
                                    value={String(pageSize)}
                                    onValueChange={(val) => {
                                        setPageSize(Number(val));
                                        setPageIndex(0);
                                    }}
                                >
                                    <SelectTrigger className="w-20 h-8">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="25">25</SelectItem>
                                        <SelectItem value="50">50</SelectItem>
                                        <SelectItem value="100">100</SelectItem>
                                        <SelectItem value="-1">All</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>

                            <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                <span>
                                    {safePageIndex * effectivePageSize + 1}-
                                    {Math.min((safePageIndex + 1) * effectivePageSize, totalCount)} of {totalCount}
                                </span>
                                <div className="flex items-center gap-1">
                                    <Button
                                        variant="outline"
                                        size="icon"
                                        className="h-8 w-8"
                                        onClick={() => setPageIndex(0)}
                                        disabled={safePageIndex === 0}
                                    >
                                        <ChevronFirst className="w-4 h-4" />
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="icon"
                                        className="h-8 w-8"
                                        onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                                        disabled={safePageIndex === 0}
                                    >
                                        <ChevronLeft className="w-4 h-4" />
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="icon"
                                        className="h-8 w-8"
                                        onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
                                        disabled={safePageIndex >= totalPages - 1}
                                    >
                                        <ChevronRight className="w-4 h-4" />
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="icon"
                                        className="h-8 w-8"
                                        onClick={() => setPageIndex(totalPages - 1)}
                                        disabled={safePageIndex >= totalPages - 1}
                                    >
                                        <ChevronLast className="w-4 h-4" />
                                    </Button>
                                </div>
                            </div>
                        </div>
                    )}

                    {salarySheet.rows.length > 0 && (
                        <div className="mt-4 p-4 bg-muted/40 border rounded-md grid grid-cols-2 md:grid-cols-4 gap-4">
                            <div>
                                <p className="text-sm text-muted-foreground">Total Base Salary</p>
                                <p className="text-xl font-bold tabular-nums">
                                    {formatSheetNumber(totals.baseSalary)}
                                </p>
                            </div>
                            <div>
                                <p className="text-sm text-muted-foreground">Total Salary</p>
                                <p className="text-xl font-bold tabular-nums">
                                    {formatSheetNumber(totals.totalSalary, false, 2)}
                                </p>
                            </div>
                            <div>
                                <p className="text-sm text-muted-foreground">Total Deductions</p>
                                <p className="text-xl font-bold text-destructive tabular-nums">
                                    {formatSheetNumber(totals.totalDeductions, false, 2)}
                                </p>
                            </div>
                            <div>
                                <p className="text-sm text-muted-foreground">Total Net Salary</p>
                                <p className="text-xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                                    {formatSheetNumber(totals.finalNetSalary)}
                                </p>
                            </div>
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
