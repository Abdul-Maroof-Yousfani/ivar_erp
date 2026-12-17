"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import DataTable from "@/components/common/data-table";
import { Button } from "@/components/ui/button";
import { getColumns, AttendanceRequestQueryRow } from "./columns";
import { useAuth } from "@/components/providers/auth-provider";
import { AttendanceRequestQuery } from "@/lib/actions/attendance-request-query";
import type { Employee } from "@/lib/actions/exit-clearance";
import type { Department } from "@/lib/actions/department";

interface AttendanceRequestQueryListProps {
  initialQueries: AttendanceRequestQuery[];
  employees: Employee[];
  departments: Department[];
  newItemId?: string;
}

const STATUS_OPTIONS = [
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];

export function AttendanceRequestQueryList({
  initialQueries,
  employees,
  departments: allDepartments,
  newItemId,
}: AttendanceRequestQueryListProps) {
  const { user, isAdmin, hasPermission } = useAuth();
  const [selectedDepartment, setSelectedDepartment] = useState<string>("all");

  const adminUser = isAdmin();
  const canCreate = adminUser || hasPermission("hr.attendance.request");
  const canApprove = adminUser || hasPermission("hr.attendance.request-approve");
  const canDelete = adminUser || hasPermission("hr.attendance.request-delete");

  const columns = useMemo(
    () =>
      getColumns({
        isAdmin: adminUser,
        canApprove,
        canDelete,
        currentUserId: user?.id,
      }),
    [adminUser, canApprove, canDelete, user?.id],
  );

  // Get unique departments from all sources
  const departments = useMemo(() => {
    const deptSet = new Set<string>();

    allDepartments.forEach((dept) => {
      if (dept.name) deptSet.add(dept.name);
    });

    employees.forEach((emp) => {
      if (emp.department) deptSet.add(emp.department);
    });

    initialQueries.forEach((query) => {
      if (query.department) deptSet.add(query.department);
    });

    return Array.from(deptSet).sort();
  }, [allDepartments, employees, initialQueries]);

  // Filter employees based on selected department
  const filteredEmployees = useMemo(() => {
    if (selectedDepartment === "all") {
      return employees;
    }
    return employees.filter((emp) => emp.department === selectedDepartment);
  }, [employees, selectedDepartment]);

  const handleFilterChange = (key: string, value: string) => {
    if (key === "department") {
      setSelectedDepartment(value);
    }
  };

  // Preserve employee UUID in `employeeId` so DataTable's employeeId filter & resetFilterKey match cleanly,
  // while keeping the display code in `employeeCode`.
  const data: AttendanceRequestQueryRow[] = useMemo(
    () =>
      initialQueries.map((query, index) => ({
        ...query,
        id: query.id,
        employeeCode: query.employeeCode || query.employeeId,
        employeeId: query.employeeUuid || query.employeeId,
        sNo: index + 1,
      })),
    [initialQueries],
  );

  const departmentOptions = departments.map((dept) => ({
    value: dept,
    label: dept,
  }));

  const employeeOptions = useMemo(() => {
    return filteredEmployees.map((emp) => ({
      value: emp.id,
      label: `${emp.employeeName} (${emp.employeeId})`,
    }));
  }, [filteredEmployees]);

  const filters = useMemo(() => {
    const list = [
      {
        key: "approvalStatus",
        label: "Status",
        options: STATUS_OPTIONS,
      },
    ];

    if (adminUser || canApprove) {
      list.unshift(
        {
          key: "department",
          label: "Department",
          options: departmentOptions,
        },
        {
          key: "employeeId",
          label: "Employee",
          options: employeeOptions,
        },
      );
    }

    return list;
  }, [adminUser, canApprove, departmentOptions, employeeOptions]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">
            Attendance Request Queries
          </h2>
          <p className="text-muted-foreground">
            Manage and review employee attendance correction requests
          </p>
        </div>
        {canCreate && (
          <Link href="/hr/attendance/request">
            <Button>
              <Plus className="h-4 w-4 mr-2" />
              New Request
            </Button>
          </Link>
        )}
      </div>

      <DataTable
        columns={columns}
        data={data}
        newItemId={newItemId}
        searchFields={[
          { key: "employeeName", label: "Employee" },
          { key: "employeeCode", label: "Employee ID" },
          { key: "query", label: "Query" },
          { key: "department", label: "Department" },
          { key: "subDepartment", label: "Sub Department" },
        ]}
        filters={filters}
        onFilterChange={handleFilterChange}
        resetFilterKey={selectedDepartment}
        tableId="attendance-request-query-list"
      />
    </div>
  );
}
