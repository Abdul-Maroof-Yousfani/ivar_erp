import { Injectable } from '@nestjs/common';
import { PrismaMasterService } from '../../database/prisma-master.service';
import { PrismaService } from '../../database/prisma.service';

import { ActivityLogsService } from '../../activity-logs/activity-logs.service';
import { runInBackground } from '../../common/utils/run-in-background.util';
import { MasterDeleteGuardService } from '../../common/services/master-delete-guard.service';

@Injectable()
export class AllowanceHeadService {
  constructor(
    private readonly masterDeleteGuard: MasterDeleteGuardService,
    private prisma: PrismaService,
    private activityLogs: ActivityLogsService,
  ) {}

  async list() {
    const items = await this.prisma.allowanceHead.findMany({
      orderBy: { createdAt: 'desc' },
        where: { isDeleted: false }
    });
    return { status: true, data: items };
  }

  async get(id: string) {
    const item = await this.prisma.allowanceHead.findFirst({
      where: { id,
          isDeleted: false
    },
    });
    if (!item) return { status: false, message: 'Allowance head not found' };
    return { status: true, data: item };
  }

  private normalizeSlabs(
    slabs?: { minSalary: number; maxSalary?: number | null; amount: number }[],
  ) {
    if (!Array.isArray(slabs) || slabs.length === 0) return null;
    return slabs
      .map((s) => ({
        minSalary: Number(s.minSalary) || 0,
        maxSalary:
          s.maxSalary !== undefined && s.maxSalary !== null && s.maxSalary !== ('' as any)
            ? Number(s.maxSalary)
            : null,
        amount: Number(s.amount) || 0,
      }))
      .sort((a, b) => a.minSalary - b.minSalary);
  }

  async create(
    body: {
      name: string;
      calculationType?: string;
      amount?: number;
      percentage?: number;
      slabs?: { minSalary: number; maxSalary?: number | null; amount: number }[];
      status?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const calculationType = body.calculationType ?? 'Amount';
      const created = await this.prisma.allowanceHead.create({
        data: {
          name: body.name,
          calculationType,
          amount:
            calculationType === 'Amount' && body.amount !== undefined && body.amount !== null
              ? Number(body.amount)
              : null,
          percentage:
            calculationType === 'Percentage' &&
            body.percentage !== undefined &&
            body.percentage !== null
              ? Number(body.percentage)
              : null,
          slabs:
            calculationType === 'Slab'
              ? (this.normalizeSlabs(body.slabs) as any)
              : null,
          status: body.status || 'active',
          createdById: ctx.userId,
        },
      });
      const response = { status: true, data: created };
      runInBackground(
        'Create Allowance Head',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          entityId: created.id,
          description: `Created allowance head ${body.name}`,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );
      return response;
    } catch (error: any) {
      runInBackground(
        'Create Allowance Head (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          description: 'Failed to create allowance head',
          errorMessage: error?.message,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return { status: false, message: 'Failed to create allowance head' };
    }
  }

  async createBulk(
    items: {
      name: string;
      calculationType?: string;
      amount?: number;
      percentage?: number;
      slabs?: { minSalary: number; maxSalary?: number | null; amount: number }[];
      status?: string;
    }[],
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    if (!items?.length) return { status: false, message: 'No items to create' };
    try {
      const result = await this.prisma.allowanceHead.createMany({
        data: items.map((item) => {
          const calculationType = item.calculationType ?? 'Amount';
          return {
            name: item.name,
            calculationType,
            amount:
              calculationType === 'Amount' && item.amount !== undefined && item.amount !== null
                ? Number(item.amount)
                : null,
            percentage:
              calculationType === 'Percentage' &&
              item.percentage !== undefined &&
              item.percentage !== null
                ? Number(item.percentage)
                : null,
            slabs:
              calculationType === 'Slab'
                ? (this.normalizeSlabs(item.slabs) as any)
                : null,
            status: item.status || 'active',
            createdById: ctx.userId,
          };
        }),
        skipDuplicates: true,
      });
      const response = { status: true, data: result };
      runInBackground(
        'Bulk Create Allowance Heads',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          description: `Bulk created allowance heads (${result.count})`,
          newValues: JSON.stringify(items),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );
      return response;
    } catch (error: any) {
      runInBackground(
        'Bulk Create Allowance Heads (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'create',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          description: 'Failed bulk create allowance heads',
          errorMessage: error?.message,
          newValues: JSON.stringify(items),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return { status: false, message: 'Failed to create allowance heads' };
    }
  }

  async update(
    id: string,
    body: {
      name: string;
      calculationType?: string;
      amount?: number;
      percentage?: number;
      slabs?: { minSalary: number; maxSalary?: number | null; amount: number }[];
      status?: string;
    },
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const existing = await this.prisma.allowanceHead.findFirst({
        where: { id,
            isDeleted: false
        },
      });
      const updateData: {
        name: string;
        calculationType?: string;
        amount?: number | null;
        percentage?: number | null;
        slabs?: any;
        status?: string;
      } = { name: body.name };
      if (body.calculationType !== undefined)
        updateData.calculationType = body.calculationType;
      if (body.calculationType === 'Slab') {
        updateData.amount = null;
        updateData.percentage = null;
        if (body.slabs !== undefined) {
          updateData.slabs = this.normalizeSlabs(body.slabs);
        }
      } else {
        if (body.amount !== undefined)
          updateData.amount = body.amount !== null ? Number(body.amount) : null;
        if (body.percentage !== undefined)
          updateData.percentage =
            body.percentage !== null ? Number(body.percentage) : null;
        if (body.calculationType !== undefined) {
          updateData.slabs = null;
        }
      }
      if (body.status !== undefined) updateData.status = body.status;
      const updated = await this.prisma.allowanceHead.update({
        where: { id },
        data: updateData,
      });
      const response = { status: true, data: updated };
      runInBackground(
        'Update Allowance Head',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'update',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          entityId: id,
          description: `Updated allowance head ${body.name}`,
          oldValues: JSON.stringify(existing),
          newValues: JSON.stringify(updateData),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );
      return response;
    } catch (error: any) {
      runInBackground(
        'Update Allowance Head (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'update',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          entityId: id,
          description: 'Failed to update allowance head',
          errorMessage: error?.message,
          newValues: JSON.stringify(body),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return { status: false, message: 'Failed to update allowance head' };
    }
  }

  async updateBulk(
    items: {
      id: string;
      name: string;
      calculationType?: string;
      amount?: number;
      percentage?: number;
      slabs?: { minSalary: number; maxSalary?: number | null; amount: number }[];
      status?: string;
    }[],
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    if (!items?.length) return { status: false, message: 'No items to update' };
    try {
      for (const item of items) {
        const updateData: any = { name: item.name };
        if (item.calculationType !== undefined)
          updateData.calculationType = item.calculationType;
        if (item.calculationType === 'Slab') {
          updateData.amount = null;
          updateData.percentage = null;
          if (item.slabs !== undefined) {
            updateData.slabs = this.normalizeSlabs(item.slabs);
          }
        } else {
          if (item.amount !== undefined)
            updateData.amount = item.amount ? Number(item.amount) : null;
          if (item.percentage !== undefined)
            updateData.percentage = item.percentage
              ? Number(item.percentage)
              : null;
          if (item.slabs !== undefined) {
            updateData.slabs = item.slabs
              ? this.normalizeSlabs(item.slabs)
              : null;
          }
        }
        if (item.status !== undefined) updateData.status = item.status;
        await this.prisma.allowanceHead.update({
          where: { id: item.id },
          data: updateData,
        });
      }
      const response = { status: true, message: 'Allowance heads updated successfully' };
      runInBackground(
        'Bulk Update Allowance Heads',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'update',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          description: `Bulk updated allowance heads (${items.length})`,
          newValues: JSON.stringify(items),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );
      return response;
    } catch (error: any) {
      runInBackground(
        'Bulk Update Allowance Heads (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'update',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          description: 'Failed bulk update allowance heads',
          errorMessage: error?.message,
          newValues: JSON.stringify(items),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return { status: false, message: 'Failed to update allowance heads' };
    }
  }

  async remove(
    id: string,
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    try {
      const deleteBlocked = await this.masterDeleteGuard.checkBlocked(this.prisma, 'allowanceHead', id);
      if (deleteBlocked) return { status: false, message: deleteBlocked };

      const existing = await this.prisma.allowanceHead.findFirst({
        where: { id,
            isDeleted: false
        },
      });
      const removed = await this.prisma.allowanceHead.update({
        where: { id },
          data: { isDeleted: true, deletedAt: new Date() }
    });
      const response = { status: true, data: removed };
      runInBackground(
        'Delete Allowance Head',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          entityId: id,
          description: `Deleted allowance head ${existing?.name}`,
          oldValues: JSON.stringify(existing),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );
      return response;
    } catch (error: any) {
      runInBackground(
        'Delete Allowance Head (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          entityId: id,
          description: 'Failed to delete allowance head',
          errorMessage: error?.message,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return { status: false, message: 'Failed to delete allowance head' };
    }
  }

  async removeBulk(
    ids: string[],
    ctx: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    if (!ids?.length) return { status: false, message: 'No items to delete' };
    try {
      for (const guardId of ids) {
        const deleteBlocked = await this.masterDeleteGuard.checkBlocked(this.prisma, 'allowanceHead', guardId);
        if (deleteBlocked) return { status: false, message: deleteBlocked };
      }

      const removed = await this.prisma.allowanceHead.updateMany({
        where: { id: { in: ids } },
          data: { isDeleted: true, deletedAt: new Date() }
    });
      const response = { status: true, data: removed };
      runInBackground(
        'Bulk Delete Allowance Heads',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          description: `Bulk deleted allowance heads (${removed.count})`,
          oldValues: JSON.stringify(ids),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'success',
        }),
      );
      return response;
    } catch (error: any) {
      runInBackground(
        'Bulk Delete Allowance Heads (Failure Log)',
        this.activityLogs.log({
          userId: ctx.userId,
          action: 'delete',
          module: 'allowance-heads',
          entity: 'AllowanceHead',
          description: 'Failed bulk delete allowance heads',
          errorMessage: error?.message,
          oldValues: JSON.stringify(ids),
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          status: 'failure',
        }),
      );
      return { status: false, message: 'Failed to delete allowance heads' };
    }
  }
}
