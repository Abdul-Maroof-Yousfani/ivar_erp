"use client";

import { useRouter, useSearchParams } from "next/navigation";
import {
  useState,
  useMemo,
  useEffect,
  startTransition,
  addTransitionType,
} from "react";
import DataTable from "@/components/common/data-table";
import { columns } from "./columns";
import type { AttendanceProgressRow } from "./columns";
import type { AttendanceProgress } from "@/lib/actions/attendance";
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Autocomplete } from "@/components/ui/autocomplete";
import { DateRangePicker, DateRange } from "@/components/ui/date-range-picker";
import { type Department } from "@/lib/actions/department";
import {
  getSubDepartmentsByDepartment,
  type SubDepartment,
} from "@/lib/actions/department";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ChevronDown, Download } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";
import { MultiSelect } from "@/components/ui/multi-select";
import { useEmployeeDropdown } from "@/hooks/use-employee-dropdown";
import { useAuth } from "@/components/providers/auth-provider";
import { DirectionalTransition } from "@/components/layouts/directional-transition";

interface AttendanceProgressSummaryProps {
  initialData: AttendanceProgress[];
  departments: Department[];
  newItemId?: string;
}

// Column selection options - defined outside component as constant
const COLUMN_OPTIONS = [
  { value: "sNo", label: "S.no" },
  { value: "employee", label: "Employee" },
  { value: "empDetail", label: "Emp Detail" },
  { value: "days", label: "Days" },
  { value: "scheduleDays", label: "Schedule Days" },
  { value: "offDays", label: "Off Days" },
  { value: "present", label: "Present" },
  { value: "presentOnHoliday", label: "Present On Holiday" },
  { value: "leaves", label: "Leaves" },
  { value: "absents", label: "Absents" },
  { value: "late", label: "Late" },
  { value: "halfDay", label: "Half Day" },
  { value: "shortDays", label: "Short Days" },
  { value: "scheduleTime", label: "Schedule Time" },
  { value: "actualWorkedTime", label: "Actual Worked Time" },
  { value: "breakTime", label: "Break Time" },
  { value: "absentTime", label: "Absent Time" },
  { value: "overtimeBeforeTime", label: "Overtime Before Time" },
  { value: "overtimeAfterTime", label: "Overtime After Time" },
  { value: "shortExcessTime", label: "Short Excess Time" },
] as const;

type CsvColumnConfig = {
  header: string;
  getValue: (row: AttendanceProgressRow) => string | number;
};

const CSV_COLUMN_MAP: Record<string, CsvColumnConfig[]> = {
  sNo: [{ header: "#", getValue: (row) => row.sNo }],
  employee: [{ header: "Employee", getValue: (row) => row.employeeName || "-" }],
  empDetail: [
    { header: "Employee ID", getValue: (row) => row.employeeId || "-" },
    { header: "Department", getValue: (row) => row.departmentName || "-" },
    { header: "Sub Department", getValue: (row) => row.subDepartmentName || "-" },
    { header: "Designation", getValue: (row) => row.designationName || "-" },
  ],
  days: [{ header: "Days", getValue: (row) => row.days ?? 0 }],
  scheduleDays: [{ header: "Scheduled Days", getValue: (row) => row.scheduleDays ?? 0 }],
  offDays: [{ header: "Off Days", getValue: (row) => row.offDays ?? 0 }],
  present: [{ header: "Present", getValue: (row) => row.present ?? 0 }],
  presentOnHoliday: [{ header: "Holiday Work", getValue: (row) => row.presentOnHoliday ?? 0 }],
  leaves: [{ header: "Leaves", getValue: (row) => row.leaves ?? 0 }],
  absents: [{ header: "Absent", getValue: (row) => row.absents ?? 0 }],
  late: [{ header: "Late", getValue: (row) => row.late ?? 0 }],
  halfDay: [{ header: "Half Day", getValue: (row) => row.halfDay ?? 0 }],
  shortDays: [{ header: "Short Days", getValue: (row) => row.shortDays ?? 0 }],
  scheduleTime: [{ header: "Scheduled Time", getValue: (row) => row.scheduleTime || "0h" }],
  actualWorkedTime: [{ header: "Worked Time", getValue: (row) => row.actualWorkedTime || "0h" }],
  breakTime: [{ header: "Break Time", getValue: (row) => row.breakTime || "0h" }],
  absentTime: [{ header: "Absent Time", getValue: (row) => row.absentTime || "0h" }],
  overtimeBeforeTime: [{ header: "OT Before", getValue: (row) => row.overtimeBeforeTime || "0h" }],
  overtimeAfterTime: [{ header: "OT After", getValue: (row) => row.overtimeAfterTime || "0h" }],
  shortExcessTime: [{ header: "Short/Excess Time", getValue: (row) => row.shortExcessTime || "0h" }],
};

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = String(value ?? "");
  return `"${str.replace(/"/g, '""')}"`;
}

export function AttendanceProgressSummary({
  initialData,
  departments: initialDepartments,
  newItemId,
}: AttendanceProgressSummaryProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, isAdmin } = useAuth();

  // Initialize from URL params or defaults
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>(
    () => {
      const employeeId = searchParams.get("employeeId");
      return employeeId ? employeeId.split(",") : [];
    },
  );
  const [selectedDepartment, setSelectedDepartment] = useState<string>(
    searchParams.get("departmentId") || "all",
  );
  const [selectedSubDepartment, setSelectedSubDepartment] = useState<string>(
    searchParams.get("subDepartmentId") || "all",
  );
  const [subDepartments, setSubDepartments] = useState<SubDepartment[]>([]);
  const [loadingSubDepartments, setLoadingSubDepartments] = useState(false);
  const [selectedColumns, setSelectedColumns] = useState<string[]>(
    COLUMN_OPTIONS.map((col) => col.value),
  );
  const [columnPopoverOpen, setColumnPopoverOpen] = useState(false);

  const getInitialDateRange = (): DateRange => {
    const dateFrom = searchParams.get("dateFrom");
    const dateTo = searchParams.get("dateTo");
    return {
      from: dateFrom
        ? new Date(dateFrom)
        : new Date(new Date().getFullYear(), new Date().getMonth(), 1),
      to: dateTo ? new Date(dateTo) : new Date(),
    };
  };

  const [dateRange, setDateRange] = useState<DateRange>(getInitialDateRange());

  const { getEmployee, isInitialLoading, multiSelectProps } = useEmployeeDropdown({
    departmentId: selectedDepartment,
    subDepartmentId: selectedSubDepartment,
    selectedIds: selectedEmployeeIds,
  });

  // Handle user-specific view restriction
  useEffect(() => {
    if (user && !isAdmin() && user.employeeId) {
      // If regular user (not admin), force their employee ID
      setSelectedEmployeeIds([user.employeeId]);
      setSelectedDepartment("all");
      setSelectedSubDepartment("all");
    }
  }, [user, isAdmin]);

  // Update URL params when filters change to trigger server refetch
  const updateFilters = (updates: {
    employeeIds?: string[];
    departmentId?: string;
    subDepartmentId?: string;
    dateFrom?: Date;
    dateTo?: Date;
  }) => {
    const params = new URLSearchParams(searchParams.toString());

    if (updates.employeeIds !== undefined) {
      if (updates.employeeIds.length === 0) {
        params.delete("employeeId");
      } else {
        params.set("employeeId", updates.employeeIds.join(","));
      }
    }

    if (updates.departmentId !== undefined) {
      if (updates.departmentId === "all") {
        params.delete("departmentId");
      } else {
        params.set("departmentId", updates.departmentId);
      }
    }

    if (updates.subDepartmentId !== undefined) {
      if (updates.subDepartmentId === "all") {
        params.delete("subDepartmentId");
      } else {
        params.set("subDepartmentId", updates.subDepartmentId);
      }
    }

    if (updates.dateFrom) {
      params.set("dateFrom", updates.dateFrom.toISOString());
    }

    if (updates.dateTo) {
      params.set("dateTo", updates.dateTo.toISOString());
    }

    startTransition(() => {
      addTransitionType("nav-forward");
      router.push(`/hr/attendance/summary?${params.toString()}`);
    });
  };

  // Fetch sub-departments when department changes
  useEffect(() => {
    if (selectedDepartment === "all" || !selectedDepartment) {
      setSubDepartments([]);
      setSelectedSubDepartment("all");
      return;
    }

    const fetchSubDepartments = async () => {
      try {
        setLoadingSubDepartments(true);
        const result = await getSubDepartmentsByDepartment(selectedDepartment);
        if (result.status && result.data) {
          setSubDepartments(result.data);
        }
      } catch (error) {
        console.error("Error fetching sub-departments:", error);
      } finally {
        setLoadingSubDepartments(false);
      }
    };

    fetchSubDepartments();
  }, [selectedDepartment]);

  // Filter data based on selected filters
  const filteredData = useMemo(() => {
    let filtered = initialData;

    if (selectedEmployeeIds.length > 0) {
      const selectedEmployeeIdValues = selectedEmployeeIds
        .map((id) => getEmployee(id)?.employeeId)
        .filter(Boolean);

      filtered = filtered.filter((item) =>
        selectedEmployeeIdValues.includes(item.employeeId),
      );
    }

    if (selectedDepartment !== "all") {
      const selectedDept = initialDepartments.find(
        (d) => d.id === selectedDepartment,
      );
      if (selectedDept) {
        filtered = filtered.filter(
          (item) => item.department === selectedDept.id,
        );
      }
    }

    if (selectedSubDepartment !== "all" && selectedSubDepartment) {
      filtered = filtered.filter(
        (item) => item.subDepartment === selectedSubDepartment,
      );
    }

    return filtered;
  }, [
    initialData,
    selectedEmployeeIds,
    selectedDepartment,
    selectedSubDepartment,
    getEmployee,
    initialDepartments,
  ]);

  // Transform data for DataTable
  const data: AttendanceProgressRow[] = filteredData.map((item, index) => ({
    ...item,
    id: item.id || `row-${index}`,
    sNo: index + 1,
  }));
  console.log(data);
  // Prepare filter options
  const departmentOptions = [
    { value: "all", label: "All Departments" },
    ...initialDepartments.map((dept) => ({
      value: dept.id,
      label: dept.name,
    })),
  ];

  const subDepartmentOptions = [
    { value: "all", label: "All Sub Departments" },
    ...subDepartments.map((subDept) => ({
      value: subDept.id,
      label: subDept.name,
    })),
  ];

  const handleEmployeeChange = (newIds: string[]) => {
    setSelectedEmployeeIds(newIds);
    updateFilters({ employeeIds: newIds });
  };

  const handleExportCSV = () => {
    if (data.length === 0) {
      toast.error("No data to export");
      return;
    }

    const activeColumns = COLUMN_OPTIONS.filter((col) =>
      selectedColumns.includes(col.value),
    ).flatMap((col) => CSV_COLUMN_MAP[col.value] || []);

    if (activeColumns.length === 0) {
      toast.error("Please select at least one column to export");
      return;
    }

    const headers = activeColumns.map((col) => escapeCsvCell(col.header));
    const rows = data.map((row) =>
      activeColumns.map((col) => escapeCsvCell(col.getValue(row))).join(","),
    );

    const csvContent = "\uFEFF" + [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;

    const fromStr = dateRange.from
      ? format(dateRange.from, "yyyy-MM-dd")
      : "start";
    const toStr = dateRange.to ? format(dateRange.to, "yyyy-MM-dd") : "end";
    link.download = `attendance_progress_summary_${fromStr}_to_${toStr}.csv`;

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success("CSV exported successfully");
  };

  return (
    <DirectionalTransition>
      <div className="space-y-6 w-full max-w-full overflow-x-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">
              View Employee Attendance Progress Summary
            </h2>
            <p className="text-muted-foreground">
              View detailed attendance progress for employees
            </p>
          </div>
          <Button
            variant="outline"
            onClick={handleExportCSV}
            disabled={data.length === 0}
          >
            <Download className="h-4 w-4 mr-2" />
            Export CSV
          </Button>
        </div>

        <Card>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {isAdmin() && (
                <>
                  <div className="space-y-2">
                    <Label>Department</Label>
                    <Autocomplete
                      options={departmentOptions}
                      value={selectedDepartment}
                      onValueChange={(value) => {
                        setSelectedDepartment(value || "all");
                        setSelectedSubDepartment("all");
                        updateFilters({ departmentId: value || "all" });
                      }}
                      placeholder="All Departments"
                      searchPlaceholder="Search department..."
                      emptyMessage="No departments found"
                    />
                  </div>

                  <div className="space-y-2">
                    <Label>Sub Department</Label>
                    <Autocomplete
                      options={subDepartmentOptions}
                      value={selectedSubDepartment}
                      onValueChange={(value) => {
                        const newValue = value || "all";
                        setSelectedSubDepartment(newValue);
                        updateFilters({ subDepartmentId: newValue });
                      }}
                      placeholder={
                        selectedDepartment === "all"
                          ? "All Sub Departments"
                          : "Select sub department"
                      }
                      searchPlaceholder="Search sub department..."
                      emptyMessage="No sub departments found"
                      disabled={
                        selectedDepartment === "all" || loadingSubDepartments
                      }
                      isLoading={loadingSubDepartments}
                    />
                  </div>

                  <div className="space-y-2 md:col-span-2">
                    <Label>Employees</Label>
                    {isInitialLoading ? (
                      <div className="h-10 bg-muted rounded-md animate-pulse" />
                    ) : (
                      <MultiSelect
                        options={multiSelectProps.options}
                        value={selectedEmployeeIds}
                        onValueChange={handleEmployeeChange}
                        onSearch={multiSelectProps.onSearch}
                        onLoadMore={multiSelectProps.onLoadMore}
                        hasMore={multiSelectProps.hasMore}
                        isLoading={multiSelectProps.isLoading}
                        placeholder="All Employees"
                        searchPlaceholder="Search by name or employee ID..."
                        emptyMessage={multiSelectProps.isLoading ? "Loading employees..." : "No employees found"}
                        showSelectAll={false}
                      />
                    )}
                  </div>
                </>
              )}

              <div className="space-y-2 md:col-span-2">
                <Label>Date Range</Label>
                <DateRangePicker
                  initialDateFrom={dateRange.from}
                  initialDateTo={dateRange.to}
                  showCompare={false}
                  onUpdate={(values) => {
                    if (values.range) {
                      setDateRange(values.range);
                      updateFilters({
                        dateFrom: values.range.from,
                        dateTo: values.range.to,
                      });
                    }
                  }}
                />
              </div>
            </div>

            <div className="space-y-2 md:col-span-2">
              <Label>Select Columns</Label>
              <Popover
                open={columnPopoverOpen}
                onOpenChange={setColumnPopoverOpen}
              >
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    role="combobox"
                    className="w-full justify-between"
                  >
                    {selectedColumns.length === COLUMN_OPTIONS.length
                      ? "All Columns Selected"
                      : `${selectedColumns.length} Column${
                          selectedColumns.length !== 1 ? "s" : ""
                        } Selected`}
                    <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[300px] p-0" align="start">
                  <div className="p-4 space-y-2">
                    <div className="flex items-center justify-between border-b pb-2">
                      <Label className="text-sm font-semibold">
                        Select Columns
                      </Label>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => {
                          if (
                            selectedColumns.length === COLUMN_OPTIONS.length
                          ) {
                            setSelectedColumns([]);
                          } else {
                            setSelectedColumns(
                              COLUMN_OPTIONS.map((col) => col.value),
                            );
                          }
                        }}
                      >
                        {selectedColumns.length === COLUMN_OPTIONS.length
                          ? "Deselect All"
                          : "Select All"}
                      </Button>
                    </div>
                    <ScrollArea className="h-[300px]">
                      <div className="space-y-2 p-2">
                        {COLUMN_OPTIONS.map((col) => (
                          <div
                            key={col.value}
                            className="flex items-center space-x-2"
                          >
                            <Checkbox
                              id={col.value}
                              checked={selectedColumns.includes(col.value)}
                              onCheckedChange={(checked) => {
                                if (checked) {
                                  setSelectedColumns([
                                    ...selectedColumns,
                                    col.value,
                                  ]);
                                } else {
                                  setSelectedColumns(
                                    selectedColumns.filter(
                                      (c) => c !== col.value,
                                    ),
                                  );
                                }
                              }}
                            />
                            <label
                              htmlFor={col.value}
                              className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer flex-1"
                            >
                              {col.label}
                            </label>
                          </div>
                        ))}
                      </div>
                    </ScrollArea>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
          </CardContent>
        </Card>

        <div className="w-full max-w-full overflow-x-hidden">
          <DataTable
            columns={columns}
            data={data}
            searchFields={[
              { key: "employeeName", label: "Employee" },
              { key: "employeeId", label: "Employee ID" },
            ]}
            tableId="attendance-progress-summary"
          />
        </div>
      </div>
    </DirectionalTransition>
  );
}
