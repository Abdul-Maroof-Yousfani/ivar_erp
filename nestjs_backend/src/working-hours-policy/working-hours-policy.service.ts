import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PrismaMasterService } from '../database/prisma-master.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { runInBackground } from '../common/utils/run-in-background.util';
import { MasterDeleteGuardService } from '../common/services/master-delete-guard.service';

@Injectable()
export class WorkingHoursPolicyService {
  constructor(
    private prisma: PrismaService,
    private activityLogsService: ActivityLogsService,
    private activityLogs: ActivityLogsService,
    private readonly masterDeleteGuard: MasterDeleteGuardService,
  ) {}

  async list() {
    const items = await this.prisma.workingHoursPolicy.findMany({
      where: { isDeleted: false },
      orderBy: { createdAt: 'desc' },
    });
    return { status: true, data: items };
  }

  async get(id: string) {
    const item = await this.prisma.workingHoursPolicy.findFirst({
      where: { id, isDeleted: false },
    });
    if (!item) return { status: false, message: 'Policy not found' };
    return { status: true, data: item };
  }

  async create(
    body: any,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      // If setting as default, unset all other policies first
      if (body.isDefault) {
        await this.prisma.workingHoursPolicy.updateMany({
          where: { isDefault: true, isDeleted: false },
          data: { isDefault: false },
        });
      }

      const created = await this.prisma.workingHoursPolicy.create({
        data: {
          name: body.name,
          startWorkingHours: body.startWorkingHours,
          endWorkingHours: body.endWorkingHours,
          shortDayMins: body.shortDayMins ?? null,
          startBreakTime: body.startBreakTime ?? null,
          endBreakTime: body.endBreakTime ?? null,
          halfDayStartTime: body.halfDayStartTime ?? null,
          lateStartTime: body.lateStartTime ?? null,
          lateDeductionType: body.lateDeductionType ?? null,
          applyDeductionAfterLates: body.applyDeductionAfterLates ?? null,
          lateDeductionPercent: body.lateDeductionPercent ?? null,
          monthlyRequiredHours: body.monthlyRequiredHours ?? null,
          halfDayDeductionType: body.halfDayDeductionType ?? null,
          applyDeductionAfterHalfDays: body.applyDeductionAfterHalfDays ?? null,
          halfDayDeductionAmount: body.halfDayDeductionAmount ?? null,
          shortDayDeductionType: body.shortDayDeductionType ?? null,
          applyDeductionAfterShortDays:
            body.applyDeductionAfterShortDays ?? null,
          shortDayDeductionAmount: body.shortDayDeductionAmount ?? null,
          overtimeRate: body.overtimeRate ?? null,
          gazzetedOvertimeRate: body.gazzetedOvertimeRate ?? null,
          otStartsAt: body.otStartsAt ?? null,
          dayOverrides: body.dayOverrides ?? null,
          status: body.status ?? 'active',
          isDefault: body.isDefault ?? false,
          createdById: ctx.userId,
        },
      });

      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'create',
        module: 'working_hours_policies',
        entity: 'WorkingHoursPolicy',
        entityId: created.id,
        description: `Created working hours policy ${created.name}`,
        newValues: JSON.stringify(body),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
        }),
      );

      return { status: true, data: created };
    } catch (error: any) {
      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'create',
        module: 'working_hours_policies',
        entity: 'WorkingHoursPolicy',
        description: 'Failed to create working hours policy',
        errorMessage: error?.message,
        newValues: JSON.stringify(body),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'failure',
        }),
      );
      return {
        status: false,
        message:
          error?.code === 'P2002'
            ? 'A working hours policy with this name already exists'
            : 'Failed to create working hours policy',
      };
    }
  }

  async update(
    id: string,
    body: any,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const existing = await this.prisma.workingHoursPolicy.findFirst({
        where: { id, isDeleted: false },
      });
      if (!existing) {
        return { status: false, message: 'Working hours policy not found' };
      }

      // If setting as default, unset all other policies first
      if (body.isDefault === true && !existing.isDefault) {
        await this.prisma.workingHoursPolicy.updateMany({
          where: { isDefault: true, isDeleted: false },
          data: { isDefault: false },
        });
      }

      const updated = await this.prisma.workingHoursPolicy.update({
        where: { id },
        data: {
          name: body.name ?? existing.name,
          startWorkingHours:
            body.startWorkingHours ?? existing.startWorkingHours,
          endWorkingHours: body.endWorkingHours ?? existing.endWorkingHours,
          shortDayMins:
            body.shortDayMins !== undefined
              ? body.shortDayMins
              : existing.shortDayMins,
          startBreakTime:
            body.startBreakTime !== undefined
              ? body.startBreakTime
              : existing.startBreakTime,
          endBreakTime:
            body.endBreakTime !== undefined
              ? body.endBreakTime
              : existing.endBreakTime,
          halfDayStartTime:
            body.halfDayStartTime !== undefined
              ? body.halfDayStartTime
              : existing.halfDayStartTime,
          lateStartTime:
            body.lateStartTime !== undefined
              ? body.lateStartTime
              : existing.lateStartTime,
          lateDeductionType:
            body.lateDeductionType !== undefined
              ? body.lateDeductionType
              : existing.lateDeductionType,
          applyDeductionAfterLates:
            body.applyDeductionAfterLates !== undefined
              ? body.applyDeductionAfterLates
              : existing.applyDeductionAfterLates,
          lateDeductionPercent:
            body.lateDeductionPercent !== undefined
              ? body.lateDeductionPercent
              : existing.lateDeductionPercent,
          monthlyRequiredHours:
            body.monthlyRequiredHours !== undefined
              ? body.monthlyRequiredHours
              : existing.monthlyRequiredHours,
          halfDayDeductionType:
            body.halfDayDeductionType !== undefined
              ? body.halfDayDeductionType
              : existing.halfDayDeductionType,
          applyDeductionAfterHalfDays:
            body.applyDeductionAfterHalfDays !== undefined
              ? body.applyDeductionAfterHalfDays
              : existing.applyDeductionAfterHalfDays,
          halfDayDeductionAmount:
            body.halfDayDeductionAmount !== undefined
              ? body.halfDayDeductionAmount
              : existing.halfDayDeductionAmount,
          shortDayDeductionType:
            body.shortDayDeductionType !== undefined
              ? body.shortDayDeductionType
              : existing.shortDayDeductionType,
          applyDeductionAfterShortDays:
            body.applyDeductionAfterShortDays !== undefined
              ? body.applyDeductionAfterShortDays
              : existing.applyDeductionAfterShortDays,
          shortDayDeductionAmount:
            body.shortDayDeductionAmount !== undefined
              ? body.shortDayDeductionAmount
              : existing.shortDayDeductionAmount,
          overtimeRate:
            body.overtimeRate !== undefined
              ? body.overtimeRate
              : existing.overtimeRate,
          gazzetedOvertimeRate:
            body.gazzetedOvertimeRate !== undefined
              ? body.gazzetedOvertimeRate
              : existing.gazzetedOvertimeRate,
          otStartsAt:
            body.otStartsAt !== undefined
              ? body.otStartsAt
              : existing.otStartsAt,
          dayOverrides:
            body.dayOverrides !== undefined
              ? body.dayOverrides
              : existing.dayOverrides,
          status: body.status ?? existing.status,
          isDefault:
            body.isDefault !== undefined ? body.isDefault : existing.isDefault,
        },
      });

      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'update',
        module: 'working_hours_policies',
        entity: 'WorkingHoursPolicy',
        entityId: id,
        description: `Updated working hours policy ${updated.name}`,
        oldValues: JSON.stringify(existing),
        newValues: JSON.stringify(body),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
        }),
      );

      return { status: true, data: updated };
    } catch (error: any) {
      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'update',
        module: 'working_hours_policies',
        entity: 'WorkingHoursPolicy',
        entityId: id,
        description: 'Failed to update working hours policy',
        errorMessage: error?.message,
        newValues: JSON.stringify(body),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'failure',
        }),
      );
      return {
        status: false,
        message:
          error?.code === 'P2002'
            ? 'A working hours policy with this name already exists'
            : 'Failed to update working hours policy',
      };
    }
  }

  async remove(
    id: string,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const deleteBlocked = await this.masterDeleteGuard.checkBlocked(
        this.prisma,
        'workingHoursPolicy',
        id,
      );
      if (deleteBlocked) return { status: false, message: deleteBlocked };

      const existing = await this.prisma.workingHoursPolicy.findFirst({
        where: { id, isDeleted: false },
      });
      if (!existing) {
        return { status: false, message: 'Working hours policy not found' };
      }

      const removed = await this.prisma.workingHoursPolicy.update({
        where: { id },
        data: { isDeleted: true, deletedAt: new Date() },
      });

      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'delete',
        module: 'working_hours_policies',
        entity: 'WorkingHoursPolicy',
        entityId: id,
        description: `Deleted working hours policy ${existing.name}`,
        oldValues: JSON.stringify(existing),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
        }),
      );

      return {
        status: true,
        data: removed,
        message: 'Working hours policy deleted successfully',
      };
    } catch (error: any) {
      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'delete',
        module: 'working_hours_policies',
        entity: 'WorkingHoursPolicy',
        entityId: id,
        description: 'Failed to delete working hours policy',
        errorMessage: error?.message,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'failure',
        }),
      );
      return {
        status: false,
        message: 'Failed to delete working hours policy',
      };
    }
  }

  async setAsDefault(
    id: string,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const existing = await this.prisma.workingHoursPolicy.findFirst({
        where: { id, isDeleted: false },
      });
      if (!existing) {
        return { status: false, message: 'Working hours policy not found' };
      }

      // Unset all other policies as default
      await this.prisma.workingHoursPolicy.updateMany({
        where: { isDefault: true, isDeleted: false },
        data: { isDefault: false },
      });

      // Set this policy as default
      const updated = await this.prisma.workingHoursPolicy.update({
        where: { id },
        data: { isDefault: true },
      });

      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'update',
        module: 'working_hours_policies',
        entity: 'WorkingHoursPolicy',
        entityId: id,
        description: `Set working hours policy ${updated.name} as default`,
        oldValues: JSON.stringify({ isDefault: existing.isDefault }),
        newValues: JSON.stringify({ isDefault: true }),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
        }),
      );

      return { status: true, data: updated };
    } catch (error: any) {
      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'update',
        module: 'working_hours_policies',
        entity: 'WorkingHoursPolicy',
        entityId: id,
        description: 'Failed to set working hours policy as default',
        errorMessage: error?.message,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'failure',
        }),
      );
      return {
        status: false,
        message:
          error?.message || 'Failed to set working hours policy as default',
      };
    }
  }

  // ==================== Policy Assignments ====================

  async listAssignments(filters?: { employeeId?: string; policyId?: string }) {
    const where: any = {};
    if (filters?.employeeId) where.employeeId = filters.employeeId;
    if (filters?.policyId) where.workingHoursPolicyId = filters.policyId;

    const assignments = await this.prisma.workingHoursPolicyAssignment.findMany(
      {
        where,
        include: {
          employee: {
            select: {
              id: true,
              employeeId: true,
              employeeName: true,
              departmentId: true,
            },
          },
        },
        orderBy: { startDate: 'asc' },
      },
    );

    // Fetch Working Hours Policies from Master DB
    const policyIds = [
      ...new Set(assignments.map((a) => a.workingHoursPolicyId)),
    ];
    const policies = await this.prisma.workingHoursPolicy.findMany({
      where: { id: { in: policyIds }, isDeleted: false },
      select: {
        id: true,
        name: true,
        startWorkingHours: true,
        endWorkingHours: true,
      },
    });

    const policyMap = new Map(policies.map((p) => [p.id, p]));

    const mappedAssignments = assignments.map((assignment) => ({
      ...assignment,
      workingHoursPolicy:
        policyMap.get(assignment.workingHoursPolicyId) || null,
    }));

    return { status: true, data: mappedAssignments };
  }

  async getAssignment(id: string) {
    const assignment =
      await this.prisma.workingHoursPolicyAssignment.findUnique({
        where: { id },
        include: {
          employee: {
            select: {
              id: true,
              employeeId: true,
              employeeName: true,
            },
          },
        },
      });

    if (!assignment) return { status: false, message: 'Assignment not found' };

    // Fetch policy from Master DB
    const policy = await this.prisma.workingHoursPolicy.findFirst({
      where: { id: assignment.workingHoursPolicyId, isDeleted: false },
      select: {
        id: true,
        name: true,
        startWorkingHours: true,
        endWorkingHours: true,
      },
    });

    return {
      status: true,
      data: {
        ...assignment,
        workingHoursPolicy: policy || null,
      },
    };
  }

  private normalizeDateRange(
    startInput: string | Date,
    endInput: string | Date,
  ): { startDate: Date; endDate: Date } | null {
    const parsedStart = new Date(startInput);
    const parsedEnd = new Date(endInput);
    if (
      Number.isNaN(parsedStart.getTime()) ||
      Number.isNaN(parsedEnd.getTime())
    ) {
      return null;
    }
    const startDate = new Date(parsedStart.getTime() + 12 * 60 * 60 * 1000);
    const endDate = new Date(parsedEnd.getTime() + 12 * 60 * 60 * 1000);
    startDate.setUTCHours(0, 0, 0, 0);
    endDate.setUTCHours(23, 59, 59, 999);
    return { startDate, endDate };
  }

  private buildOverlapConditions(startDate: Date, endDate: Date) {
    return [
      {
        AND: [{ startDate: { lte: startDate } }, { endDate: { gte: startDate } }],
      },
      {
        AND: [{ startDate: { lte: endDate } }, { endDate: { gte: endDate } }],
      },
      {
        AND: [{ startDate: { gte: startDate } }, { endDate: { lte: endDate } }],
      },
    ];
  }

  /**
   * Resolve and validate the target working hours policy and employees
   * from either explicit employee IDs or a department/sub-department filter.
   */
  private async resolvePolicyAndTargets(body: {
    employeeIds?: string[];
    departmentId?: string;
    subDepartmentId?: string;
    workingHoursPolicyId: string;
  }): Promise<
    | { ok: false; message: string }
    | {
        ok: true;
        policy: {
          id: string;
          name: string;
          startWorkingHours: string;
          endWorkingHours: string;
        };
        targetEmployees: Array<{
          id: string;
          employeeId: string;
          employeeName: string;
        }>;
      }
  > {
    const policy = await this.prisma.workingHoursPolicy.findFirst({
      where: { id: body.workingHoursPolicyId, isDeleted: false },
      select: {
        id: true,
        name: true,
        startWorkingHours: true,
        endWorkingHours: true,
      },
    });
    if (!policy) {
      return { ok: false, message: 'Working hours policy not found' };
    }

    let targetEmployees: Array<{
      id: string;
      employeeId: string;
      employeeName: string;
    }> = [];

    const explicitIds = Array.from(
      new Set((body.employeeIds || []).filter(Boolean)),
    );

    if (explicitIds.length > 0) {
      targetEmployees = await this.prisma.employee.findMany({
        where: { id: { in: explicitIds } },
        select: { id: true, employeeId: true, employeeName: true },
        orderBy: { employeeName: 'asc' },
      });
    } else if (body.departmentId && body.departmentId !== 'all') {
      const whereClause: any = {
        status: 'active',
        departmentId: body.departmentId,
      };
      if (body.subDepartmentId && body.subDepartmentId !== 'all') {
        whereClause.subDepartmentId = body.subDepartmentId;
      }
      targetEmployees = await this.prisma.employee.findMany({
        where: whereClause,
        select: { id: true, employeeId: true, employeeName: true },
        orderBy: { employeeName: 'asc' },
      });
    } else {
      return {
        ok: false,
        message: 'Please select at least one employee or a specific department',
      };
    }

    if (targetEmployees.length === 0) {
      return {
        ok: false,
        message: 'No active employees found for the selected criteria',
      };
    }

    return { ok: true, policy, targetEmployees };
  }

  /**
   * Bulk update Employee.workingHoursPolicyId (default policy) for selected employees or department.
   */
  async bulkAssignDefaultPolicy(
    body: {
      employeeIds?: string[];
      departmentId?: string;
      subDepartmentId?: string;
      workingHoursPolicyId: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const resolved = await this.resolvePolicyAndTargets(body);
      if (!resolved.ok) {
        return { status: false, message: resolved.message };
      }

      const { policy, targetEmployees } = resolved;
      const targetIds = targetEmployees.map((e) => e.id);

      const updateResult = await this.prisma.employee.updateMany({
        where: { id: { in: targetIds } },
        data: { workingHoursPolicyId: body.workingHoursPolicyId },
      });

      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
          userId: ctx.userId,
          action: 'update',
          module: 'working_hours_policy_assignments',
          entity: 'Employee',
          description: `Updated default policy ${policy.name} for ${updateResult.count} employee(s)`,
          newValues: JSON.stringify({
            ...body,
            updatedCount: updateResult.count,
          }),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );

      return {
        status: true,
        message: `Default policy "${policy.name}" updated for ${updateResult.count} employee(s)`,
        data: {
          updatedCount: updateResult.count,
          policy,
        },
      };
    } catch (error: any) {
      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
          userId: ctx.userId,
          action: 'update',
          module: 'working_hours_policy_assignments',
          entity: 'Employee',
          description: 'Failed to bulk update default working hours policy',
          errorMessage: error?.message,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return {
        status: false,
        message: error?.message || 'Failed to update default policy',
      };
    }
  }

  async bulkCreateAssignments(
    body: {
      employeeIds?: string[];
      departmentId?: string;
      subDepartmentId?: string;
      workingHoursPolicyId: string;
      startDate: string | Date;
      endDate: string | Date;
      notes?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const normalized = this.normalizeDateRange(body.startDate, body.endDate);
      if (!normalized) {
        return { status: false, message: 'Invalid start date or end date' };
      }
      const { startDate, endDate } = normalized;
      if (startDate > endDate) {
        return {
          status: false,
          message: 'Start date cannot be after end date',
        };
      }

      const resolved = await this.resolvePolicyAndTargets(body);
      if (!resolved.ok) {
        return { status: false, message: resolved.message };
      }

      const { policy, targetEmployees } = resolved;

      const targetIds = targetEmployees.map((e) => e.id);
      const overlappingAssignments =
        await this.prisma.workingHoursPolicyAssignment.findMany({
          where: {
            employeeId: { in: targetIds },
            OR: this.buildOverlapConditions(startDate, endDate),
          },
          select: { employeeId: true },
        });

      const overlappingEmployeeIds = new Set(
        overlappingAssignments.map((o) => o.employeeId),
      );

      const eligibleEmployees = targetEmployees.filter(
        (emp) => !overlappingEmployeeIds.has(emp.id),
      );
      const skipped = targetEmployees
        .filter((emp) => overlappingEmployeeIds.has(emp.id))
        .map((emp) => ({
          employeeId: emp.id,
          employeeCode: emp.employeeId,
          employeeName: emp.employeeName,
          reason: 'Date range overlaps with an existing assignment',
        }));

      if (eligibleEmployees.length === 0) {
        return {
          status: false,
          message:
            targetEmployees.length === 1
              ? 'Date range overlaps with an existing assignment'
              : 'All selected employees already have overlapping policy assignments for this date range',
          data: {
            created: [],
            skipped,
            summary: {
              total: targetEmployees.length,
              createdCount: 0,
              skippedCount: skipped.length,
            },
          },
        };
      }

      const createdRecords = await this.prisma.$transaction(
        eligibleEmployees.map((emp) =>
          this.prisma.workingHoursPolicyAssignment.create({
            data: {
              employeeId: emp.id,
              workingHoursPolicyId: body.workingHoursPolicyId,
              startDate,
              endDate,
              notes: body.notes || null,
              createdById: ctx.userId,
            },
            include: {
              employee: {
                select: {
                  id: true,
                  employeeId: true,
                  employeeName: true,
                  departmentId: true,
                },
              },
            },
          }),
        ),
      );

      const policySummary = {
        id: policy.id,
        name: policy.name,
        startWorkingHours: policy.startWorkingHours,
        endWorkingHours: policy.endWorkingHours,
      };

      const mappedCreated = createdRecords.map((record) => ({
        ...record,
        workingHoursPolicy: policySummary,
      }));

      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
          userId: ctx.userId,
          action: 'create',
          module: 'working_hours_policy_assignments',
          entity: 'WorkingHoursPolicyAssignment',
          description: `Bulk assigned policy ${policy.name} to ${createdRecords.length} employee(s)`,
          newValues: JSON.stringify({
            ...body,
            createdCount: createdRecords.length,
            skippedCount: skipped.length,
          }),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );

      const message =
        skipped.length > 0
          ? `Policy "${policy.name}" assigned to ${createdRecords.length} employee(s). Skipped ${skipped.length} due to overlapping dates.`
          : `Policy "${policy.name}" assigned to ${createdRecords.length} employee(s)`;

      return {
        status: true,
        message,
        data: {
          created: mappedCreated,
          skipped,
          summary: {
            total: targetEmployees.length,
            createdCount: createdRecords.length,
            skippedCount: skipped.length,
          },
        },
      };
    } catch (error: any) {
      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
          userId: ctx.userId,
          action: 'create',
          module: 'working_hours_policy_assignments',
          entity: 'WorkingHoursPolicyAssignment',
          description: 'Failed to bulk create policy assignments',
          errorMessage: error?.message,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return {
        status: false,
        message: error?.message || 'Failed to bulk assign policy',
      };
    }
  }

  async createAssignment(
    body: {
      employeeId: string;
      workingHoursPolicyId: string;
      startDate: string | Date;
      endDate: string | Date;
      notes?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const policy = await this.prisma.workingHoursPolicy.findFirst({
        where: { id: body.workingHoursPolicyId, isDeleted: false },
      });
      if (!policy) {
        return { status: false, message: 'Working hours policy not found' };
      }

      const normalized = this.normalizeDateRange(body.startDate, body.endDate);
      if (!normalized) {
        return { status: false, message: 'Invalid start date or end date' };
      }
      const { startDate, endDate } = normalized;

      // Check for overlapping assignments
      const overlapping =
        await this.prisma.workingHoursPolicyAssignment.findFirst({
          where: {
            employeeId: body.employeeId,
            OR: this.buildOverlapConditions(startDate, endDate),
          },
        });

      if (overlapping) {
        return {
          status: false,
          message: 'Date range overlaps with an existing assignment',
        };
      }

      const created = await this.prisma.workingHoursPolicyAssignment.create({
        data: {
          employeeId: body.employeeId,
          workingHoursPolicyId: body.workingHoursPolicyId,
          startDate,
          endDate,
          notes: body.notes || null,
          createdById: ctx.userId,
        },
        include: {
          employee: {
            select: {
              id: true,
              employeeId: true,
              employeeName: true,
            },
          },
        },
      });

      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'create',
        module: 'working_hours_policy_assignments',
        entity: 'WorkingHoursPolicyAssignment',
        entityId: created.id,
        description: `Assigned policy ${policy.name} to ${(created as any).employee.employeeName}`,
        newValues: JSON.stringify(body),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
        }),
      );

      return { status: true, data: created };
    } catch (error: any) {
      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'create',
        module: 'working_hours_policy_assignments',
        entity: 'WorkingHoursPolicyAssignment',
        description: 'Failed to create policy assignment',
        errorMessage: error?.message,
        newValues: JSON.stringify(body),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'failure',
        }),
      );
      return {
        status: false,
        message: error?.message || 'Failed to create policy assignment',
      };
    }
  }

  async updateAssignment(
    id: string,
    body: {
      startDate?: string | Date;
      endDate?: string | Date;
      notes?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const existing =
        await this.prisma.workingHoursPolicyAssignment.findUnique({
          where: { id },
        });
      if (!existing) {
        return { status: false, message: 'Assignment not found' };
      }

      const startDate = body.startDate
        ? new Date(new Date(body.startDate).getTime() + 12 * 60 * 60 * 1000)
        : new Date(existing.startDate);
      const endDate = body.endDate
        ? new Date(new Date(body.endDate).getTime() + 12 * 60 * 60 * 1000)
        : new Date(existing.endDate);

      if (body.startDate) startDate.setUTCHours(0, 0, 0, 0);
      if (body.endDate) endDate.setUTCHours(23, 59, 59, 999);

      // Check for overlapping assignments (excluding current)
      const overlapping =
        await this.prisma.workingHoursPolicyAssignment.findFirst({
          where: {
            id: { not: id },
            employeeId: existing.employeeId,
            OR: this.buildOverlapConditions(startDate, endDate),
          },
        });

      if (overlapping) {
        return {
          status: false,
          message: 'Date range overlaps with an existing assignment',
        };
      }

      const updated = await this.prisma.workingHoursPolicyAssignment.update({
        where: { id },
        data: {
          startDate,
          endDate,
          notes: body.notes !== undefined ? body.notes : existing.notes,
        },
        include: {
          employee: {
            select: {
              id: true,
              employeeId: true,
              employeeName: true,
            },
          },
        },
      });

      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'update',
        module: 'working_hours_policy_assignments',
        entity: 'WorkingHoursPolicyAssignment',
        entityId: id,
        description: `Updated policy assignment for ${(updated as any).employee.employeeName}`,
        oldValues: JSON.stringify(existing),
        newValues: JSON.stringify(body),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
        }),
      );

      return { status: true, data: updated };
    } catch (error: any) {
      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'update',
        module: 'working_hours_policy_assignments',
        entity: 'WorkingHoursPolicyAssignment',
        entityId: id,
        description: 'Failed to update policy assignment',
        errorMessage: error?.message,
        newValues: JSON.stringify(body),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'failure',
        }),
      );
      return {
        status: false,
        message: error?.message || 'Failed to update policy assignment',
      };
    }
  }

  async removeAssignment(
    id: string,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const existing =
        await this.prisma.workingHoursPolicyAssignment.findUnique({
          where: { id },
          include: {
            employee: { select: { employeeName: true } },
          },
        });

      if (!existing) {
        return { status: false, message: 'Assignment not found' };
      }

      // Fetch policy from Master DB for logging
      const policy = await this.prisma.workingHoursPolicy.findFirst({
        where: { id: existing.workingHoursPolicyId, isDeleted: false },
        select: { name: true },
      });

      await this.prisma.workingHoursPolicyAssignment.delete({ where: { id } });

      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'delete',
        module: 'working_hours_policy_assignments',
        entity: 'WorkingHoursPolicyAssignment',
        entityId: id,
        description: `Removed policy ${policy?.name || (existing as any).workingHoursPolicyId} from ${(existing as any).employee.employeeName}`,
        oldValues: JSON.stringify(existing),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
        }),
      );

      return { status: true, message: 'Assignment removed successfully' };
    } catch (error: any) {
      runInBackground(
        'Activity Log',
        this.activityLogsService.log({
        userId: ctx.userId,
        action: 'delete',
        module: 'working_hours_policy_assignments',
        entity: 'WorkingHoursPolicyAssignment',
        entityId: id,
        description: 'Failed to remove policy assignment',
        errorMessage: error?.message,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'failure',
        }),
      );
      return {
        status: false,
        message: error?.message || 'Failed to remove policy assignment',
      };
    }
  }

  async getEmployeeAssignments(employeeId: string) {
    const assignments = await this.prisma.workingHoursPolicyAssignment.findMany(
      {
        where: { employeeId },
      },
    );

    // Fetch Working Hours Policies from Master DB
    const policyIds = [
      ...new Set(assignments.map((a) => a.workingHoursPolicyId)),
    ];
    const policies = await this.prisma.workingHoursPolicy.findMany({
      where: { id: { in: policyIds }, isDeleted: false },
      select: {
        id: true,
        name: true,
        startWorkingHours: true,
        endWorkingHours: true,
      },
    });

    const policyMap = new Map(policies.map((p) => [p.id, p]));

    const mappedAssignments = assignments.map((assignment) => ({
      ...assignment,
      workingHoursPolicy:
        policyMap.get(assignment.workingHoursPolicyId) || null,
    }));

    return { status: true, data: mappedAssignments };
  }
}
