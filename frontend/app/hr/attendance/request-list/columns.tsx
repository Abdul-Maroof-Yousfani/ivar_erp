"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ColumnDef } from "@tanstack/react-table";
import { format } from "date-fns";
import { Check, X, Eye, Trash2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import {
  AttendanceRequestQuery,
  approveAttendanceRequestQuery,
  rejectAttendanceRequestQuery,
  deleteAttendanceRequestQuery,
} from "@/lib/actions/attendance-request-query";

export interface AttendanceRequestQueryRow extends AttendanceRequestQuery {
  sNo: number;
}

export interface AttendanceRequestColumnOptions {
  isAdmin: boolean;
  canApprove: boolean;
  canDelete: boolean;
  currentUserId?: string;
}

const statusVariant = (
  status?: string | null,
): "default" | "secondary" | "destructive" | "outline" => {
  const s = (status || "").toLowerCase();
  if (s === "approved" || s === "auto-approved") return "default";
  if (s === "rejected") return "destructive";
  if (s === "pending") return "secondary";
  return "outline";
};

const formatStatusLabel = (status?: string | null): string => {
  if (!status) return "-";
  return status
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
};

const formatTime = (time: string | null | undefined): string => {
  if (!time) return "-";
  const trimmed = time.trim();
  if (!trimmed) return "-";
  try {
    if (trimmed.includes("T")) {
      const parsed = new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        return format(parsed, "hh:mm a");
      }
    }
    if (/am|pm/i.test(trimmed)) {
      return trimmed;
    }
    const [hoursStr, minutesStr = "00"] = trimmed.split(":");
    const hour = parseInt(hoursStr, 10);
    if (isNaN(hour)) return trimmed;
    const ampm = hour >= 12 ? "PM" : "AM";
    const displayHour = hour % 12 || 12;
    return `${displayHour}:${minutesStr.slice(0, 2).padStart(2, "0")} ${ampm}`;
  } catch {
    return trimmed;
  }
};

const formatDate = (date: string): string => {
  try {
    return format(new Date(date), "MMM dd, yyyy");
  } catch {
    return date;
  }
};

const getPendingApprovalLevel = (
  record: AttendanceRequestQuery,
): 1 | 2 | null => {
  if (
    record.approvalStatus === "approved" ||
    record.approvalStatus === "rejected"
  ) {
    return null;
  }
  if (
    record.approval1Status !== "approved" &&
    record.approval1Status !== "auto-approved"
  ) {
    return 1;
  }
  if (record.approval2 && record.approval2Status !== "approved") {
    return 2;
  }
  return null;
};

function AttendanceRequestActionsCell({
  record,
  options,
}: {
  record: AttendanceRequestQueryRow;
  options: AttendanceRequestColumnOptions;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [viewOpen, setViewOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");

  const isPendingStatus =
    (record.approvalStatus || "pending").toLowerCase() === "pending";
  const pendingLevel = getPendingApprovalLevel(record);
  const hasApproveRole = options.isAdmin || options.canApprove;

  const isAssignedApprover =
    pendingLevel === 1
      ? !record.approval1 || record.approval1 === options.currentUserId
      : pendingLevel === 2
        ? !record.approval2 || record.approval2 === options.currentUserId
        : false;

  const canAct =
    isPendingStatus &&
    pendingLevel !== null &&
    hasApproveRole &&
    (options.isAdmin || isAssignedApprover);

  const canDeleteRecord = options.isAdmin || options.canDelete;

  const handleApprove = () => {
    startTransition(async () => {
      const levelArg =
        record.approval1 || record.approval2
          ? (pendingLevel ?? undefined)
          : undefined;
      const result = await approveAttendanceRequestQuery(record.id, levelArg);
      if (result.status) {
        toast.success(
          result.message || "Attendance request approved successfully",
        );
        router.refresh();
      } else {
        toast.error(result.message || "Failed to approve attendance request");
      }
    });
  };

  const handleReject = () => {
    if (!rejectionReason.trim()) {
      toast.error("Please enter a rejection reason");
      return;
    }
    startTransition(async () => {
      const levelArg =
        record.approval1 || record.approval2
          ? (pendingLevel ?? undefined)
          : undefined;
      const result = await rejectAttendanceRequestQuery(
        record.id,
        rejectionReason.trim(),
        levelArg,
      );
      if (result.status) {
        toast.success(
          result.message || "Attendance request rejected successfully",
        );
        setRejectOpen(false);
        setRejectionReason("");
        router.refresh();
      } else {
        toast.error(result.message || "Failed to reject attendance request");
      }
    });
  };

  const handleDelete = () => {
    startTransition(async () => {
      const result = await deleteAttendanceRequestQuery(record.id);
      if (result.status) {
        toast.success(result.message || "Attendance request deleted");
        setDeleteOpen(false);
        router.refresh();
      } else {
        toast.error(result.message || "Failed to delete attendance request");
      }
    });
  };

  const approveLabel =
    record.approval2 && pendingLevel ? `Approve L${pendingLevel}` : "Approve";
  const rejectLabel =
    record.approval2 && pendingLevel ? `Reject L${pendingLevel}` : "Reject";

  return (
    <>
      <div className="flex items-center gap-1.5">
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          title="View details"
          onClick={() => setViewOpen(true)}
        >
          <Eye className="h-4 w-4" />
        </Button>

        {canAct && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-green-600 hover:text-green-700 hover:bg-green-50 dark:hover:bg-green-950/30"
              onClick={handleApprove}
              disabled={isPending}
            >
              {isPending ? (
                <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5 mr-1" />
              )}
              {approveLabel}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30"
              onClick={() => setRejectOpen(true)}
              disabled={isPending}
            >
              <X className="h-3.5 w-3.5 mr-1" />
              {rejectLabel}
            </Button>
          </>
        )}

        {canDeleteRecord && (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-destructive hover:text-destructive"
            title="Delete request"
            onClick={() => setDeleteOpen(true)}
            disabled={isPending}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>

      {/* View Details Dialog */}
      <Dialog open={viewOpen} onOpenChange={setViewOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Attendance Request Details</DialogTitle>
            <DialogDescription>
              Submitted for {record.employeeName || "Employee"} on{" "}
              {formatDate(record.attendanceDate)}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-3 rounded-md border p-3 bg-muted/20">
              <div>
                <p className="text-xs text-muted-foreground">Employee</p>
                <p className="font-medium">{record.employeeName || "-"}</p>
                {(record.employeeCode || record.employeeId) && (
                  <p className="text-xs text-muted-foreground">
                    {record.employeeCode || record.employeeId}
                  </p>
                )}
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Department</p>
                <p className="font-medium">{record.department || "-"}</p>
                {record.subDepartment && (
                  <p className="text-xs text-muted-foreground">
                    {record.subDepartment}
                  </p>
                )}
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Attendance Date</p>
                <p className="font-medium">
                  {formatDate(record.attendanceDate)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Overall Status</p>
                <Badge variant={statusVariant(record.approvalStatus)}>
                  {formatStatusLabel(record.approvalStatus || "pending")}
                </Badge>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">
                  Clock In / Out Request
                </p>
                <p className="font-medium">
                  {formatTime(record.clockInTimeRequest)} -{" "}
                  {formatTime(record.clockOutTimeRequest)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Break In / Out</p>
                <p className="font-medium">
                  {formatTime(record.breakIn)} - {formatTime(record.breakOut)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Level 1 Approval</p>
                <Badge variant={statusVariant(record.approval1Status)}>
                  {formatStatusLabel(record.approval1Status || "Pending")}
                </Badge>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Level 2 Approval</p>
                {record.approval2 ? (
                  <Badge variant={statusVariant(record.approval2Status)}>
                    {formatStatusLabel(record.approval2Status || "Pending")}
                  </Badge>
                ) : (
                  <span className="text-xs text-muted-foreground">N/A</span>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">
                Query / Reason
              </p>
              <div className="rounded-md border p-3 bg-background whitespace-pre-wrap">
                {record.query || "-"}
              </div>
            </div>

            {record.rejectionReason && (
              <div className="space-y-1">
                <p className="text-xs font-medium text-destructive">
                  Rejection Reason
                </p>
                <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-destructive whitespace-pre-wrap">
                  {record.rejectionReason}
                </div>
              </div>
            )}
          </div>

          <DialogFooter>
            {canAct && (
              <>
                <Button
                  variant="outline"
                  className="text-red-600 hover:text-red-700"
                  onClick={() => {
                    setViewOpen(false);
                    setRejectOpen(true);
                  }}
                  disabled={isPending}
                >
                  <X className="h-4 w-4 mr-1" />
                  {rejectLabel}
                </Button>
                <Button
                  onClick={() => {
                    setViewOpen(false);
                    handleApprove();
                  }}
                  disabled={isPending}
                >
                  <Check className="h-4 w-4 mr-1" />
                  {approveLabel}
                </Button>
              </>
            )}
            <Button variant="outline" onClick={() => setViewOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject Confirmation Dialog */}
      <AlertDialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject Attendance Request?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-4">
                <p>
                  Reject attendance correction request for{" "}
                  <strong>{record.employeeName || "this employee"}</strong> on{" "}
                  <strong>{formatDate(record.attendanceDate)}</strong>?
                </p>
                <div className="space-y-2 text-left">
                  <Label htmlFor={`reject-reason-${record.id}`}>
                    Rejection Reason <span className="text-destructive">*</span>
                  </Label>
                  <Textarea
                    id={`reject-reason-${record.id}`}
                    placeholder="Enter reason for rejection..."
                    rows={3}
                    value={rejectionReason}
                    onChange={(e) => setRejectionReason(e.target.value)}
                    disabled={isPending}
                  />
                </div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={isPending}
              onClick={() => setRejectionReason("")}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleReject();
              }}
              disabled={isPending || !rejectionReason.trim()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isPending ? "Rejecting..." : "Reject"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Attendance Request?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. This will permanently delete the
              attendance request for{" "}
              <strong>{record.employeeName || "this employee"}</strong> (
              {formatDate(record.attendanceDate)}).
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleDelete();
              }}
              disabled={isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isPending ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export const getColumns = (
  options: AttendanceRequestColumnOptions,
): ColumnDef<AttendanceRequestQueryRow>[] => [
  {
    accessorKey: "sNo",
    header: "S.No",
    size: 60,
  },
  {
    accessorKey: "employeeName",
    header: "Employee",
    cell: ({ row }) => {
      const employeeName = row.original.employeeName || "-";
      const employeeCode =
        row.original.employeeCode || row.original.employeeId || "";
      return (
        <div>
          <div className="font-medium">{employeeName}</div>
          {employeeCode && (
            <div className="text-xs text-muted-foreground">{employeeCode}</div>
          )}
        </div>
      );
    },
    size: 160,
  },
  {
    accessorKey: "department",
    header: "Department",
    cell: ({ row }) => {
      return (
        <div>
          <div className="text-sm">{row.original.department || "-"}</div>
          {row.original.subDepartment && (
            <div className="text-xs text-muted-foreground">
              {row.original.subDepartment}
            </div>
          )}
        </div>
      );
    },
    size: 140,
  },
  {
    accessorKey: "attendanceDate",
    header: "Att Date",
    cell: ({ row }) => formatDate(row.original.attendanceDate),
    size: 120,
    enableHiding: true,
  },
  {
    accessorKey: "clockInTimeRequest",
    header: "In/Out Request",
    cell: ({ row }) => {
      const inTime = formatTime(row.original.clockInTimeRequest);
      const outTime = formatTime(row.original.clockOutTimeRequest);
      return `${inTime} - ${outTime}`;
    },
    size: 160,
  },
  {
    accessorKey: "breakIn",
    header: "Break In/Out",
    cell: ({ row }) => {
      const breakIn = formatTime(row.original.breakIn);
      const breakOut = formatTime(row.original.breakOut);
      return `${breakIn} - ${breakOut}`;
    },
    size: 150,
  },
  {
    accessorKey: "approval1Status",
    header: "Approval 1",
    cell: ({ row }) => {
      const status = row.original.approval1Status;
      if (!status && !row.original.approval1) {
        return <span className="text-xs text-muted-foreground">Direct</span>;
      }
      return (
        <Badge variant={statusVariant(status || "pending")}>
          {formatStatusLabel(status || "pending")}
        </Badge>
      );
    },
    size: 110,
  },
  {
    accessorKey: "approval2Status",
    header: "Approval 2",
    cell: ({ row }) => {
      if (!row.original.approval2) {
        return <span className="text-xs text-muted-foreground">N/A</span>;
      }
      return (
        <Badge variant={statusVariant(row.original.approval2Status || "pending")}>
          {formatStatusLabel(row.original.approval2Status || "pending")}
        </Badge>
      );
    },
    size: 110,
  },
  {
    accessorKey: "approvalStatus",
    header: "Status",
    cell: ({ row }) => {
      const status = row.original.approvalStatus || "pending";
      return (
        <div className="space-y-1">
          <Badge variant={statusVariant(status)}>
            {formatStatusLabel(status)}
          </Badge>
          {status === "rejected" && row.original.rejectionReason && (
            <p
              className="text-xs text-destructive max-w-[160px] truncate"
              title={row.original.rejectionReason}
            >
              {row.original.rejectionReason}
            </p>
          )}
        </div>
      );
    },
    size: 120,
  },
  {
    accessorKey: "query",
    header: "Query",
    cell: ({ row }) => {
      const query = row.original.query || "-";
      return (
        <div className="max-w-[240px] truncate" title={query}>
          {query}
        </div>
      );
    },
    size: 200,
  },
  {
    id: "actions",
    header: "Actions",
    cell: ({ row }) => (
      <AttendanceRequestActionsCell record={row.original} options={options} />
    ),
    size: 200,
  },
];
