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
import {
  createWarningColumns,
  type AttendanceWarningRow,
} from "./columns";
import type {
  AttendanceWarningReportItem,
  AttendanceWarningsSummary,
} from "@/lib/actions/attendance-warnings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Autocomplete } from "@/components/ui/autocomplete";
import { MonthYearPicker } from "@/components/ui/month-year-picker";
import {
  type Department,
  getSubDepartmentsByDepartment,
  type SubDepartment,
} from "@/lib/actions/department";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { MultiSelect } from "@/components/ui/multi-select";
import { useEmployeeDropdown } from "@/hooks/use-employee-dropdown";
import { DirectionalTransition } from "@/components/layouts/directional-transition";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Download,
  MailWarning,
} from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";

interface AttendanceWarningsReportProps {
  initialData: AttendanceWarningReportItem[];
  initialSummary: AttendanceWarningsSummary;
  departments: Department[];
}

export function AttendanceWarningsReport({
  initialData,
  initialSummary,
  departments: initialDepartments,
}: AttendanceWarningsReportProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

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
  const [selectedYearMonth, setSelectedYearMonth] = useState<string>(
    searchParams.get("yearMonth") || "",
  );
  const [selectedStatus, setSelectedStatus] = useState<"all" | "read" | "unread">(
    (searchParams.get("status") as "all" | "read" | "unread") || "all",
  );
  const [subDepartments, setSubDepartments] = useState<SubDepartment[]>([]);
  const [loadingSubDepartments, setLoadingSubDepartments] = useState(false);
  const [selectedLetter, setSelectedLetter] =
    useState<AttendanceWarningRow | null>(null);

  const { isInitialLoading, multiSelectProps } = useEmployeeDropdown({
    departmentId: selectedDepartment,
    subDepartmentId: selectedSubDepartment,
    selectedIds: selectedEmployeeIds,
  });

  const updateFilters = (updates: {
    employeeIds?: string[];
    departmentId?: string;
    subDepartmentId?: string;
    yearMonth?: string;
    status?: "all" | "read" | "unread";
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

    if (updates.yearMonth !== undefined) {
      if (!updates.yearMonth) {
        params.delete("yearMonth");
      } else {
        params.set("yearMonth", updates.yearMonth);
      }
    }

    if (updates.status !== undefined) {
      if (updates.status === "all") {
        params.delete("status");
      } else {
        params.set("status", updates.status);
      }
    }

    startTransition(() => {
      addTransitionType("nav-forward");
      router.push(`/hr/attendance/warnings?${params.toString()}`);
    });
  };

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

  const data: AttendanceWarningRow[] = useMemo(
    () =>
      initialData.map((item, idx) => ({
        ...item,
        sNo: idx + 1,
      })),
    [initialData],
  );

  const columns = useMemo(
    () => createWarningColumns((row) => setSelectedLetter(row)),
    [],
  );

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

  const statusOptions = [
    { value: "all", label: "All Statuses" },
    { value: "unread", label: "Unread / Pending Acknowledgement" },
    { value: "read", label: "Read / Acknowledged" },
  ];

  const handleExportCsv = () => {
    if (data.length === 0) {
      toast.error("No warning records to export");
      return;
    }

    const headers = [
      "S.No",
      "Employee ID",
      "Employee Name",
      "Department",
      "Sub Department",
      "Designation",
      "Month",
      "Late Count",
      "Late Dates",
      "Status",
      "Read At",
      "Push Sent",
      "Push Sent At",
      "Issued At",
    ];

    const escapeCsv = (val: unknown) => {
      const str = String(val ?? "");
      if (str.includes(",") || str.includes('"') || str.includes("\n")) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const rows = data.map((row) => [
      row.sNo,
      row.employeeId,
      row.employeeName,
      row.departmentName || "-",
      row.subDepartmentName || "-",
      row.designationName || "-",
      row.yearMonth,
      row.lateCount,
      (row.lateDates || []).join("; "),
      row.isRead ? "Read / Acknowledged" : "Unread",
      row.readAt ? format(new Date(row.readAt), "yyyy-MM-dd HH:mm") : "",
      row.pushSent ? "Yes" : "No",
      row.pushSentAt ? format(new Date(row.pushSentAt), "yyyy-MM-dd HH:mm") : "",
      format(new Date(row.issuedAt), "yyyy-MM-dd HH:mm"),
    ]);

    const csv = [headers, ...rows]
      .map((line) => line.map(escapeCsv).join(","))
      .join("\n");

    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `attendance-warning-letters-${selectedYearMonth || "all"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${data.length} warning records`);
  };

  return (
    <DirectionalTransition>
      <div className="space-y-6 w-full max-w-full overflow-x-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">
              Late Arrival Warning Letters Report
            </h2>
            <p className="text-muted-foreground">
              Track formal warning letters sent to employees on 2 late arrivals and their acknowledgement status
            </p>
          </div>
          <Button
            variant="outline"
            onClick={handleExportCsv}
            disabled={data.length === 0}
            className="border-emerald-600/30 text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/30"
          >
            <Download className="h-4 w-4 mr-2" />
            Export CSV
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                Total Warnings Issued
              </CardTitle>
              <AlertTriangle className="h-4 w-4 text-amber-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{initialSummary.total}</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                Read / Acknowledged
              </CardTitle>
              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-emerald-600">
                {initialSummary.read}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                Unread / Pending
              </CardTitle>
              <MailWarning className="h-4 w-4 text-rose-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-rose-600">
                {initialSummary.unread}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                Firebase Push Delivered
              </CardTitle>
              <Bell className="h-4 w-4 text-blue-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{initialSummary.pushSent}</div>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardContent className="pt-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-2">
                <Label>Department</Label>
                <Autocomplete
                  options={departmentOptions}
                  value={selectedDepartment}
                  onValueChange={(value) => {
                    setSelectedDepartment(value || "all");
                    setSelectedSubDepartment("all");
                    updateFilters({ departmentId: value || "all", subDepartmentId: "all" });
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
                  placeholder="All Sub Departments"
                  searchPlaceholder="Search sub department..."
                  emptyMessage="No sub departments found"
                  disabled={
                    selectedDepartment === "all" || loadingSubDepartments
                  }
                  isLoading={loadingSubDepartments}
                />
              </div>

              <div className="space-y-2">
                <Label>Month</Label>
                <MonthYearPicker
                  value={selectedYearMonth}
                  onChange={(value) => {
                    const val = Array.isArray(value) ? value[0] || "" : value;
                    setSelectedYearMonth(val);
                    updateFilters({ yearMonth: val });
                  }}
                  placeholder="All Months"
                />
              </div>

              <div className="space-y-2">
                <Label>Acknowledgement Status</Label>
                <Autocomplete
                  options={statusOptions}
                  value={selectedStatus}
                  onValueChange={(value) => {
                    const next =
                      (value as "all" | "read" | "unread") || "all";
                    setSelectedStatus(next);
                    updateFilters({ status: next });
                  }}
                  placeholder="All Statuses"
                  searchPlaceholder="Filter status..."
                  emptyMessage="No option found"
                />
              </div>

              <div className="space-y-2 md:col-span-2 lg:col-span-4">
                <Label>Employees</Label>
                {isInitialLoading ? (
                  <div className="h-10 bg-muted rounded-md animate-pulse" />
                ) : (
                  <MultiSelect
                    options={multiSelectProps.options}
                    value={selectedEmployeeIds}
                    onValueChange={(ids) => {
                      setSelectedEmployeeIds(ids);
                      updateFilters({ employeeIds: ids });
                    }}
                    onSearch={multiSelectProps.onSearch}
                    onLoadMore={multiSelectProps.onLoadMore}
                    hasMore={multiSelectProps.hasMore}
                    isLoading={multiSelectProps.isLoading}
                    placeholder="All Employees"
                    searchPlaceholder="Search by name or employee ID..."
                    emptyMessage={
                      multiSelectProps.isLoading
                        ? "Loading employees..."
                        : "No employees found"
                    }
                    showSelectAll={false}
                  />
                )}
              </div>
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
            tableId="attendance-warnings-report"
          />
        </div>
      </div>

      <Dialog
        open={!!selectedLetter}
        onOpenChange={(open) => {
          if (!open) setSelectedLetter(null);
        }}
      >
        <DialogContent
          noScroll
          className="w-[95vw] sm:max-w-2xl max-h-[85vh] overflow-y-auto p-6"
        >
          <DialogHeader className="pr-8 pb-3 border-b text-left">
            <DialogTitle className="flex items-center gap-2 text-lg">
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-500" />
              <span>{selectedLetter?.title || "IVAR WARNING LETTER"}</span>
            </DialogTitle>
            <DialogDescription className="text-sm">
              {selectedLetter && (
                <span>
                  {selectedLetter.employeeName} ({selectedLetter.employeeId}) •{" "}
                  {selectedLetter.departmentName || "-"} • Month:{" "}
                  {selectedLetter.yearMonth}
                </span>
              )}
            </DialogDescription>
          </DialogHeader>

          {selectedLetter && (
            <div className="space-y-4 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">
                  Late Count: {selectedLetter.lateCount}
                </Badge>
                {selectedLetter.isRead ? (
                  <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:text-emerald-300">
                    Acknowledged{" "}
                    {selectedLetter.readAt
                      ? `on ${format(new Date(selectedLetter.readAt), "dd MMM yyyy, hh:mm a")}`
                      : ""}
                  </Badge>
                ) : (
                  <Badge className="bg-rose-100 text-rose-800 hover:bg-rose-100 dark:bg-rose-900/30 dark:text-rose-300">
                    Pending Acknowledgement
                  </Badge>
                )}
              </div>

              {selectedLetter.lateDates?.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="font-medium text-muted-foreground mr-1">
                    Late Dates:
                  </span>
                  {selectedLetter.lateDates.map((d) => (
                    <Badge key={d} variant="secondary" className="font-mono text-[11px]">
                      {d}
                    </Badge>
                  ))}
                </div>
              )}

              <div className="rounded-lg border bg-muted/30 p-5 whitespace-pre-wrap break-words text-sm leading-7 text-foreground">
                {selectedLetter.message}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </DirectionalTransition>
  );
}
