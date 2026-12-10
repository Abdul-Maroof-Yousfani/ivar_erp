"use client";

import { ColumnDef } from "@tanstack/react-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { format } from "date-fns";
import {
  AlertTriangle,
  Bell,
  Briefcase,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  MailCheck,
  MailWarning,
  User,
} from "lucide-react";
import type { AttendanceWarningReportItem } from "@/lib/actions/attendance-warnings";

export interface AttendanceWarningRow extends AttendanceWarningReportItem {
  sNo: number;
}

export function createWarningColumns(
  onViewLetter: (row: AttendanceWarningRow) => void,
): ColumnDef<AttendanceWarningRow>[] {
  return [
    {
      accessorKey: "sNo",
      header: () => (
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          #
        </div>
      ),
      cell: ({ row }) => (
        <div className="text-sm font-medium text-muted-foreground w-8">
          {row.original.sNo}
        </div>
      ),
      size: 50,
    },
    {
      accessorKey: "employeeName",
      header: () => (
        <div className="flex items-center gap-2">
          <User className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Employee
          </span>
        </div>
      ),
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="font-semibold text-sm">{row.original.employeeName}</div>
          <div className="text-xs text-muted-foreground">
            ID: {row.original.employeeId}
          </div>
        </div>
      ),
      size: 180,
    },
    {
      accessorKey: "departmentName",
      header: () => (
        <div className="flex items-center gap-2">
          <Briefcase className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Department
          </span>
        </div>
      ),
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="text-xs font-medium">
            {row.original.departmentName || "-"}
          </div>
          <div className="text-xs text-muted-foreground">
            {row.original.designationName || "-"}
          </div>
        </div>
      ),
      size: 170,
    },
    {
      accessorKey: "yearMonth",
      header: () => (
        <div className="flex items-center gap-2">
          <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Month
          </span>
        </div>
      ),
      cell: ({ row }) => (
        <Badge variant="outline" className="font-mono text-xs">
          {row.original.yearMonth}
        </Badge>
      ),
      size: 100,
    },
    {
      accessorKey: "lateCount",
      header: () => (
        <div className="flex items-center gap-2">
          <Clock className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Late Occasions
          </span>
        </div>
      ),
      cell: ({ row }) => {
        const dates = row.original.lateDates || [];
        return (
          <div className="space-y-1">
            <Badge
              variant="secondary"
              className="bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
            >
              <AlertTriangle className="h-3 w-3 mr-1" />
              {row.original.lateCount} Lates
            </Badge>
            {dates.length > 0 && (
              <div className="text-[11px] text-muted-foreground break-words whitespace-normal max-w-[220px]">
                {dates.join(", ")}
              </div>
            )}
          </div>
        );
      },
      size: 180,
    },
    {
      accessorKey: "isRead",
      header: () => (
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Acknowledgement
          </span>
        </div>
      ),
      cell: ({ row }) => {
        if (row.original.isRead) {
          return (
            <div className="space-y-0.5">
              <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:text-emerald-300">
                <MailCheck className="h-3 w-3 mr-1" />
                Read / Acknowledged
              </Badge>
              {row.original.readAt && (
                <div className="text-[11px] text-muted-foreground">
                  {format(new Date(row.original.readAt), "dd MMM yyyy, hh:mm a")}
                </div>
              )}
            </div>
          );
        }
        return (
          <Badge className="bg-rose-100 text-rose-800 hover:bg-rose-100 dark:bg-rose-900/30 dark:text-rose-300">
            <MailWarning className="h-3 w-3 mr-1" />
            Unread / Pending
          </Badge>
        );
      },
      size: 170,
    },
    {
      accessorKey: "pushSent",
      header: () => (
        <div className="flex items-center gap-2">
          <Bell className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Firebase Push
          </span>
        </div>
      ),
      cell: ({ row }) => {
        if (row.original.pushSent) {
          return (
            <div className="space-y-0.5">
              <Badge variant="outline" className="border-emerald-500/40 text-emerald-700 dark:text-emerald-400">
                Sent
              </Badge>
              {row.original.pushSentAt && (
                <div className="text-[11px] text-muted-foreground">
                  {format(new Date(row.original.pushSentAt), "dd MMM, hh:mm a")}
                </div>
              )}
            </div>
          );
        }
        return (
          <div className="space-y-0.5">
            <Badge variant="outline" className="text-muted-foreground">
              Not Sent
            </Badge>
            {row.original.pushError && (
              <div
                className="text-[11px] text-muted-foreground truncate max-w-[140px]"
                title={row.original.pushError}
              >
                {row.original.pushError}
              </div>
            )}
          </div>
        );
      },
      size: 150,
    },
    {
      accessorKey: "issuedAt",
      header: () => (
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Issued Date
        </div>
      ),
      cell: ({ row }) => (
        <div className="text-xs text-muted-foreground">
          {format(new Date(row.original.issuedAt), "dd MMM yyyy, hh:mm a")}
        </div>
      ),
      size: 150,
    },
    {
      id: "actions",
      header: () => (
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground text-right">
          Letter
        </div>
      ),
      cell: ({ row }) => (
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            onClick={() => onViewLetter(row.original)}
          >
            <Eye className="h-3.5 w-3.5 mr-1.5" />
            View
          </Button>
        </div>
      ),
      size: 100,
    },
  ];
}
