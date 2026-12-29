"use client";

import { ColumnDef, Row } from "@tanstack/react-table";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { HighlightText } from "@/components/common/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  EllipsisIcon,
  Eye,
  Loader2,
  Trash2,
  CheckCircle2,
  XCircle,
  PlayCircle,
} from "lucide-react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import Link from "next/link";
import { format } from "date-fns";
import {
  deleteLeaveEncashment,
  approveLeaveEncashment,
  rejectLeaveEncashment,
  startLeaveEncashmentReview,
  type EncashmentWorkflowStatus,
  type LeaveEncashmentActionItem,
} from "@/lib/actions/leave-encashment";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/components/providers/auth-provider";

const PAYMENT_MONTHS = [
  { value: "01", label: "January" },
  { value: "02", label: "February" },
  { value: "03", label: "March" },
  { value: "04", label: "April" },
  { value: "05", label: "May" },
  { value: "06", label: "June" },
  { value: "07", label: "July" },
  { value: "08", label: "August" },
  { value: "09", label: "September" },
  { value: "10", label: "October" },
  { value: "11", label: "November" },
  { value: "12", label: "December" },
];

export type LeaveEncashmentRow = {
  id: string;
  sNo: number;
  employeeId: string;
  employeeUserId?: string | null;
  employeeName: string;
  employeeCode: string;
  departmentName?: string | null;
  subDepartmentName?: string | null;
  leaveTypeId?: string | null;
  leaveTypeName?: string | null;
  encashmentDate: string;
  encashmentDays: number;
  encashmentAmount: number;
  perDayAmount?: number | null;
  paymentMonth: string;
  paymentYear: string;
  paymentMonthYear: string;
  approvalStatus: string;
  approval1?: string | null;
  approval1Status?: string | null;
  approval2?: string | null;
  approval2Status?: string | null;
  workflowStatus: EncashmentWorkflowStatus;
  workflowLabel: string;
  rejectionReason?: string | null;
  employeeNote?: string | null;
  source?: string;
  status: string;
  createdAt: string;
  createdById?: string;
  timeline?: LeaveEncashmentActionItem[];
};

const workflowBadgeVariant = (status: EncashmentWorkflowStatus) => {
  if (status === "completed") return "default";
  if (status === "rejected" || status === "cancelled") return "destructive";
  if (status === "pending_ceo" || status === "pending_hr_admin") return "outline";
  return "secondary";
};

function getPendingLevel(row: LeaveEncashmentRow): 1 | 2 | null {
  if (
    row.approvalStatus === "approved" ||
    row.approvalStatus === "rejected" ||
    row.approvalStatus === "cancelled" ||
    row.status === "cancelled"
  ) {
    return null;
  }
  if (row.approval1Status !== "approved" && row.approval1Status !== "auto-approved") {
    return 1;
  }
  if (row.approval2 && row.approval2Status !== "approved") {
    return 2;
  }
  return null;
}

export const columns: ColumnDef<LeaveEncashmentRow>[] = [
  {
    id: "select",
    header: ({ table }) => (
      <Checkbox
        checked={
          table.getIsAllPageRowsSelected() ||
          (table.getIsSomePageRowsSelected() && "indeterminate")
        }
        onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
        aria-label="Select all"
      />
    ),
    cell: ({ row }) => (
      <Checkbox
        checked={row.getIsSelected()}
        onCheckedChange={(value) => row.toggleSelected(!!value)}
        aria-label="Select row"
      />
    ),
    enableSorting: false,
    enableHiding: false,
    size: 28,
  },
  {
    header: "S.No",
    accessorKey: "sNo",
    size: 60,
    enableSorting: false,
    cell: ({ row }) => <HighlightText text={row.original.sNo.toString()} />,
  },
  {
    header: "Employee Name",
    accessorKey: "employeeName",
    size: 200,
    enableSorting: true,
    cell: ({ row }) => (
      <div>
        <HighlightText text={row.original.employeeName} />
        <div className="text-xs text-muted-foreground">
          {row.original.employeeCode}
          {row.original.source === "mobile" ? " • Mobile" : ""}
        </div>
      </div>
    ),
  },
  {
    header: "Leave Type",
    accessorKey: "leaveTypeName",
    size: 140,
    enableSorting: true,
    cell: ({ row }) => row.original.leaveTypeName || "—",
  },
  {
    header: "Encashment Date",
    accessorKey: "encashmentDate",
    size: 130,
    enableSorting: true,
    cell: ({ row }) => {
      const date = row.original.encashmentDate;
      if (!date) return "—";
      try {
        return format(new Date(date), "dd-MMM-yyyy");
      } catch {
        return date;
      }
    },
  },
  {
    header: "Days",
    accessorKey: "encashmentDays",
    size: 80,
    enableSorting: true,
    cell: ({ row }) => row.original.encashmentDays.toFixed(1),
  },
  {
    header: "Amount",
    accessorKey: "encashmentAmount",
    size: 130,
    enableSorting: true,
    cell: ({ row }) =>
      row.original.encashmentAmount.toLocaleString("en-US", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }),
  },
  {
    header: "Pay Month",
    accessorKey: "paymentMonthYear",
    size: 110,
    enableSorting: true,
    cell: ({ row }) => row.original.paymentMonthYear || "—",
  },
  {
    header: "Status",
    accessorKey: "workflowLabel",
    size: 160,
    enableSorting: true,
    cell: ({ row }) => (
      <Badge variant={workflowBadgeVariant(row.original.workflowStatus)}>
        {row.original.workflowLabel}
      </Badge>
    ),
  },
  {
    id: "actions",
    header: () => <span className="sr-only">Actions</span>,
    cell: ({ row }) => <RowActions row={row} />,
    size: 60,
    enableHiding: false,
  },
];

type RowActionsProps = {
  row: Row<LeaveEncashmentRow>;
};

function RowActions({ row }: RowActionsProps) {
  const record = row.original;
  const router = useRouter();
  const { user } = useAuth();
  const [isPending, startTransition] = useTransition();
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [approveDialog, setApproveDialog] = useState(false);
  const [rejectDialog, setRejectDialog] = useState(false);

  const [remarks, setRemarks] = useState("");
  const [daysInput, setDaysInput] = useState(record.encashmentDays.toString());
  const [amountInput, setAmountInput] = useState(record.encashmentAmount.toString());
  const [paymentMonthYear, setPaymentMonthYear] = useState(
    record.paymentMonthYear || format(new Date(), "yyyy-MM")
  );
  const [rejectionReason, setRejectionReason] = useState("");

  const currentUserId = user?.id;
  const pendingLevel = getPendingLevel(record);
  const isOwnEmployeeRequest =
    !!currentUserId && record.employeeUserId === currentUserId;
  const isAssignedApprover =
    !!currentUserId &&
    ((pendingLevel === 1 && record.approval1 === currentUserId) ||
      (pendingLevel === 2 && record.approval2 === currentUserId));
  const canAct = isAssignedApprover && !isOwnEmployeeRequest;
  const canStartReview =
    canAct && pendingLevel === 1 && record.workflowStatus === "submitted";
  const canDelete = record.approvalStatus !== "approved";

  const handleOpenApprove = () => {
    setDaysInput(record.encashmentDays.toString());
    setAmountInput(record.encashmentAmount.toString());
    setPaymentMonthYear(record.paymentMonthYear || format(new Date(), "yyyy-MM"));
    setRemarks("");
    setApproveDialog(true);
  };

  const handleDaysEdit = (val: string) => {
    setDaysInput(val);
    const parsedDays = parseFloat(val);
    if (!Number.isNaN(parsedDays) && parsedDays > 0 && record.perDayAmount) {
      setAmountInput((Math.round(parsedDays * record.perDayAmount * 100) / 100).toString());
    }
  };

  const handleStartReview = () => {
    startTransition(async () => {
      const result = await startLeaveEncashmentReview(record.id);
      if (result.status) {
        toast.success("Review started (Pending at HR Admin)");
        router.refresh();
      } else {
        toast.error(result.message || "Failed to start review");
      }
    });
  };

  const handleDeleteConfirm = async () => {
    startTransition(async () => {
      const result = await deleteLeaveEncashment(record.id);
      if (result.status) {
        toast.success(result.message || "Record deleted successfully");
        setDeleteDialog(false);
        router.refresh();
      } else {
        toast.error(result.message || "Failed to delete record");
      }
    });
  };

  const handleApproveConfirm = async () => {
    const parsedDays = parseFloat(daysInput);
    const parsedAmount = parseFloat(amountInput);
    if (Number.isNaN(parsedDays) || parsedDays <= 0) {
      toast.error("Please enter valid encashment days");
      return;
    }
    const [year, month] = (paymentMonthYear || "").split("-");
    if (pendingLevel === 1 && (!year || !month)) {
      toast.error("Please select payment month");
      return;
    }

    startTransition(async () => {
      const payload: {
        remarks?: string;
        days?: number;
        amount?: number;
        paymentMonth?: string;
        paymentYear?: string;
      } = {};
      if (remarks.trim()) payload.remarks = remarks.trim();
      if (Math.abs(parsedDays - record.encashmentDays) > 1e-6) {
        payload.days = parsedDays;
      }
      if (
        !Number.isNaN(parsedAmount) &&
        Math.abs(parsedAmount - record.encashmentAmount) > 1e-6
      ) {
        payload.amount = parsedAmount;
      }
      if (year && month) {
        payload.paymentYear = year;
        payload.paymentMonth = month.padStart(2, "0");
      }

      const result = await approveLeaveEncashment(record.id, payload);
      if (result.status) {
        toast.success(result.message || "Leave encashment approved successfully");
        setApproveDialog(false);
        router.refresh();
      } else {
        toast.error(result.message || "Failed to approve leave encashment");
      }
    });
  };

  const handleRejectConfirm = async () => {
    const reason = rejectionReason.trim();
    if (!reason) {
      toast.error("Rejection reason is required");
      return;
    }
    startTransition(async () => {
      const result = await rejectLeaveEncashment(record.id, {
        remarks: reason,
        rejectionReason: reason,
      });
      if (result.status) {
        toast.success(result.message || "Leave encashment rejected successfully");
        setRejectDialog(false);
        setRejectionReason("");
        router.refresh();
      } else {
        toast.error(result.message || "Failed to reject leave encashment");
      }
    });
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <div className="flex justify-end">
            <Button size="icon" variant="ghost" className="shadow-none" aria-label="Actions">
              <EllipsisIcon size={16} />
            </Button>
          </div>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild>
            <Link href={`/hr/payroll-setup/leave-encashment/view/${record.id}`}>
              <Eye className="h-4 w-4 mr-2" />
              View & Timeline
            </Link>
          </DropdownMenuItem>
          {canStartReview && (
            <DropdownMenuItem onClick={handleStartReview} disabled={isPending}>
              <PlayCircle className="h-4 w-4 mr-2" />
              Start Review
            </DropdownMenuItem>
          )}
          {canAct && (
            <>
              <DropdownMenuItem
                onClick={handleOpenApprove}
                className="text-green-600 focus:text-green-600"
              >
                <CheckCircle2 className="h-4 w-4 mr-2" />
                Approve {pendingLevel === 1 ? "(HR Admin)" : "(CEO)"}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setRejectDialog(true)}
                className="text-destructive focus:text-destructive"
              >
                <XCircle className="h-4 w-4 mr-2" />
                Reject
              </DropdownMenuItem>
            </>
          )}
          {canDelete && (
            <DropdownMenuItem
              onClick={() => setDeleteDialog(true)}
              className="text-destructive focus:text-destructive"
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Delete
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={deleteDialog} onOpenChange={setDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Record</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete leave encashment for &quot;{record.employeeName}&quot;?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteConfirm}
              disabled={isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={approveDialog} onOpenChange={setApproveDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Approve Leave Encashment {pendingLevel === 1 ? "(HR Admin)" : "(CEO)"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Review encashment for &quot;{record.employeeName}&quot;
              {record.leaveTypeName ? ` (${record.leaveTypeName})` : ""}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor={`days-${record.id}`}>Days</Label>
                <Input
                  id={`days-${record.id}`}
                  type="number"
                  step="0.5"
                  min="0.01"
                  value={daysInput}
                  onChange={(e) => handleDaysEdit(e.target.value)}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor={`amount-${record.id}`}>Amount (PKR)</Label>
                <Input
                  id={`amount-${record.id}`}
                  type="number"
                  min="0"
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <Label>
                Payment Month {pendingLevel === 1 && <span className="text-destructive">*</span>}
              </Label>
              {(() => {
                const [selectedYear = format(new Date(), "yyyy"), selectedMonth = format(new Date(), "MM")] =
                  (paymentMonthYear || format(new Date(), "yyyy-MM")).split("-");
                const currentYear = new Date().getFullYear();
                const yearOptions = Array.from(
                  new Set([
                    currentYear - 1,
                    currentYear,
                    currentYear + 1,
                    currentYear + 2,
                    Number(selectedYear) || currentYear,
                  ])
                ).sort((a, b) => a - b);

                return (
                  <div className="mt-1 grid grid-cols-2 gap-3">
                    <Select
                      value={selectedMonth.padStart(2, "0")}
                      onValueChange={(m) =>
                        setPaymentMonthYear(`${selectedYear}-${m}`)
                      }
                    >
                      <SelectTrigger id={`paymonth-${record.id}`} className="w-full">
                        <SelectValue placeholder="Select Month" />
                      </SelectTrigger>
                      <SelectContent>
                        {PAYMENT_MONTHS.map((m) => (
                          <SelectItem key={m.value} value={m.value}>
                            {m.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={selectedYear}
                      onValueChange={(y) =>
                        setPaymentMonthYear(`${y}-${selectedMonth.padStart(2, "0")}`)
                      }
                    >
                      <SelectTrigger id={`payyear-${record.id}`} className="w-full">
                        <SelectValue placeholder="Select Year" />
                      </SelectTrigger>
                      <SelectContent>
                        {yearOptions.map((y) => (
                          <SelectItem key={y} value={y.toString()}>
                            {y}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                );
              })()}
            </div>
            <div>
              <Label htmlFor={`remarks-${record.id}`}>Remarks (Optional)</Label>
              <Textarea
                id={`remarks-${record.id}`}
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Enter approval remarks..."
                className="mt-1"
                rows={3}
              />
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleApproveConfirm();
              }}
              disabled={isPending}
              className="bg-green-600 text-white hover:bg-green-700"
            >
              {isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Approve
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={rejectDialog} onOpenChange={setRejectDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject Leave Encashment</AlertDialogTitle>
            <AlertDialogDescription>
              Please provide a reason for rejecting &quot;{record.employeeName}&quot;&apos;s request.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-2">
            <Label htmlFor={`reject-${record.id}`}>
              Rejection Reason <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id={`reject-${record.id}`}
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              placeholder="Enter mandatory reason for rejection..."
              className="mt-2"
              rows={3}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setRejectionReason("")}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleRejectConfirm();
              }}
              disabled={isPending || !rejectionReason.trim()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Reject
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
