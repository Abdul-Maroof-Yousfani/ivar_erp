import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PrismaMasterService } from '../database/prisma-master.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { NotificationsService } from '../notifications/notifications.service';
import { LeaveApplicationService } from '../leave-application/leave-application.service';
import {
  CreateLeaveEncashmentDto,
  UpdateLeaveEncashmentDto,
  ApproveLeaveEncashmentDto,
  CreateMyLeaveEncashmentDto,
} from './dto/leave-encashment.dto';
import {
  LEVEL_ROLE_LABELS,
  WORKFLOW_LABELS,
  calcEncashment,
  currentPaymentPeriod,
  deriveWorkflowStatus,
  getPendingLevel,
  isValidDays,
  round2,
  validatePaymentPeriod,
} from './leave-encashment.workflow';

type Ctx = {
  userId?: string;
  ipAddress?: string;
  userAgent?: string;
  isAdmin?: boolean;
};

@Injectable()
export class LeaveEncashmentService {
  constructor(
    private prisma: PrismaService,
    private prismaMaster: PrismaMasterService,
    private activityLogs: ActivityLogsService,
    private notifications: NotificationsService,
    private leaveApplication: LeaveApplicationService,
  ) {}

  private async resolveApproverUserId(args: {
    level: {
      approverType: string;
      departmentHeadMode?: string | null;
      specificEmployeeId?: string | null;
      departmentId?: string | null;
      subDepartmentId?: string | null;
    };
    employee: {
      departmentId: string;
      subDepartmentId?: string | null;
      reportingManager?: string | null;
    };
  }) {
    const { level, employee } = args;

    if (level.approverType === 'reporting-manager') {
      if (!employee.reportingManager) return null;
      const manager = await this.prisma.employee.findUnique({
        where: { id: employee.reportingManager },
        select: { userId: true },
      });
      return manager?.userId || null;
    }

    if (level.approverType === 'specific-employee') {
      if (!level.specificEmployeeId) return null;
      const specific = await this.prisma.employee.findUnique({
        where: { id: level.specificEmployeeId },
        select: { userId: true },
      });
      return specific?.userId || null;
    }

    if (level.approverType === 'department-head') {
      const departmentId =
        level.departmentHeadMode === 'specific'
          ? level.departmentId
          : employee.departmentId;
      if (!departmentId) return null;
      const department = await this.prisma.department.findUnique({
        where: { id: departmentId },
        select: { headId: true },
      });
      if (!department?.headId) return null;
      const head = await this.prisma.employee.findUnique({
        where: { id: department.headId },
        select: { userId: true },
      });
      return head?.userId || null;
    }

    if (level.approverType === 'sub-department-head') {
      const subDepartmentId =
        level.departmentHeadMode === 'specific'
          ? level.subDepartmentId
          : employee.subDepartmentId;
      if (!subDepartmentId) return null;
      const subDepartment = await this.prisma.subDepartment.findUnique({
        where: { id: subDepartmentId },
        select: { headId: true },
      });
      if (!subDepartment?.headId) return null;
      const head = await this.prisma.employee.findUnique({
        where: { id: subDepartment.headId },
        select: { userId: true },
      });
      return head?.userId || null;
    }

    if (level.approverType === 'admin') {
      const adminUser = await this.prismaMaster.user.findFirst({
        where: {
          status: 'active',
          role: {
            OR: [
              { name: { in: ['admin', 'Admin', 'ADMIN', 'super_admin'] } },
              { isSystem: true },
            ],
          },
        },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
      return adminUser?.id || null;
    }

    return null;
  }

  private async enrichSingleLeaveEncashment(leaveEncashment: any) {
    if (!leaveEncashment) return null;

    const [department, subDepartment, approvedBy, createdBy, updatedBy] =
      await Promise.all([
        leaveEncashment.employee?.departmentId
          ? this.prisma.department.findUnique({
              where: { id: leaveEncashment.employee.departmentId },
              select: { id: true, name: true },
            })
          : null,
        leaveEncashment.employee?.subDepartmentId
          ? this.prisma.subDepartment.findUnique({
              where: { id: leaveEncashment.employee.subDepartmentId },
              select: { id: true, name: true },
            })
          : null,
        leaveEncashment.approvedById
          ? this.prismaMaster.user.findUnique({
              where: { id: leaveEncashment.approvedById },
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            })
          : null,
        leaveEncashment.createdById
          ? this.prismaMaster.user.findUnique({
              where: { id: leaveEncashment.createdById },
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            })
          : null,
        leaveEncashment.updatedById
          ? this.prismaMaster.user.findUnique({
              where: { id: leaveEncashment.updatedById },
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            })
          : null,
      ]);

    return {
      ...leaveEncashment,
      employee: leaveEncashment.employee
        ? {
            ...leaveEncashment.employee,
            department,
            subDepartment,
          }
        : null,
      approvedBy,
      createdBy,
      updatedBy,
    };
  }

  private getPendingApprovalLevel(req: any): 1 | 2 | null {
    return getPendingLevel(req);
  }

  async list(
    params?: {
      employeeId?: string;
      paymentMonth?: string;
      paymentYear?: string;
      paymentMonthYear?: string;
      approvalStatus?: string;
      status?: string;
    },
    user?: any,
  ) {
    try {
      const where: any = {};

      // If user is not admin, they see:
      // 1. Requests they created (createdById)
      // 2. Requests for their employee record (employeeId)
      // 3. Requests where they are an approver (approval1 or approval2)
      const isAdmin = this.isAdminUser(user);
      const currentUserId = user?.userId || user?.id;

      if (!isAdmin && currentUserId) {
        // Show requests created by user OR for user's employee record OR where user is an approver.
        // NOTE: never put an undefined value inside OR (Prisma treats it as "match all").
        const myEmployee = await this.getEmployeeByUserId(currentUserId);
        where.OR = [
          { createdById: currentUserId },
          { approval1: currentUserId },
          { approval2: currentUserId },
          ...(myEmployee ? [{ employeeId: myEmployee.id }] : []),
        ];
        if (params?.employeeId) {
          where.AND = [{ employeeId: params.employeeId }];
        }
      } else if (params?.employeeId) {
        where.employeeId = params.employeeId;
      }

      if (params?.employeeId && isAdmin) {
        where.employeeId = params.employeeId;
      }

      if (params?.paymentMonth) {
        where.paymentMonth = params.paymentMonth;
      }

      if (params?.paymentYear) {
        where.paymentYear = params.paymentYear;
      }

      if (params?.paymentMonthYear) {
        where.paymentMonthYear = params.paymentMonthYear;
      }

      if (params?.approvalStatus) {
        where.approvalStatus = params.approvalStatus;
      }

      if (params?.status) {
        where.status = params.status;
      }

      const leaveEncashments = await this.prisma.leaveEncashment.findMany({
        where,
        include: {
          employee: {
            select: {
              id: true,
              userId: true,
              employeeId: true,
              employeeName: true,
              departmentId: true,
              subDepartmentId: true,
            },
          },
          actions: { orderBy: { createdAt: 'asc' } },
        },
        orderBy: {
          createdAt: 'desc',
        },
      });

      if (leaveEncashments.length === 0) {
        return { status: true, data: [] };
      }

      // Collect Master IDs
      const deptIds = [
        ...new Set(
          leaveEncashments.map((l) => l.employee?.departmentId).filter(Boolean),
        ),
      ] as string[];
      const subDeptIds = [
        ...new Set(
          leaveEncashments
            .map((l) => l.employee?.subDepartmentId)
            .filter(Boolean),
        ),
      ] as string[];
      const leaveTypeIds = [
        ...new Set(
          leaveEncashments.map((l) => (l as any).leaveTypeId).filter(Boolean),
        ),
      ] as string[];
      const userIds = [
        ...new Set(
          [
            ...leaveEncashments.map((l) => l.approvedById),
            ...leaveEncashments.map((l) => l.createdById),
            ...leaveEncashments.map((l) => l.updatedById),
            ...leaveEncashments.map((l) => l.approval1),
            ...leaveEncashments.map((l) => l.approval2),
          ].filter(Boolean),
        ),
      ] as string[];

      const [departments, subDepartments, leaveTypes, users] =
        await Promise.all([
          this.prisma.department.findMany({
            where: { id: { in: deptIds } },
            select: { id: true, name: true },
          }),
          this.prisma.subDepartment.findMany({
            where: { id: { in: subDeptIds } },
            select: { id: true, name: true },
          }),
          leaveTypeIds.length
            ? this.prisma.leaveType.findMany({
                where: { id: { in: leaveTypeIds } },
                select: { id: true, name: true },
              })
            : Promise.resolve([] as { id: string; name: string }[]),
          this.prismaMaster.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, firstName: true, lastName: true, email: true },
          }),
        ]);

      const deptMap = new Map(departments.map((d) => [d.id, d]));
      const subDeptMap = new Map(subDepartments.map((sd) => [sd.id, sd]));
      const ltMap = new Map(leaveTypes.map((lt) => [lt.id, lt.name]));
      const userMap = new Map(users.map((u) => [u.id, u]));

      const enriched = leaveEncashments.map((l) => {
        const le = l as any;
        return {
          ...le,
          leaveTypeName: le.leaveTypeId
            ? ltMap.get(le.leaveTypeId) || null
            : null,
          employee: le.employee
            ? {
                ...le.employee,
                department: deptMap.get(le.employee.departmentId) || null,
                subDepartment:
                  subDeptMap.get(le.employee.subDepartmentId) || null,
              }
            : null,
          approvedBy: userMap.get(le.approvedById) || null,
          createdBy: userMap.get(le.createdById) || null,
          updatedBy: userMap.get(le.updatedById) || null,
          ...this.buildWorkflow(le),
          timeline: (le.actions || []).map((a: any) => this.mapAction(a)),
        };
      });

      return { status: true, data: enriched };
    } catch (error) {
      console.error('Error listing leave encashments:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to list leave encashments',
      };
    }
  }

  async get(id: string, user?: any) {
    try {
      const leaveEncashment = await this.prisma.leaveEncashment.findUnique({
        where: { id },
        include: {
          employee: {
            select: {
              id: true,
              userId: true,
              employeeId: true,
              employeeName: true,
              departmentId: true,
              subDepartmentId: true,
            },
          },
          actions: { orderBy: { createdAt: 'asc' } },
        },
      });

      if (!leaveEncashment) {
        return { status: false, message: 'Leave encashment not found' };
      }

      // Ownership check: admins see everything; others only their own / approver items
      const currentUserId = user?.userId || user?.id;
      if (user && !this.isAdminUser(user)) {
        const le: any = leaveEncashment;
        const allowed =
          !!currentUserId &&
          (le.createdById === currentUserId ||
            le.employee?.userId === currentUserId ||
            le.approval1 === currentUserId ||
            le.approval2 === currentUserId);
        if (!allowed) return { status: false, message: 'Forbidden' };
      }

      const enriched = await this.enrichSingleLeaveEncashment(leaveEncashment);
      const leaveType = (leaveEncashment as any).leaveTypeId
        ? await this.prisma.leaveType.findUnique({
            where: { id: (leaveEncashment as any).leaveTypeId },
            select: { name: true },
          })
        : null;

      return {
        status: true,
        data: {
          ...enriched,
          leaveTypeName: leaveType?.name || null,
          ...this.buildWorkflow(leaveEncashment),
          timeline: (leaveEncashment as any).actions.map((a: any) =>
            this.mapAction(a),
          ),
        },
      };
    } catch (error) {
      console.error('Error getting leave encashment:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to get leave encashment',
      };
    }
  }

  async create(
    body: CreateLeaveEncashmentDto,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      if (!body.leaveEncashments || body.leaveEncashments.length === 0) {
        return {
          status: false,
          message: 'At least one leave encashment item is required',
        };
      }

      // Validate all employees exist
      const employeeIds = [
        ...new Set(body.leaveEncashments.map((l) => l.employeeId)),
      ];
      const employees = await this.prisma.employee.findMany({
        where: { id: { in: employeeIds } },
        select: {
          id: true,
          userId: true,
          employeeSalary: true,
          departmentId: true,
          subDepartmentId: true,
          reportingManager: true,
        },
      });

      if (employees.length !== employeeIds.length) {
        return { status: false, message: 'One or more employees not found' };
      }

      const employeeById = new Map(employees.map((e) => [e.id, e]));

      // Server-side validation + pricing when the leave type is supplied
      const pricedByItem = new Map<any, any>();
      const batchReserved = new Map<string, Map<string, number>>();
      for (const item of body.leaveEncashments) {
        if (!item.leaveTypeId) continue; // legacy behaviour (client priced)
        const emp = employeeById.get(item.employeeId);
        if (!emp) continue;
        if (!batchReserved.has(emp.id)) batchReserved.set(emp.id, new Map());
        const reserved = batchReserved.get(emp.id)!;
        const check = await this.priceAndValidate({
          employee: emp,
          leaveTypeId: item.leaveTypeId,
          days: Number(item.encashmentDays),
          reserved,
        });
        if ('error' in check) return { status: false, message: check.error };
        pricedByItem.set(item, check.pricing);
        reserved.set(
          item.leaveTypeId,
          (reserved.get(item.leaveTypeId) || 0) + Number(item.encashmentDays),
        );
      }
      const actor = ctx.userId
        ? await this.getActor(ctx.userId)
        : { name: 'System', role: 'System' };

      const forwarding =
        await this.prisma.requestForwardingConfiguration.findUnique({
          where: { requestType: 'leave-encashment' },
          include: { approvalLevels: { orderBy: { level: 'asc' } } },
        });
      const activeForwarding =
        forwarding && forwarding.status === 'active' ? forwarding : null;

      const result = await this.prisma.$transaction(async (tx) => {
        const createdLeaveEncashments: any[] = [];

        for (const leaveEncashmentItem of body.leaveEncashments) {
          const encashmentDate = new Date(leaveEncashmentItem.encashmentDate);

          const employee = employeeById.get(leaveEncashmentItem.employeeId);
          if (!employee) {
            throw new Error('Employee not found');
          }

          const approval = await this.buildApprovalFields(employee, {
            requireFlow: false,
            forwardingOverride: activeForwarding,
          });

          const priced = pricedByItem.get(leaveEncashmentItem);
          const created = await tx.leaveEncashment.create({
            data: {
              employeeId: leaveEncashmentItem.employeeId,
              encashmentDate: encashmentDate,
              encashmentDays: leaveEncashmentItem.encashmentDays,
              encashmentAmount: priced
                ? priced.encashmentAmount
                : leaveEncashmentItem.encashmentAmount,
              leaveTypeId: leaveEncashmentItem.leaveTypeId ?? null,
              employeeNote: leaveEncashmentItem.employeeNote ?? null,
              source: 'web',
              paymentMonth: leaveEncashmentItem.paymentMonth,
              paymentYear: leaveEncashmentItem.paymentYear,
              paymentMonthYear: leaveEncashmentItem.paymentMonthYear,
              grossSalary: priced
                ? priced.grossSalary
                : leaveEncashmentItem.grossSalary
                  ? leaveEncashmentItem.grossSalary
                  : null,
              annualSalary: priced
                ? priced.annualSalary
                : leaveEncashmentItem.annualSalary
                  ? leaveEncashmentItem.annualSalary
                  : null,
              perDayAmount: priced
                ? priced.perDayAmount
                : leaveEncashmentItem.perDayAmount
                  ? leaveEncashmentItem.perDayAmount
                  : null,
              ...approval,
              createdById: ctx.userId,
            },
            include: {
              employee: {
                select: {
                  id: true,
                  employeeId: true,
                  employeeName: true,
                  departmentId: true,
                  subDepartmentId: true,
                },
              },
            },
          });
          await tx.leaveEncashmentAction.create({
            data: {
              encashmentId: created.id,
              level: null,
              action: 'submitted',
              remarks: leaveEncashmentItem.employeeNote || null,
              actorUserId: ctx.userId || 'system',
              actorName: actor.name,
              actorRole: actor.role,
            },
          });
          if (approval.approvalStatus === 'approved') {
            await tx.leaveEncashmentAction.create({
              data: {
                encashmentId: created.id,
                level: 1,
                action: 'approved',
                remarks: 'Auto-approved',
                actorUserId: ctx.userId || 'system',
                actorName: 'System',
                actorRole: 'System',
              },
            });
          } else if (
            approval.approval1Status === 'auto-approved' &&
            approval.approval2
          ) {
            await tx.leaveEncashmentAction.create({
              data: {
                encashmentId: created.id,
                level: 1,
                action: 'approved',
                remarks: 'Level 1 skipped (requester is Level 1 approver)',
                actorUserId: ctx.userId || 'system',
                actorName: 'System',
                actorRole: 'System',
              },
            });
          }
          createdLeaveEncashments.push(created);
        }

        return createdLeaveEncashments;
      });

      // Notify first active approver (Level 1, or Level 2 if Level 1 was skipped)
      for (const c of result) {
        if (c.approvalStatus !== 'pending') continue;
        const nextLevel =
          c.approval1Status === 'auto-approved' && c.approval2 ? 2 : 1;
        const targetApprover = nextLevel === 2 ? c.approval2 : c.approval1;
        if (targetApprover) {
          await this.safeNotify({
            userId: targetApprover,
            title: 'Leave encashment awaiting your approval',
            message: `${c.employee?.employeeName || 'Employee'} - encashment of ${Number(c.encashmentDays)} day(s)`,
            actionType: 'leave-encashment.pending-approval',
            encashmentId: c.id,
            level: nextLevel,
            priority: 'high',
          });
        }
      }

      // Enrich result with Master data
      const enrichedResult = await Promise.all(
        result.map((l) => this.enrichSingleLeaveEncashment(l)),
      );

      // Log activity
      if (Array.isArray(result) && result.length > 0 && ctx.userId) {
        await this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'leave-encashment',
          entity: 'LeaveEncashment',
          entityId: result[0].id,
          description: `Created ${result.length} leave encashment request(s)`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        });
      }

      return {
        status: true,
        data: enrichedResult,
        message: `Successfully created ${result.length} leave encashment request(s)`,
      };
    } catch (error) {
      console.error('Error creating leave encashment:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to create leave encashment',
      };
    }
  }

  async update(id: string, body: UpdateLeaveEncashmentDto, ctx: Ctx) {
    try {
      const existing = await this.prisma.leaveEncashment.findUnique({
        where: { id },
      });

      if (!existing) {
        return { status: false, message: 'Leave encashment not found' };
      }

      // Workflow state can only be changed through approve / reject / cancel.
      // Non-admins also cannot edit requests that already reached a final state.
      if (
        !ctx.isAdmin &&
        ['approved', 'rejected', 'cancelled'].includes(existing.approvalStatus)
      ) {
        return {
          status: false,
          message: `Cannot edit a ${existing.approvalStatus} leave encashment`,
        };
      }

      const updateData: any = {
        updatedById: ctx.userId,
      };

      if (body.encashmentDate !== undefined) {
        updateData.encashmentDate = new Date(body.encashmentDate);
      }

      if (body.encashmentDays !== undefined) {
        updateData.encashmentDays = body.encashmentDays;
      }

      if (body.encashmentAmount !== undefined) {
        updateData.encashmentAmount = body.encashmentAmount;
      }

      // Leave-type linked requests: validate balance + re-price on the server
      if (existing.leaveTypeId && body.encashmentDays !== undefined) {
        const emp = await this.prisma.employee.findUnique({
          where: { id: existing.employeeId },
          select: { id: true, employeeSalary: true },
        });
        if (!emp) return { status: false, message: 'Employee not found' };
        const check = await this.priceAndValidate({
          employee: emp,
          leaveTypeId: existing.leaveTypeId,
          days: Number(body.encashmentDays),
          ignoreReservedDays: Number(existing.encashmentDays),
        });
        if ('error' in check) return { status: false, message: check.error };
        updateData.encashmentAmount = check.pricing.encashmentAmount;
        updateData.grossSalary = check.pricing.grossSalary;
        updateData.annualSalary = check.pricing.annualSalary;
        updateData.perDayAmount = check.pricing.perDayAmount;
      }

      if (body.paymentMonth !== undefined) {
        updateData.paymentMonth = body.paymentMonth;
      }

      if (body.paymentYear !== undefined) {
        updateData.paymentYear = body.paymentYear;
      }

      if (body.paymentMonthYear !== undefined) {
        updateData.paymentMonthYear = body.paymentMonthYear;
      }

      if (
        body.grossSalary !== undefined &&
        updateData.grossSalary === undefined
      ) {
        updateData.grossSalary = body.grossSalary;
      }

      if (
        body.annualSalary !== undefined &&
        updateData.annualSalary === undefined
      ) {
        updateData.annualSalary = body.annualSalary;
      }

      if (
        body.perDayAmount !== undefined &&
        updateData.perDayAmount === undefined
      ) {
        updateData.perDayAmount = body.perDayAmount;
      }

      // Direct status changes are restricted to admins (workflow bypass protection)
      if (ctx.isAdmin) {
        if (body.approvalStatus !== undefined) {
          updateData.approvalStatus = body.approvalStatus;
        }

        if (body.rejectionReason !== undefined) {
          updateData.rejectionReason = body.rejectionReason;
        }

        if (body.status !== undefined) {
          updateData.status = body.status;
        }
      }

      const updated = await this.prisma.leaveEncashment.update({
        where: { id },
        data: updateData,
        include: {
          employee: {
            select: {
              id: true,
              employeeId: true,
              employeeName: true,
              departmentId: true,
              subDepartmentId: true,
            },
          },
        },
      });

      // Log activity
      if (ctx.userId) {
        await this.activityLogs.log({
          userId: ctx.userId,
          action: 'update',
          module: 'leave-encashment',
          entity: 'LeaveEncashment',
          entityId: id,
          description: 'Updated leave encashment request',
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        });
      }

      const enriched = await this.enrichSingleLeaveEncashment(updated);

      return {
        status: true,
        data: enriched,
        message: 'Leave encashment updated successfully',
      };
    } catch (error) {
      console.error('Error updating leave encashment:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to update leave encashment',
      };
    }
  }

  // ---------------------------------------------------------------------
  // Shared helpers (workflow / notifications / mobile mapping)
  // ---------------------------------------------------------------------

  private isAdminUser(user?: any): boolean {
    const roleName = (user?.roleName || '').toLowerCase();
    return (
      ['admin', 'super admin', 'super_admin'].includes(roleName) ||
      (Array.isArray(user?.permissions) && user.permissions.includes('*'))
    );
  }

  private async getActor(userId: string, level?: number | null) {
    const user = await this.prismaMaster.user.findUnique({
      where: { id: userId },
      select: {
        firstName: true,
        lastName: true,
        email: true,
        role: { select: { name: true } },
      },
    });
    const name =
      `${user?.firstName || ''} ${user?.lastName || ''}`.trim() ||
      user?.email ||
      'Unknown';
    const role =
      user?.role?.name ||
      (level ? LEVEL_ROLE_LABELS[level] : null) ||
      'Employee';
    return { name, role };
  }

  private async safeNotify(input: {
    userId?: string | null;
    title: string;
    message: string;
    actionType: string;
    encashmentId: string;
    level?: number;
    priority?: 'low' | 'normal' | 'high' | 'urgent';
  }) {
    if (!input.userId) return;
    try {
      await this.notifications.create({
        userId: input.userId,
        title: input.title,
        message: input.message,
        category: 'leave-encashment',
        priority: input.priority || 'normal',
        actionType: input.actionType,
        actionPayload: {
          encashmentId: input.encashmentId,
          ...(input.level ? { level: input.level } : {}),
        },
        entityType: 'LeaveEncashment',
        entityId: input.encashmentId,
        channels: ['inApp', 'push'],
      });
    } catch (error) {
      console.error('Leave encashment notification failed:', error);
    }
  }

  private async getEmployeeByUserId(userId: string) {
    return this.prisma.employee.findFirst({
      where: { userId },
      select: {
        id: true,
        employeeId: true,
        employeeName: true,
        userId: true,
        departmentId: true,
        subDepartmentId: true,
        reportingManager: true,
        employeeSalary: true,
      },
    });
  }

  /** Validate days against leave balance and price the request on the server. */
  private async priceAndValidate(args: {
    employee: { id: string; employeeSalary?: any };
    leaveTypeId: string;
    days: number;
    reserved?: Map<string, number>;
    ignoreReservedDays?: number;
  }): Promise<
    | { error: string }
    | {
        pricing: {
          grossSalary: number;
          annualSalary: number;
          perDayAmount: number;
          encashmentAmount: number;
        };
        balance: any;
      }
  > {
    const { employee, leaveTypeId, days } = args;
    if (!leaveTypeId) return { error: 'Leave type is required' };
    if (!isValidDays(days)) {
      return {
        error: 'Days must be greater than 0 (maximum 2 decimal places)',
      };
    }
    const gross = Number(employee.employeeSalary || 0);
    if (!(gross > 0)) {
      return { error: 'Employee salary is not configured' };
    }

    const balanceResult: any = await this.leaveApplication.getLeaveBalance(
      employee.id,
    );
    if (!balanceResult?.status || !balanceResult?.data) {
      return {
        error: balanceResult?.message || 'Unable to fetch leave balance',
      };
    }
    const entry = balanceResult.data.leaveBalances.find(
      (b: any) => b.leaveTypeId === leaveTypeId,
    );
    if (!entry) {
      return { error: 'Leave type not found in employee leave policy' };
    }

    const alreadyInBatch = args.reserved?.get(leaveTypeId) || 0;
    const available =
      Number(entry.availableLeaves) +
      (args.ignoreReservedDays || 0) -
      alreadyInBatch;
    if (days > available + 1e-9) {
      return {
        error: `Insufficient leave balance. Available for encashment: ${round2(Math.max(0, available))} day(s)`,
      };
    }

    return {
      pricing: { grossSalary: gross, ...calcEncashment(gross, days) },
      balance: entry,
    };
  }

  private async findFallbackAdminUserId(excludeUserId?: string | null) {
    const adminUser = await this.prismaMaster.user.findFirst({
      where: {
        ...(excludeUserId ? { id: { not: excludeUserId } } : {}),
        status: 'active',
        role: {
          OR: [
            {
              name: {
                in: ['admin', 'Admin', 'ADMIN', 'super_admin', 'Super Admin'],
              },
            },
            { isSystem: true },
          ],
        },
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    return adminUser?.id || null;
  }

  private async buildApprovalFields(
    employee: {
      userId?: string | null;
      departmentId: string;
      subDepartmentId?: string | null;
      reportingManager?: string | null;
    },
    opts: { requireFlow: boolean; forwardingOverride?: any },
  ) {
    const active =
      opts.forwardingOverride !== undefined
        ? opts.forwardingOverride
        : await (async () => {
            const forwarding =
              await this.prisma.requestForwardingConfiguration.findUnique({
                where: { requestType: 'leave-encashment' },
                include: { approvalLevels: { orderBy: { level: 'asc' } } },
              });
            return forwarding && forwarding.status === 'active'
              ? forwarding
              : null;
          })();
    const now = new Date();

    const out = {
      approvalStatus: 'pending' as string,
      status: 'pending' as string,
      approval1: null as string | null,
      approval1Status: null as string | null,
      approval1Date: null as Date | null,
      approval2: null as string | null,
      approval2Status: null as string | null,
      approval2Date: null as Date | null,
    };

    if (active?.approvalFlow === 'auto-approved') {
      out.approvalStatus = 'approved';
      out.status = 'active';
      out.approval1Status = 'auto-approved';
      out.approval1Date = now;
      return out;
    }

    if (active?.approvalFlow === 'multi-level') {
      const level1 = active.approvalLevels.find((l: any) => l.level === 1);
      if (!level1) {
        throw new Error('Approval level 1 is required for multi-level flow');
      }
      const approver1 = await this.resolveApproverUserId({
        level: level1,
        employee,
      });
      if (!approver1) {
        throw new Error('Could not resolve approver for approval level 1');
      }
      out.approval1 = approver1;
      out.approval1Status = 'pending';

      const level2 = active.approvalLevels.find((l: any) => l.level === 2);
      if (level2) {
        const approver2 = await this.resolveApproverUserId({
          level: level2,
          employee,
        });
        if (!approver2) {
          throw new Error('Could not resolve approver for approval level 2');
        }
        out.approval2 = approver2;
        out.approval2Status = 'pending';
      }

      // If requester IS Level 1 approver (e.g. HR Admin requesting own leave):
      // skip Level 1 so the request forwards directly to Level 2 (CEO / Admin),
      // or fall back to another Admin if no separate Level 2 exists.
      if (employee.userId && out.approval1 === employee.userId) {
        if (out.approval2 && out.approval2 !== employee.userId) {
          out.approval1Status = 'auto-approved';
          out.approval1Date = now;
        } else {
          const fallbackAdmin = await this.findFallbackAdminUserId(
            employee.userId,
          );
          if (fallbackAdmin) {
            out.approval1 = fallbackAdmin;
            out.approval1Status = 'pending';
            out.approval2 = null;
            out.approval2Status = null;
          } else {
            out.approvalStatus = 'approved';
            out.status = 'active';
            out.approval1Status = 'auto-approved';
            out.approval1Date = now;
            out.approval2 = null;
            out.approval2Status = null;
          }
        }
      } else if (employee.userId && out.approval2 === employee.userId) {
        const fallbackAdmin = await this.findFallbackAdminUserId(
          employee.userId,
        );
        if (fallbackAdmin && fallbackAdmin !== out.approval1) {
          out.approval2 = fallbackAdmin;
        } else {
          out.approval2 = null;
          out.approval2Status = null;
        }
      }
      return out;
    }

    if (opts.requireFlow) {
      throw new Error(
        'Leave encashment approval flow is not configured. Please contact HR.',
      );
    }
    return out;
  }

  private buildWorkflow(rec: any) {
    const workflowStatus = deriveWorkflowStatus(rec);
    return { workflowStatus, workflowLabel: WORKFLOW_LABELS[workflowStatus] };
  }

  private mapAction(a: any) {
    return {
      id: a.id,
      action: a.action,
      level: a.level ?? null,
      actorName: a.actorName,
      actorRole: a.actorRole,
      remarks: a.remarks ?? null,
      details: a.details ?? null,
      at: a.createdAt,
    };
  }

  /** Mobile friendly representation (shared by employee + approver APIs). */
  private async toMobileList(records: any[], opts: { detail?: boolean } = {}) {
    if (records.length === 0) return [];

    const leaveTypeIds = [
      ...new Set(records.map((r) => r.leaveTypeId).filter(Boolean)),
    ] as string[];
    const approverIds = [
      ...new Set(
        records.flatMap((r) => [r.approval1, r.approval2]).filter(Boolean),
      ),
    ] as string[];

    const [leaveTypes, approvers] = await Promise.all([
      leaveTypeIds.length
        ? this.prisma.leaveType.findMany({
            where: { id: { in: leaveTypeIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as { id: string; name: string }[]),
      approverIds.length
        ? this.prismaMaster.user.findMany({
            where: { id: { in: approverIds } },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              role: { select: { name: true } },
            },
          })
        : Promise.resolve([] as any[]),
    ]);
    const ltMap = new Map(leaveTypes.map((l) => [l.id, l.name]));
    const userMap = new Map(approvers.map((u: any) => [u.id, u]));

    return records.map((r) => {
      const workflow = this.buildWorkflow(r);
      const pendingLevel = getPendingLevel(r);
      const approverId =
        pendingLevel === 1
          ? r.approval1
          : pendingLevel === 2
            ? r.approval2
            : null;
      const approverUser: any = approverId ? userMap.get(approverId) : null;
      const actions = (r.actions || []).map((a: any) => this.mapAction(a));

      const base: any = {
        id: r.id,
        ...workflow,
        employee: r.employee
          ? {
              id: r.employee.id,
              employeeId: r.employee.employeeId,
              employeeName: r.employee.employeeName,
            }
          : null,
        leaveTypeId: r.leaveTypeId ?? null,
        leaveTypeName: r.leaveTypeId ? ltMap.get(r.leaveTypeId) || null : null,
        days: Number(r.encashmentDays),
        grossSalary: r.grossSalary != null ? Number(r.grossSalary) : null,
        perDayAmount: r.perDayAmount != null ? Number(r.perDayAmount) : null,
        amount: Number(r.encashmentAmount),
        note: r.employeeNote ?? null,
        paymentMonth: r.paymentMonth,
        paymentYear: r.paymentYear,
        paymentMonthYear: r.paymentMonthYear,
        source: r.source,
        currentApprover:
          pendingLevel && approverUser
            ? {
                userId: approverUser.id,
                level: pendingLevel,
                name:
                  `${approverUser.firstName || ''} ${approverUser.lastName || ''}`.trim() ||
                  approverUser.email,
                role:
                  approverUser.role?.name || LEVEL_ROLE_LABELS[pendingLevel],
              }
            : null,
        rejectionReason: r.rejectionReason ?? null,
        canCancel:
          workflow.workflowStatus === 'submitted' ||
          (workflow.workflowStatus === 'pending_hr_admin' &&
            r.approval1Status === 'pending'),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };

      if (opts.detail) {
        base.timeline = actions;
      } else {
        base.lastAction = actions.length ? actions[actions.length - 1] : null;
      }
      return base;
    });
  }

  private paginate<T>(items: T[], page?: number, limit?: number) {
    const p = Math.max(1, Number(page) || 1);
    const l = Math.min(100, Math.max(1, Number(limit) || 20));
    const total = items.length;
    return {
      items: items.slice((p - 1) * l, p * l),
      meta: { page: p, limit: l, total, totalPages: Math.ceil(total / l) || 1 },
    };
  }

  // ---------------------------------------------------------------------
  // Approve / Reject (single implementation for level 1 & 2)
  // ---------------------------------------------------------------------

  async approve(id: string, body: ApproveLeaveEncashmentDto, ctx: Ctx) {
    return this.decide(id, undefined, 'approve', body, ctx);
  }

  async approveLevel(
    id: string,
    level: 1 | 2 | undefined,
    body: ApproveLeaveEncashmentDto,
    ctx: Ctx,
  ) {
    return this.decide(id, level, 'approve', body, ctx);
  }

  async reject(id: string, body: ApproveLeaveEncashmentDto, ctx: Ctx) {
    return this.decide(id, undefined, 'reject', body, ctx);
  }

  async rejectLevel(
    id: string,
    level: 1 | 2 | undefined,
    body: ApproveLeaveEncashmentDto,
    ctx: Ctx,
  ) {
    return this.decide(id, level, 'reject', body, ctx);
  }

  private async decide(
    id: string,
    level: 1 | 2 | undefined,
    decision: 'approve' | 'reject',
    body: ApproveLeaveEncashmentDto,
    ctx: Ctx,
  ) {
    try {
      if (!ctx.userId) return { status: false, message: 'Unauthorized' };

      const existing: any = await this.prisma.leaveEncashment.findUnique({
        where: { id },
        include: {
          employee: {
            select: {
              id: true,
              employeeId: true,
              employeeName: true,
              userId: true,
              departmentId: true,
              subDepartmentId: true,
              reportingManager: true,
              employeeSalary: true,
            },
          },
        },
      });

      if (!existing) {
        return { status: false, message: 'Leave encashment not found' };
      }
      if (existing.approvalStatus === 'approved') {
        return { status: false, message: 'Leave encashment already approved' };
      }
      if (existing.approvalStatus === 'rejected') {
        return { status: false, message: 'Leave encashment already rejected' };
      }
      if (
        existing.approvalStatus === 'cancelled' ||
        existing.status === 'cancelled'
      ) {
        return { status: false, message: 'Leave encashment was cancelled' };
      }

      const pendingLevel = getPendingLevel(existing);
      if (!pendingLevel) {
        return { status: false, message: 'No pending approval found' };
      }
      if (level && level !== pendingLevel) {
        return {
          status: false,
          message:
            level > pendingLevel
              ? `Approval level ${pendingLevel} must be completed first`
              : `Approval level ${level} is already completed`,
        };
      }
      const effectiveLevel = pendingLevel;

      const approverId =
        effectiveLevel === 1 ? existing.approval1 : existing.approval2;
      if (!approverId) {
        return {
          status: false,
          message: `No approver configured for level ${effectiveLevel}`,
        };
      }
      if (approverId !== ctx.userId) {
        return { status: false, message: 'Forbidden' };
      }
      if (
        existing.employee?.userId &&
        existing.employee.userId === ctx.userId
      ) {
        return {
          status: false,
          message: 'You cannot approve or reject your own request',
        };
      }

      const remarks = (body.remarks || '').trim() || null;
      const actor = await this.getActor(ctx.userId, effectiveLevel);
      const now = new Date();
      const updateData: any = { updatedById: ctx.userId };
      let details: any = null;

      if (decision === 'reject') {
        const reason = remarks || (body.rejectionReason || '').trim();
        if (!reason) {
          return { status: false, message: 'Rejection reason is required' };
        }
        updateData[`approval${effectiveLevel}Status`] = 'rejected';
        updateData[`approval${effectiveLevel}Date`] = now;
        updateData.approvalStatus = 'rejected';
        updateData.status = 'rejected';
        updateData.rejectionReason = reason;
        updateData.approvedById = ctx.userId;
        updateData.approvedAt = now;
        if (!existing.reviewStartedAt && effectiveLevel === 1) {
          updateData.reviewStartedAt = now;
          updateData.reviewStartedById = ctx.userId;
        }

        const updated = await this.prisma.$transaction(async (tx) => {
          const row = await tx.leaveEncashment.update({
            where: { id },
            data: updateData,
            include: { employee: { select: this.employeeSelect } },
          });
          await tx.leaveEncashmentAction.create({
            data: {
              encashmentId: id,
              level: effectiveLevel,
              action: 'rejected',
              remarks: reason,
              actorUserId: ctx.userId!,
              actorName: actor.name,
              actorRole: actor.role,
            },
          });
          return row;
        });

        await this.afterDecision({
          existing,
          updated,
          ctx,
          actor,
          effectiveLevel,
          decision,
          remarks: reason,
        });
        return this.decisionResponse(
          updated,
          'Leave encashment rejected successfully',
        );
      }

      // ---- approve (with optional edits by the approver) ----
      const hasPaymentPeriod =
        body.paymentMonth !== undefined || body.paymentYear !== undefined;
      if (hasPaymentPeriod) {
        if (!validatePaymentPeriod(body.paymentMonth, body.paymentYear)) {
          return {
            status: false,
            message: 'Invalid payment month/year (month: 01-12, year: YYYY)',
          };
        }
      } else if (effectiveLevel === 1 && existing.source === 'mobile') {
        // HR decides the payroll month for mobile requests
        return {
          status: false,
          message: 'Payment month and year are required for HR Admin approval',
        };
      }

      const oldDays = Number(existing.encashmentDays);
      const oldAmount = Number(existing.encashmentAmount);
      let newDays = oldDays;
      let newAmount = oldAmount;
      let newPerDay =
        existing.perDayAmount != null ? Number(existing.perDayAmount) : null;

      if (body.days !== undefined && Math.abs(body.days - oldDays) > 1e-9) {
        if (!isValidDays(body.days)) {
          return {
            status: false,
            message: 'Days must be greater than 0 (maximum 2 decimal places)',
          };
        }
        if (existing.leaveTypeId) {
          const check = await this.priceAndValidate({
            employee: existing.employee,
            leaveTypeId: existing.leaveTypeId,
            days: body.days,
            // days of this very request are already reserved as pending
            ignoreReservedDays: oldDays,
          });
          if ('error' in check) return { status: false, message: check.error };
          newPerDay = check.pricing.perDayAmount;
        } else if (newPerDay == null) {
          const gross = Number(existing.employee?.employeeSalary || 0);
          newPerDay = gross > 0 ? calcEncashment(gross, 1).perDayAmount : null;
        }
        newDays = body.days;
        newAmount = newPerDay != null ? round2(newDays * newPerDay) : oldAmount;
      }
      if (body.amount !== undefined) {
        if (typeof body.amount !== 'number' || !(body.amount >= 0)) {
          return { status: false, message: 'Invalid amount' };
        }
        newAmount = round2(body.amount);
      }

      const oldPayment = existing.paymentMonthYear;
      if (hasPaymentPeriod) {
        updateData.paymentMonth = body.paymentMonth;
        updateData.paymentYear = body.paymentYear;
        updateData.paymentMonthYear = `${body.paymentYear}-${body.paymentMonth}`;
      }
      if (newDays !== oldDays) {
        updateData.encashmentDays = newDays;
        if (newPerDay != null) updateData.perDayAmount = newPerDay;
      }
      if (newAmount !== oldAmount) updateData.encashmentAmount = newAmount;

      const edited =
        newDays !== oldDays ||
        newAmount !== oldAmount ||
        (updateData.paymentMonthYear &&
          updateData.paymentMonthYear !== oldPayment);
      if (edited) {
        details = {
          before: {
            days: oldDays,
            amount: oldAmount,
            paymentMonthYear: oldPayment,
          },
          after: {
            days: newDays,
            amount: newAmount,
            paymentMonthYear: updateData.paymentMonthYear || oldPayment,
          },
        };
      }

      updateData[`approval${effectiveLevel}Status`] = 'approved';
      updateData[`approval${effectiveLevel}Date`] = now;
      if (!existing.reviewStartedAt && effectiveLevel === 1) {
        updateData.reviewStartedAt = now;
        updateData.reviewStartedById = ctx.userId;
      }

      const hasNext = effectiveLevel === 1 && !!existing.approval2;
      if (hasNext) {
        updateData.approvalStatus = 'pending';
        updateData.status = 'pending';
      } else {
        updateData.approvalStatus = 'approved';
        updateData.status = 'active';
        updateData.approvedById = ctx.userId;
        updateData.approvedAt = now;
      }

      const updated = await this.prisma.$transaction(async (tx) => {
        const row = await tx.leaveEncashment.update({
          where: { id },
          data: updateData,
          include: { employee: { select: this.employeeSelect } },
        });
        await tx.leaveEncashmentAction.create({
          data: {
            encashmentId: id,
            level: effectiveLevel,
            action: 'approved',
            remarks,
            actorUserId: ctx.userId!,
            actorName: actor.name,
            actorRole: actor.role,
            details: details ?? undefined,
          },
        });
        return row;
      });

      await this.afterDecision({
        existing,
        updated,
        ctx,
        actor,
        effectiveLevel,
        decision,
        remarks,
      });
      return this.decisionResponse(
        updated,
        'Leave encashment approved successfully',
      );
    } catch (error) {
      console.error('Error processing leave encashment decision:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to process leave encashment',
      };
    }
  }

  private readonly employeeSelect = {
    id: true,
    employeeId: true,
    employeeName: true,
    userId: true,
    departmentId: true,
    subDepartmentId: true,
  } as const;

  private async decisionResponse(updated: any, message: string) {
    const enriched = await this.enrichSingleLeaveEncashment(updated);
    const actions = await this.prisma.leaveEncashmentAction.findMany({
      where: { encashmentId: updated.id },
      orderBy: { createdAt: 'asc' },
    });
    return {
      status: true,
      data: {
        ...enriched,
        ...this.buildWorkflow(updated),
        timeline: actions.map((a) => this.mapAction(a)),
      },
      message,
    };
  }

  private async afterDecision(args: {
    existing: any;
    updated: any;
    ctx: Ctx;
    actor: { name: string; role: string };
    effectiveLevel: 1 | 2;
    decision: 'approve' | 'reject';
    remarks: string | null;
  }) {
    const { existing, updated, ctx, actor, effectiveLevel, decision, remarks } =
      args;
    const employeeUserId = existing.employee?.userId || existing.createdById;
    const employeeName = existing.employee?.employeeName || 'Employee';
    const days = Number(updated.encashmentDays);
    const verb = decision === 'approve' ? 'approved' : 'rejected';

    try {
      await this.activityLogs.log({
        userId: ctx.userId!,
        action: decision,
        module: 'leave-encashment',
        entity: 'LeaveEncashment',
        entityId: existing.id,
        description: `${decision === 'approve' ? 'Approved' : 'Rejected'} leave encashment request (Level ${effectiveLevel}) for ${employeeName}`,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
      });
    } catch (e) {
      console.error('Leave encashment activity log failed:', e);
    }

    try {
      await this.notifications.markRelatedAsRead(ctx.userId!, {
        entityType: 'LeaveEncashment',
        entityId: existing.id,
      });
    } catch (e) {
      console.error('Leave encashment markRelatedAsRead failed:', e);
    }

    if (decision === 'reject') {
      await this.safeNotify({
        userId: employeeUserId,
        title: 'Leave encashment rejected',
        message: `Your encashment request of ${days} day(s) was rejected by ${actor.name} (${actor.role})${remarks ? `: ${remarks}` : ''}`,
        actionType: 'leave-encashment.view',
        encashmentId: existing.id,
        priority: 'high',
      });
      return;
    }

    if (updated.approvalStatus === 'approved') {
      await this.safeNotify({
        userId: employeeUserId,
        title: 'Leave encashment completed',
        message: `Your encashment request of ${days} day(s) is approved by ${actor.name} (${actor.role}) and will be paid in ${updated.paymentMonthYear}`,
        actionType: 'leave-encashment.view',
        encashmentId: existing.id,
        priority: 'high',
      });
      return;
    }

    // moved to next level (CEO)
    await this.safeNotify({
      userId: updated.approval2,
      title: 'Leave encashment awaiting your approval',
      message: `${employeeName} requested encashment of ${days} day(s). Approved by ${actor.name} (${actor.role})`,
      actionType: 'leave-encashment.pending-approval',
      encashmentId: existing.id,
      level: 2,
      priority: 'high',
    });
    await this.safeNotify({
      userId: employeeUserId,
      title: 'Leave encashment: Pending at CEO',
      message: `${actor.name} (${actor.role}) approved your request${remarks ? `: ${remarks}` : ''}. Now pending at CEO`,
      actionType: 'leave-encashment.view',
      encashmentId: existing.id,
    });
  }

  // ---------------------------------------------------------------------
  // Mobile / self-service APIs
  // ---------------------------------------------------------------------

  async getMyEligibility(userId: string) {
    try {
      const employee = await this.getEmployeeByUserId(userId);
      if (!employee) {
        return {
          status: false,
          message: 'Employee profile is not linked to this user',
        };
      }
      const balanceResult: any = await this.leaveApplication.getLeaveBalance(
        employee.id,
      );
      if (!balanceResult?.status || !balanceResult?.data) {
        return balanceResult;
      }
      const gross = Number(employee.employeeSalary || 0);
      const { annualSalary, perDayAmount } = calcEncashment(gross, 1);

      return {
        status: true,
        data: {
          employeeId: employee.id,
          employeeCode: employee.employeeId,
          employeeName: employee.employeeName,
          grossSalary: gross,
          annualSalary,
          perDayAmount,
          leaveBalances: balanceResult.data.leaveBalances.map((b: any) => ({
            leaveTypeId: b.leaveTypeId,
            leaveTypeName: b.leaveTypeName,
            totalLeaves: b.totalLeaves,
            usedLeaves: b.usedLeaves,
            encashedLeaves: b.encashedLeaves,
            pendingEncashmentLeaves: b.pendingEncashmentLeaves,
            remainingLeaves: b.remainingLeaves,
            availableForEncashment: b.availableLeaves,
            estimatedAmount: round2(b.availableLeaves * perDayAmount),
          })),
        },
      };
    } catch (error) {
      console.error('Error getting encashment eligibility:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to fetch eligibility',
      };
    }
  }

  /**
   * Default payment month for self-service requests:
   * - Current month (`MM-YYYY`) if payroll for the current month is not yet confirmed
   * - Next unconfirmed month if current month's payroll is already generated/confirmed
   */
  private async resolveDefaultPaymentPeriod(from: Date = new Date()) {
    let period = currentPaymentPeriod(from);
    for (let i = 0; i < 12; i++) {
      const monthNumberStr = String(Number(period.paymentMonth));
      const payroll = await this.prisma.payroll?.findFirst({
        where: {
          month: { in: [period.paymentMonth, monthNumberStr] },
          year: period.paymentYear,
        },
        select: { status: true },
      });

      if (!payroll || payroll.status === 'draft') {
        return period;
      }

      const nextDate = new Date(
        Number(period.paymentYear),
        Number(period.paymentMonth),
        1,
      );
      period = currentPaymentPeriod(nextDate);
    }
    return period;
  }

  async createMy(userId: string, body: CreateMyLeaveEncashmentDto, ctx: Ctx) {
    try {
      const employee = await this.getEmployeeByUserId(userId);
      if (!employee) {
        return {
          status: false,
          message: 'Employee profile is not linked to this user',
        };
      }

      const check = await this.priceAndValidate({
        employee,
        leaveTypeId: body.leaveTypeId,
        days: body.days,
      });
      if ('error' in check) return { status: false, message: check.error };

      const approval = await this.buildApprovalFields(employee, {
        requireFlow: true,
      });
      const period = await this.resolveDefaultPaymentPeriod();
      const actor = await this.getActor(userId);
      const note = (body.note || '').trim() || null;

      const created: any = await this.prisma.$transaction(async (tx) => {
        // Re-verify balance inside transaction to avoid concurrent over-encashment
        const existingEncashments = await tx.leaveEncashment.findMany({
          where: {
            employeeId: employee.id,
            leaveTypeId: body.leaveTypeId,
            approvalStatus: { in: ['approved', 'pending'] },
            NOT: { status: 'cancelled' },
          },
          select: { encashmentDays: true },
        });
        const usedPlusEncashed =
          Number(check.balance.usedLeaves) +
          existingEncashments.reduce((s, e) => s + Number(e.encashmentDays), 0);
        const liveAvailable = Math.max(
          0,
          Number(check.balance.totalLeaves) - usedPlusEncashed,
        );
        if (body.days > liveAvailable + 1e-9) {
          throw new Error(
            `Insufficient leave balance. Available for encashment: ${round2(liveAvailable)} day(s)`,
          );
        }

        const row = await tx.leaveEncashment.create({
          data: {
            employeeId: employee.id,
            leaveTypeId: body.leaveTypeId,
            employeeNote: note,
            source: 'mobile',
            encashmentDate: new Date(),
            encashmentDays: body.days,
            encashmentAmount: check.pricing.encashmentAmount,
            grossSalary: check.pricing.grossSalary,
            annualSalary: check.pricing.annualSalary,
            perDayAmount: check.pricing.perDayAmount,
            ...period,
            ...approval,
            createdById: userId,
          },
          include: { employee: { select: this.employeeSelect } },
        });
        await tx.leaveEncashmentAction.create({
          data: {
            encashmentId: row.id,
            level: null,
            action: 'submitted',
            remarks: note,
            actorUserId: userId,
            actorName: actor.name,
            actorRole: actor.role,
          },
        });
        if (approval.approvalStatus === 'approved') {
          await tx.leaveEncashmentAction.create({
            data: {
              encashmentId: row.id,
              level: 1,
              action: 'approved',
              remarks: 'Auto-approved',
              actorUserId: userId,
              actorName: 'System',
              actorRole: 'System',
            },
          });
        } else if (
          approval.approval1Status === 'auto-approved' &&
          approval.approval2
        ) {
          await tx.leaveEncashmentAction.create({
            data: {
              encashmentId: row.id,
              level: 1,
              action: 'approved',
              remarks: 'Level 1 skipped (requester is Level 1 approver)',
              actorUserId: userId,
              actorName: 'System',
              actorRole: 'System',
            },
          });
        }
        return row;
      });

      try {
        await this.activityLogs.log({
          userId,
          action: 'create',
          module: 'leave-encashment',
          entity: 'LeaveEncashment',
          entityId: created.id,
          description: `Submitted leave encashment request (mobile) for ${employee.employeeName}`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        });
      } catch (e) {
        console.error('Leave encashment activity log failed:', e);
      }

      if (created.approvalStatus === 'approved') {
        await this.safeNotify({
          userId,
          title: 'Leave encashment completed',
          message: `Your encashment request of ${body.days} day(s) is approved`,
          actionType: 'leave-encashment.view',
          encashmentId: created.id,
        });
      } else {
        const nextLevel =
          created.approval1Status === 'auto-approved' && created.approval2
            ? 2
            : 1;
        const targetApprover =
          nextLevel === 2 ? created.approval2 : created.approval1;
        await this.safeNotify({
          userId: targetApprover,
          title: 'Leave encashment awaiting your approval',
          message: `${employee.employeeName} requested encashment of ${body.days} day(s)`,
          actionType: 'leave-encashment.pending-approval',
          encashmentId: created.id,
          level: nextLevel,
          priority: 'high',
        });
        await this.safeNotify({
          userId,
          title: 'Leave encashment submitted',
          message: `Your encashment request of ${body.days} day(s) has been submitted`,
          actionType: 'leave-encashment.view',
          encashmentId: created.id,
          priority: 'low',
        });
      }

      const full = await this.prisma.leaveEncashment.findUnique({
        where: { id: created.id },
        include: {
          employee: { select: this.employeeSelect },
          actions: { orderBy: { createdAt: 'asc' } },
        },
      });
      const [dto] = await this.toMobileList([full], { detail: true });
      return {
        status: true,
        data: dto,
        message: 'Leave encashment request submitted successfully',
      };
    } catch (error) {
      console.error('Error creating my leave encashment:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to submit leave encashment request',
      };
    }
  }

  async listMy(
    userId: string,
    query: { workflowStatus?: string; page?: number; limit?: number },
  ) {
    try {
      const employee = await this.getEmployeeByUserId(userId);
      if (!employee) {
        return {
          status: false,
          message: 'Employee profile is not linked to this user',
        };
      }
      const rows = await this.prisma.leaveEncashment.findMany({
        where: { employeeId: employee.id },
        include: {
          employee: { select: this.employeeSelect },
          actions: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
      });
      let dtos = await this.toMobileList(rows);
      if (query.workflowStatus) {
        dtos = dtos.filter((d) => d.workflowStatus === query.workflowStatus);
      }
      const { items, meta } = this.paginate(dtos, query.page, query.limit);
      return { status: true, data: items, meta };
    } catch (error) {
      console.error('Error listing my leave encashments:', error);
      return {
        status: false,
        message:
          error instanceof Error ? error.message : 'Failed to list requests',
      };
    }
  }

  async getMy(userId: string, id: string) {
    try {
      const employee = await this.getEmployeeByUserId(userId);
      if (!employee) {
        return {
          status: false,
          message: 'Employee profile is not linked to this user',
        };
      }
      const row = await this.prisma.leaveEncashment.findFirst({
        where: { id, employeeId: employee.id },
        include: {
          employee: { select: this.employeeSelect },
          actions: { orderBy: { createdAt: 'asc' } },
        },
      });
      if (!row) return { status: false, message: 'Leave encashment not found' };
      const [dto] = await this.toMobileList([row], { detail: true });
      return { status: true, data: dto };
    } catch (error) {
      console.error('Error getting my leave encashment:', error);
      return {
        status: false,
        message:
          error instanceof Error ? error.message : 'Failed to get request',
      };
    }
  }

  async cancelMy(
    userId: string,
    id: string,
    body: { remarks?: string },
    ctx: Ctx,
  ) {
    try {
      const employee = await this.getEmployeeByUserId(userId);
      if (!employee) {
        return {
          status: false,
          message: 'Employee profile is not linked to this user',
        };
      }
      const existing: any = await this.prisma.leaveEncashment.findFirst({
        where: { id, employeeId: employee.id },
      });
      if (!existing)
        return { status: false, message: 'Leave encashment not found' };

      if (existing.status === 'cancelled') {
        return { status: false, message: 'Leave encashment already cancelled' };
      }
      const wf = deriveWorkflowStatus(existing);
      if (wf !== 'submitted' && wf !== 'pending_hr_admin') {
        return {
          status: false,
          message: 'Request can no longer be cancelled',
        };
      }
      if (
        existing.approval1Status === 'approved' ||
        existing.approval1Status === 'auto-approved' ||
        existing.approval1Status === 'rejected'
      ) {
        return {
          status: false,
          message: 'Request can no longer be cancelled',
        };
      }

      const remarks = (body?.remarks || '').trim() || null;
      const actor = await this.getActor(userId);
      await this.prisma.$transaction(async (tx) => {
        await tx.leaveEncashment.update({
          where: { id },
          data: {
            status: 'cancelled',
            approvalStatus: 'cancelled',
            updatedById: userId,
          },
        });
        await tx.leaveEncashmentAction.create({
          data: {
            encashmentId: id,
            level: null,
            action: 'cancelled',
            remarks,
            actorUserId: userId,
            actorName: actor.name,
            actorRole: actor.role,
          },
        });
      });

      try {
        await this.activityLogs.log({
          userId,
          action: 'cancel',
          module: 'leave-encashment',
          entity: 'LeaveEncashment',
          entityId: id,
          description: `Cancelled leave encashment request for ${employee.employeeName}`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        });
      } catch (e) {
        console.error('Leave encashment activity log failed:', e);
      }

      if (existing.approval1) {
        try {
          await this.notifications.markRelatedAsRead(existing.approval1, {
            entityType: 'LeaveEncashment',
            entityId: id,
          });
        } catch (e) {
          console.error('Leave encashment markRelatedAsRead failed:', e);
        }
        await this.safeNotify({
          userId: existing.approval1,
          title: 'Leave encashment cancelled',
          message: `${employee.employeeName} cancelled the encashment request`,
          actionType: 'leave-encashment.view',
          encashmentId: id,
          priority: 'low',
        });
      }

      return this.getMy(userId, id).then((r: any) => ({
        ...r,
        message: 'Leave encashment cancelled successfully',
      }));
    } catch (error) {
      console.error('Error cancelling leave encashment:', error);
      return {
        status: false,
        message:
          error instanceof Error ? error.message : 'Failed to cancel request',
      };
    }
  }

  /** HR Admin (level 1 approver) starts reviewing: Submitted -> Pending at HR Admin */
  async startReview(id: string, ctx: Ctx) {
    try {
      if (!ctx.userId) return { status: false, message: 'Unauthorized' };
      const existing: any = await this.prisma.leaveEncashment.findUnique({
        where: { id },
        include: { employee: { select: this.employeeSelect } },
      });
      if (!existing)
        return { status: false, message: 'Leave encashment not found' };
      if (existing.approval1 !== ctx.userId) {
        return { status: false, message: 'Forbidden' };
      }
      if (getPendingLevel(existing) !== 1) {
        return {
          status: false,
          message: 'Request is not pending at HR Admin',
        };
      }

      if (!existing.reviewStartedAt) {
        const actor = await this.getActor(ctx.userId, 1);
        await this.prisma.$transaction(async (tx) => {
          await tx.leaveEncashment.update({
            where: { id },
            data: {
              reviewStartedAt: new Date(),
              reviewStartedById: ctx.userId,
              updatedById: ctx.userId,
            },
          });
          await tx.leaveEncashmentAction.create({
            data: {
              encashmentId: id,
              level: 1,
              action: 'review_started',
              remarks: null,
              actorUserId: ctx.userId!,
              actorName: actor.name,
              actorRole: actor.role,
            },
          });
        });
        await this.safeNotify({
          userId: existing.employee?.userId || existing.createdById,
          title: 'Leave encashment: Pending at HR Admin',
          message: `${actor.name} (${actor.role}) started reviewing your encashment request`,
          actionType: 'leave-encashment.view',
          encashmentId: id,
          priority: 'low',
        });
      }

      const row = await this.prisma.leaveEncashment.findUnique({
        where: { id },
        include: {
          employee: { select: this.employeeSelect },
          actions: { orderBy: { createdAt: 'asc' } },
        },
      });
      const [dto] = await this.toMobileList([row], { detail: true });
      return { status: true, data: dto };
    } catch (error) {
      console.error('Error starting leave encashment review:', error);
      return {
        status: false,
        message:
          error instanceof Error ? error.message : 'Failed to start review',
      };
    }
  }

  async listApprovalsPending(
    userId: string,
    query: { page?: number; limit?: number },
  ) {
    try {
      const rows = await this.prisma.leaveEncashment.findMany({
        where: {
          approvalStatus: 'pending',
          NOT: { status: 'cancelled' },
          OR: [
            { approval1: userId, approval1Status: 'pending' },
            {
              approval2: userId,
              approval1Status: { in: ['approved', 'auto-approved'] },
              approval2Status: 'pending',
            },
          ],
        },
        include: {
          employee: { select: this.employeeSelect },
          actions: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'asc' },
      });
      const dtos = await this.toMobileList(rows);
      const { items, meta } = this.paginate(dtos, query.page, query.limit);

      // attach the employee's current balance snapshot for the encashed leave type
      const employeeIds = [
        ...new Set(items.map((d: any) => d.employee?.id).filter(Boolean)),
      ] as string[];
      const balances = new Map<string, any>();
      await Promise.all(
        employeeIds.map(async (eid) => {
          const r: any = await this.leaveApplication.getLeaveBalance(eid);
          if (r?.status && r.data) balances.set(eid, r.data.leaveBalances);
        }),
      );
      const data = items.map((d: any) => {
        const list = balances.get(d.employee?.id) || [];
        const entry = list.find((b: any) => b.leaveTypeId === d.leaveTypeId);
        const rec = rows.find((r) => r.id === d.id) as any;
        return {
          ...d,
          myLevel:
            rec && rec.approval1 === userId && getPendingLevel(rec) === 1
              ? 1
              : 2,
          employeeBalance: entry
            ? {
                totalLeaves: entry.totalLeaves,
                usedLeaves: entry.usedLeaves,
                encashedLeaves: entry.encashedLeaves,
                pendingEncashmentLeaves: entry.pendingEncashmentLeaves,
                remainingLeaves: entry.remainingLeaves,
                // what the approver may set as max days for this request
                // (its own days are already reserved as pending)
                availableForEncashment: Math.min(
                  entry.availableLeaves + Number(d.days),
                  entry.remainingLeaves,
                ),
              }
            : null,
        };
      });
      return { status: true, data, meta };
    } catch (error) {
      console.error('Error listing pending approvals:', error);
      return {
        status: false,
        message:
          error instanceof Error ? error.message : 'Failed to list approvals',
      };
    }
  }

  async listApprovalsHistory(
    userId: string,
    query: { page?: number; limit?: number },
  ) {
    try {
      const rows = await this.prisma.leaveEncashment.findMany({
        where: {
          actions: {
            some: {
              actorUserId: userId,
              action: { in: ['approved', 'rejected'] },
            },
          },
        },
        include: {
          employee: { select: this.employeeSelect },
          actions: { orderBy: { createdAt: 'asc' } },
        },
        orderBy: { updatedAt: 'desc' },
      });
      const dtos = await this.toMobileList(rows, { detail: true });
      const data = dtos.map((d: any) => {
        const mine = [...d.timeline]
          .reverse()
          .find(
            (a: any) =>
              (a.action === 'approved' || a.action === 'rejected') &&
              rows
                .find((r) => r.id === d.id)
                ?.actions.some(
                  (x: any) => x.id === a.id && x.actorUserId === userId,
                ),
          );
        return { ...d, myDecision: mine || null };
      });
      const { items, meta } = this.paginate(data, query.page, query.limit);
      return { status: true, data: items, meta };
    } catch (error) {
      console.error('Error listing approval history:', error);
      return {
        status: false,
        message:
          error instanceof Error ? error.message : 'Failed to list history',
      };
    }
  }

  async remove(id: string, ctx: Ctx) {
    try {
      const existing = await this.prisma.leaveEncashment.findUnique({
        where: { id },
      });

      if (!existing) {
        return { status: false, message: 'Leave encashment not found' };
      }

      if (existing.approvalStatus === 'approved') {
        return {
          status: false,
          message: 'Cannot delete an approved leave encashment',
        };
      }

      if (
        !ctx.isAdmin &&
        (existing.createdById !== ctx.userId ||
          existing.approvalStatus !== 'pending')
      ) {
        return { status: false, message: 'Forbidden' };
      }

      await this.prisma.leaveEncashment.delete({
        where: { id },
      });

      // Log activity
      if (ctx.userId) {
        await this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'leave-encashment',
          entity: 'LeaveEncashment',
          entityId: id,
          description: 'Deleted leave encashment request',
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        });
      }

      return { status: true, message: 'Leave encashment deleted successfully' };
    } catch (error) {
      console.error('Error deleting leave encashment:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to delete leave encashment',
      };
    }
  }
}
