import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreatePurchaseReturnDto, ReturnSourceType } from './dto/create-purchase-return.dto';
import { UpdatePurchaseReturnDto } from './dto/update-purchase-return.dto';
import { AccountingService } from '../../finance/accounting/accounting.service';
import { FinanceAccountConfigService } from '../../finance/finance-account-config/finance-account-config.service';
import { AccountRoleKey } from '../../finance/finance-account-config/dto/finance-account-config.dto';
import { generateNextJvNumber, generateNextFolioNumber } from '../../common/utils/voucher-number.util';

import { ActivityLogsService } from '../../activity-logs/activity-logs.service';
import { runInBackground } from '../../common/utils/run-in-background.util';

@Injectable()
export class PurchaseReturnService {
  constructor(
    private prisma: PrismaService,
    private activityLogs: ActivityLogsService,
    private accounting: AccountingService,
    private financeConfig: FinanceAccountConfigService,
  ) {}

  async create(createDto: CreatePurchaseReturnDto, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    try {
      // Validate source document exists and is eligible
      await this.validateSourceDocument(createDto);

      // Generate return number
      const returnNumber = `PR-${Date.now()}`;

      // Calculate totals
      const { subtotal, taxAmount, totalAmount } = this.calculateTotals(createDto);

      const created = await this.prisma.purchaseReturn.create({
        data: {
          returnNumber,
          sourceType: createDto.sourceType,
          grnId: createDto.grnId,
          landedCostId: createDto.landedCostId,
          purchaseInvoiceId: createDto.purchaseInvoiceId,
          supplierId: createDto.supplierId,
          warehouseId: createDto.warehouseId,
          returnType: createDto.returnType,
          reason: createDto.reason,
          notes: createDto.notes,
          subtotal,
          taxAmount,
          totalAmount,
          items: {
            create: createDto.items.map(item => ({
              sourceItemType: item.sourceItemType,
              grnItemId: item.grnItemId,
              landedCostItemId: item.landedCostItemId,
              purchaseInvoiceItemId: item.purchaseInvoiceItemId,
              itemId: item.itemId,
              description: item.description,
              returnQty: item.returnQty,
              unitPrice: item.unitPrice,
              lineTotal: item.lineTotal,
              reason: item.reason,
            })),
          },
        },
        include: {
          items: true,
          grn: true,
          landedCost: true,
          purchaseInvoice: true,
          supplier: true,
          warehouse: true,
        },
      });

      runInBackground(
        'Create Purchase Return',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'create',
          module: 'purchase-return',
          entity: 'PurchaseReturn',
          entityId: created.id,
          description: `Created purchase return ${created.returnNumber}`,
          newValues: JSON.stringify(createDto),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'success',
        }),
      );

      return created;
    } catch (error: any) {
      runInBackground(
        'Create Purchase Return (Failure)',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'create',
          module: 'purchase-return',
          entity: 'PurchaseReturn',
          description: 'Failed to create purchase return',
          errorMessage: error?.message,
          newValues: JSON.stringify(createDto),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'failure',
        }),
      );
      throw error;
    }
  }

  async findAll(status?: string) {
    const normalizedStatus = status?.trim();
    const shouldFilterStatus =
      Boolean(normalizedStatus) &&
      normalizedStatus !== 'ALL' &&
      normalizedStatus !== 'undefined' &&
      normalizedStatus !== 'null';
    return this.prisma.purchaseReturn.findMany({
      where: shouldFilterStatus ? { status: normalizedStatus } : {},
      include: {
        items: {
          include: {
            item: {
              include: { category: true },
            },
          },
        },
        grn: true,
        landedCost: true,
        purchaseInvoice: true,
        debitNote: true,
        supplier: true,
        warehouse: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string) {
    const purchaseReturn = await this.prisma.purchaseReturn.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            grnItem: true,
            landedCostItem: true,
            purchaseInvoiceItem: true,
            item: {
              include: { category: true },
            },
          },
        },
        grn: {
          include: {
            purchaseOrder: true,
          },
        },
        landedCost: {
          include: {
            purchaseOrder: true,
          },
        },
        purchaseInvoice: true,
        debitNote: true,
        supplier: {
          include: {
            chartOfAccounts: {
              select: { id: true, code: true, name: true, parentId: true },
            },
          },
        },
        warehouse: true,
      },
    });

    if (!purchaseReturn) {
      throw new NotFoundException('purchase return not found');
    }

    return purchaseReturn;
  }

  async update(id: string, updateDto: UpdatePurchaseReturnDto, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    try {
      const existingReturn = await this.findOne(id);

      if (existingReturn.status !== 'DRAFT') {
        throw new BadRequestException('Only DRAFT returns can be updated');
      }

      const { subtotal, taxAmount, totalAmount } = this.calculateTotals(updateDto);

      // Only update the fields that are provided
      const updateData: any = {
        subtotal,
        taxAmount,
        totalAmount,
      };

      // Add optional fields only if they exist in updateDto
      if (updateDto.returnType) updateData.returnType = updateDto.returnType;
      if (updateDto.reason !== undefined) updateData.reason = updateDto.reason;
      if (updateDto.notes !== undefined) updateData.notes = updateDto.notes;

      const updated = await this.prisma.purchaseReturn.update({
        where: { id },
        data: updateData,
        include: {
          items: true,
          grn: true,
          landedCost: true,
          supplier: true,
          warehouse: true,
        },
      });

      runInBackground(
        'Update Purchase Return',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'update',
          module: 'purchase-return',
          entity: 'PurchaseReturn',
          entityId: id,
          description: `Updated purchase return ${updated.returnNumber}`,
          newValues: JSON.stringify(updateDto),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'success',
        }),
      );

      return updated;
    } catch (error: any) {
      runInBackground(
        'Update Purchase Return (Failure)',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'update',
          module: 'purchase-return',
          entity: 'PurchaseReturn',
          entityId: id,
          description: 'Failed to update purchase return',
          errorMessage: error?.message,
          newValues: JSON.stringify(updateDto),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'failure',
        }),
      );
      throw error;
    }
  }

  async updateStatus(id: string, status: string, approvedBy?: string, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    try {
      const purchaseReturn = await this.findOne(id);

      if (purchaseReturn.status === 'APPROVED' && status === 'APPROVED') {
        throw new BadRequestException('Purchase return is already approved');
      }

      const updated = await this.prisma.$transaction(async (tx) => {
        if (status === 'APPROVED' && purchaseReturn.status === 'SUBMITTED') {
          // 1. Process inventory adjustment (Stock Ledger & Inventory Table)
          await this.processInventoryAdjustment(purchaseReturn, tx);

          // 2. Process financial impact (DebitNote, PurchaseInvoice, SupplierLedger, JV & General Ledger)
          await this.processFinancialAdjustment(purchaseReturn, tx);
        }

        return tx.purchaseReturn.update({
          where: { id },
          data: {
            status,
            approvedBy: status === 'APPROVED' ? (approvedBy || ctx?.userId || 'system') : purchaseReturn.approvedBy,
            approvedAt: status === 'APPROVED' ? new Date() : purchaseReturn.approvedAt,
          },
        });
      });

      runInBackground(
        'Update Purchase Return Status',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'update',
          module: 'purchase-return',
          entity: 'PurchaseReturn',
          entityId: id,
          description: `Updated purchase return status to ${status} for ${updated.returnNumber}`,
          newValues: JSON.stringify({ status }),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'success',
        }),
      );

      return updated;
    } catch (error: any) {
      runInBackground(
        'Update Purchase Return Status (Failure)',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'update',
          module: 'purchase-return',
          entity: 'PurchaseReturn',
          entityId: id,
          description: `Failed to update purchase return status to ${status}`,
          errorMessage: error?.message,
          newValues: JSON.stringify({ status }),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'failure',
        }),
      );
      throw error;
    }
  }

  private async resolveReturnPayableAccount(tx: any, supplierId: string, supplierData?: any): Promise<{ accountId: string; tagAccountId?: string | null }> {
    const supplier = supplierData || await tx.supplier.findUnique({
      where: { id: supplierId },
      include: { chartOfAccounts: { select: { id: true, code: true, name: true, parentId: true } } },
    });

    let controlAccount = await tx.chartOfAccount.findFirst({
      where: {
        OR: [
          { code: '20' },
          { code: '2001' },
          { name: { contains: 'Payables (Creditors)', mode: 'insensitive' } },
          { name: { contains: 'A/P PARTIES', mode: 'insensitive' } },
        ],
        isActive: true,
      },
      select: { id: true, code: true, name: true },
    });

    if (!controlAccount) {
      const fallbackApId = await this.financeConfig.resolveAccountOptional(AccountRoleKey.AP_PARTIES, tx);
      if (fallbackApId) {
        controlAccount = await tx.chartOfAccount.findUnique({
          where: { id: fallbackApId },
          select: { id: true, code: true, name: true },
        });
      }
    }

    let vendorAccount: any = supplier?.chartOfAccounts?.[0] ?? null;
    if (!vendorAccount && supplier && controlAccount) {
      vendorAccount = await tx.chartOfAccount.findFirst({
        where: {
          parentId: controlAccount.id,
          OR: [
            { code: supplier.code },
            { name: { contains: supplier.name, mode: 'insensitive' } },
          ],
          isActive: true,
        },
        select: { id: true, code: true, name: true, parentId: true },
      });
    }
    if (!vendorAccount && supplier) {
      vendorAccount = await tx.chartOfAccount.findFirst({
        where: { name: { contains: supplier.name, mode: 'insensitive' }, isActive: true },
        select: { id: true, code: true, name: true, parentId: true },
      });
    }

    if (controlAccount && vendorAccount) {
      return { accountId: controlAccount.id, tagAccountId: vendorAccount.id };
    }
    if (vendorAccount) {
      return { accountId: vendorAccount.id, tagAccountId: null };
    }
    if (controlAccount) {
      return { accountId: controlAccount.id, tagAccountId: null };
    }

    const defaultLiability = await tx.chartOfAccount.findFirst({
      where: { type: 'LIABILITY', isGroup: false, isActive: true },
      select: { id: true },
    });
    return { accountId: defaultLiability?.id || '', tagAccountId: null };
  }

  private async resolveReturnCreditAccounts(
    tx: any,
    purchaseReturn: any,
    purchaseInvoice: any | null,
  ): Promise<Array<{ accountId: string; amount: number; label: string }>> {
    const fabricAssetId =
      (await this.financeConfig.resolveAccountOptional(AccountRoleKey.FABRIC_ASSET, tx)) ||
      (await tx.chartOfAccount.findFirst({ where: { code: '35010003', isActive: true }, select: { id: true } }))?.id ||
      null;

    const accessoriesAssetId =
      (await this.financeConfig.resolveAccountOptional(AccountRoleKey.ACCESSORIES_ASSET, tx)) ||
      (await tx.chartOfAccount.findFirst({ where: { code: '35010004', isActive: true }, select: { id: true } }))?.id ||
      null;

    const generalReturnId =
      (await this.financeConfig.resolveAccountOptional(AccountRoleKey.PURCHASES_RETURN, tx)) ||
      (await tx.chartOfAccount.findFirst({
        where: {
          OR: [{ code: '41010001' }, { name: { contains: 'PURCHASE RETURN', mode: 'insensitive' } }],
          isGroup: false,
          isActive: true,
        },
        select: { id: true },
      }))?.id ||
      (await this.financeConfig.resolveAccountOptional(AccountRoleKey.PURCHASES_LOCAL, tx)) ||
      null;

    const piType = (purchaseInvoice?.purchaseType || '').trim().toUpperCase();
    const bucketAmounts = new Map<string, { accountId: string; amount: number; label: string }>();

    const addBucket = (accountId: string | null, amount: number, label: string) => {
      if (!accountId || amount <= 0) return;
      const prev = bucketAmounts.get(accountId);
      if (prev) prev.amount += amount;
      else bucketAmounts.set(accountId, { accountId, amount, label });
    };

    for (const line of purchaseReturn.items || []) {
      const lineAmt = Number(line.lineTotal || 0);
      if (lineAmt <= 0) continue;

      const itemType = (line.item?.itemType || '').toUpperCase();
      const categoryName = (line.item?.category?.name || '').trim().toLowerCase();

      if (itemType === 'RAW_FABRIC' || piType === 'FABRIC PURCHASED') {
        addBucket(fabricAssetId || generalReturnId, lineAmt, 'Fabric Current Asset Reversal');
      } else if (
        itemType === 'ACCESSORY' ||
        ['accessories', 'accessory'].includes(categoryName) ||
        piType === 'ACCESSORIES PURCHASED'
      ) {
        addBucket(accessoriesAssetId || generalReturnId, lineAmt, 'Accessories Current Asset Reversal');
      } else {
        addBucket(generalReturnId, lineAmt, 'Purchase Return');
      }
    }

    // Handle tax/rounding difference if totalAmount differs from sum of item lineTotals
    const assignedTotal = Array.from(bucketAmounts.values()).reduce((s, b) => s + b.amount, 0);
    const totalAmount = Number(purchaseReturn.totalAmount || 0);
    if (totalAmount - assignedTotal > 0.01 && generalReturnId) {
      addBucket(generalReturnId, totalAmount - assignedTotal, 'Purchase Return Adjustment');
    }

    return Array.from(bucketAmounts.values());
  }

  private async processFinancialAdjustment(purchaseReturn: any, tx: any) {
    // 1. Find associated Purchase Invoice (if any)
    let purchaseInvoice: any = null;

    if (purchaseReturn.sourceType === 'PURCHASE_INVOICE' && purchaseReturn.purchaseInvoiceId) {
      purchaseInvoice = await tx.purchaseInvoice.findUnique({
        where: { id: purchaseReturn.purchaseInvoiceId },
      });
    } else if (purchaseReturn.sourceType === 'GRN' && purchaseReturn.grnId) {
      purchaseInvoice = await tx.purchaseInvoice.findFirst({
        where: {
          grnId: purchaseReturn.grnId,
          status: 'APPROVED',
        },
      });
    } else if (purchaseReturn.sourceType === 'LANDED_COST' && purchaseReturn.landedCostId) {
      purchaseInvoice = await tx.purchaseInvoice.findFirst({
        where: {
          landedCostId: purchaseReturn.landedCostId,
          status: 'APPROVED',
        },
      });
    }

    const totalAmount = Number(purchaseReturn.totalAmount || 0);
    if (totalAmount <= 0) return null;

    const returnDate = purchaseReturn.returnDate ? new Date(purchaseReturn.returnDate) : new Date();
    let debitNote: any = null;

    // 2. Create Debit Note & update linked Purchase Invoice if present
    if (purchaseInvoice) {
      const debitNoteNo = `DN-${Date.now()}`;
      debitNote = await tx.debitNote.create({
        data: {
          debitNoteNo,
          date: returnDate,
          amount: totalAmount,
          purchaseReturnId: purchaseReturn.id,
          purchaseInvoiceId: purchaseInvoice.id,
          supplierId: purchaseReturn.supplierId,
          status: 'APPROVED',
        },
      });

      const newReturnAmount = Number(purchaseInvoice.returnAmount || 0) + totalAmount;
      const newRemainingAmount =
        Number(purchaseInvoice.totalAmount) - Number(purchaseInvoice.paidAmount) - newReturnAmount;

      await tx.purchaseInvoice.update({
        where: { id: purchaseInvoice.id },
        data: {
          returnAmount: newReturnAmount,
          remainingAmount: Math.max(0, newRemainingAmount),
          paymentStatus:
            newRemainingAmount <= 0.01
              ? 'FULLY_PAID'
              : Number(purchaseInvoice.paidAmount) > 0
                ? 'PARTIALLY_PAID'
                : 'UNPAID',
        },
      });
    }

    // 3. Update Supplier Ledger & Supplier currentBalance (debit reduces AP payable)
    const sourceRef = debitNote?.debitNoteNo || purchaseReturn.returnNumber;
    const supplier = await tx.supplier.findUnique({
      where: { id: purchaseReturn.supplierId },
      select: { currentBalance: true, advanceBalance: true, name: true },
    });

    if (supplier) {
      const newBalance = Number(supplier.currentBalance) - totalAmount;
      await tx.supplierLedger.create({
        data: {
          supplierId: purchaseReturn.supplierId,
          entryDate: returnDate,
          entryType: 'DEBIT_NOTE',
          sourceId: purchaseReturn.id,
          sourceRef,
          description: `Purchase Return ${purchaseReturn.returnNumber}${purchaseInvoice ? ` (vs ${purchaseInvoice.invoiceNumber})` : ''}`,
          debit: totalAmount,
          credit: 0,
          balanceAfter: newBalance,
          advanceDebit: 0,
          advanceCredit: 0,
          advanceBalance: Number(supplier.advanceBalance || 0),
        },
      });
      await tx.supplier.update({
        where: { id: purchaseReturn.supplierId },
        data: { currentBalance: newBalance },
      });
    }

    // 4. Post Journal Voucher + AccountTransactions (General Ledger)
    const payables = await this.resolveReturnPayableAccount(
      tx,
      purchaseReturn.supplierId,
      purchaseReturn.supplier,
    );
    const creditBuckets = await this.resolveReturnCreditAccounts(tx, purchaseReturn, purchaseInvoice);

    if (payables.accountId && creditBuckets.length > 0) {
      const jvNo = await generateNextJvNumber(tx, returnDate);
      const folio = await generateNextFolioNumber(tx, returnDate);
      const jvDescription = `Purchase Return ${purchaseReturn.returnNumber}${debitNote ? ` / ${debitNote.debitNoteNo}` : ''} - ${purchaseReturn.supplier?.name || 'Supplier'}`;

      const jvLines = [
        // Debit Vendor Payable (liability reduced)
        {
          accountId: payables.accountId,
          tagAccountId: payables.tagAccountId || null,
          debit: totalAmount,
          credit: 0,
          narration: `Purchase Return Debit to ${purchaseReturn.supplier?.name || 'Vendor'} (${purchaseReturn.returnNumber})`,
          refBillNo: purchaseReturn.returnNumber,
          taxType: 'Taxable',
        },
        // Credit Fabric/Accessories Asset or Purchase Return Income
        ...creditBuckets.map((b) => ({
          accountId: b.accountId,
          tagAccountId: null,
          debit: 0,
          credit: Number(b.amount.toFixed(2)),
          narration: `${b.label} (${purchaseReturn.returnNumber})`,
          refBillNo: purchaseReturn.returnNumber,
          taxType: 'Taxable',
        })),
      ];

      const createdJv = await tx.journalVoucher.create({
        data: {
          jvNo,
          folio,
          jvDate: returnDate,
          description: jvDescription,
          status: 'approved',
          details: { create: jvLines },
        },
      });

      await this.accounting.postLines(
        jvLines.map((l) => ({
          accountId: l.accountId,
          tagAccountId: l.tagAccountId || undefined,
          debit: l.debit,
          credit: l.credit,
          narration: l.narration,
          refBillNo: l.refBillNo,
          taxType: l.taxType,
        })),
        {
          sourceType: 'JOURNAL_VOUCHER',
          sourceId: createdJv.id,
          sourceRef: createdJv.jvNo,
          description: jvDescription,
          transactionDate: returnDate,
        },
        tx,
      );
    }

    return debitNote;
  }

  async remove(id: string, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    try {
      const purchaseReturn = await this.findOne(id);

      if (purchaseReturn.status !== 'DRAFT') {
        throw new BadRequestException('Only DRAFT returns can be deleted');
      }

      const deleted = await this.prisma.purchaseReturn.delete({ where: { id } });

      runInBackground(
        'Delete Purchase Return',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'delete',
          module: 'purchase-return',
          entity: 'PurchaseReturn',
          entityId: id,
          description: `Deleted purchase return ${deleted.returnNumber}`,
          oldValues: JSON.stringify(purchaseReturn),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'success',
        }),
      );

      return deleted;
    } catch (error: any) {
      runInBackground(
        'Delete Purchase Return (Failure)',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'delete',
          module: 'purchase-return',
          entity: 'PurchaseReturn',
          entityId: id,
          description: 'Failed to delete purchase return',
          errorMessage: error?.message,
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'failure',
        }),
      );
      throw error;
    }
  }

  async getEligibleGrns() {
    const grns = await this.prisma.goodsReceiptNote.findMany({
      where: {
        status: 'VALUED',
        // Exclude GRNs that already have Landed Cost records
        landedCosts: {
          none: {}
        },
        // Add date filter for 30 days
        receivedDate: {
          gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        },
      },
      include: {
        purchaseOrder: {
          include: {
            vendor: true,
            items: true, // Include PO items to get unit prices
          },
        },
        warehouse: true,
        items: { include: { item: true } },
      },
      orderBy: { receivedDate: 'desc' },
    });

    // Map the response to match frontend expectations
    return grns.map(grn => ({
      id: grn.id,
      grnNumber: grn.grnNumber,
      supplier: grn.purchaseOrder.vendor, // Map vendor to supplier
      warehouse: grn.warehouse,
      items: grn.items.map(grnItem => {
        // Find corresponding PO item to get unit price
        const poItem = grn.purchaseOrder.items.find(poi => poi.itemId === grnItem.itemId);
        return {
          ...grnItem,
          unitPrice: poItem?.unitPrice || 0,
          description: (grnItem as any).item?.description || poItem?.description || grnItem.description,
          displayCode: (grnItem as any).item?.itemId || grnItem.itemId,
        };
      }),
    }));
  }

  async getEligibleLandedCosts() {
    const landedCosts = await this.prisma.landedCost.findMany({
      where: {
        status: 'SUBMITTED',
        // Add date filter for 30 days
        date: {
          gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        },
      },
      include: {
        grn: {
          include: {
            purchaseOrder: true,
            warehouse: true,
          },
        },
        supplier: true,
        items: { include: { item: true } },
      },
      orderBy: { date: 'desc' },
    });

    // Map the response to match frontend expectations
    return landedCosts.map(lc => ({
      id: lc.id,
      landedCostNumber: lc.landedCostNumber,
      supplier: lc.supplier,
      warehouse: lc.grn.warehouse,
      items: lc.items.map(lcItem => ({
        ...lcItem,
        description: (lcItem as any).item?.description || lcItem.description,
        displayCode: (lcItem as any).item?.itemId || lcItem.itemId,
      })),
    }));
  }

  async getEligiblePurchaseInvoices() {
    const invoices = await this.prisma.purchaseInvoice.findMany({
      where: {
        status: 'APPROVED',
      },
      include: {
        supplier: true,
        warehouse: true,
        grn: {
          include: {
            warehouse: true,
          },
        },
        landedCost: {
          include: {
            grn: {
              include: {
                warehouse: true,
              },
            },
          },
        },
        items: {
          include: {
            item: true,
          },
        },
      },
      orderBy: { invoiceDate: 'desc' },
    });

    return invoices.map(invoice => {
      const warehouse = invoice.warehouse || invoice.grn?.warehouse || invoice.landedCost?.grn?.warehouse;
      return {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        supplier: invoice.supplier,
        warehouse: warehouse,
        items: invoice.items.map(invItem => ({
          id: invItem.id,
          itemId: invItem.itemId,
          description: invItem.item?.description || invItem.description,
          displayCode: invItem.item?.itemId || invItem.itemId,
          receivedQty: Number(invItem.quantity),
          qty: Number(invItem.quantity),
          unitPrice: Number(invItem.unitPrice),
          lineTotal: Number(invItem.lineTotal),
        })),
      };
    });
  }

  private async validateSourceDocument(createDto: CreatePurchaseReturnDto) {
    if (createDto.sourceType === ReturnSourceType.GRN) {
      if (!createDto.grnId) {
        throw new BadRequestException('GRN ID is required for GRN-based returns');
      }

      const grn = await this.prisma.goodsReceiptNote.findUnique({
        where: { id: createDto.grnId },
      });

      if (!grn) {
        throw new NotFoundException('GRN not found');
      }

      if (grn.status !== 'VALUED') {
        throw new BadRequestException('Only VALUED GRNs can be returned');
      }
    } else if (createDto.sourceType === ReturnSourceType.LANDED_COST) {
      if (!createDto.landedCostId) {
        throw new BadRequestException('Landed Cost ID is required for Landed Cost-based returns');
      }

      const landedCost = await this.prisma.landedCost.findUnique({
        where: { id: createDto.landedCostId },
      });

      if (!landedCost) {
        throw new NotFoundException('Landed Cost not found');
      }

      if (landedCost.status !== 'SUBMITTED') {
        throw new BadRequestException('Only SUBMITTED Landed Costs can be returned');
      }
    } else if (createDto.sourceType === ReturnSourceType.PURCHASE_INVOICE) {
      if (!createDto.purchaseInvoiceId) {
        throw new BadRequestException('Purchase Invoice ID is required for PI-based returns');
      }

      const invoice = await this.prisma.purchaseInvoice.findUnique({
        where: { id: createDto.purchaseInvoiceId },
      });

      if (!invoice) {
        throw new NotFoundException('Purchase Invoice not found');
      }

      if (invoice.status !== 'APPROVED') {
        throw new BadRequestException('Only APPROVED Purchase Invoices can be returned');
      }
    }
  }

  private calculateTotals(dto: CreatePurchaseReturnDto | UpdatePurchaseReturnDto) {
    const subtotal = dto.items?.reduce((sum, item) => sum + Number(item.lineTotal), 0) || 0;
    const taxAmount = 0; // Calculate tax if needed
    const totalAmount = subtotal + taxAmount;

    return { subtotal, taxAmount, totalAmount };
  }

  private async processInventoryAdjustment(purchaseReturn: any, txClient?: any) {
    const db = txClient ?? this.prisma;
    // Create stock ledger entries for inventory adjustment
    const stockLedgerEntries: any[] = [];

    for (const item of purchaseReturn.items) {
      const referenceType = purchaseReturn.sourceType === 'GRN'
        ? 'PURCHASE_RETURN_GRN'
        : purchaseReturn.sourceType === 'PURCHASE_INVOICE'
        ? 'PURCHASE_RETURN_PI'
        : 'PURCHASE_RETURN_LC';

      const itemExists = await db.item.findUnique({
        where: { id: item.itemId },
      });

      const warehouseExists = await db.warehouse.findUnique({
        where: { id: purchaseReturn.warehouseId },
      });

      if (!itemExists) {
        throw new Error(`Item with ID ${item.itemId} does not exist`);
      }

      if (!warehouseExists) {
        throw new Error(`Warehouse with ID ${purchaseReturn.warehouseId} does not exist`);
      }

      stockLedgerEntries.push({
        itemId: itemExists.id,
        warehouseId: purchaseReturn.warehouseId,
        supplierId: purchaseReturn.supplierId || null,
        qty: -Number(item.returnQty),
        movementType: 'OUTBOUND',
        unitCost: Number(item.unitPrice),
        rate: Number(item.unitPrice),
        referenceType,
        referenceId: purchaseReturn.id,
        notes: purchaseReturn.reason || `Purchase Return ${purchaseReturn.returnNumber}`,
      });
    }

    if (stockLedgerEntries.length > 0) {
      await db.stockLedger.createMany({
        data: stockLedgerEntries,
      });

      await this.updateInventoryItems(stockLedgerEntries, db);
    }
  }

  private async updateInventoryItems(stockLedgerEntries: any[], txClient?: any) {
    const db = txClient ?? this.prisma;
    for (const entry of stockLedgerEntries) {
      const existingInventory = await db.inventoryItem.findFirst({
        where: {
          itemId: entry.itemId,
          warehouseId: entry.warehouseId,
          status: 'AVAILABLE',
        },
      });

      if (existingInventory) {
        const newQuantity = Number(existingInventory.quantity) + Number(entry.qty);
        await db.inventoryItem.update({
          where: { id: existingInventory.id },
          data: {
            quantity: Math.max(0, newQuantity),
          },
        });
      }
    }
  }
}