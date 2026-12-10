import { getDepartments } from "@/lib/actions/department";
import { getAttendanceWarningsReport } from "@/lib/actions/attendance-warnings";
import { AttendanceWarningsReport } from "./attendance-warnings-report";
import { ListError } from "@/components/dashboard/list-error";

export const dynamic = "force-dynamic";

export default async function AttendanceWarningsPage({
  searchParams,
}: {
  searchParams: Promise<{
    employeeId?: string;
    departmentId?: string;
    subDepartmentId?: string;
    yearMonth?: string;
    status?: "all" | "read" | "unread";
  }>;
}) {
  try {
    const params = await searchParams;
    const {
      employeeId,
      departmentId,
      subDepartmentId,
      yearMonth,
      status,
    } = params;

    const [departmentsResult, reportResult] = await Promise.all([
      getDepartments().catch((err) => ({
        status: false,
        message: err.message,
        data: [],
      })),
      getAttendanceWarningsReport({
        employeeId,
        departmentId,
        subDepartmentId,
        yearMonth,
        status: status || "all",
      }),
    ]);

    const departments = departmentsResult.status
      ? departmentsResult.data || []
      : [];

    if (!reportResult.status) {
      return (
        <ListError
          title="Failed to load warning letters report"
          message={
            reportResult.message ||
            "Unable to fetch warning letters report. Please check your connection and try again."
          }
        />
      );
    }

    return (
      <AttendanceWarningsReport
        initialData={reportResult.data || []}
        initialSummary={
          reportResult.summary || { total: 0, read: 0, unread: 0, pushSent: 0 }
        }
        departments={departments}
      />
    );
  } catch (error) {
    console.error("Error in AttendanceWarningsPage:", error);
    return (
      <ListError
        title="Failed to load warning letters report"
        message={
          error instanceof Error
            ? error.message
            : "An unexpected error occurred. Please try again."
        }
      />
    );
  }
}
