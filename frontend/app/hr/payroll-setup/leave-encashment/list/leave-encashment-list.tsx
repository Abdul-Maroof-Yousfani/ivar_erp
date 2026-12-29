"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import DataTable from "@/components/common/data-table";
import { columns, type LeaveEncashmentRow } from "./columns";
import { Button } from "@/components/ui/button";
import { Printer, Download } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { COMPANY_NAME } from "@/lib/utils";
import type { LeaveEncashment } from "@/lib/actions/leave-encashment";

type LeaveEncashmentItem = LeaveEncashment & {
  employeeName?: string;
  employeeCode?: string;
};

interface LeaveEncashmentListProps {
  initialData?: LeaveEncashmentItem[];
}

const escapeHtml = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const escapeCsvCell = (value: string | number | null | undefined): string => {
  const str = String(value ?? "");
  if (
    str.includes(",") ||
    str.includes('"') ||
    str.includes("\n") ||
    str.includes("\r")
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

const formatEncashmentDate = (dateStr?: string | null, fallback = "—"): string => {
  if (!dateStr) return fallback;
  try {
    const parsed = new Date(dateStr);
    if (Number.isNaN(parsed.getTime())) return dateStr;
    return format(parsed, "dd-MMM-yyyy");
  } catch {
    return dateStr;
  }
};

const formatPkrCurrency = (amount: number): string =>
  new Intl.NumberFormat("en-PK", {
    style: "currency",
    currency: "PKR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);

const getPrintStatusClass = (workflowStatus: string): string => {
  if (workflowStatus === "completed") return "badge-completed";
  if (workflowStatus === "rejected" || workflowStatus === "cancelled") {
    return "badge-rejected";
  }
  if (
    workflowStatus === "pending_hr_admin" ||
    workflowStatus === "pending_ceo"
  ) {
    return "badge-pending";
  }
  return "badge-submitted";
};

export function LeaveEncashmentList({ initialData = [] }: LeaveEncashmentListProps) {
  const router = useRouter();

  const transformToRows = (encashments: LeaveEncashmentItem[]): LeaveEncashmentRow[] => {
    return encashments.map((encashment, index) => ({
      id: encashment.id || `temp-${index}`,
      sNo: index + 1,
      employeeId: encashment.employeeId || "",
      employeeUserId: encashment.employee?.userId || null,
      employeeName: encashment.employee?.employeeName || encashment.employeeName || "—",
      employeeCode: encashment.employee?.employeeId || encashment.employeeCode || "—",
      departmentName: encashment.employee?.department?.name || null,
      subDepartmentName: encashment.employee?.subDepartment?.name || null,
      leaveTypeId: encashment.leaveTypeId || null,
      leaveTypeName: encashment.leaveTypeName || null,
      encashmentDate: encashment.encashmentDate || "",
      encashmentDays: encashment.encashmentDays ? Number(encashment.encashmentDays) : 0,
      encashmentAmount: encashment.encashmentAmount ? Number(encashment.encashmentAmount) : 0,
      perDayAmount: encashment.perDayAmount ? Number(encashment.perDayAmount) : null,
      paymentMonth: encashment.paymentMonth || "",
      paymentYear: encashment.paymentYear || "",
      paymentMonthYear: encashment.paymentMonthYear || "",
      approvalStatus: encashment.approvalStatus || "pending",
      approval1: encashment.approval1 || null,
      approval1Status: encashment.approval1Status || null,
      approval2: encashment.approval2 || null,
      approval2Status: encashment.approval2Status || null,
      workflowStatus: encashment.workflowStatus || "pending_hr_admin",
      workflowLabel: encashment.workflowLabel || "Pending",
      rejectionReason: encashment.rejectionReason || null,
      employeeNote: encashment.employeeNote || null,
      source: encashment.source || "web",
      status: encashment.status || "pending",
      createdAt: encashment.createdAt || new Date().toISOString(),
      createdById: encashment.createdById,
      timeline: encashment.timeline || [],
    }));
  };

  const data = useMemo(() => transformToRows(initialData), [initialData]);

  const handlePrint = () => {
    if (data.length === 0) {
      toast.error("No data to print");
      return;
    }

    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      toast.error("Please allow popups to print");
      return;
    }

    const totalDays = data.reduce((sum, row) => sum + row.encashmentDays, 0);
    const totalAmount = data.reduce((sum, row) => sum + row.encashmentAmount, 0);
    const completedCount = data.filter(
      (row) => row.workflowStatus === "completed"
    ).length;
    const pendingCount = data.filter(
      (row) =>
        row.workflowStatus === "submitted" ||
        row.workflowStatus === "pending_hr_admin" ||
        row.workflowStatus === "pending_ceo"
    ).length;
    const rejectedCount = data.filter(
      (row) =>
        row.workflowStatus === "rejected" || row.workflowStatus === "cancelled"
    ).length;

    const generatedAt = format(new Date(), "MMMM dd, yyyy 'at' hh:mm a");
    const reportDate = format(new Date(), "dd-MMM-yyyy");

    const tableRowsHtml = data
      .map((row) => {
        const departmentDisplay = row.departmentName
          ? row.subDepartmentName
            ? `${row.departmentName} / ${row.subDepartmentName}`
            : row.departmentName
          : "—";
        const sourceLabel = row.source === "mobile" ? "Mobile" : "Web";
        return `
          <tr>
            <td class="text-center">${row.sNo}</td>
            <td>${escapeHtml(row.employeeCode)}</td>
            <td class="font-medium">${escapeHtml(row.employeeName)}</td>
            <td>${escapeHtml(departmentDisplay)}</td>
            <td>${escapeHtml(row.leaveTypeName || "—")}</td>
            <td>${escapeHtml(formatEncashmentDate(row.encashmentDate))}</td>
            <td class="text-right">${row.encashmentDays.toFixed(1)}</td>
            <td class="text-right font-medium">${escapeHtml(
              formatPkrCurrency(row.encashmentAmount)
            )}</td>
            <td class="text-center">${escapeHtml(row.paymentMonthYear || "—")}</td>
            <td class="text-center">${sourceLabel}</td>
            <td class="text-center">
              <span class="badge ${getPrintStatusClass(row.workflowStatus)}">
                ${escapeHtml(row.workflowLabel)}
              </span>
            </td>
          </tr>
        `;
      })
      .join("");

    const printContent = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>Leave Encashment Request List - ${format(new Date(), "MMMM dd, yyyy")}</title>
          <meta charset="UTF-8">
          <style>
            @media print {
              @page {
                margin: 10mm 12mm;
                size: A4 landscape;
              }
              body {
                margin: 0;
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
              }
              thead {
                display: table-header-group;
              }
              tbody {
                display: table-row-group;
              }
              tr {
                page-break-inside: avoid;
              }
              .summary-item {
                break-inside: avoid;
              }
            }
            * {
              margin: 0;
              padding: 0;
              box-sizing: border-box;
            }
            body {
              font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
              padding: 15px;
              font-size: 11px;
              color: #1f2937;
              background: white;
            }
            .header {
              text-align: center;
              margin-bottom: 16px;
              border-bottom: 3px solid #1f2937;
              padding-bottom: 12px;
            }
            .header h1 {
              font-size: 20px;
              margin-bottom: 4px;
              font-weight: 700;
              color: #1f2937;
            }
            .header p {
              font-size: 11px;
              color: #6b7280;
            }
            .info-bar {
              display: flex;
              justify-content: space-between;
              align-items: center;
              flex-wrap: wrap;
              gap: 12px;
              margin-bottom: 14px;
              padding: 8px 12px;
              background: #f3f4f6;
              border-radius: 4px;
              border: 1px solid #e5e7eb;
            }
            .info-bar span {
              font-weight: 600;
              font-size: 11px;
              color: #374151;
            }
            table {
              width: 100%;
              border-collapse: collapse;
              margin-bottom: 18px;
              background: white;
            }
            thead {
              background: #1f2937;
              color: white;
            }
            th {
              padding: 9px 6px;
              text-align: left;
              font-weight: 600;
              font-size: 10px;
              text-transform: uppercase;
              letter-spacing: 0.4px;
              border: 1px solid #374151;
              white-space: nowrap;
            }
            th.text-right {
              text-align: right;
            }
            th.text-center {
              text-align: center;
            }
            td {
              padding: 7px 6px;
              border: 1px solid #e5e7eb;
              font-size: 10px;
              vertical-align: middle;
            }
            tbody tr:nth-child(even) {
              background: #f9fafb;
            }
            tfoot td {
              background: #f3f4f6;
              font-weight: 700;
              border-top: 2px solid #9ca3af;
              padding: 8px 6px;
              font-size: 10px;
            }
            .text-right {
              text-align: right;
              font-variant-numeric: tabular-nums;
            }
            .text-center {
              text-align: center;
            }
            .font-medium {
              font-weight: 600;
            }
            .badge {
              display: inline-block;
              padding: 3px 8px;
              border-radius: 3px;
              font-size: 9px;
              font-weight: 600;
              text-transform: uppercase;
              letter-spacing: 0.3px;
              white-space: nowrap;
            }
            .badge-completed {
              background: #10b981;
              color: white;
            }
            .badge-pending {
              background: #f59e0b;
              color: white;
            }
            .badge-submitted {
              background: #6b7280;
              color: white;
            }
            .badge-rejected {
              background: #ef4444;
              color: white;
            }
            .summary {
              margin-top: 16px;
              padding: 12px;
              background: #f9fafb;
              border-radius: 4px;
              border: 1px solid #e5e7eb;
            }
            .summary h3 {
              font-size: 12px;
              margin-bottom: 10px;
              color: #1f2937;
              font-weight: 600;
              border-bottom: 1px solid #e5e7eb;
              padding-bottom: 6px;
            }
            .summary-grid {
              display: grid;
              grid-template-columns: repeat(6, 1fr);
              gap: 10px;
            }
            .summary-item {
              text-align: center;
              padding: 8px;
              background: white;
              border-radius: 3px;
              border: 1px solid #e5e7eb;
            }
            .summary-label {
              font-size: 9px;
              color: #6b7280;
              text-transform: uppercase;
              margin-bottom: 4px;
              font-weight: 500;
            }
            .summary-value {
              font-size: 13px;
              font-weight: 700;
              color: #1f2937;
            }
            .footer {
              margin-top: 20px;
              padding-top: 10px;
              border-top: 2px solid #e5e7eb;
              text-align: center;
              font-size: 9px;
              color: #6b7280;
            }
          </style>
        </head>
        <body>
          <div class="header">
            <h1>Leave Encashment Request List</h1>
            <p>Generated on ${escapeHtml(generatedAt)}</p>
          </div>

          <div class="info-bar">
            <span>Total Records: ${data.length}</span>
            <span>Total Days: ${totalDays.toFixed(1)}</span>
            <span>Total Amount: ${escapeHtml(formatPkrCurrency(totalAmount))}</span>
            <span>Report Date: ${escapeHtml(reportDate)}</span>
          </div>

          <table>
            <thead>
              <tr>
                <th class="text-center" style="width: 40px;">S.No</th>
                <th style="width: 85px;">Emp ID</th>
                <th>Employee Name</th>
                <th>Department</th>
                <th>Leave Type</th>
                <th style="width: 95px;">Encashment Date</th>
                <th class="text-right" style="width: 55px;">Days</th>
                <th class="text-right" style="width: 100px;">Amount</th>
                <th class="text-center" style="width: 75px;">Pay Month</th>
                <th class="text-center" style="width: 60px;">Source</th>
                <th class="text-center" style="width: 120px;">Status</th>
              </tr>
            </thead>
            <tbody>
              ${tableRowsHtml}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="6" class="text-right">Total</td>
                <td class="text-right">${totalDays.toFixed(1)}</td>
                <td class="text-right">${escapeHtml(formatPkrCurrency(totalAmount))}</td>
                <td colspan="3"></td>
              </tr>
            </tfoot>
          </table>

          <div class="summary">
            <h3>Summary Statistics</h3>
            <div class="summary-grid">
              <div class="summary-item">
                <div class="summary-label">Total Requests</div>
                <div class="summary-value">${data.length}</div>
              </div>
              <div class="summary-item">
                <div class="summary-label">Total Days</div>
                <div class="summary-value">${totalDays.toFixed(1)}</div>
              </div>
              <div class="summary-item">
                <div class="summary-label">Total Amount</div>
                <div class="summary-value">${escapeHtml(formatPkrCurrency(totalAmount))}</div>
              </div>
              <div class="summary-item">
                <div class="summary-label">Completed</div>
                <div class="summary-value">${completedCount}</div>
              </div>
              <div class="summary-item">
                <div class="summary-label">Pending</div>
                <div class="summary-value">${pendingCount}</div>
              </div>
              <div class="summary-item">
                <div class="summary-label">Rejected / Cancelled</div>
                <div class="summary-value">${rejectedCount}</div>
              </div>
            </div>
          </div>

          <div class="footer">
            <p><strong>This is a system-generated document. Confidential and for internal use only.</strong></p>
            <p>Generated by ${escapeHtml(COMPANY_NAME)} HR System | ${escapeHtml(
      format(new Date(), "dd MMMM yyyy 'at' hh:mm a")
    )}</p>
          </div>
        </body>
      </html>
    `;

    printWindow.document.write(printContent);
    printWindow.document.close();
    printWindow.focus();

    setTimeout(() => {
      printWindow.print();
    }, 300);

    toast.success("Print dialog opened");
  };

  const handleExportCSV = () => {
    if (data.length === 0) {
      toast.error("No data to export");
      return;
    }

    const headers = [
      "S.No",
      "Employee ID",
      "Employee Name",
      "Department",
      "Leave Type",
      "Encashment Date",
      "Days",
      "Amount (PKR)",
      "Pay Month",
      "Source",
      "Status",
    ];

    const rows = data.map((row) => [
      row.sNo,
      row.employeeCode && row.employeeCode !== "—" ? row.employeeCode : "",
      row.employeeName && row.employeeName !== "—" ? row.employeeName : "",
      row.departmentName
        ? row.subDepartmentName
          ? `${row.departmentName} / ${row.subDepartmentName}`
          : row.departmentName
        : "",
      row.leaveTypeName || "",
      formatEncashmentDate(row.encashmentDate, ""),
      Number(row.encashmentDays.toFixed(1)),
      Number(row.encashmentAmount),
      row.paymentMonthYear || "",
      row.source === "mobile" ? "Mobile" : "Web",
      row.workflowLabel,
    ]);

    const csvContent =
      "\uFEFF" +
      [
        headers.map(escapeCsvCell).join(","),
        ...rows.map((row) => row.map(escapeCsvCell).join(",")),
      ].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `leave_encashment_list_${format(new Date(), "yyyy-MM-dd")}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success("Data exported successfully");
  };

  const handleToggle = () => {
    router.push("/hr/payroll-setup/leave-encashment/create");
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center justify-between flex-wrap gap-4 mb-2">
          <h2 className="text-2xl font-bold tracking-tight">Leave Encashment Request List</h2>
          <div className="flex gap-2 flex-wrap">
            <Button variant="secondary" onClick={handlePrint}>
              <Printer className="h-4 w-4 mr-2" />
              Print
            </Button>
            <Button variant="secondary" onClick={handleExportCSV}>
              <Download className="h-4 w-4 mr-2" />
              Export CSV
            </Button>
          </div>
        </div>
        <p className="text-muted-foreground">
          View and manage leave encashment records
        </p>
      </div>

      <DataTable<LeaveEncashmentRow>
        columns={columns}
        data={data}
        actionText="Create Leave Encashment"
        toggleAction={handleToggle}
        searchFields={[
          { key: "employeeName", label: "Employee Name" },
          { key: "employeeCode", label: "Employee Code" },
        ]}
        tableId="leave-encashment-list"
      />
    </div>
  );
}
