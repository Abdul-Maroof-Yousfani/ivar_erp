import Link from "next/link";
import { format } from "date-fns";
import { ArrowLeft, CheckCircle2, Clock, FileText, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getLeaveEncashmentById } from "@/lib/actions/leave-encashment";
import { ListError } from "@/components/dashboard/list-error";

export const dynamic = "force-dynamic";

export default async function LeaveEncashmentViewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const res = await getLeaveEncashmentById(id);

  if (!res.status || !res.data) {
    return (
      <ListError
        title="Leave Encashment Not Found"
        message={res.message || "Unable to load leave encashment details."}
      />
    );
  }

  const item = res.data;
  const workflowStatus = item.workflowStatus || "pending_hr_admin";
  const badgeVariant =
    workflowStatus === "completed"
      ? "default"
      : workflowStatus === "rejected" || workflowStatus === "cancelled"
        ? "destructive"
        : "secondary";

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-10">
      <div className="flex items-center justify-between gap-4">
        <Link href="/hr/payroll-setup/leave-encashment/list">
          <Button variant="ghost" size="sm">
            <ArrowLeft className="h-4 w-4 mr-2" />
            Back to List
          </Button>
        </Link>
        <Badge variant={badgeVariant}>{item.workflowLabel || item.approvalStatus}</Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-xl">
            Leave Encashment Request — {item.employee?.employeeName || "Employee"}
          </CardTitle>
          <CardDescription>
            Employee ID: {item.employee?.employeeId || "—"} • Source:{" "}
            {item.source === "mobile" ? "Mobile App" : "Web Portal"}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
          <div>
            <div className="text-muted-foreground">Leave Type</div>
            <div className="font-medium">{item.leaveTypeName || "Legacy / Unspecified"}</div>
          </div>
          <div>
            <div className="text-muted-foreground">Encashment Days</div>
            <div className="font-medium">{Number(item.encashmentDays).toFixed(2)}</div>
          </div>
          <div>
            <div className="text-muted-foreground">Total Amount</div>
            <div className="font-medium">
              {Number(item.encashmentAmount).toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}{" "}
              PKR
            </div>
          </div>
          <div>
            <div className="text-muted-foreground">Gross Salary</div>
            <div className="font-medium">
              {item.grossSalary != null
                ? `${Number(item.grossSalary).toLocaleString("en-US")} PKR`
                : "—"}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground">Per Day Rate</div>
            <div className="font-medium">
              {item.perDayAmount != null
                ? `${Number(item.perDayAmount).toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })} PKR`
                : "—"}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground">Payment Month</div>
            <div className="font-medium">{item.paymentMonthYear || "—"}</div>
          </div>
          {item.employeeNote && (
            <div className="md:col-span-3">
              <div className="text-muted-foreground">Employee Note</div>
              <div className="font-medium mt-0.5">{item.employeeNote}</div>
            </div>
          )}
          {item.rejectionReason && (
            <div className="md:col-span-3 rounded-md border border-destructive/30 bg-destructive/5 p-3">
              <div className="text-xs font-semibold text-destructive">Rejection Reason</div>
              <div className="mt-1">{item.rejectionReason}</div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Approval & Remarks Timeline</CardTitle>
          <CardDescription>
            Full history of actions and remarks by Employee, HR Admin, and CEO
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!item.timeline || item.timeline.length === 0 ? (
            <p className="text-sm text-muted-foreground">No timeline events recorded yet.</p>
          ) : (
            <div className="space-y-4">
              {item.timeline.map((event) => {
                const isReject = event.action === "rejected" || event.action === "cancelled";
                const isApprove = event.action === "approved";
                const Icon = isReject ? XCircle : isApprove ? CheckCircle2 : event.action === "submitted" ? FileText : Clock;
                return (
                  <div
                    key={event.id}
                    className="flex items-start gap-3 rounded-lg border p-3 text-sm"
                  >
                    <Icon
                      className={`h-5 w-5 mt-0.5 shrink-0 ${
                        isReject
                          ? "text-destructive"
                          : isApprove
                            ? "text-green-600"
                            : "text-muted-foreground"
                      }`}
                    />
                    <div className="flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-medium">
                          {event.actorName}{" "}
                          <span className="text-xs text-muted-foreground">
                            ({event.actorRole}
                            {event.level ? ` • Level ${event.level}` : ""})
                          </span>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {format(new Date(event.at), "dd-MMM-yyyy hh:mm a")}
                        </div>
                      </div>
                      <div className="text-xs uppercase tracking-wide text-muted-foreground">
                        {event.action.replace(/_/g, " ")}
                      </div>
                      {event.remarks && <div className="text-foreground">{event.remarks}</div>}
                      {event.details?.before && event.details?.after && (
                        <div className="text-xs text-muted-foreground bg-muted/50 rounded p-2 mt-1">
                          Updated: Days {event.details.before.days} → {event.details.after.days} •
                          Amount {event.details.before.amount} → {event.details.after.amount} •
                          Pay Month {event.details.before.paymentMonthYear} →{" "}
                          {event.details.after.paymentMonthYear}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
