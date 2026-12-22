import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StockLedgerService } from '../warehouse/stock-ledger/stock-ledger.service';
import { CreateFabricIssueDto, CreateTrackerAccessoryDto, AddTrackerAccessoriesDto } from './dto/create-fabric-issue.dto';
import { UpdateConsumptionDto } from './dto/update-consumption.dto';
import { FabricStatus, MovementType } from '@prisma/client';

@Injectable()
export class FabricVendorTrackerService {
  constructor(
    private prisma: PrismaService,
    private stockLedgerService: StockLedgerService,
  ) {}

  private readonly trackerInclude = {
    supplier: {
      select: { id: true, code: true, name: true, contactNo: true },
    },
    item: {
      select: { id: true, itemId: true, sku: true, description: true, uom: true, unitPrice: true, unitCost: true },
    },
    warehouse: {
      select: { id: true, code: true, name: true },
    },
    accessories: {
      include: {
        item: {
          select: { id: true, itemId: true, sku: true, barCode: true, description: true, uom: true, unitPrice: true, unitCost: true },
        },
        warehouse: {
          select: { id: true, code: true, name: true },
        },
        consumptionLogs: {
          orderBy: { createdAt: 'desc' as const },
        },
      },
      orderBy: { createdAt: 'asc' as const },
    },
    consumptionLogs: {
      orderBy: { createdAt: 'desc' as const },
    },
  };

  private async issueAccessoriesOnTracker(
    tx: any,
    trackerId: string,
    defaultWarehouseId: string,
    accessories: CreateTrackerAccessoryDto[],
    ctx?: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    for (const acc of accessories) {
      const accItem = await tx.item.findUnique({ where: { id: acc.itemId } });
      if (!accItem) {
        throw new NotFoundException(`Accessory item with ID ${acc.itemId} not found`);
      }

      const accWarehouseId = acc.warehouseId || defaultWarehouseId;
      const accUnitCost = Number(accItem.unitCost || accItem.unitPrice || 0);

      const existingAcc = await tx.fabricTrackerAccessory.findFirst({
        where: { trackerId, itemId: acc.itemId, warehouseId: accWarehouseId },
      });

      if (existingAcc) {
        await tx.fabricTrackerAccessory.update({
          where: { id: existingAcc.id },
          data: {
            qtyIssued: Number(existingAcc.qtyIssued) + Number(acc.qtyIssued),
            unitCost: accUnitCost,
            notes: acc.notes
              ? existingAcc.notes
                ? `${existingAcc.notes} | ${acc.notes}`
                : acc.notes
              : existingAcc.notes,
          },
        });
      } else {
        await tx.fabricTrackerAccessory.create({
          data: {
            trackerId,
            itemId: acc.itemId,
            warehouseId: accWarehouseId,
            qtyIssued: acc.qtyIssued,
            unitCost: accUnitCost,
            notes: acc.notes,
          },
        });
      }

      await this.stockLedgerService.createEntry(
        {
          itemId: acc.itemId,
          warehouseId: accWarehouseId,
          qty: -acc.qtyIssued,
          movementType: MovementType.OUTBOUND,
          referenceType: 'ACCESSORY_ISSUE',
          referenceId: trackerId,
          rate: accUnitCost,
        },
        tx,
        ctx,
      );
    }
  }

  async create(dto: CreateFabricIssueDto, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    return this.prisma.$transaction(async (tx) => {
      // 1. Generate unique tracker number: FT-YYYY-XXXX
      const year = new Date().getFullYear();
      const count = await tx.fabricVendorTracker.count();
      let suffix = (count + 1).toString().padStart(4, '0');
      let trackerNumber = `FT-${year}-${suffix}`;

      // In case of parallel creations or concurrency
      let exists = await tx.fabricVendorTracker.findUnique({ where: { trackerNumber } });
      let attempts = 0;
      while (exists && attempts < 10) {
        attempts++;
        suffix = (count + 1 + attempts).toString().padStart(4, '0');
        trackerNumber = `FT-${year}-${suffix}`;
        exists = await tx.fabricVendorTracker.findUnique({ where: { trackerNumber } });
      }

      // 2. Fetch the Item to get its current rate/price
      const item = await tx.item.findUnique({
        where: { id: dto.itemId },
      });
      if (!item) {
        throw new NotFoundException(`Item with ID ${dto.itemId} not found`);
      }

      // 3. Create the Fabric Vendor Tracker record
      const tracker = await tx.fabricVendorTracker.create({
        data: {
          trackerNumber,
          supplierId: dto.supplierId,
          itemId: dto.itemId,
          warehouseId: dto.warehouseId,
          qtyIssued: dto.qtyIssued,
          issueDate: dto.issueDate ? new Date(dto.issueDate) : new Date(),
          status: FabricStatus.PENDING,
          notes: dto.notes,
        },
      });

      // 4. Create an OUTBOUND Stock Ledger Entry (deduct from warehouse stock)
      // Note: qty must be negative for OUTBOUND in createEntry
      const rate = item.unitPrice || 0;
      await this.stockLedgerService.createEntry(
        {
          itemId: dto.itemId,
          warehouseId: dto.warehouseId,
          qty: -dto.qtyIssued,
          movementType: MovementType.OUTBOUND,
          referenceType: 'FABRIC_ISSUE',
          referenceId: tracker.id,
          rate,
        },
        tx,
        ctx,
      );

      // 5. Issue optional packaging / accessories alongside fabric
      if (dto.accessories && dto.accessories.length > 0) {
        await this.issueAccessoriesOnTracker(tx, tracker.id, dto.warehouseId, dto.accessories, ctx);
      }

      return tracker;
    });
  }

  async addAccessories(
    id: string,
    dto: AddTrackerAccessoriesDto,
    ctx?: { userId?: string; ipAddress?: string; userAgent?: string },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const tracker = await tx.fabricVendorTracker.findUnique({ where: { id } });
      if (!tracker) {
        throw new NotFoundException(`Fabric Tracker record with ID ${id} not found`);
      }
      if (tracker.status === FabricStatus.COMPLETED) {
        throw new BadRequestException('Cannot issue accessories to a COMPLETED tracker.');
      }

      await this.issueAccessoriesOnTracker(tx, tracker.id, tracker.warehouseId, dto.accessories, ctx);

      return tx.fabricVendorTracker.findUnique({
        where: { id: tracker.id },
        include: this.trackerInclude,
      });
    });
  }

  async updateConsumption(id: string, dto: UpdateConsumptionDto, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    return this.prisma.$transaction(async (tx) => {
      // 1. Find tracker record with accessories
      const tracker = await tx.fabricVendorTracker.findUnique({
        where: { id },
        include: { accessories: true },
      });
      if (!tracker) {
        throw new NotFoundException(`Fabric Tracker record with ID ${id} not found`);
      }

      if (tracker.status === FabricStatus.COMPLETED) {
        throw new BadRequestException('This fabric tracking record has already been marked as COMPLETED.');
      }

      const currentUsed = Number(tracker.qtyUsed) || 0;
      const currentReturned = Number(tracker.qtyReturned) || 0;
      const currentShortage = Number(tracker.qtyShortage) || 0;
      const qtyIssued = Number(tracker.qtyIssued);

      const previousAccounted = currentUsed + currentReturned + currentShortage;
      const remainingUnaccounted = qtyIssued - previousAccounted;

      const fabricUsedDelta = Number(dto.qtyUsed || 0);
      const fabricReturnedDelta = Number(dto.qtyReturned || 0);
      const fabricShortageDelta = Number(dto.qtyShortage || 0);
      const newEntrySum = fabricUsedDelta + fabricReturnedDelta + fabricShortageDelta;

      const accessoryEntries = (dto.accessories || []).filter(
        (a) => Number(a.qtyUsed || 0) + Number(a.qtyReturned || 0) + Number(a.qtyShortage || 0) > 0,
      );

      if (newEntrySum <= 0 && accessoryEntries.length === 0) {
        throw new BadRequestException('Please enter a quantity for used, returned, or shortage.');
      }

      if (newEntrySum > remainingUnaccounted + 0.0001) {
        throw new BadRequestException(
          `Cannot log ${newEntrySum}. Remaining unaccounted fabric is only ${remainingUnaccounted.toFixed(2)}.`,
        );
      }

      const updatedQtyUsed = currentUsed + fabricUsedDelta;
      const updatedQtyReturned = currentReturned + fabricReturnedDelta;
      const updatedQtyShortage = currentShortage + fabricShortageDelta;
      const updatedTotalAccounted = updatedQtyUsed + updatedQtyReturned + updatedQtyShortage;

      const settlementDate = dto.consumptionDate ? new Date(dto.consumptionDate) : new Date();

      if (newEntrySum > 0) {
        await tx.fabricVendorConsumptionLog.create({
          data: {
            trackerId: id,
            qtyUsed: fabricUsedDelta,
            qtyReturned: fabricReturnedDelta,
            qtyShortage: fabricShortageDelta,
            consumptionDate: settlementDate,
            notes: dto.notes,
          },
        });

        if (fabricReturnedDelta > 0) {
          const item = await tx.item.findUnique({ where: { id: tracker.itemId } });
          const rate = item?.unitPrice || 0;

          await this.stockLedgerService.createEntry(
            {
              itemId: tracker.itemId,
              warehouseId: tracker.warehouseId,
              qty: fabricReturnedDelta,
              movementType: MovementType.INBOUND,
              referenceType: 'FABRIC_RETURN',
              referenceId: tracker.id,
              rate,
            },
            tx,
            ctx,
          );
        }
      }

      // Process accessory settlements
      const accessoryBalanceById = new Map<string, { issued: number; accounted: number }>();
      for (const acc of tracker.accessories) {
        accessoryBalanceById.set(acc.id, {
          issued: Number(acc.qtyIssued),
          accounted: Number(acc.qtyUsed) + Number(acc.qtyReturned) + Number(acc.qtyShortage),
        });
      }

      for (const accEntry of accessoryEntries) {
        const existingAcc = tracker.accessories.find((a) => a.id === accEntry.trackerAccessoryId);
        if (!existingAcc) {
          throw new NotFoundException(`Issued accessory record ${accEntry.trackerAccessoryId} not found on this tracker.`);
        }
        const usedD = Number(accEntry.qtyUsed || 0);
        const retD = Number(accEntry.qtyReturned || 0);
        const shrtD = Number(accEntry.qtyShortage || 0);
        const entrySum = usedD + retD + shrtD;

        const accState = accessoryBalanceById.get(existingAcc.id)!;
        const accRem = accState.issued - accState.accounted;
        if (entrySum > accRem + 0.0001) {
          throw new BadRequestException(
            `Cannot log ${entrySum} for accessory. Remaining unaccounted quantity is only ${accRem.toFixed(2)}.`,
          );
        }
        accState.accounted += entrySum;

        await tx.fabricTrackerAccessory.update({
          where: { id: existingAcc.id },
          data: {
            qtyUsed: Number(existingAcc.qtyUsed) + usedD,
            qtyReturned: Number(existingAcc.qtyReturned) + retD,
            qtyShortage: Number(existingAcc.qtyShortage) + shrtD,
          },
        });

        await tx.fabricAccessoryConsumptionLog.create({
          data: {
            trackerAccessoryId: existingAcc.id,
            qtyUsed: usedD,
            qtyReturned: retD,
            qtyShortage: shrtD,
            consumptionDate: settlementDate,
            notes: dto.notes,
          },
        });

        if (retD > 0) {
          await this.stockLedgerService.createEntry(
            {
              itemId: existingAcc.itemId,
              warehouseId: existingAcc.warehouseId,
              qty: retD,
              movementType: MovementType.INBOUND,
              referenceType: 'ACCESSORY_RETURN',
              referenceId: tracker.id,
              rate: Number(existingAcc.unitCost || 0),
            },
            tx,
            ctx,
          );
        }
      }

      const fabricCompleted =
        Math.abs(updatedTotalAccounted - qtyIssued) < 0.0001 || updatedTotalAccounted >= qtyIssued;
      const allAccessoriesCompleted = Array.from(accessoryBalanceById.values()).every(
        (a) => Math.abs(a.accounted - a.issued) < 0.0001 || a.accounted >= a.issued,
      );
      const anyAccounted =
        updatedTotalAccounted > 0 ||
        Array.from(accessoryBalanceById.values()).some((a) => a.accounted > 0);

      const newStatus =
        fabricCompleted && allAccessoriesCompleted
          ? FabricStatus.COMPLETED
          : anyAccounted
          ? FabricStatus.PARTIAL
          : FabricStatus.PENDING;

      return tx.fabricVendorTracker.update({
        where: { id },
        data: {
          qtyUsed: updatedQtyUsed,
          qtyReturned: updatedQtyReturned,
          qtyShortage: updatedQtyShortage,
          consumptionDate: settlementDate,
          status: newStatus,
          notes: dto.notes
            ? tracker.notes
              ? `${tracker.notes} | ${dto.notes}`
              : dto.notes
            : tracker.notes,
        },
        include: {
          accessories: {
            include: {
              item: {
                select: { id: true, itemId: true, sku: true, barCode: true, description: true, uom: true, unitPrice: true, unitCost: true },
              },
              warehouse: { select: { id: true, code: true, name: true } },
            },
          },
        },
      });
    });
  }

  async findAll(options?: {
    supplierId?: string;
    itemId?: string;
    status?: FabricStatus;
    search?: string;
  }) {
    const { supplierId, itemId, status, search } = options || {};

    const where: any = {
      ...(supplierId && { supplierId }),
      ...(itemId && { itemId }),
      ...(status && { status }),
    };

    if (search) {
      where.OR = [
        { trackerNumber: { contains: search, mode: 'insensitive' } },
        { notes: { contains: search, mode: 'insensitive' } },
        { supplier: { name: { contains: search, mode: 'insensitive' } } },
        { item: { sku: { contains: search, mode: 'insensitive' } } },
        { item: { description: { contains: search, mode: 'insensitive' } } },
      ];
    }

    return this.prisma.fabricVendorTracker.findMany({
      where,
      include: {
        supplier: {
          select: { id: true, code: true, name: true, contactNo: true },
        },
        item: {
          select: { id: true, itemId: true, sku: true, description: true, uom: true, unitPrice: true, unitCost: true },
        },
        warehouse: {
          select: { id: true, code: true, name: true },
        },
        accessories: {
          include: {
            item: {
              select: { id: true, itemId: true, sku: true, barCode: true, description: true, uom: true, unitPrice: true, unitCost: true },
            },
            warehouse: {
              select: { id: true, code: true, name: true },
            },
            consumptionLogs: {
              orderBy: { createdAt: 'desc' },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
        consumptionLogs: {
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string) {
    const tracker = await this.prisma.fabricVendorTracker.findUnique({
      where: { id },
      include: {
        supplier: {
          select: { id: true, code: true, name: true, contactNo: true },
        },
        item: {
          select: { id: true, itemId: true, sku: true, description: true, uom: true, unitPrice: true, unitCost: true },
        },
        warehouse: {
          select: { id: true, code: true, name: true },
        },
        accessories: {
          include: {
            item: {
              select: { id: true, itemId: true, sku: true, barCode: true, description: true, uom: true, unitPrice: true, unitCost: true },
            },
            warehouse: {
              select: { id: true, code: true, name: true },
            },
            consumptionLogs: {
              orderBy: { createdAt: 'desc' },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
        consumptionLogs: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!tracker) {
      throw new NotFoundException(`Fabric tracker with ID ${id} not found`);
    }

    return tracker;
  }

  async remove(id: string, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const tracker = await tx.fabricVendorTracker.findUnique({
        where: { id },
        include: { accessories: true },
      });
      if (!tracker) {
        throw new NotFoundException(`Fabric tracker with ID ${id} not found`);
      }

      // Revert the stock movements
      const item = await tx.item.findUnique({ where: { id: tracker.itemId } });
      const rate = item?.unitPrice || 0;

      // 1. Revert Issue: We deducted qtyIssued from store. Now we add it back.
      await this.stockLedgerService.createEntry(
        {
          itemId: tracker.itemId,
          warehouseId: tracker.warehouseId,
          qty: Number(tracker.qtyIssued), // Add back positive
          movementType: MovementType.INBOUND,
          referenceType: 'FABRIC_ISSUE_REVERSION',
          referenceId: tracker.id,
          rate,
        },
        tx,
        ctx,
      );

      // 2. Revert Return: If tracker had returns, deduct them back.
      if (Number(tracker.qtyReturned) > 0) {
        await this.stockLedgerService.createEntry(
          {
            itemId: tracker.itemId,
            warehouseId: tracker.warehouseId,
            qty: -Number(tracker.qtyReturned), // Deduct negative
            movementType: MovementType.OUTBOUND,
            referenceType: 'FABRIC_RETURN_REVERSION',
            referenceId: tracker.id,
            rate,
          },
          tx,
          ctx,
        );
      }

      // 3. Revert issued/returned accessories
      for (const acc of tracker.accessories) {
        const accRate = Number(acc.unitCost || 0);
        await this.stockLedgerService.createEntry(
          {
            itemId: acc.itemId,
            warehouseId: acc.warehouseId,
            qty: Number(acc.qtyIssued),
            movementType: MovementType.INBOUND,
            referenceType: 'ACCESSORY_ISSUE_REVERSION',
            referenceId: tracker.id,
            rate: accRate,
          },
          tx,
          ctx,
        );
        if (Number(acc.qtyReturned) > 0) {
          await this.stockLedgerService.createEntry(
            {
              itemId: acc.itemId,
              warehouseId: acc.warehouseId,
              qty: -Number(acc.qtyReturned),
              movementType: MovementType.OUTBOUND,
              referenceType: 'ACCESSORY_RETURN_REVERSION',
              referenceId: tracker.id,
              rate: accRate,
            },
            tx,
            ctx,
          );
        }
      }

      // 3. Delete the tracker
      await tx.fabricVendorTracker.delete({
        where: { id },
      });

      return { status: true, message: 'Fabric tracking record successfully deleted and stock reverted.' };
    });
  }
}
