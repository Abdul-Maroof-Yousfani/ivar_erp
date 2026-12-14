"use client";

import { PermissionGuard } from "@/components/auth/permission-guard";
import { OverallStockMatrixReport } from "@/components/reports/overall-stock-matrix-report";

export default function ErpOverallStockMatrixReportPage() {
  return (
    <PermissionGuard permissions={["erp.report.available-stock-summary", "erp.report.view"]}>
      <OverallStockMatrixReport />
    </PermissionGuard>
  );
}
