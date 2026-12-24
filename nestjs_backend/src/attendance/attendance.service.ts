import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PrismaMasterService } from '../database/prisma-master.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { NotificationsService } from '../notifications/notifications.service';
import { Decimal } from '@prisma/client/runtime/client';
import { runInBackground } from '../common/utils/run-in-background.util';
import {
  getAppTimezone,
  parseAttendanceDate,
  parseAttendanceTimeOrDateTime,
} from '../common/utils/attendance-upload.util';
import {
  calculateAttendanceMetricsWithPolicy,
  evaluateCheckInAgainstPolicy,
  findHolidayForUtcDate as findHolidayForUtcDateUtil,
  formatCalendarDateInTimezone,
  formatTimeInTimezone,
  getDayOverrideConfig as getDayOverrideConfigUtil,
  isEffectiveMissingCheckout,
  isWithinPostMidnightCheckoutWindow,
  normalizeCalendarDate as normalizeCalendarDateUtil,
  parseTimeToHours as parseTimeToHoursUtil,
  resolvePostMidnightCheckOut,
} from '../common/utils/attendance-policy.util';

export const TWO_LATE_WARNING_TITLE = 'IVAR WARNING LETTER';
export const TWO_LATE_WARNING_MESSAGE = `Dear Employee,
Our attendance records show that you reported late to work on three (3) occasions. Repeated late arrival breaks company attendance policy. It disturbs daily operations and is unfair to colleagues who report on time. This letter is a formal warning and will be kept in your personal record.
You are required to follow these instructions from now on:
1.\tBe at your workplace and mark your attendance before the official reporting time every day.
2.\tIf an emergency may make you late, tell your line manager and HR before your reporting time. Notice given after you are already late will not be accepted.
3.\tAny late arrival, short leave or absence must be requested and approved through the HRMS in advance.
4.\tAttendance must be marked by you personally. Proxy attendance is strictly prohibited.
Please note: If you are late again, salary will be deducted as per company policy and a final warning will be issued. Any further violation after that may lead to strict disciplinary action, which can include suspension or termination.
We value you as part of our team and expect immediate improvement in your punctuality.
Please acknowledge this letter in the HRMS.
Regards,
Human Resources Department`;

@Injectable()
export class AttendanceService {
  constructor(
    private prisma: PrismaService,
    private activityLogs: ActivityLogsService,
    private notifications: NotificationsService,
  ) { }

  async list(filters?: {
    employeeId?: string;
    departmentId?: string;
    subDepartmentId?: string;
    allEmployees?: boolean;
    dateFrom?: Date;
    dateTo?: Date;
    status?: string;
  }) {
    const employeeIds = filters?.employeeId
      ? filters.employeeId
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
      : [];
    const hasDepartmentFilter = Boolean(
      (filters?.departmentId && filters.departmentId !== 'all') ||
      (filters?.subDepartmentId && filters.subDepartmentId !== 'all'),
    );

    // If employee(s), allEmployees, or department filter and date range are provided, generate merged daily calendars
    if (
      (employeeIds.length > 0 || hasDepartmentFilter || filters?.allEmployees) &&
      filters?.dateFrom &&
      filters?.dateTo
    ) {
      const employeeWhere: any = {};
      if (employeeIds.length === 1) {
        employeeWhere.id = employeeIds[0];
      } else if (employeeIds.length > 1) {
        employeeWhere.id = { in: employeeIds };
      } else {
        employeeWhere.status = 'active';
      }
      if (filters?.departmentId && filters.departmentId !== 'all') {
        employeeWhere.departmentId = filters.departmentId;
      }
      if (filters?.subDepartmentId && filters.subDepartmentId !== 'all') {
        employeeWhere.subDepartmentId = filters.subDepartmentId;
      }

      const employees = await this.prisma.employee.findMany({
        where: employeeWhere,
        select: {
          id: true,
          employeeId: true,
          employeeName: true,
          departmentId: true,
          subDepartmentId: true,
          workingHoursPolicyId: true,
          joiningDate: true,
        },
        orderBy: { employeeName: 'asc' },
      });

      if (employees.length === 0) {
        return { status: true, data: [] };
      }

      const empIds = employees.map((e) => e.id);
      const fromDate = new Date(filters.dateFrom);
      fromDate.setUTCHours(0, 0, 0, 0);
      const toDate = new Date(filters.dateTo);
      toDate.setUTCHours(23, 59, 59, 999);

      const deptIds = [
        ...new Set(employees.map((e) => e.departmentId).filter(Boolean)),
      ] as string[];
      const subDeptIds = [
        ...new Set(employees.map((e) => e.subDepartmentId).filter(Boolean)),
      ] as string[];

      const yearMonths: string[] = [];
      const ymCursor = new Date(
        Date.UTC(fromDate.getUTCFullYear(), fromDate.getUTCMonth(), 1),
      );
      const ymEnd = new Date(
        Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth(), 1),
      );
      while (ymCursor <= ymEnd) {
        yearMonths.push(
          `${ymCursor.getUTCFullYear()}-${String(ymCursor.getUTCMonth() + 1).padStart(2, '0')}`,
        );
        ymCursor.setUTCMonth(ymCursor.getUTCMonth() + 1);
      }

      const [
        attendances,
        holidays,
        approvedLeaves,
        policyAssignments,
        departments,
        subDepartments,
        attendanceWarnings,
      ] = await Promise.all([
        this.prisma.attendance.findMany({
          where: {
            employeeId: { in: empIds },
            date: { gte: fromDate, lte: toDate },
          },
          include: {
            employee: {
              select: {
                id: true,
                employeeId: true,
                employeeName: true,
                departmentId: true,
                subDepartmentId: true,
                workingHoursPolicyId: true,
              },
            },
          },
        }),
        this.prisma.holiday.findMany({
          where: { status: 'active' },
        }),
        this.prisma.leaveApplication.findMany({
          where: {
            employeeId: { in: empIds },
            status: 'approved',
            fromDate: { lte: toDate },
            toDate: { gte: fromDate },
          },
        }),
        this.prisma.workingHoursPolicyAssignment.findMany({
          where: {
            employeeId: { in: empIds },
            startDate: { lte: toDate },
            endDate: { gte: fromDate },
          },
        }),
        deptIds.length > 0
          ? this.prisma.department.findMany({
            where: { id: { in: deptIds } },
            select: { id: true, name: true },
          })
          : Promise.resolve([] as Array<{ id: string; name: string }>),
        subDeptIds.length > 0
          ? this.prisma.subDepartment.findMany({
            where: { id: { in: subDeptIds } },
            select: { id: true, name: true },
          })
          : Promise.resolve([] as Array<{ id: string; name: string }>),
        this.prisma.attendanceWarning?.findMany
          ? this.prisma.attendanceWarning.findMany({
            where: {
              employeeId: { in: empIds },
              yearMonth: { in: yearMonths },
            },
              select: {
                id: true,
                employeeId: true,
                yearMonth: true,
                warningType: true,
                lateCount: true,
                lateDates: true,
                isRead: true,
                readAt: true,
                issuedAt: true,
              },
          })
          : Promise.resolve([] as Array<any>),
      ]);

      const policyIds = [
        ...new Set([
          ...employees.map((e) => e.workingHoursPolicyId),
          ...policyAssignments.map((a) => a.workingHoursPolicyId),
        ]),
      ].filter(Boolean) as string[];

      const policies =
        policyIds.length > 0
          ? await this.prisma.workingHoursPolicy.findMany({
            where: { id: { in: policyIds } },
          })
          : [];

      const policiesMap = new Map(policies.map((p) => [p.id, p]));
      const deptMap = new Map<string, string>(
        departments.map((d) => [d.id, d.name]),
      );
      const subDeptMap = new Map<string, string>(
        subDepartments.map((sd) => [sd.id, sd.name]),
      );

      const attendancesByEmp = new Map<string, typeof attendances>();
      attendances.forEach((att) => {
        const list = attendancesByEmp.get(att.employeeId) || [];
        list.push(att);
        attendancesByEmp.set(att.employeeId, list);
      });

      const leavesByEmp = new Map<string, typeof approvedLeaves>();
      approvedLeaves.forEach((leave) => {
        const list = leavesByEmp.get(leave.employeeId) || [];
        list.push(leave);
        leavesByEmp.set(leave.employeeId, list);
      });

      const assignmentsByEmp = new Map<string, typeof policyAssignments>();
      policyAssignments.forEach((assignment) => {
        const list = assignmentsByEmp.get(assignment.employeeId) || [];
        list.push(assignment);
        assignmentsByEmp.set(assignment.employeeId, list);
      });

      const dayNames = [
        'sunday',
        'monday',
        'tuesday',
        'wednesday',
        'thursday',
        'friday',
        'saturday',
      ];

      const isDayOff = (date: Date, policy: any): boolean => {
        const dayName = dayNames[date.getUTCDay()];
        let isOff = date.getUTCDay() === 0 || date.getUTCDay() === 6;
        if (policy) {
          const dayOverride = this.getDayOverrideConfig(policy, dayName);
          if (dayOverride) {
            isOff =
              dayOverride.enabled === false || dayOverride.dayType === 'off';
          } else {
            isOff = policy.isDefault
              ? dayName === 'saturday' || dayName === 'sunday'
              : false;
          }
        }
        return isOff;
      };

      const toUtcKey = (d: Date) =>
        `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

      const warningMetaByEmpDate = new Map<
        string,
        {
          id: string;
          isRead: boolean;
          readAt: Date | null;
          issuedAt: Date | null;
          warningType: string | null;
        }
      >();
      (attendanceWarnings || []).forEach((w: any) => {
        const lateDates = Array.isArray(w.lateDates)
          ? w.lateDates
              .map((d: unknown) => String(d ?? '').slice(0, 10))
              .filter(Boolean)
          : [];
        const triggerDateKey =
          lateDates.length >= 3
            ? lateDates[2]
            : lateDates.length > 0
              ? lateDates[lateDates.length - 1]
              : w.issuedAt
                ? toUtcKey(new Date(w.issuedAt))
                : null;
        if (!triggerDateKey) return;
        warningMetaByEmpDate.set(`${w.employeeId}_${triggerDateKey}`, {
          id: w.id,
          isRead: Boolean(w.isRead),
          readAt: w.readAt || null,
          issuedAt: w.issuedAt || null,
          warningType: w.warningType || null,
        });
      });

      const dayDisplayNames = [
        'Sunday',
        'Monday',
        'Tuesday',
        'Wednesday',
        'Thursday',
        'Friday',
        'Saturday',
      ];

      const buildJourneyFields = (params: {
        date: Date;
        dateKey: string;
        employeeUuid: string;
        status: string;
        checkIn: Date | string | null;
        checkOut: Date | string | null;
        workingHours: any;
        overtimeHours: any;
        lateMinutes: number | null | undefined;
        earlyLeaveMinutes: number | null | undefined;
        isHoliday: boolean;
        holidayName: string | null;
        isWeeklyOff: boolean;
      }) => {
        const rawStatus = (params.status || '').toLowerCase();
        const lateMins = Math.max(0, Math.round(Number(params.lateMinutes ?? 0)));
        const earlyMins = Math.max(
          0,
          Math.round(Number(params.earlyLeaveMinutes ?? 0)),
        );
        const otMins =
          params.overtimeHours != null
            ? Math.max(0, Math.round(Number(params.overtimeHours) * 60))
            : 0;

        let workingMins: number | null = null;
        if (params.workingHours != null) {
          workingMins = Math.max(
            0,
            Math.round(Number(params.workingHours) * 60),
          );
        } else if (params.checkIn && params.checkOut) {
          const diffMs =
            new Date(params.checkOut).getTime() -
            new Date(params.checkIn).getTime();
          if (Number.isFinite(diffMs) && diffMs >= 0) {
            workingMins = Math.round(diffMs / 60000);
          }
        }

        const workingHoursFormatted =
          workingMins != null
            ? `${Math.floor(workingMins / 60)}:${String(workingMins % 60).padStart(2, '0')}`
            : '-';

        let checkInStatus = 'On Time';
        if (rawStatus === 'not-joined') {
          checkInStatus = 'Not Joined';
        } else if (
          rawStatus === 'missing-checkout' ||
          rawStatus === 'missing checkout'
        ) {
          checkInStatus = 'Missing Checkout';
        } else if (rawStatus === 'absent') {
          checkInStatus = 'Absent';
        } else if (rawStatus === 'on-leave' || rawStatus === 'leave') {
          checkInStatus = 'On Leave';
        } else if (
          rawStatus === 'holiday' &&
          !params.checkIn &&
          !params.checkOut
        ) {
          checkInStatus = params.holidayName
            ? `Holiday (${params.holidayName})`
            : 'Holiday';
        } else if (
          (rawStatus === 'weekend' || rawStatus === 'weekly-off') &&
          !params.checkIn &&
          !params.checkOut
        ) {
          checkInStatus = 'Weekly Off';
        } else if (
          (params.isHoliday || params.isWeeklyOff) &&
          (params.checkIn || params.checkOut)
        ) {
          checkInStatus = `Overtime (${params.isHoliday ? 'Holiday' : 'Off Day'})`;
        } else if (rawStatus === 'half-day' || rawStatus === 'halfday') {
          checkInStatus = 'Half Day';
        } else if (lateMins > 0 || rawStatus === 'late') {
          checkInStatus = 'Late';
        } else if (params.checkIn || rawStatus === 'present') {
          checkInStatus = 'On Time';
        } else if (params.status) {
          checkInStatus = params.status;
        }

        const warningMeta = warningMetaByEmpDate.get(
          `${params.employeeUuid}_${params.dateKey}`,
        );
        const warningLetterIssued = Boolean(warningMeta);
        const warningLetterAcknowledged = Boolean(warningMeta?.isRead);
        const warningLetterStatus =
          rawStatus === 'not-joined'
            ? '-'
            : warningLetterIssued
              ? warningLetterAcknowledged
                ? 'Warning Letter Issued (Acknowledged)'
                : 'Warning Letter Issued (Unread)'
              : 'Not Issued (Confirm)';

        let remarks = '';
        if (warningLetterIssued) {
          remarks = 'Late arrival - review warning policy';
        } else if (lateMins > 0 || checkInStatus === 'Late') {
          remarks = 'Late arrival';
        } else if (rawStatus === 'not-joined') {
          remarks = 'Not Joined';
        } else if (
          rawStatus === 'missing-checkout' ||
          rawStatus === 'missing checkout'
        ) {
          remarks = 'Missing checkout - submit attendance request';
        } else if (rawStatus === 'absent') {
          remarks = 'Absent';
        } else if (rawStatus === 'on-leave' || rawStatus === 'leave') {
          remarks = 'Approved Leave';
        } else if (checkInStatus.startsWith('Holiday')) {
          remarks = params.holidayName || 'Holiday';
        } else if (checkInStatus === 'Weekly Off') {
          remarks = 'Weekly Off';
        } else if (checkInStatus === 'Half Day') {
          remarks = 'Half Day';
        } else if (checkInStatus.startsWith('Overtime')) {
          remarks = checkInStatus;
        }

        return {
          dateKey: params.dateKey,
          dayOfWeek: dayDisplayNames[params.date.getUTCDay()] || '',
          workingMinutes: workingMins,
          workingHoursFormatted,
          lateMinutes: lateMins,
          earlyLeaveMinutes: earlyMins,
          overtimeMinutes: otMins,
          checkInStatus,
          warningLetterIssued,
          warningLetterAcknowledged,
          warningLetterId: warningMeta?.id || null,
          warningLetterReadAt: warningMeta?.readAt || null,
          warningLetterStatus,
          remarks,
        };
      };

      const mergedRecords: any[] = [];

      for (const employee of employees) {
        const empAttendances = attendancesByEmp.get(employee.id) || [];
        const empLeaves = leavesByEmp.get(employee.id) || [];
        const empAssignments = assignmentsByEmp.get(employee.id) || [];

        const getPolicyForDateInMemory = (date: Date) => {
          const assignment = empAssignments.find((a) => {
            const start = new Date(a.startDate);
            const end = new Date(a.endDate);
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
            return date >= start && date <= end;
          });
          const policyId =
            assignment?.workingHoursPolicyId || employee.workingHoursPolicyId;
          return policyId ? policiesMap.get(policyId) : null;
        };

        const attendanceMap = new Map<string, (typeof empAttendances)[0]>();
        empAttendances.forEach((att) => {
          attendanceMap.set(toUtcKey(new Date(att.date)), att);
        });

        const employeeInfo = {
          id: employee.id,
          employeeId: employee.employeeId,
          employeeName: employee.employeeName,
          departmentId: employee.departmentId,
          departmentName: employee.departmentId
            ? deptMap.get(employee.departmentId) || null
            : null,
          subDepartmentId: employee.subDepartmentId,
          subDepartmentName: employee.subDepartmentId
            ? subDeptMap.get(employee.subDepartmentId) || null
            : null,
          workingHoursPolicyId: employee.workingHoursPolicyId,
        };

        const joiningDateKey = employee.joiningDate
          ? toUtcKey(new Date(employee.joiningDate))
          : null;

        const currentDate = new Date(fromDate);

        while (currentDate <= toDate) {
          const dateKey = toUtcKey(currentDate);
          const matchingHoliday = this.findHolidayForUtcDate(
            holidays,
            currentDate,
          );
          const policy = getPolicyForDateInMemory(currentDate);
          const isWeeklyOffDay = isDayOff(currentDate, policy);

          if (joiningDateKey && dateKey < joiningDateKey) {
            const rowDate = new Date(currentDate);
            const journeyFields = buildJourneyFields({
              date: rowDate,
              dateKey,
              employeeUuid: employee.id,
              status: 'not-joined',
              checkIn: null,
              checkOut: null,
              workingHours: null,
              overtimeHours: null,
              lateMinutes: 0,
              earlyLeaveMinutes: 0,
              isHoliday: Boolean(matchingHoliday),
              holidayName: matchingHoliday?.name || null,
              isWeeklyOff: isWeeklyOffDay,
            });
            mergedRecords.push({
              id: null,
              employeeId: employee.id,
              date: rowDate,
              status: 'not-joined',
              isRemote: false,
              checkIn: null,
              checkOut: null,
              notes: 'Not Joined Yet',
              isHoliday: Boolean(matchingHoliday),
              holidayName: matchingHoliday?.name || null,
              isWeeklyOff: isWeeklyOffDay,
              ...journeyFields,
              employee: employeeInfo,
            });
            currentDate.setUTCDate(currentDate.getUTCDate() + 1);
            continue;
          }

          const existingAtt = attendanceMap.get(dateKey);

          if (existingAtt) {
            const rowDate = new Date(currentDate);
            let resolvedWorkingHours = existingAtt.workingHours ?? null;
            let resolvedOvertimeHours = existingAtt.overtimeHours ?? null;
            let resolvedLateMinutes = existingAtt.lateMinutes ?? null;
            let resolvedEarlyLeaveMinutes =
              existingAtt.earlyLeaveMinutes ?? null;

            if (
              existingAtt.checkIn &&
              existingAtt.checkOut &&
              policy &&
              (resolvedWorkingHours == null ||
                resolvedLateMinutes == null ||
                resolvedEarlyLeaveMinutes == null)
            ) {
              const fallbackMetrics = calculateAttendanceMetricsWithPolicy(
                policy,
                rowDate,
                new Date(existingAtt.checkIn),
                new Date(existingAtt.checkOut),
                this.getAppTimezone(),
              );
              if (resolvedWorkingHours == null) {
                resolvedWorkingHours = fallbackMetrics.workingHours;
              }
              if (resolvedOvertimeHours == null) {
                resolvedOvertimeHours = fallbackMetrics.overtimeHours;
              }
              if (resolvedLateMinutes == null) {
                resolvedLateMinutes = fallbackMetrics.lateMinutes;
              }
              if (resolvedEarlyLeaveMinutes == null) {
                resolvedEarlyLeaveMinutes = fallbackMetrics.earlyLeaveMinutes;
              }
            } else if (
              existingAtt.checkIn &&
              !existingAtt.checkOut &&
              policy &&
              resolvedLateMinutes == null
            ) {
              const evaluated = this.evaluateCheckInPolicy(
                policy,
                rowDate,
                new Date(existingAtt.checkIn),
              );
              resolvedLateMinutes = evaluated.lateMinutes;
            }

            const effectiveStatus = isEffectiveMissingCheckout(
              existingAtt,
              new Date(),
              this.getAppTimezone(),
            )
              ? 'missing-checkout'
              : existingAtt.status;

            const journeyFields = buildJourneyFields({
              date: rowDate,
              dateKey,
              employeeUuid: employee.id,
              status: effectiveStatus,
              checkIn: existingAtt.checkIn || null,
              checkOut: existingAtt.checkOut || null,
              workingHours: resolvedWorkingHours,
              overtimeHours: resolvedOvertimeHours,
              lateMinutes: resolvedLateMinutes,
              earlyLeaveMinutes: resolvedEarlyLeaveMinutes,
              isHoliday: Boolean(matchingHoliday),
              holidayName: matchingHoliday?.name || null,
              isWeeklyOff: isWeeklyOffDay,
            });

            mergedRecords.push({
              ...existingAtt,
              status: effectiveStatus,
              workingHours: resolvedWorkingHours,
              overtimeHours: resolvedOvertimeHours,
              isHoliday: Boolean(matchingHoliday),
              holidayName: matchingHoliday?.name || null,
              isWeeklyOff: isWeeklyOffDay,
              ...journeyFields,
              employee: employeeInfo,
            });
          } else {
            let virtualStatus = 'absent';
            let notes: null | string = null;

            const leave = empLeaves.find((l) => {
              const leaveStart = new Date(l.fromDate);
              leaveStart.setHours(0, 0, 0, 0);
              const leaveEnd = new Date(l.toDate);
              leaveEnd.setHours(23, 59, 59, 999);
              return currentDate >= leaveStart && currentDate <= leaveEnd;
            });

            if (leave) {
              virtualStatus = 'leave';
              notes = leave.reasonForLeave || 'Approved Leave';
            } else if (matchingHoliday) {
              virtualStatus = 'holiday';
              notes = matchingHoliday.name || 'Holiday';
            } else if (isWeeklyOffDay) {
              virtualStatus = 'weekly-off';
            }

            const rowDate = new Date(currentDate);
            const journeyFields = buildJourneyFields({
              date: rowDate,
              dateKey,
              employeeUuid: employee.id,
              status: virtualStatus,
              checkIn: null,
              checkOut: null,
              workingHours: null,
              overtimeHours: null,
              lateMinutes: 0,
              earlyLeaveMinutes: 0,
              isHoliday: Boolean(matchingHoliday),
              holidayName: matchingHoliday?.name || null,
              isWeeklyOff: isWeeklyOffDay,
            });

            mergedRecords.push({
              id: null,
              employeeId: employee.id,
              date: rowDate,
              status: virtualStatus,
              isRemote: false,
              checkIn: null,
              checkOut: null,
              notes,
              isHoliday: Boolean(matchingHoliday),
              holidayName: matchingHoliday?.name || null,
              isWeeklyOff: isWeeklyOffDay,
              ...journeyFields,
              employee: employeeInfo,
            });
          }

          currentDate.setUTCDate(currentDate.getUTCDate() + 1);
        }
      }

      let filteredRecords = mergedRecords;
      if (filters.status) {
        filteredRecords = mergedRecords.filter(
          (r) => r.status.toLowerCase() === filters.status!.toLowerCase(),
        );
      }

      filteredRecords.sort((a, b) => {
        if (employees.length > 1) {
          const nameCmp = (a.employee?.employeeName || '').localeCompare(
            b.employee?.employeeName || '',
          );
          if (nameCmp !== 0) return nameCmp;
          return new Date(a.date).getTime() - new Date(b.date).getTime();
        }
        return new Date(b.date).getTime() - new Date(a.date).getTime();
      });

      return { status: true, data: filteredRecords };
    }

    const where: any = {};
    if (employeeIds.length === 1) {
      where.employeeId = employeeIds[0];
    } else if (employeeIds.length > 1) {
      where.employeeId = { in: employeeIds };
    }
    if (filters?.dateFrom || filters?.dateTo) {
      where.date = {};
      if (filters.dateFrom) where.date.gte = filters.dateFrom;
      if (filters.dateTo) where.date.lte = filters.dateTo;
    }
    if (filters?.status) where.status = filters.status;

    const attendances = await this.prisma.attendance.findMany({
      where,
      include: {
        employee: {
          select: {
            id: true,
            employeeId: true,
            employeeName: true,
            departmentId: true,
            subDepartmentId: true,
            workingHoursPolicyId: true,
          },
        },
      },
      orderBy: { date: 'desc' },
    });
    return { status: true, data: attendances };
  }

  async get(id: string) {
    const attendance = await this.prisma.attendance.findUnique({
      where: { id },
      include: {
        employee: {
          select: {
            id: true,
            employeeId: true,
            employeeName: true,
            departmentId: true,
            subDepartmentId: true,
            workingHoursPolicyId: true,
          },
        },
      },
    });
    if (!attendance) return { status: false, message: 'Attendance not found' };
    return { status: true, data: attendance };
  }

  /**
   * Determine whether an attendance record counts as a late arrival
   */
  private isLateRecord(
    status?: string | null,
    lateMinutes?: number | null,
  ): boolean {
    if (
      status === 'absent' ||
      status === 'half-day' ||
      status === 'halfday' ||
      status === 'short-day'
    ) {
      return false;
    }
    return status === 'late' || (lateMinutes !== null && lateMinutes !== undefined && lateMinutes > 0);
  }

  /**
   * Send automatic HRMS warning letter (at 2 lates) and deduction notice (at 3 lates) in a month
   * (only when the employee's active WorkingHoursPolicy uses 'every-3-lates' deduction)
   */
  private async checkAndSendLateArrivalNotice(
    employeeId: string,
    attendanceDate: Date,
  ): Promise<void> {
    try {
      const policy = await this.getEffectivePolicyForDate(
        employeeId,
        attendanceDate,
      );
      if (
        !policy ||
        policy.lateDeductionType !== 'every-3-lates' ||
        !policy.lateDeductionPercent ||
        Number(policy.lateDeductionPercent) <= 0
      ) {
        return;
      }

      const year = attendanceDate.getUTCFullYear();
      const month = attendanceDate.getUTCMonth();
      const monthStart = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
      const monthEnd = new Date(Date.UTC(year, month + 1, 0, 23, 59, 59, 999));

      const lateRecords = await this.prisma.attendance.findMany({
        where: {
          employeeId,
          date: { gte: monthStart, lte: monthEnd },
          status: { notIn: ['absent', 'half-day', 'halfday', 'short-day'] },
          OR: [{ status: 'late' }, { lateMinutes: { gt: 0 } }],
        },
        select: { date: true },
        orderBy: { date: 'asc' },
      });

      const lateCount = lateRecords.length;
      if (lateCount < 3) return;

      const employee = await this.prisma.employee.findUnique({
        where: { id: employeeId },
        select: { userId: true, employeeName: true, employeeId: true },
      });
      if (!employee) return;

      const yearMonth = `${year}-${String(month + 1).padStart(2, '0')}`;
      const lateDates = lateRecords.map(
        (r) => new Date(r.date).toISOString().split('T')[0],
      );

      // 1) At 2+ lates: Issue formal IVAR WARNING LETTER once per month
      const warningType = 'LATE_ARRIVAL_2';
      const existingWarning = await this.prisma.attendanceWarning.findUnique({
        where: {
          employeeId_yearMonth_warningType: {
            employeeId,
            yearMonth,
            warningType,
          },
        },
      });

      if (!existingWarning) {
        const warning = await this.prisma.attendanceWarning.create({
          data: {
            employeeId,
            userId: employee.userId || null,
            yearMonth,
            warningType,
            lateCount,
            lateDates,
            title: TWO_LATE_WARNING_TITLE,
            message: TWO_LATE_WARNING_MESSAGE,
          },
        });

        if (employee.userId) {
          let notificationId: string | null = null;
          try {
            const notifResult = await this.notifications.create({
              userId: employee.userId,
              title: TWO_LATE_WARNING_TITLE,
              message: TWO_LATE_WARNING_MESSAGE,
              category: 'attendance_warning',
              priority: 'urgent',
              actionType: 'attendance.warning-letter',
              actionPayload: {
                warningId: warning.id,
                employeeId,
                yearMonth,
                lateCount,
                lateDates,
              },
              entityType: 'AttendanceWarning',
              entityId: warning.id,
              channels: ['inApp', 'email'],
            });
            notificationId = notifResult?.data?.id || null;
          } catch (err) {
            console.error('Failed to create warning notification:', err);
          }

          let pushSent = false;
          let pushSentAt: Date | null = null;
          let pushError: string | null = null;

          if (typeof this.notifications.sendPushToUser === 'function') {
            try {
              const pushResult = await this.notifications.sendPushToUser(
                employee.userId,
                {
                  title: TWO_LATE_WARNING_TITLE,
                  body: 'Our attendance records show you reported late on three (3) occasions. Please open HRMS to review and acknowledge this formal warning.',
                  data: {
                    type: 'ATTENDANCE_WARNING',
                    warningId: warning.id,
                    warningType,
                    yearMonth,
                    employeeId,
                    lateCount: String(lateCount),
                  },
                },
              );
              pushSent = !!pushResult?.sent;
              pushSentAt = pushSent ? new Date() : null;
              pushError = pushSent ? null : pushResult?.error || null;
            } catch (err: any) {
              pushError = err?.message || 'Push dispatch failed';
            }
          }

          await this.prisma.attendanceWarning
            .update({
              where: { id: warning.id },
              data: {
                notificationId,
                pushSent,
                pushSentAt,
                pushError,
              },
            })
            .catch(() => undefined);
        }
      }
    } catch (error) {
      console.error('Failed to send late arrival warning:', error);
    }
  }

  /**
   * Resolve the effective WorkingHoursPolicy for an employee on a specific date
   */
  private async getEffectivePolicyForDate(employeeId: string, date: Date) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: { workingHoursPolicyId: true },
    });

    const dateStart = new Date(date);
    dateStart.setHours(0, 0, 0, 0);
    const dateEnd = new Date(date);
    dateEnd.setHours(23, 59, 59, 999);

    const policyAssignment =
      await this.prisma.workingHoursPolicyAssignment.findFirst({
        where: {
          employeeId,
          startDate: { lte: dateEnd },
          endDate: { gte: dateStart },
        },
        orderBy: { createdAt: 'desc' },
      });

    if (policyAssignment?.workingHoursPolicyId) {
      const assigned = await this.prisma.workingHoursPolicy.findUnique({
        where: { id: policyAssignment.workingHoursPolicyId },
      });
      if (assigned) return assigned;
    }

    if (employee?.workingHoursPolicyId) {
      return this.prisma.workingHoursPolicy.findUnique({
        where: { id: employee.workingHoursPolicyId },
      });
    }

    return null;
  }

  private normalizeCalendarDate(input: string | Date): Date {
    return normalizeCalendarDateUtil(input);
  }

  private findHolidayForUtcDate(holidays: any[], utcDate: Date): any | null {
    return findHolidayForUtcDateUtil(holidays, utcDate);
  }

  private getDayOverrideConfig(policy: any, dayName: string): any | null {
    return getDayOverrideConfigUtil(policy, dayName);
  }

  private evaluateCheckInPolicy(
    policy: any,
    date: Date,
    checkIn: Date,
  ) {
    return evaluateCheckInAgainstPolicy(
      policy,
      date,
      checkIn,
      this.getAppTimezone(),
    );
  }

  /**
   * Calculate overtime hours based on WorkingHoursPolicy
   */
  private async calculateOvertime(
    employeeId: string,
    date: Date,
    checkIn: Date,
    checkOut: Date,
  ): Promise<{
    workingHours: Decimal;
    overtimeHours: Decimal;
    lateMinutes: number;
    earlyLeaveMinutes: number;
    breakDuration: number;
    isHalfDayArrival: boolean;
  }> {
    const policy = await this.getEffectivePolicyForDate(employeeId, date);
    return calculateAttendanceMetricsWithPolicy(
      policy,
      date,
      checkIn,
      checkOut,
      this.getAppTimezone(),
    );
  }

  private parseTimeToHours(timeStr: string): number {
    return parseTimeToHoursUtil(timeStr);
  }

  private getAppTimezone(): string {
    return getAppTimezone();
  }

  private formatTime(date: Date): string {
    return formatTimeInTimezone(date, this.getAppTimezone());
  }

  /**
   * Return real server timestamp and normalized UTC-midnight calendar date
   * computed in the business timezone so client clocks cannot spoof attendance times.
   */
  private getServerAttendanceDateAndTime(): { now: Date; date: Date } {
    const now = new Date();
    const dateStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: this.getAppTimezone(),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    const date = new Date(`${dateStr}T00:00:00.000Z`);
    return { now, date };
  }

  /**
   * TEMPORARY FOR TESTING: Use client-supplied date / checkInTime / checkOutTime when provided,
   * falling back to server date & time when omitted. Revert to getServerAttendanceDateAndTime()
   * after mobile post-midnight testing is complete.
   */
  private resolveTemporaryAttendanceDateAndTime(
    clientDate?: string | Date,
    clientTime?: string | Date,
  ): { now: Date; date: Date } {
    const server = this.getServerAttendanceDateAndTime();
    const timeZone = this.getAppTimezone();

    let parsedTime: Date | null = null;
    if (clientTime instanceof Date && !isNaN(clientTime.getTime())) {
      parsedTime = clientTime;
    } else if (typeof clientTime === 'string' && clientTime.trim()) {
      const trimmed = clientTime.trim();
      if (/(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
        const dt = new Date(trimmed);
        if (!isNaN(dt.getTime())) parsedTime = dt;
      } else {
        const baseForDate =
          (clientDate ? parseAttendanceDate(clientDate) : null) || server.date;
        const parsed = parseAttendanceTimeOrDateTime(
          trimmed,
          baseForDate,
          timeZone,
        );
        if (parsed?.date) {
          parsedTime = parsed.date;
        } else {
          const dt = new Date(trimmed);
          if (!isNaN(dt.getTime())) parsedTime = dt;
        }
      }
    }

    let resolvedDate = server.date;
    if (clientDate) {
      const clientDateStr =
        typeof clientDate === 'string' ? clientDate.trim() : '';
      const hasOffset =
        clientDate instanceof Date ||
        /(Z|[+-]\d{2}:?\d{2})$/i.test(clientDateStr);
      if (hasOffset) {
        const dt = new Date(clientDate);
        if (!isNaN(dt.getTime())) {
          const dateStr = formatCalendarDateInTimezone(dt, timeZone);
          resolvedDate = new Date(`${dateStr}T00:00:00.000Z`);
        }
      } else {
        const parsedDate = parseAttendanceDate(clientDate);
        if (parsedDate) {
          resolvedDate = parsedDate;
        }
      }
    } else if (parsedTime) {
      const dateStr = formatCalendarDateInTimezone(parsedTime, timeZone);
      resolvedDate = new Date(`${dateStr}T00:00:00.000Z`);
    }

    return {
      now: parsedTime || server.now,
      date: resolvedDate,
    };
  }

  private formatTime12HourInTimezone(date: Date, timeZone: string): string {
    const [hours24, minutes] = formatTimeInTimezone(date, timeZone)
      .split(':')
      .map(Number);
    const period = hours24 >= 12 ? 'PM' : 'AM';
    const hours12 = (hours24 % 12 || 12).toString().padStart(2, '0');
    return `${hours12}:${String(minutes).padStart(2, '0')} ${period}`;
  }

  private canAttachPostMidnightCheckOut(
    previousAtt: { checkIn?: Date | string | null; checkOut?: Date | string | null } | null | undefined,
    referenceTime: Date,
    timeZone: string,
  ): boolean {
    if (!previousAtt?.checkIn) return false;
    if (!previousAtt.checkOut) return true;
    return (
      formatCalendarDateInTimezone(new Date(previousAtt.checkOut), timeZone) ===
      formatCalendarDateInTimezone(referenceTime, timeZone)
    );
  }

  private mergeAttendanceNotes(
    existingNotes?: string | null,
    incomingNotes?: string,
  ): string | undefined {
    if (!incomingNotes) return existingNotes || undefined;
    return existingNotes ? `${existingNotes} | ${incomingNotes}` : incomingNotes;
  }

  async create(
    body: {
      employeeId: string;
      date: string | Date;
      checkIn?: string | Date | null;
      checkOut?: string | Date | null;
      status?: string;
      isRemote?: boolean;
      location?: string;
      latitude?: number;
      longitude?: number;
      notes?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      // Add 12 hours before normalizing to preserve the intended calendar day
      const date = new Date(
        new Date(body.date).getTime() + 12 * 60 * 60 * 1000,
      );
      date.setUTCHours(0, 0, 0, 0); // Normalize to start of day in UTC

      const checkIn = body.checkIn ? new Date(body.checkIn) : null;
      const rawCheckOut = body.checkOut ? new Date(body.checkOut) : null;
      const checkOut = resolvePostMidnightCheckOut(
        checkIn,
        rawCheckOut,
        this.getAppTimezone(),
      );

      // Check if attendance already exists
      const existing = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: {
            employeeId: body.employeeId,
            date: date,
          },
        },
      });

      if (existing) {
        return {
          status: false,
          message: 'Attendance record already exists for this date',
        };
      }

      // --- Joining date validation ---
      const empInfo = await this.prisma.employee.findUnique({
        where: { id: body.employeeId },
        select: { joiningDate: true, employeeName: true },
      });
      if (empInfo?.joiningDate) {
        // Use UTC components to avoid server-local timezone shifts (setHours(0) shifts to previous day in UTC if server is in positive TZ)
        const jd = new Date(empInfo.joiningDate);
        const joiningDateStr = `${jd.getUTCFullYear()}-${String(jd.getUTCMonth() + 1).padStart(2, '0')}-${String(jd.getUTCDate()).padStart(2, '0')}`;

        const rawDate = new Date(body.date);
        const targetDateStr = `${rawDate.getUTCFullYear()}-${String(rawDate.getUTCMonth() + 1).padStart(2, '0')}-${String(rawDate.getUTCDate()).padStart(2, '0')}`;

        if (targetDateStr < joiningDateStr) {
          await this.activityLogs.log({
            userId: ctx.userId,
            action: 'create',
            module: 'attendances',
            entity: 'Attendance',
            description: `Blocked: Attendance before joining date for ${empInfo.employeeName} on ${date.toISOString().split('T')[0]}`,
            status: 'failure',
            ipAddress: ctx.ipAddress,
            userAgent: ctx.userAgent,
          });
          return {
            status: false,
            message:
              'Attendance cannot be marked before employee joining date.',
          };
        }
      }

      let workingHours: Decimal | null = null;
      let overtimeHours: Decimal | null = null;
      let lateMinutes: number | null = null;
      let earlyLeaveMinutes: number | null = null;
      let breakDuration: number | null = null;
      let resolvedStatus = body.status || 'present';

      // Calculate hours if both check-in and check-out are provided
      if (checkIn && checkOut) {
        const calculated = await this.calculateOvertime(
          body.employeeId,
          date,
          checkIn,
          checkOut,
        );
        workingHours = calculated.workingHours;
        overtimeHours = calculated.overtimeHours;
        lateMinutes = calculated.lateMinutes;
        earlyLeaveMinutes = calculated.earlyLeaveMinutes;
        breakDuration = calculated.breakDuration;
        if (
          calculated.isHalfDayArrival &&
          (resolvedStatus === 'present' || resolvedStatus === 'late')
        ) {
          resolvedStatus = 'half-day';
        }
      } else if (checkIn) {
        const policy = await this.getEffectivePolicyForDate(
          body.employeeId,
          date,
        );
        if (policy) {
          const evaluated = this.evaluateCheckInPolicy(policy, date, checkIn);
          lateMinutes = evaluated.lateMinutes;
          if (
            evaluated.isHalfDayArrival &&
            (resolvedStatus === 'present' || resolvedStatus === 'late')
          ) {
            resolvedStatus = 'half-day';
          }
        }
      }

      const created = await this.prisma.attendance.create({
        data: {
          employeeId: body.employeeId,
          date: date,
          checkIn: checkIn,
          checkOut: checkOut,
          status: resolvedStatus,
          isRemote: body.isRemote || false,
          location: body.location || null,
          latitude: body.latitude ? new Decimal(body.latitude) : null,
          longitude: body.longitude ? new Decimal(body.longitude) : null,
          workingHours: workingHours,
          overtimeHours: overtimeHours,
          lateMinutes: lateMinutes,
          earlyLeaveMinutes: earlyLeaveMinutes,
          breakDuration: breakDuration,
          notes: body.notes || null,
          createdById: ctx.userId,
        },
        include: {
          employee: {
            select: {
              employeeId: true,
              employeeName: true,
            },
          },
        },
      });

      const response = { status: true, data: created };
      runInBackground(
        'Create Attendance',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'attendances',
          entity: 'Attendance',
          entityId: created.id,
          description: `Created attendance record for ${created.employee.employeeName} on ${date.toISOString().split('T')[0]}`,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );

      // Apply sandwich rule if status is absent
      await this.applySandwichRule(body.employeeId, date, resolvedStatus, ctx);

      // Send automatic HRMS notice on 3 late arrivals in the month
      if (this.isLateRecord(created.status, created.lateMinutes)) {
        await this.checkAndSendLateArrivalNotice(body.employeeId, date);
      }

      return { status: true, data: created };
    } catch (error: any) {
      runInBackground(
        'Create Attendance (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'attendances',
          entity: 'Attendance',
          description: 'Failed to create attendance record',
          errorMessage: error?.message,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return {
        status: false,
        message: error?.message || 'Failed to create attendance record',
      };
    }
  }

  /**
   * Create attendance records for a date range
   */
  async createForDateRange(
    body: {
      employeeId: string;
      fromDate: string | Date;
      toDate: string | Date;
      checkIn?: string;
      checkOut?: string;
      status?: string;
      isRemote?: boolean;
      location?: string;
      latitude?: number;
      longitude?: number;
      notes?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      // Add 12 hours before normalizing to preserve the intended calendar day
      // (prevents April 30th 19:00 UTC from becoming April 30th 00:00 UTC instead of May 1st)
      const fromDate = new Date(
        new Date(body.fromDate).getTime() + 12 * 60 * 60 * 1000,
      );
      const toDate = new Date(
        new Date(body.toDate).getTime() + 12 * 60 * 60 * 1000,
      );

      fromDate.setUTCHours(0, 0, 0, 0);
      toDate.setUTCHours(23, 59, 59, 999);

      const results: any[] = [];
      const errors: Array<{ date: string; error: string }> = [];

      // Fetch all active holidays
      const holidays = await this.prisma.holiday.findMany({
        where: { status: 'active' },
      });

      // Fetch approved leaves for this employee in the range
      const approvedLeaves = await this.prisma.leaveApplication.findMany({
        where: {
          employeeId: body.employeeId,
          status: 'approved',
          fromDate: { lte: toDate },
          toDate: { gte: fromDate },
        },
      });

      // --- Joining date clamp ---
      const empForRange = await this.prisma.employee.findUnique({
        where: { id: body.employeeId },
        select: { joiningDate: true },
      });
      if (empForRange?.joiningDate) {
        const jd = new Date(empForRange.joiningDate);
        const joiningDateStr = `${jd.getUTCFullYear()}-${String(jd.getUTCMonth() + 1).padStart(2, '0')}-${String(jd.getUTCDate()).padStart(2, '0')}`;

        const rawFromDate = new Date(body.fromDate);
        const fromDateStr = `${rawFromDate.getUTCFullYear()}-${String(rawFromDate.getUTCMonth() + 1).padStart(2, '0')}-${String(rawFromDate.getUTCDate()).padStart(2, '0')}`;

        const rawToDate = new Date(body.toDate);
        const toDateStr = `${rawToDate.getUTCFullYear()}-${String(rawToDate.getUTCMonth() + 1).padStart(2, '0')}-${String(rawToDate.getUTCDate()).padStart(2, '0')}`;

        if (toDateStr < joiningDateStr) {
          return {
            status: false,
            message: 'Entire date range is before employee joining date.',
          };
        }
        if (fromDateStr < joiningDateStr) {
          const jdObj = new Date(empForRange.joiningDate);
          fromDate.setUTCFullYear(
            jdObj.getUTCFullYear(),
            jdObj.getUTCMonth(),
            jdObj.getUTCDate(),
          );
          fromDate.setUTCHours(0, 0, 0, 0);
        }
      }

      // Iterate through each day in the range
      const currentDate = new Date(fromDate);
      while (currentDate <= toDate) {
        const dateStr = currentDate.toISOString().split('T')[0];

        // 1. Determine status for the day
        let currentStatus = body.status || 'present';
        let isSpecialDay = false;

        // Check for Approved Leave
        const hasLeave = approvedLeaves.some((leave) => {
          const leaveStart = new Date(leave.fromDate);
          const leaveEnd = new Date(leave.toDate);
          leaveStart.setUTCHours(0, 0, 0, 0);
          leaveEnd.setUTCHours(23, 59, 59, 999);
          const checkDate = new Date(currentDate);
          checkDate.setUTCHours(0, 0, 0, 0);
          return checkDate >= leaveStart && checkDate <= leaveEnd;
        });

        if (hasLeave) {
          currentStatus = 'leave';
          isSpecialDay = true;
        }

        // Check for Holiday (if not already leave)
        if (!isSpecialDay) {
          const isHoliday = !!this.findHolidayForUtcDate(
            holidays,
            currentDate,
          );

          if (isHoliday) {
            currentStatus = 'holiday';
            isSpecialDay = true;
          }
        }

        // Check for Weekend / Policy Off Day (if not already leave or holiday)
        if (!isSpecialDay) {
          const dayNames = [
            'sunday',
            'monday',
            'tuesday',
            'wednesday',
            'thursday',
            'friday',
            'saturday',
          ];
          const dayName = dayNames[currentDate.getUTCDay()];
          const dayPolicy = await this.getEffectivePolicyForDate(
            body.employeeId,
            currentDate,
          );
          const dayConfig = this.getDayOverrideConfig(dayPolicy, dayName);
          const isOffDay = dayConfig
            ? dayConfig.enabled === false || dayConfig.dayType === 'off'
            : currentDate.getUTCDay() === 0 || currentDate.getUTCDay() === 6;

          if (isOffDay) {
            currentStatus = 'weekend';
            isSpecialDay = true;
          }
        }

        const checkInDateTime =
          body.checkIn && !isSpecialDay
            ? new Date(`${dateStr}T${body.checkIn}`)
            : null;
        const checkOutDateTime =
          body.checkOut && !isSpecialDay
            ? new Date(`${dateStr}T${body.checkOut}`)
            : null;

        try {
          // If record exists, update it; otherwise create it
          const existing = await this.prisma.attendance.findUnique({
            where: {
              employeeId_date: {
                employeeId: body.employeeId,
                date: new Date(currentDate), // Use a new Date object to avoid reference issues
              },
            },
          });

          let result;
          if (existing) {
            result = await this.update(
              existing.id,
              {
                status: currentStatus,
                checkIn: checkInDateTime,
                checkOut: checkOutDateTime,
                isRemote: body.isRemote,
                location: body.location,
                latitude: body.latitude,
                longitude: body.longitude,
                notes: body.notes,
              },
              ctx,
            );
          } else {
            result = await this.create(
              {
                employeeId: body.employeeId,
                date: new Date(currentDate),
                checkIn: checkInDateTime,
                checkOut: checkOutDateTime,
                status: currentStatus,
                isRemote: body.isRemote,
                location: body.location,
                latitude: body.latitude,
                longitude: body.longitude,
                notes: body.notes,
              },
              ctx,
            );
          }

          if (result.status) {
            results.push((result as any).data);
          } else {
            errors.push({ date: dateStr, error: (result as any).message });
          }
        } catch (error: any) {
          errors.push({ date: dateStr, error: error.message });
        }

        // Move to next day (UTC-safe)
        currentDate.setUTCDate(currentDate.getUTCDate() + 1);
      }

      runInBackground(
        'Create Attendance Date Range',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'attendances',
          entity: 'Attendance',
          description: `Created attendance records for date range ${fromDate.toISOString().split('T')[0]} to ${toDate.toISOString().split('T')[0]}`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: errors.length === 0 ? 'success' : 'failure',
        }),
      );
      // ✅ APPLY SANDWICH RULES AFTER ALL RECORDS ARE CREATED
      console.log('🎯 [BULK CREATE] Applying sandwich rules for date range...');
      if (body.status === 'absent') {
        // Find all Fridays and Mondays in the created records
        const createdDates = results.map((r) => new Date(r.date));
        const fridays = createdDates.filter((d) => d.getDay() === 5);
        const mondays = createdDates.filter((d) => d.getDay() === 1);

        console.log(
          `🎯 [BULK CREATE] Found ${fridays.length} Fridays and ${mondays.length} Mondays`,
        );

        // Apply sandwich rule for each Friday-Monday pair
        for (const friday of fridays) {
          const monday = new Date(friday);
          monday.setDate(monday.getDate() + 3);

          // Check if this Monday is in our created records
          const mondayExists = mondays.some(
            (m) =>
              m.getFullYear() === monday.getFullYear() &&
              m.getMonth() === monday.getMonth() &&
              m.getDate() === monday.getDate(),
          );

          if (mondayExists) {
            console.log(
              `🎯 [BULK CREATE] Applying sandwich rule for Friday ${friday.toISOString().split('T')[0]}`,
            );
            await this.markWeekendAsAbsent(body.employeeId, friday, ctx);
          }
        }
      }

      return {
        status: errors.length === 0,
        data: results,
        errors: errors.length > 0 ? errors : undefined,
        message:
          errors.length > 0
            ? `${results.length} records created, ${errors.length} failed`
            : `${results.length} records created successfully`,
      };
    } catch (error: any) {
      return {
        status: false,
        message: error?.message || 'Failed to create attendance records',
      };
    }
  }

  private toRadians(value: number): number {
    return (value * Math.PI) / 180;
  }

  /**
   * Calculate distance between two GPS coordinates in meters (Haversine formula)
   */
  private calculateDistanceMeters(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const earthRadiusMeters = 6371e3;
    const dLat = this.toRadians(lat2 - lat1);
    const dLon = this.toRadians(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.toRadians(lat1)) *
      Math.cos(this.toRadians(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return earthRadiusMeters * c;
  }

  /**
   * Validate employee GPS coordinates against assigned Location geofence when remote attendance is disabled
   */
  private async validateGeoFence(
    employeeId: string,
    latitude: unknown,
    longitude: unknown,
    action: 'check-in' | 'check-out',
  ): Promise<{ valid: true } | { valid: false; message: string }> {
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: {
        id: true,
        allowRemoteAttendance: true,
        location: {
          select: {
            id: true,
            name: true,
            latitude: true,
            longitude: true,
            geoFenceEnabled: true,
            geoFenceRadius: true,
          },
        },
      },
    });

    if (!employee) {
      return { valid: false, message: 'Employee not found' };
    }

    if (employee.allowRemoteAttendance) {
      return { valid: true };
    }

    const loc = employee.location;
    if (!loc || !loc.geoFenceEnabled) {
      return { valid: true };
    }

    if (
      loc.latitude === null ||
      loc.latitude === undefined ||
      loc.longitude === null ||
      loc.longitude === undefined
    ) {
      return {
        valid: false,
        message: `Geofence is enabled for ${loc.name}, but office coordinates are not configured.`,
      };
    }

    const hasLat =
      latitude !== undefined &&
      latitude !== null &&
      String(latitude).trim() !== '';
    const hasLng =
      longitude !== undefined &&
      longitude !== null &&
      String(longitude).trim() !== '';
    const parsedLat = hasLat ? Number(latitude) : NaN;
    const parsedLng = hasLng ? Number(longitude) : NaN;

    if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) {
      return {
        valid: false,
        message: `GPS location (latitude & longitude) is required to ${action}.`,
      };
    }

    const distanceMeters = this.calculateDistanceMeters(
      parsedLat,
      parsedLng,
      Number(loc.latitude),
      Number(loc.longitude),
    );
    const allowedRadius = loc.geoFenceRadius ?? 100;

    if (distanceMeters > allowedRadius) {
      return {
        valid: false,
        message: `You are outside the allowed ${loc.name} radius for ${action} (${Math.round(distanceMeters)}m away, max ${allowedRadius}m).`,
      };
    }

    return { valid: true };
  }

  async checkIn(
    body: {
      employeeId: string;
      date?: string | Date;
      checkInTime?: string | Date;
      isRemote?: boolean;
      location?: string;
      latitude?: number;
      longitude?: number;
      notes?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const geoCheck = await this.validateGeoFence(
        body.employeeId,
        body.latitude,
        body.longitude,
        'check-in',
      );
      if (!geoCheck.valid) {
        return {
          status: false,
          message: geoCheck.message,
        };
      }

      // TEMPORARY FOR TESTING: honor client-supplied date/checkInTime if provided
      const { now: checkInTime, date } =
        this.resolveTemporaryAttendanceDateAndTime(body.date, body.checkInTime);
      const timeZone = this.getAppTimezone();

      const existing = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: {
            employeeId: body.employeeId,
            date: date,
          },
        },
      });

      if (existing?.checkIn) {
        return {
          status: false,
          message: 'Already checked in for today.',
        };
      }

      // Check previous day's shift when today has no check-in yet
      const previousDate = new Date(date);
      previousDate.setUTCDate(previousDate.getUTCDate() - 1);
      const previousExisting = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: {
            employeeId: body.employeeId,
            date: previousDate,
          },
        },
      });

      if (previousExisting?.checkIn && !previousExisting.checkOut) {
        if (isWithinPostMidnightCheckoutWindow(checkInTime, timeZone)) {
          return {
            status: false,
            message: 'Please check out from your previous shift first.',
          };
        }
        if (previousExisting.status !== 'missing-checkout') {
          await this.prisma.attendance.update({
            where: { id: previousExisting.id },
            data: {
              status: 'missing-checkout',
              updatedById: ctx.userId,
            },
          });
        }
      }

      if (existing) {
        return this.update(
          existing.id,
          {
            checkIn: checkInTime,
            checkOut: existing.checkOut,
            status:
              existing.status === 'absent' ||
              existing.status === 'missing-checkout'
                ? 'present'
                : existing.status,
            isRemote:
              body.isRemote !== undefined ? body.isRemote : existing.isRemote,
            location: body.location || existing.location || undefined,
            latitude: body.latitude !== undefined ? body.latitude : undefined,
            longitude:
              body.longitude !== undefined ? body.longitude : undefined,
            notes: this.mergeAttendanceNotes(existing.notes, body.notes),
          },
          ctx,
        );
      } else {
        return this.create(
          {
            employeeId: body.employeeId,
            date: date,
            checkIn: checkInTime,
            status: 'present',
            isRemote: body.isRemote,
            location: body.location,
            latitude: body.latitude,
            longitude: body.longitude,
            notes: body.notes,
          },
          ctx,
        );
      }
    } catch (error: any) {
      return {
        status: false,
        message: error?.message || 'Failed to check in',
      };
    }
  }

  async checkOut(
    body: {
      employeeId: string;
      date?: string | Date;
      checkOutTime?: string | Date;
      location?: string;
      latitude?: number;
      longitude?: number;
      notes?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      // TEMPORARY FOR TESTING: honor client-supplied date/checkOutTime if provided
      const { now: checkOutTime, date } =
        this.resolveTemporaryAttendanceDateAndTime(body.date, body.checkOutTime);
      const timeZone = this.getAppTimezone();

      const todayExisting = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: {
            employeeId: body.employeeId,
            date: date,
          },
        },
      });

      let existing = todayExisting?.checkIn ? todayExisting : null;

      // Post-midnight check-out up to 04:30 AM links back to previous day's check-in
      if (!existing && isWithinPostMidnightCheckoutWindow(checkOutTime, timeZone)) {
        const previousDate = new Date(date);
        previousDate.setUTCDate(previousDate.getUTCDate() - 1);

        const previousExisting = await this.prisma.attendance.findUnique({
          where: {
            employeeId_date: {
              employeeId: body.employeeId,
              date: previousDate,
            },
          },
        });

        if (
          this.canAttachPostMidnightCheckOut(
            previousExisting,
            checkOutTime,
            timeZone,
          )
        ) {
          existing = previousExisting;
        }
      }

      if (!existing || !existing.checkIn) {
        return {
          status: false,
          message:
            'Check-in record not found for today. Please check in first.',
        };
      }

      const geoCheck = await this.validateGeoFence(
        body.employeeId,
        body.latitude,
        body.longitude,
        'check-out',
      );
      if (!geoCheck.valid) {
        return {
          status: false,
          message: geoCheck.message,
        };
      }

      return this.update(
        existing.id,
        {
          checkIn: existing.checkIn,
          checkOut: checkOutTime,
          location: body.location || existing.location || undefined,
          latitude: body.latitude !== undefined ? body.latitude : undefined,
          longitude: body.longitude !== undefined ? body.longitude : undefined,
          notes: this.mergeAttendanceNotes(existing.notes, body.notes),
        },
        ctx,
      );
    } catch (error: any) {
      return {
        status: false,
        message: error?.message || 'Failed to check out',
      };
    }
  }

  /**
   * Apply sandwich rule: If Friday and Monday are absent, mark weekend (Sat, Sun) as absent too
   * Also handles removal: If Friday or Monday changes from absent to present, remove sandwich rule from weekend
   * IMPORTANT: Do NOT apply sandwich rule if Friday or Monday has an approved leave
   */
  private async applySandwichRule(
    employeeId: string,
    date: Date,
    status: string,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    console.log('🔍 [SANDWICH RULE] Called for:', {
      employeeId,
      date: date.toISOString(),
      status,
    });

    const dayOfWeek = date.getUTCDay(); // 0 = Sunday, 1 = Monday, 5 = Friday, 6 = Saturday
    console.log(
      '🔍 [SANDWICH RULE] Day of week:',
      dayOfWeek,
      '(0=Sun, 1=Mon, 5=Fri)',
    );

    // Check if it's Friday (5) or Monday (1)
    if (dayOfWeek === 5) {
      console.log('✅ [SANDWICH RULE] This is Friday - checking Monday...');
      // Friday
      const monday = new Date(date);
      monday.setUTCDate(monday.getUTCDate() + 3); // Friday + 3 days = Monday
      monday.setUTCHours(0, 0, 0, 0);

      const mondayAttendance = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: {
            employeeId,
            date: monday,
          },
        },
      });

      console.log(
        '🔍 [SANDWICH RULE] Monday attendance:',
        mondayAttendance ? `Status: ${mondayAttendance.status}` : 'Not found',
      );

      if (
        status === 'absent' &&
        mondayAttendance &&
        mondayAttendance.status === 'absent'
      ) {
        console.log(
          '✅ [SANDWICH RULE] Both Friday and Monday are absent - checking leaves...',
        );
        // Check if Friday or Monday has approved leave - if yes, don't apply sandwich rule
        const hasApprovedLeave = await this.hasApprovedLeaveOnDates(
          employeeId,
          date,
          monday,
        );
        console.log('🔍 [SANDWICH RULE] Has approved leave:', hasApprovedLeave);

        if (!hasApprovedLeave) {
          console.log(
            '🎯 [SANDWICH RULE] Applying sandwich rule - marking weekend as absent!',
          );
          // Both Friday and Monday are absent and no approved leave, mark Saturday and Sunday as absent
          await this.markWeekendAsAbsent(employeeId, date, ctx);
        } else {
          console.log('⏭️ [SANDWICH RULE] Skipping - approved leave found');
        }
      } else if (status !== 'absent') {
        console.log(
          '🗑️ [SANDWICH RULE] Friday is not absent - removing sandwich rule',
        );
        // Friday is no longer absent, remove sandwich rule from weekend if it was applied
        await this.removeWeekendSandwichRule(employeeId, date, ctx);
      } else {
        console.log(
          '⏭️ [SANDWICH RULE] Skipping - Monday is not absent or not found',
        );
      }
    } else if (dayOfWeek === 1) {
      console.log('✅ [SANDWICH RULE] This is Monday - checking Friday...');
      // Monday
      const friday = new Date(date);
      friday.setUTCDate(friday.getUTCDate() - 3); // Monday - 3 days = Friday
      friday.setUTCHours(0, 0, 0, 0);

      const fridayAttendance = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: {
            employeeId,
            date: friday,
          },
        },
      });

      console.log(
        '🔍 [SANDWICH RULE] Friday attendance:',
        fridayAttendance ? `Status: ${fridayAttendance.status}` : 'Not found',
      );

      if (
        status === 'absent' &&
        fridayAttendance &&
        fridayAttendance.status === 'absent'
      ) {
        console.log(
          '✅ [SANDWICH RULE] Both Friday and Monday are absent - checking leaves...',
        );
        // Check if Friday or Monday has approved leave - if yes, don't apply sandwich rule
        const hasApprovedLeave = await this.hasApprovedLeaveOnDates(
          employeeId,
          friday,
          date,
        );
        console.log('🔍 [SANDWICH RULE] Has approved leave:', hasApprovedLeave);

        if (!hasApprovedLeave) {
          console.log(
            '🎯 [SANDWICH RULE] Applying sandwich rule - marking weekend as absent!',
          );
          // Both Friday and Monday are absent and no approved leave, mark Saturday and Sunday as absent
          await this.markWeekendAsAbsent(employeeId, friday, ctx);
        } else {
          console.log('⏭️ [SANDWICH RULE] Skipping - approved leave found');
        }
      } else if (status !== 'absent') {
        console.log(
          '🗑️ [SANDWICH RULE] Monday is not absent - removing sandwich rule',
        );
        // Monday is no longer absent, remove sandwich rule from weekend if it was applied
        await this.removeWeekendSandwichRule(employeeId, friday, ctx);
      } else {
        console.log(
          '⏭️ [SANDWICH RULE] Skipping - Friday is not absent or not found',
        );
      }
    } else {
      console.log('⏭️ [SANDWICH RULE] Not Friday or Monday - skipping');
    }

    // RETROACTIVE CHECK: If we're marking any day as absent, check if it completes a Friday-Monday pair
    // This handles cases where Friday was marked absent first, then Monday later (or vice versa)
    if (status === 'absent') {
      console.log('🔄 [SANDWICH RULE] Running retroactive check...');
      await this.checkAndApplyRetroactiveSandwich(employeeId, date, ctx);
    }
  }

  /**
   * Retroactively check if marking this day as absent completes a Friday-Monday absent pair
   * This ensures sandwich rule is applied even if Friday and Monday were marked absent at different times
   */
  private async checkAndApplyRetroactiveSandwich(
    employeeId: string,
    date: Date,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    const dayOfWeek = date.getUTCDay();

    // If this is Friday, check if the following Monday is already absent
    if (dayOfWeek === 5) {
      const monday = new Date(date);
      monday.setUTCDate(monday.getUTCDate() + 3);
      monday.setUTCHours(0, 0, 0, 0);

      const mondayAttendance = await this.prisma.attendance.findUnique({
        where: { employeeId_date: { employeeId, date: monday } },
      });

      if (mondayAttendance && mondayAttendance.status === 'absent') {
        const hasApprovedLeave = await this.hasApprovedLeaveOnDates(
          employeeId,
          date,
          monday,
        );
        if (!hasApprovedLeave) {
          await this.markWeekendAsAbsent(employeeId, date, ctx);
        }
      }
    }

    // If this is Monday, check if the previous Friday is already absent
    if (dayOfWeek === 1) {
      const friday = new Date(date);
      friday.setUTCDate(friday.getUTCDate() - 3);
      friday.setUTCHours(0, 0, 0, 0);

      const fridayAttendance = await this.prisma.attendance.findUnique({
        where: { employeeId_date: { employeeId, date: friday } },
      });

      if (fridayAttendance && fridayAttendance.status === 'absent') {
        const hasApprovedLeave = await this.hasApprovedLeaveOnDates(
          employeeId,
          friday,
          date,
        );
        if (!hasApprovedLeave) {
          await this.markWeekendAsAbsent(employeeId, friday, ctx);
        }
      }
    }
  }

  /**
   * Check if employee has approved leave on Friday or Monday
   * Returns true if there's an approved leave covering either date
   */
  private async hasApprovedLeaveOnDates(
    employeeId: string,
    friday: Date,
    monday: Date,
  ): Promise<boolean> {
    const approvedLeaves = await this.prisma.leaveApplication.findMany({
      where: {
        employeeId,
        status: 'approved',
        fromDate: { lte: monday },
        toDate: { gte: friday },
      },
    });

    return approvedLeaves.length > 0;
  }

  /**
   * Mark Saturday and Sunday as absent (sandwich days)
   */
  private async markWeekendAsAbsent(
    employeeId: string,
    fridayDate: Date,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    const saturday = new Date(fridayDate);
    saturday.setUTCDate(saturday.getUTCDate() + 1);
    saturday.setUTCHours(0, 0, 0, 0);

    const sunday = new Date(fridayDate);
    sunday.setUTCDate(sunday.getUTCDate() + 2);
    sunday.setUTCHours(0, 0, 0, 0);

    const weekendDates = [saturday, sunday];

    for (const date of weekendDates) {
      const existing = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: {
            employeeId,
            date,
          },
        },
      });

      if (existing) {
        // Update existing record to absent
        await this.prisma.attendance.update({
          where: { id: existing.id },
          data: {
            status: 'absent',
            notes: existing.notes
              ? `${existing.notes} | Sandwich rule applied`
              : 'Sandwich rule applied - absent due to Friday and Monday absence',
            updatedById: ctx.userId,
          },
        });
      } else {
        // Create new absent record
        await this.prisma.attendance.create({
          data: {
            employeeId,
            date,
            status: 'absent',
            notes:
              'Sandwich rule applied - absent due to Friday and Monday absence',
            createdById: ctx.userId,
          },
        });
      }
    }
  }

  /**
   * Remove sandwich rule from weekend if Friday or Monday is no longer absent
   */
  private async removeWeekendSandwichRule(
    employeeId: string,
    fridayDate: Date,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    const saturday = new Date(fridayDate);
    saturday.setUTCDate(saturday.getUTCDate() + 1);
    saturday.setUTCHours(0, 0, 0, 0);

    const sunday = new Date(fridayDate);
    sunday.setUTCDate(sunday.getUTCDate() + 2);
    sunday.setUTCHours(0, 0, 0, 0);

    const weekendDates = [saturday, sunday];

    for (const date of weekendDates) {
      const existing = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: {
            employeeId,
            date,
          },
        },
      });

      // Only remove if it was created by sandwich rule
      if (existing && existing.notes?.includes('Sandwich rule applied')) {
        await this.prisma.attendance.delete({
          where: { id: existing.id },
        });
      }
    }
  }

  async update(
    id: string,
    body: {
      checkIn?: string | Date | null;
      checkOut?: string | Date | null;
      status?: string;
      isRemote?: boolean;
      location?: string;
      latitude?: number;
      longitude?: number;
      notes?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const existing = await this.prisma.attendance.findUnique({
        where: { id },
        include: {
          employee: { select: { joiningDate: true, employeeName: true } },
        },
      });
      if (!existing) {
        return { status: false, message: 'Attendance not found' };
      }

      // --- Joining date validation ---
      if (existing.employee?.joiningDate) {
        const jd = new Date(existing.employee.joiningDate);
        const joiningDateStr = `${jd.getUTCFullYear()}-${String(jd.getUTCMonth() + 1).padStart(2, '0')}-${String(jd.getUTCDate()).padStart(2, '0')}`;

        const dateObj = new Date(existing.date);
        const targetDateStr = `${dateObj.getUTCFullYear()}-${String(dateObj.getUTCMonth() + 1).padStart(2, '0')}-${String(dateObj.getUTCDate()).padStart(2, '0')}`;

        if (targetDateStr < joiningDateStr) {
          return {
            status: false,
            message:
              'Attendance cannot be modified before employee joining date.',
          };
        }
      }

      const updateData: any = {};
      if (body.checkIn !== undefined)
        updateData.checkIn = body.checkIn ? new Date(body.checkIn) : null;
      if (body.checkOut !== undefined)
        updateData.checkOut = body.checkOut ? new Date(body.checkOut) : null;
      if (body.status !== undefined) updateData.status = body.status;
      if (body.isRemote !== undefined) updateData.isRemote = body.isRemote;
      if (body.location !== undefined)
        updateData.location = body.location || null;
      if (body.latitude !== undefined)
        updateData.latitude = body.latitude ? new Decimal(body.latitude) : null;
      if (body.longitude !== undefined)
        updateData.longitude = body.longitude
          ? new Decimal(body.longitude)
          : null;
      if (body.notes !== undefined) updateData.notes = body.notes || null;
      updateData.updatedById = ctx.userId;

      // Recalculate hours if check-in or check-out changed
      const effectiveCheckIn =
        updateData.checkIn !== undefined ? updateData.checkIn : existing.checkIn;
      const effectiveCheckOut =
        updateData.checkOut !== undefined
          ? updateData.checkOut
          : existing.checkOut;

      if (
        (body.checkIn !== undefined || body.checkOut !== undefined) &&
        effectiveCheckIn &&
        effectiveCheckOut
      ) {
        const resolvedCheckOut =
          resolvePostMidnightCheckOut(
            effectiveCheckIn,
            effectiveCheckOut,
            this.getAppTimezone(),
          ) || effectiveCheckOut;
        if (resolvedCheckOut.getTime() !== effectiveCheckOut.getTime()) {
          updateData.checkOut = resolvedCheckOut;
        }
        const calculated = await this.calculateOvertime(
          existing.employeeId,
          existing.date,
          effectiveCheckIn,
          resolvedCheckOut,
        );
        updateData.workingHours = calculated.workingHours;
        updateData.overtimeHours = calculated.overtimeHours;
        updateData.lateMinutes = calculated.lateMinutes;
        updateData.earlyLeaveMinutes = calculated.earlyLeaveMinutes;
        updateData.breakDuration = calculated.breakDuration;
        const currentStatus = updateData.status ?? existing.status;
        if (
          currentStatus === 'missing-checkout' ||
          existing.status === 'missing-checkout'
        ) {
          updateData.status = calculated.isHalfDayArrival
            ? 'half-day'
            : 'present';
        } else if (
          calculated.isHalfDayArrival &&
          (currentStatus === 'present' || currentStatus === 'late')
        ) {
          updateData.status = 'half-day';
        }
      } else if (body.checkIn !== undefined && effectiveCheckIn) {
        if (body.checkOut === null) {
          updateData.workingHours = null;
          updateData.overtimeHours = null;
          updateData.earlyLeaveMinutes = null;
          updateData.breakDuration = null;
        }
        const policy = await this.getEffectivePolicyForDate(
          existing.employeeId,
          existing.date,
        );
        if (policy) {
          const evaluated = this.evaluateCheckInPolicy(
            policy,
            existing.date,
            effectiveCheckIn,
          );
          updateData.lateMinutes = evaluated.lateMinutes;
          const currentStatus = updateData.status ?? existing.status;
          if (
            evaluated.isHalfDayArrival &&
            (currentStatus === 'present' || currentStatus === 'late')
          ) {
            updateData.status = 'half-day';
          }
        }
      } else if (body.checkIn === null || body.checkOut === null) {
        if (body.checkIn === null) {
          updateData.lateMinutes = null;
        }
        updateData.workingHours = null;
        updateData.overtimeHours = null;
        updateData.earlyLeaveMinutes = null;
        updateData.breakDuration = null;
      }

      const updated = await this.prisma.attendance.update({
        where: { id },
        data: updateData,
        include: {
          employee: {
            select: {
              employeeId: true,
              employeeName: true,
            },
          },
        },
      });

      // Apply sandwich rule if status changed to absent
      if (body.status !== undefined) {
        await this.applySandwichRule(
          existing.employeeId,
          existing.date,
          body.status,
          ctx,
        );
      }

      // Send automatic HRMS notice if updated record brings employee to 3+ lates in the month
      if (this.isLateRecord(updated.status, updated.lateMinutes)) {
        await this.checkAndSendLateArrivalNotice(
          existing.employeeId,
          existing.date,
        );
      }

      await this.activityLogs.log({
        userId: ctx.userId,
        action: 'update',
        module: 'attendances',
        entity: 'Attendance',
        entityId: updated.id,
        description: `Updated attendance record for ${updated.employee.employeeName}`,
        oldValues: JSON.stringify(existing),
        newValues: JSON.stringify(updateData),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
      });

      return {
        status: true,
        message: 'Attendance updated successfully',
        data: updated,
      };
    } catch (error: any) {
      runInBackground(
        'Update Attendance (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'update',
          module: 'attendances',
          entity: 'Attendance',
          description: 'Failed to update attendance record',
          errorMessage: error?.message,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return {
        status: false,
        message: error?.message || 'Failed to update attendance record',
      };
    }
  }

  async delete(
    id: string,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const existing = await this.prisma.attendance.findUnique({
        where: { id },
        include: {
          employee: {
            select: {
              employeeId: true,
              employeeName: true,
            },
          },
        },
      });

      if (!existing) {
        return { status: false, message: 'Attendance not found' };
      }

      await this.prisma.attendance.delete({ where: { id } });

      const response = {
        status: true,
        message: 'Attendance deleted successfully',
      };
      runInBackground(
        'Delete Attendance',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'attendances',
          entity: 'Attendance',
          entityId: id,
          description: `Deleted attendance record for ${existing.employee.employeeName} on ${existing.date.toISOString().split('T')[0]}`,
          oldValues: JSON.stringify(existing),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );

      return response;
    } catch (error: any) {
      runInBackground(
        'Delete Attendance (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'attendances',
          entity: 'Attendance',
          description: 'Failed to delete attendance record',
          errorMessage: error?.message,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return {
        status: false,
        message: error?.message || 'Failed to delete attendance record',
      };
    }
  }

  /**
   * Bulk upload attendance from CSV or XLSX file
   * Expected format: ID (or EmployeeID), DATE (or Date), CLOCK_IN (or CheckIn), CLOCK_OUT (or CheckOut), Status, Location, Notes
   */
  async bulkUploadFromCSV(
    filePath: string,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const fs = await import('fs');
      const path = await import('path');

      // Check if file exists
      if (!fs.existsSync(filePath)) {
        throw new Error('File not found');
      }

      // Detect file type from extension
      const fileExtension = path.extname(filePath).toLowerCase();
      let records: Array<Record<string, string>>;

      if (fileExtension === '.xlsx' || fileExtension === '.xls') {
        // Parse Excel file
        try {
          const XLSX = await import('xlsx');

          // Read file buffer
          const fileBuffer = fs.readFileSync(filePath);

          // Parse workbook from buffer
          const workbook = XLSX.read(fileBuffer, { type: 'buffer' });

          // Get first sheet
          const sheetName = workbook.SheetNames[0];
          if (!sheetName) {
            throw new Error('Excel file has no sheets');
          }

          const worksheet = workbook.Sheets[sheetName];

          // Convert to array of arrays (first row is headers)
          const excelData = XLSX.utils.sheet_to_json(worksheet, {
            header: 1,
            defval: '', // Default value for empty cells
            raw: false, // Convert all values to strings
          }) as any[][];

          // Validate we got data
          if (!excelData || excelData.length === 0) {
            throw new Error('Excel file is empty');
          }

          // Convert array of arrays to array of objects (first row is headers)
          const headers = excelData[0] as string[];
          if (!headers || headers.length === 0) {
            throw new Error('Excel file has no header row');
          }

          records = excelData
            .slice(1)
            .map((row: any[]) => {
              const obj: Record<string, string> = {};
              headers.forEach((header, index) => {
                // Include all columns - extra columns like "Total No Of Employees" will be ignored when processing
                if (header && String(header).trim().length > 0) {
                  obj[String(header).trim()] = row[index]
                    ? String(row[index]).trim()
                    : '';
                }
              });
              return obj;
            })
            .filter((row: Record<string, string>) => {
              // Filter out completely empty rows
              const hasData = Object.values(row).some(
                (val) => val && String(val).trim().length > 0,
              );
              if (!hasData) return false;

              // Check for required fields (ID and DATE) - case insensitive
              const rowKeys = Object.keys(row).map((k) =>
                k.toLowerCase().trim(),
              );
              const hasId =
                rowKeys.some((k) =>
                  ['id', 'employeeid', 'employee_id', 'employee id'].includes(
                    k,
                  ),
                ) &&
                Object.entries(row).some(([key, val]) => {
                  const lowerKey = key.toLowerCase().trim();
                  return (
                    ['id', 'employeeid', 'employee_id', 'employee id'].includes(
                      lowerKey,
                    ) &&
                    val &&
                    String(val).trim().length > 0
                  );
                });
              const hasDate =
                rowKeys.includes('date') &&
                Object.entries(row).some(([key, val]) => {
                  return (
                    key.toLowerCase().trim() === 'date' &&
                    val &&
                    String(val).trim().length > 0
                  );
                });

              return hasId && hasDate;
            });
        } catch (error: any) {
          throw new Error(`Failed to parse Excel file: ${error.message}`);
        }
      } else {
        // Parse CSV file
        const { parse } = await import('csv-parse/sync');

        // Read file and validate it's a text file
        let fileContent: string;
        try {
          fileContent = fs.readFileSync(filePath, 'utf-8');
        } catch (error: any) {
          throw new Error(
            'Invalid file format. The file appears to be corrupted or not a valid CSV file.',
          );
        }

        // Validate file content is not empty
        if (!fileContent || fileContent.trim().length === 0) {
          throw new Error('The CSV file is empty');
        }

        // Try to parse CSV with better error handling
        try {
          // First, parse without columns to get raw data and handle inconsistent column counts
          const rawData = parse(fileContent, {
            skip_empty_lines: true,
            trim: true,
            bom: true,
            relax_quotes: true,
            relax_column_count: true, // Allow inconsistent column counts
            cast: false,
          }) as any[][];

          if (!rawData || rawData.length === 0) {
            throw new Error('CSV file has no data');
          }

          // First row contains headers
          const headers = rawData[0].map((h: any) => String(h || '').trim());
          if (headers.length === 0) {
            throw new Error('CSV file has no headers');
          }

          // Convert to array of objects, handling rows with fewer columns
          const parsedRecords: Array<Record<string, string>> = [];
          for (let i = 1; i < rawData.length; i++) {
            const row = rawData[i];
            // Skip completely empty rows
            if (
              !row ||
              row.length === 0 ||
              !row.some((cell: any) => cell && String(cell).trim().length > 0)
            ) {
              continue;
            }

            const obj: Record<string, string> = {};
            // Map row values to headers, handling cases where row has fewer columns
            headers.forEach((header, index) => {
              if (header && header.trim().length > 0) {
                obj[header] = row[index] ? String(row[index]).trim() : '';
              }
            });
            parsedRecords.push(obj);
          }

          // Filter records to only include those with required fields
          // Extra columns like "Total No Of Employees" are automatically ignored
          records = parsedRecords
            .filter((row: Record<string, string>) => {
              // Filter out completely empty rows
              const hasData = Object.values(row).some(
                (val) => val && String(val).trim().length > 0,
              );
              if (!hasData) return false;

              // Check for required fields (ID and DATE) - case insensitive
              const rowKeys = Object.keys(row).map((k) =>
                k.toLowerCase().trim(),
              );
              const hasId =
                rowKeys.some((k) =>
                  ['id', 'employeeid', 'employee_id', 'employee id'].includes(
                    k,
                  ),
                ) &&
                Object.entries(row).some(([key, val]) => {
                  const lowerKey = key.toLowerCase().trim();
                  return (
                    ['id', 'employeeid', 'employee_id', 'employee id'].includes(
                      lowerKey,
                    ) &&
                    val &&
                    String(val).trim().length > 0
                  );
                });
              const hasDate =
                rowKeys.includes('date') &&
                Object.entries(row).some(([key, val]) => {
                  return (
                    key.toLowerCase().trim() === 'date' &&
                    val &&
                    String(val).trim().length > 0
                  );
                });

              return hasId && hasDate;
            })
            .map((row: Record<string, string>) => {
              // Create a clean record - extra columns are automatically ignored when we access specific fields
              const cleanRow: Record<string, string> = {};
              Object.keys(row).forEach((key) => {
                if (row[key] !== undefined && row[key] !== null) {
                  cleanRow[key] = String(row[key]).trim();
                }
              });
              return cleanRow;
            });
        } catch (parseError: any) {
          throw new Error(`Invalid CSV format: ${parseError.message}`);
        }
      }

      // Validate we got records
      if (!records || records.length === 0) {
        throw new Error(
          'No valid records found in file. Please check the file format.',
        );
      }

      const results: any[] = [];
      const errors: Array<{ row: Record<string, string>; error: string }> = [];

      // Preload all employees and active holidays (avoid N+1 queries in loop)
      const [allEmps, activeHolidays] = await Promise.all([
        this.prisma.employee.findMany({
          select: { id: true, employeeId: true, joiningDate: true },
        }),
        this.prisma.holiday.findMany({
          where: { status: 'active' },
        }),
      ]);
      const employeeByCodeMap = new Map(
        allEmps.map((e) => [String(e.employeeId), e]),
      );

      for (const record of records) {
        try {
          // Find employee by employeeId - support multiple column name formats
          const employeeIdValue =
            record.ID ||
            record.id ||
            record.EmployeeID ||
            record.employeeId ||
            record['Employee ID'] ||
            record['ID'];

          const employee = employeeByCodeMap.get(String(employeeIdValue));

          if (!employee) {
            errors.push({
              row: record,
              error: `Employee not found: ${employeeIdValue}`,
            });
            continue;
          }

          // Parse date - support multiple column name formats
          const dateValue = record.DATE || record.Date || record.date;
          const date = parseAttendanceDate(dateValue);
          if (!date) {
            errors.push({
              row: record,
              error: `Invalid date format: ${dateValue}`,
            });
            continue;
          }
          const targetDateStr = date.toISOString().split('T')[0];

          // Joining date guard
          if (employee.joiningDate) {
            const jd = new Date(employee.joiningDate);
            const joiningDateStr = `${jd.getUTCFullYear()}-${String(jd.getUTCMonth() + 1).padStart(2, '0')}-${String(jd.getUTCDate()).padStart(2, '0')}`;
            if (targetDateStr < joiningDateStr) {
              errors.push({
                row: record,
                error: `Date ${dateValue} is before employee joining date`,
              });
              continue;
            }
          }

          // Parse check-in and check-out times - support multiple column name formats and AM/PM + business TZ
          const checkInValue =
            record.CLOCK_IN ||
            record.clock_in ||
            record.ClockIn ||
            record.CheckIn ||
            record.checkIn ||
            record['Check In'] ||
            record['CLOCK_IN'] ||
            record['Clock In'];
          const parsedCheckIn = parseAttendanceTimeOrDateTime(
            checkInValue,
            date,
            this.getAppTimezone(),
          );
          const checkIn = parsedCheckIn?.date ?? undefined;

          const checkOutValue =
            record.CLOCK_OUT ||
            record.clock_out ||
            record.ClockOut ||
            record.CheckOut ||
            record.checkOut ||
            record['Check Out'] ||
            record['CLOCK_OUT'] ||
            record['Clock Out'];
          const parsedCheckOut = parseAttendanceTimeOrDateTime(
            checkOutValue,
            date,
            this.getAppTimezone(),
          );
          const checkOut =
            resolvePostMidnightCheckOut(
              checkIn,
              parsedCheckOut?.date ?? undefined,
              this.getAppTimezone(),
            ) ?? undefined;
          // Check if this date is a public holiday (matched by UTC month-day)
          const holiday = this.findHolidayForUtcDate(activeHolidays, date);

          // Check for date-based policy assignment first
          const dateStart = new Date(date);
          dateStart.setHours(0, 0, 0, 0);
          const dateEnd = new Date(date);
          dateEnd.setHours(23, 59, 59, 999);

          const policyAssignment =
            await this.prisma.workingHoursPolicyAssignment.findFirst({
              where: {
                employeeId: employee.id,
                startDate: { lte: dateEnd },
                endDate: { gte: dateStart },
              },
              orderBy: { createdAt: 'desc' },
            });

          // Get employee's default working hours policy
          const employeeWithPolicy = await this.prisma.employee.findUnique({
            where: { id: employee.id },
            select: { workingHoursPolicyId: true },
          });

          // Use assigned policy if exists, otherwise use default
          let policy: any = null;

          if (policyAssignment?.workingHoursPolicyId) {
            policy = await this.prisma.workingHoursPolicy.findUnique({
              where: { id: policyAssignment.workingHoursPolicyId },
            });
          }

          if (!policy && employeeWithPolicy?.workingHoursPolicyId) {
            policy = await this.prisma.workingHoursPolicy.findUnique({
              where: { id: employeeWithPolicy.workingHoursPolicyId },
            });
          }

          let isWeeklyOff = date.getUTCDay() === 0 || date.getUTCDay() === 6;
          if (policy) {
            const dayNames = [
              'sunday',
              'monday',
              'tuesday',
              'wednesday',
              'thursday',
              'friday',
              'saturday',
            ];
            const dayName = dayNames[date.getUTCDay()];
            const dayConfig = this.getDayOverrideConfig(policy, dayName);
            if (dayConfig) {
              isWeeklyOff =
                dayConfig.enabled === false || dayConfig.dayType === 'off';
            }
          }

          // Determine status: if it's holiday/weekly off with attendance, mark as overtime/present-on-holiday
          let status = record.Status || record.status || 'present';
          const isOnHolidayOrOff = !!holiday || isWeeklyOff;

          // Calculate working hours if check-in and check-out exist
          let workingHours: Decimal | null = null;
          let overtimeHours: Decimal | null = null;
          let lateMinutes: number | null = null;
          let earlyLeaveMinutes: number | null = null;
          let breakDuration: number | null = null;

          if (checkIn && checkOut) {
            const calculated = await this.calculateOvertime(
              employee.id,
              date,
              checkIn,
              checkOut,
            );
            workingHours = calculated.workingHours;
            lateMinutes = calculated.lateMinutes;
            earlyLeaveMinutes = calculated.earlyLeaveMinutes;
            breakDuration = calculated.breakDuration;

            // If on holiday/weekly off, count all working hours as overtime only if gazzetedOvertimeRate is configured
            if (isOnHolidayOrOff) {
              overtimeHours =
                policy?.gazzetedOvertimeRate &&
                  Number(policy.gazzetedOvertimeRate) > 0
                  ? workingHours
                  : new Decimal(0);
              status = 'present'; // They worked on their off day
            } else {
              overtimeHours = calculated.overtimeHours;
              if (
                calculated.isHalfDayArrival &&
                (status === 'present' || status === 'late')
              ) {
                status = 'half-day';
              }
            }
          } else if (checkIn && !isOnHolidayOrOff && policy) {
            const evaluated = this.evaluateCheckInPolicy(policy, date, checkIn);
            lateMinutes = evaluated.lateMinutes;
            if (
              evaluated.isHalfDayArrival &&
              (status === 'present' || status === 'late')
            ) {
              status = 'half-day';
            }
          }

          // Upsert: update if exists, create if not
          const upserted = await this.prisma.attendance.upsert({
            where: {
              employeeId_date: {
                employeeId: employee.id,
                date: date,
              },
            },
            update: {
              checkIn: checkIn,
              checkOut: checkOut,
              status: status,
              isRemote:
                record.IsRemote === 'true' ||
                record.isRemote === 'true' ||
                false,
              location: record.Location || record.location || null,
              latitude:
                record.Latitude || record.latitude
                  ? new Decimal(parseFloat(record.Latitude || record.latitude))
                  : null,
              longitude:
                record.Longitude || record.longitude
                  ? new Decimal(
                    parseFloat(record.Longitude || record.longitude),
                  )
                  : null,
              workingHours: workingHours,
              overtimeHours: overtimeHours,
              lateMinutes: lateMinutes,
              earlyLeaveMinutes: earlyLeaveMinutes,
              breakDuration: breakDuration,
              notes: record.Notes || record.notes || null,
              updatedAt: new Date(),
            },
            create: {
              employeeId: employee.id,
              date: date,
              checkIn: checkIn,
              checkOut: checkOut,
              status: status,
              isRemote:
                record.IsRemote === 'true' ||
                record.isRemote === 'true' ||
                false,
              location: record.Location || record.location || null,
              latitude:
                record.Latitude || record.latitude
                  ? new Decimal(parseFloat(record.Latitude || record.latitude))
                  : null,
              longitude:
                record.Longitude || record.longitude
                  ? new Decimal(
                    parseFloat(record.Longitude || record.longitude),
                  )
                  : null,
              workingHours: workingHours,
              overtimeHours: overtimeHours,
              lateMinutes: lateMinutes,
              earlyLeaveMinutes: earlyLeaveMinutes,
              breakDuration: breakDuration,
              notes: record.Notes || record.notes || null,
              createdById: ctx.userId,
            },
            include: {
              employee: {
                select: {
                  employeeId: true,
                  employeeName: true,
                },
              },
            },
          });

          results.push(upserted);
        } catch (error: any) {
          errors.push({ row: record, error: error.message });
        }
      }

      // Send automatic 3-late-arrival notices for affected employee+months
      const lateCheckKeys = new Set<string>();
      for (const att of results) {
        if (this.isLateRecord(att.status, att.lateMinutes)) {
          const d = new Date(att.date);
          const key = `${att.employeeId}|${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
          if (!lateCheckKeys.has(key)) {
            lateCheckKeys.add(key);
            await this.checkAndSendLateArrivalNotice(att.employeeId, d);
          }
        }
      }

      runInBackground(
        'Bulk Upload Attendance',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'bulk_upload',
          module: 'attendances',
          entity: 'Attendance',
          description: `Bulk uploaded ${results.length} attendance records from CSV`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: errors.length === 0 ? 'success' : 'failure',
        }),
      );

      return {
        status: errors.length === 0,
        data: results,
        errors: errors.length > 0 ? errors : undefined,
        message:
          errors.length > 0
            ? `${results.length} records imported, ${errors.length} failed`
            : `${results.length} records imported successfully`,
      };
    } catch (error: any) {
      runInBackground(
        'Bulk Upload Attendance (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'bulk_upload',
          module: 'attendances',
          entity: 'Attendance',
          description: 'Failed to bulk upload attendance records',
          errorMessage: error?.message,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return {
        status: false,
        message: error?.message || 'Failed to process CSV file',
      };
    }
  }

  /**
   * Get attendance progress summary for employees
   * Calculates comprehensive attendance statistics for the given date range
   */
  async getProgressSummary(filters?: {
    employeeId?: string;
    departmentId?: string;
    subDepartmentId?: string;
    dateFrom?: Date;
    dateTo?: Date;
  }) {
    try {
      // Build employee filter
      const employeeWhere: any = {};
      if (filters?.employeeId) {
        // Handle multiple employee IDs (comma-separated)
        const employeeIds = filters.employeeId
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
        if (employeeIds.length === 1) {
          employeeWhere.id = employeeIds[0];
        } else if (employeeIds.length > 1) {
          employeeWhere.id = { in: employeeIds };
        }
      }
      if (filters?.departmentId)
        employeeWhere.departmentId = filters.departmentId;
      if (filters?.subDepartmentId)
        employeeWhere.subDepartmentId = filters.subDepartmentId;

      // Get employees (Tenant data only)
      const rawEmployees = await this.prisma.employee.findMany({
        where: employeeWhere,
      });

      // Fetch Master Data
      const deptIds = [
        ...new Set(rawEmployees.map((e) => e.departmentId).filter(Boolean)),
      ] as string[];
      const subDeptIds = [
        ...new Set(rawEmployees.map((e) => e.subDepartmentId).filter(Boolean)),
      ] as string[];
      const desgIds = [
        ...new Set(rawEmployees.map((e) => e.designationId).filter(Boolean)),
      ] as string[];
      const policyIds = [
        ...new Set(
          rawEmployees.map((e) => e.workingHoursPolicyId).filter(Boolean),
        ),
      ] as string[];

      const [departments, subDepartments, designations, policies] =
        await Promise.all([
          this.prisma.department.findMany({
            where: { id: { in: deptIds } },
            select: { id: true, name: true },
          }),
          this.prisma.subDepartment.findMany({
            where: { id: { in: subDeptIds } },
            select: { id: true, name: true },
          }),
          this.prisma.designation.findMany({
            where: { id: { in: desgIds } },
            select: { id: true, name: true },
          }),
          this.prisma.workingHoursPolicy.findMany({
            where: { id: { in: policyIds } },
          }),
        ]);

      const deptMap = new Map(departments.map((d) => [d.id, d]));
      const subDeptMap = new Map(subDepartments.map((d) => [d.id, d]));
      const desgMap = new Map(designations.map((d) => [d.id, d]));
      const policyMap = new Map(policies.map((p) => [p.id, p]));

      const employees = rawEmployees.map((e) => ({
        ...e,
        department: e.departmentId ? deptMap.get(e.departmentId) : null,
        subDepartment: e.subDepartmentId
          ? subDeptMap.get(e.subDepartmentId)
          : null,
        designation: e.designationId ? desgMap.get(e.designationId) : null,
        workingHoursPolicy: e.workingHoursPolicyId
          ? policyMap.get(e.workingHoursPolicyId)
          : null,
      }));

      // Get holidays for the date range
      const dateFrom =
        filters?.dateFrom ||
        new Date(new Date().getFullYear(), new Date().getMonth(), 1);
      const dateTo = filters?.dateTo || new Date();

      // Normalize dates to start of day
      const startDate = new Date(dateFrom);
      startDate.setHours(0, 0, 0, 0);
      const endDate = new Date(dateTo);
      endDate.setHours(23, 59, 59, 999);

      // Get all holidays (they're stored normalized to year 2000, so we check if they fall in the month/day range)
      const allHolidays = await this.prisma.holiday.findMany({
        where: { status: 'active' },
      });

      // Helper to check if a date is a holiday
      const isHoliday = (date: Date): boolean => {
        const month = date.getMonth() + 1;
        const day = date.getDate();
        return allHolidays.some((holiday) => {
          const holidayFrom = new Date(holiday.dateFrom);
          const holidayTo = new Date(holiday.dateTo);
          const holidayMonthFrom = holidayFrom.getMonth() + 1;
          const holidayDayFrom = holidayFrom.getDate();
          const holidayMonthTo = holidayTo.getMonth() + 1;
          const holidayDayTo = holidayTo.getDate();

          // Check if date falls within holiday range
          if (holidayMonthFrom === holidayMonthTo) {
            return (
              month === holidayMonthFrom &&
              day >= holidayDayFrom &&
              day <= holidayDayTo
            );
          } else {
            // Holiday spans across months
            return (
              (month === holidayMonthFrom && day >= holidayDayFrom) ||
              (month === holidayMonthTo && day <= holidayDayTo)
            );
          }
        });
      };

      // Helper to check if a date is a weekend
      const isWeekend = (date: Date): boolean => {
        const day = date.getDay();
        return day === 0 || day === 6; // Sunday or Saturday
      };

      // Helper to calculate scheduled hours per day based on working hours policy
      const getScheduledHoursPerDay = (policy: any): number => {
        if (!policy) return 8; // Default 8 hours
        const start = policy.startWorkingHours || '09:00';
        const end = policy.endWorkingHours || '17:00';
        const [startHour, startMin] = start.split(':').map(Number);
        const [endHour, endMin] = end.split(':').map(Number);
        const startTime = startHour + startMin / 60;
        const endTime = endHour + endMin / 60;
        let hours = endTime - startTime;
        // Subtract break time if configured
        if (policy.startBreakTime && policy.endBreakTime) {
          const [breakStartHour, breakStartMin] = policy.startBreakTime
            .split(':')
            .map(Number);
          const [breakEndHour, breakEndMin] = policy.endBreakTime
            .split(':')
            .map(Number);
          const breakStart = breakStartHour + breakStartMin / 60;
          const breakEnd = breakEndHour + breakEndMin / 60;
          hours -= breakEnd - breakStart;
        }
        return Math.max(0, hours);
      };

      // Helper to format hours as "Xh" or "Xh Ym"
      const formatHours = (hours: number): string => {
        if (hours === 0) return '0h';
        const wholeHours = Math.floor(hours);
        const minutes = Math.round((hours - wholeHours) * 60);
        if (minutes === 0) return `${wholeHours}h`;
        return `${wholeHours}h ${minutes}m`;
      };

      const results: Array<{
        id: string;
        employeeId: string;
        employeeName: string;
        department: string;
        departmentName?: string;
        subDepartment?: string;
        subDepartmentName?: string;
        designation?: string;
        designationName?: string;
        days: number;
        scheduleDays: number;
        offDays: number;
        present: number;
        presentOnHoliday: number;
        leaves: number;
        absents: number;
        late: number;
        halfDay: number;
        shortDays: number;
        scheduleTime: string;
        actualWorkedTime: string;
        breakTime: string;
        absentTime: string;
        overtimeBeforeTime: string;
        overtimeAfterTime: string;
        shortExcessTime: string;
      }> = [];

      // Get all attendance records for all employees in the date range in a single query
      const allAttendances = await this.prisma.attendance.findMany({
        where: {
          employeeId: { in: employees.map((e) => e.id) },
          date: {
            gte: startDate,
            lte: endDate,
          },
        },
        orderBy: { date: 'asc' },
      });

      // Group attendances by employeeId Map for O(1) retrieval
      const attendanceByEmployeeMap = new Map<string, typeof allAttendances>();
      allAttendances.forEach((att) => {
        if (!attendanceByEmployeeMap.has(att.employeeId)) {
          attendanceByEmployeeMap.set(att.employeeId, []);
        }
        attendanceByEmployeeMap.get(att.employeeId)!.push(att);
      });

      // Get approved leave applications for all employees in the date range in a single query
      const allLeaveApplications = await this.prisma.leaveApplication.findMany({
        where: {
          employeeId: { in: employees.map((e) => e.id) },
          status: 'approved',
          fromDate: { lte: endDate },
          toDate: { gte: startDate },
        },
      });

      // Group leave applications by employeeId Map for O(1) retrieval
      const leavesByEmployeeMap = new Map<
        string,
        typeof allLeaveApplications
      >();
      allLeaveApplications.forEach((leave) => {
        if (!leavesByEmployeeMap.has(leave.employeeId)) {
          leavesByEmployeeMap.set(leave.employeeId, []);
        }
        leavesByEmployeeMap.get(leave.employeeId)!.push(leave);
      });

      for (const employee of employees) {
        // Retrieve employee attendances and leave applications from in-memory maps (eliminating N+1 database hits)
        const attendances = attendanceByEmployeeMap.get(employee.id) || [];
        const leaveApplications = leavesByEmployeeMap.get(employee.id) || [];

        // Create a map of leave applications by date
        const leaveMap = new Map<string, (typeof leaveApplications)[0]>();
        leaveApplications.forEach((leave) => {
          const leaveStart = new Date(leave.fromDate);
          leaveStart.setHours(0, 0, 0, 0);
          const leaveEnd = new Date(leave.toDate);
          leaveEnd.setHours(23, 59, 59, 999);
          const currentLeaveDate = new Date(leaveStart);
          while (currentLeaveDate <= leaveEnd) {
            const dateKey = currentLeaveDate.toISOString().split('T')[0];
            if (currentLeaveDate >= startDate && currentLeaveDate <= endDate) {
              leaveMap.set(dateKey, leave);
            }
            currentLeaveDate.setDate(currentLeaveDate.getDate() + 1);
          }
        });

        // Calculate date range statistics
        // Normalize both to start of day for accurate day counting
        const startMidnight = new Date(startDate);
        startMidnight.setHours(0, 0, 0, 0);
        const endMidnight = new Date(endDate);
        endMidnight.setHours(0, 0, 0, 0);
        const totalDays =
          Math.round(
            (endMidnight.getTime() - startMidnight.getTime()) /
            (1000 * 60 * 60 * 24),
          ) + 1;
        let scheduleDays = 0;
        let offDays = 0;
        let present = 0;
        let presentOnHoliday = 0;
        let leaves = 0;
        let absents = 0;
        let late = 0;
        let halfDay = 0;
        let shortDays = 0;
        let totalScheduleTime = 0;
        let totalActualWorkedTime = 0;
        let totalBreakTime = 0;
        let totalOvertimeAfter = 0;

        // Create a map of attendance by date for quick lookup
        // Normalize date to YYYY-MM-DD format for comparison
        const attendanceMap = new Map<string, (typeof attendances)[0]>();
        attendances.forEach((att) => {
          const attDate = new Date(att.date);
          attDate.setHours(0, 0, 0, 0);
          const dateKey = attDate.toISOString().split('T')[0];
          attendanceMap.set(dateKey, att);
        });

        // Iterate through each day in the range
        const currentDate = new Date(startDate);
        while (currentDate <= endDate) {
          const dateKey = currentDate.toISOString().split('T')[0];
          const attendance = attendanceMap.get(dateKey);
          const leaveApplication = leaveMap.get(dateKey);
          const isHolidayDate = isHoliday(currentDate);
          const isWeekendDate = isWeekend(currentDate);

          // Check if this is a scheduled working day (not weekend and not holiday)
          if (!isWeekendDate && !isHolidayDate) {
            scheduleDays++;
            const scheduledHours = getScheduledHoursPerDay(
              employee.workingHoursPolicy,
            );
            totalScheduleTime += scheduledHours;

            // Check for approved leave application FIRST
            // This ensures we count the leave even if they are marked Present
            let isApprovedLeave = false;
            const isPresentOnLeave =
              attendance &&
              (attendance.status === 'present' ||
                attendance.status === 'late' ||
                attendance.status === 'half-day' ||
                attendance.status === 'short-day');

            if (leaveApplication) {
              leaves++;
              isApprovedLeave = true;

              // Only deduct from schedule if they actully took the leave (i.e., were not present)
              if (!isPresentOnLeave) {
                totalScheduleTime -= scheduledHours;
                scheduleDays--; // Don't count leave days as scheduled
              }
            }

            if (attendance) {
              // Handle different attendance statuses according to schema
              const timeZone = this.getAppTimezone();
              const isMissingCheckout = isEffectiveMissingCheckout(
                attendance,
                new Date(),
                timeZone,
              );
              const status = isMissingCheckout
                ? 'missing-checkout'
                : attendance.status.toLowerCase();

              if (status === 'present') {
                present++;
                // Count late if has lateMinutes > 0
                if (attendance.lateMinutes && attendance.lateMinutes > 0) {
                  late++;
                }
              } else if (status === 'late') {
                present++; // Late is still considered present
                late++;
              } else if (
                status === 'absent' ||
                status === 'missing-checkout' ||
                status === 'missing checkout'
              ) {
                if (!isApprovedLeave) {
                  absents++;
                }
              } else if (status === 'half-day' || status === 'halfday') {
                halfDay++;
                present++; // Half day is partially present
                // Count late if applicable
                if (attendance.lateMinutes && attendance.lateMinutes > 0) {
                  late++;
                }
              } else if (status === 'short-day' || status === 'shortday') {
                shortDays++;
                present++; // Short day is still present
                // Count late if applicable
                if (attendance.lateMinutes && attendance.lateMinutes > 0) {
                  late++;
                }
              } else if (status === 'on-leave' || status === 'onleave') {
                // Only count if not already counted as approved leave
                if (!isApprovedLeave) {
                  leaves++;
                  // Adjust scheduled time for leave days
                  totalScheduleTime -= scheduledHours;
                  scheduleDays--; // Don't count leave days as scheduled
                }
              } else if (status === 'holiday') {
                // Holiday status - treat as off day but check if present
                offDays++;
                if (attendance.checkIn || attendance.checkOut) {
                  presentOnHoliday++;
                }

                // Revert the schedule addition at the top if it turns out to be a holiday status
                // But wait, if it was !isHolidayDate, how can status be holiday?
                // Edge case: Master list says it's workday, but attendance says holiday (override?)
                // For now, let's treat it consistent with logic above: remove from schedule
                scheduleDays--;
                totalScheduleTime -= scheduledHours;
                currentDate.setDate(currentDate.getDate() + 1);
                continue;
              }

              // Sum working hours (only if checkIn and checkOut exist AND not absent / missing-checkout)
              // We explicitly ignore working hours for 'absent' status to prevent calculation errors
              if (
                attendance.workingHours &&
                status !== 'absent' &&
                status !== 'missing-checkout' &&
                status !== 'missing checkout'
              ) {
                totalActualWorkedTime += Number(attendance.workingHours);
              }

              // Sum break time
              if (attendance.breakDuration) {
                totalBreakTime += attendance.breakDuration / 60; // Convert minutes to hours
              }

              // Sum overtime
              if (attendance.overtimeHours) {
                totalOvertimeAfter += Number(attendance.overtimeHours);
              }
            } else {
              // No attendance record - check if absent (unless on leave)
              if (!isApprovedLeave) {
                absents++;
              }
            }
          } else {
            // Weekend or holiday
            offDays++;

            // Check if present on holiday (holidays can have attendance if employee worked)
            if (isHolidayDate && attendance) {
              if (
                attendance.status === 'present' ||
                attendance.checkIn ||
                attendance.checkOut
              ) {
                presentOnHoliday++;
              }
            }
          }

          // Move to next day
          currentDate.setDate(currentDate.getDate() + 1);
        }

        // Calculate absent time (absent days * scheduled hours per day)
        const scheduledHoursPerDay = getScheduledHoursPerDay(
          employee.workingHoursPolicy,
        );
        const absentTime = absents * scheduledHoursPerDay;

        // Calculate short/excess time (difference between scheduled and actual)
        const shortExcessTime = totalScheduleTime - totalActualWorkedTime;

        results.push({
          id: employee.id,
          employeeId: employee.employeeId,
          employeeName: employee.employeeName,
          department: employee.departmentId,
          departmentName: employee.department?.name,
          subDepartment: employee.subDepartmentId ?? undefined,
          subDepartmentName: employee.subDepartment?.name,
          designation: employee.designationId ?? undefined,
          designationName: employee.designation?.name,
          days: totalDays,
          scheduleDays,
          offDays,
          present,
          presentOnHoliday,
          leaves,
          absents,
          late,
          halfDay,
          shortDays,
          scheduleTime: formatHours(totalScheduleTime),
          actualWorkedTime: formatHours(totalActualWorkedTime),
          breakTime: formatHours(totalBreakTime),
          absentTime: formatHours(absentTime),
          overtimeBeforeTime: '0h', // Not currently tracked separately
          overtimeAfterTime: formatHours(totalOvertimeAfter),
          shortExcessTime: formatHours(shortExcessTime),
        });
      }

      return { status: true, data: results };
    } catch (error: any) {
      return {
        status: false,
        message: error?.message || 'Failed to get attendance progress summary',
      };
    }
  }

  /**
   * Apply sandwich rules to all Friday-Monday absent pairs
   * This is a utility method to retroactively fix missing sandwich absences
   */
  async applySandwichRulesToAll(params: {
    dateFrom?: Date;
    dateTo?: Date;
    employeeId?: string;
    userId?: string;
    ipAddress?: string;
    userAgent?: string;
  }) {
    try {
      const { dateFrom, dateTo, employeeId, userId, ipAddress, userAgent } =
        params;

      // Build where clause for finding Friday absences
      const whereClause: any = {
        status: 'absent',
      };

      if (employeeId) {
        whereClause.employeeId = employeeId;
      }

      if (dateFrom || dateTo) {
        whereClause.date = {};
        if (dateFrom) whereClause.date.gte = dateFrom;
        if (dateTo) whereClause.date.lte = dateTo;
      }

      // Find all Friday absences
      const fridayAbsences = await this.prisma.attendance.findMany({
        where: whereClause,
      });

      let appliedCount = 0;
      let skippedCount = 0;

      for (const friday of fridayAbsences) {
        const dayOfWeek = friday.date.getDay();

        // Only process Fridays
        if (dayOfWeek !== 5) continue;

        // Check if Monday is also absent
        const monday = new Date(friday.date);
        monday.setDate(monday.getDate() + 3);
        monday.setHours(0, 0, 0, 0);

        const mondayAttendance = await this.prisma.attendance.findUnique({
          where: {
            employeeId_date: {
              employeeId: friday.employeeId,
              date: monday,
            },
          },
        });

        if (!mondayAttendance || mondayAttendance.status !== 'absent') {
          skippedCount++;
          continue;
        }

        // Check for approved leaves
        const hasApprovedLeave = await this.hasApprovedLeaveOnDates(
          friday.employeeId,
          friday.date,
          monday,
        );

        if (hasApprovedLeave) {
          skippedCount++;
          continue;
        }

        // Apply sandwich rule
        await this.markWeekendAsAbsent(friday.employeeId, friday.date, {
          userId,
          ipAddress,
          userAgent,
        });

        appliedCount++;
      }

      return {
        status: true,
        message: `Sandwich rules applied successfully`,
        data: {
          appliedCount,
          skippedCount,
          totalProcessed: fridayAbsences.length,
        },
      };
    } catch (error: any) {
      return {
        status: false,
        message: error?.message || 'Failed to apply sandwich rules',
      };
    }
  }

  /**
   * Format Date to 12-hour hh:mm AM/PM string
   */
  private formatTime12Hour(date: Date): string {
    const totalHours = date.getHours();
    const period = totalHours >= 12 ? 'PM' : 'AM';
    const hours12 = (totalHours % 12 || 12).toString().padStart(2, '0');
    const minutes = date.getMinutes().toString().padStart(2, '0');
    return `${hours12}:${minutes} ${period}`;
  }

  /**
   * Get monthly summary of attendance for a specific employee
   * Grouped by months with present days, absent days, late arrivals, and detailed records
   */
  async getMonthlySummary(filters: {
    employeeId: string;
    dateFrom?: Date;
    dateTo?: Date;
    currentTime?: string;
  }) {
    try {
      const { employeeId } = filters;
      if (!employeeId) {
        return { status: false, message: 'employeeId is required' };
      }

      // Find employee
      const employee = await this.prisma.employee.findUnique({
        where: { id: employeeId },
      });

      if (!employee) {
        return { status: false, message: 'Employee not found' };
      }

      // Setup dates
      const dateFrom =
        filters.dateFrom || new Date(new Date().getFullYear(), 0, 1); // default to Jan 1st of current year
      const dateTo = filters.dateTo || new Date();

      const startDate = new Date(dateFrom);
      startDate.setHours(0, 0, 0, 0);
      const endDate = new Date(dateTo);
      endDate.setHours(23, 59, 59, 999);

      // Get holidays
      const allHolidays = await this.prisma.holiday.findMany({
        where: { status: 'active' },
      });

      const isHoliday = (date: Date): boolean => {
        const month = date.getMonth() + 1;
        const day = date.getDate();
        return allHolidays.some((holiday) => {
          const holidayFrom = new Date(holiday.dateFrom);
          const holidayTo = new Date(holiday.dateTo);
          const holidayMonthFrom = holidayFrom.getMonth() + 1;
          const holidayDayFrom = holidayFrom.getDate();
          const holidayMonthTo = holidayTo.getMonth() + 1;
          const holidayDayTo = holidayTo.getDate();

          if (holidayMonthFrom === holidayMonthTo) {
            return (
              month === holidayMonthFrom &&
              day >= holidayDayFrom &&
              day <= holidayDayTo
            );
          } else {
            return (
              (month === holidayMonthFrom && day >= holidayDayFrom) ||
              (month === holidayMonthTo && day <= holidayDayTo)
            );
          }
        });
      };

      const isWeekend = (date: Date): boolean => {
        const day = date.getDay();
        return day === 0 || day === 6;
      };

      const timeZone = this.getAppTimezone();
      const { now: effectiveNow, date: effectiveTodayDate } =
        this.resolveTemporaryAttendanceDateAndTime(
          undefined,
          filters.currentTime,
        );
      const previousSessionDate = new Date(effectiveTodayDate);
      previousSessionDate.setUTCDate(previousSessionDate.getUTCDate() - 1);

      // Get employee's attendance and leaves (efficient batch fetch)
      const [attendances, leaveApplications, recentSessionRecords] =
        await Promise.all([
          this.prisma.attendance.findMany({
            where: {
              employeeId: employee.id,
              date: {
                gte: startDate,
                lte: endDate,
              },
            },
            orderBy: { date: 'asc' },
          }),
          this.prisma.leaveApplication.findMany({
            where: {
              employeeId: employee.id,
              status: 'approved',
              fromDate: { lte: endDate },
              toDate: { gte: startDate },
            },
          }),
          this.prisma.attendance.findMany({
            where: {
              employeeId: employee.id,
              date: {
                in: [effectiveTodayDate, previousSessionDate],
              },
            },
          }),
        ]);

      // Map leave applications by date
      const leaveMap = new Map<string, (typeof leaveApplications)[0]>();
      leaveApplications.forEach((leave) => {
        const leaveStart = new Date(leave.fromDate);
        leaveStart.setHours(0, 0, 0, 0);
        const leaveEnd = new Date(leave.toDate);
        leaveEnd.setHours(23, 59, 59, 999);
        const currentLeaveDate = new Date(leaveStart);
        while (currentLeaveDate <= leaveEnd) {
          const dateKey = currentLeaveDate.toISOString().split('T')[0];
          if (currentLeaveDate >= startDate && currentLeaveDate <= endDate) {
            leaveMap.set(dateKey, leave);
          }
          currentLeaveDate.setDate(currentLeaveDate.getDate() + 1);
        }
      });

      // Map attendances by date
      const attendanceMap = new Map<string, (typeof attendances)[0]>();
      attendances.forEach((att) => {
        const attDate = new Date(att.date);
        attDate.setHours(0, 0, 0, 0);
        const dateKey = attDate.toISOString().split('T')[0];
        attendanceMap.set(dateKey, att);
      });

      // Group monthly buckets
      const monthlyDataMap = new Map<
        string,
        {
          monthKey: string;
          monthName: string;
          presentDays: number;
          absentDays: number;
          lateArrivals: number;
          records: Array<{
            date: string;
            status: string;
            isCheckedIn: boolean;
            checkIn: Date | null;
            checkInTime: string | null;
            checkOut: Date | null;
            lateMinutes: number | null;
            workingHours: string | null;
            isHoliday: boolean;
            isWeekend: boolean;
          }>;
        }
      >();

      const currentDate = new Date(startDate);
      while (currentDate <= endDate) {
        const year = currentDate.getFullYear();
        const monthNum = currentDate.getMonth(); // 0-11
        const monthKey = `${year}-${String(monthNum + 1).padStart(2, '0')}`;
        const monthName = currentDate.toLocaleString('default', {
          month: 'long',
          year: 'numeric',
        });

        if (!monthlyDataMap.has(monthKey)) {
          monthlyDataMap.set(monthKey, {
            monthKey,
            monthName,
            presentDays: 0,
            absentDays: 0,
            lateArrivals: 0,
            records: [],
          });
        }

        const monthBucket = monthlyDataMap.get(monthKey)!;
        const dateKey = currentDate.toISOString().split('T')[0];
        const attendance = attendanceMap.get(dateKey);
        const leaveApplication = leaveMap.get(dateKey);
        const isHolidayDate = isHoliday(currentDate);
        const isWeekendDate = isWeekend(currentDate);

        let finalStatus = 'Absent';
        let checkInVal: Date | null = null;
        let checkOutVal: Date | null = null;
        let lateMinVal: number | null = null;
        let workHoursVal: string | null = null;

        if (attendance) {
          checkInVal = attendance.checkIn;
          checkOutVal = attendance.checkOut;
          lateMinVal = attendance.lateMinutes;
          workHoursVal = attendance.workingHours
            ? String(attendance.workingHours)
            : null;
          const statusLower = attendance.status.toLowerCase();
          const isMissingCheckout = isEffectiveMissingCheckout(
            attendance,
            effectiveNow,
            timeZone,
          );

          if (isMissingCheckout) {
            finalStatus = 'missing-checkout';
            monthBucket.absentDays++;
          } else if (
            statusLower === 'present' ||
            statusLower === 'late' ||
            statusLower === 'half-day' ||
            statusLower === 'halfday' ||
            statusLower === 'short-day' ||
            statusLower === 'shortday'
          ) {
            finalStatus = attendance.status;
            monthBucket.presentDays++;
            if (attendance.lateMinutes && attendance.lateMinutes > 0) {
              monthBucket.lateArrivals++;
            }
          } else if (statusLower === 'absent') {
            if (leaveApplication) {
              finalStatus = 'On Leave';
            } else {
              finalStatus = 'Absent';
              monthBucket.absentDays++;
            }
          } else if (statusLower === 'on-leave' || statusLower === 'onleave') {
            finalStatus = 'On Leave';
          } else if (statusLower === 'holiday') {
            finalStatus = 'Holiday';
            if (attendance.checkIn || attendance.checkOut) {
              monthBucket.presentDays++; // Worked on holiday
            }
          }
        } else {
          if (leaveApplication) {
            finalStatus = 'On Leave';
          } else if (isHolidayDate) {
            finalStatus = 'Holiday';
          } else if (isWeekendDate) {
            finalStatus = 'Weekend';
          } else {
            finalStatus = 'Absent';
            monthBucket.absentDays++;
          }
        }

        const isCheckedIn = Boolean(checkInVal);
        const checkInTimeVal = checkInVal
          ? this.formatTime12HourInTimezone(new Date(checkInVal), timeZone)
          : null;

        monthBucket.records.push({
          date: dateKey,
          status: finalStatus,
          isCheckedIn,
          checkIn: checkInVal,
          checkInTime: checkInTimeVal,
          checkOut: checkOutVal,
          lateMinutes: lateMinVal,
          workingHours: workHoursVal,
          isHoliday: isHolidayDate,
          isWeekend: isWeekendDate,
        });

        currentDate.setDate(currentDate.getDate() + 1);
      }

      const data = Array.from(monthlyDataMap.values()).sort((a, b) =>
        a.monthKey.localeCompare(b.monthKey),
      );

      const todayDateStr = effectiveTodayDate.toISOString().split('T')[0];
      const yesterdayDateStr = previousSessionDate.toISOString().split('T')[0];
      const findSessionRecord = (targetDateStr: string) =>
        (recentSessionRecords || []).find(
          (rec) =>
            new Date(rec.date).toISOString().split('T')[0] === targetDateStr,
        );

      const todaySession = findSessionRecord(todayDateStr);
      const yesterdaySession = findSessionRecord(yesterdayDateStr);

      let activeSessionRecord: typeof todaySession | undefined;
      let activeSessionDateStr = todayDateStr;
      let isPostMidnightCarryover = false;

      if (todaySession?.checkIn) {
        activeSessionRecord = todaySession;
      } else if (
        isWithinPostMidnightCheckoutWindow(effectiveNow, timeZone) &&
        this.canAttachPostMidnightCheckOut(
          yesterdaySession,
          effectiveNow,
          timeZone,
        )
      ) {
        activeSessionRecord = yesterdaySession;
        activeSessionDateStr = yesterdayDateStr;
        isPostMidnightCarryover = true;
      }

      const currentStatus = activeSessionRecord?.checkIn
        ? {
            isCheckedIn: true,
            canCheckOut: true,
            isPostMidnightCarryover,
            attendanceDate: activeSessionDateStr,
            checkIn: activeSessionRecord.checkIn,
            checkInTime: this.formatTime12HourInTimezone(
              new Date(activeSessionRecord.checkIn),
              timeZone,
            ),
            checkOut: activeSessionRecord.checkOut || null,
            checkOutTime: activeSessionRecord.checkOut
              ? this.formatTime12HourInTimezone(
                  new Date(activeSessionRecord.checkOut),
                  timeZone,
                )
              : null,
          }
        : {
            isCheckedIn: false,
            canCheckOut: false,
            isPostMidnightCarryover: false,
            attendanceDate: todayDateStr,
            checkIn: null,
            checkInTime: null,
            checkOut: null,
            checkOutTime: null,
          };

      return { status: true, data, currentStatus };
    } catch (error: any) {
      return {
        status: false,
        message: error?.message || 'Failed to get monthly attendance summary',
      };
    }
  }

  private async resolveEmployeeForUser(user: {
    userId?: string;
    id?: string;
    employeeId?: string;
  }) {
    const userId = user?.userId || user?.id;
    const orClauses: any[] = [];
    if (userId) orClauses.push({ userId });
    if (user?.employeeId) {
      orClauses.push({ employeeId: user.employeeId });
      orClauses.push({ id: user.employeeId });
    }
    if (orClauses.length === 0) return null;

    return this.prisma.employee.findFirst({
      where: { OR: orClauses },
      select: {
        id: true,
        userId: true,
        employeeId: true,
        employeeName: true,
      },
    });
  }

  /**
   * Mobile API 1: Fetch warning letters for the currently authenticated employee
   */
  async getMyWarnings(
    user: { userId?: string; id?: string; employeeId?: string },
    filters?: { unreadOnly?: boolean; yearMonth?: string },
  ) {
    try {
      const userId = user?.userId || user?.id;
      const employee = await this.resolveEmployeeForUser(user);

      if (!employee && !userId) {
        return { status: false, message: 'User context not found' };
      }

      const baseWhere: any = employee
        ? { employeeId: employee.id }
        : { userId };

      if (filters?.yearMonth) {
        baseWhere.yearMonth = filters.yearMonth;
      }

      const where: any = { ...baseWhere };
      if (filters?.unreadOnly) {
        where.isRead = false;
      }

      const [warnings, unreadCount] = await Promise.all([
        this.prisma.attendanceWarning.findMany({
          where,
          orderBy: { issuedAt: 'desc' },
        }),
        this.prisma.attendanceWarning.count({
          where: { ...baseWhere, isRead: false },
        }),
      ]);

      const latestUnread =
        warnings.find((w) => !w.isRead) ||
        (filters?.unreadOnly
          ? null
          : await this.prisma.attendanceWarning.findFirst({
            where: { ...baseWhere, isRead: false },
            orderBy: { issuedAt: 'desc' },
          }));

      return {
        status: true,
        data: {
          warnings,
          unreadCount,
          latestUnread: latestUnread || null,
        },
      };
    } catch (error: any) {
      return {
        status: false,
        message: error?.message || 'Failed to fetch warning messages',
      };
    }
  }

  /**
   * Mobile API 2: Mark a warning letter as read / acknowledged by the employee
   */
  async markWarningAsRead(
    warningId: string,
    user: { userId?: string; id?: string; employeeId?: string },
  ) {
    try {
      const userId = user?.userId || user?.id;
      const employee = await this.resolveEmployeeForUser(user);

      const warning = await this.prisma.attendanceWarning.findUnique({
        where: { id: warningId },
      });

      if (!warning) {
        return { status: false, message: 'Warning letter not found' };
      }

      const ownsWarning =
        (employee && warning.employeeId === employee.id) ||
        (userId && warning.userId === userId);

      if (!ownsWarning) {
        return {
          status: false,
          message: 'You are not authorized to acknowledge this warning letter',
        };
      }

      const updated = warning.isRead
        ? warning
        : await this.prisma.attendanceWarning.update({
          where: { id: warning.id },
          data: {
            isRead: true,
            readAt: new Date(),
            readByUserId: userId || null,
          },
        });

      if (userId) {
        if (
          warning.notificationId &&
          typeof this.notifications.markRead === 'function'
        ) {
          await this.notifications
            .markRead(userId, warning.notificationId)
            .catch(() => undefined);
        }
        if (typeof this.notifications.markRelatedAsRead === 'function') {
          await this.notifications
            .markRelatedAsRead(userId, {
              entityType: 'AttendanceWarning',
              entityId: warning.id,
            })
            .catch(() => undefined);
        }
      }

      return {
        status: true,
        message: 'Warning letter acknowledged successfully',
        data: updated,
      };
    } catch (error: any) {
      return {
        status: false,
        message: error?.message || 'Failed to mark warning letter as read',
      };
    }
  }

  /**
   * HR Web Report API: List all issued late-arrival warning letters with employee & read status
   */
  async getWarningsReport(filters?: {
    employeeId?: string;
    departmentId?: string;
    subDepartmentId?: string;
    yearMonth?: string;
    dateFrom?: Date;
    dateTo?: Date;
    status?: 'all' | 'read' | 'unread';
  }) {
    try {
      const employeeIdsFilter = filters?.employeeId
        ? filters.employeeId
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
        : [];

      const employeeWhere: any = {};
      if (employeeIdsFilter.length > 0) {
        employeeWhere.OR = [
          { id: { in: employeeIdsFilter } },
          { employeeId: { in: employeeIdsFilter } },
        ];
      }
      if (filters?.departmentId && filters.departmentId !== 'all') {
        employeeWhere.departmentId = filters.departmentId;
      }
      if (filters?.subDepartmentId && filters.subDepartmentId !== 'all') {
        employeeWhere.subDepartmentId = filters.subDepartmentId;
      }

      const where: any = {};
      if (Object.keys(employeeWhere).length > 0) {
        where.employee = employeeWhere;
      }
      if (filters?.yearMonth) {
        where.yearMonth = filters.yearMonth;
      }
      if (filters?.dateFrom || filters?.dateTo) {
        where.issuedAt = {};
        if (filters.dateFrom) {
          const from = new Date(filters.dateFrom);
          from.setUTCHours(0, 0, 0, 0);
          where.issuedAt.gte = from;
        }
        if (filters.dateTo) {
          const to = new Date(filters.dateTo);
          to.setUTCHours(23, 59, 59, 999);
          where.issuedAt.lte = to;
        }
      }
      if (filters?.status === 'read') {
        where.isRead = true;
      } else if (filters?.status === 'unread') {
        where.isRead = false;
      }

      const warnings = await this.prisma.attendanceWarning.findMany({
        where,
        orderBy: { issuedAt: 'desc' },
        include: {
          employee: {
            select: {
              id: true,
              employeeId: true,
              employeeName: true,
              departmentId: true,
              subDepartmentId: true,
              designationId: true,
              contactNumber: true,
              officialEmail: true,
              department: { select: { id: true, name: true } },
              subDepartment: { select: { id: true, name: true } },
              designation: { select: { id: true, name: true } },
            },
          },
        },
      });

      const data = warnings.map((w) => ({
        id: w.id,
        employeeUuid: w.employeeId,
        employeeId: w.employee?.employeeId || '-',
        employeeName: w.employee?.employeeName || '-',
        departmentId: w.employee?.departmentId || null,
        departmentName: w.employee?.department?.name || '-',
        subDepartmentId: w.employee?.subDepartmentId || null,
        subDepartmentName: w.employee?.subDepartment?.name || '-',
        designationName: w.employee?.designation?.name || '-',
        contactNumber: w.employee?.contactNumber || null,
        officialEmail: w.employee?.officialEmail || null,
        yearMonth: w.yearMonth,
        warningType: w.warningType,
        lateCount: w.lateCount,
        lateDates: Array.isArray(w.lateDates) ? w.lateDates : [],
        title: w.title,
        message: w.message,
        isRead: w.isRead,
        readAt: w.readAt,
        pushSent: w.pushSent,
        pushSentAt: w.pushSentAt,
        pushError: w.pushError,
        issuedAt: w.issuedAt,
      }));

      const summary = {
        total: data.length,
        read: data.filter((d) => d.isRead).length,
        unread: data.filter((d) => !d.isRead).length,
        pushSent: data.filter((d) => d.pushSent).length,
      };

      return { status: true, data, summary };
    } catch (error: any) {
      return {
        status: false,
        message: error?.message || 'Failed to generate warning letters report',
      };
    }
  }

  private resolveJourneyDateRange(filters?: {
    dateFrom?: Date | string;
    dateTo?: Date | string;
    yearMonth?: string;
  }): { dateFrom: Date; dateTo: Date; dateFromStr: string; dateToStr: string } {
    const parseYmdUtc = (input: Date | string): Date | null => {
      if (input instanceof Date) {
        if (Number.isNaN(input.getTime())) return null;
        return new Date(
          Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()),
        );
      }
      const trimmed = String(input).trim();
      const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
      if (ymdMatch) {
        return new Date(
          Date.UTC(
            Number(ymdMatch[1]),
            Number(ymdMatch[2]) - 1,
            Number(ymdMatch[3]),
          ),
        );
      }
      const parsed = new Date(trimmed);
      if (Number.isNaN(parsed.getTime())) return null;
      return new Date(
        Date.UTC(
          parsed.getUTCFullYear(),
          parsed.getUTCMonth(),
          parsed.getUTCDate(),
        ),
      );
    };

    const toYmd = (d: Date) =>
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

    if (filters?.yearMonth && /^\d{4}-\d{2}$/.test(filters.yearMonth.trim())) {
      const [y, m] = filters.yearMonth.trim().split('-').map(Number);
      const from = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0));
      const to = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
      return {
        dateFrom: from,
        dateTo: to,
        dateFromStr: toYmd(from),
        dateToStr: toYmd(to),
      };
    }

    const parsedFrom = filters?.dateFrom ? parseYmdUtc(filters.dateFrom) : null;
    const parsedTo = filters?.dateTo ? parseYmdUtc(filters.dateTo) : null;

    if (parsedFrom && parsedTo) {
      parsedFrom.setUTCHours(0, 0, 0, 0);
      parsedTo.setUTCHours(23, 59, 59, 999);
      return {
        dateFrom: parsedFrom,
        dateTo: parsedTo,
        dateFromStr: toYmd(parsedFrom),
        dateToStr: toYmd(parsedTo),
      };
    }

    const todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: this.getAppTimezone(),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const [curYear, curMonth] = todayStr.split('-').map(Number);
    const defaultFrom =
      parsedFrom || new Date(Date.UTC(curYear, curMonth - 1, 1, 0, 0, 0, 0));
    const defaultTo =
      parsedTo || new Date(Date.UTC(curYear, curMonth, 0, 23, 59, 59, 999));
    defaultFrom.setUTCHours(0, 0, 0, 0);
    defaultTo.setUTCHours(23, 59, 59, 999);

    return {
      dateFrom: defaultFrom,
      dateTo: defaultTo,
      dateFromStr: toYmd(defaultFrom),
      dateToStr: toYmd(defaultTo),
    };
  }

  private getHrPortalBaseUrl(): string {
    if (process.env.HR_PORTAL_URL) {
      return process.env.HR_PORTAL_URL.replace(/\/+$/, '');
    }
    if (process.env.BASE_DOMAIN) {
      return `https://hr.${process.env.BASE_DOMAIN.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
    }
    const frontendUrls = (process.env.FRONTEND_URL || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const hrUrl = frontendUrls.find((u) => /\/\/hr\./i.test(u));
    if (hrUrl) return hrUrl.replace(/\/+$/, '');
    return 'http://hr.localtest.me:3002';
  }

  private formatJourneyDateLabel(date: Date): string {
    const months = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];
    const dd = String(date.getUTCDate()).padStart(2, '0');
    const mmm = months[date.getUTCMonth()] || '';
    const yyyy = date.getUTCFullYear();
    return `${dd}-${mmm}-${yyyy}`;
  }

  private formatJourneyTime(value: Date | string | null | undefined): string {
    if (!value) return '-';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '-';
    return new Intl.DateTimeFormat('en-US', {
      timeZone: this.getAppTimezone(),
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(d);
  }

  /**
   * Employee Journey Report / Daily Attendance Report (HR / Web & PDF shared builder)
   */
  async getEmployeeJourneyReport(filters?: {
    employeeId?: string;
    departmentId?: string;
    subDepartmentId?: string;
    allEmployees?: boolean;
    dateFrom?: Date | string;
    dateTo?: Date | string;
    yearMonth?: string;
    status?: string;
  }) {
    try {
      const range = this.resolveJourneyDateRange(filters);
      const listRes = await this.list({
        employeeId: filters?.employeeId,
        departmentId: filters?.departmentId,
        subDepartmentId: filters?.subDepartmentId,
        allEmployees: filters?.allEmployees,
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
        status: filters?.status,
      });

      if (!listRes.status) {
        return listRes;
      }

      const rawRecords = [...(listRes.data || [])].sort((a: any, b: any) => {
        const nameCmp = (a.employee?.employeeName || '').localeCompare(
          b.employee?.employeeName || '',
        );
        if (nameCmp !== 0) return nameCmp;
        const codeCmp = (a.employee?.employeeId || '').localeCompare(
          b.employee?.employeeId || '',
        );
        if (codeCmp !== 0) return codeCmp;
        return new Date(a.date).getTime() - new Date(b.date).getTime();
      });

      const records = rawRecords.map((r: any, idx: number) => {
        const d = new Date(r.date);
        const dateKey =
          r.dateKey ||
          `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        const dayOfWeek =
          r.dayOfWeek ||
          [
            'Sunday',
            'Monday',
            'Tuesday',
            'Wednesday',
            'Thursday',
            'Friday',
            'Saturday',
          ][d.getUTCDay()];
        const lateMinutes = Number(r.lateMinutes ?? 0);
        const earlyCheckoutMinutes = Number(r.earlyLeaveMinutes ?? 0);
        const overtimeMinutes = Number(
          r.overtimeMinutes ??
          (r.overtimeHours != null
            ? Math.round(Number(r.overtimeHours) * 60)
            : 0),
        );
        const workingMinutes =
          r.workingMinutes != null
            ? Number(r.workingMinutes)
            : r.workingHours != null
              ? Math.round(Number(r.workingHours) * 60)
              : null;
        const workingHoursFormatted =
          r.workingHoursFormatted ||
          (workingMinutes != null
            ? `${Math.floor(workingMinutes / 60)}:${String(workingMinutes % 60).padStart(2, '0')}`
            : '-');

        return {
          serialNo: idx + 1,
          id: r.id || null,
          employeeUuid: r.employee?.id || r.employeeId,
          employeeId: r.employee?.employeeId || '-',
          employeeName: r.employee?.employeeName || 'Unknown Employee',
          departmentName: r.employee?.departmentName || '-',
          subDepartmentName: r.employee?.subDepartmentName || null,
          date: dateKey,
          dateFormatted: this.formatJourneyDateLabel(d),
          day: dayOfWeek,
          checkIn: r.checkIn || null,
          checkInFormatted: this.formatJourneyTime(r.checkIn),
          checkOut: r.checkOut || null,
          checkOutFormatted: this.formatJourneyTime(r.checkOut),
          workingHours:
            r.workingHours != null ? Number(r.workingHours) : null,
          workingMinutes,
          workingHoursFormatted,
          lateMinutes,
          checkInStatus: r.checkInStatus || r.status || '-',
          earlyCheckoutMinutes,
          overtimeMinutes,
          warningLetterIssued: Boolean(r.warningLetterIssued),
          warningLetterAcknowledged: Boolean(r.warningLetterAcknowledged),
          warningLetterId: r.warningLetterId || null,
          warningLetterReadAt: r.warningLetterReadAt || null,
          warningLetterStatus: r.warningLetterStatus || 'Not Issued (Confirm)',
          remarks: r.remarks ?? '',
          notes: r.notes || null,
          status: r.status,
          isHoliday: Boolean(r.isHoliday),
          holidayName: r.holidayName || null,
          isWeeklyOff: Boolean(r.isWeeklyOff),
        };
      });

      const summary = {
        totalDays: records.length,
        employeeCount: new Set(records.map((r) => r.employeeUuid)).size,
        present: records.filter((r) =>
          ['present', 'late', 'half-day', 'halfday'].includes(
            (r.status || '').toLowerCase(),
          ),
        ).length,
        absent: records.filter(
          (r) => (r.status || '').toLowerCase() === 'absent',
        ).length,
        lateDays: records.filter(
          (r) => r.lateMinutes > 0 || r.checkInStatus === 'Late',
        ).length,
        earlyCheckouts: records.filter((r) => r.earlyCheckoutMinutes > 0)
          .length,
        leaves: records.filter((r) =>
          ['leave', 'on-leave'].includes((r.status || '').toLowerCase()),
        ).length,
        holidays: records.filter(
          (r) => (r.status || '').toLowerCase() === 'holiday',
        ).length,
        weeklyOffs: records.filter((r) =>
          ['weekly-off', 'weekend'].includes((r.status || '').toLowerCase()),
        ).length,
        warningLettersIssued: records.filter((r) => r.warningLetterIssued)
          .length,
        totalWorkingMinutes: records.reduce(
          (acc, r) => acc + (r.workingMinutes || 0),
          0,
        ),
        totalOvertimeMinutes: records.reduce(
          (acc, r) => acc + (r.overtimeMinutes || 0),
          0,
        ),
      };

      return {
        status: true,
        data: {
          dateFrom: range.dateFromStr,
          dateTo: range.dateToStr,
          dateFromFormatted: this.formatJourneyDateLabel(range.dateFrom),
          dateToFormatted: this.formatJourneyDateLabel(range.dateTo),
          summary,
          records,
        },
      };
    } catch (error: any) {
      return {
        status: false,
        message:
          error?.message || 'Failed to generate employee journey report',
      };
    }
  }

  /**
   * Mobile App / Self-Service API: Employee Journey Report for current user,
   * returning report data plus PDF download path and HRMS Web Portal redirect URL.
   */
  async getMyEmployeeJourneyReport(
    user: { userId?: string; id?: string; employeeId?: string },
    filters?: {
      dateFrom?: Date | string;
      dateTo?: Date | string;
      yearMonth?: string;
    },
  ) {
    try {
      const employee = await this.resolveEmployeeForUser(user);
      if (!employee) {
        return {
          status: false,
          message: 'Employee profile not linked to current user',
        };
      }

      const range = this.resolveJourneyDateRange(filters);
      const reportRes = await this.getEmployeeJourneyReport({
        employeeId: employee.id,
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
      });

      if (!reportRes.status || !(reportRes as any).data) {
        return reportRes;
      }

      const data = (reportRes as any).data;
      const hrBase = this.getHrPortalBaseUrl();
      const portalParams = new URLSearchParams({
        employeeId: employee.id,
        fromDate: range.dateFromStr,
        toDate: range.dateToStr,
      });
      const pdfParams = new URLSearchParams({
        dateFrom: range.dateFromStr,
        dateTo: range.dateToStr,
      });

      return {
        status: true,
        data: {
          employee: {
            id: employee.id,
            employeeId: employee.employeeId,
            employeeName: employee.employeeName,
          },
          ...data,
          actions: {
            pdfDownloadPath: `/api/attendances/journey/my/pdf?${pdfParams.toString()}`,
            webPortalUrl: `${hrBase}/hr/attendance/view?${portalParams.toString()}`,
          },
        },
      };
    } catch (error: any) {
      return {
        status: false,
        message:
          error?.message || 'Failed to fetch employee journey report',
      };
    }
  }
}
