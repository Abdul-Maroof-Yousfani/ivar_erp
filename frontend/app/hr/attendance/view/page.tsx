"use client";

import { useState, useEffect, useMemo, Suspense, startTransition, addTransitionType } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Autocomplete } from "@/components/ui/autocomplete";
import { MultiSelect } from "@/components/ui/multi-select";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateRangePicker, DateRange } from "@/components/ui/date-range-picker";
import { toast } from "sonner";
import {
  Loader2,
  Download,
  CalendarDays,
  Clock,
  UserCircle,
  Users,
  Edit2,
  Check,
  X,
  ChevronDown,
  ChevronRight,
  Search,
} from "lucide-react";
import { TimePicker } from "@/components/ui/time-picker";
import { getDepartments, getSubDepartmentsByDepartment, type Department, type SubDepartment } from "@/lib/actions/department";
import { getAttendances, updateAttendance, createAttendance, type Attendance } from "@/lib/actions/attendance";
import { useEmployeeDropdown } from "@/hooks/use-employee-dropdown";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { format, isWeekend } from "date-fns";
import { getHolidays } from "@/lib/actions/holiday";
import { DirectionalTransition } from "@/components/layouts/directional-transition";
import { useAuth } from "@/components/providers/auth-provider";

interface Holiday {
  id: string;
  name: string;
  dateFrom: string;
  dateTo: string;
  status: string;
}

type AttendanceStatus =
  | "present"
  | "absent"
  | "holiday"
  | "weekly-off"
  | "leave"
  | "late"
  | "half-day"
  | "not-joined";

interface DailyAttendanceRecord {
  rowKey: string;
  serialNo: number;
  employeeUuid: string;
  employeeCode: string;
  employeeName: string;
  departmentName: string;
  subDepartmentName: string;
  date: Date;
  dayOfWeek: string;
  status: AttendanceStatus;
  attendanceId?: string | null;
  checkIn?: string | null;
  checkOut?: string | null;
  workingHours?: number | null;
  overtimeHours?: number | null;
  isHoliday: boolean;
  holidayName?: string;
  isWeeklyOff: boolean;
  isOvertime: boolean;
  notes?: string | null;
}

interface EmployeeStats {
  totalDays: number;
  present: number;
  absent: number;
  holidays: number;
  weeklyOffs: number;
  leaves: number;
  late: number;
  overtime: number;
  totalWorkingHours: number;
  totalOvertimeHours: number;
}

interface EmployeeGroup {
  employeeUuid: string;
  employeeCode: string;
  employeeName: string;
  departmentName: string;
  subDepartmentName: string;
  records: DailyAttendanceRecord[];
  stats: EmployeeStats;
}

function parseCalendarDate(dateInput: string | Date): Date {
  const iso = typeof dateInput === "string" ? dateInput : dateInput.toISOString();
  const [year, month, day] = iso.split("T")[0].split("-").map(Number);
  return new Date(year, month - 1, day);
}

function formatTimeInputValue(time: string | null | undefined): string {
  if (!time) return "";
  try {
    const d = new Date(time);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  } catch {
    return "";
  }
}

function formatStatusLabel(record: DailyAttendanceRecord): string {
  if (record.isOvertime) {
    return `Overtime (${record.isHoliday ? "Holiday" : "Off Day"})`;
  }
  switch (record.status) {
    case "present":
      return "Present";
    case "absent":
      return "Absent";
    case "holiday":
      return record.holidayName ? `Holiday (${record.holidayName})` : "Holiday";
    case "weekly-off":
      return "Weekly Off";
    case "leave":
      return "On Leave";
    case "late":
      return "Late";
    case "half-day":
      return "Half Day";
    case "not-joined":
      return "Not Joined";
    default:
      return record.status;
  }
}

function computeStats(records: DailyAttendanceRecord[]): EmployeeStats {
  const stats: EmployeeStats = {
    totalDays: records.length,
    present: 0,
    absent: 0,
    holidays: 0,
    weeklyOffs: 0,
    leaves: 0,
    late: 0,
    overtime: 0,
    totalWorkingHours: 0,
    totalOvertimeHours: 0,
  };

  records.forEach((record) => {
    if (record.isOvertime) stats.overtime++;
    if (record.status === "present" || record.status === "late" || record.status === "half-day") {
      stats.present++;
    }
    if (record.status === "absent") stats.absent++;
    if (record.status === "holiday") stats.holidays++;
    if (record.status === "weekly-off") stats.weeklyOffs++;
    if (record.status === "leave") stats.leaves++;
    if (record.status === "late") stats.late++;
    if (record.workingHours != null) stats.totalWorkingHours += Number(record.workingHours) || 0;
    if (record.overtimeHours != null) stats.totalOvertimeHours += Number(record.overtimeHours) || 0;
  });

  return stats;
}

export default function Page() {
  return (
    <Suspense>
      <ViewEmployeeAttendanceDetailPage />
    </Suspense>
  );
}

function ViewEmployeeAttendanceDetailPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, isAdmin } = useAuth();

  const [departments, setDepartments] = useState<Department[]>([]);
  const [subDepartments, setSubDepartments] = useState<SubDepartment[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<Attendance[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingSubDepartments, setLoadingSubDepartments] = useState(false);
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  // Multi-employee display controls
  const [viewMode, setViewMode] = useState<"grouped" | "by-date">("grouped");
  const [employeeSearchQuery, setEmployeeSearchQuery] = useState("");
  const [collapsedEmployees, setCollapsedEmployees] = useState<Record<string, boolean>>({});

  // Initialize filters from URL params
  const [filters, setFilters] = useState<{
    department: string;
    subDepartment: string;
    employeeIds: string[];
  }>(() => {
    const empParam = searchParams.get("employeeId") || "";
    const parsedIds = empParam
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    return {
      department: searchParams.get("department") || "all",
      subDepartment: searchParams.get("subDepartment") || "all",
      employeeIds: parsedIds,
    };
  });

  // Handle user-specific view restriction
  useEffect(() => {
    if (user && !isAdmin() && user.employeeId) {
      setFilters((prev) => ({
        ...prev,
        employeeIds: [user.employeeId!],
        department: "all",
        subDepartment: "all",
      }));
    }
  }, [user, isAdmin]);

  const [allEmployeesMode, setAllEmployeesMode] = useState(
    searchParams.get("allEmployees") === "true",
  );

  const { selectAllEmployees, multiSelectProps } = useEmployeeDropdown({
    departmentId: filters.department,
    subDepartmentId: filters.subDepartment,
    selectedIds: filters.employeeIds,
  });

  const handleSelectAllEmployees = async () => {
    const { ids, isAllInScope } = await selectAllEmployees();
    setAllEmployeesMode(isAllInScope);
    updateFilters({ employeeIds: ids });
  };

  const [editingRecord, setEditingRecord] = useState<{
    rowKey: string;
    field: "checkIn" | "checkOut" | "status";
  } | null>(null);
  const [editValues, setEditValues] = useState<{
    checkIn: string;
    checkOut: string;
    status: "present" | "absent";
  }>({ checkIn: "", checkOut: "", status: "present" });
  const [saving, setSaving] = useState(false);

  // Default date range: current month
  const getInitialDateRange = (): DateRange => {
    const fromDate = searchParams.get("fromDate");
    const toDate = searchParams.get("toDate");
    const now = new Date();
    return {
      from: fromDate ? new Date(fromDate) : new Date(now.getFullYear(), now.getMonth(), 1),
      to: toDate ? new Date(toDate) : new Date(now.getFullYear(), now.getMonth() + 1, 0),
    };
  };

  const [dateRange, setDateRange] = useState<DateRange>(getInitialDateRange());

  // Fetch initial data
  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const [departmentsResult, holidaysResult] = await Promise.all([
          getDepartments(),
          getHolidays(),
        ]);

        if (departmentsResult.status && departmentsResult.data) {
          setDepartments(departmentsResult.data);
        }

        if (holidaysResult.status && holidaysResult.data) {
          setHolidays(holidaysResult.data);
        }
      } catch (error) {
        console.error("Error fetching data:", error);
        toast.error("Failed to load data");
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, []);

  // Fetch sub-departments when department changes
  useEffect(() => {
    const fetchSubDepartments = async () => {
      if (!filters.department || filters.department === "all") {
        setSubDepartments([]);
        return;
      }

      try {
        setLoadingSubDepartments(true);
        const result = await getSubDepartmentsByDepartment(filters.department);
        if (result.status && result.data) {
          setSubDepartments(result.data);
        } else {
          setSubDepartments([]);
        }
      } catch (error) {
        console.error("Error fetching sub-departments:", error);
        setSubDepartments([]);
      } finally {
        setLoadingSubDepartments(false);
      }
    };

    fetchSubDepartments();
  }, [filters.department]);

  // Fallback check if a date is a holiday
  const isHolidayDate = (date: Date): { isHoliday: boolean; name?: string } => {
    const checkDate = new Date(date.getTime() + 12 * 60 * 60 * 1000).toISOString().split("T")[0];

    for (const holiday of holidays) {
      if (holiday.status !== "active") continue;

      const from = new Date(new Date(holiday.dateFrom).getTime() + 12 * 60 * 60 * 1000)
        .toISOString()
        .split("T")[0];
      const to = new Date(new Date(holiday.dateTo).getTime() + 12 * 60 * 60 * 1000)
        .toISOString()
        .split("T")[0];

      if (checkDate >= from && checkDate <= to) {
        return { isHoliday: true, name: holiday.name };
      }
    }
    return { isHoliday: false };
  };

  // Transform fetched attendance records into normalized daily rows
  const dailyRecords = useMemo((): DailyAttendanceRecord[] => {
    if (!hasSearched || attendanceRecords.length === 0) {
      return [];
    }

    const sorted = [...attendanceRecords].sort((a, b) => {
      const nameCmp = (a.employee?.employeeName || "").localeCompare(
        b.employee?.employeeName || "",
      );
      if (nameCmp !== 0) return nameCmp;

      const codeCmp = (a.employee?.employeeId || "").localeCompare(
        b.employee?.employeeId || "",
      );
      if (codeCmp !== 0) return codeCmp;

      return parseCalendarDate(a.date).getTime() - parseCalendarDate(b.date).getTime();
    });

    return sorted.map((record, index) => {
      const date = parseCalendarDate(record.date);
      const dayOfWeek = format(date, "EEEE");
      const fallbackHoliday = isHolidayDate(date);
      const isHoliday =
        record.isHoliday !== undefined ? Boolean(record.isHoliday) : fallbackHoliday.isHoliday;
      const holidayName =
        record.holidayName || (isHoliday ? fallbackHoliday.name : undefined);
      const isWeeklyOffDay =
        record.isWeeklyOff !== undefined ? Boolean(record.isWeeklyOff) : isWeekend(date);

      const rawStatus = (record.status || "").toLowerCase();
      let status: AttendanceStatus = "absent";
      let isOvertime = false;

      if (rawStatus === "not-joined") {
        status = "not-joined";
      } else if (rawStatus === "absent") {
        status = "absent";
      } else if (rawStatus === "holiday") {
        status = "holiday";
      } else if (rawStatus === "weekend" || rawStatus === "weekly-off") {
        status = "weekly-off";
      } else if (rawStatus === "on-leave" || rawStatus === "leave") {
        status = "leave";
      } else if ((isHoliday || isWeeklyOffDay) && (record.checkIn || record.checkOut)) {
        isOvertime = true;
        status = "present";
      } else if (rawStatus === "present") {
        status = "present";
      } else if (rawStatus === "late") {
        status = "late";
      } else if (rawStatus === "half-day" || rawStatus === "halfday") {
        status = "half-day";
      } else {
        status = "present";
      }

      const employeeUuid = record.employee?.id || record.employeeId;
      const dateStr = format(date, "yyyy-MM-dd");

      return {
        rowKey: `${employeeUuid}_${dateStr}`,
        serialNo: index + 1,
        employeeUuid,
        employeeCode: record.employee?.employeeId || "",
        employeeName: record.employee?.employeeName || "Unknown Employee",
        departmentName: record.employee?.departmentName || "",
        subDepartmentName: record.employee?.subDepartmentName || "",
        date,
        dayOfWeek,
        status,
        attendanceId: record.id || null,
        checkIn: record.checkIn || null,
        checkOut: record.checkOut || null,
        workingHours: record.workingHours ?? null,
        overtimeHours: record.overtimeHours ?? null,
        isHoliday,
        holidayName: holidayName || undefined,
        isWeeklyOff: isWeeklyOffDay,
        isOvertime,
        notes: record.notes || null,
      };
    });
  }, [attendanceRecords, hasSearched, holidays]);

  // Group records by employee (each group gets its own S.No 1..N and per-employee stats)
  const employeeGroups = useMemo((): EmployeeGroup[] => {
    const map = new Map<string, EmployeeGroup>();

    dailyRecords.forEach((rec) => {
      let group = map.get(rec.employeeUuid);
      if (!group) {
        group = {
          employeeUuid: rec.employeeUuid,
          employeeCode: rec.employeeCode,
          employeeName: rec.employeeName,
          departmentName: rec.departmentName,
          subDepartmentName: rec.subDepartmentName,
          records: [],
          stats: {
            totalDays: 0,
            present: 0,
            absent: 0,
            holidays: 0,
            weeklyOffs: 0,
            leaves: 0,
            late: 0,
            overtime: 0,
            totalWorkingHours: 0,
            totalOvertimeHours: 0,
          },
        };
        map.set(rec.employeeUuid, group);
      }
      group.records.push({
        ...rec,
        serialNo: group.records.length + 1,
      });
    });

    const groups = Array.from(map.values());
    groups.forEach((g) => {
      g.stats = computeStats(g.records);
    });
    return groups;
  }, [dailyRecords]);

  // Client-side search across loaded employee groups
  const filteredGroups = useMemo(() => {
    const q = employeeSearchQuery.trim().toLowerCase();
    if (!q) return employeeGroups;
    return employeeGroups.filter(
      (g) =>
        g.employeeName.toLowerCase().includes(q) ||
        g.employeeCode.toLowerCase().includes(q) ||
        g.departmentName.toLowerCase().includes(q),
    );
  }, [employeeGroups, employeeSearchQuery]);

  // Date-first records for "By Date" comparison view
  const recordsByDate = useMemo(() => {
    const q = employeeSearchQuery.trim().toLowerCase();
    const filtered = q
      ? dailyRecords.filter(
          (r) =>
            r.employeeName.toLowerCase().includes(q) ||
            r.employeeCode.toLowerCase().includes(q) ||
            r.departmentName.toLowerCase().includes(q),
        )
      : dailyRecords;

    return [...filtered]
      .sort((a, b) => {
        const dateCmp = a.date.getTime() - b.date.getTime();
        if (dateCmp !== 0) return dateCmp;
        return a.employeeName.localeCompare(b.employeeName);
      })
      .map((rec, idx) => ({ ...rec, serialNo: idx + 1 }));
  }, [dailyRecords, employeeSearchQuery]);

  const isMultiEmployee = employeeGroups.length > 1;

  const toggleEmployeeCollapsed = (employeeUuid: string) => {
    setCollapsedEmployees((prev) => ({
      ...prev,
      [employeeUuid]: !prev[employeeUuid],
    }));
  };

  const allCollapsed =
    filteredGroups.length > 0 &&
    filteredGroups.every((g) => Boolean(collapsedEmployees[g.employeeUuid]));

  const toggleAllCollapsed = () => {
    if (allCollapsed) {
      setCollapsedEmployees({});
    } else {
      const next: Record<string, boolean> = {};
      filteredGroups.forEach((g) => {
        next[g.employeeUuid] = true;
      });
      setCollapsedEmployees(next);
    }
  };

  const updateFilters = (newFilters: Partial<typeof filters>) => {
    setFilters((prev) => ({ ...prev, ...newFilters }));
  };

  const canSearch = isAdmin()
    ? filters.employeeIds.length > 0 || filters.department !== "all" || allEmployeesMode
    : filters.employeeIds.length > 0;

  const handleSearch = async () => {
    if (!canSearch) {
      toast.error(
        isAdmin()
          ? "Please select at least one employee or a department"
          : "Employee profile not linked",
      );
      return;
    }
    if (!dateRange.from || !dateRange.to) {
      toast.error("Please select a date range");
      return;
    }

    try {
      setLoadingAttendance(true);
      setHasSearched(true);
      setCollapsedEmployees({});
      setEmployeeSearchQuery("");

      const sendAllFlag = allEmployeesMode && filters.department === "all";
      const result = await getAttendances({
        employeeId:
          !allEmployeesMode && filters.employeeIds.length > 0
            ? filters.employeeIds.join(",")
            : undefined,
        departmentId: filters.department !== "all" ? filters.department : undefined,
        subDepartmentId:
          filters.subDepartment !== "all" ? filters.subDepartment : undefined,
        allEmployees: sendAllFlag || undefined,
        dateFrom: dateRange.from,
        dateTo: dateRange.to,
      });

      if (result.status && result.data) {
        setAttendanceRecords(result.data);
      } else {
        setAttendanceRecords([]);
        toast.error(result.message || "Failed to load attendance");
      }

      // Update URL
      const params = new URLSearchParams();
      if (filters.department !== "all") params.set("department", filters.department);
      if (filters.subDepartment !== "all") params.set("subDepartment", filters.subDepartment);
      if (sendAllFlag) {
        params.set("allEmployees", "true");
      } else if (!allEmployeesMode && filters.employeeIds.length > 0) {
        params.set("employeeId", filters.employeeIds.join(","));
      }
      params.set("fromDate", dateRange.from.toISOString());
      params.set("toDate", dateRange.to.toISOString());
      startTransition(() => {
        addTransitionType("nav-forward");
        router.push(`/hr/attendance/view?${params.toString()}`);
      });
    } catch (error) {
      console.error("Error fetching attendance:", error);
      toast.error("Failed to load attendance records");
      setAttendanceRecords([]);
    } finally {
      setLoadingAttendance(false);
    }
  };

  const getStatusBadge = (record: DailyAttendanceRecord) => {
    if (record.isOvertime) {
      return (
        <Badge className="bg-amber-500 hover:bg-amber-600 text-white">
          Overtime {record.isHoliday ? "(Holiday)" : "(Off Day)"}
        </Badge>
      );
    }

    switch (record.status) {
      case "present":
        return <Badge className="bg-green-500 hover:bg-green-600 text-white">Present</Badge>;
      case "absent":
        return <Badge variant="destructive">Absent</Badge>;
      case "holiday":
        return (
          <Badge className="bg-purple-500 hover:bg-purple-600 text-white">
            {record.holidayName || "Holiday"}
          </Badge>
        );
      case "weekly-off":
        return <Badge variant="secondary">Weekly Off</Badge>;
      case "leave":
        return <Badge className="bg-blue-500 hover:bg-blue-600 text-white">On Leave</Badge>;
      case "late":
        return <Badge className="bg-yellow-500 hover:bg-yellow-600 text-white">Late</Badge>;
      case "half-day":
        return <Badge className="bg-orange-500 hover:bg-orange-600 text-white">Half Day</Badge>;
      case "not-joined":
        return (
          <Badge variant="outline" className="bg-slate-100 text-slate-400 border-slate-200">
            Not Joined
          </Badge>
        );
      default:
        return <Badge variant="outline">{record.status}</Badge>;
    }
  };

  const formatTime = (time: string | null | undefined) => {
    if (!time) return "-";
    try {
      const date = new Date(time);
      return format(date, "hh:mm a");
    } catch {
      return time;
    }
  };

  const escapeCsvCell = (value: string | number | null | undefined) => {
    const str = String(value ?? "");
    return `"${str.replace(/"/g, '""')}"`;
  };

  const toCsvRow = (cells: Array<string | number | null | undefined>) =>
    cells.map(escapeCsvCell).join(",");

  const downloadCsv = (csvContent: string, filename: string) => {
    const blob = new Blob(["\uFEFF" + csvContent], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExport = (targetGroup?: EmployeeGroup) => {
    const groupsToExport = targetGroup ? [targetGroup] : filteredGroups;

    if (groupsToExport.length === 0 || dailyRecords.length === 0) {
      toast.error("No data to export");
      return;
    }

    const fromLabel = dateRange.from ? format(dateRange.from, "dd MMM yyyy") : "";
    const toLabel = dateRange.to ? format(dateRange.to, "dd MMM yyyy") : "";
    const fromStr = dateRange.from ? format(dateRange.from, "yyyy-MM-dd") : "start";
    const toStr = dateRange.to ? format(dateRange.to, "yyyy-MM-dd") : "end";
    const sanitize = (str: string) => str.replace(/[^a-zA-Z0-9_-]+/g, "_");

    const lines: string[] = [];
    let totalExportedRows = 0;

    if (!targetGroup && isMultiEmployee && viewMode === "by-date") {
      // Chronological day-by-day comparison CSV matching "By Date" view
      lines.push(
        toCsvRow([
          "Employee Attendance Detail Report (By Date)",
          `${fromLabel} to ${toLabel}`,
          `Employees: ${groupsToExport.length}`,
        ]),
      );
      lines.push("");
      lines.push(
        toCsvRow([
          "S.No",
          "Date",
          "Day",
          "Employee ID",
          "Employee Name",
          "Department",
          "Clock In",
          "Clock Out",
          "Status",
          "Working Hours",
          "Overtime",
          "Notes",
        ]),
      );

      recordsByDate.forEach((record) => {
        lines.push(
          toCsvRow([
            record.serialNo,
            format(record.date, "dd MMM yyyy"),
            record.dayOfWeek,
            record.employeeCode || "-",
            record.employeeName,
            record.departmentName || "-",
            formatTime(record.checkIn),
            formatTime(record.checkOut),
            formatStatusLabel(record),
            record.workingHours != null ? `${Number(record.workingHours).toFixed(1)}h` : "-",
            record.overtimeHours != null ? `${Number(record.overtimeHours).toFixed(1)}h` : "-",
            record.notes || "-",
          ]),
        );
        totalExportedRows++;
      });
    } else {
      // Clean per-employee grouped CSV with header, summary, daily rows, and totals
      lines.push(
        toCsvRow([
          "Employee Attendance Detail Report",
          `${fromLabel} to ${toLabel}`,
          `Employees: ${groupsToExport.length}`,
        ]),
      );

      groupsToExport.forEach((group) => {
        lines.push("");
        lines.push(
          toCsvRow([
            "Employee ID",
            group.employeeCode || "-",
            "Employee Name",
            group.employeeName,
            "Department",
            group.departmentName || "-",
          ]),
        );
        lines.push(
          toCsvRow([
            "Summary",
            `Present: ${group.stats.present}`,
            `Absent: ${group.stats.absent}`,
            `Leaves: ${group.stats.leaves}`,
            `Holidays: ${group.stats.holidays}`,
            `Weekly Offs: ${group.stats.weeklyOffs}`,
            `Late: ${group.stats.late}`,
            `Overtime Days: ${group.stats.overtime}`,
            `Total Hours: ${group.stats.totalWorkingHours.toFixed(1)}h`,
          ]),
        );
        lines.push(
          toCsvRow([
            "S.No",
            "Date",
            "Day",
            "Clock In",
            "Clock Out",
            "Status",
            "Working Hours",
            "Overtime",
            "Notes",
          ]),
        );

        group.records.forEach((record) => {
          lines.push(
            toCsvRow([
              record.serialNo,
              format(record.date, "dd MMM yyyy"),
              record.dayOfWeek,
              formatTime(record.checkIn),
              formatTime(record.checkOut),
              formatStatusLabel(record),
              record.workingHours != null ? `${Number(record.workingHours).toFixed(1)}h` : "-",
              record.overtimeHours != null ? `${Number(record.overtimeHours).toFixed(1)}h` : "-",
              record.notes || "-",
            ]),
          );
          totalExportedRows++;
        });

        lines.push(
          toCsvRow([
            "",
            "Total",
            `${group.records.length} Days`,
            "",
            "",
            "",
            `${group.stats.totalWorkingHours.toFixed(1)}h`,
            `${group.stats.totalOvertimeHours.toFixed(1)}h`,
            "",
          ]),
        );
      });
    }

    let fileBase = "attendance_multiple_employees";
    if (groupsToExport.length === 1) {
      fileBase = `attendance_${sanitize(groupsToExport[0].employeeName)}`;
    } else if (filters.department !== "all") {
      const deptName = departments.find((d) => d.id === filters.department)?.name;
      if (deptName) {
        fileBase = `attendance_${sanitize(deptName)}`;
      }
    }

    downloadCsv(lines.join("\n"), `${fileBase}_${fromStr}_to_${toStr}.csv`);
    toast.success(`Exported ${totalExportedRows} attendance records to CSV`);
  };

  // Handle editing clock in/out times
  const handleEditTime = (record: DailyAttendanceRecord, field: "checkIn" | "checkOut") => {
    setEditingRecord({ rowKey: record.rowKey, field });
    setEditValues({
      checkIn: formatTimeInputValue(record.checkIn),
      checkOut: formatTimeInputValue(record.checkOut),
      status: record.status === "present" || record.status === "absent" ? record.status : "present",
    });
  };

  // Handle editing status (toggle between absent and present)
  const handleEditStatus = (record: DailyAttendanceRecord) => {
    if (!record.employeeUuid) {
      toast.error("Employee not found");
      return;
    }

    setEditingRecord({ rowKey: record.rowKey, field: "status" });
    setEditValues({
      checkIn: formatTimeInputValue(record.checkIn),
      checkOut: formatTimeInputValue(record.checkOut),
      status: record.status === "present" ? "absent" : "present",
    });
  };

  const handleCancelEdit = () => {
    setEditingRecord(null);
    setEditValues({ checkIn: "", checkOut: "", status: "present" });
  };

  const handleSaveTime = async (record: DailyAttendanceRecord) => {
    if (!editingRecord || !record.employeeUuid) return;

    setSaving(true);
    try {
      const dateStr = format(record.date, "yyyy-MM-dd");
      const dateObj = new Date(record.date);
      dateObj.setHours(0, 0, 0, 0);

      const attendanceData: {
        checkIn?: string;
        checkOut?: string;
        status?: string;
      } = {};

      if (editingRecord.field === "checkIn" && editValues.checkIn) {
        const [hours, minutes] = editValues.checkIn.split(":");
        const dateTime = new Date(`${dateStr}T${hours}:${minutes}:00`);
        attendanceData.checkIn = dateTime.toISOString();
      } else if (editingRecord.field === "checkOut" && editValues.checkOut) {
        const [hours, minutes] = editValues.checkOut.split(":");
        const dateTime = new Date(`${dateStr}T${hours}:${minutes}:00`);
        attendanceData.checkOut = dateTime.toISOString();
      } else if (editingRecord.field === "status") {
        attendanceData.status = editValues.status;
      }

      if (editingRecord.field === "checkIn") {
        if (record.checkOut) attendanceData.checkOut = record.checkOut;
        if (record.status && record.status !== "holiday" && record.status !== "weekly-off") {
          attendanceData.status = record.status;
        }
      } else if (editingRecord.field === "checkOut") {
        if (record.checkIn) attendanceData.checkIn = record.checkIn;
        if (record.status && record.status !== "holiday" && record.status !== "weekly-off") {
          attendanceData.status = record.status;
        }
      } else if (editingRecord.field === "status") {
        if (record.checkIn) attendanceData.checkIn = record.checkIn;
        if (record.checkOut) attendanceData.checkOut = record.checkOut;
      }

      let result;
      if (!record.attendanceId) {
        result = await createAttendance({
          employeeId: record.employeeUuid,
          date: dateObj,
          ...attendanceData,
        });
      } else {
        result = await updateAttendance(record.attendanceId, attendanceData);
      }

      if (result.status) {
        toast.success("Attendance updated successfully");
        await handleSearch();
        handleCancelEdit();
      } else {
        toast.error(result.message || "Failed to update attendance");
      }
    } catch (error) {
      console.error("Error updating attendance:", error);
      toast.error("Failed to update attendance");
    } finally {
      setSaving(false);
    }
  };

  // Overall summary statistics
  const summary = useMemo(() => computeStats(dailyRecords), [dailyRecords]);

  // Shared table renderer
  const renderAttendanceTable = (
    records: DailyAttendanceRecord[],
    options: { showEmployeeCol: boolean },
  ) => (
    <div className="overflow-x-auto">
      <table className="w-full">
        <thead>
          <tr className="border-b bg-muted/30">
            <th className="text-left p-3 font-semibold text-xs uppercase tracking-wider w-14">
              S.No
            </th>
            {options.showEmployeeCol && (
              <th className="text-left p-3 font-semibold text-xs uppercase tracking-wider">
                Employee
              </th>
            )}
            <th className="text-left p-3 font-semibold text-xs uppercase tracking-wider">Date</th>
            <th className="text-left p-3 font-semibold text-xs uppercase tracking-wider">Day</th>
            <th className="text-left p-3 font-semibold text-xs uppercase tracking-wider">
              Clock In
            </th>
            <th className="text-left p-3 font-semibold text-xs uppercase tracking-wider">
              Clock Out
            </th>
            <th className="text-left p-3 font-semibold text-xs uppercase tracking-wider">Status</th>
            <th className="text-left p-3 font-semibold text-xs uppercase tracking-wider">
              Working Hours
            </th>
            <th className="text-left p-3 font-semibold text-xs uppercase tracking-wider">Notes</th>
          </tr>
        </thead>
        <tbody>
          {records.map((record, index) => (
            <tr
              key={record.rowKey}
              className={cn(
                "border-b last:border-b-0 transition-colors",
                index % 2 === 0 ? "bg-transparent" : "bg-muted/10",
                record.status === "absent" && "bg-red-50/70 dark:bg-red-950/20",
                record.status === "holiday" && "bg-purple-50/70 dark:bg-purple-950/20",
                record.status === "weekly-off" && "bg-gray-50/80 dark:bg-gray-950/20",
                record.isOvertime && "bg-amber-50/70 dark:bg-amber-950/20",
              )}
            >
              <td className="p-2.5 px-3 text-sm text-muted-foreground">{record.serialNo}</td>
              {options.showEmployeeCol && (
                <td className="p-2.5 px-3 text-sm">
                  <div className="font-medium leading-tight">{record.employeeName}</div>
                  <div className="text-xs text-muted-foreground">
                    {record.employeeCode}
                    {record.departmentName ? ` • ${record.departmentName}` : ""}
                  </div>
                </td>
              )}
              <td className="p-2.5 px-3 text-sm font-medium whitespace-nowrap">
                {format(record.date, "dd MMM yyyy")}
              </td>
              <td className="p-2.5 px-3 text-sm text-muted-foreground">{record.dayOfWeek}</td>
              <td className="p-2.5 px-3 text-sm">
                {editingRecord?.rowKey === record.rowKey &&
                editingRecord?.field === "checkIn" ? (
                  <div className="flex items-center gap-2">
                    <div className="w-[140px]">
                      <TimePicker
                        value={editValues.checkIn}
                        onChange={(value) => setEditValues({ ...editValues, checkIn: value })}
                        showAmPm={true}
                        className="w-full"
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0"
                      onClick={() => handleSaveTime(record)}
                      disabled={saving}
                    >
                      {saving ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Check className="h-3 w-3 text-green-600" />
                      )}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0"
                      onClick={handleCancelEdit}
                      disabled={saving}
                    >
                      <X className="h-3 w-3 text-red-600" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 group">
                    {record.checkIn ? (
                      <span className="flex items-center gap-1 whitespace-nowrap">
                        <Clock className="h-3 w-3 text-green-600" />
                        {formatTime(record.checkIn)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                    {record.status !== "not-joined" && (
                      <button
                        onClick={() => handleEditTime(record, "checkIn")}
                        className="opacity-0 group-hover:opacity-100 transition-opacity p-1 hover:bg-accent rounded"
                        title="Edit clock in time"
                      >
                        <Edit2 className="h-3 w-3 text-muted-foreground hover:text-primary" />
                      </button>
                    )}
                  </div>
                )}
              </td>
              <td className="p-2.5 px-3 text-sm">
                {editingRecord?.rowKey === record.rowKey &&
                editingRecord?.field === "checkOut" ? (
                  <div className="flex items-center gap-2">
                    <div className="w-[140px]">
                      <TimePicker
                        value={editValues.checkOut}
                        onChange={(value) => setEditValues({ ...editValues, checkOut: value })}
                        showAmPm={true}
                        className="w-full"
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0"
                      onClick={() => handleSaveTime(record)}
                      disabled={saving}
                    >
                      {saving ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Check className="h-3 w-3 text-green-600" />
                      )}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0"
                      onClick={handleCancelEdit}
                      disabled={saving}
                    >
                      <X className="h-3 w-3 text-red-600" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 group">
                    {record.checkOut ? (
                      <span className="flex items-center gap-1 whitespace-nowrap">
                        <Clock className="h-3 w-3 text-red-600" />
                        {formatTime(record.checkOut)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                    {record.status !== "not-joined" && (
                      <button
                        onClick={() => handleEditTime(record, "checkOut")}
                        className="opacity-0 group-hover:opacity-100 transition-opacity p-1 hover:bg-accent rounded"
                        title="Edit clock out time"
                      >
                        <Edit2 className="h-3 w-3 text-muted-foreground hover:text-primary" />
                      </button>
                    )}
                  </div>
                )}
              </td>
              <td className="p-2.5 px-3">
                {editingRecord?.rowKey === record.rowKey &&
                editingRecord?.field === "status" ? (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setEditValues({ ...editValues, status: "present" })}
                      className={cn(
                        "px-3 py-1.5 text-xs font-medium rounded-md transition-all",
                        editValues.status === "present"
                          ? "bg-green-500 text-white shadow-sm"
                          : "bg-muted hover:bg-muted/80 text-muted-foreground",
                      )}
                    >
                      Present
                    </button>
                    <button
                      onClick={() => setEditValues({ ...editValues, status: "absent" })}
                      className={cn(
                        "px-3 py-1.5 text-xs font-medium rounded-md transition-all",
                        editValues.status === "absent"
                          ? "bg-red-500 text-white shadow-sm"
                          : "bg-muted hover:bg-muted/80 text-muted-foreground",
                      )}
                    >
                      Absent
                    </button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0 ml-1"
                      onClick={() => handleSaveTime(record)}
                      disabled={saving}
                      title="Save"
                    >
                      {saving ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Check className="h-3 w-3 text-green-600" />
                      )}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0"
                      onClick={handleCancelEdit}
                      disabled={saving}
                      title="Cancel"
                    >
                      <X className="h-3 w-3 text-red-600" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 group">
                    {getStatusBadge(record)}
                    {record.status !== "not-joined" && (
                      <button
                        onClick={() => handleEditStatus(record)}
                        className="opacity-0 group-hover:opacity-100 transition-opacity p-1 hover:bg-accent rounded"
                        title="Toggle between Absent and Present"
                      >
                        <Edit2 className="h-3 w-3 text-muted-foreground hover:text-primary" />
                      </button>
                    )}
                  </div>
                )}
              </td>
              <td className="p-2.5 px-3 text-sm whitespace-nowrap">
                {record.workingHours != null ? (
                  <span>
                    {Number(record.workingHours).toFixed(1)}h
                    {record.overtimeHours != null && Number(record.overtimeHours) > 0 && (
                      <span className="text-amber-600 ml-1">
                        (+{Number(record.overtimeHours).toFixed(1)}h OT)
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="text-muted-foreground">-</span>
                )}
              </td>
              <td className="p-2.5 px-3 text-sm text-muted-foreground max-w-[200px] truncate">
                {record.notes || "-"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <DirectionalTransition>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">View Employee Attendance Detail</h2>
            <p className="text-muted-foreground">
              View detailed daily attendance records for one or more employees
            </p>
          </div>
        </div>

        {/* Employee Info & Summary */}
        {hasSearched && employeeGroups.length > 0 && (
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
            <Card>
              <CardContent>
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-full bg-primary/10">
                    {employeeGroups.length === 1 ? (
                      <UserCircle className="h-6 w-6 text-primary" />
                    ) : (
                      <Users className="h-6 w-6 text-primary" />
                    )}
                  </div>
                  <div className="min-w-0">
                    {employeeGroups.length === 1 ? (
                      <>
                        <p className="text-sm text-muted-foreground">Employee</p>
                        <p className="font-semibold truncate">{employeeGroups[0].employeeName}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {employeeGroups[0].employeeCode}
                          {employeeGroups[0].departmentName
                            ? ` • ${employeeGroups[0].departmentName}`
                            : ""}
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="text-sm text-muted-foreground">Employees</p>
                        <p className="font-semibold">{employeeGroups.length} Employees</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {employeeGroups
                            .slice(0, 2)
                            .map((e) => e.employeeName)
                            .join(", ")}
                          {employeeGroups.length > 2
                            ? ` +${employeeGroups.length - 2} more`
                            : ""}
                        </p>
                      </>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-muted-foreground">Present Days</p>
                    <p className="text-2xl font-bold text-green-600">{summary.present}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Absent Days</p>
                    <p className="text-2xl font-bold text-red-600">{summary.absent}</p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-muted-foreground">Holidays</p>
                    <p className="text-2xl font-bold text-purple-600">{summary.holidays}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Weekly Offs</p>
                    <p className="text-2xl font-bold text-gray-600">{summary.weeklyOffs}</p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-muted-foreground">Overtime Days</p>
                    <p className="text-2xl font-bold text-amber-600">{summary.overtime}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Late Days</p>
                    <p className="text-2xl font-bold text-yellow-600">{summary.late}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* Filters Card */}
        <Card>
          <CardHeader>
            <CardTitle>Filters</CardTitle>
            <CardDescription>
              Select department, one or more employees, and date range to view attendance
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {isAdmin() && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="space-y-2">
                  <Label>Department</Label>
                  {loading ? (
                    <div className="h-10 bg-muted rounded animate-pulse" />
                  ) : (
                    <Autocomplete
                      options={[
                        { value: "all", label: "All Departments" },
                        ...departments.map((dept) => ({
                          value: dept.id,
                          label: dept.name,
                        })),
                      ]}
                      value={filters.department}
                      onValueChange={(value) => {
                        setAllEmployeesMode(false);
                        updateFilters({
                          department: value || "all",
                          subDepartment: "all",
                          employeeIds: [],
                        });
                      }}
                      placeholder="Select department"
                      searchPlaceholder="Search department..."
                      emptyMessage="No departments found"
                    />
                  )}
                </div>

                <div className="space-y-2">
                  <Label>Sub Department</Label>
                  {loading || loadingSubDepartments ? (
                    <div className="h-10 bg-muted rounded animate-pulse" />
                  ) : (
                    <Autocomplete
                      options={[
                        { value: "all", label: "All Sub Departments" },
                        ...subDepartments.map((subDept) => ({
                          value: subDept.id,
                          label: subDept.name,
                        })),
                      ]}
                      value={filters.subDepartment}
                      onValueChange={(value) => {
                        setAllEmployeesMode(false);
                        updateFilters({
                          subDepartment: value || "all",
                          employeeIds: [],
                        });
                      }}
                      placeholder={
                        filters.department !== "all"
                          ? "Select sub-department"
                          : "Select department first"
                      }
                      searchPlaceholder="Search sub department..."
                      emptyMessage="No sub departments found"
                      disabled={
                        !filters.department ||
                        filters.department === "all" ||
                        loadingSubDepartments
                      }
                      isLoading={loadingSubDepartments}
                    />
                  )}
                </div>

                <div className="space-y-2">
                  <Label>
                    Employees{" "}
                    {filters.department === "all" && (
                      <span className="text-destructive">*</span>
                    )}
                  </Label>
                  {loading ? (
                    <div className="h-10 bg-muted rounded animate-pulse" />
                  ) : (
                    <MultiSelect
                      options={multiSelectProps.options}
                      value={filters.employeeIds}
                      onValueChange={(values) => {
                        setAllEmployeesMode(false);
                        updateFilters({ employeeIds: values });
                      }}
                      onSearch={multiSelectProps.onSearch}
                      onLoadMore={multiSelectProps.onLoadMore}
                      hasMore={multiSelectProps.hasMore}
                      isLoading={multiSelectProps.isLoading}
                      onSelectAll={handleSelectAllEmployees}
                      totalCount={multiSelectProps.totalCount}
                      isSelectingAll={multiSelectProps.isSelectingAll}
                      maxDisplayedItems={2}
                      placeholder={
                        filters.department !== "all"
                          ? "All in department (or select)"
                          : "Select employees"
                      }
                      searchPlaceholder="Search by name or employee ID..."
                      emptyMessage={
                        multiSelectProps.isLoading
                          ? "Loading employees..."
                          : "No employees found"
                      }
                      showSelectAll={true}
                    />
                  )}
                </div>

                <div className="space-y-2">
                  <Label>Date Range</Label>
                  <DateRangePicker
                    initialDateFrom={dateRange.from}
                    initialDateTo={dateRange.to}
                    showCompare={false}
                    onUpdate={(values) => {
                      if (values.range) {
                        setDateRange(values.range);
                        setHasSearched(false);
                        setAttendanceRecords([]);
                      }
                    }}
                  />
                </div>
              </div>
            )}

            {!isAdmin() && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Date Range</Label>
                  <DateRangePicker
                    initialDateFrom={dateRange.from}
                    initialDateTo={dateRange.to}
                    showCompare={false}
                    onUpdate={(values) => {
                      if (values.range) {
                        setDateRange(values.range);
                        setHasSearched(false);
                        setAttendanceRecords([]);
                      }
                    }}
                  />
                </div>
              </div>
            )}

            <div className="flex gap-2 pt-2">
              <Button
                onClick={handleSearch}
                disabled={loading || !canSearch || loadingAttendance}
              >
                {loadingAttendance ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Loading...
                  </>
                ) : (
                  <>
                    <CalendarDays className="h-4 w-4 mr-2" />
                    View Attendance
                  </>
                )}
              </Button>
              <Button
                variant="outline"
                onClick={() => handleExport()}
                disabled={dailyRecords.length === 0}
              >
                <Download className="h-4 w-4 mr-2" />
                Export CSV
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setAllEmployeesMode(false);
                  setFilters({
                    department: "all",
                    subDepartment: "all",
                    employeeIds: !isAdmin() && user?.employeeId ? [user.employeeId] : [],
                  });
                  setDateRange({
                    from: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
                    to: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0),
                  });
                  setAttendanceRecords([]);
                  setHasSearched(false);
                  setEditingRecord(null);
                  setEmployeeSearchQuery("");
                  setCollapsedEmployees({});
                  router.push("/hr/attendance/view");
                }}
              >
                Reset
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Attendance Detail Table */}
        <Card className="print:shadow-none">
          <CardHeader>
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <CardTitle>Daily Attendance Records</CardTitle>
                <CardDescription>
                  {hasSearched && employeeGroups.length > 0
                    ? employeeGroups.length === 1
                      ? `Showing ${dailyRecords.length} days for ${employeeGroups[0].employeeName}. Hover over any field to edit. Status can be toggled between Absent and Present.`
                      : `Showing ${dailyRecords.length} attendance records across ${employeeGroups.length} employees. Hover over any field to edit.`
                    : "Select employee(s) or a department and click 'View Attendance' to see records"}
                </CardDescription>
              </div>

              {hasSearched && isMultiEmployee && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative w-52">
                    <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <Input
                      value={employeeSearchQuery}
                      onChange={(e) => setEmployeeSearchQuery(e.target.value)}
                      placeholder="Filter employee..."
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                  <div className="inline-flex rounded-md border bg-muted/40 p-0.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={viewMode === "grouped" ? "secondary" : "ghost"}
                      className="h-7 px-2.5 text-xs"
                      onClick={() => setViewMode("grouped")}
                    >
                      By Employee
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={viewMode === "by-date" ? "secondary" : "ghost"}
                      className="h-7 px-2.5 text-xs"
                      onClick={() => setViewMode("by-date")}
                    >
                      By Date
                    </Button>
                  </div>
                  {viewMode === "grouped" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs"
                      onClick={toggleAllCollapsed}
                    >
                      {allCollapsed ? "Expand All" : "Collapse All"}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {!hasSearched ? (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <CalendarDays className="h-16 w-16 text-muted-foreground/30 mb-4" />
                <h3 className="text-lg font-semibold text-muted-foreground">
                  No Employee Selected
                </h3>
                <p className="text-sm text-muted-foreground mt-1 max-w-md">
                  Select one or more employees (or choose a department) from the filters above and click &quot;View Attendance&quot; to see detailed daily attendance records.
                </p>
              </div>
            ) : loadingAttendance ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                <span className="ml-2 text-muted-foreground">Loading attendance records...</span>
              </div>
            ) : dailyRecords.length === 0 ? (
              <div className="text-center py-16 text-muted-foreground">
                No attendance records found for the selected criteria and date range
              </div>
            ) : !isMultiEmployee ? (
              renderAttendanceTable(employeeGroups[0].records, { showEmployeeCol: false })
            ) : viewMode === "by-date" ? (
              recordsByDate.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  No employees match &quot;{employeeSearchQuery}&quot;
                </div>
              ) : (
                renderAttendanceTable(recordsByDate, { showEmployeeCol: true })
              )
            ) : filteredGroups.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                No employees match &quot;{employeeSearchQuery}&quot;
              </div>
            ) : (
              <div className="space-y-4">
                {filteredGroups.map((group) => {
                  const isCollapsed = Boolean(collapsedEmployees[group.employeeUuid]);
                  return (
                    <div
                      key={group.employeeUuid}
                      className="border rounded-lg overflow-hidden bg-card"
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => toggleEmployeeCollapsed(group.employeeUuid)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            toggleEmployeeCollapsed(group.employeeUuid);
                          }
                        }}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-muted/40 hover:bg-muted/60 cursor-pointer select-none border-b border-border/60"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {isCollapsed ? (
                            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                          ) : (
                            <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                          )}
                          <div className="p-1.5 rounded-full bg-primary/10 shrink-0">
                            <UserCircle className="h-4 w-4 text-primary" />
                          </div>
                          <div className="min-w-0">
                            <div className="font-semibold text-sm truncate">
                              {group.employeeName}
                            </div>
                            <div className="text-xs text-muted-foreground truncate">
                              {group.employeeCode}
                              {group.departmentName ? ` • ${group.departmentName}` : ""}
                              {group.subDepartmentName ? ` • ${group.subDepartmentName}` : ""}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant="outline"
                            className="bg-green-50 text-green-700 border-green-200 dark:bg-green-950/30 dark:text-green-400"
                          >
                            Present: {group.stats.present}
                          </Badge>
                          <Badge
                            variant="outline"
                            className="bg-red-50 text-red-700 border-red-200 dark:bg-red-950/30 dark:text-red-400"
                          >
                            Absent: {group.stats.absent}
                          </Badge>
                          {group.stats.leaves > 0 && (
                            <Badge
                              variant="outline"
                              className="bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/30 dark:text-blue-400"
                            >
                              Leave: {group.stats.leaves}
                            </Badge>
                          )}
                          {group.stats.holidays > 0 && (
                            <Badge
                              variant="outline"
                              className="bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/30 dark:text-purple-400"
                            >
                              Holiday: {group.stats.holidays}
                            </Badge>
                          )}
                          <Badge variant="secondary">Off: {group.stats.weeklyOffs}</Badge>
                          {group.stats.late > 0 && (
                            <Badge
                              variant="outline"
                              className="bg-yellow-50 text-yellow-700 border-yellow-200 dark:bg-yellow-950/30 dark:text-yellow-400"
                            >
                              Late: {group.stats.late}
                            </Badge>
                          )}
                          <Badge variant="outline">
                            Hours: {group.stats.totalWorkingHours.toFixed(1)}h
                          </Badge>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs ml-1"
                            title={`Export ${group.employeeName}'s CSV`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleExport(group);
                            }}
                          >
                            <Download className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>

                      {!isCollapsed &&
                        renderAttendanceTable(group.records, { showEmployeeCol: false })}
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </DirectionalTransition>
  );
}
