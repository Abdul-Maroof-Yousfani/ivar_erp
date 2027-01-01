import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StockLedgerService } from '../warehouse/stock-ledger/stock-ledger.service';
import { AccountingService } from '../finance/accounting/accounting.service';
import { FinanceAccountConfigService } from '../finance/finance-account-config/finance-account-config.service';
import { AccountRoleKey } from '../finance/finance-account-config/dto/finance-account-config.dto';
import {
  postManufacturingJv,
  resolveManufacturingAccount,
} from '../common/utils/production-accounting.util';
import { CreateFabricIssueDto, CreateTrackerAccessoryDto, AddTrackerAccessoriesDto } from './dto/create-fabric-issue.dto';
import { UpdateConsumptionDto } from './dto/update-consumption.dto';
import { FabricStatus, MovementType } from '@prisma/client';

@Injectable()
export class FabricVendorTrackerService {
  constructor(
    private prisma: PrismaService,
    private stockLedgerService: StockLedgerService,
    private accounting: AccountingService,
    private financeConfig: FinanceAccountConfigService,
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
    supplierId: string,
    trackerNumber: string,
    defaultWarehouseId: string,
    accessories: CreateTrackerAccessoryDto[],
    ctx?: { userId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<number> {
    let totalAccessoriesAmount = 0;
    for (const acc of accessories) {
      const accItem = await tx.item.findUnique({ where: { id: acc.itemId } });
      if (!accItem) {
        throw new NotFoundException(`Accessory item with ID ${acc.itemId} not found`);
      }

      const accWarehouseId = acc.warehouseId || defaultWarehouseId;
      let accUnitCost = Number(accItem.unitCost || accItem.unitPrice || 0);
      if (accUnitCost <= 0) {
        const setting = await tx.tenantItemSetting.findUnique({
          where: { itemId: acc.itemId },
          select: { averageCost: true, standardCost: true },
        });
        accUnitCost = Number(setting?.averageCost || setting?.standardCost || 0);
      }
      totalAccessoriesAmount += Number(acc.qtyIssued) * accUnitCost;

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
          supplierId,
          qty: -acc.qtyIssued,
          movementType: MovementType.OUTBOUND,
          referenceType: 'ACCESSORY_ISSUE',
          referenceId: trackerId,
          rate: accUnitCost,
          notes: acc.notes || `Accessory issued to vendor (${trackerNumber})`,
        },
        tx,
        ctx,
      );
    }
    return totalAccessoriesAmount;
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

      // 2. Fetch the Item and Supplier to resolve rate & description
      const [item, supplier] = await Promise.all([
        tx.item.findUnique({ where: { id: dto.itemId } }),
        tx.supplier.findUnique({ where: { id: dto.supplierId }, select: { id: true, name: true, code: true } }),
      ]);
      if (!item) {
        throw new NotFoundException(`Item with ID ${dto.itemId} not found`);
      }

      let resolvedRate = Number(dto.unitCost || 0);
      if (resolvedRate <= 0) {
        const setting = await tx.tenantItemSetting.findUnique({
          where: { itemId: dto.itemId },
          select: { averageCost: true, standardCost: true },
        });
        resolvedRate = Number(item.unitCost || setting?.averageCost || setting?.standardCost || item.unitPrice || 0);
      }

      const issueDate = dto.issueDate ? new Date(dto.issueDate) : new Date();

      // 3. Create the Fabric Vendor Tracker record
      const tracker = await tx.fabricVendorTracker.create({
        data: {
          trackerNumber,
          supplierId: dto.supplierId,
          itemId: dto.itemId,
          warehouseId: dto.warehouseId,
          qtyIssued: dto.qtyIssued,
          unitCost: resolvedRate,
          issueDate,
          status: FabricStatus.PENDING,
          notes: dto.notes,
        },
      });

      // 4. Create an OUTBOUND Stock Ledger Entry (deduct from warehouse stock)
      await this.stockLedgerService.createEntry(
        {
          itemId: dto.itemId,
          warehouseId: dto.warehouseId,
          supplierId: dto.supplierId,
          qty: -dto.qtyIssued,
          movementType: MovementType.OUTBOUND,
          referenceType: 'FABRIC_ISSUE',
          referenceId: tracker.id,
          rate: resolvedRate,
          notes: dto.notes || `Fabric issued to ${supplier?.name || 'Vendor'} (${trackerNumber})`,
        },
        tx,
        ctx,
      );

      // 5. Issue optional packaging / accessories alongside fabric
      let accessoriesIssueAmount = 0;
      if (dto.accessories && dto.accessories.length > 0) {
        accessoriesIssueAmount = await this.issueAccessoriesOnTracker(
          tx,
          tracker.id,
          dto.supplierId,
          trackerNumber,
          dto.warehouseId,
          dto.accessories,
          ctx,
        );
      }

      // 6. Post WIP Journal Voucher (Dr WIP Vendor Stock / Cr Fabric & Accessories Asset)
      const fabricIssueAmount = Number((Number(dto.qtyIssued) * resolvedRate).toFixed(2));
      const accIssueAmt = Number((accessoriesIssueAmount || 0).toFixed(2));
      const totalIssueAmount = Number((fabricIssueAmount + accIssueAmt).toFixed(2));
      if (totalIssueAmount > 0) {
        const [wipAccId, fabricAccId, accessoriesAccId] = await Promise.all([
          resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.WIP_VENDOR_STOCK),
          fabricIssueAmount > 0
            ? resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.FABRIC_ASSET)
            : Promise.resolve(null),
          accIssueAmt > 0
            ? resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.ACCESSORIES_ASSET)
            : Promise.resolve(null),
        ]);

        await postManufacturingJv(tx, this.accounting, {
          date: issueDate,
          description: `Fabric/Accessories Issued to Vendor: ${supplier?.name || 'Vendor'} (${trackerNumber})`,
          refBillNo: trackerNumber,
          lines: [
            {
              accountId: wipAccId,
              debit: totalIssueAmount,
              credit: 0,
              narration: `WIP Stock Issued to ${supplier?.name || 'Vendor'} (${trackerNumber})`,
            },
            ...(fabricIssueAmount > 0
              ? [
                  {
                    accountId: fabricAccId,
                    debit: 0,
                    credit: fabricIssueAmount,
                    narration: `Fabric Issued: ${dto.qtyIssued} ${item.uom || ''} ${item.sku} (${trackerNumber})`,
                  },
                ]
              : []),
            ...(accIssueAmt > 0
              ? [
                  {
                    accountId: accessoriesAccId,
                    debit: 0,
                    credit: accIssueAmt,
                    narration: `Accessories Issued with ${trackerNumber}`,
                  },
                ]
              : []),
          ],
        });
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

      const accessoriesIssueAmount = await this.issueAccessoriesOnTracker(
        tx,
        tracker.id,
        tracker.supplierId,
        tracker.trackerNumber,
        tracker.warehouseId,
        dto.accessories,
        ctx,
      );

      const accIssueAmt = Number((accessoriesIssueAmount || 0).toFixed(2));
      if (accIssueAmt > 0) {
        const [wipAccId, accessoriesAccId] = await Promise.all([
          resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.WIP_VENDOR_STOCK),
          resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.ACCESSORIES_ASSET),
        ]);
        await postManufacturingJv(tx, this.accounting, {
          date: new Date(),
          description: `Accessories Issued to Vendor (${tracker.trackerNumber})`,
          refBillNo: tracker.trackerNumber,
          lines: [
            {
              accountId: wipAccId,
              debit: accIssueAmt,
              credit: 0,
              narration: `WIP Stock (Accessories) Issued (${tracker.trackerNumber})`,
            },
            {
              accountId: accessoriesAccId,
              debit: 0,
              credit: accIssueAmt,
              narration: `Accessories Issued to Vendor (${tracker.trackerNumber})`,
            },
          ],
        });
      }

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

      let fabricReturnAmt = 0;
      let fabricShortageAmt = 0;
      let accReturnAmt = 0;
      let accShortageAmt = 0;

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

        const item =
          fabricReturnedDelta > 0 || fabricShortageDelta > 0
            ? await tx.item.findUnique({ where: { id: tracker.itemId } })
            : null;
        const rate = Number(tracker.unitCost || item?.unitCost || item?.unitPrice || 0);

        if (fabricReturnedDelta > 0) {
          fabricReturnAmt = Number((fabricReturnedDelta * rate).toFixed(2));
          await this.stockLedgerService.createEntry(
            {
              itemId: tracker.itemId,
              warehouseId: tracker.warehouseId,
              supplierId: tracker.supplierId,
              qty: fabricReturnedDelta,
              movementType: MovementType.INBOUND,
              referenceType: 'FABRIC_RETURN',
              referenceId: tracker.id,
              rate,
              notes: dto.notes || `Fabric returned from vendor (${tracker.trackerNumber})`,
            },
            tx,
            ctx,
          );
        }

        if (fabricShortageDelta > 0) {
          fabricShortageAmt = Number((fabricShortageDelta * rate).toFixed(2));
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

        const accUnitRate = Number(existingAcc.unitCost || 0);

        if (retD > 0) {
          accReturnAmt = Number((accReturnAmt + retD * accUnitRate).toFixed(2));
          await this.stockLedgerService.createEntry(
            {
              itemId: existingAcc.itemId,
              warehouseId: existingAcc.warehouseId,
              supplierId: tracker.supplierId,
              qty: retD,
              movementType: MovementType.INBOUND,
              referenceType: 'ACCESSORY_RETURN',
              referenceId: tracker.id,
              rate: accUnitRate,
              notes: dto.notes || `Accessory returned from vendor (${tracker.trackerNumber})`,
            },
            tx,
            ctx,
          );
        }

        if (shrtD > 0) {
          accShortageAmt = Number((accShortageAmt + shrtD * accUnitRate).toFixed(2));
        }
      }

      // Post GL entries for returns (Dr Asset / Cr WIP) and shortages (Dr Shortage / Cr WIP)
      const totalReturnAmt = Number((fabricReturnAmt + accReturnAmt).toFixed(2));
      const totalShortageAmt = Number((fabricShortageAmt + accShortageAmt).toFixed(2));
      if (totalReturnAmt > 0 || totalShortageAmt > 0) {
        const [wipAccId, fabricAccId, accessoriesAccId, shortageAccId] = await Promise.all([
          resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.WIP_VENDOR_STOCK),
          fabricReturnAmt > 0
            ? resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.FABRIC_ASSET)
            : Promise.resolve(null),
          accReturnAmt > 0
            ? resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.ACCESSORIES_ASSET)
            : Promise.resolve(null),
          totalShortageAmt > 0
            ? resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.INVENTORY_SHORTAGE)
            : Promise.resolve(null),
        ]);

        const glLines: Array<{ accountId: string | null; debit: number; credit: number; narration: string }> = [];
        if (fabricReturnAmt > 0) {
          glLines.push({
            accountId: fabricAccId,
            debit: fabricReturnAmt,
            credit: 0,
            narration: `Fabric Returned from Vendor (${tracker.trackerNumber})`,
          });
        }
        if (accReturnAmt > 0) {
          glLines.push({
            accountId: accessoriesAccId,
            debit: accReturnAmt,
            credit: 0,
            narration: `Accessories Returned from Vendor (${tracker.trackerNumber})`,
          });
        }
        if (totalShortageAmt > 0) {
          glLines.push({
            accountId: shortageAccId,
            debit: totalShortageAmt,
            credit: 0,
            narration: `Material Shortage at Vendor (${tracker.trackerNumber})`,
          });
        }
        const totalWipCredit = Number((totalReturnAmt + totalShortageAmt).toFixed(2));
        if (totalWipCredit > 0) {
          glLines.push({
            accountId: wipAccId,
            debit: 0,
            credit: totalWipCredit,
            narration: `WIP Settled — Return/Shortage (${tracker.trackerNumber})`,
          });
        }

        await postManufacturingJv(tx, this.accounting, {
          date: settlementDate,
          description: `Vendor Return/Shortage Settlement (${tracker.trackerNumber})`,
          refBillNo: tracker.trackerNumber,
          lines: glLines,
        });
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
      const rate = Number(tracker.unitCost || item?.unitCost || item?.unitPrice || 0);

      // 1. Revert Issue: We deducted qtyIssued from store. Now we add it back.
      await this.stockLedgerService.createEntry(
        {
          itemId: tracker.itemId,
          warehouseId: tracker.warehouseId,
          supplierId: tracker.supplierId,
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
            supplierId: tracker.supplierId,
            qty: -Number(tracker.qtyReturned), // Deduct negative
            movementType: MovementType.OUTBOUND,
            referenceType: 'FABRIC_RETURN_REVERSION',
            referenceId: tracker.id,
            rate,
            allowNegativeStock: true,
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
            supplierId: tracker.supplierId,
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
              supplierId: tracker.supplierId,
              qty: -Number(acc.qtyReturned),
              movementType: MovementType.OUTBOUND,
              referenceType: 'ACCESSORY_RETURN_REVERSION',
              referenceId: tracker.id,
              rate: accRate,
              allowNegativeStock: true,
            },
            tx,
            ctx,
          );
        }
      }

      // 3b. Reverse GL WIP entries for deleted tracker
      const revFabricIssueAmt = Number((Number(tracker.qtyIssued) * rate).toFixed(2));
      const revFabricRetAmt = Number((Number(tracker.qtyReturned) * rate).toFixed(2));
      const revFabricShrtAmt = Number((Number(tracker.qtyShortage) * rate).toFixed(2));
      const revAccIssueAmt = Number(
        tracker.accessories.reduce((s, a) => s + Number(a.qtyIssued) * Number(a.unitCost || 0), 0).toFixed(2),
      );
      const revAccRetAmt = Number(
        tracker.accessories.reduce((s, a) => s + Number(a.qtyReturned) * Number(a.unitCost || 0), 0).toFixed(2),
      );
      const revAccShrtAmt = Number(
        tracker.accessories.reduce((s, a) => s + Number(a.qtyShortage) * Number(a.unitCost || 0), 0).toFixed(2),
      );

      const totalRevIssue = Number((revFabricIssueAmt + revAccIssueAmt).toFixed(2));
      const totalRevRet = Number((revFabricRetAmt + revAccRetAmt).toFixed(2));
      const totalRevShrt = Number((revFabricShrtAmt + revAccShrtAmt).toFixed(2));

      if (totalRevIssue > 0 || totalRevRet > 0 || totalRevShrt > 0) {
        const [wipAccId, fabricAccId, accessoriesAccId, shortageAccId] = await Promise.all([
          resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.WIP_VENDOR_STOCK),
          revFabricIssueAmt > 0 || revFabricRetAmt > 0
            ? resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.FABRIC_ASSET)
            : Promise.resolve(null),
          revAccIssueAmt > 0 || revAccRetAmt > 0
            ? resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.ACCESSORIES_ASSET)
            : Promise.resolve(null),
          totalRevShrt > 0
            ? resolveManufacturingAccount(tx, this.financeConfig, AccountRoleKey.INVENTORY_SHORTAGE)
            : Promise.resolve(null),
        ]);

        const revLines: Array<{ accountId: string | null; debit: number; credit: number; narration: string }> = [];
        if (revFabricIssueAmt > 0) {
          revLines.push(
            { accountId: fabricAccId, debit: revFabricIssueAmt, credit: 0, narration: `Revert Fabric Issue (${tracker.trackerNumber})` },
            { accountId: wipAccId, debit: 0, credit: revFabricIssueAmt, narration: `Revert WIP Fabric Issue (${tracker.trackerNumber})` },
          );
        }
        if (revAccIssueAmt > 0) {
          revLines.push(
            { accountId: accessoriesAccId, debit: revAccIssueAmt, credit: 0, narration: `Revert Accessories Issue (${tracker.trackerNumber})` },
            { accountId: wipAccId, debit: 0, credit: revAccIssueAmt, narration: `Revert WIP Accessories Issue (${tracker.trackerNumber})` },
          );
        }
        if (revFabricRetAmt > 0) {
          revLines.push(
            { accountId: wipAccId, debit: revFabricRetAmt, credit: 0, narration: `Revert Fabric Return (${tracker.trackerNumber})` },
            { accountId: fabricAccId, debit: 0, credit: revFabricRetAmt, narration: `Revert Fabric Return (${tracker.trackerNumber})` },
          );
        }
        if (revAccRetAmt > 0) {
          revLines.push(
            { accountId: wipAccId, debit: revAccRetAmt, credit: 0, narration: `Revert Accessories Return (${tracker.trackerNumber})` },
            { accountId: accessoriesAccId, debit: 0, credit: revAccRetAmt, narration: `Revert Accessories Return (${tracker.trackerNumber})` },
          );
        }
        if (totalRevShrt > 0) {
          revLines.push(
            { accountId: wipAccId, debit: totalRevShrt, credit: 0, narration: `Revert Shortage (${tracker.trackerNumber})` },
            { accountId: shortageAccId, debit: 0, credit: totalRevShrt, narration: `Revert Shortage (${tracker.trackerNumber})` },
          );
        }

        await postManufacturingJv(tx, this.accounting, {
          date: new Date(),
          description: `Fabric Tracker Deleted / Reversed (${tracker.trackerNumber})`,
          refBillNo: tracker.trackerNumber,
          lines: revLines,
        });
      }

      // 4. Delete the tracker
      await tx.fabricVendorTracker.delete({
        where: { id },
      });

      return { status: true, message: 'Fabric tracking record successfully deleted and stock reverted.' };
    });
  }

  /**
   * Vendor-Wise Issue Summary (both Quantity & PKR Amount) across Fabric & Accessories
   */
  async getVendorIssueSummary(options?: {
    supplierId?: string;
    type?: 'ALL' | 'FABRIC' | 'ACCESSORY';
    from?: string;
    to?: string;
    search?: string;
  }) {
    const { supplierId, type = 'ALL', from, to, search } = options || {};

    const where: any = {
      ...(supplierId && { supplierId }),
    };

    if (from || to) {
      where.issueDate = {
        ...(from && { gte: new Date(from) }),
        ...(to && { lte: new Date(new Date(to).setHours(23, 59, 59, 999)) }),
      };
    }

    if (search) {
      where.OR = [
        { trackerNumber: { contains: search, mode: 'insensitive' } },
        { supplier: { name: { contains: search, mode: 'insensitive' } } },
        { item: { sku: { contains: search, mode: 'insensitive' } } },
        { item: { description: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const trackers = await this.prisma.fabricVendorTracker.findMany({
      where,
      include: {
        supplier: { select: { id: true, code: true, name: true } },
        item: { select: { id: true, itemId: true, sku: true, description: true, uom: true, unitCost: true, unitPrice: true } },
        warehouse: { select: { id: true, code: true, name: true } },
        accessories: {
          include: {
            item: { select: { id: true, itemId: true, sku: true, description: true, uom: true, unitCost: true, unitPrice: true } },
            warehouse: { select: { id: true, code: true, name: true } },
          },
        },
      },
      orderBy: { issueDate: 'desc' },
    });

    const rows: Array<{
      id: string;
      trackerId: string;
      trackerNumber: string;
      materialType: 'FABRIC' | 'ACCESSORY';
      issueDate: Date;
      supplierId: string;
      supplierCode: string;
      supplierName: string;
      itemId: string;
      sku: string;
      description: string;
      uom: string;
      warehouseName: string;
      unitCost: number;
      qtyIssued: number;
      issuedAmount: number;
      qtyUsed: number;
      usedAmount: number;
      qtyReturned: number;
      returnedAmount: number;
      qtyShortage: number;
      shortageAmount: number;
      qtyRemaining: number;
      remainingAmount: number;
      status: string;
    }> = [];

    for (const t of trackers) {
      const fRate = Number(t.unitCost || t.item?.unitCost || t.item?.unitPrice || 0);
      const qIssued = Number(t.qtyIssued || 0);
      const qUsed = Number(t.qtyUsed || 0);
      const qRet = Number(t.qtyReturned || 0);
      const qShrt = Number(t.qtyShortage || 0);
      const qRem = Math.max(0, qIssued - qUsed - qRet - qShrt);

      if (type === 'ALL' || type === 'FABRIC') {
        rows.push({
          id: t.id,
          trackerId: t.id,
          trackerNumber: t.trackerNumber,
          materialType: 'FABRIC',
          issueDate: t.issueDate,
          supplierId: t.supplier.id,
          supplierCode: t.supplier.code,
          supplierName: t.supplier.name,
          itemId: t.item.id,
          sku: t.item.sku,
          description: t.item.description || '',
          uom: t.item.uom || 'm',
          warehouseName: t.warehouse?.name || '',
          unitCost: fRate,
          qtyIssued: qIssued,
          issuedAmount: Number((qIssued * fRate).toFixed(2)),
          qtyUsed: qUsed,
          usedAmount: Number((qUsed * fRate).toFixed(2)),
          qtyReturned: qRet,
          returnedAmount: Number((qRet * fRate).toFixed(2)),
          qtyShortage: qShrt,
          shortageAmount: Number((qShrt * fRate).toFixed(2)),
          qtyRemaining: qRem,
          remainingAmount: Number((qRem * fRate).toFixed(2)),
          status: t.status,
        });
      }

      if (type === 'ALL' || type === 'ACCESSORY') {
        for (const a of t.accessories || []) {
          const aRate = Number(a.unitCost || a.item?.unitCost || a.item?.unitPrice || 0);
          const aIssued = Number(a.qtyIssued || 0);
          const aUsed = Number(a.qtyUsed || 0);
          const aRet = Number(a.qtyReturned || 0);
          const aShrt = Number(a.qtyShortage || 0);
          const aRem = Math.max(0, aIssued - aUsed - aRet - aShrt);
          const aAcc = aUsed + aRet + aShrt;

          rows.push({
            id: a.id,
            trackerId: t.id,
            trackerNumber: t.trackerNumber,
            materialType: 'ACCESSORY',
            issueDate: t.issueDate,
            supplierId: t.supplier.id,
            supplierCode: t.supplier.code,
            supplierName: t.supplier.name,
            itemId: a.item.id,
            sku: a.item.sku,
            description: a.item.description || '',
            uom: a.item.uom || 'pcs',
            warehouseName: a.warehouse?.name || '',
            unitCost: aRate,
            qtyIssued: aIssued,
            issuedAmount: Number((aIssued * aRate).toFixed(2)),
            qtyUsed: aUsed,
            usedAmount: Number((aUsed * aRate).toFixed(2)),
            qtyReturned: aRet,
            returnedAmount: Number((aRet * aRate).toFixed(2)),
            qtyShortage: aShrt,
            shortageAmount: Number((aShrt * aRate).toFixed(2)),
            qtyRemaining: aRem,
            remainingAmount: Number((aRem * aRate).toFixed(2)),
            status: aRem <= 0.0001 ? 'COMPLETED' : aAcc > 0 ? 'PARTIAL' : 'PENDING',
          });
        }
      }
    }

    // Aggregate per vendor
    const vendorMap = new Map<string, any>();
    for (const r of rows) {
      let v = vendorMap.get(r.supplierId);
      if (!v) {
        v = {
          supplierId: r.supplierId,
          supplierCode: r.supplierCode,
          supplierName: r.supplierName,
          fabricIssuedQty: 0,
          fabricIssuedAmount: 0,
          fabricRemainingQty: 0,
          fabricRemainingAmount: 0,
          accessoryIssuedQty: 0,
          accessoryIssuedAmount: 0,
          accessoryRemainingQty: 0,
          accessoryRemainingAmount: 0,
          totalIssuedAmount: 0,
          totalUsedAmount: 0,
          totalReturnedAmount: 0,
          totalShortageAmount: 0,
          totalRemainingAmount: 0,
          issueCount: 0,
        };
        vendorMap.set(r.supplierId, v);
      }
      v.issueCount += 1;
      if (r.materialType === 'FABRIC') {
        v.fabricIssuedQty += r.qtyIssued;
        v.fabricIssuedAmount += r.issuedAmount;
        v.fabricRemainingQty += r.qtyRemaining;
        v.fabricRemainingAmount += r.remainingAmount;
      } else {
        v.accessoryIssuedQty += r.qtyIssued;
        v.accessoryIssuedAmount += r.issuedAmount;
        v.accessoryRemainingQty += r.qtyRemaining;
        v.accessoryRemainingAmount += r.remainingAmount;
      }
      v.totalIssuedAmount += r.issuedAmount;
      v.totalUsedAmount += r.usedAmount;
      v.totalReturnedAmount += r.returnedAmount;
      v.totalShortageAmount += r.shortageAmount;
      v.totalRemainingAmount += r.remainingAmount;
    }

    return {
      rows,
      vendors: Array.from(vendorMap.values()),
      totals: {
        totalIssuedQty: rows.reduce((s, r) => s + r.qtyIssued, 0),
        totalIssuedAmount: Number(rows.reduce((s, r) => s + r.issuedAmount, 0).toFixed(2)),
        totalUsedAmount: Number(rows.reduce((s, r) => s + r.usedAmount, 0).toFixed(2)),
        totalReturnedAmount: Number(rows.reduce((s, r) => s + r.returnedAmount, 0).toFixed(2)),
        totalRemainingAmount: Number(rows.reduce((s, r) => s + r.remainingAmount, 0).toFixed(2)),
      },
    };
  }

  /**
   * Dedicated Fabric & Accessories Stock Ledger (Purchase -> Vendor Issue -> Return -> Consumption -> Balance)
   */
  async getFabricAndAccessoriesLedger(options?: {
    type?: 'FABRIC' | 'ACCESSORY' | 'ALL';
    itemId?: string;
    supplierId?: string;
    warehouseId?: string;
    from?: string;
    to?: string;
    search?: string;
  }) {
    const { type = 'ALL', itemId, supplierId, warehouseId, from, to, search } = options || {};

    const where: any = {
      ...(itemId && { itemId }),
      ...(warehouseId && { warehouseId }),
      ...(supplierId && { supplierId }),
    };

    if (type === 'FABRIC') {
      where.item = { itemType: 'RAW_FABRIC' };
    } else if (type === 'ACCESSORY') {
      where.item = {
        OR: [
          { itemType: 'ACCESSORY' },
          { category: { name: { in: ['ACCESSORIES', 'ACCESSORY', 'Accessories', 'Accessory'], mode: 'insensitive' } } },
        ],
      };
    } else {
      where.item = {
        OR: [
          { itemType: 'RAW_FABRIC' },
          { itemType: 'ACCESSORY' },
          { category: { name: { in: ['ACCESSORIES', 'ACCESSORY', 'Accessories', 'Accessory'], mode: 'insensitive' } } },
        ],
      };
    }

    if (from || to) {
      where.createdAt = {
        ...(from && { gte: new Date(from) }),
        ...(to && { lte: new Date(new Date(to).setHours(23, 59, 59, 999)) }),
      };
    }

    if (search) {
      const s = search.trim();
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { item: { sku: { contains: s, mode: 'insensitive' } } },
            { item: { description: { contains: s, mode: 'insensitive' } } },
            { supplier: { name: { contains: s, mode: 'insensitive' } } },
            { warehouse: { name: { contains: s, mode: 'insensitive' } } },
            { referenceType: { contains: s, mode: 'insensitive' } },
          ],
        },
      ];
    }

    const ledgerRes = await this.stockLedgerService.findAll({
      itemId,
      supplierId,
      warehouseId,
      ledgerGroup: type === 'FABRIC' ? 'FABRIC' : type === 'ACCESSORY' ? 'ACCESSORIES' : undefined,
      from,
      to,
      search,
      page: 1,
      limit: 500,
    });

    // If type === 'ALL', run combined item query so only Fabric + Accessories appear
    const rawEntries =
      type === 'ALL'
        ? await this.prisma.stockLedger.findMany({
            where,
            orderBy: { createdAt: 'asc' },
            take: 1000,
            select: {
              id: true,
              itemId: true,
              warehouseId: true,
              supplierId: true,
              qty: true,
              rate: true,
              unitCost: true,
              movementType: true,
              referenceType: true,
              referenceId: true,
              notes: true,
              createdAt: true,
              supplier: { select: { id: true, code: true, name: true } },
              warehouse: { select: { id: true, code: true, name: true } },
              item: {
                select: {
                  id: true,
                  itemId: true,
                  sku: true,
                  description: true,
                  itemType: true,
                  uom: true,
                  unitCost: true,
                  unitPrice: true,
                  category: { select: { name: true } },
                },
              },
            },
          })
        : [...(ledgerRes.data || [])].reverse();

    // Sort chronologically for accurate running qty & running value calculation
    const sorted = [...rawEntries].sort(
      (a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );

    // Enrich missing doc refs/suppliers if fetched directly via prisma in ALL mode
    const trackerIds = new Set<string>();
    const piIds = new Set<string>();
    const prIds = new Set<string>();
    const pbIds = new Set<string>();
    const grnIds = new Set<string>();

    for (const e of sorted as any[]) {
      if (!e.referenceId) continue;
      if (['FABRIC_ISSUE', 'FABRIC_RETURN', 'ACCESSORY_ISSUE', 'ACCESSORY_RETURN', 'FABRIC_ISSUE_REVERSION', 'FABRIC_RETURN_REVERSION', 'ACCESSORY_ISSUE_REVERSION', 'ACCESSORY_RETURN_REVERSION'].includes(e.referenceType)) {
        trackerIds.add(e.referenceId);
      } else if (['PURCHASE_INVOICE', 'PURCHASE_INVOICE_CANCEL'].includes(e.referenceType)) {
        piIds.add(e.referenceId);
      } else if (['PURCHASE_RETURN', 'PURCHASE_RETURN_PI', 'PURCHASE_RETURN_GRN', 'PURCHASE_RETURN_LC'].includes(e.referenceType)) {
        prIds.add(e.referenceId);
      } else if (['PRODUCTION_FABRIC_CONSUMPTION', 'PRODUCTION_ACCESSORY_CONSUMPTION'].includes(e.referenceType)) {
        pbIds.add(e.referenceId);
      } else if (e.referenceType === 'GRN') {
        grnIds.add(e.referenceId);
      }
    }

    const [trackers, pis, prs, pbs, grns] = await Promise.all([
      trackerIds.size
        ? this.prisma.fabricVendorTracker.findMany({
            where: { id: { in: [...trackerIds] } },
            select: { id: true, trackerNumber: true, supplier: { select: { id: true, code: true, name: true } } },
          })
        : Promise.resolve([]),
      piIds.size
        ? this.prisma.purchaseInvoice.findMany({
            where: { id: { in: [...piIds] } },
            select: { id: true, invoiceNumber: true, supplier: { select: { id: true, code: true, name: true } } },
          })
        : Promise.resolve([]),
      prIds.size
        ? this.prisma.purchaseReturn.findMany({
            where: { id: { in: [...prIds] } },
            select: { id: true, returnNumber: true, supplier: { select: { id: true, code: true, name: true } } },
          })
        : Promise.resolve([]),
      pbIds.size
        ? this.prisma.productionBatch.findMany({
            where: { id: { in: [...pbIds] } },
            select: { id: true, batchNumber: true, supplier: { select: { id: true, code: true, name: true } } },
          })
        : Promise.resolve([]),
      grnIds.size
        ? this.prisma.goodsReceiptNote.findMany({
            where: { id: { in: [...grnIds] } },
            select: { id: true, grnNumber: true, purchaseOrder: { select: { vendor: { select: { id: true, code: true, name: true } } } } },
          })
        : Promise.resolve([]),
    ]);

    const docRefMap = new Map<string, string>();
    const docSupplierMap = new Map<string, { id: string; code: string; name: string }>();
    for (const t of trackers) {
      docRefMap.set(t.id, t.trackerNumber);
      if (t.supplier) docSupplierMap.set(t.id, t.supplier);
    }
    for (const p of pis) {
      docRefMap.set(p.id, p.invoiceNumber);
      if (p.supplier) docSupplierMap.set(p.id, p.supplier);
    }
    for (const r of prs) {
      docRefMap.set(r.id, r.returnNumber);
      if (r.supplier) docSupplierMap.set(r.id, r.supplier);
    }
    for (const b of pbs) {
      docRefMap.set(b.id, b.batchNumber);
      if (b.supplier) docSupplierMap.set(b.id, b.supplier);
    }
    for (const g of grns) {
      docRefMap.set(g.id, g.grnNumber);
      if (g.purchaseOrder?.vendor) docSupplierMap.set(g.id, g.purchaseOrder.vendor);
    }

    let runningQty = 0;
    let runningValue = 0;
    let totalInQty = 0;
    let totalOutQty = 0;
    let totalInValue = 0;
    let totalOutValue = 0;

    const entries = sorted.map((e: any) => {
      const qtyNum = Number(e.qty || 0);
      const rateNum = Number(e.rate ?? e.unitCost ?? e.item?.unitCost ?? e.item?.unitPrice ?? 0);
      const absQty = Math.abs(qtyNum);
      const lineValue = Number((absQty * rateNum).toFixed(2));
      const qtyIn = qtyNum > 0 ? qtyNum : 0;
      const qtyOut = qtyNum < 0 ? absQty : 0;
      const debitValue = qtyNum > 0 ? lineValue : 0;
      const creditValue = qtyNum < 0 ? lineValue : 0;

      runningQty += qtyNum;
      runningValue += qtyNum > 0 ? lineValue : -lineValue;
      totalInQty += qtyIn;
      totalOutQty += qtyOut;
      totalInValue += debitValue;
      totalOutValue += creditValue;

      const isFabric = (e.item?.itemType || '').toUpperCase() === 'RAW_FABRIC';

      return {
        id: e.id,
        createdAt: e.createdAt,
        materialType: isFabric ? 'FABRIC' : 'ACCESSORY',
        itemId: e.itemId,
        sku: e.item?.sku || '',
        description: e.item?.description || '',
        uom: e.item?.uom || (isFabric ? 'm' : 'pcs'),
        warehouseName: e.warehouse?.name || '',
        supplier: e.supplier || (e.referenceId ? docSupplierMap.get(e.referenceId) ?? null : null),
        movementType: e.movementType,
        referenceType: e.referenceType,
        referenceId: e.referenceId,
        referenceNumber: e.referenceNumber || (e.referenceId ? docRefMap.get(e.referenceId) || e.referenceId : '-'),
        notes: e.notes || null,
        qtyIn,
        qtyOut,
        unitRate: rateNum,
        debitValue,
        creditValue,
        runningQty: Number(runningQty.toFixed(4)),
        runningValue: Number(runningValue.toFixed(2)),
      };
    });

    return {
      entries: entries.reverse(),
      summary: {
        totalInQty: Number(totalInQty.toFixed(4)),
        totalOutQty: Number(totalOutQty.toFixed(4)),
        closingQty: Number(runningQty.toFixed(4)),
        totalInValue: Number(totalInValue.toFixed(2)),
        totalOutValue: Number(totalOutValue.toFixed(2)),
        closingValue: Number(runningValue.toFixed(2)),
      },
    };
  }
}
