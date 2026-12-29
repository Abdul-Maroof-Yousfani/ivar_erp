"use client";

import React, { useState, useRef } from "react";
import * as XLSX from "xlsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Upload,
  FileSpreadsheet,
  Download,
  CheckCircle2,
  XCircle,
  Loader2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import {
  getEmployeeById,
  type EmployeeDropdownOption,
} from "@/lib/actions/employee";
import {
  getEmployeeLeaveBalance,
  type LeaveBalance,
} from "@/lib/actions/leave-application";

export interface ImportedLeaveEncashmentItem {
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
  leaveTypeName?: string;
  leaveBalances: LeaveBalance[];
  availableLeaves: number;
  employeeNote: string;
  encashmentDays: number;
  gross: number;
  annual: number;
  perDay: number;
  totalEncashment: number;
}

interface LeaveEncashmentImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employees: EmployeeDropdownOption[];
  defaultEncashmentDate?: string;
  onImport: (rows: ImportedLeaveEncashmentItem[]) => void;
}

interface RawImportRow {
  rowNumber: number;
  employeeCodeRaw: string;
  employeeNameRaw: string;
  leaveTypeRaw: string;
  encashmentDateRaw: unknown;
  encashmentDaysRaw: unknown;
  paymentMonthRaw: unknown;
  noteRaw: string;
}

interface ValidatedImportRow {
  rowNumber: number;
  employeeCode: string;
  employeeName: string;
  leaveTypeName: string;
  encashmentDate: string;
  paymentMonthYear: string;
  encashmentDays: number;
  availableLeaves: number;
  totalEncashment: number;
  isValid: boolean;
  error?: string;
  item?: ImportedLeaveEncashmentItem;
}

const normalizeHeader = (header: string) =>
  header.toLowerCase().replace(/[\s_\-#()]/g, "");

const pad2 = (n: number) => String(n).padStart(2, "0");

function parseDateToIso(
  val: unknown,
  fallback?: string
): string | null {
  if (val === undefined || val === null || String(val).trim() === "") {
    return fallback || null;
  }

  if (typeof val === "number") {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)}`;
    }
    return null;
  }

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return `${val.getFullYear()}-${pad2(val.getMonth() + 1)}-${pad2(
      val.getDate()
    )}`;
  }

  const str = String(val).trim();
  const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    const dt = new Date(y, m - 1, d);
    if (
      dt.getFullYear() === y &&
      dt.getMonth() === m - 1 &&
      dt.getDate() === d
    ) {
      return `${y}-${pad2(m)}-${pad2(d)}`;
    }
    return null;
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(
      parsed.getDate()
    )}`;
  }

  return null;
}

function parsePaymentMonth(val: unknown, fallbackDate: string): string | null {
  if (val === undefined || val === null || String(val).trim() === "") {
    return fallbackDate.slice(0, 7);
  }

  if (typeof val === "number") {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m) {
      return `${parsed.y}-${pad2(parsed.m)}`;
    }
    return null;
  }

  const str = String(val).trim();
  const ymMatch = str.match(/^(\d{4})[-/](\d{1,2})$/);
  if (ymMatch) {
    const m = Number(ymMatch[2]);
    if (m >= 1 && m <= 12) {
      return `${ymMatch[1]}-${pad2(m)}`;
    }
    return null;
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}`;
  }

  return null;
}

function parseSheetRows(file: File): Promise<RawImportRow[]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const buffer = event.target?.result;
        const workbook = XLSX.read(buffer, { type: "array" });
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        const jsonRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
          firstSheet,
          { defval: "" }
        );

        const parsed: RawImportRow[] = [];
        jsonRows.forEach((raw, index) => {
          const keys = Object.keys(raw);
          const findKey = (aliases: string[]) =>
            keys.find((k) => aliases.includes(normalizeHeader(k)));

          const empCodeKey = findKey([
            "employeeid",
            "empid",
            "employeecode",
            "empcode",
            "code",
          ]);
          const empNameKey = findKey(["employeename", "empname", "name"]);
          const leaveTypeKey = findKey(["leavetype", "leavetypename", "type"]);
          const dateKey = findKey([
            "encashmentdate",
            "date",
            "effecteddate",
          ]);
          const daysKey = findKey(["encashmentdays", "days"]);
          const payMonthKey = findKey([
            "paymentmonth",
            "paymentmonthyear",
            "paymonth",
            "monthyear",
          ]);
          const noteKey = findKey([
            "note",
            "employeenote",
            "remarks",
            "remark",
            "reason",
          ]);

          const employeeCodeRaw = empCodeKey
            ? String(raw[empCodeKey] ?? "").trim()
            : "";
          const employeeNameRaw = empNameKey
            ? String(raw[empNameKey] ?? "").trim()
            : "";
          const leaveTypeRaw = leaveTypeKey
            ? String(raw[leaveTypeKey] ?? "").trim()
            : "";
          const encashmentDateRaw = dateKey ? raw[dateKey] : "";
          const encashmentDaysRaw = daysKey ? raw[daysKey] : "";
          const paymentMonthRaw = payMonthKey ? raw[payMonthKey] : "";
          const noteRaw = noteKey ? String(raw[noteKey] ?? "").trim() : "";

          // Skip completely blank lines
          if (
            !employeeCodeRaw &&
            !employeeNameRaw &&
            !leaveTypeRaw &&
            String(encashmentDaysRaw ?? "").trim() === ""
          ) {
            return;
          }

          parsed.push({
            rowNumber: index + 2,
            employeeCodeRaw,
            employeeNameRaw,
            leaveTypeRaw,
            encashmentDateRaw,
            encashmentDaysRaw,
            paymentMonthRaw,
            noteRaw,
          });
        });

        resolve(parsed);
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsArrayBuffer(file);
  });
}

export function LeaveEncashmentImportModal({
  open,
  onOpenChange,
  employees,
  defaultEncashmentDate,
  onImport,
}: LeaveEncashmentImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [isValidating, setIsValidating] = useState(false);
  const [validatedRows, setValidatedRows] = useState<ValidatedImportRow[]>([]);

  const resetState = () => {
    setFile(null);
    setValidatedRows([]);
    setIsValidating(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetState();
    }
    onOpenChange(nextOpen);
  };

  const handleDownloadTemplate = () => {
    const todayIso = defaultEncashmentDate || format(new Date(), "yyyy-MM-dd");
    const payMonth = todayIso.slice(0, 7);
    const sample1 = employees[0]?.employeeId || "IVAR-0001";
    const sample2 = employees[1]?.employeeId || "IVAR-0002";

    const headers = [
      "Employee ID",
      "Leave Type",
      "Encashment Date",
      "Encashment Days",
      "Payment Month",
      "Note",
    ];
    const sampleRows = [
      [sample1, "Annual Leave", todayIso, "2", payMonth, "Annual leave encashment"],
      [sample2, "Casual Leave", todayIso, "1", payMonth, ""],
    ];

    const csvContent =
      "\uFEFF" +
      [
        headers.join(","),
        ...sampleRows.map((r) =>
          r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")
        ),
      ].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "leave_encashment_import_template.csv";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const processFile = async (selectedFile: File) => {
    setFile(selectedFile);
    setIsValidating(true);
    setValidatedRows([]);

    try {
      const rawRows = await parseSheetRows(selectedFile);
      if (rawRows.length === 0) {
        toast.error("No data rows found in the uploaded file");
        setIsValidating(false);
        return;
      }

      // Build employee lookup maps
      const byCode = new Map<string, EmployeeDropdownOption>();
      const byId = new Map<string, EmployeeDropdownOption>();
      const byNameCount = new Map<string, EmployeeDropdownOption[]>();

      employees.forEach((emp) => {
        if (emp.employeeId) {
          byCode.set(emp.employeeId.trim().toLowerCase(), emp);
        }
        byId.set(emp.id.trim().toLowerCase(), emp);
        if (emp.employeeName) {
          const key = emp.employeeName.trim().toLowerCase();
          const list = byNameCount.get(key) || [];
          list.push(emp);
          byNameCount.set(key, list);
        }
      });

      const resolveEmployee = (row: RawImportRow): EmployeeDropdownOption | null => {
        const codeKey = row.employeeCodeRaw.toLowerCase();
        if (codeKey) {
          return byCode.get(codeKey) || byId.get(codeKey) || null;
        }
        const nameKey = row.employeeNameRaw.toLowerCase();
        if (nameKey) {
          const matches = byNameCount.get(nameKey) || [];
          if (matches.length === 1) return matches[0];
        }
        return null;
      };

      const matchedEmpIds = Array.from(
        new Set(
          rawRows
            .map(resolveEmployee)
            .filter((e): e is EmployeeDropdownOption => Boolean(e))
            .map((e) => e.id)
        )
      );

      // Fetch salary + leave balance once per unique employee (in chunks of 10)
      const empDetailsMap = new Map<
        string,
        {
          employeeData: Awaited<ReturnType<typeof getEmployeeById>>["data"];
          leaveBalances: LeaveBalance[];
        }
      >();

      const chunkSize = 10;
      for (let i = 0; i < matchedEmpIds.length; i += chunkSize) {
        const chunk = matchedEmpIds.slice(i, i + chunkSize);
        await Promise.all(
          chunk.map(async (empId) => {
            try {
              const [empRes, balRes] = await Promise.all([
                getEmployeeById(empId),
                getEmployeeLeaveBalance(empId),
              ]);
              empDetailsMap.set(empId, {
                employeeData: empRes.data,
                leaveBalances:
                  balRes.status && balRes.data ? balRes.data.leaveBalances : [],
              });
            } catch {
              empDetailsMap.set(empId, {
                employeeData: undefined,
                leaveBalances: [],
              });
            }
          })
        );
      }

      // Track cumulative days reserved per employee + leaveType within the imported file
      const batchReserved = new Map<string, number>();
      const batchTimestamp = Date.now();

      const results: ValidatedImportRow[] = rawRows.map((raw, idx) => {
        const matchedEmp = resolveEmployee(raw);
        if (!matchedEmp) {
          const identifier = raw.employeeCodeRaw || raw.employeeNameRaw || "—";
          return {
            rowNumber: raw.rowNumber,
            employeeCode: raw.employeeCodeRaw || "—",
            employeeName: raw.employeeNameRaw || "—",
            leaveTypeName: raw.leaveTypeRaw || "—",
            encashmentDate: "—",
            paymentMonthYear: "—",
            encashmentDays: 0,
            availableLeaves: 0,
            totalEncashment: 0,
            isValid: false,
            error: `Employee "${identifier}" not found`,
          };
        }

        const details = empDetailsMap.get(matchedEmp.id);
        const employeeData = details?.employeeData;
        const leaveBalances = details?.leaveBalances || [];

        const isoDate = parseDateToIso(
          raw.encashmentDateRaw,
          defaultEncashmentDate
        );
        if (!isoDate) {
          return {
            rowNumber: raw.rowNumber,
            employeeCode: matchedEmp.employeeId,
            employeeName: matchedEmp.employeeName,
            leaveTypeName: raw.leaveTypeRaw || "—",
            encashmentDate: String(raw.encashmentDateRaw || "—"),
            paymentMonthYear: "—",
            encashmentDays: 0,
            availableLeaves: 0,
            totalEncashment: 0,
            isValid: false,
            error: "Invalid or missing Encashment Date (use YYYY-MM-DD)",
          };
        }

        const paymentMonthYear = parsePaymentMonth(raw.paymentMonthRaw, isoDate);
        if (!paymentMonthYear) {
          return {
            rowNumber: raw.rowNumber,
            employeeCode: matchedEmp.employeeId,
            employeeName: matchedEmp.employeeName,
            leaveTypeName: raw.leaveTypeRaw || "—",
            encashmentDate: isoDate,
            paymentMonthYear: String(raw.paymentMonthRaw || "—"),
            encashmentDays: 0,
            availableLeaves: 0,
            totalEncashment: 0,
            isValid: false,
            error: "Invalid Payment Month (use YYYY-MM)",
          };
        }

        const rawDays = Number(
          String(raw.encashmentDaysRaw ?? "")
            .trim()
            .replace(/,/g, "")
        );
        const days = Math.round(rawDays * 100) / 100;
        if (Number.isNaN(days) || days <= 0) {
          return {
            rowNumber: raw.rowNumber,
            employeeCode: matchedEmp.employeeId,
            employeeName: matchedEmp.employeeName,
            leaveTypeName: raw.leaveTypeRaw || "—",
            encashmentDate: isoDate,
            paymentMonthYear,
            encashmentDays: 0,
            availableLeaves: 0,
            totalEncashment: 0,
            isValid: false,
            error: "Encashment Days must be greater than 0",
          };
        }

        let selectedBalance: LeaveBalance | undefined;
        if (raw.leaveTypeRaw) {
          const ltLower = raw.leaveTypeRaw.toLowerCase();
          selectedBalance = leaveBalances.find(
            (b) =>
              b.leaveTypeName.trim().toLowerCase() === ltLower ||
              b.leaveTypeId.toLowerCase() === ltLower
          );
          if (!selectedBalance) {
            return {
              rowNumber: raw.rowNumber,
              employeeCode: matchedEmp.employeeId,
              employeeName: matchedEmp.employeeName,
              leaveTypeName: raw.leaveTypeRaw,
              encashmentDate: isoDate,
              paymentMonthYear,
              encashmentDays: days,
              availableLeaves: 0,
              totalEncashment: 0,
              isValid: false,
              error: `Leave type "${raw.leaveTypeRaw}" not assigned to employee`,
            };
          }
        } else {
          selectedBalance =
            leaveBalances.find(
              (b) => (b.availableLeaves ?? b.remainingLeaves) > 0
            ) || leaveBalances[0];
          if (!selectedBalance) {
            return {
              rowNumber: raw.rowNumber,
              employeeCode: matchedEmp.employeeId,
              employeeName: matchedEmp.employeeName,
              leaveTypeName: "—",
              encashmentDate: isoDate,
              paymentMonthYear,
              encashmentDays: days,
              availableLeaves: 0,
              totalEncashment: 0,
              isValid: false,
              error: "Employee has no leave policy / balance",
            };
          }
        }

        const totalAvail =
          selectedBalance.availableLeaves ?? selectedBalance.remainingLeaves;
        const reserveKey = `${matchedEmp.id}::${selectedBalance.leaveTypeId}`;
        const alreadyReserved = batchReserved.get(reserveKey) || 0;
        const effectiveAvail = Math.max(
          0,
          Math.round((totalAvail - alreadyReserved) * 100) / 100
        );

        if (days > effectiveAvail) {
          return {
            rowNumber: raw.rowNumber,
            employeeCode: matchedEmp.employeeId,
            employeeName: matchedEmp.employeeName,
            leaveTypeName: selectedBalance.leaveTypeName,
            encashmentDate: isoDate,
            paymentMonthYear,
            encashmentDays: days,
            availableLeaves: effectiveAvail,
            totalEncashment: 0,
            isValid: false,
            error: `Requested ${days} day(s) exceeds available balance (${effectiveAvail})`,
          };
        }

        const grossSalary = employeeData?.employeeSalary || 0;
        const annualSalary = grossSalary * 12;
        const perDayAmount = annualSalary / 365;
        const totalEncashment =
          perDayAmount > 0 ? Math.round(days * perDayAmount * 100) / 100 : 0;

        if (totalEncashment <= 0) {
          return {
            rowNumber: raw.rowNumber,
            employeeCode: matchedEmp.employeeId,
            employeeName: matchedEmp.employeeName,
            leaveTypeName: selectedBalance.leaveTypeName,
            encashmentDate: isoDate,
            paymentMonthYear,
            encashmentDays: days,
            availableLeaves: effectiveAvail,
            totalEncashment: 0,
            isValid: false,
            error: "Employee salary is 0 or not configured",
          };
        }

        batchReserved.set(reserveKey, alreadyReserved + days);

        const item: ImportedLeaveEncashmentItem = {
          id: `${matchedEmp.id}::${selectedBalance.leaveTypeId}::${batchTimestamp}::${idx}`,
          employeeId: matchedEmp.id,
          employeeCode: employeeData?.employeeId || matchedEmp.employeeId,
          employeeName: employeeData?.employeeName || matchedEmp.employeeName,
          country: employeeData?.countryName || "—",
          province: employeeData?.provinceName || "—",
          city: employeeData?.cityName || "—",
          area: employeeData?.locationName || "—",
          station: employeeData?.locationName || "—",
          department:
            employeeData?.departmentName || matchedEmp.departmentName || "—",
          subDepartment:
            employeeData?.subDepartmentName ||
            matchedEmp.subDepartmentName ||
            "—",
          designation:
            employeeData?.designationName || matchedEmp.designationName || "—",
          encashmentDate: isoDate,
          paymentMonthYear,
          leaveTypeId: selectedBalance.leaveTypeId,
          leaveTypeName: selectedBalance.leaveTypeName,
          leaveBalances,
          availableLeaves: totalAvail,
          employeeNote: raw.noteRaw,
          encashmentDays: days,
          gross: grossSalary,
          annual: annualSalary,
          perDay: perDayAmount,
          totalEncashment,
        };

        return {
          rowNumber: raw.rowNumber,
          employeeCode: item.employeeCode,
          employeeName: item.employeeName,
          leaveTypeName: selectedBalance.leaveTypeName,
          encashmentDate: isoDate,
          paymentMonthYear,
          encashmentDays: days,
          availableLeaves: effectiveAvail,
          totalEncashment,
          isValid: true,
          item,
        };
      });

      setValidatedRows(results);
    } catch (error) {
      console.error("Failed to parse leave encashment import file:", error);
      toast.error("Failed to parse file. Please check the CSV/Excel format.");
    } finally {
      setIsValidating(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (!selected) return;
    const ext = selected.name.split(".").pop()?.toLowerCase();
    if (!["csv", "xlsx", "xls"].includes(ext || "")) {
      toast.error("Please upload a CSV or Excel (.xlsx / .xls) file");
      return;
    }
    processFile(selected);
  };

  const validItems = validatedRows
    .filter((r): r is ValidatedImportRow & { item: ImportedLeaveEncashmentItem } =>
      Boolean(r.isValid && r.item)
    )
    .map((r) => r.item);
  const errorCount = validatedRows.filter((r) => !r.isValid).length;

  const handleConfirmImport = () => {
    if (validItems.length === 0) {
      toast.error("No valid rows to load");
      return;
    }
    onImport(validItems);
    toast.success(`Loaded ${validItems.length} record(s) into form`);
    handleClose(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-4xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-primary" />
            Import Leave Encashment CSV / Excel
          </DialogTitle>
          <DialogDescription>
            Upload a CSV or Excel file to load multiple employees&apos; leave encashment requests for review and submission.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 flex-1 overflow-hidden flex flex-col">
          {/* Template download strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 p-3 text-xs">
            <div className="text-muted-foreground">
              Columns: <span className="font-medium text-foreground">Employee ID</span>,{" "}
              <span className="font-medium text-foreground">Leave Type</span>,{" "}
              <span className="font-medium text-foreground">Encashment Date</span> (YYYY-MM-DD),{" "}
              <span className="font-medium text-foreground">Encashment Days</span>,{" "}
              <span className="font-medium text-foreground">Payment Month</span> (optional, YYYY-MM),{" "}
              <span className="font-medium text-foreground">Note</span> (optional)
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleDownloadTemplate}
            >
              <Download className="h-3.5 w-3.5 mr-1.5" />
              Download Template
            </Button>
          </div>

          {/* File upload area */}
          <div className="flex items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={handleFileChange}
              className="hidden"
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={isValidating}
            >
              <Upload className="h-4 w-4 mr-2" />
              {file ? "Change File" : "Choose CSV / Excel File"}
            </Button>
            {file && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <span className="font-medium text-foreground">{file.name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  onClick={resetState}
                  aria-label="Clear file"
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
          </div>

          {/* Validation progress or results */}
          {isValidating && (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Validating employees, leave balances, and salary calculations...
            </div>
          )}

          {!isValidating && validatedRows.length > 0 && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">Total: {validatedRows.length}</Badge>
                <Badge className="bg-green-600 hover:bg-green-600 text-white">
                  Valid: {validItems.length}
                </Badge>
                {errorCount > 0 && (
                  <Badge variant="destructive">Errors: {errorCount}</Badge>
                )}
              </div>

              <ScrollArea className="h-[320px] rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[55px]">Row</TableHead>
                      <TableHead>Employee</TableHead>
                      <TableHead>Leave Type</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead className="text-right">Days</TableHead>
                      <TableHead className="text-right">Amount (PKR)</TableHead>
                      <TableHead>Pay Month</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {validatedRows.map((row) => (
                      <TableRow key={row.rowNumber}>
                        <TableCell className="text-xs text-muted-foreground">
                          {row.rowNumber}
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium">{row.employeeName}</div>
                          <div className="text-muted-foreground">
                            {row.employeeCode}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">{row.leaveTypeName}</TableCell>
                        <TableCell className="text-xs">{row.encashmentDate}</TableCell>
                        <TableCell className="text-xs text-right">
                          {row.encashmentDays > 0 ? row.encashmentDays : "—"}
                        </TableCell>
                        <TableCell className="text-xs text-right font-medium">
                          {row.totalEncashment > 0
                            ? row.totalEncashment.toLocaleString("en-US", {
                                minimumFractionDigits: 0,
                                maximumFractionDigits: 2,
                              })
                            : "—"}
                        </TableCell>
                        <TableCell className="text-xs">{row.paymentMonthYear}</TableCell>
                        <TableCell className="text-xs">
                          {row.isValid ? (
                            <span className="inline-flex items-center gap-1 text-green-600 font-medium">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Ready
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-destructive">
                              <XCircle className="h-3.5 w-3.5 shrink-0" />
                              {row.error}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => handleClose(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleConfirmImport}
            disabled={isValidating || validItems.length === 0}
          >
            Load {validItems.length > 0 ? `${validItems.length} ` : ""}Valid Row(s)
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
