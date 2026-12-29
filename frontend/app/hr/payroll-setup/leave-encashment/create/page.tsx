"use client";

import { useState, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Autocomplete } from "@/components/ui/autocomplete";
import { DatePicker } from "@/components/ui/date-picker";
import {
  Search,
  ArrowLeft,
  Plus,
  Minus,
  Trash2,
  Upload,
} from "lucide-react";
import Link from "next/link";
import {
  getAllEmployeesForDropdown,
  getEmployeeById,
  type EmployeeDropdownOption,
} from "@/lib/actions/employee";
import {
  getDepartments,
  getSubDepartmentsByDepartment,
  type Department,
  type SubDepartment,
} from "@/lib/actions/department";
import { createLeaveEncashment } from "@/lib/actions/leave-encashment";
import {
  getEmployeeLeaveBalance,
  type LeaveBalance,
} from "@/lib/actions/leave-application";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MultiSelect } from "@/components/ui/multi-select";
import {
  LeaveEncashmentImportModal,
  type ImportedLeaveEncashmentItem,
} from "./leave-encashment-import-modal";
import { toast } from "sonner";
import { format } from "date-fns";
import DataTable, { HighlightText } from "@/components/common/data-table";
import type { ColumnDef } from "@tanstack/react-table";
import { useAuth } from "@/components/providers/auth-provider";

interface LeaveEncashmentResult {
  id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  country?: string;
  province?: string;
  city?: string;
  area?: string;
  station?: string;
  department?: string;
  subDepartment?: string;
  designation?: string;
  encashmentDate: string;
  paymentMonthYear?: string;
  leaveTypeId: string;
  leaveBalances: LeaveBalance[];
  availableLeaves: number;
  employeeNote: string;
  encashmentDays: number;
  gross: number;
  annual: number;
  perDay: number;
  totalEncashment: number;
}

interface LeaveEncashmentRow extends LeaveEncashmentResult {
  sNo: number;
}

export default function CreateLeaveEncashmentPage() {
  const router = useRouter();
  const { user, hasPermission } = useAuth();
  const [loading, setLoading] = useState(true);
  const [loadingSubDepartments, setLoadingSubDepartments] = useState(false);
  const [employees, setEmployees] = useState<EmployeeDropdownOption[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [subDepartments, setSubDepartments] = useState<SubDepartment[]>([]);
  const [searchResults, setSearchResults] = useState<LeaveEncashmentResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);

  // Check if user has permission to create leave encashment
  const hasCreatePermission = hasPermission("hr.leave-encashment.create");
  const isRestrictedToOwnEmployee = Boolean(
    !hasCreatePermission && user?.employee?.id
  );

  const loginId = user?.employeeId || user?.employee?.id || "";

  const [filters, setFilters] = useState({
    departmentId: "",
    subDepartmentId: "",
    encashmentDate: "",
  });
  const [userSelectedEmployeeIds, setUserSelectedEmployeeIds] = useState<string[]>([]);

  const selectedEmployeeIds = useMemo(() => {
    if (isRestrictedToOwnEmployee && loginId) {
      return [loginId];
    }
    return userSelectedEmployeeIds;
  }, [isRestrictedToOwnEmployee, loginId, userSelectedEmployeeIds]);

  // Fetch departments on mount
  useEffect(() => {
    const fetchData = async () => {
      setLoading(true);
      try {
        const deptResult = await getDepartments();
        if (deptResult.status && deptResult.data) {
          setDepartments(deptResult.data);
        }
      } catch (error) {
        console.error("Failed to fetch data:", error);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  // Fetch employees on mount
  useEffect(() => {
    const fetchEmployees = async () => {
      try {
        const result = await getAllEmployeesForDropdown();
        if (result.status && result.data) {
          setEmployees(result.data);
        } else {
          setEmployees([]);
        }
      } catch (error) {
        console.error("Error:", error);
        setEmployees([]);
      }
    };

    fetchEmployees();
  }, []);

  // Fetch sub-departments when department changes
  useEffect(() => {
    const fetchSubDepartments = async () => {
      if (filters.departmentId) {
        setLoadingSubDepartments(true);
        try {
          const result = await getSubDepartmentsByDepartment(
            filters.departmentId
          );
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
        setFilters((prev) => ({ ...prev, subDepartmentId: "" }));
      }
    };

    fetchSubDepartments();
  }, [filters.departmentId]);

  // Filter employees based on department and sub-department
  const filteredEmployees = useMemo(() => {
    let filtered = [...employees];

    if (filters.departmentId) {
      filtered = filtered.filter(
        (emp) => emp.departmentId === filters.departmentId
      );
    }

    if (filters.subDepartmentId) {
      filtered = filtered.filter(
        (emp) => emp.subDepartmentId === filters.subDepartmentId
      );
    }

    return filtered;
  }, [employees, filters.departmentId, filters.subDepartmentId]);

  // Employee options for Autocomplete
  const employeeOptions = useMemo(() => {
    const options = filteredEmployees.map((emp) => ({
      value: emp.id,
      label: `${emp.employeeId} -- ${emp.employeeName}`,
      description: emp.departmentName || undefined,
    }));

    if (
      loginId &&
      (isRestrictedToOwnEmployee ||
        (!filters.departmentId && !filters.subDepartmentId)) &&
      !options.some((o) => o.value === loginId)
    ) {
      const empInFullList = employees.find(e => e.id === loginId);
      if (empInFullList) {
        options.unshift({
          value: empInFullList.id,
          label: `${empInFullList.employeeId} -- ${empInFullList.employeeName}`,
          description: empInFullList.departmentName || undefined,
        });
      } else if (user?.employee) {
        options.unshift({
          value: loginId as string,
          label: `${user.employee.employeeId} -- ${user.firstName || ""} ${user.lastName || ""}`,
          description: user.employee.department?.name || undefined,
        });
      }
    }

    return options;
  }, [filteredEmployees, employees, user, loginId, isRestrictedToOwnEmployee, filters.departmentId, filters.subDepartmentId]);

  const handleSearch = async () => {
    if (!filters.encashmentDate) {
      toast.error("Encashment Date is required");
      return;
    }

    if (
      !isRestrictedToOwnEmployee &&
      selectedEmployeeIds.length === 0 &&
      !filters.departmentId
    ) {
      toast.error("Please select at least one employee or a department");
      return;
    }

    setIsSearching(true);
    try {
      let selectedEmployees: EmployeeDropdownOption[] = [];

      if (selectedEmployeeIds.length > 0) {
        const selectedSet = new Set(selectedEmployeeIds);
        selectedEmployees = employees.filter((e) => selectedSet.has(e.id));

        // Fallback when a specific employee (e.g. logged-in user) isn't in the dropdown list
        for (const empId of selectedEmployeeIds) {
          if (selectedEmployees.some((e) => e.id === empId)) continue;
          if (empId === loginId && user?.employee) {
            selectedEmployees.push({
              id: empId,
              employeeId: user.employee.employeeId || "",
              employeeName:
                `${user.firstName || ""} ${user.lastName || ""}`.trim() ||
                "Employee",
              departmentId: "",
              departmentName: user.employee.department?.name || "",
              subDepartmentId: "",
              subDepartmentName: "",
              designationName: user.employee.designation?.name || "",
            } as EmployeeDropdownOption);
          } else {
            selectedEmployees.push({
              id: empId,
              employeeId: "",
              employeeName: "",
              departmentId: "",
              subDepartmentId: "",
            } as EmployeeDropdownOption);
          }
        }
      } else {
        selectedEmployees = filteredEmployees;
      }

      if (selectedEmployees.length === 0) {
        toast.error("No employees found for the selected filters");
        setIsSearching(false);
        return;
      }

      // Fetch employee details including salary and leave balances
      const results: LeaveEncashmentResult[] = await Promise.all(
        selectedEmployees.map(async (emp) => {
          try {
            const [empResult, balResult] = await Promise.all([
              getEmployeeById(emp.id),
              getEmployeeLeaveBalance(emp.id),
            ]);
            const employeeData = empResult.data;
            const leaveBalances =
              balResult.status && balResult.data
                ? balResult.data.leaveBalances
                : [];
            const defaultBal =
              leaveBalances.find(
                (b) => (b.availableLeaves ?? b.remainingLeaves) > 0
              ) || leaveBalances[0];

            const grossSalary = employeeData?.employeeSalary || 0;
            const annualSalary = grossSalary * 12;
            const perDayAmount = annualSalary / 365; // Per day calculation

            return {
              id: emp.id,
              employeeId: emp.id,
              employeeCode: employeeData?.employeeId || emp.employeeId,
              employeeName: employeeData?.employeeName || emp.employeeName,
              country: employeeData?.countryName || "—",
              province: employeeData?.provinceName || "—",
              city: employeeData?.cityName || "—",
              area: employeeData?.locationName || "—",
              station: employeeData?.locationName || "—",
              department: employeeData?.departmentName || emp.departmentName || "—",
              subDepartment: employeeData?.subDepartmentName || emp.subDepartmentName || "—",
              designation: employeeData?.designationName || emp.designationName || "—",
              encashmentDate: filters.encashmentDate,
              leaveTypeId: defaultBal?.leaveTypeId || "",
              leaveBalances,
              availableLeaves: defaultBal
                ? (defaultBal.availableLeaves ?? defaultBal.remainingLeaves)
                : 0,
              employeeNote: "",
              encashmentDays: 0,
              gross: grossSalary,
              annual: annualSalary,
              perDay: perDayAmount,
              totalEncashment: 0,
            };
          } catch (error) {
            console.error(`Error fetching employee ${emp.id}:`, error);
            return {
              id: emp.id,
              employeeId: emp.id,
              employeeCode: emp.employeeId,
              employeeName: emp.employeeName,
              country: "—",
              province: "—",
              city: "—",
              area: "—",
              station: "—",
              department: emp.departmentName || "—",
              subDepartment: emp.subDepartmentName || "—",
              designation: "—",
              encashmentDate: filters.encashmentDate,
              leaveTypeId: "",
              leaveBalances: [],
              availableLeaves: 0,
              employeeNote: "",
              encashmentDays: 0,
              gross: 0,
              annual: 0,
              perDay: 0,
              totalEncashment: 0,
            };
          }
        })
      );

      setSearchResults(results);
      toast.success(`Found ${results.length} employee(s)`);
    } catch (error) {
      console.error("Error:", error);
      toast.error("Failed to search leave encashment records");
    } finally {
      setIsSearching(false);
    }
  };

  const handleLeaveTypeChangeById = (id: string, leaveTypeId: string) => {
    setSearchResults((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const bal = r.leaveBalances.find(
          (b: LeaveBalance) => b.leaveTypeId === leaveTypeId
        );
        const avail = bal ? (bal.availableLeaves ?? bal.remainingLeaves) : 0;
        const cappedDays = Math.min(r.encashmentDays, avail);
        const newTotal = r.perDay > 0 ? cappedDays * r.perDay : r.totalEncashment;
        return {
          ...r,
          leaveTypeId,
          availableLeaves: avail,
          encashmentDays: cappedDays,
          totalEncashment: newTotal,
        };
      })
    );
  };

  const handleNoteChangeById = (id: string, value: string) => {
    setSearchResults((prev) =>
      prev.map((r) => (r.id === id ? { ...r, employeeNote: value } : r))
    );
  };

  const handleEncashmentDaysChangeById = (id: string, delta: number) => {
    setSearchResults((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const maxDays = r.leaveTypeId ? r.availableLeaves : Infinity;
        const raw = Math.min(maxDays, Math.max(0, r.encashmentDays + delta));
        const newDays = Math.round(raw * 100) / 100;
        const newTotal =
          r.perDay > 0
            ? Math.round(newDays * r.perDay * 100) / 100
            : r.totalEncashment;
        return { ...r, encashmentDays: newDays, totalEncashment: newTotal };
      })
    );
  };

  const handleEncashmentDaysInputChangeById = (id: string, value: string) => {
    const rawDays = Math.max(0, parseFloat(value) || 0);
    setSearchResults((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const capped = r.leaveTypeId
          ? Math.min(r.availableLeaves, rawDays)
          : rawDays;
        const days = Math.round(capped * 100) / 100;
        const newTotal =
          r.perDay > 0
            ? Math.round(days * r.perDay * 100) / 100
            : r.totalEncashment;
        return { ...r, encashmentDays: days, totalEncashment: newTotal };
      })
    );
  };

  const handleTotalEncashmentChangeById = (id: string, value: string) => {
    const amount = Math.max(0, parseFloat(value) || 0);
    setSearchResults((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        // Compute days from amount (rounded to 2 decimals and capped by available balance)
        const rawDays = r.perDay > 0 ? amount / r.perDay : r.encashmentDays;
        const capped = r.leaveTypeId
          ? Math.min(r.availableLeaves, rawDays)
          : rawDays;
        const newDays = Math.round(capped * 100) / 100;
        const newAmount =
          r.perDay > 0 && capped < rawDays
            ? Math.round(newDays * r.perDay * 100) / 100
            : Math.round(amount * 100) / 100;
        return { ...r, totalEncashment: newAmount, encashmentDays: newDays };
      })
    );
  };

  const handleRemoveRowById = (id: string) => {
    setSearchResults((prev) => prev.filter((r) => r.id !== id));
  };

  const handleSubmit = async () => {
    if (searchResults.length === 0) {
      toast.error("No leave encashment records to submit");
      return;
    }

    // Validate all records have required data
    const invalidRecords = searchResults.filter(
      (r) =>
        !r.leaveTypeId ||
        !r.encashmentDays ||
        r.encashmentDays <= 0 ||
        r.encashmentDays > r.availableLeaves ||
        !r.totalEncashment ||
        r.totalEncashment <= 0
    );

    if (invalidRecords.length > 0) {
      const names = invalidRecords
        .slice(0, 3)
        .map((r) => r.employeeName || r.employeeCode || "Employee")
        .join(", ");
      const extra =
        invalidRecords.length > 3 ? ` (+${invalidRecords.length - 3} more)` : "";
      toast.error(
        `Please select a leave type and enter valid encashment days within available balance for: ${names}${extra}`
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const leaveEncashments = searchResults.map((r) => {
        const encashmentDate = new Date(r.encashmentDate);
        const paymentYear = encashmentDate.getFullYear().toString();
        const paymentMonth = String(encashmentDate.getMonth() + 1).padStart(
          2,
          "0"
        );
        const paymentMonthYear =
          r.paymentMonthYear ||
          (/^\d{4}-\d{2}/.test(r.encashmentDate)
            ? r.encashmentDate.slice(0, 7)
            : `${paymentYear}-${paymentMonth}`);

        return {
          employeeId: r.employeeId,
          leaveTypeId: r.leaveTypeId,
          employeeNote: r.employeeNote?.trim() || undefined,
          encashmentDate: r.encashmentDate,
          encashmentDays: r.encashmentDays,
          encashmentAmount: r.totalEncashment,
          paymentMonthYear,
          grossSalary: r.gross,
          annualSalary: r.annual,
          perDayAmount: r.perDay,
        };
      });

      const result = await createLeaveEncashment({ leaveEncashments });

      if (result.status) {
        toast.success(
          `Successfully created ${result.data?.length || leaveEncashments.length} leave encashment record(s)`
        );
        // Clear form and redirect
        handleClearForm();
        router.push("/hr/payroll-setup/leave-encashment/list");
      } else {
        toast.error(result.message || "Failed to create leave encashment records");
      }
    } catch (error) {
      console.error("Error submitting leave encashment:", error);
      toast.error("Failed to submit leave encashment records");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClearForm = () => {
    setFilters({
      departmentId: "",
      subDepartmentId: "",
      encashmentDate: "",
    });
    setUserSelectedEmployeeIds([]);
    setSearchResults([]);
  };

  const handleImportRows = (importedRows: ImportedLeaveEncashmentItem[]) => {
    setSearchResults((prev) => [...prev, ...importedRows]);
  };

  const tableData: LeaveEncashmentRow[] = useMemo(
    () =>
      searchResults.map((r, i) => ({
        ...r,
        sNo: i + 1,
      })),
    [searchResults]
  );

  const columns: ColumnDef<LeaveEncashmentRow>[] = useMemo(
    () => [
      {
        header: "S.No",
        accessorKey: "sNo",
        enableSorting: false,
        size: 60,
        cell: ({ row }) => row.original.sNo,
      },
      {
        header: "Employee Name",
        accessorKey: "employeeName",
        size: 220,
        cell: ({ row }) => (
          <HighlightText
            text={`(${row.original.employeeCode}) ${row.original.employeeName}`}
          />
        ),
      },
      {
        header: "Emp Details",
        accessorKey: "department",
        size: 240,
        enableSorting: false,
        cell: ({ row }) => (
          <div className="text-xs space-y-0.5">
            <div>Country: {row.original.country || "—"}</div>
            <div>Province: {row.original.province || "—"}</div>
            <div>City: {row.original.city || "—"}</div>
            <div>Area: {row.original.area || "—"}</div>
            <div>Stn: {row.original.station || "—"}</div>
            <div>Dept: {row.original.department || "—"}</div>
            <div>Sub-Dept: {row.original.subDepartment || "—"}</div>
            <div>Designation: {row.original.designation || "—"}</div>
          </div>
        ),
      },
      {
        header: "Encashment Period",
        accessorKey: "encashmentDate",
        size: 160,
        cell: ({ row }) => (
          <div className="text-xs space-y-0.5">
            <div>
              Effected Date:{" "}
              {row.original.encashmentDate
                ? format(new Date(row.original.encashmentDate), "dd-MMM-yyyy")
                : "—"}
            </div>
            {row.original.paymentMonthYear && (
              <div className="text-muted-foreground">
                Pay Month: {row.original.paymentMonthYear}
              </div>
            )}
          </div>
        ),
      },
      {
        header: "Leave Type & Balance",
        accessorKey: "leaveTypeId",
        size: 220,
        enableSorting: false,
        cell: ({ row }) => {
          const balances: LeaveBalance[] = row.original.leaveBalances || [];
          const selected = balances.find(
            (b) => b.leaveTypeId === row.original.leaveTypeId
          );
          return (
            <div className="space-y-1.5 min-w-[180px]">
              <Select
                value={row.original.leaveTypeId || ""}
                onValueChange={(val) =>
                  handleLeaveTypeChangeById(row.original.id, val)
                }
                disabled={balances.length === 0}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue
                    placeholder={
                      balances.length === 0
                        ? "No leave policy"
                        : "Select Leave Type"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {balances.map((b) => (
                    <SelectItem key={b.leaveTypeId} value={b.leaveTypeId}>
                      {b.leaveTypeName} (Avail:{" "}
                      {b.availableLeaves ?? b.remainingLeaves})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selected && (
                <div className="text-[11px] text-muted-foreground">
                  Total: {selected.totalLeaves} | Used: {selected.usedLeaves} |
                  Avail:{" "}
                  <span className="font-medium text-foreground">
                    {selected.availableLeaves ?? selected.remainingLeaves}
                  </span>
                </div>
              )}
              <Input
                value={row.original.employeeNote || ""}
                onChange={(e) =>
                  handleNoteChangeById(row.original.id, e.target.value)
                }
                placeholder="Note (optional)"
                className="h-7 text-xs"
              />
            </div>
          );
        },
      },
      {
        header: "Encashment Days",
        accessorKey: "encashmentDays",
        size: 180,
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8"
              onClick={() =>
                handleEncashmentDaysChangeById(row.original.id, -1)
              }
            >
              <Minus className="h-3 w-3" />
            </Button>
            <Input
              type="number"
              value={row.original.encashmentDays}
              onChange={(e) =>
                handleEncashmentDaysInputChangeById(
                  row.original.id,
                  e.target.value
                )
              }
              className="w-16 h-8 text-center"
              min="0"
              step="0.5"
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8"
              onClick={() => handleEncashmentDaysChangeById(row.original.id, 1)}
            >
              <Plus className="h-3 w-3" />
            </Button>
          </div>
        ),
      },
      {
        header: "Salary Details",
        accessorKey: "gross",
        size: 180,
        enableSorting: false,
        cell: ({ row }) => (
          <div className="text-xs space-y-0.5">
            <div>Gross: {row.original.gross.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            <div>Annual: {row.original.annual.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            <div>PerDay: {row.original.perDay.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          </div>
        ),
      },
      {
        header: "Total Encashment",
        accessorKey: "totalEncashment",
        size: 160,
        cell: ({ row }) => (
          <Input
            type="number"
            value={row.original.totalEncashment}
            onChange={(e) =>
              handleTotalEncashmentChangeById(row.original.id, e.target.value)
            }
            min="0"
          />
        ),
      },
      {
        id: "remove",
        header: "Action",
        size: 70,
        enableSorting: false,
        cell: ({ row }) => (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-destructive hover:text-destructive"
            onClick={() => handleRemoveRowById(row.original.id)}
            aria-label={`Remove ${row.original.employeeName}`}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        ),
      },
    ],
    []
  );

  return (
    <div className="max-w-7xl mx-auto pb-10">
      <div className="mb-6">
        <Link href="/hr/payroll-setup/leave-encashment/list">
          <Button variant="ghost" size="sm">
            <ArrowLeft className="h-4 w-4 mr-2" />
            Back
          </Button>
        </Link>
      </div>

      <Card className="border-0 shadow-none">
        <CardHeader className="pb-4 ">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-2xl font-bold text-foreground">
                Leave Encashment Form
              </CardTitle>
              <CardDescription className="mt-1 text-muted-foreground">
                Select one or more employees to calculate and submit leave encashment
              </CardDescription>
            </div>
            {!isRestrictedToOwnEmployee && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setImportModalOpen(true)}
              >
                <Upload className="h-4 w-4 mr-2" />
                Import CSV
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="space-y-6 pt-6">
          {/* Filter Section */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            {/* Department */}
            <div className="space-y-2">
              <Label htmlFor="department">Department</Label>
              {loading ? (
                <div className="h-10 bg-muted rounded-md animate-pulse" />
              ) : (
                <Autocomplete
                  options={[
                    { value: "", label: "Select Department" },
                    ...departments.map((dept) => ({
                      value: dept.id,
                      label: dept.name,
                    })),
                  ]}
                  value={filters.departmentId}
                  onValueChange={(value) => {
                    const nextDept = value || "";
                    setFilters({
                      ...filters,
                      departmentId: nextDept,
                      subDepartmentId: "",
                    });
                    if (!isRestrictedToOwnEmployee) {
                      setUserSelectedEmployeeIds((prev) =>
                        nextDept
                          ? prev.filter((id) =>
                              employees.some(
                                (e) => e.id === id && e.departmentId === nextDept
                              )
                            )
                          : prev
                      );
                    }
                  }}
                  placeholder="Select Department"
                  searchPlaceholder="Search department..."
                  emptyMessage="No departments found"
                  disabled={isRestrictedToOwnEmployee}
                />
              )}
            </div>

            {/* Sub Department */}
            <div className="space-y-2">
              <Label htmlFor="subDepartment">Sub Department</Label>
              {loadingSubDepartments ? (
                <div className="h-10 bg-muted rounded-md animate-pulse" />
              ) : (
                <Autocomplete
                  options={[
                    {
                      value: "",
                      label:
                        subDepartments.length === 0
                          ? "No Record Found"
                          : "Select Sub Department",
                    },
                    ...subDepartments.map((subDept) => ({
                      value: subDept.id,
                      label: subDept.name,
                    })),
                  ]}
                  value={filters.subDepartmentId}
                  onValueChange={(value) => {
                    const nextSubDept = value || "";
                    setFilters({
                      ...filters,
                      subDepartmentId: nextSubDept,
                    });
                    if (!isRestrictedToOwnEmployee) {
                      setUserSelectedEmployeeIds((prev) =>
                        nextSubDept
                          ? prev.filter((id) =>
                              employees.some(
                                (e) =>
                                  e.id === id && e.subDepartmentId === nextSubDept
                              )
                            )
                          : prev
                      );
                    }
                  }}
                  placeholder={
                    !filters.departmentId
                      ? "Select department first"
                      : subDepartments.length === 0
                        ? "No Record Found"
                        : "Select Sub Department"
                  }
                  searchPlaceholder="Search sub department..."
                  emptyMessage="No sub departments found"
                  disabled={
                    isRestrictedToOwnEmployee || !filters.departmentId || subDepartments.length === 0
                  }
                />
              )}
            </div>

            {/* Employee */}
            <div className="space-y-2">
              <Label htmlFor="employee">
                {isRestrictedToOwnEmployee ? "Employee" : "Employees"}{" "}
                <span className="text-destructive">*</span>
              </Label>
              {isRestrictedToOwnEmployee ? (
                <Autocomplete
                  options={employeeOptions}
                  value={selectedEmployeeIds[0] || ""}
                  onValueChange={() => {}}
                  placeholder={
                    user?.employee?.id
                      ? `${user.employee.employeeId || ""} -- ${user.firstName} ${user.lastName}`
                      : "Loading..."
                  }
                  searchPlaceholder="Search employees..."
                  emptyMessage="No employees found"
                  disabled
                />
              ) : (
                <MultiSelect
                  options={employeeOptions}
                  value={selectedEmployeeIds}
                  onValueChange={setUserSelectedEmployeeIds}
                  placeholder={
                    filters.departmentId
                      ? `Select employees (or Search all ${filteredEmployees.length})`
                      : "Select one or more employees..."
                  }
                  searchPlaceholder="Search employees..."
                  emptyMessage="No employees found"
                  maxDisplayedItems={2}
                />
              )}
            </div>

            {/* Encashment Date */}
            <div className="space-y-2">
              <Label htmlFor="encashmentDate">
                Encashment Date <span className="text-destructive">*</span>
              </Label>
              <DatePicker
                value={filters.encashmentDate}
                onChange={(value) => {
                  setFilters({ ...filters, encashmentDate: value || "" });
                }}
                placeholder="Select Encashment Date"
              />
            </div>
          </div>

          {/* Search Button */}
          <div className="flex justify-end gap-2">
            {searchResults.length > 0 && (
              <Button
                type="button"
                onClick={handleClearForm}
                disabled={isSearching || isSubmitting}
                variant="ghost"
              >
                Clear
              </Button>
            )}
            <Button
              onClick={handleSearch}
              disabled={isSearching}
              variant="outline"
            >
              <Search className="h-4 w-4 mr-2" />
              {isSearching ? "Searching..." : "Search"}
            </Button>
            {searchResults.length > 0 && (
              <Button
                onClick={handleSubmit}
                disabled={isSubmitting}
                className="bg-blue-600 hover:bg-blue-700"
              >
                {isSubmitting
                  ? "Submitting..."
                  : `Submit Leave Encashment (${searchResults.length})`}
              </Button>
            )}
          </div>

          {tableData.length > 0 && (
            <DataTable<LeaveEncashmentRow>
              columns={columns}
              data={tableData}
              searchFields={[
                { key: "employeeName", label: "Employee Name" },
                { key: "employeeCode", label: "Employee Code" },
              ]}
              tableId="leave-encashment-create"
            />
          )}
        </CardContent>
      </Card>

      {!isRestrictedToOwnEmployee && (
        <LeaveEncashmentImportModal
          open={importModalOpen}
          onOpenChange={setImportModalOpen}
          employees={employees}
          defaultEncashmentDate={filters.encashmentDate}
          onImport={handleImportRows}
        />
      )}
    </div>
  );
}
