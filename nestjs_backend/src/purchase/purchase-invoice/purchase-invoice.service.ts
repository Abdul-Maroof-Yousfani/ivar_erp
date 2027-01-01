import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreatePurchaseInvoiceDto, UpdatePurchaseInvoiceDto } from './dto';
import { AccountingService } from '../../finance/accounting/accounting.service';
import { StockLedgerService } from '../../warehouse/stock-ledger/stock-ledger.service';
import { FinanceAccountConfigService } from '../../finance/finance-account-config/finance-account-config.service';
import { AccountRoleKey } from '../../finance/finance-account-config/dto/finance-account-config.dto';
import { MovementType, Prisma } from '@prisma/client';
import { generateNextJvNumber, generateNextFolioNumber } from '../../common/utils/voucher-number.util';
import { resolveManufacturingAccount } from '../../common/utils/production-accounting.util';

import { ActivityLogsService } from '../../activity-logs/activity-logs.service';
import { runInBackground } from '../../common/utils/run-in-background.util';

@Injectable()
export class PurchaseInvoiceService {
  constructor(
    private prisma: PrismaService,
    private accounting: AccountingService,
    private stockLedger: StockLedgerService,
    private financeConfig: FinanceAccountConfigService,
    private activityLogs: ActivityLogsService,
  ) {}

  async create(createDto: CreatePurchaseInvoiceDto, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    try {
      // Validate business rules
      await this.validateBusinessRules(createDto);

      // Calculate totals
      const { subtotal, taxAmount, totalAmount } = this.calculateTotals(createDto);

      // Derive invoiceType if not explicitly provided
      const invoiceType = createDto.invoiceType
        ?? (createDto.grnId ? 'GRN_BASED' : createDto.landedCostId ? 'LANDED_COST_BASED' : 'DIRECT');

      // Resolve true UUIDs for all items to fix legacy string IDs
      const resolvedItems = await Promise.all(createDto.items.map(async (item) => {
        const itemRecord = await this.prisma.item.findFirst({
          where: {
            OR: [
              { id: item.itemId },
              { itemId: item.itemId }
            ]
          },
          select: { id: true },
        });
        return {
          ...item,
          trueItemId: itemRecord ? itemRecord.id : item.itemId
        } as any;
      }));

      const created = await this.prisma.purchaseInvoice.create({
        data: {
          invoiceNumber: createDto.invoiceNumber,
          invoiceDate: new Date(createDto.invoiceDate),
          dueDate: createDto.dueDate ? new Date(createDto.dueDate) : null,
          supplierId: createDto.supplierId,
          grnId: createDto.grnId,
          landedCostId: createDto.landedCostId,
          warehouseId: createDto.warehouseId,
          invoiceType,
          purchaseType: createDto.purchaseType,
          subtotal,
          taxAmount,
          discountAmount: createDto.discountAmount || 0,
          totalAmount,
          remainingAmount: totalAmount,
          notes: createDto.notes,
          status: createDto.status || 'DRAFT',
          items: {
            create: resolvedItems.map((item: any) => {
              const lineTotal = item.quantity * item.unitPrice;
              const itemTaxAmount = lineTotal * (item.taxRate || 0) / 100;
              const itemDiscountAmount = lineTotal * (item.discountRate || 0) / 100;
              
              return {
                itemId: item.trueItemId,
                grnItemId: item.grnItemId,
                landedCostItemId: item.landedCostItemId,
                description: item.description,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                lineTotal: lineTotal - itemDiscountAmount + itemTaxAmount,
                taxRate: item.taxRate || 0,
                taxAmount: itemTaxAmount,
                discountRate: item.discountRate || 0,
                discountAmount: itemDiscountAmount,
                rollSize: item.rollSize,
              };
            }),
          },
        },
        include: {
          supplier: true,
          grn: true,
          landedCost: true,
          items: {
            include: {
              item: true,
            },
          },
        },
      });

      runInBackground(
        'Create Purchase Invoice',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'create',
          module: 'purchase-invoice',
          entity: 'PurchaseInvoice',
          entityId: created.id,
          description: `Created purchase invoice ${created.invoiceNumber}`,
          newValues: JSON.stringify(createDto),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'success',
        }),
      );

      return created;
    } catch (error: any) {
      runInBackground(
        'Create Purchase Invoice (Failure)',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'create',
          module: 'purchase-invoice',
          entity: 'PurchaseInvoice',
          description: 'Failed to create purchase invoice',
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

  async findAll(page = 1, limit = 10, filters?: any) {
    const skip = (page - 1) * limit;
    
    const where: any = {};
    if (filters?.supplierId) where.supplierId = filters.supplierId;
    if (filters?.status) where.status = filters.status;
    if (filters?.paymentStatus) where.paymentStatus = filters.paymentStatus;
    if (filters?.invoiceType) where.invoiceType = filters.invoiceType;
    if (filters?.purchaseType) where.purchaseType = filters.purchaseType;
    
    if (filters?.search) {
      where.OR = [
        { invoiceNumber: { contains: filters.search, mode: 'insensitive' } },
        { notes: { contains: filters.search, mode: 'insensitive' } },
        { supplier: { name: { contains: filters.search, mode: 'insensitive' } } },
      ];
    }

    const [invoices, total] = await Promise.all([
      this.prisma.purchaseInvoice.findMany({
        where,
        skip,
        take: limit,
        include: {
          supplier: true,
          grn: true,
          landedCost: true,
          items: {
          include: {
            item: {
              include: { category: true },
            },
          },
        },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.purchaseInvoice.count({ where }),
    ]);

    return {
      data: invoices,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string) {
    const invoice = await this.prisma.purchaseInvoice.findUnique({
      where: { id },
      include: {
        supplier: true,
        grn: {
          include: {
            items: {
          include: {
            item: {
              include: { category: true },
            },
          },
        },
          },
        },
        landedCost: {
          include: {
            items: {
          include: {
            item: {
              include: { category: true },
            },
          },
        },
          },
        },
        items: {
          include: {
            item: {
              include: { category: true },
            },
          },
        },
        paymentVouchers: {
          include: {
            paymentVoucher: true,
          },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException('Purchase Invoice not found');
    }

    return invoice;
  }

  async update(id: string, updateDto: UpdatePurchaseInvoiceDto, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    try {
      const existingInvoice = await this.findOne(id);

      if (existingInvoice.status === 'APPROVED' && updateDto.status !== 'CANCELLED') {
        throw new BadRequestException('Cannot modify approved invoice');
      }

      // If updating items, recalculate totals
      let updateData: any = { ...updateDto };

      if (updateDto.invoiceDate) {
        updateData.invoiceDate = new Date(updateDto.invoiceDate);
      }
      if (updateDto.dueDate) {
        updateData.dueDate = new Date(updateDto.dueDate);
      }
      
      if (updateDto.items) {
        const { subtotal, taxAmount, totalAmount } = this.calculateTotals(updateDto as CreatePurchaseInvoiceDto);
        updateData = {
          ...updateData,
          subtotal,
          taxAmount,
          totalAmount,
          remainingAmount: totalAmount - Number(existingInvoice.paidAmount),
        };

        // Delete existing items and create new ones
        await this.prisma.purchaseInvoiceItem.deleteMany({
          where: { purchaseInvoiceId: id },
        });
      }

      let finalUpdateData = { ...updateData };

      if (updateDto.items) {
        // Resolve true UUIDs for update items
        const resolvedItemsForUpdate = await Promise.all(updateDto.items.map(async (item) => {
          const itemRecord = await this.prisma.item.findFirst({
            where: {
              OR: [
                { id: item.itemId },
                { itemId: item.itemId }
              ]
            },
            select: { id: true },
          });
          return {
            ...item,
            trueItemId: itemRecord ? itemRecord.id : item.itemId
          } as any;
        }));

        finalUpdateData = {
          ...finalUpdateData,
          items: {
            create: resolvedItemsForUpdate.map((item: any) => {
              const lineTotal = item.quantity * item.unitPrice;
              const itemTaxAmount = lineTotal * (item.taxRate || 0) / 100;
              const itemDiscountAmount = lineTotal * (item.discountRate || 0) / 100;
              
              return {
                itemId: item.trueItemId,
                grnItemId: item.grnItemId,
                landedCostItemId: item.landedCostItemId,
                description: item.description,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                lineTotal: lineTotal - itemDiscountAmount + itemTaxAmount,
                taxRate: item.taxRate || 0,
                taxAmount: itemTaxAmount,
                discountRate: item.discountRate || 0,
                discountAmount: itemDiscountAmount,
                rollSize: item.rollSize,
              };
            }),
          }
        };
      }

      const updated = await this.prisma.purchaseInvoice.update({
        where: { id },
        data: finalUpdateData,
        include: {
          supplier: true,
          grn: true,
          landedCost: true,
          items: {
            include: {
              item: true,
            },
          },
        },
      });

      runInBackground(
        'Update Purchase Invoice',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'update',
          module: 'purchase-invoice',
          entity: 'PurchaseInvoice',
          entityId: id,
          description: `Updated purchase invoice ${updated.invoiceNumber}`,
          newValues: JSON.stringify(updateDto),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'success',
        }),
      );

      return updated;
    } catch (error: any) {
      runInBackground(
        'Update Purchase Invoice (Failure)',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'update',
          module: 'purchase-invoice',
          entity: 'PurchaseInvoice',
          entityId: id,
          description: 'Failed to update purchase invoice',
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

  /**
   * Delete a purchase invoice (soft delete for DRAFT invoices only)
   * Business Rules:
   * - Only DRAFT invoices can be deleted
   * - Invoices with payments cannot be deleted
   * - APPROVED invoices are protected from deletion
   */
  async remove(id: string, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    try {
      const invoice = await this.findOne(id);

      // Prevent deletion of approved invoices
      if (invoice.status === 'APPROVED') {
        throw new BadRequestException('Cannot delete approved invoice');
      }

      // Prevent deletion of invoices with payments
      if (Number(invoice.paidAmount) > 0) {
        throw new BadRequestException('Cannot delete invoice with payments');
      }

      const deleted = await this.prisma.purchaseInvoice.delete({
        where: { id },
      });

      runInBackground(
        'Delete Purchase Invoice',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'delete',
          module: 'purchase-invoice',
          entity: 'PurchaseInvoice',
          entityId: id,
          description: `Deleted purchase invoice ${deleted.invoiceNumber}`,
          oldValues: JSON.stringify(invoice),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'success',
        }),
      );

      return deleted;
    } catch (error: any) {
      runInBackground(
        'Delete Purchase Invoice (Failure)',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'delete',
          module: 'purchase-invoice',
          entity: 'PurchaseInvoice',
          entityId: id,
          description: 'Failed to delete purchase invoice',
          errorMessage: error?.message,
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'failure',
        }),
      );
      throw error;
    }
  }

  // Get VALUED GRNs for invoice creation (direct flow: no Landed Cost attached)
  async getValuedGrns() {
    // Direct flow GRNs: VALUED/RECEIVED status, no Landed Cost attached
    const grns = await this.prisma.goodsReceiptNote.findMany({
      where: {
        status: {
          in: ['VALUED', 'RECEIVED', 'APPROVED'],
        },
        landedCosts: {
          none: {},
        },
      },
      include: {
        items: {
          include: {
            purchaseInvoiceItems: true,
          },
        },
        purchaseOrder: {
          include: {
            vendor: true,
            items: {
              include: {
                item: true,
              },
            },
          },
        },
      },
    });

    const processedGrns = grns.map(grn => ({
      ...grn,
      items: grn.items.map(item => {
        // Calculate total invoiced quantity for this GRN item
        const invoicedQty = item.purchaseInvoiceItems.reduce(
          (sum, invoiceItem) => sum + Number(invoiceItem.quantity), 
          0
        );
        const availableQty = Number(item.receivedQty) - invoicedQty;

        // Find corresponding PO item to get unit price
        const poItem = grn.purchaseOrder?.items.find(poi => poi.itemId === item.itemId);
        const unitPrice = poItem ? Number(poItem.unitPrice) : 0;

        return {
          ...item,
          availableQty: Math.max(0, availableQty), // Ensure non-negative
          unitPrice, // Add unit price from PO
        };
      }).filter(item => item.availableQty > 0), // Only return items with available quantity
    })).filter(grn => grn.items.length > 0); // Only return GRNs with available items

    return processedGrns;
  }

  // Get available Landed Costs for invoice creation
  async getAvailableLandedCosts() {
    const landedCosts = await this.prisma.landedCost.findMany({
      where: {
        status: {
          in: ['DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'VALUED'],
        },
      },
      include: {
        items: true,
        supplier: true,
        grn: {
          include: {
            purchaseOrder: {
              include: {
                vendor: true,
              },
            },
          },
        },
      },
    });

    // Calculate available quantities for each Landed Cost item
    const processedLandedCosts = landedCosts.map(lc => ({
      ...lc,
      items: lc.items.map(item => ({
        ...item,
        availableQty: Number(item.qty),
      })),
    }));

    return processedLandedCosts;
  }

  private async validateBusinessRules(createDto: CreatePurchaseInvoiceDto) {
    // Check if GRN exists and has correct status
    if (createDto.grnId) {
      const grn = await this.prisma.goodsReceiptNote.findUnique({
        where: { id: createDto.grnId },
        include: { items: true },
      });

      if (!grn) {
        throw new BadRequestException('GRN not found');
      }

      if (grn.status !== 'VALUED') {
        throw new BadRequestException('GRN must be VALUED to create invoice');
      }

      // Validate quantities against GRN items
      for (const item of createDto.items) {
        if (item.grnItemId) {
          const grnItem = grn.items.find(gi => gi.id === item.grnItemId);
          if (!grnItem) {
            throw new BadRequestException(`GRN item ${item.grnItemId} not found`);
          }

          // Check if quantity exceeds available quantity
          const existingInvoiceQty = await this.getInvoicedQuantity(item.grnItemId, 'grn');
          const availableQty = Number(grnItem.receivedQty) - existingInvoiceQty;
          
          if (item.quantity > availableQty) {
            throw new BadRequestException(
              `Invoice quantity ${item.quantity} exceeds available quantity ${availableQty} for item ${item.itemId}`
            );
          }
        }
      }
    }

    // Check if Landed Cost exists and validate
    if (createDto.landedCostId) {
      const landedCost = await this.prisma.landedCost.findUnique({
        where: { id: createDto.landedCostId },
        include: { items: true },
      });

      if (!landedCost) {
        throw new BadRequestException('Landed Cost not found');
      }

      if (!landedCost.status || !['APPROVED', 'POSTED', 'SUBMITTED', 'DRAFT'].includes(landedCost.status)) {
        throw new BadRequestException('Landed Cost must have a valid status to create invoice');
      }

      // Validate quantities against Landed Cost items
      for (const item of createDto.items) {
        if (item.landedCostItemId) {
          const lcItem = landedCost.items.find(lci => lci.id === item.landedCostItemId);
          if (!lcItem) {
            throw new BadRequestException(`Landed Cost item ${item.landedCostItemId} not found`);
          }

          const existingInvoiceQty = await this.getInvoicedQuantity(item.landedCostItemId, 'landedCost');
          const availableQty = Number(lcItem.qty) - existingInvoiceQty;
          
          if (item.quantity > availableQty) {
            throw new BadRequestException(
              `Invoice quantity ${item.quantity} exceeds available quantity ${availableQty} for item ${item.itemId}`
            );
          }
        }
      }
    }

    // For DIRECT invoices — validate each item exists in master
    const isDirect = !createDto.grnId && !createDto.landedCostId;
    if (isDirect) {
      if (!createDto.warehouseId) {
        throw new BadRequestException('warehouseId is required for Direct Purchase Invoices');
      }
      const warehouse = await this.prisma.warehouse.findUnique({
        where: { id: createDto.warehouseId },
        select: { id: true },
      });
      if (!warehouse) {
        throw new BadRequestException('Warehouse not found');
      }
      for (const item of createDto.items) {
        const exists = await this.prisma.item.findFirst({
          where: { OR: [{ id: item.itemId }, { itemId: item.itemId }] },
          select: { id: true },
        });
        if (!exists) {
          throw new BadRequestException(`Item ${item.itemId} not found in master`);
        }
        if (item.quantity <= 0) {
          throw new BadRequestException(`Quantity must be greater than 0 for item ${item.itemId}`);
        }
        if (item.unitPrice <= 0) {
          throw new BadRequestException(`Unit price must be greater than 0 for item ${item.itemId}`);
        }
      }
    }

    // Check for duplicate invoice number
    const existingInvoice = await this.prisma.purchaseInvoice.findUnique({
      where: { invoiceNumber: createDto.invoiceNumber },
    });

    if (existingInvoice) {
      throw new BadRequestException('Invoice number already exists');
    }
  }

  private async getInvoicedQuantity(itemId: string, type: 'grn' | 'landedCost'): Promise<number> {
    const whereClause = type === 'grn' 
      ? { grnItemId: itemId }
      : { landedCostItemId: itemId };

    const result = await this.prisma.purchaseInvoiceItem.aggregate({
      where: whereClause,
      _sum: { quantity: true },
    });

    return Number(result._sum.quantity) || 0;
  }

  private calculateTotals(dto: CreatePurchaseInvoiceDto) {
    let subtotal = 0;
    let taxAmount = 0;

    for (const item of dto.items) {
      const lineTotal = item.quantity * item.unitPrice;
      const itemDiscountAmount = lineTotal * (item.discountRate || 0) / 100;
      const discountedAmount = lineTotal - itemDiscountAmount;
      const itemTaxAmount = discountedAmount * (item.taxRate || 0) / 100;

      subtotal = subtotal + discountedAmount;
      taxAmount = taxAmount + itemTaxAmount;
    }

    const totalDiscountAmount = dto.discountAmount || 0;
    const totalAmount = subtotal + taxAmount - totalDiscountAmount;

    return {
      subtotal,
      taxAmount,
      totalAmount,
    };
  }

  async getNextInvoiceNumber(): Promise<{ nextInvoiceNumber: string }> {
    const currentYear = new Date().getFullYear();
    const prefix = 'PI';
    
    const lastInvoice = await this.prisma.purchaseInvoice.findFirst({
      where: {
        invoiceNumber: {
          startsWith: `${prefix}-${currentYear}`,
        },
      },
      orderBy: {
        invoiceNumber: 'desc',
      },
    });

    let nextNumber = 1;
    if (lastInvoice) {
      const lastNumber = parseInt(lastInvoice.invoiceNumber.split('-').pop() || '0');
      nextNumber = lastNumber + 1;
    }

    const nextInvoiceNumber = `${prefix}-${currentYear}-${nextNumber.toString().padStart(4, '0')}`;
    return { nextInvoiceNumber };
  }

  async getSummary(supplierId?: string) {
    const where = supplierId ? { supplierId } : {};
    
    const [
      totalInvoices,
      draftInvoices,
      approvedInvoices,
      totalAmount,
      paidAmount,
      pendingAmount,
    ] = await Promise.all([
      this.prisma.purchaseInvoice.count({ where }),
      this.prisma.purchaseInvoice.count({ where: { ...where, status: 'DRAFT' } }),
      this.prisma.purchaseInvoice.count({ where: { ...where, status: 'APPROVED' } }),
      this.prisma.purchaseInvoice.aggregate({
        where,
        _sum: { totalAmount: true },
      }),
      this.prisma.purchaseInvoice.aggregate({
        where,
        _sum: { paidAmount: true },
      }),
      this.prisma.purchaseInvoice.aggregate({
        where,
        _sum: { remainingAmount: true },
      }),
    ]);

    return {
      totalInvoices,
      draftInvoices,
      approvedInvoices,
      totalAmount: totalAmount._sum.totalAmount || 0,
      paidAmount: paidAmount._sum.paidAmount || 0,
      pendingAmount: pendingAmount._sum.remainingAmount || 0,
    };
  }

  async approve(id: string, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    try {
      const invoice = await this.findOne(id);

      if (invoice.status === 'APPROVED' || invoice.status === 'CANCELLED') {
        throw new BadRequestException('Invoice is already approved or cancelled');
      }

      // Fetch supplier with linked payable accounts
      const supplier = await this.prisma.supplier.findUnique({
        where: { id: invoice.supplierId },
        include: { chartOfAccounts: { select: { id: true, code: true, name: true, parentId: true } } },
      });

      return this.prisma.$transaction(async (tx) => {
        const updated = await tx.purchaseInvoice.update({
          where: { id },
          data: { status: 'APPROVED' },
          include: { supplier: true, grn: true, landedCost: true, items: true },
        });

        const totalAmount = Number(invoice.totalAmount);
        const invoiceDate = invoice.invoiceDate ? new Date(invoice.invoiceDate) : new Date();

        // ── 1. Resolve Debit Account(s) — Fabric/Accessories Current Assets or Purchases ──
        const debitBuckets = await this.resolvePurchaseDebitBuckets(tx, invoice);

        // ── 2. Resolve Account 20 - Payables (Credit) and Sub-Account (Vendor Name) ──
        const payables = await this.resolvePayablesAccount(tx, invoice.supplierId, supplier);

        let createdJv: any = null;

        if (debitBuckets.length > 0 && payables.accountId && totalAmount > 0) {
          const sequentialJvNo = await generateNextJvNumber(tx, invoiceDate);
          const sequentialFolio = await generateNextFolioNumber(tx, invoiceDate);
          const jvDescription = `Direct Purchase Invoice: ${invoice.invoiceNumber} - ${supplier?.name || 'Vendor'} (${(invoice as any).purchaseType || 'Purchases'})`;

          const debitJvLines = debitBuckets.map((b) => ({
            accountId: b.accountId,
            tagAccountId: b.tagAccountId || null,
            debit: Number(b.amount.toFixed(2)),
            credit: 0,
            narration: `${b.label}: ${(invoice as any).purchaseType || 'General'} (Inv #${invoice.invoiceNumber})`,
            refBillNo: invoice.invoiceNumber,
            taxType: 'Taxable',
          }));

          const creditJvLine = {
            accountId: payables.accountId,
            tagAccountId: payables.tagAccountId || null,
            debit: 0,
            credit: totalAmount,
            narration: `Payable to ${supplier?.name || 'Vendor'} (Inv #${invoice.invoiceNumber})`,
            refBillNo: invoice.invoiceNumber,
            taxType: 'Taxable',
          };

          // Create Journal Voucher document
          createdJv = await tx.journalVoucher.create({
            data: {
              jvNo: sequentialJvNo,
              folio: sequentialFolio,
              jvDate: invoiceDate,
              description: jvDescription,
              status: 'approved',
              details: {
                create: [...debitJvLines, creditJvLine],
              },
            },
            include: { details: true },
          });

          // Post to General Ledger (AccountTransaction)
          await this.accounting.postLines(
            [
              ...debitJvLines.map((l) => ({
                accountId: l.accountId,
                tagAccountId: l.tagAccountId || undefined,
                debit: l.debit,
                credit: 0,
                narration: l.narration,
                refBillNo: l.refBillNo,
                taxType: l.taxType,
              })),
              {
                accountId: payables.accountId,
                tagAccountId: payables.tagAccountId || undefined,
                debit: 0,
                credit: totalAmount,
                narration: creditJvLine.narration,
                refBillNo: invoice.invoiceNumber,
                taxType: 'Taxable',
              },
            ],
            {
              sourceType: 'JOURNAL_VOUCHER',
              sourceId: createdJv.id,
              sourceRef: createdJv.jvNo,
              description: jvDescription,
              transactionDate: invoiceDate,
            },
            tx,
          );
        }

        // ── Write supplier ledger credit entry ───────────────────────────────
        const supplierForLedger = await tx.supplier.findUnique({
          where: { id: invoice.supplierId },
          select: { currentBalance: true, advanceBalance: true },
        });
        if (supplierForLedger) {
          const newBalance = Number(supplierForLedger.currentBalance) + totalAmount;
          await tx.supplierLedger.create({
            data: {
              supplierId: invoice.supplierId,
              entryDate: new Date(),
              entryType: 'PURCHASE_INVOICE',
              sourceId: id,
              sourceRef: invoice.invoiceNumber,
              description: `Purchase Invoice approved`,
              debit: 0,
              credit: totalAmount,
              balanceAfter: newBalance,
              advanceDebit: 0,
              advanceCredit: 0,
              advanceBalance: Number(supplierForLedger.advanceBalance),
            },
          });
          await tx.supplier.update({
            where: { id: invoice.supplierId },
            data: { currentBalance: newBalance },
          });
        }

        // ── DIRECT invoice: update warehouse inventory on approval ────────────
        if ((invoice as any).invoiceType === 'DIRECT' && (invoice as any).warehouseId) {
          const warehouseId = (invoice as any).warehouseId as string;
          for (const item of invoice.items) {
            const rollSize = item.rollSize && Number(item.rollSize) > 0 ? Number(item.rollSize) : 1;
            const qty = new Prisma.Decimal(item.quantity).mul(rollSize);
            const unitPrice = new Prisma.Decimal(item.unitPrice).div(rollSize);

            // Compute and persist weighted average unitCost so Fabric/Accessories issues always know true cost
            const currentStockAgg = await tx.inventoryItem.aggregate({
              where: { warehouseId, locationId: null, itemId: item.itemId, status: 'AVAILABLE' },
              _sum: { quantity: true },
            });
            const oldQty = currentStockAgg._sum.quantity || new Prisma.Decimal(0);
            const currentItemCost = new Prisma.Decimal((item as any).item?.unitCost || 0);
            const newTotalQty = oldQty.plus(qty);
            const weightedAvg = newTotalQty.gt(0) && qty.gt(0)
              ? oldQty.mul(currentItemCost).plus(qty.mul(unitPrice)).div(newTotalQty)
              : unitPrice;

            if (unitPrice.gt(0)) {
              await tx.item.update({
                where: { id: item.itemId },
                data: { unitCost: weightedAvg.toNumber() },
              });
              await tx.tenantItemSetting.upsert({
                where: { itemId: item.itemId },
                create: { itemId: item.itemId, averageCost: weightedAvg },
                update: { averageCost: weightedAvg },
              });
            }

            // Stock ledger entry (INBOUND)
            await this.stockLedger.createEntry(
              {
                itemId: item.itemId,
                warehouseId,
                supplierId: invoice.supplierId,
                qty: qty.toNumber(),
                movementType: MovementType.INBOUND,
                referenceType: 'PURCHASE_INVOICE',
                referenceId: id,
                rate: unitPrice,
                notes: `Purchase Invoice ${invoice.invoiceNumber}`,
              },
              tx,
            );

            // Upsert InventoryItem (warehouse stock)
            const existing = await tx.inventoryItem.findFirst({
              where: { warehouseId, locationId: null, itemId: item.itemId, status: 'AVAILABLE' },
            });
            if (existing) {
              await tx.inventoryItem.update({
                where: { id: existing.id },
                data: { quantity: { increment: qty } },
              });
            } else {
              await tx.inventoryItem.create({
                data: { warehouseId, locationId: null, itemId: item.itemId, quantity: qty, status: 'AVAILABLE' },
              });
            }
          }
        }

        runInBackground(
          'Approve Purchase Invoice',
          this.activityLogs.log({
            userId: ctx?.userId,
            action: 'update',
            module: 'purchase-invoice',
            entity: 'PurchaseInvoice',
            entityId: id,
            description: `Approved purchase invoice ${updated.invoiceNumber}`,
            newValues: JSON.stringify({ status: 'APPROVED' }),
            ipAddress: ctx?.ipAddress,
            userAgent: ctx?.userAgent,
            status: 'success',
          }),
        );

        return updated;
      });
    } catch (error: any) {
      runInBackground(
        'Approve Purchase Invoice (Failure)',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'update',
          module: 'purchase-invoice',
          entity: 'PurchaseInvoice',
          entityId: id,
          description: 'Failed to approve purchase invoice',
          errorMessage: error?.message,
          newValues: JSON.stringify({ status: 'APPROVED' }),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'failure',
        }),
      );
      throw error;
    }
  }

  async cancel(id: string, reason?: string, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
    try {
      const invoice = await this.findOne(id);

      if (invoice.status === 'CANCELLED') {
        throw new BadRequestException('Invoice is already cancelled');
      }

      if (Number(invoice.paidAmount) > 0) {
        throw new BadRequestException('Cannot cancel invoice with payments');
      }

      return this.prisma.$transaction(async (tx) => {
        // If invoice was approved, reverse the journal entries and cancel the auto JV
        if (invoice.status === 'APPROVED') {
          const totalAmount = Number(invoice.totalAmount);
          const purchases = await this.resolvePurchasesAccount(tx, (invoice as any).purchaseType);
          const payables = await this.resolvePayablesAccount(tx, invoice.supplierId);

          // 1. Find and cancel linked Journal Voucher if exists
          const linkedJv = await tx.journalVoucher.findFirst({
            where: {
              OR: [
                { description: { contains: invoice.invoiceNumber } },
                { details: { some: { refBillNo: invoice.invoiceNumber } } },
              ],
              status: 'approved',
            },
            include: { details: true },
          });

          if (linkedJv) {
            await tx.journalVoucher.update({
              where: { id: linkedJv.id },
              data: { status: 'cancelled' },
            });

            const originalLines = linkedJv.details.map((d: any) => ({
              accountId: d.accountId,
              tagAccountId: d.tagAccountId || undefined,
              debit: Number(d.debit),
              credit: Number(d.credit),
              narration: d.narration || undefined,
              refBillNo: d.refBillNo || undefined,
            }));

            await this.accounting.reverseLines(originalLines, {
              sourceType: 'JOURNAL_VOUCHER',
              sourceId: linkedJv.id,
              sourceRef: linkedJv.jvNo,
              description: `Purchase Invoice cancelled: ${invoice.invoiceNumber}`,
              transactionDate: new Date(),
            }, tx);
          } else if (purchases.accountId && payables.accountId && totalAmount > 0) {
            const originalLines = [
              {
                accountId: purchases.accountId,
                tagAccountId: purchases.tagAccountId || undefined,
                debit: totalAmount,
                credit: 0,
              },
              {
                accountId: payables.accountId,
                tagAccountId: payables.tagAccountId || undefined,
                debit: 0,
                credit: totalAmount,
              },
            ];

            await this.accounting.reverseLines(originalLines, {
              sourceType: 'JOURNAL_VOUCHER',
              sourceId: id,
              sourceRef: invoice.invoiceNumber,
              description: `Purchase Invoice cancelled: ${invoice.invoiceNumber}`,
              transactionDate: new Date(),
            }, tx);
          }

          // ── DIRECT invoice: reverse warehouse inventory on cancellation ──────
          if ((invoice as any).invoiceType === 'DIRECT' && (invoice as any).warehouseId) {
            const warehouseId = (invoice as any).warehouseId as string;
            for (const item of invoice.items) {
              const rollSize = item.rollSize && Number(item.rollSize) > 0 ? Number(item.rollSize) : 1;
              const qtyDelta = new Prisma.Decimal(item.quantity).mul(rollSize);
              const qty = qtyDelta.negated();
              const unitPrice = new Prisma.Decimal(item.unitPrice).div(rollSize);

              // OUTBOUND ledger entry to reverse the INBOUND
              await this.stockLedger.createEntry(
                {
                  itemId: item.itemId,
                  warehouseId,
                  supplierId: invoice.supplierId,
                  qty: qty.toNumber(),
                  movementType: MovementType.OUTBOUND,
                  referenceType: 'PURCHASE_INVOICE_CANCEL',
                  referenceId: id,
                  rate: unitPrice,
                  allowNegativeStock: true,
                  notes: `Cancelled Purchase Invoice ${invoice.invoiceNumber}`,
                },
                tx,
              );

              // Decrement InventoryItem
              const existing = await tx.inventoryItem.findFirst({
                where: { warehouseId, locationId: null, itemId: item.itemId, status: 'AVAILABLE' },
              });
              if (existing) {
                await tx.inventoryItem.update({
                  where: { id: existing.id },
                  data: { quantity: { decrement: qtyDelta } },
                });
              }
            }
          }
        }

        const updated = await tx.purchaseInvoice.update({
          where: { id },
          data: {
            status: 'CANCELLED',
            ...(reason && { notes: `${invoice.notes || ''}\nCancellation Reason: ${reason}` }),
          },
          include: { supplier: true, grn: true, landedCost: true, items: true },
        });

        runInBackground(
          'Cancel Purchase Invoice',
          this.activityLogs.log({
            userId: ctx?.userId,
            action: 'update',
            module: 'purchase-invoice',
            entity: 'PurchaseInvoice',
            entityId: id,
            description: `Cancelled purchase invoice ${invoice.invoiceNumber}. Reason: ${reason || 'N/A'}`,
            newValues: JSON.stringify({ status: 'CANCELLED', cancellationReason: reason }),
            ipAddress: ctx?.ipAddress,
            userAgent: ctx?.userAgent,
            status: 'success',
          }),
        );

        return updated;
      });
    } catch (error: any) {
      runInBackground(
        'Cancel Purchase Invoice (Failure)',
        this.activityLogs.log({
          userId: ctx?.userId,
          action: 'update',
          module: 'purchase-invoice',
          entity: 'PurchaseInvoice',
          entityId: id,
          description: `Failed to cancel purchase invoice. Reason: ${reason || 'N/A'}`,
          errorMessage: error?.message,
          newValues: JSON.stringify({ status: 'CANCELLED', cancellationReason: reason }),
          ipAddress: ctx?.ipAddress,
          userAgent: ctx?.userAgent,
          status: 'failure',
        }),
      );
      throw error;
    }
  }

  /**
   * Resolve Debit Account(s) for a Purchase Invoice:
   * - Fabric items / 'FABRIC PURCHASED' -> Current Asset (FABRIC_ASSET / 35010003 FABRIC)
   * - Accessory items / 'ACCESSORIES PURCHASED' -> Current Asset (ACCESSORIES_ASSET / 35010004 ACCESSORIES)
   * - All other purchases -> Configured Purchases Expense account (6002 / PURCHASES_LOCAL, never Income code 50!)
   */
  private async resolvePurchaseDebitBuckets(
    tx: any,
    invoice: any,
  ): Promise<Array<{ accountId: string; tagAccountId?: string | null; amount: number; label: string }>> {
    const totalAmount = Number(invoice.totalAmount || 0);
    if (totalAmount <= 0) return [];

    const purchaseTypeNorm = ((invoice as any).purchaseType || '').trim().toUpperCase();
    const invoiceTypeNorm = ((invoice as any).invoiceType || '').trim().toUpperCase();
    const isHeaderFabric = purchaseTypeNorm === 'FABRIC PURCHASED';
    const isHeaderAccessories = purchaseTypeNorm === 'ACCESSORIES PURCHASED';

    // CMT & B-Grade Refresh Production Invoices clear the accrued balance in WIP Vendor Stock
    // (ProductionBatch / B-Grade Refresh already capitalized the labor into Finished Goods / B-Grade Stock)
    if (
      invoiceTypeNorm === 'PRODUCTION_CMT' ||
      purchaseTypeNorm === 'CMT_STITCHING' ||
      invoiceTypeNorm === 'PRODUCTION_REFRESH' ||
      purchaseTypeNorm === 'REFRESH_CMT'
    ) {
      const wipAccountId = await resolveManufacturingAccount(
        tx,
        this.financeConfig,
        AccountRoleKey.WIP_VENDOR_STOCK,
      );
      if (wipAccountId) {
        const isRefresh =
          invoiceTypeNorm === 'PRODUCTION_REFRESH' || purchaseTypeNorm === 'REFRESH_CMT';
        return [
          {
            accountId: wipAccountId,
            tagAccountId: null,
            amount: totalAmount,
            label: isRefresh
              ? 'WIP Vendor Stock (Refresh CMT Clearing)'
              : 'WIP Vendor Stock (CMT Clearing)',
          },
        ];
      }
    }

    const fabricAssetId =
      (await this.financeConfig.resolveAccountOptional(AccountRoleKey.FABRIC_ASSET, tx)) ||
      (await tx.chartOfAccount.findFirst({
        where: { OR: [{ code: '35010003' }, { name: { equals: 'FABRIC', mode: 'insensitive' } }], type: 'ASSET', isGroup: false, isActive: true },
        select: { id: true },
      }))?.id ||
      null;

    const accessoriesAssetId =
      (await this.financeConfig.resolveAccountOptional(AccountRoleKey.ACCESSORIES_ASSET, tx)) ||
      (await tx.chartOfAccount.findFirst({
        where: { OR: [{ code: '35010004' }, { name: { equals: 'ACCESSORIES', mode: 'insensitive' } }], type: 'ASSET', isGroup: false, isActive: true },
        select: { id: true },
      }))?.id ||
      null;

    const defaultPurchases = await this.resolvePurchasesAccount(tx, (invoice as any).purchaseType);

    const items = invoice.items || [];
    if (items.length === 0) {
      if (isHeaderFabric && fabricAssetId) {
        return [{ accountId: fabricAssetId, tagAccountId: null, amount: totalAmount, label: 'Fabric Asset' }];
      }
      if (isHeaderAccessories && accessoriesAssetId) {
        return [{ accountId: accessoriesAssetId, tagAccountId: null, amount: totalAmount, label: 'Accessories Asset' }];
      }
      return defaultPurchases.accountId
        ? [{ accountId: defaultPurchases.accountId, tagAccountId: defaultPurchases.tagAccountId || null, amount: totalAmount, label: 'Purchase' }]
        : [];
    }

    const lineSum = items.reduce((s: number, it: any) => s + Number(it.lineTotal || 0), 0);
    const scale = lineSum > 0 ? totalAmount / lineSum : 1;

    const buckets = new Map<string, { accountId: string; tagAccountId?: string | null; amount: number; label: string }>();
    const addBucket = (accountId: string | null, tagAccountId: string | null, amount: number, label: string) => {
      if (!accountId || amount <= 0) return;
      const key = `${accountId}::${tagAccountId || ''}`;
      const existing = buckets.get(key);
      if (existing) existing.amount += amount;
      else buckets.set(key, { accountId, tagAccountId, amount, label });
    };

    for (const invItem of items) {
      const scaledAmt = Number(invItem.lineTotal || 0) * scale;
      const iType = (invItem.item?.itemType || '').toUpperCase();
      const catName = (invItem.item?.category?.name || '').trim().toLowerCase();

      if ((iType === 'RAW_FABRIC' || isHeaderFabric) && fabricAssetId) {
        addBucket(fabricAssetId, null, scaledAmt, 'Fabric Asset');
      } else if (
        (iType === 'ACCESSORY' || ['accessories', 'accessory'].includes(catName) || isHeaderAccessories) &&
        accessoriesAssetId
      ) {
        addBucket(accessoriesAssetId, null, scaledAmt, 'Accessories Asset');
      } else if (defaultPurchases.accountId) {
        addBucket(defaultPurchases.accountId, defaultPurchases.tagAccountId || null, scaledAmt, 'Purchase');
      }
    }

    const list = Array.from(buckets.values());
    if (list.length > 0) {
      // Fix any floating point rounding cent difference on the last bucket so sum === totalAmount
      const roundedSum = list.reduce((s, b) => s + Number(b.amount.toFixed(2)), 0);
      const diff = Number((totalAmount - roundedSum).toFixed(2));
      if (Math.abs(diff) > 0) {
        list[list.length - 1].amount = Number((list[list.length - 1].amount + diff).toFixed(2));
      }
    }
    return list;
  }

  /**
   * Helper to resolve Purchases Control Account (6002 / PURCHASES_LOCAL) and optional Sub-Account.
   * Note: Explicitly excludes INCOME accounts so code '50' (OTHER OPERATING INCOME in IVAR COA) is never debited!
   */
  private async resolvePurchasesAccount(
    tx: any,
    purchaseType?: string | null,
  ): Promise<{ accountId: string; tagAccountId?: string | null }> {
    let controlAccount: any = null;

    const configuredPurchaseId = await this.financeConfig.resolveAccountOptional(AccountRoleKey.PURCHASES_LOCAL, tx);
    if (configuredPurchaseId) {
      controlAccount = await tx.chartOfAccount.findUnique({
        where: { id: configuredPurchaseId },
        select: { id: true, code: true, name: true, type: true },
      });
    }

    if (!controlAccount) {
      controlAccount = await tx.chartOfAccount.findFirst({
        where: {
          type: { in: ['EXPENSE', 'ASSET'] },
          OR: [
            { code: '60020002' },
            { code: '6002' },
            { name: { contains: 'Purchases (Cost of Goods)', mode: 'insensitive' } },
            { name: { equals: 'PURCHASES LOCAL', mode: 'insensitive' } },
            { name: { equals: 'Purchases', mode: 'insensitive' } },
          ],
          isGroup: false,
          isActive: true,
        },
        select: { id: true, code: true, name: true, type: true },
      });
    }

    // 2. Find non-INCOME Sub Account matching purchase category / purchaseType
    let categoryAccount: any = null;
    if (purchaseType) {
      categoryAccount = await tx.chartOfAccount.findFirst({
        where: {
          name: { equals: purchaseType.trim(), mode: 'insensitive' },
          type: { not: 'INCOME' },
          isActive: true,
        },
        select: { id: true, parentId: true, code: true, name: true, type: true },
      });
    }

    if (controlAccount && categoryAccount && categoryAccount.id !== controlAccount.id) {
      return {
        accountId: controlAccount.id,
        tagAccountId: categoryAccount.id,
      };
    } else if (categoryAccount && !(categoryAccount as any).isGroup) {
      return {
        accountId: categoryAccount.id,
        tagAccountId: null,
      };
    } else if (controlAccount) {
      return {
        accountId: controlAccount.id,
        tagAccountId: null,
      };
    }

    const defaultExpense = await tx.chartOfAccount.findFirst({
      where: { type: 'EXPENSE', isGroup: false, isActive: true },
      select: { id: true },
    });

    return {
      accountId: defaultExpense?.id || '',
      tagAccountId: null,
    };
  }

  /**
   * Helper to resolve Account Code 20 - Payables Control Account and Sub-Account (Vendor Name)
   */
  private async resolvePayablesAccount(
    tx: any,
    supplierId: string,
    supplierData?: any,
  ): Promise<{ accountId: string; tagAccountId?: string | null }> {
    const supplier = supplierData || await tx.supplier.findUnique({
      where: { id: supplierId },
      include: { chartOfAccounts: { select: { id: true, code: true, name: true, parentId: true } } },
    });

    // 1. Find Payables control account (Code 20 or matching 'Payables (Creditors)')
    let controlAccount: any = await tx.chartOfAccount.findFirst({
      where: {
        OR: [
          { code: '20' },
          { code: { startsWith: '20' } },
          { name: { contains: 'Payables (Creditors)', mode: 'insensitive' } },
          { name: { equals: 'Payables', mode: 'insensitive' } },
          { name: { contains: 'BILLS PAYABLE', mode: 'insensitive' } },
          { name: { contains: 'A/P PARTIES', mode: 'insensitive' } },
        ],
        isActive: true,
      },
      select: { id: true, code: true, name: true },
    });

    // 2. Find Sub Account for Vendor
    let vendorAccount: any = null;

    if (supplier?.chartOfAccounts?.length) {
      vendorAccount = supplier.chartOfAccounts[0];
    }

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
        where: {
          name: { contains: supplier.name, mode: 'insensitive' },
          isActive: true,
        },
        select: { id: true, code: true, name: true, parentId: true },
      });
    }

    if (controlAccount && vendorAccount) {
      return {
        accountId: controlAccount.id,
        tagAccountId: vendorAccount.id,
      };
    } else if (vendorAccount) {
      return {
        accountId: vendorAccount.id,
        tagAccountId: null,
      };
    } else if (controlAccount) {
      return {
        accountId: controlAccount.id,
        tagAccountId: null,
      };
    }

    const defaultLiability = await tx.chartOfAccount.findFirst({
      where: { type: 'LIABILITY', isActive: true },
      select: { id: true },
    });

    return {
      accountId: defaultLiability?.id || '',
      tagAccountId: null,
    };
  }
}