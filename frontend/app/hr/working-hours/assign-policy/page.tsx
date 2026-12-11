"use client";

import { useState, useEffect, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { toast } from "sonner";
import {
  ArrowLeft,
  Loader2,
  Plus,
  Trash2,
  Calendar as CalendarIcon,
  Users,
  Building2,
  AlertTriangle,
  CheckSquare,
  X,
  Search,
} from "lucide-react";
import Link from "next/link";
import {
  getAllEmployeesForDropdown,
  getEmployeeById,
  type Employee,
  type EmployeeDropdownOption,
} from "@/lib/actions/employee";
import { useEmployeeDropdown } from "@/hooks/use-employee-dropdown";
import {
  getWorkingHoursPolicies,
  getPolicyAssignments,
  bulkCreatePolicyAssignments,
  bulkAssignDefaultPolicy,
  deletePolicyAssignment,
  type WorkingHoursPolicy,
} from "@/lib/actions/working-hours-policy";
import { getDepartments, type Department, type SubDepartment } from "@/lib/actions/department";
import { format, parseISO, startOfDay, endOfDay } from "date-fns";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { MultiSelect, type MultiSelectOption } from "@/components/ui/multi-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type AssignmentMode = "employees" | "department";

interface PolicyAssignment {
  id: string;
  employeeId: string;
  employeeCode?: string;
  employeeName: string;
  departmentId?: string;
  policyId: string;
  policyName: string;
  startDate: string;
  endDate: string;
  policyStartTime?: string;
  policyEndTime?: string;
}

interface SkippedSummary {
  policyName: string;
  createdCount: number;
  skipped: Array<{
    employeeId: string;
    employeeCode: string;
    employeeName: string;
    reason: string;
  }>;
}

export default function AssignWorkingHoursPage() {
  const [isPending, setIsPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [assignmentMode, setAssignmentMode] = useState<AssignmentMode>("employees");
  const [departments, setDepartments] = useState<Department[]>([]);
  const [subDepartments, setSubDepartments] = useState<SubDepartment[]>([]);
  const [policies, setPolicies] = useState<WorkingHoursPolicy[]>([]);
  const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>("");
  const [selectedSubDepartmentId, setSelectedSubDepartmentId] = useState<string>("");

  // Multi-employee mode state
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>([]);
  const [selectingAllFiltered, setSelectingAllFiltered] = useState(false);
  const [extraKnownEmployees, setExtraKnownEmployees] = useState<Map<string, EmployeeDropdownOption>>(
    new Map()
  );
  const [singleEmployeeDetail, setSingleEmployeeDetail] = useState<Employee | null>(null);

  // Entire department mode state
  const [departmentEmployees, setDepartmentEmployees] = useState<EmployeeDropdownOption[]>([]);
  const [loadingDepartmentEmployees, setLoadingDepartmentEmployees] = useState(false);

  // Policy & date range state
  const [selectedPolicyId, setSelectedPolicyId] = useState<string>("");
  const [isDefaultPolicy, setIsDefaultPolicy] = useState(false);
  const [dateRange, setDateRange] = useState<{ from: Date | undefined; to: Date | undefined }>({
    from: undefined,
    to: undefined,
  });

  // Assignments list & UI state
  const [assignments, setAssignments] = useState<PolicyAssignment[]>([]);
  const [assignmentSearch, setAssignmentSearch] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [lastSkippedResult, setLastSkippedResult] = useState<SkippedSummary | null>(null);

  // Employee dropdown hook (paginated + server-side search + department filter)
  const {
    totalCount: filteredEmployeeCount,
    getEmployee,
    knownEmployees,
    multiSelectProps,
  } = useEmployeeDropdown({
    departmentId: selectedDepartmentId || "all",
    subDepartmentId: selectedSubDepartmentId || "all",
    selectedIds: selectedEmployeeIds,
  });

  // Fetch departments, policies, and all assignments on mount
  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const [departmentsRes, policiesRes, assignmentsRes] = await Promise.all([
          getDepartments(),
          getWorkingHoursPolicies(),
          getPolicyAssignments(),
        ]);

        if (departmentsRes.status && departmentsRes.data) {
          setDepartments(departmentsRes.data);
        }
        if (policiesRes.status && policiesRes.data) {
          setPolicies(policiesRes.data);
        }
        if (assignmentsRes.status && assignmentsRes.data) {
          const mappedAssignments: PolicyAssignment[] = assignmentsRes.data.map((a) => ({
            id: a.id,
            employeeId: a.employeeId,
            employeeCode: a.employee?.employeeId || "",
            employeeName: a.employee?.employeeName || "",
            departmentId: a.employee?.departmentId,
            policyId: a.workingHoursPolicyId,
            policyName: a.workingHoursPolicy?.name || "",
            startDate: a.startDate,
            endDate: a.endDate,
            policyStartTime: a.workingHoursPolicy?.startWorkingHours,
            policyEndTime: a.workingHoursPolicy?.endWorkingHours,
          }));
          setAssignments(mappedAssignments);
        }
      } catch (error) {
        console.error(error);
        toast.error("Failed to load data");
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  // Extract sub-departments from selected department
  useEffect(() => {
    if (!selectedDepartmentId) {
      setSubDepartments([]);
      setSelectedSubDepartmentId("");
      return;
    }

    const selectedDepartment = departments.find((dept) => dept.id === selectedDepartmentId);
    if (selectedDepartment && selectedDepartment.subDepartments) {
      setSubDepartments(selectedDepartment.subDepartments);
    } else {
      setSubDepartments([]);
    }
    setSelectedSubDepartmentId("");
  }, [selectedDepartmentId, departments]);

  // Fetch all employees for selected department in "department" mode
  useEffect(() => {
    if (assignmentMode !== "department" || !selectedDepartmentId) {
      setDepartmentEmployees([]);
      return;
    }

    let cancelled = false;
    const loadDepartmentEmployees = async () => {
      setLoadingDepartmentEmployees(true);
      try {
        const res = await getAllEmployeesForDropdown({
          departmentId: selectedDepartmentId,
          subDepartmentId: selectedSubDepartmentId || undefined,
        });
        if (!cancelled) {
          if (res.status && res.data) {
            setDepartmentEmployees(res.data);
          } else {
            setDepartmentEmployees([]);
            if (res.message) toast.error(res.message);
          }
        }
      } catch (error) {
        console.error(error);
        if (!cancelled) {
          setDepartmentEmployees([]);
          toast.error("Failed to load department employees");
        }
      } finally {
        if (!cancelled) {
          setLoadingDepartmentEmployees(false);
        }
      }
    };

    loadDepartmentEmployees();
    return () => {
      cancelled = true;
    };
  }, [assignmentMode, selectedDepartmentId, selectedSubDepartmentId]);

  // Target employee IDs & resolved employee objects based on current mode
  const targetEmployeeIds = useMemo(() => {
    if (assignmentMode === "department") {
      return departmentEmployees.map((e) => e.id);
    }
    return selectedEmployeeIds;
  }, [assignmentMode, departmentEmployees, selectedEmployeeIds]);

  const singleEmployeeId = targetEmployeeIds.length === 1 ? targetEmployeeIds[0] : "";

  // Fetch full employee details when a single employee is selected (for Default Policy badge)
  useEffect(() => {
    if (!singleEmployeeId) {
      setSingleEmployeeDetail(null);
      return;
    }

    let cancelled = false;
    getEmployeeById(singleEmployeeId)
      .then((res) => {
        if (!cancelled && res.status && res.data) {
          setSingleEmployeeDetail(res.data);
        }
      })
      .catch(() => {
        if (!cancelled) setSingleEmployeeDetail(null);
      });

    return () => {
      cancelled = true;
    };
  }, [singleEmployeeId]);

  // Merge extraKnownEmployees into MultiSelect options so all selected items render labels cleanly
  const multiSelectOptions: MultiSelectOption[] = useMemo(() => {
    const map = new Map<string, MultiSelectOption>();
    multiSelectProps.options.forEach((opt) => map.set(opt.value, opt));
    selectedEmployeeIds.forEach((id) => {
      if (!map.has(id)) {
        const emp = extraKnownEmployees.get(id) || knownEmployees.get(id);
        if (emp) {
          map.set(id, {
            value: emp.id,
            label: emp.employeeName,
            description: `${emp.employeeId}${emp.departmentName ? ` • ${emp.departmentName}` : ""}`,
          });
        }
      }
    });
    return Array.from(map.values());
  }, [multiSelectProps.options, selectedEmployeeIds, extraKnownEmployees, knownEmployees]);

  const resolveEmployee = (id: string): EmployeeDropdownOption | undefined => {
    return (
      getEmployee(id) ||
      extraKnownEmployees.get(id) ||
      departmentEmployees.find((e) => e.id === id)
    );
  };

  const selectedDepartment = useMemo(
    () => departments.find((d) => d.id === selectedDepartmentId),
    [departments, selectedDepartmentId]
  );

  const selectedSubDepartment = useMemo(
    () => subDepartments.find((sd) => sd.id === selectedSubDepartmentId),
    [subDepartments, selectedSubDepartmentId]
  );

  const selectedPolicy = useMemo(
    () => policies.find((p) => p.id === selectedPolicyId),
    [policies, selectedPolicyId]
  );

  const hasValidTarget =
    assignmentMode === "department"
      ? Boolean(selectedDepartmentId) && departmentEmployees.length > 0 && !loadingDepartmentEmployees
      : selectedEmployeeIds.length > 0;

  // Assignments belonging to currently targeted employees
  const scopedAssignments = useMemo(() => {
    if (targetEmployeeIds.length === 0) return [];
    const targetSet = new Set(targetEmployeeIds);
    return assignments.filter((a) => targetSet.has(a.employeeId));
  }, [assignments, targetEmployeeIds]);

  // Disable overlapping dates on calendar only when exactly 1 employee is targeted
  const disabledDateRanges = useMemo(() => {
    if (!singleEmployeeId) return [];
    return scopedAssignments.map((a) => ({
      from: parseISO(a.startDate),
      to: parseISO(a.endDate),
    }));
  }, [scopedAssignments, singleEmployeeId]);

  // Real-time overlap preview for multi-employee / department selection
  const overlappingTargetCount = useMemo(() => {
    if (!dateRange.from || targetEmployeeIds.length === 0) return 0;
    const rangeStart = startOfDay(dateRange.from).getTime();
    const rangeEnd = endOfDay(dateRange.to || dateRange.from).getTime();

    const overlappingEmployees = new Set<string>();
    for (const a of scopedAssignments) {
      const aStart = startOfDay(parseISO(a.startDate)).getTime();
      const aEnd = endOfDay(parseISO(a.endDate)).getTime();
      if (aStart <= rangeEnd && aEnd >= rangeStart) {
        overlappingEmployees.add(a.employeeId);
      }
    }
    return overlappingEmployees.size;
  }, [dateRange, scopedAssignments, targetEmployeeIds.length]);

  const handleSelectAllFiltered = async () => {
    setSelectingAllFiltered(true);
    try {
      const res = await getAllEmployeesForDropdown({
        departmentId: selectedDepartmentId || undefined,
        subDepartmentId: selectedSubDepartmentId || undefined,
      });
      if (!res.status || !res.data) {
        toast.error(res.message || "Failed to load employees");
        return;
      }
      if (res.data.length === 0) {
        toast.info("No employees found in the current filter");
        return;
      }

      setExtraKnownEmployees((prev) => {
        const next = new Map(prev);
        res.data!.forEach((emp) => next.set(emp.id, emp));
        return next;
      });

      const mergedIds = Array.from(
        new Set([...selectedEmployeeIds, ...res.data.map((e) => e.id)])
      );
      setSelectedEmployeeIds(mergedIds);
      toast.success(`Selected ${res.data.length} employee(s) from filter`);
    } catch (error) {
      console.error(error);
      toast.error("Failed to select employees");
    } finally {
      setSelectingAllFiltered(false);
    }
  };

  const handleAssignPolicy = async () => {
    if (!hasValidTarget || !selectedPolicyId || (!isDefaultPolicy && !dateRange.from)) {
      toast.error(
        isDefaultPolicy
          ? "Please select target employee(s) or department and policy"
          : "Please select target employee(s) or department, policy, and date range"
      );
      return;
    }

    setIsPending(true);
    try {
      const policy = policies.find((p) => p.id === selectedPolicyId);
      if (!policy) {
        toast.error("Invalid policy selection");
        return;
      }

      const targetPayload =
        assignmentMode === "department"
          ? {
              departmentId: selectedDepartmentId,
              subDepartmentId: selectedSubDepartmentId || undefined,
              workingHoursPolicyId: selectedPolicyId,
            }
          : {
              employeeIds: selectedEmployeeIds,
              workingHoursPolicyId: selectedPolicyId,
            };

      if (isDefaultPolicy) {
        const result = await bulkAssignDefaultPolicy(targetPayload);

        if (!result.status || !result.data) {
          toast.error(result.message || "Failed to update default policy");
          return;
        }

        setLastSkippedResult(null);
        if (singleEmployeeId) {
          setSingleEmployeeDetail((prev) =>
            prev
              ? {
                  ...prev,
                  workingHoursPolicyId: policy.id,
                  workingHoursPolicyName: policy.name,
                }
              : prev
          );
        }

        toast.success(
          result.message || `Default policy updated to "${policy.name}" successfully`
        );
        setSelectedPolicyId("");
        setDateRange({ from: undefined, to: undefined });
        return;
      }

      const startDate = dateRange.from!;
      const endDate = dateRange.to || startDate;

      const result = await bulkCreatePolicyAssignments({
        ...targetPayload,
        startDate,
        endDate,
      });

      if (!result.status || !result.data) {
        if (result.data?.skipped?.length) {
          setLastSkippedResult({
            policyName: policy.name,
            createdCount: 0,
            skipped: result.data.skipped,
          });
        }
        toast.error(result.message || "Failed to assign policy");
        return;
      }

      const createdAssignments: PolicyAssignment[] = result.data.created.map((a) => ({
        id: a.id,
        employeeId: a.employeeId,
        employeeCode: a.employee?.employeeId || "",
        employeeName: a.employee?.employeeName || resolveEmployee(a.employeeId)?.employeeName || "",
        departmentId: a.employee?.departmentId,
        policyId: a.workingHoursPolicyId,
        policyName: a.workingHoursPolicy?.name || policy.name,
        startDate: a.startDate,
        endDate: a.endDate,
        policyStartTime: a.workingHoursPolicy?.startWorkingHours || policy.startWorkingHours,
        policyEndTime: a.workingHoursPolicy?.endWorkingHours || policy.endWorkingHours,
      }));

      setAssignments((prev) => [...prev, ...createdAssignments]);

      if (result.data.skipped.length > 0) {
        setLastSkippedResult({
          policyName: policy.name,
          createdCount: result.data.created.length,
          skipped: result.data.skipped,
        });
        toast.warning(result.message || "Policy assigned with some skipped employees");
      } else {
        setLastSkippedResult(null);
        toast.success(result.message || `Policy "${policy.name}" assigned successfully`);
      }

      // Reset policy and date range
      setSelectedPolicyId("");
      setDateRange({ from: undefined, to: undefined });
    } catch (error) {
      console.error(error);
      toast.error("Failed to assign policy");
    } finally {
      setIsPending(false);
    }
  };

  const handleDeleteAssignment = async (id: string) => {
    try {
      const result = await deletePolicyAssignment(id);
      if (!result.status) {
        toast.error(result.message || "Failed to remove assignment");
        return;
      }
      setAssignments((prev) => prev.filter((a) => a.id !== id));
      toast.success("Assignment removed");
    } catch (error) {
      console.error(error);
      toast.error("Failed to remove assignment");
    } finally {
      setDeleteId(null);
    }
  };

  const filteredSummaryAssignments = useMemo(() => {
    const q = assignmentSearch.trim().toLowerCase();
    if (!q) return assignments;
    return assignments.filter(
      (a) =>
        a.employeeName.toLowerCase().includes(q) ||
        (a.employeeCode || "").toLowerCase().includes(q) ||
        a.policyName.toLowerCase().includes(q)
    );
  }, [assignments, assignmentSearch]);

  const singleEmployee = singleEmployeeId ? resolveEmployee(singleEmployeeId) : undefined;
  const assignButtonLabel =
    assignmentMode === "department"
      ? `${isDefaultPolicy ? "Set Default Policy for" : "Assign Policy to"} ${departmentEmployees.length} Employee${departmentEmployees.length === 1 ? "" : "s"}`
      : selectedEmployeeIds.length > 1
        ? `${isDefaultPolicy ? "Set Default Policy for" : "Assign Policy to"} ${selectedEmployeeIds.length} Employees`
        : isDefaultPolicy
          ? "Set Default Policy"
          : "Assign Policy";

  return (
    <div className="max-w-5xl mx-auto pb-10">
      {/* Header */}
      <div className="mb-6 flex items-center justify-between">
        <Link href="/hr/working-hours/view">
          <Button variant="ghost" size="sm">
            <ArrowLeft className="h-4 w-4 mr-2" />
            Back
          </Button>
        </Link>
        <h1 className="text-2xl font-bold">Assign Working Hours Policy</h1>
        <div />
      </div>

      {/* Scope & Department Filter */}
      <Card className="mb-6">
        <CardHeader className="pb-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <CardTitle>Assignment Target & Filter</CardTitle>
              <CardDescription>
                {assignmentMode === "employees"
                  ? "Filter by department and select one or multiple employees"
                  : "Assign policy to all active employees in a specific department"}
              </CardDescription>
            </div>
            <Tabs
              value={assignmentMode}
              onValueChange={(val) => {
                setAssignmentMode(val as AssignmentMode);
                setLastSkippedResult(null);
              }}
            >
              <TabsList>
                <TabsTrigger value="employees" className="gap-1.5">
                  <Users className="h-4 w-4" />
                  Select Employees
                </TabsTrigger>
                <TabsTrigger value="department" className="gap-1.5">
                  <Building2 className="h-4 w-4" />
                  Entire Department
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Department Filter / Selector */}
            <div className="space-y-2">
              <Label>
                Department{" "}
                {assignmentMode === "department" && <span className="text-red-500">*</span>}
              </Label>
              {loading ? (
                <div className="h-10 bg-muted rounded animate-pulse" />
              ) : (
                <Select
                  value={selectedDepartmentId || "all"}
                  onValueChange={(val) => setSelectedDepartmentId(val === "all" ? "" : val)}
                  disabled={isPending || loading}
                >
                  <SelectTrigger>
                    <SelectValue
                      placeholder={
                        assignmentMode === "department"
                          ? "Select department"
                          : "All departments"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">
                      {assignmentMode === "department" ? "Select a department..." : "All departments"}
                    </SelectItem>
                    {departments.map((dept) => (
                      <SelectItem key={dept.id} value={dept.id}>
                        {dept.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {/* Sub-Department Filter / Selector */}
            <div className="space-y-2">
              <Label>Sub-Department</Label>
              <Select
                value={selectedSubDepartmentId || "all"}
                onValueChange={(val) => setSelectedSubDepartmentId(val === "all" ? "" : val)}
                disabled={!selectedDepartmentId || isPending}
              >
                <SelectTrigger>
                  <SelectValue
                    placeholder={
                      selectedDepartmentId ? "All sub-departments" : "Select department first"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All sub-departments</SelectItem>
                  {subDepartments.map((subDept) => (
                    <SelectItem key={subDept.id} value={subDept.id}>
                      {subDept.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Department Mode Target Preview */}
          {assignmentMode === "department" && (
            <div className="rounded-lg border bg-muted/40 p-4">
              {!selectedDepartmentId ? (
                <p className="text-sm text-muted-foreground">
                  Select a specific department above to target all active employees in that department.
                </p>
              ) : loadingDepartmentEmployees ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading employees in {selectedDepartment?.name}...
                </div>
              ) : departmentEmployees.length === 0 ? (
                <p className="text-sm text-amber-600 dark:text-amber-400">
                  No active employees found in {selectedDepartment?.name}
                  {selectedSubDepartment ? ` • ${selectedSubDepartment.name}` : ""}.
                </p>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-medium flex items-center gap-2">
                      <Users className="h-4 w-4 text-primary" />
                      <span>
                        {departmentEmployees.length} active employee
                        {departmentEmployees.length !== 1 ? "s" : ""} in{" "}
                        <span className="text-primary">{selectedDepartment?.name}</span>
                        {selectedSubDepartment && (
                          <span className="text-muted-foreground">
                            {" "}
                            • {selectedSubDepartment.name}
                          </span>
                        )}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => {
                        setExtraKnownEmployees((prev) => {
                          const next = new Map(prev);
                          departmentEmployees.forEach((emp) => next.set(emp.id, emp));
                          return next;
                        });
                        setSelectedEmployeeIds(departmentEmployees.map((e) => e.id));
                        setAssignmentMode("employees");
                      }}
                    >
                      Customize selection
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pr-1">
                    {departmentEmployees.map((emp) => (
                      <Badge key={emp.id} variant="secondary" className="text-xs font-normal">
                        {emp.employeeName} ({emp.employeeId})
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Assign Policy Form */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CalendarIcon className="h-5 w-5" />
            Assign Policy
          </CardTitle>
          <CardDescription>
            {isDefaultPolicy
              ? assignmentMode === "employees"
                ? "Select one or multiple employees and policy to update their permanent default policy"
                : "Select policy to update the permanent default policy for the selected department"
              : assignmentMode === "employees"
                ? "Select one or multiple employees, policy, and date range to assign"
                : "Select policy and date range to assign to the selected department"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-4">
            {/* Row 1: Employees (if employees mode) and Policy */}
            <div
              className={`grid grid-cols-1 ${
                assignmentMode === "employees" ? "md:grid-cols-2" : ""
              } gap-4`}
            >
              {assignmentMode === "employees" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label>
                      Employees <span className="text-red-500">*</span>
                    </Label>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-xs text-primary"
                        onClick={handleSelectAllFiltered}
                        disabled={
                          isPending ||
                          selectingAllFiltered ||
                          filteredEmployeeCount === 0
                        }
                      >
                        {selectingAllFiltered ? (
                          <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                        ) : (
                          <CheckSquare className="h-3 w-3 mr-1" />
                        )}
                        Select All ({filteredEmployeeCount})
                      </Button>
                      {selectedEmployeeIds.length > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs text-muted-foreground hover:text-destructive"
                          onClick={() => setSelectedEmployeeIds([])}
                          disabled={isPending}
                        >
                          Clear ({selectedEmployeeIds.length})
                        </Button>
                      )}
                    </div>
                  </div>
                  {loading ? (
                    <div className="h-10 bg-muted rounded animate-pulse" />
                  ) : (
                    <MultiSelect
                      options={multiSelectOptions}
                      value={selectedEmployeeIds}
                      onValueChange={setSelectedEmployeeIds}
                      onSearch={multiSelectProps.onSearch}
                      onLoadMore={multiSelectProps.onLoadMore}
                      hasMore={multiSelectProps.hasMore}
                      isLoading={multiSelectProps.isLoading}
                      placeholder="Search and select employee(s)..."
                      searchPlaceholder="Search by name or employee ID..."
                      emptyMessage="No employees found"
                      disabled={isPending}
                      maxDisplayedItems={2}
                      showSelectAll={false}
                    />
                  )}
                </div>
              )}

              {/* Policy Selection */}
              <div className="space-y-2">
                <Label className={!hasValidTarget ? "text-muted-foreground" : ""}>
                  Policy <span className="text-red-500">*</span>
                </Label>
                {loading ? (
                  <div className="h-10 bg-muted rounded animate-pulse" />
                ) : (
                  <Select
                    value={selectedPolicyId}
                    onValueChange={setSelectedPolicyId}
                    disabled={isPending || !hasValidTarget}
                  >
                    <SelectTrigger className={!hasValidTarget ? "opacity-50" : ""}>
                      <SelectValue
                        placeholder={
                          hasValidTarget
                            ? "Select policy"
                            : assignmentMode === "department"
                              ? "Select department first"
                              : "Select employee(s) first"
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {policies.map((policy) => (
                        <SelectItem key={policy.id} value={policy.id}>
                          <div className="flex flex-col">
                            <span>{policy.name}</span>
                            <span className="text-xs text-muted-foreground">
                              {policy.startWorkingHours} - {policy.endWorkingHours}
                            </span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            </div>

            {/* Default Policy Checkbox */}
            <div className="flex items-start space-x-2.5 rounded-lg border p-3 bg-muted/30">
              <Checkbox
                id="default-policy-checkbox"
                checked={isDefaultPolicy}
                onCheckedChange={(checked) => {
                  const next = checked === true;
                  setIsDefaultPolicy(next);
                  if (next) {
                    setDateRange({ from: undefined, to: undefined });
                  }
                }}
                disabled={isPending}
                className="mt-0.5"
              />
              <div className="space-y-0.5 leading-none">
                <Label
                  htmlFor="default-policy-checkbox"
                  className="text-sm font-medium cursor-pointer"
                >
                  Set as Default Policy
                </Label>
                <p className="text-xs text-muted-foreground">
                  Updates the employee&apos;s permanent default policy instead of assigning a date-range override.
                </p>
              </div>
            </div>

            {/* Row 2: Date Range */}
            <div className="space-y-2">
              <Label className={!hasValidTarget || isDefaultPolicy ? "text-muted-foreground" : ""}>
                Date Range {!isDefaultPolicy && <span className="text-red-500">*</span>}
              </Label>
              <DateRangePicker
                initialDateFrom={dateRange.from}
                initialDateTo={dateRange.to}
                range={dateRange}
                onUpdate={({ range }) => {
                  setDateRange({ from: range.from, to: range.to });
                }}
                align="start"
                showCompare={false}
                isPreset={false}
                disabledDateRanges={disabledDateRanges}
                placeholder={
                  isDefaultPolicy
                    ? "Disabled when Default Policy is checked"
                    : hasValidTarget
                      ? "Select date range for policy"
                      : assignmentMode === "department"
                        ? "Select department first"
                        : "Select employee(s) first"
                }
                disabled={!hasValidTarget || isDefaultPolicy || isPending}
              />
            </div>

            {/* Selected Info */}
            {(hasValidTarget || selectedPolicy || dateRange.from) && (
              <div className="p-4 bg-muted rounded-lg space-y-2">
                {assignmentMode === "department" && selectedDepartment && (
                  <div className="text-sm">
                    <span className="font-medium">Target Department:</span>{" "}
                    {selectedDepartment.name}
                    {selectedSubDepartment && ` • ${selectedSubDepartment.name}`} (
                    {departmentEmployees.length} employee
                    {departmentEmployees.length !== 1 ? "s" : ""})
                  </div>
                )}

                {assignmentMode === "employees" && selectedEmployeeIds.length === 1 && singleEmployee && (
                  <div className="text-sm">
                    <span className="font-medium">Employee:</span> {singleEmployee.employeeName} (
                    {singleEmployee.employeeId})
                    {singleEmployee.departmentName && (
                      <span className="text-muted-foreground">
                        {" "}
                        • {singleEmployee.departmentName}
                      </span>
                    )}
                  </div>
                )}

                {assignmentMode === "employees" && selectedEmployeeIds.length > 1 && (
                  <div className="text-sm space-y-1.5">
                    <div>
                      <span className="font-medium">Selected Employees:</span>{" "}
                      {selectedEmployeeIds.length} employees
                    </div>
                    <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                      {selectedEmployeeIds.slice(0, 20).map((id) => {
                        const emp = resolveEmployee(id);
                        return (
                          <Badge key={id} variant="outline" className="text-xs bg-background gap-1">
                            {emp ? `${emp.employeeName} (${emp.employeeId})` : id}
                            <X
                              className="h-3 w-3 cursor-pointer hover:text-destructive"
                              onClick={() =>
                                setSelectedEmployeeIds((prev) => prev.filter((item) => item !== id))
                              }
                            />
                          </Badge>
                        );
                      })}
                      {selectedEmployeeIds.length > 20 && (
                        <Badge variant="secondary" className="text-xs">
                          +{selectedEmployeeIds.length - 20} more
                        </Badge>
                      )}
                    </div>
                  </div>
                )}

                {selectedPolicy && (
                  <div className="text-sm">
                    <span className="font-medium">Policy:</span> {selectedPolicy.name} (
                    {selectedPolicy.startWorkingHours} - {selectedPolicy.endWorkingHours})
                  </div>
                )}

                {isDefaultPolicy && (
                  <div className="text-sm text-primary font-medium">
                    Mode: Permanent Default Policy Update (no date range)
                  </div>
                )}

                {!isDefaultPolicy && dateRange.from && (
                  <div className="text-sm">
                    <span className="font-medium">Period:</span>{" "}
                    {format(dateRange.from, "MMM d, yyyy")}
                    {dateRange.to &&
                      dateRange.to.getTime() !== dateRange.from.getTime() &&
                      ` - ${format(dateRange.to, "MMM d, yyyy")}`}
                  </div>
                )}
              </div>
            )}

            {/* Overlap Warning Preview for Multi / Department */}
            {!isDefaultPolicy && targetEmployeeIds.length > 1 && overlappingTargetCount > 0 && (
              <Alert className="border-amber-500/40 bg-amber-50/60 dark:bg-amber-950/20">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <AlertTitle className="text-amber-800 dark:text-amber-300">
                  Overlapping Assignments Detected
                </AlertTitle>
                <AlertDescription className="text-amber-700 dark:text-amber-400">
                  {overlappingTargetCount === targetEmployeeIds.length
                    ? `All ${targetEmployeeIds.length} targeted employees already have overlapping policy assignments in this date range.`
                    : `${overlappingTargetCount} of ${targetEmployeeIds.length} targeted employees already have overlapping assignments in this date range and will be skipped automatically.`}
                </AlertDescription>
              </Alert>
            )}

            {/* Assign Button */}
            <Button
              onClick={handleAssignPolicy}
              disabled={
                isPending || !hasValidTarget || !selectedPolicyId || (!isDefaultPolicy && !dateRange.from)
              }
              className="w-full md:w-auto"
            >
              {isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              <Plus className="h-4 w-4 mr-2" />
              {assignButtonLabel}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Skipped Employees Summary from Last Bulk Assignment */}
      {lastSkippedResult && lastSkippedResult.skipped.length > 0 && (
        <Alert className="mb-6 border-amber-500/40 bg-amber-50/50 dark:bg-amber-950/20">
          <AlertTriangle className="h-4 w-4 text-amber-600" />
          <div className="flex items-start justify-between gap-2 col-start-2">
            <div className="space-y-1.5">
              <AlertTitle className="text-amber-800 dark:text-amber-300">
                {lastSkippedResult.createdCount > 0
                  ? `Assigned "${lastSkippedResult.policyName}" to ${lastSkippedResult.createdCount} employee(s), ${lastSkippedResult.skipped.length} skipped`
                  : `Could not assign "${lastSkippedResult.policyName}" — ${lastSkippedResult.skipped.length} employee(s) skipped`}
              </AlertTitle>
              <AlertDescription className="text-amber-700 dark:text-amber-400">
                <p className="mb-1.5">
                  The following employees already have overlapping policy assignments for the selected dates:
                </p>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {lastSkippedResult.skipped.map((s) => (
                    <Badge key={s.employeeId} variant="outline" className="text-xs bg-background">
                      {s.employeeName} ({s.employeeCode})
                    </Badge>
                  ))}
                </div>
              </AlertDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0"
              onClick={() => setLastSkippedResult(null)}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </Alert>
      )}

      {/* Targeted Employee(s)' Assigned Policies */}
      {targetEmployeeIds.length > 0 && (
        <Card className="border-primary/20">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-lg flex items-center gap-2">
                  <CalendarIcon className="h-4 w-4 text-primary" />
                  {singleEmployee
                    ? `${singleEmployee.employeeName}'s Assigned Policies`
                    : assignmentMode === "department" && selectedDepartment
                      ? `${selectedDepartment.name}'s Assigned Policies`
                      : `Selected Employees' Assigned Policies`}
                </CardTitle>
                <CardDescription className="mt-1">
                  {scopedAssignments.length === 0
                    ? "No policies assigned yet. Select a policy and date range above."
                    : `${scopedAssignments.length} policy assignment${scopedAssignments.length !== 1 ? "s" : ""}`}
                </CardDescription>
              </div>
              {singleEmployeeId && singleEmployeeDetail?.workingHoursPolicyName && (
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Default Policy</p>
                  <p className="text-sm font-medium">
                    {singleEmployeeDetail.workingHoursPolicyName}
                  </p>
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {scopedAssignments.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                <CalendarIcon className="h-12 w-12 mx-auto mb-3 opacity-20" />
                <p className="text-sm">No custom policy assignments</p>
                <p className="text-xs mt-1">
                  Assign policies above to override the default for specific date ranges
                </p>
              </div>
            ) : (
              <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
                {scopedAssignments
                  .slice()
                  .sort(
                    (a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime()
                  )
                  .map((assignment) => {
                    const policy = policies.find((p) => p.id === assignment.policyId);
                    return (
                      <div
                        key={assignment.id}
                        className="flex items-center justify-between p-3 rounded-lg border bg-card hover:bg-accent/50 transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-1 rounded-full bg-primary" />
                          <div>
                            <p className="font-medium text-sm">
                              {assignment.policyName}
                              {!singleEmployeeId && (
                                <span className="font-normal text-muted-foreground">
                                  {" "}
                                  • {assignment.employeeName}
                                  {assignment.employeeCode ? ` (${assignment.employeeCode})` : ""}
                                </span>
                              )}
                            </p>
                            {policy && (
                              <p className="text-xs text-muted-foreground">
                                {policy.startWorkingHours} - {policy.endWorkingHours}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-4">
                          <div className="text-right">
                            <p className="text-sm font-medium">
                              {format(parseISO(assignment.startDate), "MMM d")} -{" "}
                              {format(parseISO(assignment.endDate), "MMM d, yyyy")}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {Math.ceil(
                                (new Date(assignment.endDate).getTime() -
                                  new Date(assignment.startDate).getTime()) /
                                  (1000 * 60 * 60 * 24)
                              ) + 1}{" "}
                              days
                            </p>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive"
                            onClick={() => setDeleteId(assignment.id)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* All Assignments Summary - Always visible */}
      <Card className="mt-6">
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <CardTitle>All Assignments Summary</CardTitle>
              <CardDescription>Overview of all policy assignments</CardDescription>
            </div>
            {assignments.length > 0 && (
              <div className="relative w-full sm:w-64">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  value={assignmentSearch}
                  onChange={(e) => setAssignmentSearch(e.target.value)}
                  placeholder="Search employee or policy..."
                  className="pl-8 h-9"
                />
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {filteredSummaryAssignments.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <CalendarIcon className="h-12 w-12 mx-auto mb-3 opacity-20" />
              <p className="text-sm">
                {assignments.length === 0
                  ? "No policy assignments found"
                  : "No matching policy assignments found"}
              </p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Policy</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead className="w-[100px]">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredSummaryAssignments.map((assignment) => (
                  <TableRow key={assignment.id}>
                    <TableCell className="font-medium">
                      {assignment.employeeName}
                      {assignment.employeeCode ? (
                        <span className="text-muted-foreground font-normal">
                          {" "}
                          ({assignment.employeeCode})
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell>{assignment.policyName}</TableCell>
                    <TableCell>
                      {format(parseISO(assignment.startDate), "MMM d, yyyy")} -{" "}
                      {format(parseISO(assignment.endDate), "MMM d, yyyy")}
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setDeleteId(assignment.id)}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={!!deleteId} onOpenChange={() => setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Assignment?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove the policy assignment. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteId && handleDeleteAssignment(deleteId)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
