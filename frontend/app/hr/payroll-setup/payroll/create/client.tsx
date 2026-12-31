"use client";

import { useState, useEffect, useTransition, useMemo, addTransitionType } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { MonthYearPicker } from "@/components/ui/month-year-picker";
import { MultiSelect } from "@/components/ui/multi-select";
import { toast } from "sonner";
import { Loader2, Play, CheckCircle, Undo, Search } from "lucide-react";
import {
    getSubDepartmentsByDepartment,
    type Department,
    type SubDepartment,
} from "@/lib/actions/department";
import { type AllowanceHead } from "@/lib/actions/allowance";
import { previewPayroll, confirmPayroll } from "@/lib/actions/payroll";
import { getAllEmployeesForDropdown, type EmployeeDropdownOption } from "@/lib/actions/employee";
import { useEmployeeDropdown } from "@/hooks/use-employee-dropdown";
import { type BreakupAmountItem } from "../report/columns";
import { buildSalarySheet, formatSheetNumber, type SalarySheetInputRow } from "../report/salary-sheet";
import { SalarySheetTable } from "../report/salary-sheet-table";

interface PreviewPayrollRow extends SalarySheetInputRow {
    basicSalary: number;
    totalAllowances: number;
    totalDeductions: number;
    attendanceDeduction: number;
    loanDeduction: number;
    loanDisbursement?: number;
    advanceSalaryDisbursement?: number;
    advanceSalaryDeduction: number;
    leaveEncashmentAmount?: number;
    providentFundDeduction: number;
    taxDeduction: number;
    overtimeAmount: number;
    bonusAmount: number;
    grossSalary: number;
    netSalary: number;
}

interface GeneratePayrollClientProps {
    initialDepartments: Department[];
    initialAllowanceHeads?: AllowanceHead[];
    initialEmployees?: EmployeeDropdownOption[];
    currentUserId: string;
}

export function GeneratePayrollClient({
    initialDepartments,
    initialAllowanceHeads = [],
    currentUserId,
}: GeneratePayrollClientProps) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    const [departments] = useState<Department[]>(initialDepartments);
    // ...
    const [subDepartments, setSubDepartments] = useState<SubDepartment[]>([]);
    const [loadingSubDepartments, setLoadingSubDepartments] = useState(false);
    const [step, setStep] = useState<"select" | "preview">("select");
    const [previewData, setPreviewData] = useState<PreviewPayrollRow[]>([]);
    const [searchQuery, setSearchQuery] = useState("");
    const [sandwichDeductionEnabled, setSandwichDeductionEnabled] = useState<Record<string, boolean>>({});


    const [formData, setFormData] = useState({
        department: "all",
        subDepartment: "all",
        monthYear: new Date().toISOString().split('T')[0],
    });

    const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>([]);

    const { totalCount, isInitialLoading, selectAllEmployees, multiSelectProps } = useEmployeeDropdown({
        departmentId: formData.department,
        subDepartmentId: formData.subDepartment,
        selectedIds: selectedEmployeeIds,
    });

    // Fetch sub-departments when department changes
    useEffect(() => {
        const fetchSubDepartments = async () => {
            if (formData.department && formData.department !== "all") {
                setLoadingSubDepartments(true);
                try {
                    const result = await getSubDepartmentsByDepartment(formData.department);
                    if (result.status && result.data) {
                        setSubDepartments(result.data);
                    } else {
                        setSubDepartments([]);
                    }
                } catch (error) {
                    console.error("Failed to fetch sub-departments:", error);
                    setSubDepartments([]);
                } finally {
                    setLoadingSubDepartments(false);
                }
            } else {
                setSubDepartments([]);
                setFormData((prev) => ({ ...prev, subDepartment: "all" }));
            }
        };

        fetchSubDepartments();
    }, [formData.department]);

    // Filter employees count is handled server-side via useEmployeeDropdown

    const handleEmployeeSelectionChange = (selectedIds: string[]) => {
        setSelectedEmployeeIds(selectedIds);
    };

    const handleSelectAllEmployees = async () => {
        const { ids } = await selectAllEmployees();
        handleEmployeeSelectionChange(ids);
    };

    const handlePreview = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!formData.monthYear) {
            toast.error("Please select month and year");
            return;
        }

        let idsPayload: string[] | undefined = undefined;
        if (selectedEmployeeIds.length > 0) {
            idsPayload = selectedEmployeeIds;
        } else if (formData.department !== 'all') {
            const allEmployeesResult = await getAllEmployeesForDropdown({
                departmentId: formData.department !== "all" ? formData.department : undefined,
                subDepartmentId: formData.subDepartment !== "all" ? formData.subDepartment : undefined,
            });
            idsPayload = allEmployeesResult.data?.map((e) => e.id) ?? [];
            if (idsPayload.length === 0) {
                toast.error("No employees found in selected department");
                return;
            }
        }

        startTransition(async () => {
            try {
                const [year, month] = formData.monthYear.split("-");
                const result = await previewPayroll({
                    month,
                    year,
                    employeeIds: idsPayload
                });

                if (result.status) {
                    const rows = (result.data || []) as PreviewPayrollRow[];
                    const initialSandwich: Record<string, boolean> = {};
                    rows.forEach((row) => {
                        initialSandwich[row.employeeId] = true;
                    });
                    setSandwichDeductionEnabled(initialSandwich);
                    setPreviewData(rows);
                    setStep("preview");
                    toast.success("Payroll preview generated. Please review and confirm.");
                } else {
                    toast.error(result.message);
                }
            } catch (error) {
                console.error("Error:", error);
                toast.error("Failed to generate preview");
            }
        });
    };

    const handleSandwichToggle = (index: number, enabled: boolean) => {
        const updatedData = [...previewData];
        const row = updatedData[index];

        if (row.attendanceBreakup?.sandwichAbsent) {
            const sandwichAmount = enabled ? Number(row.attendanceBreakup.sandwichAbsent.amount || 0) : 0;
            const regularAmount = Number(row.attendanceBreakup.absent?.amount || 0);
            const lateAmount = Number(row.attendanceBreakup.late?.amount || 0);
            const halfDayAmount = Number(row.attendanceBreakup.halfDay?.amount || 0);
            const shortDayAmount = Number(row.attendanceBreakup.shortDay?.amount || 0);
            const shortHoursAmount = Number(row.attendanceBreakup.shortHours?.amount || 0);

            // Attendance deduction is handled in handleSandwichToggle
            row.attendanceDeduction = regularAmount + sandwichAmount + lateAmount + halfDayAmount + shortDayAmount + shortHoursAmount;

            // Recalculate gross salary
            const salaryBreakupTotal = row.salaryBreakup && row.salaryBreakup.length > 0
                ? row.salaryBreakup.reduce((sum: number, component: BreakupAmountItem) => sum + Number(component.amount || 0), 0)
                : (row.basicSalary || 0);
            row.grossSalary =
                salaryBreakupTotal -
                row.attendanceDeduction +
                row.totalAllowances +
                row.overtimeAmount +
                row.bonusAmount +
                Number(row.leaveEncashmentAmount || 0);

            // Recalculate net salary (attendance is excluded from totalDed)
            const totalDed = 
                row.totalDeductions + 
                row.taxDeduction + 
                row.loanDeduction + 
                row.advanceSalaryDeduction + 
                row.providentFundDeduction;
            
            row.netSalary =
                row.grossSalary -
                totalDed +
                Number(row.loanDisbursement || 0) +
                Number(row.advanceSalaryDisbursement || 0);
            
            setPreviewData(updatedData);
        }
    };

    const handleConfirm = async () => {
        startTransition(async () => {
            try {
                const [year, month] = formData.monthYear.split("-");
                
                // Add sandwich deduction info to each detail
                const detailsWithSandwich = previewData.map(row => ({
                    ...row,
                    applySandwichDeduction: sandwichDeductionEnabled[row.employeeId] ?? true,
                }));
                
                const result = await confirmPayroll({
                    month,
                    year,
                    generatedBy: currentUserId,
                    details: detailsWithSandwich
                });

                if (result.status) {
                    toast.success(result.message);
                    startTransition(() => {
                        addTransitionType("nav-forward");
                        router.push("/hr/payroll-setup/payroll/report");
                    });
                } else {
                    toast.error(result.message);
                }
            } catch (error) {
                console.error(error);
                toast.error("Failed to confirm payroll");
            }
        });
    };

    const filteredPreviewData = useMemo(() => {
        if (!searchQuery.trim()) return previewData;
        const query = searchQuery.trim().toLowerCase();
        return previewData.filter(
            (row) =>
                row.employeeName?.toLowerCase().includes(query) ||
                row.employeeCode?.toLowerCase().includes(query) ||
                (typeof row.employee?.department === "string"
                    ? row.employee.department
                    : row.employee?.department?.name || ""
                )
                    .toLowerCase()
                    .includes(query)
        );
    }, [previewData, searchQuery]);

    const previewSalarySheet = useMemo(
        () =>
            buildSalarySheet(
                filteredPreviewData as SalarySheetInputRow[],
                formData.monthYear,
                initialAllowanceHeads
            ),
        [filteredPreviewData, formData.monthYear, initialAllowanceHeads]
    );

    return (
        <div className={step === "preview" ? "w-full mx-auto pb-10" : "max-w-6xl mx-auto pb-10"}>
            {step === "select" ? (
                <form onSubmit={handlePreview} className="space-y-6">
                    <Card className="border-0 shadow-lg bg-card">
                        <CardHeader className="pb-4">
                            <CardTitle className="text-2xl font-bold">Generate Payroll</CardTitle>
                            <CardDescription className="text-base">
                                Select month and employees to process
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-6">

                            {/* Month-Year */}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="space-y-2">
                                    <Label htmlFor="monthYear">
                                        Month-Year <span className="text-destructive">*</span>
                                    </Label>
                                    <MonthYearPicker
                                        value={formData.monthYear}
                                        onChange={(value) => {
                                            const actualValue = Array.isArray(value) ? (value[0] ?? "") : value;
                                            setFormData((prev) => ({ ...prev, monthYear: actualValue }));
                                        }}
                                        disabled={isPending}
                                        placeholder="Select month and year"
                                    />
                                </div>
                            </div>

                            <div className="border-t pt-4"></div>

                            {/* Filters */}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                {/* Department */}
                                <div className="space-y-2">
                                    <Label htmlFor="department">Filter by Department</Label>
                                    <Select
                                        value={formData.department}
                                        onValueChange={(val) => setFormData(prev => ({ ...prev, department: val, subDepartment: 'all' }))}
                                        disabled={isPending}
                                    >
                                        <SelectTrigger id="department">
                                            <SelectValue placeholder="Select Department" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All Departments</SelectItem>
                                            {departments.map((dept) => (
                                                <SelectItem key={dept.id} value={dept.id}>
                                                    {dept.name}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>

                                {/* Sub Department */}
                                <div className="space-y-2">
                                    <Label htmlFor="subDepartment">Filter by Sub Department</Label>
                                    <Select
                                        value={formData.subDepartment === "all" ? undefined : formData.subDepartment}
                                        onValueChange={(val) => setFormData(prev => ({ ...prev, subDepartment: val }))}
                                        disabled={isPending || formData.department === "all" || loadingSubDepartments}
                                    >
                                        <SelectTrigger id="subDepartment">
                                            <SelectValue placeholder="Select Sub Department" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All Sub Departments</SelectItem>
                                            {subDepartments.map((subDept) => (
                                                <SelectItem key={subDept.id} value={subDept.id}>
                                                    {subDept.name}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                            </div>

                            {/* Employee Multi-Select */}
                            <div className="space-y-2">
                                <Label htmlFor="employee">
                                    Select Employees (Optional)
                                </Label>
                                {isInitialLoading ? (
                                    <div className="h-10 bg-muted rounded-md animate-pulse" />
                                ) : (
                                    <MultiSelect
                                        options={multiSelectProps.options}
                                        value={selectedEmployeeIds}
                                        onValueChange={handleEmployeeSelectionChange}
                                        onSearch={multiSelectProps.onSearch}
                                        onLoadMore={multiSelectProps.onLoadMore}
                                        hasMore={multiSelectProps.hasMore}
                                        isLoading={multiSelectProps.isLoading}
                                        onSelectAll={handleSelectAllEmployees}
                                        totalCount={multiSelectProps.totalCount}
                                        isSelectingAll={multiSelectProps.isSelectingAll}
                                        placeholder="Select specific employees..."
                                        searchPlaceholder="Search by name or employee ID..."
                                        emptyMessage={multiSelectProps.isLoading ? "Loading employees..." : "No employees found"}
                                        disabled={isPending}
                                        showSelectAll={true}
                                    />
                                )}
                                <p className="text-sm text-muted-foreground">
                                    {selectedEmployeeIds.length > 0
                                        ? `${selectedEmployeeIds.length} employees selected`
                                        : `All ${totalCount} employees in filter`}
                                </p>
                            </div>

                            {/* Submit Button */}
                            <div className="flex justify-end pt-4 border-t">
                                <Button type="submit" disabled={isPending} size="lg">
                                    {isPending ? (
                                        <>
                                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                                            Calculating...
                                        </>
                                    ) : (
                                        <>
                                            <Play className="h-4 w-4 mr-2" />
                                            Preview Payroll
                                        </>
                                    )}
                                </Button>
                            </div>
                        </CardContent>
                    </Card>
                </form>
            ) : (
                <Card className="border-0 shadow-lg bg-card animate-in fade-in zoom-in-95 duration-300">
                    <CardHeader className="sticky top-24 z-20 bg-card flex flex-row items-center justify-between pb-4 border-b shadow-sm">
                        <div>
                            <CardTitle className="text-2xl font-bold">Preview Payroll</CardTitle>
                            <CardDescription>Review and edit payroll details before confirming.</CardDescription>
                        </div>
                        <div className="flex space-x-2">
                            <div className="relative w-64 mr-2">
                                <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                                <Input
                                    placeholder="Search employee by name or code..."
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    className="pl-8"
                                />
                            </div>
                            <Button variant="outline" onClick={() => setStep("select")} disabled={isPending}>
                                <Undo className="h-4 w-4 mr-2" />
                                Back
                            </Button>
                            <Button onClick={handleConfirm} disabled={isPending}>
                                {isPending ? (
                                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                                ) : (
                                    <CheckCircle className="h-4 w-4 mr-2" />
                                )}
                                Confirm Payroll
                            </Button>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-4 pt-4">
                        <SalarySheetTable
                            sheetTitle={previewSalarySheet.sheetTitle}
                            totalCount={previewSalarySheet.rows.length}
                            allowanceColumns={previewSalarySheet.allowanceColumns}
                            hasBonus={previewSalarySheet.hasBonus}
                            hasLeaveEncashment={previewSalarySheet.hasLeaveEncashment}
                            rows={previewSalarySheet.rows}
                            totals={previewSalarySheet.totals}
                            emptyMessage="No employees match your search."
                            renderNameExtra={(sheetRow) =>
                                sheetRow.raw.hasZeroAttendance ? (
                                    <div className="mt-1 px-1.5 py-0.5 bg-red-50 border border-red-200 rounded text-[10px] text-red-700 font-semibold whitespace-normal">
                                        {sheetRow.raw.zeroAttendanceMessage || "No attendance record found"}
                                    </div>
                                ) : null
                            }
                            renderLeavesDeductionExtra={(sheetRow) => {
                                const sandwichCount = Number(
                                    sheetRow.raw.attendanceBreakup?.sandwichAbsent?.count || 0
                                );
                                if (sandwichCount <= 0) return null;
                                const previewIndex = previewData.findIndex(
                                    (p) => p.employeeId === sheetRow.raw.employeeId
                                );
                                if (previewIndex === -1) return null;
                                const isEnabled =
                                    sandwichDeductionEnabled[sheetRow.raw.employeeId] ?? true;
                                return (
                                    <label
                                        htmlFor={`sandwich-${sheetRow.raw.employeeId}`}
                                        className="mt-1 flex items-center justify-end gap-1.5 text-[10px] font-medium text-amber-700 cursor-pointer"
                                    >
                                        <input
                                            type="checkbox"
                                            id={`sandwich-${sheetRow.raw.employeeId}`}
                                            checked={isEnabled}
                                            onChange={(e) => {
                                                const checked = e.target.checked;
                                                setSandwichDeductionEnabled((prev) => ({
                                                    ...prev,
                                                    [sheetRow.raw.employeeId]: checked,
                                                }));
                                                handleSandwichToggle(previewIndex, checked);
                                            }}
                                            className="w-3 h-3 cursor-pointer"
                                        />
                                        <span>Sandwich ({sandwichCount}d)</span>
                                    </label>
                                );
                            }}
                        />

                        {previewSalarySheet.rows.length > 0 && (
                            <div className="mt-4 p-4 bg-muted/40 border rounded-md grid grid-cols-2 md:grid-cols-4 gap-4">
                                <div>
                                    <p className="text-sm text-muted-foreground">Total Base Salary</p>
                                    <p className="text-xl font-bold tabular-nums">
                                        {formatSheetNumber(previewSalarySheet.totals.baseSalary)}
                                    </p>
                                </div>
                                <div>
                                    <p className="text-sm text-muted-foreground">Total Salary</p>
                                    <p className="text-xl font-bold tabular-nums">
                                        {formatSheetNumber(previewSalarySheet.totals.totalSalary, false, 2)}
                                    </p>
                                </div>
                                <div>
                                    <p className="text-sm text-muted-foreground">Total Deductions</p>
                                    <p className="text-xl font-bold text-destructive tabular-nums">
                                        {formatSheetNumber(previewSalarySheet.totals.totalDeductions, false, 2)}
                                    </p>
                                </div>
                                <div>
                                    <p className="text-sm text-muted-foreground">Total Payout</p>
                                    <p className="text-xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                                        {formatSheetNumber(previewSalarySheet.totals.finalNetSalary)}
                                    </p>
                                </div>
                            </div>
                        )}
                    </CardContent>
                </Card>
            )}
        </div>
    );
}
