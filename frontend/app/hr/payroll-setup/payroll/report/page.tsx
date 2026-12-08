import { Metadata } from "next";
import { ReportContent } from "./report-content";
import { getDepartments } from "@/lib/actions/department";
import { getAllowanceHeads } from "@/lib/actions/allowance";

export const metadata: Metadata = {
    title: "Payroll Report | HRM",
    description: "View and export detailed payroll reports.",
};

export default async function PayrollReportPage() {
    const [departmentsResponse, allowanceHeadsResponse] = await Promise.all([
        getDepartments(),
        getAllowanceHeads(),
    ]);
    const departments = departmentsResponse.status ? departmentsResponse.data || [] : [];
    const allowanceHeads =
        allowanceHeadsResponse.status && allowanceHeadsResponse.data
            ? allowanceHeadsResponse.data.filter((h) => h.status === "active")
            : [];

    return (
        <div className="flex-1 space-y-4 p-4 md:p-8 pt-6">
            <ReportContent
                initialDepartments={departments}
                initialAllowanceHeads={allowanceHeads}
            />
        </div>
    );
}
