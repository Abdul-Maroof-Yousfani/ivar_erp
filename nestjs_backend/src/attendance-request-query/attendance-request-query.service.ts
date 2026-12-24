import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PrismaMasterService } from '../database/prisma-master.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { AttendanceService } from '../attendance/attendance.service';
import { NotificationsService } from '../notifications/notifications.service';
import { runInBackground } from '../common/utils/run-in-background.util';

export interface ListAttendanceRequestQueryFilters {
  status?: string;
  departmentId?: string;
  employeeId?: string;
  fromDate?: string;
  toDate?: string;
}

@Injectable()
export class AttendanceRequestQueryService {
  private readonly logger = new Logger(AttendanceRequestQueryService.name);

  constructor(
    private prisma: PrismaService,
    private prismaMaster: PrismaMasterService,
    private activityLogs: ActivityLogsService,
    private attendanceService: AttendanceService,
    private notifications: NotificationsService,
  ) {}

  private getAppTimezone(): string {
    return process.env.APP_TIMEZONE || process.env.TZ || 'Asia/Karachi';
  }

  private async getCallerAccess(userId?: string) {
    if (!userId) {
      return {
        isAdmin: false,
        canViewAll: false,
        permissions: new Set<string>(),
      };
    }

    const user = await this.prismaMaster.user.findUnique({
      where: { id: userId },
      include: {
        role: {
          include: {
            permissions: { include: { permission: true } },
          },
        },
      },
    });

    const roleName = user?.role?.name?.toLowerCase() || '';
    const isAdmin = Boolean(
      user?.role?.isSystem ||
      roleName === 'admin' ||
      roleName === 'super_admin',
    );
    const permissions = new Set<string>(
      (user?.role?.permissions || [])
        .map((rp) => rp.permission?.name)
        .filter((name): name is string => Boolean(name)),
    );

    const canViewAll =
      isAdmin ||
      permissions.has('hr.attendance.request-approve') ||
      permissions.has('hr.employees.view') ||
      permissions.has('hr.employees.list') ||
      permissions.has('hr.attendance.view');

    return { isAdmin, canViewAll, permissions };
  }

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

  private getPendingApprovalLevel(req: any): 1 | 2 | null {
    if (
      req.approvalStatus === 'approved' ||
      req.approvalStatus === 'rejected'
    ) {
      return null;
    }

    if (
      req.approval1Status !== 'approved' &&
      req.approval1Status !== 'auto-approved'
    ) {
      return 1;
    }

    if (req.approval2 && req.approval2Status !== 'approved') {
      return 2;
    }

    return null;
  }

  private parseTimeParts(
    rawTime?: string | null,
  ): { hours: number; minutes: number; seconds: number } | null {
    if (!rawTime || typeof rawTime !== 'string') return null;
    const trimmed = rawTime.trim();
    if (!trimmed) return null;

    // 12-hour format e.g. "09:30 AM" or "5:05 pm"
    const ampmMatch = trimmed.match(
      /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i,
    );
    if (ampmMatch) {
      let hours = parseInt(ampmMatch[1], 10);
      const minutes = parseInt(ampmMatch[2], 10);
      const seconds = ampmMatch[3] ? parseInt(ampmMatch[3], 10) : 0;
      const period = ampmMatch[4].toUpperCase();
      if (period === 'PM' && hours < 12) hours += 12;
      if (period === 'AM' && hours === 12) hours = 0;
      if (hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59) {
        return { hours, minutes, seconds };
      }
      return null;
    }

    // 24-hour format e.g. "09:00" or "18:30:00"
    const h24Match = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (h24Match) {
      const hours = parseInt(h24Match[1], 10);
      const minutes = parseInt(h24Match[2], 10);
      const seconds = h24Match[3] ? parseInt(h24Match[3], 10) : 0;
      if (hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59) {
        return { hours, minutes, seconds };
      }
      return null;
    }

    return null;
  }

  private buildDateTimeInTimezone(
    dateStr: string,
    rawTime?: string | null,
  ): Date | null {
    if (!rawTime || typeof rawTime !== 'string') return null;
    const trimmed = rawTime.trim();
    if (!trimmed) return null;

    // If caller sent an ISO timestamp directly, honor it
    if (trimmed.includes('T')) {
      const parsedIso = new Date(trimmed);
      return isNaN(parsedIso.getTime()) ? null : parsedIso;
    }

    const parts = this.parseTimeParts(trimmed);
    if (!parts) return null;

    const [year, month, day] = dateStr.split('-').map(Number);
    if (!year || !month || !day) return null;

    const timeZone = this.getAppTimezone();
    const utcGuess = new Date(
      Date.UTC(year, month - 1, day, parts.hours, parts.minutes, parts.seconds),
    );

    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(utcGuess);

    const getPart = (type: string) =>
      Number(formatted.find((p) => p.type === type)?.value ?? 0);

    const tzWallClockAsUtc = Date.UTC(
      getPart('year'),
      getPart('month') - 1,
      getPart('day'),
      getPart('hour'),
      getPart('minute'),
      getPart('second'),
    );

    const offsetMs = tzWallClockAsUtc - utcGuess.getTime();
    return new Date(utcGuess.getTime() - offsetMs);
  }

  private async syncApprovedRequestToAttendance(
    request: {
      id: string;
      employeeId: string | null;
      attendanceDate: Date;
      clockInTimeRequest?: string | null;
      clockOutTimeRequest?: string | null;
      breakIn?: string | null;
      breakOut?: string | null;
      query?: string | null;
    },
    approverUserId: string | undefined,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<{ synced: boolean; message?: string }> {
    if (!request.employeeId) {
      return { synced: false, message: 'No employee linked to request' };
    }

    if (!request.clockInTimeRequest && !request.clockOutTimeRequest) {
      return { synced: true };
    }

    try {
      const timeZone = this.getAppTimezone();
      const dateStr = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(request.attendanceDate));

      const normalizedDate = new Date(`${dateStr}T00:00:00.000Z`);
      const checkIn = this.buildDateTimeInTimezone(
        dateStr,
        request.clockInTimeRequest,
      );
      let checkOut = this.buildDateTimeInTimezone(
        dateStr,
        request.clockOutTimeRequest,
      );

      if (checkIn && checkOut && checkOut.getTime() <= checkIn.getTime()) {
        checkOut = new Date(checkOut.getTime() + 24 * 60 * 60 * 1000);
      }

      if (!checkIn && !checkOut) {
        return { synced: false, message: 'Could not parse requested times' };
      }

      const breakInfo =
        request.breakIn || request.breakOut
          ? ` | Break: ${request.breakIn || '-'} - ${request.breakOut || '-'}`
          : '';
      const requestNote = `Approved attendance query${breakInfo}${request.query ? `: ${request.query}` : ''}`;

      const existingAttendance = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: {
            employeeId: request.employeeId,
            date: normalizedDate,
          },
        },
      });

      if (existingAttendance) {
        const updateRes = await this.attendanceService.update(
          existingAttendance.id,
          {
            ...(checkIn ? { checkIn } : {}),
            ...(checkOut ? { checkOut } : {}),
            status:
              existingAttendance.status === 'absent' ||
              existingAttendance.status === 'not-joined' ||
              existingAttendance.status === 'missing-checkout'
                ? 'present'
                : existingAttendance.status,
            notes: existingAttendance.notes
              ? `${existingAttendance.notes} | ${requestNote}`
              : requestNote,
          },
          ctx,
        );

        if (!updateRes?.status) {
          this.logger.warn(
            `Attendance sync update failed for request ${request.id}: ${(updateRes as any)?.message}`,
          );
          return {
            synced: false,
            message: (updateRes as any)?.message || 'Attendance update failed',
          };
        }

        await this.prisma.attendance.update({
          where: { id: existingAttendance.id },
          data: {
            approvedBy: approverUserId || ctx.userId || null,
            approvedAt: new Date(),
          },
        });
      } else {
        const createRes = await this.attendanceService.create(
          {
            employeeId: request.employeeId,
            date: normalizedDate,
            checkIn,
            checkOut,
            status: 'present',
            notes: requestNote,
          },
          ctx,
        );

        if (!createRes?.status) {
          this.logger.warn(
            `Attendance sync create failed for request ${request.id}: ${(createRes as any)?.message}`,
          );
          return {
            synced: false,
            message:
              (createRes as any)?.message || 'Attendance creation failed',
          };
        }

        const createdId = (createRes as any)?.data?.id;
        if (createdId) {
          await this.prisma.attendance.update({
            where: { id: createdId },
            data: {
              approvedBy: approverUserId || ctx.userId || null,
              approvedAt: new Date(),
            },
          });
        }
      }

      return { synced: true };
    } catch (error: any) {
      this.logger.error(
        `Unexpected error syncing attendance for request ${request.id}: ${error?.message}`,
      );
      return { synced: false, message: error?.message };
    }
  }

  async list(
    filters?: ListAttendanceRequestQueryFilters,
    ctx?: { userId?: string },
  ) {
    const access = await this.getCallerAccess(ctx?.userId);

    const where: any = {};

    if (!access.canViewAll && ctx?.userId) {
      where.OR = [
        { employee: { userId: ctx.userId } },
        { approval1: ctx.userId },
        { approval2: ctx.userId },
      ];
    }

    if (filters?.status && filters.status !== 'all') {
      where.approvalStatus = filters.status;
    }

    if (filters?.employeeId && filters.employeeId !== 'all') {
      where.employeeId = filters.employeeId;
    }

    if (filters?.fromDate || filters?.toDate) {
      where.attendanceDate = {};
      if (filters.fromDate) {
        const from = new Date(filters.fromDate);
        from.setUTCHours(0, 0, 0, 0);
        where.attendanceDate.gte = from;
      }
      if (filters.toDate) {
        const to = new Date(filters.toDate);
        to.setUTCHours(23, 59, 59, 999);
        where.attendanceDate.lte = to;
      }
    }

    const queries = await this.prisma.attendanceRequestQuery.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        employee: {
          select: {
            id: true,
            employeeId: true,
            employeeName: true,
            departmentId: true,
            subDepartmentId: true,
            designationId: true,
          },
        },
      },
    });

    const departments = await this.prisma.department.findMany({
      include: { subDepartments: true },
    });
    const designations = await this.prisma.designation.findMany();

    const mappedQueries = queries
      .map((query) => {
        const deptIdOrName = query.department || query.employee?.departmentId;
        const dept = deptIdOrName
          ? departments.find(
              (d) => d.id === deptIdOrName || d.name === deptIdOrName,
            )
          : null;

        const subDeptIdOrName =
          query.subDepartment || query.employee?.subDepartmentId;
        const subDept =
          dept && subDeptIdOrName
            ? dept.subDepartments.find(
                (sd) =>
                  sd.id === subDeptIdOrName || sd.name === subDeptIdOrName,
              )
            : null;

        const employeeDesignationId = query.employee?.designationId;
        const designation = employeeDesignationId
          ? designations.find((d) => d.id === employeeDesignationId)
          : null;

        return {
          ...query,
          employeeUuid: query.employeeId,
          employeeCode: query.employee?.employeeId || null,
          employeeId: query.employee?.employeeId || query.employeeId,
          employeeName:
            query.employeeName || query.employee?.employeeName || null,
          department: dept?.name || query.department,
          subDepartment: subDept?.name || query.subDepartment,
          designation: designation?.name || null,
        };
      })
      .filter((item) => {
        if (filters?.departmentId && filters.departmentId !== 'all') {
          const matchedDept = departments.find(
            (d) =>
              d.id === filters.departmentId || d.name === filters.departmentId,
          );
          const targetDeptName = matchedDept?.name || filters.departmentId;
          return item.department === targetDeptName;
        }
        return true;
      });

    return { status: true, data: mappedQueries };
  }

  async get(id: string) {
    const query = await this.prisma.attendanceRequestQuery.findUnique({
      where: { id },
      include: {
        employee: {
          select: {
            id: true,
            employeeId: true,
            employeeName: true,
            departmentId: true,
            subDepartmentId: true,
            designationId: true,
          },
        },
      },
    });

    if (!query) {
      return { status: false, message: 'Attendance request query not found' };
    }

    const deptIdOrName = query.department || query.employee?.departmentId;
    const department = deptIdOrName
      ? await this.prisma.department.findFirst({
          where: {
            OR: [{ id: deptIdOrName }, { name: deptIdOrName }],
          },
          include: { subDepartments: true },
        })
      : null;

    const subDeptIdOrName =
      query.subDepartment || query.employee?.subDepartmentId;
    const subDepartment =
      department && subDeptIdOrName
        ? department.subDepartments.find(
            (sd) => sd.id === subDeptIdOrName || sd.name === subDeptIdOrName,
          )
        : null;

    const designation = query.employee?.designationId
      ? await this.prisma.designation.findUnique({
          where: { id: query.employee.designationId },
        })
      : null;

    return {
      status: true,
      data: {
        ...query,
        employeeUuid: query.employeeId,
        employeeCode: query.employee?.employeeId || null,
        employeeId: query.employee?.employeeId || query.employeeId,
        employeeName:
          query.employeeName || query.employee?.employeeName || null,
        department: department?.name || query.department,
        subDepartment: subDepartment?.name || query.subDepartment,
        designation: designation?.name || null,
      },
    };
  }

  async create(
    body: any,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      let employee: {
        id: string;
        userId: string | null;
        employeeId: string;
        employeeName: string;
        departmentId: string;
        subDepartmentId: string | null;
        reportingManager: string | null;
      } | null = null;

      if (body.employeeId) {
        employee = await this.prisma.employee.findFirst({
          where: {
            OR: [{ id: body.employeeId }, { employeeId: body.employeeId }],
          },
          select: {
            id: true,
            userId: true,
            employeeId: true,
            employeeName: true,
            departmentId: true,
            subDepartmentId: true,
            reportingManager: true,
          },
        });
      } else if (ctx.userId) {
        employee = await this.prisma.employee.findUnique({
          where: { userId: ctx.userId },
          select: {
            id: true,
            userId: true,
            employeeId: true,
            employeeName: true,
            departmentId: true,
            subDepartmentId: true,
            reportingManager: true,
          },
        });
      }

      if (!employee) {
        return {
          status: false,
          message: body.employeeId
            ? 'Employee not found'
            : 'Employee is required to create attendance request query',
        };
      }

      const forwarding =
        await this.prisma.requestForwardingConfiguration.findUnique({
          where: { requestType: 'attendance' },
          include: { approvalLevels: { orderBy: { level: 'asc' } } },
        });
      const activeForwarding =
        forwarding && forwarding.status === 'active' ? forwarding : null;

      const now = new Date();
      let approvalStatus: string = 'pending';
      let approval1: string | null = null;
      let approval1Status: string | null = null;
      let approval1Date: Date | null = null;
      let approval2: string | null = null;
      let approval2Status: string | null = null;
      const approval2Date: Date | null = null;
      let approvedBy: string | null = null;
      let approvedAt: Date | null = null;

      if (activeForwarding?.approvalFlow === 'auto-approved') {
        approvalStatus = 'approved';
        approval1Status = 'auto-approved';
        approval1Date = now;
        approvedBy = ctx.userId || null;
        approvedAt = now;
      } else if (activeForwarding?.approvalFlow === 'multi-level') {
        const level1 = activeForwarding.approvalLevels.find(
          (l) => l.level === 1,
        );
        if (!level1) {
          return {
            status: false,
            message: 'Approval level 1 is required for multi-level flow',
          };
        }

        const approver1UserId = await this.resolveApproverUserId({
          level: level1,
          employee: {
            departmentId: employee.departmentId,
            subDepartmentId: employee.subDepartmentId,
            reportingManager: employee.reportingManager,
          },
        });
        if (!approver1UserId) {
          return {
            status: false,
            message: 'Could not resolve approver for approval level 1',
          };
        }

        approval1 = approver1UserId;
        approval1Status = 'pending';

        const level2 = activeForwarding.approvalLevels.find(
          (l) => l.level === 2,
        );
        if (level2) {
          const approver2UserId = await this.resolveApproverUserId({
            level: level2,
            employee: {
              departmentId: employee.departmentId,
              subDepartmentId: employee.subDepartmentId,
              reportingManager: employee.reportingManager,
            },
          });
          if (!approver2UserId) {
            return {
              status: false,
              message: 'Could not resolve approver for approval level 2',
            };
          }
          approval2 = approver2UserId;
          approval2Status = 'pending';
        }
      }

      const resolvedEmployeeName =
        body.employeeName || employee.employeeName || null;

      const created = await this.prisma.attendanceRequestQuery.create({
        data: {
          employeeId: employee.id,
          employeeName: resolvedEmployeeName,
          department: body.department || employee.departmentId || null,
          subDepartment: body.subDepartment || employee.subDepartmentId || null,
          attendanceDate: new Date(body.attendanceDate),
          clockInTimeRequest: body.clockInTimeRequest || null,
          clockOutTimeRequest: body.clockOutTimeRequest || null,
          breakIn: body.breakIn || null,
          breakOut: body.breakOut || null,
          query: body.query,
          approval1,
          approval1Status,
          approval1Date,
          approval2,
          approval2Status,
          approval2Date,
          approvalStatus,
          approvedBy,
          approvedAt,
        },
      });

      if (approvalStatus === 'approved') {
        await this.syncApprovedRequestToAttendance(
          created,
          approvedBy || undefined,
          ctx,
        );
      }

      const createdWithEmployee =
        await this.prisma.attendanceRequestQuery.findUnique({
          where: { id: created.id },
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
        'Create Attendance Request Query',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'attendance-request-query',
          entity: 'AttendanceRequestQuery',
          entityId: created.id,
          description: `Created attendance request query for ${resolvedEmployeeName || 'Unknown'}`,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );

      const formattedDate = new Date(
        created.attendanceDate,
      ).toLocaleDateString();

      if (approvalStatus === 'pending' && approval1) {
        await this.notifications
          .create({
            userId: approval1,
            title: 'Attendance request awaiting approval',
            message: `${resolvedEmployeeName || employee.employeeName} requested attendance correction for ${formattedDate}`,
            category: 'attendance-request-query',
            priority: 'high',
            actionType: 'attendance-request-query.pending-approval',
            actionPayload: { requestId: created.id, level: 1 },
            entityType: 'AttendanceRequestQuery',
            entityId: created.id,
            channels: ['inApp', 'push'],
          })
          .catch((err) =>
            this.logger.warn(`Notification error (L1): ${err?.message}`),
          );
      }

      const requesterUserId = ctx.userId || employee.userId || null;
      if (requesterUserId) {
        await this.notifications
          .create({
            userId: requesterUserId,
            title:
              approvalStatus === 'approved'
                ? 'Attendance request approved'
                : 'Attendance request submitted',
            message: `Attendance correction for ${formattedDate}`,
            category: 'attendance-request-query',
            priority: approvalStatus === 'approved' ? 'normal' : 'low',
            actionType: 'attendance-request-query.view',
            actionPayload: { requestId: created.id },
            entityType: 'AttendanceRequestQuery',
            entityId: created.id,
            channels: ['inApp'],
          })
          .catch((err) =>
            this.logger.warn(`Notification error (requester): ${err?.message}`),
          );
      }

      return {
        status: true,
        data: createdWithEmployee
          ? {
              ...createdWithEmployee,
              employeeUuid: createdWithEmployee.employeeId,
              employeeCode: createdWithEmployee.employee?.employeeId || null,
              employeeId:
                createdWithEmployee.employee?.employeeId ||
                createdWithEmployee.employeeId,
            }
          : created,
      };
    } catch (error: any) {
      runInBackground(
        'Create Attendance Request Query (Failure)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'attendance-request-query',
          entity: 'AttendanceRequestQuery',
          description: 'Failed to create attendance request query',
          errorMessage: error?.message,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );

      return {
        status: false,
        message: error?.message || 'Failed to create attendance request query',
      };
    }
  }

  async update(
    id: string,
    body: any,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    if (body.approvalStatus || body.rejectionReason) {
      return this.updateApproval(id, body, ctx);
    }

    try {
      const existing = await this.prisma.attendanceRequestQuery.findUnique({
        where: { id },
      });
      if (!existing) {
        return { status: false, message: 'Attendance request query not found' };
      }

      const updated = await this.prisma.attendanceRequestQuery.update({
        where: { id },
        data: {
          employeeName:
            body.employeeName !== undefined
              ? body.employeeName
              : existing.employeeName,
          department:
            body.department !== undefined
              ? body.department
              : existing.department,
          subDepartment:
            body.subDepartment !== undefined
              ? body.subDepartment
              : existing.subDepartment,
          attendanceDate:
            body.attendanceDate !== undefined
              ? new Date(body.attendanceDate)
              : existing.attendanceDate,
          clockInTimeRequest:
            body.clockInTimeRequest !== undefined
              ? body.clockInTimeRequest
              : existing.clockInTimeRequest,
          clockOutTimeRequest:
            body.clockOutTimeRequest !== undefined
              ? body.clockOutTimeRequest
              : existing.clockOutTimeRequest,
          breakIn: body.breakIn !== undefined ? body.breakIn : existing.breakIn,
          breakOut:
            body.breakOut !== undefined ? body.breakOut : existing.breakOut,
          query: body.query !== undefined ? body.query : existing.query,
        },
      });

      const updatedWithEmployee =
        await this.prisma.attendanceRequestQuery.findUnique({
          where: { id },
          include: {
            employee: {
              select: {
                employeeId: true,
              },
            },
          },
        });

      runInBackground(
        'Update Attendance Request Query',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'update',
          module: 'attendance-request-query',
          entity: 'AttendanceRequestQuery',
          entityId: id,
          description: 'Updated attendance request query',
          oldValues: JSON.stringify(existing),
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );

      return {
        status: true,
        data: updatedWithEmployee
          ? {
              ...updatedWithEmployee,
              employeeUuid: updatedWithEmployee.employeeId,
              employeeCode: updatedWithEmployee.employee?.employeeId || null,
              employeeId:
                updatedWithEmployee.employee?.employeeId ||
                updatedWithEmployee.employeeId,
            }
          : updated,
      };
    } catch (error: any) {
      runInBackground(
        'Update Attendance Request Query (Failure)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'update',
          module: 'attendance-request-query',
          entity: 'AttendanceRequestQuery',
          entityId: id,
          description: 'Failed to update attendance request query',
          errorMessage: error?.message,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );

      return {
        status: false,
        message: error?.message || 'Failed to update attendance request query',
      };
    }
  }

  async updateApproval(
    id: string,
    body: any,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      if (!ctx.userId) {
        return { status: false, message: 'Unauthorized' };
      }

      const existing = await this.prisma.attendanceRequestQuery.findUnique({
        where: { id },
        include: {
          employee: {
            select: {
              id: true,
              userId: true,
              employeeName: true,
            },
          },
        },
      });
      if (!existing) {
        return { status: false, message: 'Attendance request query not found' };
      }

      if (existing.approvalStatus === 'approved') {
        return {
          status: false,
          message: 'Attendance request query already approved',
        };
      }

      if (existing.approvalStatus === 'rejected') {
        return {
          status: false,
          message: 'Attendance request query already rejected',
        };
      }

      const status = body.approvalStatus;
      if (status !== 'approved' && status !== 'rejected') {
        return { status: false, message: 'Invalid approval status' };
      }

      const levelFromBody =
        body.level !== undefined && body.level !== null
          ? Number(body.level)
          : undefined;
      const explicitLevel =
        levelFromBody === 1 || levelFromBody === 2
          ? (levelFromBody as 1 | 2)
          : undefined;

      const effectiveLevel =
        explicitLevel || this.getPendingApprovalLevel(existing);
      if (!effectiveLevel) {
        return { status: false, message: 'No pending approval found' };
      }

      const access = await this.getCallerAccess(ctx.userId);
      const canOverride = access.isAdmin;

      const rejectionReason =
        typeof body.rejectionReason === 'string' &&
        body.rejectionReason.trim().length > 0
          ? body.rejectionReason.trim()
          : null;

      const requesterUserId = existing.employee?.userId || null;
      const employeeLabel =
        existing.employeeName || existing.employee?.employeeName || 'Employee';
      const formattedDate = new Date(
        existing.attendanceDate,
      ).toLocaleDateString();

      if (status === 'approved') {
        if (effectiveLevel === 1) {
          // If approval1 is configured, require assigned approver or Admin override.
          // If approval1 is null (Request Forwarding not configured), allow authorized approver or Admin.
          if (
            existing.approval1 &&
            existing.approval1 !== ctx.userId &&
            !canOverride
          ) {
            return {
              status: false,
              message: 'Forbidden: You are not the assigned approver',
            };
          }

          const nextApprovalStatus = existing.approval2
            ? 'pending'
            : 'approved';

          const updated = await this.prisma.attendanceRequestQuery.update({
            where: { id },
            data: {
              approval1: existing.approval1 || ctx.userId,
              approval1Status: 'approved',
              approval1Date: new Date(),
              approvalStatus: nextApprovalStatus,
              approvedBy: nextApprovalStatus === 'approved' ? ctx.userId : null,
              approvedAt: nextApprovalStatus === 'approved' ? new Date() : null,
            },
          });

          let syncWarning: string | undefined;
          if (nextApprovalStatus === 'approved') {
            const syncResult = await this.syncApprovedRequestToAttendance(
              updated,
              ctx.userId,
              ctx,
            );
            if (!syncResult.synced && syncResult.message) {
              syncWarning = syncResult.message;
            }
          }

          runInBackground(
            'Approve Attendance Request Query L1',
            this.activityLogs.log({
              userId: ctx.userId,
              action: 'approve',
              module: 'attendance-request-query',
              entity: 'AttendanceRequestQuery',
              entityId: id,
              description: 'Approved attendance request query (Level 1)',
              oldValues: JSON.stringify(existing),
              newValues: JSON.stringify(updated),
              ipAddress: ctx.ipAddress,
              userAgent: ctx.userAgent,
              status: 'success',
            }),
          );

          await this.notifications
            .markRelatedAsRead(ctx.userId, {
              entityType: 'AttendanceRequestQuery',
              entityId: id,
            })
            .catch(() => undefined);

          if (existing.approval2 && nextApprovalStatus === 'pending') {
            await this.notifications
              .create({
                userId: existing.approval2,
                title: 'Attendance request awaiting approval',
                message: `${employeeLabel} is awaiting Level 2 approval for ${formattedDate}`,
                category: 'attendance-request-query',
                priority: 'high',
                actionType: 'attendance-request-query.pending-approval',
                actionPayload: { requestId: id, level: 2 },
                entityType: 'AttendanceRequestQuery',
                entityId: id,
                channels: ['inApp', 'push'],
              })
              .catch(() => undefined);
          }

          if (requesterUserId) {
            await this.notifications
              .create({
                userId: requesterUserId,
                title:
                  nextApprovalStatus === 'approved'
                    ? 'Attendance request approved'
                    : 'Attendance request partially approved',
                message:
                  nextApprovalStatus === 'approved'
                    ? `Your attendance request for ${formattedDate} has been approved`
                    : `Your attendance request for ${formattedDate} was approved at Level 1`,
                category: 'attendance-request-query',
                priority: nextApprovalStatus === 'approved' ? 'normal' : 'low',
                actionType:
                  nextApprovalStatus === 'approved'
                    ? 'attendance-request-query.approved'
                    : 'attendance-request-query.view',
                actionPayload: { requestId: id },
                entityType: 'AttendanceRequestQuery',
                entityId: id,
                channels:
                  nextApprovalStatus === 'approved'
                    ? ['inApp', 'push']
                    : ['inApp'],
              })
              .catch(() => undefined);
          }

          return {
            status: true,
            data: updated,
            ...(syncWarning
              ? {
                  message: `Approved, but attendance sync warning: ${syncWarning}`,
                }
              : {}),
          };
        }

        if (effectiveLevel === 2) {
          if (
            existing.approval1Status !== 'approved' &&
            existing.approval1Status !== 'auto-approved'
          ) {
            return {
              status: false,
              message: 'Approval level 1 must be approved first',
            };
          }
          if (!existing.approval2 && !canOverride) {
            return {
              status: false,
              message: 'No approver configured for level 2',
            };
          }
          if (
            existing.approval2 &&
            existing.approval2 !== ctx.userId &&
            !canOverride
          ) {
            return {
              status: false,
              message: 'Forbidden: You are not the assigned approver',
            };
          }

          const updated = await this.prisma.attendanceRequestQuery.update({
            where: { id },
            data: {
              approval2: existing.approval2 || ctx.userId,
              approval2Status: 'approved',
              approval2Date: new Date(),
              approvalStatus: 'approved',
              approvedBy: ctx.userId,
              approvedAt: new Date(),
            },
          });

          const syncResult = await this.syncApprovedRequestToAttendance(
            updated,
            ctx.userId,
            ctx,
          );

          runInBackground(
            'Approve Attendance Request Query L2',
            this.activityLogs.log({
              userId: ctx.userId,
              action: 'approve',
              module: 'attendance-request-query',
              entity: 'AttendanceRequestQuery',
              entityId: id,
              description: 'Approved attendance request query (Level 2)',
              oldValues: JSON.stringify(existing),
              newValues: JSON.stringify(updated),
              ipAddress: ctx.ipAddress,
              userAgent: ctx.userAgent,
              status: 'success',
            }),
          );

          await this.notifications
            .markRelatedAsRead(ctx.userId, {
              entityType: 'AttendanceRequestQuery',
              entityId: id,
            })
            .catch(() => undefined);

          if (requesterUserId) {
            await this.notifications
              .create({
                userId: requesterUserId,
                title: 'Attendance request approved',
                message: `Your attendance request for ${formattedDate} has been approved`,
                category: 'attendance-request-query',
                priority: 'normal',
                actionType: 'attendance-request-query.approved',
                actionPayload: { requestId: id },
                entityType: 'AttendanceRequestQuery',
                entityId: id,
                channels: ['inApp', 'push'],
              })
              .catch(() => undefined);
          }

          return {
            status: true,
            data: updated,
            ...(!syncResult.synced && syncResult.message
              ? {
                  message: `Approved, but attendance sync warning: ${syncResult.message}`,
                }
              : {}),
          };
        }
      }

      if (status === 'rejected') {
        if (effectiveLevel === 1) {
          if (
            existing.approval1 &&
            existing.approval1 !== ctx.userId &&
            !canOverride
          ) {
            return {
              status: false,
              message: 'Forbidden: You are not the assigned approver',
            };
          }

          const updated = await this.prisma.attendanceRequestQuery.update({
            where: { id },
            data: {
              approval1: existing.approval1 || ctx.userId,
              approval1Status: 'rejected',
              approval1Date: new Date(),
              approvalStatus: 'rejected',
              rejectionReason,
              approvedBy: ctx.userId,
              approvedAt: new Date(),
            },
          });

          runInBackground(
            'Reject Attendance Request Query L1',
            this.activityLogs.log({
              userId: ctx.userId,
              action: 'reject',
              module: 'attendance-request-query',
              entity: 'AttendanceRequestQuery',
              entityId: id,
              description: 'Rejected attendance request query (Level 1)',
              oldValues: JSON.stringify(existing),
              newValues: JSON.stringify(updated),
              ipAddress: ctx.ipAddress,
              userAgent: ctx.userAgent,
              status: 'success',
            }),
          );

          await this.notifications
            .markRelatedAsRead(ctx.userId, {
              entityType: 'AttendanceRequestQuery',
              entityId: id,
            })
            .catch(() => undefined);

          if (requesterUserId) {
            await this.notifications
              .create({
                userId: requesterUserId,
                title: 'Attendance request rejected',
                message: rejectionReason
                  ? `Your attendance request for ${formattedDate} was rejected: ${rejectionReason}`
                  : `Your attendance request for ${formattedDate} was rejected`,
                category: 'attendance-request-query',
                priority: 'normal',
                actionType: 'attendance-request-query.rejected',
                actionPayload: { requestId: id },
                entityType: 'AttendanceRequestQuery',
                entityId: id,
                channels: ['inApp', 'push'],
              })
              .catch(() => undefined);
          }

          return { status: true, data: updated };
        }

        if (effectiveLevel === 2) {
          if (
            existing.approval1Status !== 'approved' &&
            existing.approval1Status !== 'auto-approved'
          ) {
            return {
              status: false,
              message: 'Approval level 1 must be approved first',
            };
          }
          if (!existing.approval2 && !canOverride) {
            return {
              status: false,
              message: 'No approver configured for level 2',
            };
          }
          if (
            existing.approval2 &&
            existing.approval2 !== ctx.userId &&
            !canOverride
          ) {
            return {
              status: false,
              message: 'Forbidden: You are not the assigned approver',
            };
          }

          const updated = await this.prisma.attendanceRequestQuery.update({
            where: { id },
            data: {
              approval2: existing.approval2 || ctx.userId,
              approval2Status: 'rejected',
              approval2Date: new Date(),
              approvalStatus: 'rejected',
              rejectionReason,
              approvedBy: ctx.userId,
              approvedAt: new Date(),
            },
          });

          runInBackground(
            'Reject Attendance Request Query L2',
            this.activityLogs.log({
              userId: ctx.userId,
              action: 'reject',
              module: 'attendance-request-query',
              entity: 'AttendanceRequestQuery',
              entityId: id,
              description: 'Rejected attendance request query (Level 2)',
              oldValues: JSON.stringify(existing),
              newValues: JSON.stringify(updated),
              ipAddress: ctx.ipAddress,
              userAgent: ctx.userAgent,
              status: 'success',
            }),
          );

          await this.notifications
            .markRelatedAsRead(ctx.userId, {
              entityType: 'AttendanceRequestQuery',
              entityId: id,
            })
            .catch(() => undefined);

          if (requesterUserId) {
            await this.notifications
              .create({
                userId: requesterUserId,
                title: 'Attendance request rejected',
                message: rejectionReason
                  ? `Your attendance request for ${formattedDate} was rejected: ${rejectionReason}`
                  : `Your attendance request for ${formattedDate} was rejected`,
                category: 'attendance-request-query',
                priority: 'normal',
                actionType: 'attendance-request-query.rejected',
                actionPayload: { requestId: id },
                entityType: 'AttendanceRequestQuery',
                entityId: id,
                channels: ['inApp', 'push'],
              })
              .catch(() => undefined);
          }

          return { status: true, data: updated };
        }
      }

      return { status: false, message: 'Invalid approval level' };
    } catch (error: any) {
      runInBackground(
        'Update Attendance Request Query Approval (Failure)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'update',
          module: 'attendance-request-query',
          entity: 'AttendanceRequestQuery',
          entityId: id,
          description: 'Failed to update attendance request query approval',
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
          error?.message ||
          'Failed to update attendance request query approval',
      };
    }
  }

  async approve(
    id: string,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    return this.updateApproval(id, { approvalStatus: 'approved' }, ctx);
  }

  async approveLevel(
    id: string,
    level: 1 | 2 | undefined,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    return this.updateApproval(id, { approvalStatus: 'approved', level }, ctx);
  }

  async reject(
    id: string,
    body: { rejectionReason?: string },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    return this.updateApproval(
      id,
      { approvalStatus: 'rejected', rejectionReason: body.rejectionReason },
      ctx,
    );
  }

  async rejectLevel(
    id: string,
    level: 1 | 2 | undefined,
    body: { rejectionReason?: string },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    return this.updateApproval(
      id,
      {
        approvalStatus: 'rejected',
        rejectionReason: body.rejectionReason,
        level,
      },
      ctx,
    );
  }

  async remove(
    id: string,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const existing = await this.prisma.attendanceRequestQuery.findUnique({
        where: { id },
      });
      if (!existing) {
        return { status: false, message: 'Attendance request query not found' };
      }

      await this.prisma.attendanceRequestQuery.delete({
        where: { id },
      });

      runInBackground(
        'Delete Attendance Request Query',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'attendance-request-query',
          entity: 'AttendanceRequestQuery',
          entityId: id,
          description: 'Deleted attendance request query',
          oldValues: JSON.stringify(existing),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );

      return { status: true, message: 'Attendance request query deleted' };
    } catch (error: any) {
      runInBackground(
        'Delete Attendance Request Query (Failure)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'attendance-request-query',
          entity: 'AttendanceRequestQuery',
          entityId: id,
          description: 'Failed to delete attendance request query',
          errorMessage: error?.message,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );

      return {
        status: false,
        message: error?.message || 'Failed to delete attendance request query',
      };
    }
  }

  async deleteMany(
    ids: string[],
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      await this.prisma.attendanceRequestQuery.deleteMany({
        where: { id: { in: ids } },
      });

      runInBackground(
        'Bulk Delete Attendance Request Queries',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'attendance-request-query',
          entity: 'AttendanceRequestQuery',
          description: `Deleted ${ids.length} attendance request queries`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );

      return { status: true, message: 'Attendance request queries deleted' };
    } catch (error: any) {
      runInBackground(
        'Bulk Delete Attendance Request Queries (Failure)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'attendance-request-query',
          entity: 'AttendanceRequestQuery',
          description: 'Failed to delete multiple attendance request queries',
          errorMessage: error?.message,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );

      return {
        status: false,
        message:
          error?.message || 'Failed to delete attendance request queries',
      };
    }
  }
}
