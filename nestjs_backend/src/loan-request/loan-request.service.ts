import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PrismaMasterService } from '../database/prisma-master.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { NotificationsService } from '../notifications/notifications.service';
import { runInBackground } from '../common/utils/run-in-background.util';
import {
  ApproveLoanRequestDto,
  CancelLoanRequestDto,
  CreateLoanRequestDto,
  CreateMyLoanRequestDto,
  DisburseLoanDto,
  ReassignLoanStepDto,
  UpdateLoanRequestDto,
} from './dto/create-loan-request.dto';
import {
  MAX_LOAN_INSTALLMENTS,
  MAX_LOAN_SALARY_MULTIPLIER,
  MIN_REMARKS_LENGTH,
  buildTimeline,
  canCancelLoan,
  canEditLoan,
  computeLoanProgress,
  defaultRepaymentStartPeriod,
  deriveWorkflowStatus,
  diffAdjustments,
  getCurrentStep,
  getEffectiveSteps,
  isProbationCompleted,
  round2,
  validateAdjustmentValues,
  validateLoanPolicy,
} from './loan-request.workflow';

export interface LoanRequestCtx {
  userId?: string;
  isAdmin?: boolean;
  ipAddress?: string;
  userAgent?: string;
}

@Injectable()
export class LoanRequestService {
  constructor(
    private prisma: PrismaService,
    private prismaMaster: PrismaMasterService,
    private activityLogs: ActivityLogsService,
    private notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------------------
  // Private helpers: actors, salary, eligibility, confirmed payroll periods
  // ---------------------------------------------------------------------------

  private isAdminUser(user?: any): boolean {
    const roleName = (user?.roleName || '').toLowerCase();
    return (
      ['admin', 'super admin', 'super_admin'].includes(roleName) ||
      (Array.isArray(user?.permissions) && user.permissions.includes('*'))
    );
  }

  private async getUserInfo(userId: string): Promise<{
    id: string;
    name: string;
    roleId: string | null;
    roleName: string;
  }> {
    const user = await this.prismaMaster.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        roleId: true,
        role: { select: { name: true } },
      },
    });
    const name =
      `${user?.firstName || ''} ${user?.lastName || ''}`.trim() ||
      user?.email ||
      'Unknown';
    return {
      id: userId,
      name,
      roleId: user?.roleId || null,
      roleName: user?.role?.name || 'Employee',
    };
  }

  private async getEmployeeByUserId(userId: string) {
    return this.prisma.employee.findFirst({
      where: { userId },
      include: {
        employmentStatus: { select: { status: true } },
        department: { select: { id: true, name: true } },
        subDepartment: { select: { id: true, name: true } },
        increments: {
          where: { status: 'active' },
          orderBy: [{ promotionDate: 'desc' }, { createdAt: 'desc' }],
          take: 1,
          select: { salary: true },
        },
      },
    });
  }

  private async getEmployeeWithPolicyContext(employeeId: string) {
    return this.prisma.employee.findUnique({
      where: { id: employeeId },
      include: {
        employmentStatus: { select: { status: true } },
        department: { select: { id: true, name: true } },
        subDepartment: { select: { id: true, name: true } },
        increments: {
          where: { status: 'active' },
          orderBy: [{ promotionDate: 'desc' }, { createdAt: 'desc' }],
          take: 1,
          select: { salary: true },
        },
      },
    });
  }

  private resolveEffectiveSalary(employee: any): number {
    const incSalary = employee?.increments?.[0]?.salary;
    const raw = incSalary ?? employee?.employeeSalary ?? 0;
    return Number(raw) || 0;
  }

  private async getConfirmedEmployeePayrollPeriodsMap(
    employeeIds: string[],
  ): Promise<Map<string, Set<string>>> {
    const result = new Map<string, Set<string>>();
    if (employeeIds.length === 0) return result;

    const details = await this.prisma.payrollDetail.findMany({
      where: {
        employeeId: { in: employeeIds },
        loanDeduction: { gt: 0 },
        payroll: { status: 'confirmed' },
      },
      select: {
        employeeId: true,
        payroll: { select: { year: true, month: true } },
      },
    });

    for (const d of details) {
      if (!d.payroll) continue;
      const period = `${String(d.payroll.year)}-${String(Number(d.payroll.month)).padStart(2, '0')}`;
      let set = result.get(d.employeeId);
      if (!set) {
        set = new Set<string>();
        result.set(d.employeeId, set);
      }
      set.add(period);
    }

    return result;
  }

  async getEmployeeEligibility(employee: any) {
    const salary = this.resolveEffectiveSalary(employee);
    const maxLoanAmount = round2(salary * MAX_LOAN_SALARY_MULTIPLIER);
    const probationCompleted = isProbationCompleted({
      employmentStatusName: employee?.employmentStatus?.status,
      probationExpiryDate: employee?.probationExpiryDate,
    });

    const existingLoans = await this.prisma.loanRequest.findMany({
      where: {
        employeeId: employee.id,
        status: { in: ['pending', 'approved', 'disbursed'] },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        approvalSteps: { orderBy: { level: 'asc' } },
      },
    });

    const periodsMap = await this.getConfirmedEmployeePayrollPeriodsMap([
      employee.id,
    ]);
    const periods = periodsMap.get(employee.id) || new Set<string>();

    let activeLoan: any = null;
    for (const loan of existingLoans) {
      if (loan.status === 'pending' || loan.status === 'approved') {
        const wf = deriveWorkflowStatus(loan, loan.approvalSteps);
        activeLoan = {
          id: loan.id,
          amount: Number(loan.amount),
          remainingBalance: Number(loan.amount),
          status: loan.status,
          workflowStatus: wf.workflowStatus,
          workflowLabel: wf.workflowLabel,
        };
        break;
      }
      if (loan.status === 'disbursed') {
        const progress = computeLoanProgress({
          amount: Number(loan.amount),
          status: loan.status,
          numberOfInstallments: loan.numberOfInstallments,
          repaymentStartMonthYear: loan.repaymentStartMonthYear,
          confirmedEmployeePayrollPeriods: periods,
        });
        if (!progress.isRepaid) {
          activeLoan = {
            id: loan.id,
            amount: Number(loan.amount),
            paidAmount: progress.paidAmount,
            remainingBalance: progress.remainingBalance,
            status: loan.status,
            workflowStatus: 'completed',
            workflowLabel: 'Active Loan (Repaying)',
          };
          break;
        }
      }
    }

    const reasons: string[] = [];
    if (employee.status !== 'active') {
      reasons.push('Only active employees can apply for a loan.');
    }
    if (!probationCompleted) {
      reasons.push(
        'Loan requests are only allowed after completing your probation period.',
      );
    }
    if (activeLoan) {
      reasons.push(
        `You already have an active or pending loan (Remaining balance: PKR ${activeLoan.remainingBalance.toLocaleString('en-US')}). Only one active loan is allowed at a time.`,
      );
    }
    if (!(salary > 0)) {
      reasons.push('Employee salary is not configured.');
    }

    return {
      eligible: reasons.length === 0,
      reasons,
      salary,
      maxLoanAmount,
      maxInstallments: MAX_LOAN_INSTALLMENTS,
      probationCompleted,
      employmentStatus: employee?.employmentStatus?.status || null,
      probationExpiryDate: employee?.probationExpiryDate || null,
      activeLoan,
    };
  }

  // ---------------------------------------------------------------------------
  // Dynamic Approval Step Builder
  // ---------------------------------------------------------------------------

  private defaultLabelForLevel(level: {
    level: number;
    label?: string | null;
    approverType: string;
    roleName?: string | null;
  }): string {
    if (level.label && level.label.trim()) return level.label.trim();
    if (level.approverType === 'department-head') return 'HOD';
    if (level.approverType === 'sub-department-head') return 'Sub-Department Head';
    if (level.approverType === 'reporting-manager') return 'Reporting Manager';
    if (level.approverType === 'role' && level.roleName) return level.roleName;
    if (level.approverType === 'admin') return 'Admin';
    return `Level ${level.level}`;
  }

  private async resolveApproverForLevel(args: {
    level: {
      level: number;
      label?: string | null;
      approverType: string;
      roleId?: string | null;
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
  }): Promise<{
    approverUserId: string | null;
    approverRoleId: string | null;
    roleName: string | null;
  }> {
    const { level, employee } = args;

    if (level.approverType === 'role') {
      if (!level.roleId) {
        return { approverUserId: null, approverRoleId: null, roleName: null };
      }
      const role = await this.prismaMaster.role.findUnique({
        where: { id: level.roleId },
        select: { id: true, name: true },
      });
      return {
        approverUserId: null,
        approverRoleId: role?.id || null,
        roleName: role?.name || null,
      };
    }

    if (level.approverType === 'admin') {
      const adminRole = await this.prismaMaster.role.findFirst({
        where: {
          name: { in: ['admin', 'Admin', 'super_admin', 'Super Admin'] },
        },
        select: { id: true, name: true },
      });
      return {
        approverUserId: null,
        approverRoleId: adminRole?.id || null,
        roleName: adminRole?.name || 'Admin',
      };
    }

    if (level.approverType === 'reporting-manager') {
      if (!employee.reportingManager) {
        return { approverUserId: null, approverRoleId: null, roleName: null };
      }
      const manager = await this.prisma.employee.findUnique({
        where: { id: employee.reportingManager },
        select: { userId: true },
      });
      return {
        approverUserId: manager?.userId || null,
        approverRoleId: null,
        roleName: null,
      };
    }

    if (level.approverType === 'specific-employee') {
      if (!level.specificEmployeeId) {
        return { approverUserId: null, approverRoleId: null, roleName: null };
      }
      const specific = await this.prisma.employee.findUnique({
        where: { id: level.specificEmployeeId },
        select: { userId: true },
      });
      return {
        approverUserId: specific?.userId || null,
        approverRoleId: null,
        roleName: null,
      };
    }

    if (level.approverType === 'department-head') {
      const departmentId =
        level.departmentHeadMode === 'specific'
          ? level.departmentId
          : employee.departmentId;
      if (!departmentId) {
        return { approverUserId: null, approverRoleId: null, roleName: null };
      }
      const department = await this.prisma.department.findUnique({
        where: { id: departmentId },
        select: { headId: true },
      });
      if (!department?.headId) {
        return { approverUserId: null, approverRoleId: null, roleName: null };
      }
      const head = await this.prisma.employee.findUnique({
        where: { id: department.headId },
        select: { userId: true },
      });
      return {
        approverUserId: head?.userId || null,
        approverRoleId: null,
        roleName: null,
      };
    }

    if (level.approverType === 'sub-department-head') {
      const subDepartmentId =
        level.departmentHeadMode === 'specific'
          ? level.subDepartmentId
          : employee.subDepartmentId;
      if (!subDepartmentId) {
        return { approverUserId: null, approverRoleId: null, roleName: null };
      }
      const subDepartment = await this.prisma.subDepartment.findUnique({
        where: { id: subDepartmentId },
        select: { headId: true },
      });
      if (!subDepartment?.headId) {
        return { approverUserId: null, approverRoleId: null, roleName: null };
      }
      const head = await this.prisma.employee.findUnique({
        where: { id: subDepartment.headId },
        select: { userId: true },
      });
      return {
        approverUserId: head?.userId || null,
        approverRoleId: null,
        roleName: null,
      };
    }

    return { approverUserId: null, approverRoleId: null, roleName: null };
  }

  private async buildStepsForEmployee(args: {
    employee: {
      userId?: string | null;
      departmentId: string;
      subDepartmentId?: string | null;
      reportingManager?: string | null;
    };
    requesterUserId?: string | null;
  }): Promise<{
    autoApproved: boolean;
    steps: Array<{
      level: number;
      label: string;
      approverType: string;
      approverUserId: string | null;
      approverRoleId: string | null;
      canAdjust: boolean;
      status: string;
      remarks?: string | null;
      actedById?: string | null;
      actedByName?: string | null;
      actedAt?: Date | null;
    }>;
    currentLevel: number | null;
  }> {
    const forwarding =
      await this.prisma.requestForwardingConfiguration.findUnique({
        where: { requestType: 'loan' },
        include: { approvalLevels: { orderBy: { level: 'asc' } } },
      });

    if (!forwarding || forwarding.status !== 'active') {
      throw new BadRequestException(
        'Loan approval workflow is not configured. Please contact HR.',
      );
    }

    if (forwarding.approvalFlow === 'auto-approved') {
      return { autoApproved: true, steps: [], currentLevel: null };
    }

    const levels = forwarding.approvalLevels || [];
    if (levels.length === 0) {
      throw new BadRequestException(
        'Loan approval levels are not configured. Please contact HR.',
      );
    }

    const seenUserIds = new Set<string>();
    const employeeUserId = args.employee.userId || null;
    const steps: Array<{
      level: number;
      label: string;
      approverType: string;
      approverUserId: string | null;
      approverRoleId: string | null;
      canAdjust: boolean;
      status: string;
      remarks?: string | null;
      actedById?: string | null;
      actedByName?: string | null;
      actedAt?: Date | null;
    }> = [];

    let assignedPending = false;
    let currentLevel: number | null = null;

    for (const lvl of levels) {
      const resolved = await this.resolveApproverForLevel({
        level: lvl,
        employee: args.employee,
      });

      const label = this.defaultLabelForLevel({
        level: lvl.level,
        label: lvl.label,
        approverType: lvl.approverType,
        roleName: resolved.roleName,
      });

      if (lvl.approverType === 'role' || lvl.approverType === 'admin') {
        if (!resolved.approverRoleId) {
          throw new BadRequestException(
            `Approver role for "${label}" level is not configured. Please contact HR.`,
          );
        }
      } else if (!resolved.approverUserId) {
        throw new BadRequestException(
          `Approver for "${label}" level is not configured for your department. Please contact HR.`,
        );
      }

      // Auto-skip self-approval or duplicate approver on consecutive levels
      const isSelf =
        !!resolved.approverUserId &&
        (resolved.approverUserId === employeeUserId ||
          resolved.approverUserId === args.requesterUserId);
      const isDuplicate =
        !!resolved.approverUserId && seenUserIds.has(resolved.approverUserId);

      if (isSelf || isDuplicate) {
        steps.push({
          level: lvl.level,
          label,
          approverType: lvl.approverType,
          approverUserId: resolved.approverUserId,
          approverRoleId: resolved.approverRoleId,
          canAdjust: Boolean(lvl.canAdjust),
          status: 'skipped',
          remarks: isSelf
            ? 'Auto-skipped (requester is assigned approver)'
            : 'Auto-skipped (already approved at an earlier level)',
          actedAt: new Date(),
        });
        continue;
      }

      if (resolved.approverUserId) {
        seenUserIds.add(resolved.approverUserId);
      }

      const stepStatus = !assignedPending ? 'pending' : 'waiting';
      if (!assignedPending) {
        assignedPending = true;
        currentLevel = lvl.level;
      }

      steps.push({
        level: lvl.level,
        label,
        approverType: lvl.approverType,
        approverUserId: resolved.approverUserId,
        approverRoleId: resolved.approverRoleId,
        canAdjust: Boolean(lvl.canAdjust),
        status: stepStatus,
      });
    }

    const allSkipped =
      steps.length > 0 && steps.every((s) => s.status === 'skipped');

    return {
      autoApproved: allSkipped,
      steps,
      currentLevel,
    };
  }

  // ---------------------------------------------------------------------------
  // Notifications
  // ---------------------------------------------------------------------------

  private async getDisburseUserIds(): Promise<string[]> {
    const users = await this.prismaMaster.user.findMany({
      where: {
        status: 'active',
        OR: [
          {
            role: {
              permissions: {
                some: {
                  permission: { name: 'hr.loan-request.disburse' },
                },
              },
            },
          },
          {
            userPermissions: {
              some: {
                isAllowed: true,
                permission: { name: 'hr.loan-request.disburse' },
              },
            },
          },
        ],
      },
      select: { id: true },
    });
    return users.map((u) => u.id);
  }

  private async getRoleUserIds(roleId: string): Promise<string[]> {
    const users = await this.prismaMaster.user.findMany({
      where: { status: 'active', roleId },
      select: { id: true },
    });
    return users.map((u) => u.id);
  }

  private async resolveStepTargetUserIds(step: {
    approverUserId?: string | null;
    approverRoleId?: string | null;
  }): Promise<string[]> {
    if (step.approverUserId) return [step.approverUserId];
    if (step.approverRoleId) return this.getRoleUserIds(step.approverRoleId);
    return [];
  }

  private async safeNotify(input: {
    userId?: string | null;
    title: string;
    message: string;
    actionType: string;
    loanRequestId: string;
    level?: number;
    priority?: 'low' | 'normal' | 'high' | 'urgent';
  }) {
    if (!input.userId) return;
    try {
      await this.notifications.create({
        userId: input.userId,
        title: input.title,
        message: input.message,
        category: 'loan-request',
        priority: input.priority || 'normal',
        actionType: input.actionType,
        actionPayload: {
          loanRequestId: input.loanRequestId,
          ...(input.level ? { level: input.level } : {}),
        },
        entityType: 'LoanRequest',
        entityId: input.loanRequestId,
        channels: ['inApp', 'push'],
      });
    } catch (error) {
      console.error('Loan request notification failed:', error);
    }
  }

  private async notifyUsers(
    userIds: string[],
    payload: Omit<Parameters<LoanRequestService['safeNotify']>[0], 'userId'>,
  ) {
    const unique = [...new Set(userIds.filter(Boolean))];
    await Promise.all(
      unique.map((userId) => this.safeNotify({ ...payload, userId })),
    );
  }

  // ---------------------------------------------------------------------------
  // Enrichment & Mobile/Web Mapping
  // ---------------------------------------------------------------------------

  private async enrichLoanRequests(records: any[], opts?: { detail?: boolean }) {
    if (records.length === 0) return [];

    const loanTypeIds = [
      ...new Set(records.map((r) => r.loanTypeId).filter(Boolean)),
    ] as string[];
    const deptIds = [
      ...new Set(records.map((r) => r.employee?.departmentId).filter(Boolean)),
    ] as string[];
    const subDeptIds = [
      ...new Set(
        records.map((r) => r.employee?.subDepartmentId).filter(Boolean),
      ),
    ] as string[];
    const employeeIds = [
      ...new Set(records.map((r) => r.employeeId).filter(Boolean)),
    ] as string[];

    const userIds = [
      ...new Set(
        records
          .flatMap((r) => [
            r.approval1,
            r.approval2,
            r.approvedById,
            r.createdById,
            r.updatedById,
            r.disbursedById,
            ...(r.approvalSteps || []).flatMap((s: any) => [
              s.approverUserId,
              s.actedById,
            ]),
          ])
          .filter(Boolean),
      ),
    ] as string[];

    const [
      loanTypes,
      departments,
      subDepartments,
      users,
      confirmedPeriodsMap,
    ] = await Promise.all([
      loanTypeIds.length
        ? this.prisma.loanType.findMany({
            where: { id: { in: loanTypeIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as { id: string; name: string }[]),
      deptIds.length
        ? this.prisma.department.findMany({
            where: { id: { in: deptIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as { id: string; name: string }[]),
      subDeptIds.length
        ? this.prisma.subDepartment.findMany({
            where: { id: { in: subDeptIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as { id: string; name: string }[]),
      userIds.length
        ? this.prismaMaster.user.findMany({
            where: { id: { in: userIds } },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              role: { select: { name: true } },
            },
          })
        : Promise.resolve([] as any[]),
      this.getConfirmedEmployeePayrollPeriodsMap(employeeIds),
    ]);

    const loanTypeMap = new Map(loanTypes.map((t) => [t.id, t]));
    const deptMap = new Map(departments.map((d) => [d.id, d]));
    const subDeptMap = new Map(subDepartments.map((sd) => [sd.id, sd]));
    const userMap = new Map(users.map((u) => [u.id, u]));
    const userNameMap = new Map(
      users.map((u) => [
        u.id,
        `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'User',
      ]),
    );

    return records.map((lr) => {
      const steps = getEffectiveSteps(lr, lr.approvalSteps);
      const actions = lr.actions || [];
      const workflow = deriveWorkflowStatus(lr, steps);
      const currentStep = getCurrentStep(steps);
      const periods = confirmedPeriodsMap.get(lr.employeeId) || new Set<string>();
      const progress = computeLoanProgress({
        amount: Number(lr.amount),
        status: lr.status,
        numberOfInstallments: lr.numberOfInstallments,
        repaymentStartMonthYear: lr.repaymentStartMonthYear,
        confirmedEmployeePayrollPeriods: periods,
      });

      const createdByUser = lr.createdById
        ? userMap.get(lr.createdById) || null
        : null;
      const createdByName = createdByUser
        ? `${createdByUser.firstName || ''} ${createdByUser.lastName || ''}`.trim() ||
          createdByUser.email
        : lr.employee?.employeeName || null;

      const totalInstallments = lr.numberOfInstallments || 1;
      const installmentAmount = round2(Number(lr.amount) / totalInstallments);

      const rejectedStep =
        workflow.workflowStatus === 'rejected'
          ? steps.find((s) => s.status === 'rejected') ||
            steps.find((s) => s.level === lr.rejectedAtLevel)
          : null;

      const enriched: any = {
        ...lr,
        amount: Number(lr.amount),
        requestedAmount:
          lr.requestedAmount != null
            ? Number(lr.requestedAmount)
            : Number(lr.amount),
        installmentAmount,
        workflowStatus: workflow.workflowStatus,
        workflowLabel: workflow.workflowLabel,
        currentStep: currentStep
          ? {
              level: currentStep.level,
              label: currentStep.label,
              approverType: currentStep.approverType,
              approverUserId: currentStep.approverUserId || null,
              approverRoleId: currentStep.approverRoleId || null,
              canAdjust: Boolean(currentStep.canAdjust),
              assignee: currentStep.approverUserId
                ? userNameMap.get(currentStep.approverUserId) || null
                : currentStep.label,
            }
          : null,
        canCancel: canCancelLoan(lr, steps),
        canEdit: canEditLoan(lr, steps),
        rejection:
          workflow.workflowStatus === 'rejected'
            ? {
                level: rejectedStep?.level ?? lr.rejectedAtLevel ?? null,
                label: workflow.workflowLabel,
                by: rejectedStep?.actedByName || null,
                remarks: rejectedStep?.remarks || lr.rejectionReason || null,
                at: rejectedStep?.actedAt || lr.approvedAt || null,
              }
            : null,
        loanType: loanTypeMap.get(lr.loanTypeId) || null,
        employee: lr.employee
          ? {
              ...lr.employee,
              department: deptMap.get(lr.employee.departmentId) || null,
              subDepartment:
                subDeptMap.get(lr.employee.subDepartmentId) || null,
            }
          : null,
        approvedBy: lr.approvedById ? userMap.get(lr.approvedById) || null : null,
        createdBy: createdByUser,
        updatedBy: lr.updatedById ? userMap.get(lr.updatedById) || null : null,
        disbursedBy: lr.disbursedById
          ? userMap.get(lr.disbursedById) || null
          : null,
        paidAmount: progress.paidAmount,
        remainingBalance: progress.remainingBalance,
        paidInstallments: progress.paidInstallments,
        isRepaid: progress.isRepaid,
      };

      if (opts?.detail) {
        enriched.timeline = buildTimeline({
          record: lr,
          steps,
          actions,
          assigneeNameMap: userNameMap,
          createdByName,
          reason: lr.reason,
        });
      } else {
        const last = actions.length ? actions[actions.length - 1] : null;
        enriched.lastAction = last
          ? {
              id: last.id,
              action: last.action,
              level: last.level ?? null,
              actorName: last.actorName,
              actorRole: last.actorRole,
              remarks: last.remarks ?? null,
              at: last.createdAt,
            }
          : null;
      }

      return enriched;
    });
  }

  private paginate<T>(items: T[], page?: number, limit?: number) {
    const p = Math.max(1, Number(page) || 1);
    const l = Math.min(100, Math.max(1, Number(limit) || 20));
    const total = items.length;
    return {
      items: items.slice((p - 1) * l, p * l),
      meta: {
        page: p,
        limit: l,
        total,
        totalPages: Math.ceil(total / l) || 1,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Web Portal List & Get
  // ---------------------------------------------------------------------------

  async list(
    params?: {
      employeeId?: string;
      loanTypeId?: string;
      status?: string;
      approvalStatus?: string;
      workflowStatus?: string;
      requestedDate?: string;
      repaymentStartMonthYear?: string;
    },
    user?: any,
  ) {
    try {
      const where: any = {};
      const isAdmin = this.isAdminUser(user);

      if (!isAdmin && user?.userId) {
        const userId = user.userId;
        const roleId = user.roleId;
        const orConditions: any[] = [
          { createdById: userId },
          { approval1: userId },
          { approval2: userId },
          { approvalSteps: { some: { approverUserId: userId } } },
        ];
        if (user.employeeId) {
          orConditions.push({ employeeId: user.employeeId });
        }
        if (roleId) {
          orConditions.push({ approvalSteps: { some: { approverRoleId: roleId } } });
        }
        where.OR = orConditions;
      }

      if (params?.employeeId && isAdmin) {
        where.employeeId = params.employeeId;
      }
      if (params?.loanTypeId) where.loanTypeId = params.loanTypeId;
      if (params?.status) where.status = params.status;
      if (params?.approvalStatus) where.approvalStatus = params.approvalStatus;
      if (params?.requestedDate) {
        where.requestedDate = new Date(params.requestedDate);
      }
      if (params?.repaymentStartMonthYear) {
        where.repaymentStartMonthYear = params.repaymentStartMonthYear;
      }

      const loanRequests = await this.prisma.loanRequest.findMany({
        where,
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
          approvalSteps: { orderBy: { level: 'asc' } },
          actions: { orderBy: { createdAt: 'asc' } },
        },
        orderBy: { createdAt: 'desc' },
      });

      let data = await this.enrichLoanRequests(loanRequests, { detail: false });

      if (params?.workflowStatus) {
        data = data.filter((d) => d.workflowStatus === params.workflowStatus);
      }

      return { status: true, data };
    } catch (error) {
      console.error('Error listing loan requests:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to list loan requests',
      };
    }
  }

  async get(id: string) {
    try {
      const loanRequest = await this.prisma.loanRequest.findUnique({
        where: { id },
        include: {
          employee: {
            select: {
              id: true,
              employeeId: true,
              employeeName: true,
              departmentId: true,
              subDepartmentId: true,
              employeeSalary: true,
              probationExpiryDate: true,
              employmentStatus: { select: { status: true } },
            },
          },
          approvalSteps: { orderBy: { level: 'asc' } },
          actions: { orderBy: { createdAt: 'asc' } },
        },
      });

      if (!loanRequest) {
        return { status: false, message: 'Loan request not found' };
      }

      const [enriched] = await this.enrichLoanRequests([loanRequest], {
        detail: true,
      });

      return { status: true, data: enriched };
    } catch (error) {
      console.error('Error getting loan request:', error);
      return {
        status: false,
        message:
          error instanceof Error ? error.message : 'Failed to get loan request',
      };
    }
  }

  // ---------------------------------------------------------------------------
  // Create (Web + Mobile Self-Service)
  // ---------------------------------------------------------------------------

  private async createSingleLoanRequest(args: {
    employee: any;
    loanTypeId: string;
    amount: number;
    requestedDate: Date;
    repaymentStartMonthYear: string | null;
    numberOfInstallments: number;
    reason: string;
    additionalDetails: string | null;
    source: 'web' | 'mobile';
    ctx: LoanRequestCtx;
  }) {
    const {
      employee,
      loanTypeId,
      amount,
      requestedDate,
      repaymentStartMonthYear,
      numberOfInstallments,
      reason,
      additionalDetails,
      source,
      ctx,
    } = args;

    const loanType = await this.prisma.loanType.findUnique({
      where: { id: loanTypeId },
      select: { id: true, name: true, status: true },
    });
    if (!loanType || loanType.status !== 'active') {
      throw new BadRequestException('Loan type not found or inactive');
    }

    const eligibility = await this.getEmployeeEligibility(employee);
    const policy = validateLoanPolicy({
      salary: eligibility.salary,
      amount,
      numberOfInstallments,
      employeeStatus: employee.status,
      employmentStatusName: employee?.employmentStatus?.status,
      probationExpiryDate: employee?.probationExpiryDate,
      hasActiveOrPendingLoan: !!eligibility.activeLoan,
      activeLoanMessage: eligibility.activeLoan
        ? `You already have an active or pending loan (Remaining balance: PKR ${eligibility.activeLoan.remainingBalance.toLocaleString('en-US')}). Only one active loan is allowed at a time.`
        : undefined,
    });
    if (!policy.valid) {
      throw new BadRequestException(policy.errors[0]);
    }

    const actor = ctx.userId
      ? await this.getUserInfo(ctx.userId)
      : { id: '', name: employee.employeeName || 'Employee', roleName: 'Employee', roleId: null };

    const built = await this.buildStepsForEmployee({
      employee: {
        userId: employee.userId,
        departmentId: employee.departmentId,
        subDepartmentId: employee.subDepartmentId,
        reportingManager: employee.reportingManager,
      },
      requesterUserId: ctx.userId,
    });

    const now = new Date();
    const firstStep = built.steps.find((s) => s.level === 1);
    const secondStep = built.steps.find((s) => s.level === 2);

    const created = await this.prisma.$transaction(async (tx) => {
      const record = await tx.loanRequest.create({
        data: {
          employeeId: employee.id,
          loanTypeId,
          amount,
          requestedAmount: amount,
          requestedDate,
          repaymentStartMonthYear:
            repaymentStartMonthYear || defaultRepaymentStartPeriod(requestedDate),
          numberOfInstallments,
          requestedInstallments: numberOfInstallments,
          reason: reason.trim(),
          additionalDetails: additionalDetails?.trim() || null,
          approval1: firstStep?.approverUserId || null,
          approval1Status: built.autoApproved
            ? 'auto-approved'
            : firstStep?.status || null,
          approval1Date: built.autoApproved ? now : null,
          approval2: secondStep?.approverUserId || null,
          approval2Status: secondStep?.status || null,
          currentLevel: built.autoApproved ? null : built.currentLevel,
          totalLevels: built.steps.length,
          approvalStatus: built.autoApproved ? 'approved' : 'pending',
          status: built.autoApproved ? 'approved' : 'pending',
          approvedById: built.autoApproved ? ctx.userId || null : null,
          approvedAt: built.autoApproved ? now : null,
          source,
          createdById: ctx.userId || null,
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

      if (built.steps.length > 0) {
        await tx.loanRequestApprovalStep.createMany({
          data: built.steps.map((s) => ({
            loanRequestId: record.id,
            level: s.level,
            label: s.label,
            approverType: s.approverType,
            approverUserId: s.approverUserId,
            approverRoleId: s.approverRoleId,
            canAdjust: s.canAdjust,
            status: s.status,
            remarks: s.remarks || null,
            actedAt: s.actedAt || null,
          })),
        });
      }

      const actionsToCreate: any[] = [
        {
          loanRequestId: record.id,
          level: null,
          action: 'submitted',
          remarks: reason.trim(),
          actorUserId: ctx.userId || employee.userId || 'system',
          actorName: actor.name,
          actorRole:
            ctx.userId && employee.userId && ctx.userId !== employee.userId
              ? actor.roleName
              : 'Employee',
          details: {
            amount,
            numberOfInstallments,
            source,
          },
        },
      ];

      for (const s of built.steps) {
        if (s.status === 'skipped') {
          actionsToCreate.push({
            loanRequestId: record.id,
            level: s.level,
            action: 'skipped',
            remarks: s.remarks || 'Auto-skipped',
            actorUserId: ctx.userId || 'system',
            actorName: s.label,
            actorRole: s.label,
          });
        }
      }

      if (built.autoApproved) {
        actionsToCreate.push({
          loanRequestId: record.id,
          level: null,
          action: 'approved',
          remarks: 'Auto-approved by workflow configuration',
          actorUserId: ctx.userId || 'system',
          actorName: 'System',
          actorRole: 'System',
        });
      }

      await tx.loanRequestAction.createMany({ data: actionsToCreate });

      return tx.loanRequest.findUnique({
        where: { id: record.id },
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
          approvalSteps: { orderBy: { level: 'asc' } },
          actions: { orderBy: { createdAt: 'asc' } },
        },
      });
    });

    // Activity Log & Notifications (non-blocking)
    if (created && ctx.userId) {
      runInBackground(
        'Loan Request Create Log',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'loan-request',
          entity: 'LoanRequest',
          entityId: created.id,
          description: `Created loan request (${source})`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );
    }

    if (created) {
      const formattedAmount = Number(amount).toLocaleString('en-US');
      const empUserId = employee.userId;

      if (built.autoApproved) {
        const accountsUsers = await this.getDisburseUserIds();
        runInBackground(
          'Loan Request Auto-Approved Notifications',
          Promise.all([
            this.notifyUsers(accountsUsers, {
              title: 'Loan Ready for Payout',
              message: `Loan request for ${employee.employeeName} (PKR ${formattedAmount}) is ready for processing.`,
              actionType: 'LOAN_READY_FOR_DISBURSEMENT',
              loanRequestId: created.id,
              priority: 'high',
            }),
            empUserId
              ? this.safeNotify({
                  userId: empUserId,
                  title: 'Loan Request Approved',
                  message: `Your loan request of PKR ${formattedAmount} (${loanType.name}) is now In process.`,
                  actionType: 'LOAN_STATUS_CHANGED',
                  loanRequestId: created.id,
                })
              : Promise.resolve(),
          ]),
        );
      } else {
        const pendingStep = built.steps.find((s) => s.status === 'pending');
        if (pendingStep) {
          const targetUsers = await this.resolveStepTargetUserIds(pendingStep);
          runInBackground(
            'Loan Request Submit Notifications',
            Promise.all([
              this.notifyUsers(targetUsers, {
                title: 'New Loan Request for Review',
                message: `${employee.employeeName} requested a ${loanType.name} of PKR ${formattedAmount}. Pending at ${pendingStep.label}.`,
                actionType: 'LOAN_APPROVAL_REQUIRED',
                loanRequestId: created.id,
                level: pendingStep.level,
                priority: 'high',
              }),
              empUserId
                ? this.safeNotify({
                    userId: empUserId,
                    title: 'Loan Request Submitted',
                    message: `Your loan request of PKR ${formattedAmount} has been submitted and is Pending at ${pendingStep.label}.`,
                    actionType: 'LOAN_SUBMITTED',
                    loanRequestId: created.id,
                  })
                : Promise.resolve(),
            ]),
          );
        }
      }
    }

    const [enriched] = await this.enrichLoanRequests([created], {
      detail: true,
    });
    return enriched;
  }

  async create(body: CreateLoanRequestDto, ctx: LoanRequestCtx) {
    try {
      if (!body.loanRequests || body.loanRequests.length === 0) {
        return { status: false, message: 'Loan request data is required' };
      }
      if (body.loanRequests.length > 1) {
        return {
          status: false,
          message:
            'Only one loan request per employee is allowed. Please create separate requests for multiple employees.',
        };
      }

      const item = body.loanRequests[0];
      const employee = await this.getEmployeeWithPolicyContext(item.employeeId);
      if (!employee) {
        return { status: false, message: 'Employee not found' };
      }

      const enriched = await this.createSingleLoanRequest({
        employee,
        loanTypeId: item.loanTypeId,
        amount: Number(item.amount),
        requestedDate: new Date(item.requestedDate),
        repaymentStartMonthYear: item.repaymentStartMonthYear || null,
        numberOfInstallments: Number(item.numberOfInstallments),
        reason: item.reason,
        additionalDetails: item.additionalDetails || null,
        source: 'web',
        ctx,
      });

      return {
        status: true,
        data: enriched,
        message: 'Loan request created successfully',
      };
    } catch (error) {
      console.error('Error creating loan request:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to create loan request',
      };
    }
  }

  // ---------------------------------------------------------------------------
  // Mobile Self-Service APIs (/my)
  // ---------------------------------------------------------------------------

  async getMyFormData(userId: string) {
    const employee = await this.getEmployeeByUserId(userId);
    if (!employee) {
      return {
        status: false,
        message: 'No employee profile is linked to your account.',
      };
    }

    const [eligibility, loanTypes, forwarding] = await Promise.all([
      this.getEmployeeEligibility(employee),
      this.prisma.loanType.findMany({
        where: { status: 'active', isDeleted: false },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.requestForwardingConfiguration.findUnique({
        where: { requestType: 'loan' },
        include: { approvalLevels: { orderBy: { level: 'asc' } } },
      }),
    ]);

    const approvalChainPreview =
      forwarding?.status === 'active' &&
      forwarding.approvalFlow === 'multi-level'
        ? forwarding.approvalLevels.map((l) => ({
            level: l.level,
            label: this.defaultLabelForLevel({
              level: l.level,
              label: l.label,
              approverType: l.approverType,
            }),
          }))
        : [];

    return {
      status: true,
      data: {
        employee: {
          id: employee.id,
          employeeId: employee.employeeId,
          employeeName: employee.employeeName,
          department: employee.department,
          subDepartment: employee.subDepartment,
        },
        eligibility,
        loanTypes,
        defaultRepaymentStartMonthYear: defaultRepaymentStartPeriod(),
        approvalChainPreview,
      },
    };
  }

  async createMy(
    userId: string,
    body: CreateMyLoanRequestDto,
    ctx: LoanRequestCtx,
  ) {
    try {
      const employee = await this.getEmployeeByUserId(userId);
      if (!employee) {
        return {
          status: false,
          message: 'No employee profile is linked to your account.',
        };
      }

      const enriched = await this.createSingleLoanRequest({
        employee,
        loanTypeId: body.loanTypeId,
        amount: Number(body.amount),
        requestedDate: new Date(),
        repaymentStartMonthYear: body.repaymentStartMonthYear || null,
        numberOfInstallments: Number(body.numberOfInstallments),
        reason: body.reason,
        additionalDetails: body.additionalDetails || null,
        source: 'mobile',
        ctx: { ...ctx, userId },
      });

      return {
        status: true,
        data: enriched,
        message: 'Loan request submitted successfully',
      };
    } catch (error) {
      console.error('Error submitting mobile loan request:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to submit loan request',
      };
    }
  }

  async listMy(
    userId: string,
    query: { workflowStatus?: string; page?: number; limit?: number },
  ) {
    const employee = await this.getEmployeeByUserId(userId);
    if (!employee) {
      return {
        status: false,
        message: 'No employee profile is linked to your account.',
      };
    }

    const records = await this.prisma.loanRequest.findMany({
      where: {
        OR: [{ employeeId: employee.id }, { createdById: userId }],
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
        approvalSteps: { orderBy: { level: 'asc' } },
        actions: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });

    let mapped = await this.enrichLoanRequests(records, { detail: false });
    if (query.workflowStatus) {
      mapped = mapped.filter((m) => m.workflowStatus === query.workflowStatus);
    }

    const paged = this.paginate(mapped, query.page, query.limit);
    return { status: true, data: paged };
  }

  async getMy(userId: string, id: string) {
    const employee = await this.getEmployeeByUserId(userId);
    const record = await this.prisma.loanRequest.findUnique({
      where: { id },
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
        approvalSteps: { orderBy: { level: 'asc' } },
        actions: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (!record) {
      return { status: false, message: 'Loan request not found' };
    }

    const isOwner =
      record.createdById === userId ||
      (employee && record.employeeId === employee.id);
    if (!isOwner) {
      throw new ForbiddenException('You do not have access to this request');
    }

    const [enriched] = await this.enrichLoanRequests([record], {
      detail: true,
    });
    return { status: true, data: enriched };
  }

  async cancelMy(
    userId: string,
    id: string,
    body: CancelLoanRequestDto,
    ctx: LoanRequestCtx,
  ) {
    const employee = await this.getEmployeeByUserId(userId);
    const record = await this.prisma.loanRequest.findUnique({
      where: { id },
      include: {
        employee: { select: { id: true, employeeName: true, userId: true } },
        approvalSteps: { orderBy: { level: 'asc' } },
      },
    });

    if (!record) {
      return { status: false, message: 'Loan request not found' };
    }

    const isOwner =
      record.createdById === userId ||
      (employee && record.employeeId === employee.id);
    if (!isOwner) {
      throw new ForbiddenException('You can only cancel your own loan request');
    }

    const steps = getEffectiveSteps(record, record.approvalSteps);
    if (!canCancelLoan(record, steps)) {
      return {
        status: false,
        message:
          'Request cannot be cancelled because an approver has already acted or the request is closed.',
      };
    }

    const actor = await this.getUserInfo(userId);
    const currentStep = getCurrentStep(steps);
    const remarks = body?.remarks?.trim() || 'Cancelled by employee';
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.loanRequest.update({
        where: { id },
        data: {
          status: 'cancelled',
          approvalStatus: 'cancelled',
          currentLevel: null,
          cancelledAt: now,
          updatedById: userId,
        },
      });

      await tx.loanRequestApprovalStep.updateMany({
        where: {
          loanRequestId: id,
          status: { in: ['pending', 'waiting'] },
        },
        data: { status: 'cancelled' },
      });

      await tx.loanRequestAction.create({
        data: {
          loanRequestId: id,
          level: null,
          action: 'cancelled',
          remarks,
          actorUserId: userId,
          actorName: actor.name,
          actorRole: 'Employee',
        },
      });
    });

    if (currentStep) {
      const targetIds = await this.resolveStepTargetUserIds(currentStep);
      runInBackground(
        'Loan Cancel Notifications',
        Promise.all([
          ...targetIds.map((uid) =>
            this.notifications.markRelatedAsRead(uid, {
              entityType: 'LoanRequest',
              entityId: id,
            }),
          ),
          this.notifyUsers(targetIds, {
            title: 'Loan Request Withdrawn',
            message: `${record.employee?.employeeName || actor.name} cancelled their loan request (${remarks}).`,
            actionType: 'LOAN_CANCELLED',
            loanRequestId: id,
          }),
        ]),
      );
    }

    runInBackground(
      'Loan Cancel Activity Log',
      this.activityLogs.log({
        userId,
        action: 'cancel',
        module: 'loan-request',
        entity: 'LoanRequest',
        entityId: id,
        description: 'Cancelled loan request',
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        status: 'success',
      }),
    );

    return this.getMy(userId, id);
  }

  // ---------------------------------------------------------------------------
  // Approver APIs (/approvals) & Processing (/processing)
  // ---------------------------------------------------------------------------

  async listApprovalsPending(
    userId: string,
    query: { page?: number; limit?: number },
  ) {
    const actor = await this.getUserInfo(userId);
    const orStepMatch: any[] = [{ approverUserId: userId }];
    if (actor.roleId) {
      orStepMatch.push({ approverRoleId: actor.roleId });
    }

    const records = await this.prisma.loanRequest.findMany({
      where: {
        status: 'pending',
        approvalStatus: 'pending',
        approvalSteps: {
          some: {
            status: 'pending',
            OR: orStepMatch,
          },
        },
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
        approvalSteps: { orderBy: { level: 'asc' } },
        actions: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const mapped = await this.enrichLoanRequests(records, { detail: false });
    const paged = this.paginate(mapped, query.page, query.limit);
    return { status: true, data: paged };
  }

  async listApprovalsHistory(
    userId: string,
    query: { page?: number; limit?: number },
  ) {
    const records = await this.prisma.loanRequest.findMany({
      where: {
        OR: [
          {
            approvalSteps: {
              some: {
                actedById: userId,
                status: { in: ['approved', 'rejected'] },
              },
            },
          },
          {
            actions: {
              some: {
                actorUserId: userId,
                action: { in: ['approved', 'rejected'] },
              },
            },
          },
        ],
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
        approvalSteps: { orderBy: { level: 'asc' } },
        actions: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { updatedAt: 'desc' },
    });

    const mapped = await this.enrichLoanRequests(records, { detail: false });
    const paged = this.paginate(mapped, query.page, query.limit);
    return { status: true, data: paged };
  }

  async getApprovalDetail(userId: string, id: string, isAdmin: boolean) {
    const actor = await this.getUserInfo(userId);
    const record = await this.prisma.loanRequest.findUnique({
      where: { id },
      include: {
        employee: {
          include: {
            employmentStatus: { select: { status: true } },
            department: { select: { id: true, name: true } },
            subDepartment: { select: { id: true, name: true } },
            increments: {
              where: { status: 'active' },
              orderBy: [{ promotionDate: 'desc' }, { createdAt: 'desc' }],
              take: 1,
              select: { salary: true },
            },
          },
        },
        approvalSteps: { orderBy: { level: 'asc' } },
        actions: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (!record) {
      return { status: false, message: 'Loan request not found' };
    }

    const steps = getEffectiveSteps(record, record.approvalSteps);
    const isStepParticipant = steps.some(
      (s) =>
        s.approverUserId === userId ||
        s.actedById === userId ||
        (actor.roleId && s.approverRoleId === actor.roleId),
    );
    const hasActed = (record.actions || []).some(
      (a) => a.actorUserId === userId,
    );

    if (!isAdmin && !isStepParticipant && !hasActed) {
      throw new ForbiddenException(
        'You are not authorized to view this approval request',
      );
    }

    const [enriched] = await this.enrichLoanRequests([record], {
      detail: true,
    });
    const salary = this.resolveEffectiveSalary(record.employee);
    const previousLoans = await this.prisma.loanRequest.findMany({
      where: {
        employeeId: record.employeeId,
        id: { not: record.id },
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: {
        id: true,
        amount: true,
        status: true,
        requestedDate: true,
        numberOfInstallments: true,
      },
    });

    const currentStep = getCurrentStep(steps);
    const canAct =
      !!currentStep &&
      (isAdmin ||
        currentStep.approverUserId === userId ||
        (!!actor.roleId && currentStep.approverRoleId === actor.roleId));

    return {
      status: true,
      data: {
        ...enriched,
        canAct,
        employeeContext: {
          salary,
          maxLoanAmount: round2(salary * MAX_LOAN_SALARY_MULTIPLIER),
          maxInstallments: MAX_LOAN_INSTALLMENTS,
          employmentStatus: record.employee?.employmentStatus?.status || null,
          probationCompleted: isProbationCompleted({
            employmentStatusName: record.employee?.employmentStatus?.status,
            probationExpiryDate: record.employee?.probationExpiryDate,
          }),
          joiningDate: record.employee?.joiningDate || null,
          previousLoans: previousLoans.map((l) => ({
            ...l,
            amount: Number(l.amount),
          })),
        },
      },
    };
  }

  async listProcessingPending(query: { page?: number; limit?: number }) {
    const records = await this.prisma.loanRequest.findMany({
      where: {
        status: 'approved',
        approvalStatus: 'approved',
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
        approvalSteps: { orderBy: { level: 'asc' } },
        actions: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { approvedAt: 'asc' },
    });

    const mapped = await this.enrichLoanRequests(records, { detail: false });
    const paged = this.paginate(mapped, query.page, query.limit);
    return { status: true, data: paged };
  }

  // ---------------------------------------------------------------------------
  // Approve / Reject (Unified dynamic decision engine)
  // ---------------------------------------------------------------------------

  async approve(
    id: string,
    body: ApproveLoanRequestDto,
    ctx: LoanRequestCtx,
  ) {
    return this.decide(id, undefined, 'approve', body || {}, ctx);
  }

  async approveLevel(
    id: string,
    level: 1 | 2 | number | undefined,
    body: ApproveLoanRequestDto,
    ctx: LoanRequestCtx,
  ) {
    return this.decide(id, level, 'approve', body || {}, ctx);
  }

  async reject(
    id: string,
    body: ApproveLoanRequestDto,
    ctx: LoanRequestCtx,
  ) {
    return this.decide(id, undefined, 'reject', body || {}, ctx);
  }

  async rejectLevel(
    id: string,
    level: 1 | 2 | number | undefined,
    body: ApproveLoanRequestDto,
    ctx: LoanRequestCtx,
  ) {
    return this.decide(id, level, 'reject', body || {}, ctx);
  }

  private async decide(
    id: string,
    requestedLevel: number | undefined,
    decision: 'approve' | 'reject',
    body: ApproveLoanRequestDto,
    ctx: LoanRequestCtx,
  ) {
    try {
      if (!ctx.userId) {
        return { status: false, message: 'Unauthorized' };
      }

      const rawRemarks =
        decision === 'reject'
          ? (body.remarks || body.rejectionReason || '').trim()
          : (body.remarks || '').trim();

      if (rawRemarks.length < MIN_REMARKS_LENGTH) {
        return {
          status: false,
          message: `Remarks are mandatory (minimum ${MIN_REMARKS_LENGTH} characters).`,
        };
      }

      const existing = await this.prisma.loanRequest.findUnique({
        where: { id },
        include: {
          employee: {
            include: {
              employmentStatus: { select: { status: true } },
              increments: {
                where: { status: 'active' },
                orderBy: [{ promotionDate: 'desc' }, { createdAt: 'desc' }],
                take: 1,
                select: { salary: true },
              },
            },
          },
          approvalSteps: { orderBy: { level: 'asc' } },
        },
      });

      if (!existing) {
        return { status: false, message: 'Loan request not found' };
      }

      if (existing.status === 'cancelled') {
        return { status: false, message: 'Loan request has been cancelled' };
      }
      if (existing.approvalStatus === 'approved' || existing.status === 'approved' || existing.status === 'disbursed') {
        return { status: false, message: 'Loan request already approved' };
      }
      if (existing.approvalStatus === 'rejected' || existing.status === 'rejected') {
        return { status: false, message: 'Loan request already rejected' };
      }

      const actor = await this.getUserInfo(ctx.userId);
      const isAdmin = Boolean(ctx.isAdmin);

      // Legacy fallback if no step rows exist
      const steps = existing.approvalSteps;
      if (!steps || steps.length === 0) {
        return this.decideLegacy(existing, requestedLevel, decision, rawRemarks, actor, isAdmin, ctx);
      }

      const currentStep = getCurrentStep(steps);
      if (!currentStep) {
        return { status: false, message: 'No pending approval step found' };
      }

      if (
        requestedLevel !== undefined &&
        !Number.isNaN(requestedLevel) &&
        requestedLevel !== currentStep.level
      ) {
        return {
          status: false,
          message: `Current pending step is Level ${currentStep.level} (${currentStep.label})`,
        };
      }

      // Authorization check (fixes B1: exact approver or role or admin override)
      const isAssignedUser = currentStep.approverUserId === ctx.userId;
      const isAssignedRole =
        !!currentStep.approverRoleId &&
        actor.roleId === currentStep.approverRoleId;

      if (!isAssignedUser && !isAssignedRole && !isAdmin) {
        throw new ForbiddenException(
          `Only ${currentStep.label} or Admin can act on this step`,
        );
      }

      // Prevent self-approval even via role/admin unless admin override for someone else
      if (
        existing.employee?.userId === ctx.userId &&
        !isAdmin
      ) {
        throw new ForbiddenException('You cannot approve your own loan request');
      }

      // Handle optional adjustments (only on approve and when step.canAdjust is true)
      const hasAdjustmentFields =
        body.amount !== undefined ||
        body.numberOfInstallments !== undefined ||
        body.repaymentStartMonthYear !== undefined;

      let updatedAmount = Number(existing.amount);
      let updatedInstallments = existing.numberOfInstallments;
      let updatedRepaymentStart = existing.repaymentStartMonthYear;
      let adjustmentDiff: Record<string, { from: unknown; to: unknown }> | null =
        null;

      if (decision === 'approve' && hasAdjustmentFields) {
        if (!currentStep.canAdjust && !isAdmin) {
          return {
            status: false,
            message: `${currentStep.label} is not allowed to adjust loan terms`,
          };
        }

        const salary = this.resolveEffectiveSalary(existing.employee);
        const err = validateAdjustmentValues({
          salary,
          amount: body.amount,
          numberOfInstallments: body.numberOfInstallments,
          repaymentStartMonthYear: body.repaymentStartMonthYear,
        });
        if (err) {
          return { status: false, message: err };
        }

        updatedAmount =
          body.amount !== undefined ? round2(Number(body.amount)) : updatedAmount;
        updatedInstallments =
          body.numberOfInstallments !== undefined
            ? Number(body.numberOfInstallments)
            : updatedInstallments;
        updatedRepaymentStart =
          body.repaymentStartMonthYear !== undefined
            ? body.repaymentStartMonthYear || null
            : updatedRepaymentStart;

        adjustmentDiff = diffAdjustments(
          {
            amount: Number(existing.amount),
            numberOfInstallments: existing.numberOfInstallments,
            repaymentStartMonthYear: existing.repaymentStartMonthYear,
          },
          {
            amount: updatedAmount,
            numberOfInstallments: updatedInstallments,
            repaymentStartMonthYear: updatedRepaymentStart,
          },
        );
      }

      const now = new Date();
      const actorRoleLabel =
        isAssignedUser || isAssignedRole
          ? currentStep.label
          : `${actor.roleName} (Admin Override)`;
      const isOverride = !isAssignedUser && !isAssignedRole && isAdmin;
      const effectiveRemarks = isOverride
        ? `[On behalf of ${currentStep.label}] ${rawRemarks}`
        : rawRemarks;

      const nextWaitingStep =
        decision === 'approve'
          ? steps.find(
              (s) => s.level > currentStep.level && s.status === 'waiting',
            ) || null
          : null;

      await this.prisma.$transaction(async (tx) => {
        // Optimistic concurrency guard (fixes B6)
        const stepUpdate = await tx.loanRequestApprovalStep.updateMany({
          where: {
            id: currentStep.id,
            status: 'pending',
          },
          data: {
            status: decision === 'approve' ? 'approved' : 'rejected',
            actedById: ctx.userId,
            actedByName: actor.name,
            remarks: effectiveRemarks,
            actedAt: now,
          },
        });

        if (stepUpdate.count === 0) {
          throw new BadRequestException(
            'This step has already been acted upon. Please refresh.',
          );
        }

        if (decision === 'approve') {
          if (nextWaitingStep) {
            await tx.loanRequestApprovalStep.update({
              where: { id: nextWaitingStep.id },
              data: { status: 'pending' },
            });
          }

          const isFinalApproval = !nextWaitingStep;
          const legacySync: any = {};
          if (currentStep.level === 1) {
            legacySync.approval1Status = 'approved';
            legacySync.approval1Date = now;
          } else if (currentStep.level === 2) {
            legacySync.approval2Status = 'approved';
            legacySync.approval2Date = now;
          }

          await tx.loanRequest.update({
            where: { id },
            data: {
              ...legacySync,
              amount: updatedAmount,
              numberOfInstallments: updatedInstallments,
              repaymentStartMonthYear: updatedRepaymentStart,
              currentLevel: nextWaitingStep ? nextWaitingStep.level : null,
              approvalStatus: isFinalApproval ? 'approved' : 'pending',
              status: isFinalApproval ? 'approved' : 'pending',
              approvedById: isFinalApproval ? ctx.userId : null,
              approvedAt: isFinalApproval ? now : null,
              remarks: effectiveRemarks,
              updatedById: ctx.userId,
            },
          });

          if (adjustmentDiff) {
            await tx.loanRequestAction.create({
              data: {
                loanRequestId: id,
                level: currentStep.level,
                action: 'adjusted',
                remarks: effectiveRemarks,
                actorUserId: ctx.userId!,
                actorName: actor.name,
                actorRole: actorRoleLabel,
                details: adjustmentDiff as any,
              },
            });
          }

          await tx.loanRequestAction.create({
            data: {
              loanRequestId: id,
              level: currentStep.level,
              action: 'approved',
              remarks: effectiveRemarks,
              actorUserId: ctx.userId!,
              actorName: actor.name,
              actorRole: actorRoleLabel,
            },
          });
        } else {
          // Reject stops flow & cancels remaining steps
          await tx.loanRequestApprovalStep.updateMany({
            where: {
              loanRequestId: id,
              level: { gt: currentStep.level },
              status: 'waiting',
            },
            data: { status: 'cancelled' },
          });

          const legacySync: any = {};
          if (currentStep.level === 1) {
            legacySync.approval1Status = 'rejected';
            legacySync.approval1Date = now;
          } else if (currentStep.level === 2) {
            legacySync.approval2Status = 'rejected';
            legacySync.approval2Date = now;
          }

          await tx.loanRequest.update({
            where: { id },
            data: {
              ...legacySync,
              currentLevel: null,
              rejectedAtLevel: currentStep.level,
              approvalStatus: 'rejected',
              status: 'rejected',
              rejectionReason: effectiveRemarks,
              approvedById: ctx.userId,
              approvedAt: now,
              remarks: effectiveRemarks,
              updatedById: ctx.userId,
            },
          });

          await tx.loanRequestAction.create({
            data: {
              loanRequestId: id,
              level: currentStep.level,
              action: 'rejected',
              remarks: effectiveRemarks,
              actorUserId: ctx.userId!,
              actorName: actor.name,
              actorRole: actorRoleLabel,
            },
          });
        }
      });

      // Mark acting approver's (+ same role members') notifications read
      const currentTargetUsers =
        await this.resolveStepTargetUserIds(currentStep);
      const markReadUsers = [...new Set([ctx.userId, ...currentTargetUsers])];
      const empUserId = existing.employee?.userId;
      const empName = existing.employee?.employeeName || 'Employee';
      const formattedAmt = updatedAmount.toLocaleString('en-US');

      if (decision === 'approve') {
        if (nextWaitingStep) {
          const nextTargets =
            await this.resolveStepTargetUserIds(nextWaitingStep);
          runInBackground(
            'Loan Step Approved Notifications',
            Promise.all([
              ...markReadUsers.map((uid) =>
                this.notifications.markRelatedAsRead(uid, {
                  entityType: 'LoanRequest',
                  entityId: id,
                }),
              ),
              this.notifyUsers(nextTargets, {
                title: 'Loan Request Awaiting Your Review',
                message: `${empName}'s loan request (PKR ${formattedAmt}) was approved by ${currentStep.label} and is now Pending at ${nextWaitingStep.label}.`,
                actionType: 'LOAN_APPROVAL_REQUIRED',
                loanRequestId: id,
                level: nextWaitingStep.level,
                priority: 'high',
              }),
              empUserId
                ? this.safeNotify({
                    userId: empUserId,
                    title: `Loan Approved by ${currentStep.label}`,
                    message: `${actor.name} (${currentStep.label}) approved your loan request${adjustmentDiff ? ' with updated terms' : ''}: "${effectiveRemarks}". Now Pending at ${nextWaitingStep.label}.`,
                    actionType: 'LOAN_STATUS_CHANGED',
                    loanRequestId: id,
                  })
                : Promise.resolve(),
            ]),
          );
        } else {
          const accountsUsers = await this.getDisburseUserIds();
          runInBackground(
            'Loan Final Approved Notifications',
            Promise.all([
              ...markReadUsers.map((uid) =>
                this.notifications.markRelatedAsRead(uid, {
                  entityType: 'LoanRequest',
                  entityId: id,
                }),
              ),
              this.notifyUsers(accountsUsers, {
                title: 'Loan Approved — Ready for Payout',
                message: `Loan request for ${empName} (PKR ${formattedAmt}) has received final approval from ${currentStep.label} and is ready for processing.`,
                actionType: 'LOAN_READY_FOR_DISBURSEMENT',
                loanRequestId: id,
                priority: 'high',
              }),
              empUserId
                ? this.safeNotify({
                    userId: empUserId,
                    title: `Loan Approved by ${currentStep.label}`,
                    message: `${actor.name} (${currentStep.label}) gave final approval: "${effectiveRemarks}". Your loan is now In process for payout.`,
                    actionType: 'LOAN_STATUS_CHANGED',
                    loanRequestId: id,
                  })
                : Promise.resolve(),
            ]),
          );
        }
      } else {
        runInBackground(
          'Loan Rejected Notifications',
          Promise.all([
            ...markReadUsers.map((uid) =>
              this.notifications.markRelatedAsRead(uid, {
                entityType: 'LoanRequest',
                entityId: id,
              }),
            ),
            empUserId
              ? this.safeNotify({
                  userId: empUserId,
                  title: `Loan Rejected by ${currentStep.label}`,
                  message: `Your loan request was rejected by ${actor.name} (${currentStep.label}): "${effectiveRemarks}".`,
                  actionType: 'LOAN_REJECTED',
                  loanRequestId: id,
                  priority: 'high',
                })
              : Promise.resolve(),
          ]),
        );
      }

      runInBackground(
        'Loan Decision Activity Log',
        this.activityLogs.log({
          userId: ctx.userId,
          action: decision,
          module: 'loan-request',
          entity: 'LoanRequest',
          entityId: id,
          description: `${decision === 'approve' ? 'Approved' : 'Rejected'} loan request at ${currentStep.label}`,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );

      const detailRes = await this.get(id);
      return {
        status: true,
        data: detailRes.data,
        message:
          decision === 'approve'
            ? 'Loan request approved successfully'
            : 'Loan request rejected successfully',
      };
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      console.error(`Error ${decision}ing loan request:`, error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : `Failed to ${decision} loan request`,
      };
    }
  }

  /** Legacy fallback for old 2-level records created before approvalSteps migration. */
  private async decideLegacy(
    existing: any,
    requestedLevel: number | undefined,
    decision: 'approve' | 'reject',
    remarks: string,
    actor: { id: string; name: string; roleName: string },
    isAdmin: boolean,
    ctx: LoanRequestCtx,
  ) {
    const l1Done =
      existing.approval1Status === 'approved' ||
      existing.approval1Status === 'auto-approved';
    const effectiveLevel = requestedLevel || (!l1Done ? 1 : existing.approval2 ? 2 : 1);

    const assignedApprover =
      effectiveLevel === 1 ? existing.approval1 : existing.approval2;

    if (assignedApprover && assignedApprover !== actor.id && !isAdmin) {
      throw new ForbiddenException('You are not the assigned approver for this level');
    }
    if (!assignedApprover && !isAdmin) {
      throw new ForbiddenException('Only Admin can approve unassigned legacy requests');
    }

    const now = new Date();
    const hasLevel2 = effectiveLevel === 1 && !!existing.approval2;
    const isFinalApprove = decision === 'approve' && !hasLevel2;

    await this.prisma.$transaction(async (tx) => {
      const data: any = {
        updatedById: actor.id,
        remarks,
      };
      if (effectiveLevel === 1) {
        data.approval1Status = decision === 'approve' ? 'approved' : 'rejected';
        data.approval1Date = now;
        if (!existing.approval1) data.approval1 = actor.id;
      } else {
        data.approval2Status = decision === 'approve' ? 'approved' : 'rejected';
        data.approval2Date = now;
      }

      if (decision === 'reject') {
        data.approvalStatus = 'rejected';
        data.status = 'rejected';
        data.rejectedAtLevel = effectiveLevel;
        data.rejectionReason = remarks;
        data.approvedById = actor.id;
        data.approvedAt = now;
      } else if (isFinalApprove) {
        data.approvalStatus = 'approved';
        data.status = 'approved';
        data.approvedById = actor.id;
        data.approvedAt = now;
      }

      await tx.loanRequest.update({ where: { id: existing.id }, data });
      await tx.loanRequestAction.create({
        data: {
          loanRequestId: existing.id,
          level: effectiveLevel,
          action: decision === 'approve' ? 'approved' : 'rejected',
          remarks,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: actor.roleName,
        },
      });
    });

    const detailRes = await this.get(existing.id);
    return {
      status: true,
      data: detailRes.data,
      message:
        decision === 'approve'
          ? 'Loan request approved successfully'
          : 'Loan request rejected successfully',
    };
  }

  // ---------------------------------------------------------------------------
  // Processing / Disbursement (Accounts: In process -> Completed)
  // ---------------------------------------------------------------------------

  async disburse(id: string, dto: DisburseLoanDto, ctx: LoanRequestCtx) {
    try {
      if (!ctx.userId) return { status: false, message: 'Unauthorized' };

      const remarks = dto.remarks?.trim();
      if (!remarks || remarks.length < MIN_REMARKS_LENGTH) {
        return {
          status: false,
          message: `Remarks are mandatory (minimum ${MIN_REMARKS_LENGTH} characters).`,
        };
      }

      const existing = await this.prisma.loanRequest.findUnique({
        where: { id },
        include: {
          employee: { select: { id: true, employeeName: true, userId: true } },
        },
      });

      if (!existing) {
        return { status: false, message: 'Loan request not found' };
      }
      if (existing.status === 'disbursed' || existing.status === 'completed') {
        return { status: false, message: 'Loan request has already been disbursed' };
      }
      if (existing.status !== 'approved' || existing.approvalStatus !== 'approved') {
        return {
          status: false,
          message: 'Loan request must complete all approval steps before disbursement',
        };
      }

      const actor = await this.getUserInfo(ctx.userId);
      const disbursedAt = dto.disbursedAt ? new Date(dto.disbursedAt) : new Date();

      await this.prisma.$transaction(async (tx) => {
        const res = await tx.loanRequest.updateMany({
          where: { id, status: 'approved', approvalStatus: 'approved' },
          data: {
            status: 'disbursed',
            disbursedAt,
            disbursedById: ctx.userId,
            paymentMode: dto.paymentMode,
            paymentReference: dto.paymentReference?.trim() || null,
            updatedById: ctx.userId,
          },
        });

        if (res.count === 0) {
          throw new BadRequestException('Loan request could not be disbursed. Please refresh.');
        }

        await tx.loanRequestAction.create({
          data: {
            loanRequestId: id,
            level: null,
            action: 'disbursed',
            remarks,
            actorUserId: ctx.userId!,
            actorName: actor.name,
            actorRole: 'Accounts',
            details: {
              paymentMode: dto.paymentMode,
              paymentReference: dto.paymentReference?.trim() || null,
              disbursedAt: disbursedAt.toISOString(),
            },
          },
        });
      });

      const accountsUsers = await this.getDisburseUserIds();
      const empUserId = existing.employee?.userId;
      const formattedAmt = Number(existing.amount).toLocaleString('en-US');

      runInBackground(
        'Loan Disbursement Notifications & Log',
        Promise.all([
          ...accountsUsers.map((uid) =>
            this.notifications.markRelatedAsRead(uid, {
              entityType: 'LoanRequest',
              entityId: id,
            }),
          ),
          empUserId
            ? this.safeNotify({
                userId: empUserId,
                title: 'Loan Issued — Completed',
                message: `Your loan of PKR ${formattedAmt} has been issued (${dto.paymentMode.toUpperCase()}${dto.paymentReference ? ` • Ref: ${dto.paymentReference}` : ''}).`,
                actionType: 'LOAN_DISBURSED',
                loanRequestId: id,
                priority: 'high',
              })
            : Promise.resolve(),
          this.activityLogs.log({
            userId: ctx.userId,
            action: 'disburse',
            module: 'loan-request',
            entity: 'LoanRequest',
            entityId: id,
            description: `Disbursed loan request via ${dto.paymentMode}`,
            ipAddress: ctx.ipAddress,
            userAgent: ctx.userAgent,
            status: 'success',
          }),
        ]),
      );

      const detailRes = await this.get(id);
      return {
        status: true,
        data: detailRes.data,
        message: 'Loan disbursed and marked as Completed',
      };
    } catch (error) {
      console.error('Error disbursing loan request:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to disburse loan request',
      };
    }
  }

  // ---------------------------------------------------------------------------
  // Admin: Reassign Approver on Pending Step
  // ---------------------------------------------------------------------------

  async reassignStep(id: string, dto: ReassignLoanStepDto, ctx: LoanRequestCtx) {
    if (!ctx.userId) return { status: false, message: 'Unauthorized' };

    const existing = await this.prisma.loanRequest.findUnique({
      where: { id },
      include: {
        employee: { select: { employeeName: true } },
        approvalSteps: { orderBy: { level: 'asc' } },
      },
    });
    if (!existing) {
      return { status: false, message: 'Loan request not found' };
    }
    if (existing.status !== 'pending') {
      return {
        status: false,
        message: 'Only pending loan requests can be reassigned',
      };
    }

    const step = existing.approvalSteps.find((s) => s.level === dto.level);
    if (!step) {
      return { status: false, message: `Approval level ${dto.level} not found` };
    }
    if (step.status !== 'pending' && step.status !== 'waiting') {
      return {
        status: false,
        message: `Level ${dto.level} (${step.label}) cannot be reassigned because it is already ${step.status}`,
      };
    }

    const targetUser = await this.prismaMaster.user.findUnique({
      where: { id: dto.approverUserId },
      select: { id: true, firstName: true, lastName: true, email: true, status: true },
    });
    if (!targetUser || targetUser.status !== 'active') {
      return { status: false, message: 'Target approver user not found or inactive' };
    }

    const targetName =
      `${targetUser.firstName || ''} ${targetUser.lastName || ''}`.trim() ||
      targetUser.email ||
      'Approver';
    const actor = await this.getUserInfo(ctx.userId);

    await this.prisma.$transaction(async (tx) => {
      await tx.loanRequestApprovalStep.update({
        where: { id: step.id },
        data: {
          approverUserId: targetUser.id,
          approverRoleId: null,
          approverType: 'specific-employee',
        },
      });

      if (step.level === 1) {
        await tx.loanRequest.update({
          where: { id },
          data: { approval1: targetUser.id, updatedById: ctx.userId },
        });
      } else if (step.level === 2) {
        await tx.loanRequest.update({
          where: { id },
          data: { approval2: targetUser.id, updatedById: ctx.userId },
        });
      }

      await tx.loanRequestAction.create({
        data: {
          loanRequestId: id,
          level: step.level,
          action: 'reassigned',
          remarks: dto.remarks.trim(),
          actorUserId: ctx.userId!,
          actorName: actor.name,
          actorRole: actor.roleName,
          details: {
            fromUserId: step.approverUserId || null,
            toUserId: targetUser.id,
            toUserName: targetName,
          },
        },
      });
    });

    if (step.status === 'pending') {
      runInBackground(
        'Loan Reassign Notification',
        this.safeNotify({
          userId: targetUser.id,
          title: 'Loan Request Assigned to You',
          message: `Loan request for ${existing.employee?.employeeName} (PKR ${Number(existing.amount).toLocaleString('en-US')}) has been reassigned to you as ${step.label}.`,
          actionType: 'LOAN_APPROVAL_REQUIRED',
          loanRequestId: id,
          level: step.level,
          priority: 'high',
        }),
      );
    }

    const detailRes = await this.get(id);
    return {
      status: true,
      data: detailRes.data,
      message: `Reassigned ${step.label} to ${targetName}`,
    };
  }

  // ---------------------------------------------------------------------------
  // Update & Delete (Locked once Level 1 acts - fixes B4)
  // ---------------------------------------------------------------------------

  async update(
    id: string,
    body: UpdateLoanRequestDto,
    ctx: LoanRequestCtx,
  ) {
    try {
      const existing = await this.prisma.loanRequest.findUnique({
        where: { id },
        include: {
          employee: {
            include: {
              employmentStatus: { select: { status: true } },
              increments: {
                where: { status: 'active' },
                orderBy: [{ promotionDate: 'desc' }, { createdAt: 'desc' }],
                take: 1,
                select: { salary: true },
              },
            },
          },
          approvalSteps: { orderBy: { level: 'asc' } },
        },
      });

      if (!existing) {
        return { status: false, message: 'Loan request not found' };
      }

      const steps = getEffectiveSteps(existing, existing.approvalSteps);
      if (!canEditLoan(existing, steps)) {
        return {
          status: false,
          message:
            'Loan request cannot be edited after an approver has acted or once it is closed.',
        };
      }

      const updateData: any = {
        updatedById: ctx.userId,
      };

      if (body.loanTypeId !== undefined) {
        const loanType = await this.prisma.loanType.findUnique({
          where: { id: body.loanTypeId },
        });
        if (!loanType || loanType.status !== 'active') {
          return { status: false, message: 'Loan type not found or inactive' };
        }
        updateData.loanTypeId = body.loanTypeId;
      }

      const nextAmount =
        body.amount !== undefined ? Number(body.amount) : Number(existing.amount);
      const nextInstallments =
        body.numberOfInstallments !== undefined
          ? Number(body.numberOfInstallments)
          : existing.numberOfInstallments;

      if (
        body.amount !== undefined ||
        body.numberOfInstallments !== undefined
      ) {
        const salary = this.resolveEffectiveSalary(existing.employee);
        const policy = validateLoanPolicy({
          salary,
          amount: nextAmount,
          numberOfInstallments: nextInstallments,
          employeeStatus: existing.employee?.status,
          employmentStatusName: existing.employee?.employmentStatus?.status,
          probationExpiryDate: existing.employee?.probationExpiryDate,
          hasActiveOrPendingLoan: false, // excluding self
        });
        if (!policy.valid) {
          return { status: false, message: policy.errors[0] };
        }
      }

      if (body.amount !== undefined) {
        updateData.amount = body.amount;
        updateData.requestedAmount = body.amount;
      }
      if (body.requestedDate !== undefined) {
        updateData.requestedDate = new Date(body.requestedDate);
      }
      if (body.repaymentStartMonthYear !== undefined) {
        updateData.repaymentStartMonthYear =
          body.repaymentStartMonthYear || null;
      }
      if (body.numberOfInstallments !== undefined) {
        updateData.numberOfInstallments = body.numberOfInstallments;
        updateData.requestedInstallments = body.numberOfInstallments;
      }
      if (body.reason !== undefined) {
        updateData.reason = body.reason.trim();
      }
      if (body.additionalDetails !== undefined) {
        updateData.additionalDetails = body.additionalDetails?.trim() || null;
      }

      await this.prisma.loanRequest.update({
        where: { id },
        data: updateData,
      });

      if (ctx.userId) {
        runInBackground(
          'Loan Update Activity Log',
          this.activityLogs.log({
            userId: ctx.userId,
            action: 'update',
            module: 'loan-request',
            entity: 'LoanRequest',
            entityId: id,
            description: 'Updated loan request',
            ipAddress: ctx.ipAddress,
            userAgent: ctx.userAgent,
            status: 'success',
          }),
        );
      }

      const detailRes = await this.get(id);
      return {
        status: true,
        data: detailRes.data,
        message: 'Loan request updated successfully',
      };
    } catch (error) {
      console.error('Error updating loan request:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to update loan request',
      };
    }
  }

  async remove(id: string, ctx: LoanRequestCtx) {
    try {
      const existing = await this.prisma.loanRequest.findUnique({
        where: { id },
        include: { approvalSteps: { orderBy: { level: 'asc' } } },
      });

      if (!existing) {
        return { status: false, message: 'Loan request not found' };
      }

      const steps = getEffectiveSteps(existing, existing.approvalSteps);
      if (!canEditLoan(existing, steps)) {
        return {
          status: false,
          message:
            'Only pending loan requests with no approval actions can be deleted.',
        };
      }

      await this.prisma.loanRequest.delete({ where: { id } });

      if (ctx.userId) {
        runInBackground(
          'Loan Delete Activity Log',
          this.activityLogs.log({
            userId: ctx.userId,
            action: 'delete',
            module: 'loan-request',
            entity: 'LoanRequest',
            entityId: id,
            description: 'Deleted loan request',
            ipAddress: ctx.ipAddress,
            userAgent: ctx.userAgent,
            status: 'success',
          }),
        );
      }

      return { status: true, message: 'Loan request deleted successfully' };
    } catch (error) {
      console.error('Error deleting loan request:', error);
      return {
        status: false,
        message:
          error instanceof Error
            ? error.message
            : 'Failed to delete loan request',
      };
    }
  }
}
