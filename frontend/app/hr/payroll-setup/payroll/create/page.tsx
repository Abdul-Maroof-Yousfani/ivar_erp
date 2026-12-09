
import { Suspense } from "react";
import { GeneratePayrollClient } from "./client";
import { getDepartments } from "@/lib/actions/department";
import { getAllowanceHeads } from "@/lib/actions/allowance";
import { getCurrentUser } from "@/lib/auth";

export const metadata = {
    title: "Generate Payroll | HRM",
    description: "Generate monthly payroll for employees",
};

export default async function GeneratePayrollPage() {
    const [departmentsResult, allowanceHeadsResult, user] = await Promise.all([
        getDepartments(),
        getAllowanceHeads(),
        getCurrentUser(),
    ]);

    const departments = departmentsResult.status ? departmentsResult.data : [];
    const allowanceHeads =
        allowanceHeadsResult.status && allowanceHeadsResult.data
            ? allowanceHeadsResult.data.filter((h) => h.status === "active")
            : [];
    const userId = user?.id?.toString() || "";

    return (
        <Suspense fallback={<div>Loading...</div>}>
            <GeneratePayrollClient
                initialDepartments={departments}
                initialAllowanceHeads={allowanceHeads}
                currentUserId={userId}
            />
        </Suspense>
    );
}
