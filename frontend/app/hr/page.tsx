"use client";

import { useEffect } from "react";
import { PermissionGuard } from "@/components/auth/permission-guard";
import { DashboardContent } from "@/components/dashboard/dashboard-content";
import { EmployeeDashboardContent } from "@/components/dashboard/employee-dashboard-content";
import { useAuth } from "@/components/providers/auth-provider";
import { buildSubdomainUrl } from "@/lib/navigation";

export default function HRPage() {
  const { user, isAdmin, hasPermission, loading } = useAuth();

  useEffect(() => {
    if (!loading && !isAdmin() && !hasPermission("hr.dashboard.view")) {
      const hasAnyHrPerm = Array.isArray(user?.permissions)
        ? user.permissions.some((p) => p.startsWith("hr."))
        : false;
      if (
        !hasAnyHrPerm &&
        (hasPermission("erp.report.pos-available-stock-summary") ||
          hasPermission("erp.report.available-stock-summary"))
      ) {
        window.location.href = buildSubdomainUrl("erp", "/reports/pos/available-stock-summary");
      }
    }
  }, [loading, user, isAdmin, hasPermission]);

  // Show admin dashboard for admin/super_admin
  if (isAdmin()) {
    return <DashboardContent />;
  }

  // Show employee dashboard for regular users
  return (
    <PermissionGuard permissions="hr.dashboard.view">
      <EmployeeDashboardContent />
    </PermissionGuard>
  );
}

