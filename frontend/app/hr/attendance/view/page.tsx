"use client";

import { useState, useEffect, useMemo, useRef, useCallback, Suspense, startTransition, addTransitionType } from "react";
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
  FileText,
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
import { cn, getApiBaseUrl } from "@/lib/utils";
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
  workingHoursFormatted: string;
  overtimeHours?: number | null;
  overtimeMinutes: number;
  lateMinutes: number;
  earlyCheckoutMinutes: number;
  checkInStatus: string;
  warningLetterIssued: boolean;
  warningLetterAcknowledged: boolean;
  warningLetterStatus: string;
  remarks: string;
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
  warningLetters: number;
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

function formatHoursAsHHMM(
  workingHours: number | null | undefined,
  checkIn?: string | null,
  checkOut?: string | null,
): string {
  let totalMins: number | null = null;
  if (workingHours != null && Number.isFinite(Number(workingHours))) {
    totalMins = Math.max(0, Math.round(Number(workingHours) * 60));
  } else if (checkIn && checkOut) {
    const diff = Math.round(
      (new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 60000,
    );
    if (Number.isFinite(diff) && diff >= 0) totalMins = diff;
  }
  if (totalMins == null) return "-";
  return `${Math.floor(totalMins / 60)}:${String(totalMins % 60).padStart(2, "0")}`;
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
    warningLetters: 0,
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
    if (record.status === "late" || record.lateMinutes > 0) stats.late++;
    if (record.warningLetterIssued) stats.warningLetters++;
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
  const { user, isAdmin, hasPermission } = useAuth();
  const canEdit = isAdmin() || hasPermission("hr.attendance.update");

  const [departments, setDepartments] = useState<Department[]>([]);
  const [subDepartments, setSubDepartments] = useState<SubDepartment[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<Attendance[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingSubDepartments, setLoadingSubDepartments] = useState(false);
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const didAutoLoadRef = useRef(false);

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

  const selfEmployeeId = user?.employee?.id || user?.employeeId || "";

  // Handle user-specific view restriction
  useEffect(() => {
    if (user && !isAdmin() && selfEmployeeId) {
      setFilters((prev) => ({
        ...prev,
        employeeIds: [selfEmployeeId],
        department: "all",
        subDepartment: "all",
      }));
    }
  }, [user, isAdmin, selfEmployeeId]);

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

  // Default date range: current month (supports fromDate/toDate, dateFrom/dateTo, or yearMonth)
  const getInitialDateRange = (): DateRange => {
    const yearMonthParam = searchParams.get("yearMonth");
    if (yearMonthParam && /^\d{4}-\d{2}$/.test(yearMonthParam.trim())) {
      const [y, m] = yearMonthParam.trim().split("-").map(Number);
      return {
        from: new Date(y, m - 1, 1),
        to: new Date(y, m, 0),
      };
    }
    const fromDate = searchParams.get("fromDate") || searchParams.get("dateFrom");
    const toDate = searchParams.get("toDate") || searchParams.get("dateTo");
    const now = new Date();
    return {
      from: fromDate ? parseCalendarDate(fromDate) : new Date(now.getFullYear(), now.getMonth(), 1),
      to: toDate ? parseCalendarDate(toDate) : new Date(now.getFullYear(), now.getMonth() + 1, 0),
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
      const lateMinutes = Math.max(0, Math.round(Number(record.lateMinutes ?? 0)));
      const earlyCheckoutMinutes = Math.max(0, Math.round(Number(record.earlyLeaveMinutes ?? 0)));
      const overtimeMinutes =
        record.overtimeMinutes != null
          ? Math.max(0, Math.round(Number(record.overtimeMinutes)))
          : record.overtimeHours != null
            ? Math.max(0, Math.round(Number(record.overtimeHours) * 60))
            : 0;
      const workingHoursFormatted =
        record.workingHoursFormatted ||
        formatHoursAsHHMM(record.workingHours ?? null, record.checkIn, record.checkOut);

      let fallbackCheckInStatus = "On Time";
      if (status === "not-joined") fallbackCheckInStatus = "Not Joined";
      else if (status === "absent") fallbackCheckInStatus = "Absent";
      else if (status === "leave") fallbackCheckInStatus = "On Leave";
      else if (status === "holiday") fallbackCheckInStatus = holidayName ? `Holiday (${holidayName})` : "Holiday";
      else if (status === "weekly-off") fallbackCheckInStatus = "Weekly Off";
      else if (isOvertime) fallbackCheckInStatus = `Overtime (${isHoliday ? "Holiday" : "Off Day"})`;
      else if (status === "half-day") fallbackCheckInStatus = "Half Day";
      else if (lateMinutes > 0 || status === "late") fallbackCheckInStatus = "Late";

      const checkInStatus = record.checkInStatus || fallbackCheckInStatus;
      const warningLetterIssued = Boolean(record.warningLetterIssued);
      const warningLetterAcknowledged = Boolean(record.warningLetterAcknowledged);
      const warningLetterStatus =
        record.warningLetterStatus ||
        (status === "not-joined"
          ? "-"
          : warningLetterIssued
            ? warningLetterAcknowledged
              ? "Warning Letter Issued (Acknowledged)"
              : "Warning Letter Issued (Unread)"
            : "Not Issued (Confirm)");

      let fallbackRemarks = "";
      if (warningLetterIssued) {
        fallbackRemarks = "Late arrival - review warning policy";
      } else if (lateMinutes > 0 || checkInStatus === "Late") {
        fallbackRemarks = "Late arrival";
      } else if (status === "not-joined") {
        fallbackRemarks = "Not Joined";
      } else if (status === "absent") {
        fallbackRemarks = "Absent";
      } else if (status === "leave") {
        fallbackRemarks = "Approved Leave";
      } else if (status === "holiday") {
        fallbackRemarks = holidayName || "Holiday";
      } else if (status === "weekly-off") {
        fallbackRemarks = "Weekly Off";
      } else if (status === "half-day") {
        fallbackRemarks = "Half Day";
      } else if (isOvertime) {
        fallbackRemarks = checkInStatus;
      }

      const remarks = record.remarks !== undefined ? record.remarks : fallbackRemarks;

      return {
        rowKey: `${employeeUuid}_${dateStr}`,
        serialNo: index + 1,
        employeeUuid,
        employeeCode: record.employee?.employeeId || "",
        employeeName: record.employee?.employeeName || "Unknown Employee",
        departmentName: record.employee?.departmentName || "",
        subDepartmentName: record.employee?.subDepartmentName || "",
        date,
        dayOfWeek: record.dayOfWeek || dayOfWeek,
        status,
        attendanceId: record.id || null,
        checkIn: record.checkIn || null,
        checkOut: record.checkOut || null,
        workingHours: record.workingHours ?? null,
        workingHoursFormatted,
        overtimeHours: record.overtimeHours ?? null,
        overtimeMinutes,
        lateMinutes,
        earlyCheckoutMinutes,
        checkInStatus,
        warningLetterIssued,
        warningLetterAcknowledged,
        warningLetterStatus,
        remarks,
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
            warningLetters: 0,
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

  const executeFetch = useCallback(
    async (
      targetFilters: typeof filters,
      targetRange: DateRange,
      targetAllEmployees: boolean,
      syncUrl: boolean,
    ) => {
      if (!targetRange.from || !targetRange.to) {
        toast.error("Please select a date range");
        return;
      }

      try {
        setLoadingAttendance(true);
        setHasSearched(true);
        setCollapsedEmployees({});
        setEmployeeSearchQuery("");

        const sendAllFlag = targetAllEmployees && targetFilters.department === "all";
        const fromStr = format(targetRange.from, "yyyy-MM-dd");
        const toStr = format(targetRange.to, "yyyy-MM-dd");
        const result = await getAttendances({
          employeeId:
            !targetAllEmployees && targetFilters.employeeIds.length > 0
              ? targetFilters.employeeIds.join(",")
              : undefined,
          departmentId: targetFilters.department !== "all" ? targetFilters.department : undefined,
          subDepartmentId:
            targetFilters.subDepartment !== "all" ? targetFilters.subDepartment : undefined,
          allEmployees: sendAllFlag || undefined,
          dateFrom: fromStr,
          dateTo: toStr,
        });

        if (result.status && result.data) {
          setAttendanceRecords(result.data);
        } else {
          setAttendanceRecords([]);
          toast.error(result.message || "Failed to load attendance");
        }

        if (syncUrl) {
          const params = new URLSearchParams();
          if (targetFilters.department !== "all") params.set("department", targetFilters.department);
          if (targetFilters.subDepartment !== "all") params.set("subDepartment", targetFilters.subDepartment);
          if (sendAllFlag) {
            params.set("allEmployees", "true");
          } else if (!targetAllEmployees && targetFilters.employeeIds.length > 0) {
            params.set("employeeId", targetFilters.employeeIds.join(","));
          }
          params.set("fromDate", format(targetRange.from, "yyyy-MM-dd"));
          params.set("toDate", format(targetRange.to, "yyyy-MM-dd"));
          startTransition(() => {
            addTransitionType("nav-forward");
            router.push(`/hr/attendance/view?${params.toString()}`);
          });
        }
      } catch (error) {
        console.error("Error fetching attendance:", error);
        toast.error("Failed to load attendance records");
        setAttendanceRecords([]);
      } finally {
        setLoadingAttendance(false);
      }
    },
    [router],
  );

  // Auto-load report when opened with URL filters (e.g. redirect from HRMS mobile app)
  // or when a non-admin employee opens their self-service journey view
  useEffect(() => {
    if (didAutoLoadRef.current || !user || !dateRange.from || !dateRange.to) return;

    const hasUrlCriteria = Boolean(
      searchParams.get("employeeId") ||
        searchParams.get("department") ||
        searchParams.get("allEmployees") === "true" ||
        searchParams.get("fromDate") ||
        searchParams.get("dateFrom") ||
        searchParams.get("yearMonth"),
    );

    if (!isAdmin() && selfEmployeeId) {
      didAutoLoadRef.current = true;
      const selfFilters = {
        department: "all",
        subDepartment: "all",
        employeeIds: [selfEmployeeId],
      };
      const timer = setTimeout(() => {
        void executeFetch(selfFilters, dateRange, false, false);
      }, 0);
      return () => clearTimeout(timer);
    }

    if (isAdmin() && hasUrlCriteria && canSearch) {
      didAutoLoadRef.current = true;
      const timer = setTimeout(() => {
        void executeFetch(filters, dateRange, allEmployeesMode, false);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [user, isAdmin, selfEmployeeId, canSearch, filters, dateRange, allEmployeesMode, searchParams, executeFetch]);

  const handleSearch = async () => {
    if (!canSearch) {
      toast.error(
        isAdmin()
          ? "Please select at least one employee or a department"
          : "Employee profile not linked",
      );
      return;
    }
    await executeFetch(filters, dateRange, allEmployeesMode, true);
  };

  const handleDownloadPdf = async (targetGroup?: EmployeeGroup) => {
    if (!dateRange.from || !dateRange.to) {
      toast.error("Please select a date range");
      return;
    }
    if (!targetGroup && dailyRecords.length === 0) {
      toast.error("No data to export");
      return;
    }

    setDownloadingPdf(true);
    try {
      const fromStr = format(dateRange.from, "yyyy-MM-dd");
      const toStr = format(dateRange.to, "yyyy-MM-dd");
      const queryParams = new URLSearchParams({
        dateFrom: fromStr,
        toDate: toStr,
      });

      const baseClean = getApiBaseUrl().replace(/\/+$/, "");
      const apiPrefix = baseClean.endsWith("/api") ? baseClean : `${baseClean}/api`;

      let exportPath = "/attendances/journey/pdf";
      if (!isAdmin() && !hasPermission("hr.attendance.view")) {
        exportPath = "/attendances/journey/my/pdf";
      } else if (targetGroup) {
        queryParams.set("employeeId", targetGroup.employeeUuid);
      } else {
        const sendAllFlag = allEmployeesMode && filters.department === "all";
        if (sendAllFlag) {
          queryParams.set("allEmployees", "true");
        } else if (!allEmployeesMode && filters.employeeIds.length > 0) {
          queryParams.set("employeeId", filters.employeeIds.join(","));
        }
        if (filters.department !== "all") {
          queryParams.set("departmentId", filters.department);
        }
        if (filters.subDepartment !== "all") {
          queryParams.set("subDepartmentId", filters.subDepartment);
        }
      }

      const response = await fetch(`${apiPrefix}${exportPath}?${queryParams.toString()}`, {
        method: "GET",
        credentials: "include",
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData?.message || "Failed to download Employee Journey PDF");
      }

      const blob = await response.blob();
      const disposition = response.headers.get("content-disposition") || "";
      const filenameMatch = disposition.match(/filename="?([^"]+)"?/i);
      const fallbackName = `employee-journey_${fromStr}_to_${toStr}.pdf`;
      const fileName = filenameMatch?.[1] || fallbackName;

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      toast.success("Downloaded Employee Journey PDF");
    } catch (error) {
      console.error("PDF download error:", error);
      toast.error(
        error instanceof Error ? error.message : "Failed to download Employee Journey PDF",
      );
    } finally {
      setDownloadingPdf(false);
    }
  };

  const getStatusBadge = (record: DailyAttendanceRecord) => {
    if (record.isOvertime) {
      return (
        <Badge className="bg-amber-500 hover:bg-amber-600 text-white whitespace-nowrap">
          Overtime {record.isHoliday ? "(Holiday)" : "(Off Day)"}
        </Badge>
      );
    }

    switch (record.status) {
      case "present":
        return record.checkInStatus === "Late" || record.lateMinutes > 0 ? (
          <Badge className="bg-yellow-500 hover:bg-yellow-600 text-white whitespace-nowrap">
            Late
          </Badge>
        ) : (
          <Badge className="bg-green-500 hover:bg-green-600 text-white whitespace-nowrap">
            On Time
          </Badge>
        );
      case "absent":
        return <Badge variant="destructive">Absent</Badge>;
      case "holiday":
        return (
          <Badge className="bg-purple-500 hover:bg-purple-600 text-white whitespace-nowrap">
            {record.holidayName || "Holiday"}
          </Badge>
        );
      case "weekly-off":
        return <Badge variant="secondary" className="whitespace-nowrap">Weekly Off</Badge>;
      case "leave":
        return <Badge className="bg-blue-500 hover:bg-blue-600 text-white whitespace-nowrap">On Leave</Badge>;
      case "late":
        return <Badge className="bg-yellow-500 hover:bg-yellow-600 text-white whitespace-nowrap">Late</Badge>;
      case "half-day":
        return <Badge className="bg-orange-500 hover:bg-orange-600 text-white whitespace-nowrap">Half Day</Badge>;
      case "not-joined":
        return (
          <Badge variant="outline" className="bg-slate-100 text-slate-400 border-slate-200 whitespace-nowrap">
            Not Joined
          </Badge>
        );
      default:
        return <Badge variant="outline">{record.checkInStatus || record.status}</Badge>;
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

    const fromLabel = dateRange.from ? format(dateRange.from, "dd-MMM-yyyy") : "";
    const toLabel = dateRange.to ? format(dateRange.to, "dd-MMM-yyyy") : "";
    const fromStr = dateRange.from ? format(dateRange.from, "yyyy-MM-dd") : "start";
    const toStr = dateRange.to ? format(dateRange.to, "yyyy-MM-dd") : "end";
    const sanitize = (str: string) => str.replace(/[^a-zA-Z0-9_-]+/g, "_");

    const lines: string[] = [];
    let totalExportedRows = 0;

    const journeyHeaders = [
      "Employee ID",
      "Employee Name",
      "Department",
      "Date",
      "Day",
      "Check In",
      "Check Out",
      "Working Hours",
      "Late Minutes",
      "Check-in Status",
      "Early Checkout (Min)",
      "Overtime (Min)",
      "Warning Letter Status",
      "Remarks",
      "Notes",
    ];

    const pushRecordRow = (record: DailyAttendanceRecord) => {
      lines.push(
        toCsvRow([
          record.employeeCode || "-",
          record.employeeName,
          record.departmentName || "-",
          format(record.date, "dd-MMM-yyyy"),
          record.dayOfWeek,
          formatTime(record.checkIn),
          formatTime(record.checkOut),
          record.workingHoursFormatted,
          record.lateMinutes,
          record.checkInStatus,
          record.earlyCheckoutMinutes,
          record.overtimeMinutes,
          record.warningLetterStatus,
          record.remarks || "",
          record.notes || "",
        ]),
      );
      totalExportedRows++;
    };

    if (!targetGroup && isMultiEmployee && viewMode === "by-date") {
      lines.push(
        toCsvRow([
          "IVAR - EMPLOYEE ATTENDANCE JOURNEY (By Date)",
          `${fromLabel} to ${toLabel}`,
          `Employees: ${groupsToExport.length}`,
        ]),
      );
      lines.push("");
      lines.push(toCsvRow(journeyHeaders));
      recordsByDate.forEach(pushRecordRow);
    } else {
      lines.push(
        toCsvRow([
          "IVAR - EMPLOYEE ATTENDANCE JOURNEY",
          `${fromLabel} to ${toLabel}`,
          `Employees: ${groupsToExport.length}`,
        ]),
      );

      groupsToExport.forEach((group) => {
        lines.push("");
        lines.push(
          toCsvRow([
            "Summary",
            `Employee: ${group.employeeName} (${group.employeeCode || "-"})`,
            `Department: ${group.departmentName || "-"}`,
            `Present: ${group.stats.present}`,
            `Absent: ${group.stats.absent}`,
            `Leaves: ${group.stats.leaves}`,
            `Holidays: ${group.stats.holidays}`,
            `Weekly Offs: ${group.stats.weeklyOffs}`,
            `Late: ${group.stats.late}`,
            `Warnings: ${group.stats.warningLetters}`,
            `Total Hours: ${formatHoursAsHHMM(group.stats.totalWorkingHours)}`,
          ]),
        );
        lines.push(toCsvRow(journeyHeaders));
        group.records.forEach(pushRecordRow);
      });
    }

    let fileBase = "employee_journey_multiple";
    if (groupsToExport.length === 1) {
      fileBase = `employee_journey_${sanitize(groupsToExport[0].employeeName)}`;
    } else if (filters.department !== "all") {
      const deptName = departments.find((d) => d.id === filters.department)?.name;
      if (deptName) {
        fileBase = `employee_journey_${sanitize(deptName)}`;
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
          date: dateStr,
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

  // Shared Employee Journey Report table renderer
  const renderAttendanceTable = (records: DailyAttendanceRecord[]) => (
    <div className="border rounded-md overflow-hidden">
      <div className="bg-[#1B3E6F] text-white text-center font-bold uppercase tracking-wider py-2 px-4 text-xs sm:text-sm">
        IVAR - EMPLOYEE ATTENDANCE JOURNEY
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs sm:text-sm">
          <thead>
            <tr className="border-b bg-muted/40">
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Employee ID
              </th>
              <th className="text-left p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Employee Name
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Department
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Date
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Day
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Check In
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Check Out
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Working Hours
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Late Minutes
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Check-in Status
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Early Checkout (Min)
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Overtime (Min)
              </th>
              <th className="text-center p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Warning Letter Status
              </th>
              <th className="text-left p-2.5 px-3 font-semibold text-xs whitespace-nowrap border-r">
                Remarks
              </th>
              <th className="text-left p-2.5 px-3 font-semibold text-xs whitespace-nowrap">
                Notes
              </th>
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
                  record.status === "leave" && "bg-blue-50/60 dark:bg-blue-950/20",
                  record.isOvertime && "bg-amber-50/70 dark:bg-amber-950/20",
                )}
              >
                <td className="p-2 px-3 text-center font-mono text-xs whitespace-nowrap border-r">
                  {record.employeeCode || "-"}
                </td>
                <td className="p-2 px-3 font-medium whitespace-nowrap border-r">
                  {record.employeeName}
                </td>
                <td className="p-2 px-3 text-center whitespace-nowrap border-r">
                  {record.departmentName || "-"}
                </td>
                <td className="p-2 px-3 text-center font-medium whitespace-nowrap border-r">
                  {format(record.date, "dd-MMM-yyyy")}
                </td>
                <td className="p-2 px-3 text-center text-muted-foreground whitespace-nowrap border-r">
                  {record.dayOfWeek}
                </td>
                <td className="p-2 px-3 text-center whitespace-nowrap border-r">
                  {editingRecord?.rowKey === record.rowKey &&
                  editingRecord?.field === "checkIn" ? (
                    <div className="flex items-center justify-center gap-1.5">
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
                    <div className="flex items-center justify-center gap-1.5 group">
                      {record.checkIn ? (
                        <span className="flex items-center gap-1 whitespace-nowrap">
                          <Clock className="h-3 w-3 text-green-600" />
                          {formatTime(record.checkIn)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                      {canEdit && record.status !== "not-joined" && (
                        <button
                          onClick={() => handleEditTime(record, "checkIn")}
                          className="opacity-0 group-hover:opacity-100 transition-opacity p-1 hover:bg-accent rounded"
                          title="Edit check in time"
                        >
                          <Edit2 className="h-3 w-3 text-muted-foreground hover:text-primary" />
                        </button>
                      )}
                    </div>
                  )}
                </td>
                <td className="p-2 px-3 text-center whitespace-nowrap border-r">
                  {editingRecord?.rowKey === record.rowKey &&
                  editingRecord?.field === "checkOut" ? (
                    <div className="flex items-center justify-center gap-1.5">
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
                    <div className="flex items-center justify-center gap-1.5 group">
                      {record.checkOut ? (
                        <span className="flex items-center gap-1 whitespace-nowrap">
                          <Clock className="h-3 w-3 text-red-600" />
                          {formatTime(record.checkOut)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                      {canEdit && record.status !== "not-joined" && (
                        <button
                          onClick={() => handleEditTime(record, "checkOut")}
                          className="opacity-0 group-hover:opacity-100 transition-opacity p-1 hover:bg-accent rounded"
                          title="Edit check out time"
                        >
                          <Edit2 className="h-3 w-3 text-muted-foreground hover:text-primary" />
                        </button>
                      )}
                    </div>
                  )}
                </td>
                <td className="p-2 px-3 text-center font-mono whitespace-nowrap border-r">
                  {record.workingHoursFormatted}
                </td>
                <td
                  className={cn(
                    "p-2 px-3 text-center font-mono whitespace-nowrap border-r",
                    record.lateMinutes > 0 &&
                      "bg-yellow-200 text-red-700 font-bold dark:bg-yellow-500/30 dark:text-red-300",
                  )}
                >
                  {record.lateMinutes}
                </td>
                <td className="p-2 px-3 text-center whitespace-nowrap border-r">
                  {editingRecord?.rowKey === record.rowKey &&
                  editingRecord?.field === "status" ? (
                    <div className="flex items-center justify-center gap-1.5">
                      <button
                        onClick={() => setEditValues({ ...editValues, status: "present" })}
                        className={cn(
                          "px-2.5 py-1 text-xs font-medium rounded-md transition-all",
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
                          "px-2.5 py-1 text-xs font-medium rounded-md transition-all",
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
                        className="h-7 w-7 p-0"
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
                    <div className="flex items-center justify-center gap-1.5 group">
                      {getStatusBadge(record)}
                      {canEdit && record.status !== "not-joined" && (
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
                <td
                  className={cn(
                    "p-2 px-3 text-center font-mono whitespace-nowrap border-r",
                    record.earlyCheckoutMinutes > 0 &&
                      "bg-yellow-200 text-red-700 font-bold dark:bg-yellow-500/30 dark:text-red-300",
                  )}
                >
                  {record.earlyCheckoutMinutes}
                </td>
                <td className="p-2 px-3 text-center font-mono whitespace-nowrap border-r">
                  {record.overtimeMinutes}
                </td>
                <td
                  className={cn(
                    "p-2 px-3 text-center whitespace-nowrap border-r",
                    record.warningLetterIssued &&
                      (record.warningLetterAcknowledged
                        ? "bg-emerald-100 text-emerald-800 font-semibold dark:bg-emerald-900/30 dark:text-emerald-300"
                        : "bg-yellow-200 text-red-700 font-bold dark:bg-yellow-500/30 dark:text-red-300"),
                  )}
                >
                  {record.warningLetterStatus}
                </td>
                <td className="p-2 px-3 text-left text-xs text-muted-foreground min-w-[200px] border-r">
                  {record.remarks || "-"}
                </td>
                <td className="p-2 px-3 text-left text-xs text-muted-foreground max-w-[220px] truncate">
                  {record.notes || "-"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <DirectionalTransition>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight">
              Employee Journey Report / Daily Attendance Report
            </h2>
            <p className="text-muted-foreground">
              View daily attendance journey, punctuality metrics, warning letter status, notes, and export PDF or CSV
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => handleDownloadPdf()}
              disabled={dailyRecords.length === 0 || downloadingPdf}
              className="border-red-600/30 text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
            >
              {downloadingPdf ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <FileText className="h-4 w-4 mr-2" />
              )}
              {downloadingPdf ? "Generating PDF..." : "Download PDF"}
            </Button>
            <Button
              variant="outline"
              onClick={() => handleExport()}
              disabled={dailyRecords.length === 0}
            >
              <Download className="h-4 w-4 mr-2" />
              Export CSV
            </Button>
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

            <div className="flex flex-wrap gap-2 pt-2">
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
                onClick={() => handleDownloadPdf()}
                disabled={dailyRecords.length === 0 || downloadingPdf}
              >
                {downloadingPdf ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <FileText className="h-4 w-4 mr-2" />
                )}
                Download PDF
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
                    employeeIds: !isAdmin() && selfEmployeeId ? [selfEmployeeId] : [],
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
              renderAttendanceTable(employeeGroups[0].records)
            ) : viewMode === "by-date" ? (
              recordsByDate.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  No employees match &quot;{employeeSearchQuery}&quot;
                </div>
              ) : (
                renderAttendanceTable(recordsByDate)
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
                            Hours: {formatHoursAsHHMM(group.stats.totalWorkingHours)}
                          </Badge>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs ml-1"
                            title={`Download ${group.employeeName}'s PDF`}
                            disabled={downloadingPdf}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDownloadPdf(group);
                            }}
                          >
                            <FileText className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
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

                      {!isCollapsed && renderAttendanceTable(group.records)}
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
