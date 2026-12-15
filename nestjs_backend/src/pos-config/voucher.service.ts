import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { ShopifyService } from '../shopify/shopify.service';
import { ActivityLogsService } from '../activity-logs/activity-logs.service';
import { runInBackground } from '../common/utils/run-in-background.util';

export type VoucherType = 'GIFT' | 'EXCHANGE' | 'CREDIT' | 'CORPORATE' | 'OUTLET_GIFT' | 'REFUND' | 'SHOPIFY';

// Code format per type:
//   GIFT        → GFT-XXXXXX
//   EXCHANGE    → EXC-XXXXXX
//   CREDIT      → CRD-XXXXXX
//   CORPORATE   → CRP-XXXXXX
//   OUTLET_GIFT → OGT-XXXXXX
//   REFUND      → RFD-XXXXXX
//   SHOPIFY     → SHP-XXXXXX
function generateCode(type: VoucherType): string {
    const prefix: Record<VoucherType, string> = {
        GIFT: 'GFT',
        EXCHANGE: 'EXC',
        CREDIT: 'CRD',
        CORPORATE: 'CRP',
        OUTLET_GIFT: 'OGT',
        REFUND: 'RFD',
        SHOPIFY: 'SHP',
    };
    const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
    return `${prefix[type]}-${rand}`;
}

@Injectable()
export class VoucherService {
    constructor(
        private prisma: PrismaService,
        private activityLogs: ActivityLogsService,
        private shopifyService: ShopifyService,
    ) {}

    // ── List vouchers (admin) ─────────────────────────────────────
    async listVouchers(filters?: {
        voucherType?: string;
        locationId?: string;
        isActive?: boolean;
        search?: string;
        includeVoided?: boolean;
    }) {
        try {
            const where: any = {};
            if (!filters?.includeVoided) {
                where.isDeleted = false;
            }
            if (filters?.voucherType) where.voucherType = filters.voucherType;
            if (filters?.isActive !== undefined) where.isActive = filters.isActive;
            if (filters?.search) {
                where.OR = [
                    { code: { contains: filters.search, mode: 'insensitive' } },
                    { description: { contains: filters.search, mode: 'insensitive' } },
                    { companyName: { contains: filters.search, mode: 'insensitive' } },
                ];
            }
            if (filters?.locationId) {
                where.OR = [
                    { locations: { some: { locationId: filters.locationId } } },
                    { locations: { none: {} } }, // no restriction = all locations
                ];
            }

            const vouchers = await this.prisma.voucher.findMany({
                where,
                include: {
                    locations: { include: { location: { select: { id: true, name: true, code: true } } } },
                    redemptions: {
                        select: {
                            amountUsed: true,
                            orderId: true,
                            createdAt: true,
                            order: {
                                select: {
                                    id: true,
                                    orderNumber: true,
                                    locationId: true,
                                },
                            },
                        },
                    },
                    claims: {
                        select: {
                            claimNumber: true,
                            salesOrder: {
                                select: {
                                    id: true,
                                    orderNumber: true,
                                    locationId: true,
                                },
                            },
                        },
                    },
                    shopifyItems: true,
                },
                orderBy: { createdAt: 'desc' },
            });

            // Collect potential sourceOrderIds (UUID format or not)
            const potentialOrderIds = vouchers
                .map((v) => v.sourceOrderId)
                .filter((id): id is string => !!id && id.length > 20);

            const sourceOrders = potentialOrderIds.length > 0
                ? await this.prisma.salesOrder.findMany({
                    where: { id: { in: potentialOrderIds } },
                    select: { id: true, orderNumber: true, returnNumber: true, refundNumber: true, locationId: true },
                })
                : [];

            const sourceOrderMap = new Map(sourceOrders.map((o) => [o.id, o]));

            // Fetch PosReturn records by voucherCode for accurate per-return invoice & original outlet traceability
            const returnVoucherCodes = vouchers
                .filter((v) => v.voucherType === 'EXCHANGE' || v.voucherType === 'REFUND')
                .map((v) => v.code)
                .filter(Boolean);

            const posReturns = returnVoucherCodes.length > 0
                ? await this.prisma.posReturn.findMany({
                    where: { voucherCode: { in: returnVoucherCodes } },
                    select: {
                        voucherCode: true,
                        returnNumber: true,
                        orderNumber: true,
                        locationId: true,
                        originalLocationId: true,
                    },
                })
                : [];

            const posReturnByCode = new Map(
                posReturns.filter((r) => !!r.voucherCode).map((r) => [r.voucherCode!, r]),
            );

            // Collect all unique location IDs needed
            const locationIdsToFetch = new Set<string>();
            vouchers.forEach((v) => {
                if (v.issuedByLocationId) locationIdsToFetch.add(v.issuedByLocationId);
                v.redemptions?.forEach((r) => {
                    if (r.order?.locationId) locationIdsToFetch.add(r.order.locationId);
                });
                if (v.sourceOrderId && sourceOrderMap.has(v.sourceOrderId)) {
                    const srcLoc = sourceOrderMap.get(v.sourceOrderId)?.locationId;
                    if (srcLoc) locationIdsToFetch.add(srcLoc);
                }
                const pr = posReturnByCode.get(v.code);
                if (pr?.locationId) locationIdsToFetch.add(pr.locationId);
                if (pr?.originalLocationId) locationIdsToFetch.add(pr.originalLocationId);
                v.claims?.forEach((c) => {
                    if (c.salesOrder?.locationId) locationIdsToFetch.add(c.salesOrder.locationId);
                });
            });

            const fetchedLocations = locationIdsToFetch.size > 0
                ? await this.prisma.location.findMany({
                    where: { id: { in: Array.from(locationIdsToFetch) } },
                    select: { id: true, name: true, code: true },
                })
                : [];

            const locationMap = new Map(fetchedLocations.map((l) => [l.id, l]));

            const enrichedVouchers = vouchers.map((v) => {
                const posReturn = posReturnByCode.get(v.code);
                const srcOrd = v.sourceOrderId ? sourceOrderMap.get(v.sourceOrderId) : undefined;

                // 1. Resolve Invoice / Source (Shopify Order ID or Sale / Return Invoice # or Claim #)
                let invoiceNumber = '-';
                let originalOrderNumber: string | undefined;
                if (v.voucherType === 'SHOPIFY') {
                    invoiceNumber = v.sourceOrderId || (v.shopifyItems && v.shopifyItems.length > 0 ? v.shopifyItems[0].orderId : '') || '-';
                } else if (v.claims && v.claims.length > 0) {
                    invoiceNumber = v.claims.map((c) => c.claimNumber).join(', ');
                    if (v.claims[0].salesOrder?.orderNumber) {
                        originalOrderNumber = v.claims[0].salesOrder.orderNumber;
                    }
                } else if (posReturn) {
                    invoiceNumber = posReturn.returnNumber || posReturn.orderNumber || '-';
                    originalOrderNumber = posReturn.orderNumber || srcOrd?.orderNumber;
                } else if (srcOrd) {
                    invoiceNumber = srcOrd.returnNumber || srcOrd.refundNumber || srcOrd.orderNumber || v.sourceOrderId!;
                    if (srcOrd.returnNumber || srcOrd.refundNumber) {
                        originalOrderNumber = srcOrd.orderNumber;
                    }
                } else if (v.sourceOrderId) {
                    invoiceNumber = v.sourceOrderId;
                }

                // 2. Resolve Issued Location (physical outlet) and Original Sale Location (for cross-outlet returns)
                let issuedLocation = v.issuedByLocationId ? locationMap.get(v.issuedByLocationId) || null : null;
                if (!issuedLocation && posReturn?.locationId) {
                    issuedLocation = locationMap.get(posReturn.locationId) || null;
                }
                if (!issuedLocation && srcOrd?.locationId) {
                    issuedLocation = locationMap.get(srcOrd.locationId) || null;
                }
                if (!issuedLocation && v.claims && v.claims.length > 0) {
                    const claimLocId = v.claims[0].salesOrder?.locationId;
                    if (claimLocId) issuedLocation = locationMap.get(claimLocId) || null;
                }
                if (!issuedLocation && v.locations && v.locations.length === 1 && v.locations[0].location) {
                    issuedLocation = v.locations[0].location;
                }

                const origLocId =
                    posReturn?.originalLocationId ||
                    srcOrd?.locationId ||
                    (v.claims && v.claims.length > 0 ? v.claims[0].salesOrder?.locationId : undefined);
                const originalLocation = origLocId ? locationMap.get(origLocId) || null : null;

                // 3. Resolve Redeemed Location and Order
                let redeemedLocation: string | null = null;
                let redeemedInvoice = '-';
                if (v.isRedeemed && v.redemptions && v.redemptions.length > 0) {
                    const redLocNames = new Set<string>();
                    const redOrderNumbers = new Set<string>();
                    v.redemptions.forEach((r) => {
                        if (r.order?.locationId && locationMap.has(r.order.locationId)) {
                            const loc = locationMap.get(r.order.locationId)!;
                            redLocNames.add(`${loc.name} (${loc.code})`);
                        }
                        if (r.order?.orderNumber) {
                            redOrderNumbers.add(r.order.orderNumber);
                        }
                    });
                    if (redLocNames.size > 0) {
                        redeemedLocation = Array.from(redLocNames).join(', ');
                    }
                    if (redOrderNumbers.size > 0) {
                        redeemedInvoice = Array.from(redOrderNumbers).join(', ');
                    }
                }

                return {
                    ...v,
                    invoiceNumber,
                    originalOrderNumber,
                    originalLocation,
                    issuedByLocation: issuedLocation,
                    redeemedLocation: redeemedLocation || (v.isRedeemed ? 'Redeemed' : '—'),
                    redeemedInvoice,
                };
            });

            return { status: true, data: enrichedVouchers };
        } catch (error: any) {
            return { status: false, message: error.message };
        }
    }

    // ── Issue a voucher (admin or POS) ────────────────────────────
    async issueVoucher(data: {
        code?: string;
        voucherType: VoucherType;
        faceValue: number;
        baseValue?: number;
        bonusPercent?: number;
        bonusAmount?: number;
        bonusReason?: string;
        bonusApprovedById?: string;
        discount?: number;
        description?: string;
        customerId?: string;
        companyName?: string;
        companyGlCode?: string;
        requireCustomerMatch?: boolean;
        issuedByLocationId?: string;
        issuedByUserId?: string;
        sourceOrderId?: string;
        expiresAt?: string;
        locationIds?: string[]; // empty = all locations
        paymentMode?: string;
        cardholderName?: string;
        cardLast4?: string;
        slipNo?: string;
        merchantId?: string;
        freeShippingOnShopify?: boolean;
        shopifyItems?: { itemName: string; barcode?: string; sku?: string; quantity: number; price: number }[];
    }, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
        try {
            const code = data.code ? data.code : generateCode(data.voucherType);

            // EXCHANGE vouchers are usable everywhere by default (empty location restriction)
            // REFUND vouchers are also locked to issuing location (record-only)
            const locationIds =
                (data.voucherType === 'REFUND') && data.issuedByLocationId
                    ? [data.issuedByLocationId]
                    : (data.locationIds ?? []);

            // REFUND vouchers are immediately marked as redeemed (record-only, not usable)
            const isRefundVoucher = data.voucherType === 'REFUND';
            const syncableTypes = ['EXCHANGE', 'GIFT', 'CREDIT'];
            const enableFreeShipping = Boolean(
                data.freeShippingOnShopify &&
                syncableTypes.includes(data.voucherType) &&
                !isRefundVoucher,
            );
            const freeShippingCode = enableFreeShipping ? `FS-${code}` : null;
            const bonusPct = Number(data.bonusPercent ?? 0);
            const bonusAmt = Number(data.bonusAmount ?? 0);
            const baseVal = data.baseValue !== undefined ? data.baseValue : data.faceValue;
            const hasBonus = !isRefundVoucher && bonusAmt > 0;

            const voucher = await this.prisma.voucher.create({
                data: {
                    code,
                    voucherType: data.voucherType,
                    faceValue: data.faceValue,
                    remainingBalance: isRefundVoucher ? 0 : data.faceValue,
                    baseValue: baseVal,
                    bonusPercent: bonusPct,
                    bonusAmount: bonusAmt,
                    bonusReason: data.bonusReason,
                    bonusApprovedById: data.bonusApprovedById,
                    discount: data.discount ?? 0,
                    description: data.description,
                    customerId: data.customerId,
                    companyName: data.companyName,
                    companyGlCode: data.companyGlCode,
                    requireCustomerMatch: data.requireCustomerMatch ?? false,
                    issuedByLocationId: data.issuedByLocationId,
                    issuedByUserId: data.issuedByUserId,
                    sourceOrderId: data.sourceOrderId,
                    expiresAt: data.expiresAt ? new Date(data.expiresAt) : undefined,
                    isActive: !isRefundVoucher, // REFUND vouchers are inactive (not redeemable)
                    isRedeemed: isRefundVoucher, // REFUND vouchers are marked as redeemed
                    paymentMode: data.paymentMode,
                    cardholderName: data.cardholderName,
                    cardLast4: data.cardLast4,
                    slipNo: data.slipNo,
                    merchantId: data.merchantId,
                    freeShippingOnShopify: enableFreeShipping,
                    shopifyFreeShippingCode: freeShippingCode,
                    locations: {
                        create: locationIds.map((locId) => ({ locationId: locId })),
                    },
                    transactions: {
                        create: {
                            action: isRefundVoucher ? 'ISSUED_REFUND' : 'ISSUED',
                            amountUsed: 0,
                            locationId: data.issuedByLocationId,
                            notes: isRefundVoucher 
                                ? `Refund voucher issued - Cash refunded to customer (Record only)`
                                : hasBonus
                                    ? `Issued as ${data.voucherType} (Base: Rs. ${baseVal} + ${bonusPct}% Bonus: Rs. ${bonusAmt} = Rs. ${data.faceValue})`
                                    : data.paymentMode === 'CARD'
                                        ? `Issued as ${data.voucherType} (Paid via Card${data.cardLast4 ? ` - ****${data.cardLast4}` : ''})`
                                        : `Issued as ${data.voucherType} (Paid via Cash)`,
                        },
                    },
                    ...(data.shopifyItems && data.shopifyItems.length > 0 && data.sourceOrderId
                        ? {
                            shopifyItems: {
                                create: data.shopifyItems.map((item) => ({
                                    orderId: data.sourceOrderId!,
                                    itemName: item.itemName,
                                    barcode: item.barcode,
                                    sku: item.sku,
                                    quantity: item.quantity,
                                    price: item.price,
                                })),
                            },
                        }
                        : {}),
                },
                include: {
                    locations: { include: { location: { select: { id: true, name: true, code: true } } } },
                },
            });

            runInBackground(
                'Issue Voucher',
                this.activityLogs.log({
                    userId: ctx?.userId,
                    action: 'create',
                    module: 'pos-config',
                    entity: 'Voucher',
                    entityId: voucher.id,
                    description: `Issued voucher ${voucher.code} (${voucher.voucherType})`,
                    newValues: JSON.stringify(data),
                    ipAddress: ctx?.ipAddress,
                    userAgent: ctx?.userAgent,
                    status: 'success',
                }),
            );

            // ── Push voucher to Shopify (non-blocking) ────────────────────────
            runInBackground(
                'Shopify Push Voucher',
                (async () => {
                const syncableTypes = ['EXCHANGE', 'GIFT', 'CREDIT'];
                if (!syncableTypes.includes(data.voucherType) || isRefundVoucher) {
                    // Not a syncable type — mark as SKIPPED
                    await this.prisma.voucher.update({
                        where: { id: voucher.id },
                        data: { shopifySyncStatus: 'SKIPPED' },
                    });
                    return;
                }

                const result = await this.shopifyService.pushVoucherToShopify({
                    id: voucher.id,
                    code: voucher.code,
                    voucherType: voucher.voucherType,
                    faceValue: Number(voucher.faceValue),
                    expiresAt: voucher.expiresAt,
                    freeShippingOnShopify: enableFreeShipping,
                    freeShippingCode,
                });

                if (result.success) {
                    await this.prisma.voucher.update({
                        where: { id: voucher.id },
                        data: {
                            shopifyPriceRuleId: result.priceRuleId,
                            shopifyDiscountId: result.discountCodeId,
                            shopifyFreeShippingRuleId: result.freeShippingRuleId ?? null,
                            shopifySyncStatus: 'SYNCED',
                            shopifySyncedAt: new Date(),
                        },
                    });
                } else {
                    await this.prisma.voucher.update({
                        where: { id: voucher.id },
                        data: {
                            shopifySyncStatus: 'FAILED',
                            ...(result.partialOrphanedRuleId
                                ? { shopifyPriceRuleId: result.partialOrphanedRuleId }
                                : {}),
                        },
                    });
                }
            })(),
            );

            return { status: true, data: voucher, message: `Voucher ${code} issued` };
        } catch (error: any) {
            runInBackground(
                'Issue Voucher (Failure)',
                this.activityLogs.log({
                    userId: ctx?.userId,
                    action: 'create',
                    module: 'pos-config',
                    entity: 'Voucher',
                    description: `Failed to issue voucher`,
                    errorMessage: error?.message,
                    newValues: JSON.stringify(data),
                    ipAddress: ctx?.ipAddress,
                    userAgent: ctx?.userAgent,
                    status: 'failure',
                }),
            );
            return { status: false, message: error.message };
        }
    }

    // ── Bulk issue vouchers ────────────────────────────────────────
    async bulkIssueVouchers(data: {
        voucherType: VoucherType;
        faceValue: number;
        quantity: number; // max 500 per batch
        discount?: number;
        description?: string;
        companyName?: string;
        companyGlCode?: string;
        expiresAt?: string;
        locationIds?: string[];
        issuedByLocationId?: string;
        issuedByUserId?: string;
        paymentMode?: string;
        cardholderName?: string;
        cardLast4?: string;
        slipNo?: string;
        merchantId?: string;
    }, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
        try {
            const qty = Math.min(data.quantity, 500);
            const locationIds = data.locationIds ?? [];

            // Generate all codes upfront and ensure uniqueness
            const codes = new Set<string>();
            while (codes.size < qty) {
                codes.add(generateCode(data.voucherType));
            }

            const expiresAt = data.expiresAt ? new Date(data.expiresAt) : undefined;

            // Use createMany for the vouchers, then batch the junction records
            const created = await this.prisma.$transaction(async (tx) => {
                const vouchers: { id: string; code: string }[] = [];

                for (const code of codes) {
                    const v = await tx.voucher.create({
                        data: {
                            code,
                            voucherType: data.voucherType,
                            faceValue: data.faceValue,
                            remainingBalance: data.faceValue,
                            discount: data.discount ?? 0,
                            description: data.description,
                            companyName: data.companyName,
                            companyGlCode: data.companyGlCode,
                            issuedByLocationId: data.issuedByLocationId,
                            issuedByUserId: data.issuedByUserId,
                            expiresAt,
                            paymentMode: data.paymentMode,
                            cardholderName: data.cardholderName,
                            cardLast4: data.cardLast4,
                            slipNo: data.slipNo,
                            merchantId: data.merchantId,
                            locations: {
                                create: locationIds.map((locId) => ({ locationId: locId })),
                            },
                            transactions: {
                                create: {
                                    action: 'ISSUED',
                                    amountUsed: 0,
                                    locationId: data.issuedByLocationId,
                                    notes: data.paymentMode === 'CARD'
                                        ? `Bulk issued (${qty}) as ${data.voucherType} (Paid via Card${data.cardLast4 ? ` - ****${data.cardLast4}` : ''})`
                                        : `Bulk issued (${qty}) as ${data.voucherType} (Paid via Cash)`,
                                },
                            },
                        },
                        select: { id: true, code: true },
                    });
                    vouchers.push(v);
                }

                return vouchers;
            });

            runInBackground(
                'Bulk Issue Vouchers',
                this.activityLogs.log({
                    userId: ctx?.userId,
                    action: 'create',
                    module: 'pos-config',
                    entity: 'Voucher',
                    description: `Bulk issued ${created.length} vouchers of type ${data.voucherType}`,
                    newValues: JSON.stringify(data),
                    ipAddress: ctx?.ipAddress,
                    userAgent: ctx?.userAgent,
                    status: 'success',
                }),
            );

            return {
                status: true,
                data: { count: created.length, codes: created.map((v) => v.code) },
                message: `${created.length} vouchers issued successfully`,
            };
        } catch (error: any) {
            runInBackground(
                'Bulk Issue Vouchers (Failure)',
                this.activityLogs.log({
                    userId: ctx?.userId,
                    action: 'create',
                    module: 'pos-config',
                    entity: 'Voucher',
                    description: `Failed to bulk issue vouchers`,
                    errorMessage: error?.message,
                    newValues: JSON.stringify(data),
                    ipAddress: ctx?.ipAddress,
                    userAgent: ctx?.userAgent,
                    status: 'failure',
                }),
            );
            return { status: false, message: error.message };
        }
    }

    // ── Validate a voucher code at checkout ───────────────────────
    async validateVoucher(
        code: string,
        locationId: string,
        customerId?: string,
    ) {
        try {
            const voucher = await this.prisma.voucher.findFirst({
                where: { code: code.toUpperCase(), isDeleted: false },
                include: {
                    locations: true,
                    redemptions: { select: { amountUsed: true } },
                },
            });

            if (!voucher) return { status: false, message: 'Voucher not found' };
            if (voucher.isRedeemed) return { status: false, message: 'Voucher has already been redeemed' };
            if (!voucher.isActive) return { status: false, message: 'Voucher has been voided' };
            if (voucher.expiresAt && voucher.expiresAt < new Date()) {
                return { status: false, message: 'Voucher has expired' };
            }

            // Location check — if locations list is non-empty, must match
            // Bypass location check for EXCHANGE and CREDIT vouchers (they can be used everywhere by default)
            const bypassLocationCheck = voucher.voucherType === 'EXCHANGE' || voucher.voucherType === 'CREDIT';
            if (voucher.locations.length > 0 && !bypassLocationCheck) {
                const allowed = voucher.locations.some((l) => l.locationId === locationId);
                if (!allowed) {
                    return { status: false, message: 'Voucher is not valid at this location' };
                }
            }

            // Customer binding check (optional per config)
            if (voucher.requireCustomerMatch && voucher.customerId) {
                if (!customerId || customerId !== voucher.customerId) {
                    return {
                        status: false,
                        message: 'This voucher is bound to a specific customer. Please select the correct customer.',
                    };
                }
            }

            // Keep checkout totals in sync with the POS sale rule: an
            // EXCHANGE voucher originating from an unfiscalized OMS order is
            // a tax-inclusive offset, not an additional tender amount.
            let isUnfiscalizedOmsExchangeVoucher = false;
            if (voucher.voucherType === 'EXCHANGE' && voucher.sourceOrderId) {
                const sourceOrder = await this.prisma.salesOrder.findUnique({
                    where: { id: voucher.sourceOrderId },
                    select: {
                        locationId: true,
                        notes: true,
                        fbrInvoiceNumber: true,
                        fbrStatus: true,
                    },
                });
                const sourceLocation = sourceOrder?.locationId
                    ? await this.prisma.location.findUnique({
                        where: { id: sourceOrder.locationId },
                        select: { code: true, shortCode: true, name: true },
                    })
                    : null;
                const code = String(sourceLocation?.code || '').toLowerCase();
                const shortCode = String(sourceLocation?.shortCode || '').toLowerCase();
                const name = String(sourceLocation?.name || '').toLowerCase();
                const isOms = Boolean(sourceOrder?.notes?.includes('Source: Courierify')) ||
                    code.includes('oms') || shortCode.includes('oms') ||
                    name.includes('oms') || name.includes('order management');
                isUnfiscalizedOmsExchangeVoucher = Boolean(sourceOrder) && isOms &&
                    !sourceOrder?.fbrInvoiceNumber && sourceOrder?.fbrStatus !== 'SYNCED';
            }

            return {
                status: true,
                data: {
                    id: voucher.id,
                    code: voucher.code,
                    voucherType: voucher.voucherType,
                    faceValue: Number(voucher.faceValue),
                    remainingBalance: Number(voucher.remainingBalance ?? voucher.faceValue),
                    discount: Number(voucher.discount),
                    description: voucher.description,
                    customerId: voucher.customerId,
                    requireCustomerMatch: voucher.requireCustomerMatch,
                    expiresAt: voucher.expiresAt,
                    isUnfiscalizedOmsExchangeVoucher,
                },
                message: 'Voucher is valid',
            };
        } catch (error: any) {
            return { status: false, message: error.message };
        }
    }

    // ── Redeem voucher(s) during order creation (called inside tx) ─
    async redeemVouchers(
        voucherRedemptions: { voucherId: string; amountUsed: number }[],
        orderId: string,
        locationId: string,
        tx: any,
        ctx?: { userId?: string; ipAddress?: string; userAgent?: string },
    ) {
        const creditVouchers: { code: string; faceValue: number; expiresAt: Date | null }[] = [];

        for (const r of voucherRedemptions) {
            const voucher = await tx.voucher.findUnique({ where: { id: r.voucherId } });
            if (!voucher || !voucher.isActive || voucher.isRedeemed) {
                throw new Error(`Voucher ${r.voucherId} is no longer valid`);
            }

            const currentBalance = Number(voucher.remainingBalance ?? voucher.faceValue);
            const amountToDeduct = Math.min(Number(r.amountUsed), currentBalance);
            const remainingBalance = parseFloat((currentBalance - amountToDeduct).toFixed(2));

            // Mark original voucher as redeemed
            await tx.voucher.update({
                where: { id: r.voucherId },
                data: {
                    remainingBalance: 0,
                    isRedeemed: true,
                    isActive: false,
                    shopifySyncStatus: 'REDEEMED_POS',
                    shopifySyncedAt: new Date(),
                },
            });

            // Mark as expired on Shopify so it cannot be reused online
            if (voucher.shopifyPriceRuleId) {
                runInBackground(
                    `Shopify Expire Redeemed Voucher ${voucher.code}`,
                    this.shopifyService.expirePriceRule(voucher.shopifyPriceRuleId).catch(err => {
                        console.error(`Failed to expire redeemed voucher ${voucher.code} from Shopify: ${err.message}`);
                    })
                );
            } else {
                runInBackground(
                    `Shopify Expire Redeemed Voucher by Code ${voucher.code}`,
                    this.shopifyService.expirePriceRuleByCode(voucher.code).catch(err => {
                        console.error(`Failed to expire redeemed voucher ${voucher.code} by code from Shopify: ${err.message}`);
                    })
                );
            }

            if ((voucher as any).shopifyFreeShippingRuleId) {
                runInBackground(
                    `Shopify Expire Free Shipping ${(voucher as any).shopifyFreeShippingCode || voucher.code}`,
                    this.shopifyService.expirePriceRule((voucher as any).shopifyFreeShippingRuleId).catch(err => {
                        console.error(`Failed to expire free shipping rule for ${voucher.code}: ${err.message}`);
                    })
                );
            } else if ((voucher as any).shopifyFreeShippingCode) {
                runInBackground(
                    `Shopify Expire Free Shipping by Code ${(voucher as any).shopifyFreeShippingCode}`,
                    this.shopifyService.expirePriceRuleByCode((voucher as any).shopifyFreeShippingCode).catch(err => {
                        console.error(`Failed to expire free shipping code ${(voucher as any).shopifyFreeShippingCode}: ${err.message}`);
                    })
                );
            }

            await tx.voucherTransaction.create({
                data: {
                    voucherId: r.voucherId,
                    orderId,
                    locationId,
                    action: 'REDEEMED',
                    amountUsed: amountToDeduct,
                    notes: remainingBalance > 0
                        ? `Redeemed at POS. Used: Rs. ${amountToDeduct}, Remaining balance: Rs. ${remainingBalance}`
                        : `Fully redeemed at POS`,
                },
            });

            await tx.voucherRedemption.create({
                data: { voucherId: r.voucherId, orderId, amountUsed: amountToDeduct },
            });

            // ── Generate remaining balance credit voucher ──
            if (remainingBalance > 0) {
                const isCorporate = voucher.voucherType === 'CORPORATE';
                const nextType = isCorporate ? 'CORPORATE' : 'CREDIT';
                const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
                const newCode = `${nextType === 'CORPORATE' ? 'CRP' : 'CRD'}-${rand}`;
                const expiresAt = isCorporate ? (voucher.expiresAt || undefined) : undefined; // Credit vouchers do not expire

                const creditVoucher = await tx.voucher.create({
                    data: {
                        code: newCode,
                        voucherType: nextType,
                        faceValue: remainingBalance,
                        remainingBalance,
                        description: isCorporate
                            ? `Corporate voucher for unused balance from ${voucher.code}`
                            : `Credit voucher for unused balance from ${voucher.code}`,
                        customerId: isCorporate ? null : voucher.customerId,
                        companyName: isCorporate ? voucher.companyName : null,
                        companyGlCode: isCorporate ? voucher.companyGlCode : null,
                        issuedByLocationId: locationId,
                        issuedByUserId: ctx?.userId,
                        sourceOrderId: orderId,
                        expiresAt: expiresAt || null,
                        isActive: true,
                        isRedeemed: false,
                        transactions: {
                            create: {
                                action: 'ISSUED',
                                amountUsed: 0,
                                locationId,
                                notes: isCorporate
                                    ? `Corporate voucher issued for unused balance of ${voucher.code}`
                                    : `Credit voucher issued for unused balance of ${voucher.code}`,
                            },
                        },
                    },
                });

                // Push new credit voucher to Shopify so customer can use online or in store!
                runInBackground(
                    `Shopify Push Credit Voucher ${creditVoucher.code}`,
                    (async () => {
                        try {
                            const pushRes = await this.shopifyService.pushVoucherToShopify({
                                id: creditVoucher.id,
                                code: creditVoucher.code,
                                voucherType: creditVoucher.voucherType,
                                faceValue: Number(creditVoucher.faceValue),
                                expiresAt: creditVoucher.expiresAt,
                            });
                            if (pushRes.success) {
                                await this.prisma.voucher.update({
                                    where: { id: creditVoucher.id },
                                    data: {
                                        shopifyPriceRuleId: pushRes.priceRuleId,
                                        shopifyDiscountId: pushRes.discountCodeId,
                                        shopifySyncStatus: 'SYNCED',
                                        shopifySyncedAt: new Date(),
                                    },
                                });
                            }
                        } catch (err: any) {
                            console.error(`Failed to push credit voucher ${creditVoucher.code} to Shopify: ${err.message}`);
                        }
                    })()
                );

                creditVouchers.push({
                    code: creditVoucher.code,
                    faceValue: remainingBalance,
                    expiresAt: creditVoucher.expiresAt,
                });
            }
        }

        return creditVouchers;
    }
        // Helper to generate credit voucher code
    private generateCreditVoucherCode(): string {
        const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
        return `CRD-${rand}`;
    }

    // ── Auto-issue exchange voucher on return ─────────────────────
    async issueExchangeVoucher(data: {
        faceValue: number;
        baseValue?: number;
        bonusPercent?: number;
        bonusAmount?: number;
        bonusReason?: string;
        bonusApprovedById?: string;
        sourceOrderId: string;
        issuedByLocationId: string;
        issuedByUserId?: string;
        customerId?: string;
        expiresInDays?: number;
        freeShippingOnShopify?: boolean;
    }, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
        // Exchange vouchers do not expire unless expiresInDays is explicitly requested
        let expiresAtIso: string | undefined = undefined;
        if (typeof data.expiresInDays === 'number') {
            const expiresAt = new Date();
            expiresAt.setDate(expiresAt.getDate() + data.expiresInDays);
            expiresAtIso = expiresAt.toISOString();
        }

        const hasBonus = (data.bonusAmount ?? 0) > 0;
        const baseDesc = data.freeShippingOnShopify
            ? `Exchange voucher for return of order (Free Shipping on Shopify)`
            : `Exchange voucher for return of order`;

        return this.issueVoucher({
            voucherType: 'EXCHANGE',
            faceValue: data.faceValue,
            baseValue: data.baseValue,
            bonusPercent: data.bonusPercent,
            bonusAmount: data.bonusAmount,
            bonusReason: data.bonusReason,
            bonusApprovedById: data.bonusApprovedById,
            description: hasBonus
                ? `${baseDesc} (+${data.bonusPercent ?? 0}% bonus)`
                : baseDesc,
            customerId: data.customerId,
            issuedByLocationId: data.issuedByLocationId,
            issuedByUserId: data.issuedByUserId,
            sourceOrderId: data.sourceOrderId,
            expiresAt: expiresAtIso,
            freeShippingOnShopify: data.freeShippingOnShopify,
        }, ctx);
    }

    // ── Auto-issue refund voucher (record-only, NOT redeemable) ───
    async issueRefundVoucher(data: {
        faceValue: number;
        sourceOrderId: string;
        issuedByLocationId: string;
        issuedByUserId?: string;
        customerId?: string;
    }, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
        return this.issueVoucher({
            voucherType: 'REFUND',
            faceValue: data.faceValue,
            description: `Refund voucher - Cash refunded to customer (Record only)`,
            customerId: data.customerId,
            issuedByLocationId: data.issuedByLocationId,
            issuedByUserId: data.issuedByUserId,
            sourceOrderId: data.sourceOrderId,
            // REFUND vouchers are immediately marked as redeemed (record-only)
        }, ctx);
    }

    // ── Void a voucher ────────────────────────────────────────────
    async voidVoucher(id: string, reason?: string, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
        try {
            const voucher = await this.prisma.voucher.findFirst({ where: { id, isDeleted: false } });
            if (!voucher) return { status: false, message: 'Voucher not found' };
            if (voucher.isRedeemed) return { status: false, message: 'Cannot void a redeemed voucher' };

            await this.prisma.voucher.update({
                where: { id },
                data: { isActive: false, isDeleted: true, deletedAt: new Date() },
            });

            await this.prisma.voucherTransaction.create({
                data: {
                    voucherId: id,
                    action: 'VOIDED',
                    amountUsed: 0,
                    notes: reason ?? 'Voided by staff',
                },
            });

            // ── Delete from Shopify if synced ──────────────────────────────────
            if ((voucher as any).shopifyPriceRuleId) {
                runInBackground(
                    'Shopify Delete PriceRule',
                    this.shopifyService.deletePriceRule((voucher as any).shopifyPriceRuleId),
                );
            }
            if ((voucher as any).shopifyFreeShippingRuleId) {
                runInBackground(
                    'Shopify Delete Free Shipping Rule',
                    this.shopifyService.deletePriceRule((voucher as any).shopifyFreeShippingRuleId),
                );
            }

            runInBackground(
                'Void Voucher',
                this.activityLogs.log({
                    userId: ctx?.userId,
                    action: 'update',
                    module: 'pos-config',
                    entity: 'Voucher',
                    entityId: id,
                    description: `Voided voucher ${voucher.code}. Reason: ${reason ?? 'N/A'}`,
                    ipAddress: ctx?.ipAddress,
                    userAgent: ctx?.userAgent,
                    status: 'success',
                }),
            );

            return { status: true, message: 'Voucher voided' };
        } catch (error: any) {
            runInBackground(
                'Void Voucher (Failure)',
                this.activityLogs.log({
                    userId: ctx?.userId,
                    action: 'update',
                    module: 'pos-config',
                    entity: 'Voucher',
                    entityId: id,
                    description: `Failed to void voucher`,
                    errorMessage: error?.message,
                    ipAddress: ctx?.ipAddress,
                    userAgent: ctx?.userAgent,
                    status: 'failure',
                }),
            );
            return { status: false, message: error.message };
        }
    }

    // ── Restore a voided voucher ──────────────────────────────────
    async restoreVoidedVoucher(id: string, ctx?: { userId?: string; ipAddress?: string; userAgent?: string }) {
        try {
            const voucher = await this.prisma.voucher.findFirst({ where: { id } });
            if (!voucher) return { status: false, message: 'Voucher not found' };
            if (!voucher.isDeleted) return { status: false, message: 'Voucher is not voided/deleted' };
            if (voucher.isRedeemed) return { status: false, message: 'Cannot restore a redeemed voucher' };

            await this.prisma.voucher.update({
                where: { id },
                data: { isActive: true, isDeleted: false, deletedAt: null },
            });

            await this.prisma.voucherTransaction.create({
                data: {
                    voucherId: id,
                    action: 'RESTORED',
                    amountUsed: 0,
                    notes: 'Restored by staff',
                },
            });

            runInBackground(
                'Restore Voucher',
                this.activityLogs.log({
                    userId: ctx?.userId,
                    action: 'update',
                    module: 'pos-config',
                    entity: 'Voucher',
                    entityId: id,
                    description: `Restored voucher ${voucher.code}.`,
                    ipAddress: ctx?.ipAddress,
                    userAgent: ctx?.userAgent,
                    status: 'success',
                }),
            );

            return { status: true, message: 'Voucher restored' };
        } catch (error: any) {
            runInBackground(
                'Restore Voucher (Failure)',
                this.activityLogs.log({
                    userId: ctx?.userId,
                    action: 'update',
                    module: 'pos-config',
                    entity: 'Voucher',
                    entityId: id,
                    description: `Failed to restore voucher`,
                    errorMessage: error?.message,
                    ipAddress: ctx?.ipAddress,
                    userAgent: ctx?.userAgent,
                    status: 'failure',
                }),
            );
            return { status: false, message: error.message };
        }
    }

    // ── Restore voucher on order void/return ──────────────────────
    async restoreVoucher(voucherId: string, orderId: string, locationId: string, tx: any) {
        // Find how much was actually used in this order
        const redemption = await tx.voucherRedemption.findFirst({
            where: { voucherId, orderId },
        });
        const amountToRestore = Number(redemption?.amountUsed ?? 0);

        const voucher = await tx.voucher.findUnique({ where: { id: voucherId } });
        const currentBalance = Number(voucher?.remainingBalance ?? 0);
        const newBalance = parseFloat((currentBalance + amountToRestore).toFixed(2));

        await tx.voucher.update({
            where: { id: voucherId },
            data: {
                remainingBalance: newBalance,
                isRedeemed: false,
                isActive: true,
            },
        });

        // Restore Shopify price rule to new balance (non-blocking)
        if (voucher?.shopifyPriceRuleId) {
            runInBackground(
                `Shopify Restore Balance ${voucher.code}`,
                this.shopifyService.updatePriceRuleValue(voucher.shopifyPriceRuleId, newBalance).catch(err => {
                    console.error(`Failed to restore Shopify balance for ${voucher.code}: ${err.message}`);
                })
            );
        }

        await tx.voucherTransaction.create({
            data: {
                voucherId,
                orderId,
                locationId,
                action: 'RESTORED',
                amountUsed: 0,
                notes: `Restored Rs ${amountToRestore} due to order void/return. New balance: Rs ${newBalance}`,
            },
        });
    }

        // ── Get voucher detail ────────────────────────────────────────
    async getVoucher(id: string) {
        try {
            const voucher = await this.prisma.voucher.findFirst({
                where: { id },
                include: {
                    locations: { include: { location: { select: { id: true, name: true, code: true } } } },
                    transactions: { orderBy: { createdAt: 'desc' } },
                    redemptions: { include: { order: { select: { orderNumber: true, createdAt: true } } } },
                },
            });
            if (!voucher) return { status: false, message: 'Voucher not found' };
            return { status: true, data: voucher };
        } catch (error: any) {
            return { status: false, message: error.message };
        }
    }

    // ── Update voucher expiry ──────────────────────────────────────
    async updateVoucherExpiry(
        id: string,
        expiresAt: string | null,
        ctx?: { userId?: string; ipAddress?: string; userAgent?: string }
    ) {
        try {
            const voucher = await this.prisma.voucher.findFirst({ where: { id, isDeleted: false } });
            if (!voucher) return { status: false, message: 'Voucher not found' };
            if (voucher.isRedeemed) return { status: false, message: 'Cannot edit expiry of a redeemed voucher' };
            if (!voucher.isActive) return { status: false, message: 'Cannot edit expiry of an inactive/voided voucher' };

            const updatedExpiresAt = expiresAt ? new Date(expiresAt) : null;

            await this.prisma.voucher.update({
                where: { id },
                data: { expiresAt: updatedExpiresAt },
            });

            await this.prisma.voucherTransaction.create({
                data: {
                    voucherId: id,
                    action: 'EXPIRY_UPDATED',
                    amountUsed: 0,
                    notes: `Expiry updated to ${updatedExpiresAt ? updatedExpiresAt.toLocaleString() : 'No expiry'}`,
                },
            });

            runInBackground(
                'Update Voucher Expiry',
                this.activityLogs.log({
                    userId: ctx?.userId,
                    action: 'update',
                    module: 'pos-config',
                    entity: 'Voucher',
                    entityId: id,
                    description: `Updated voucher ${voucher.code} expiry to ${updatedExpiresAt ? updatedExpiresAt.toISOString() : 'No expiry'}`,
                    ipAddress: ctx?.ipAddress,
                    userAgent: ctx?.userAgent,
                    status: 'success',
                }),
            );

            // If synced to Shopify, update Shopify PriceRule ends_at
            if (voucher.shopifyPriceRuleId) {
                runInBackground(
                    `Shopify Update Voucher Expiry ${voucher.code}`,
                    this.shopifyService.updatePriceRuleExpiry(voucher.shopifyPriceRuleId, updatedExpiresAt).catch(err => {
                        console.error(`Failed to update voucher ${voucher.code} expiry on Shopify: ${err.message}`);
                    })
                );
            }
            if ((voucher as any).shopifyFreeShippingRuleId) {
                runInBackground(
                    `Shopify Update Free Shipping Expiry ${voucher.code}`,
                    this.shopifyService.updatePriceRuleExpiry((voucher as any).shopifyFreeShippingRuleId, updatedExpiresAt).catch(err => {
                        console.error(`Failed to update free shipping expiry for ${voucher.code}: ${err.message}`);
                    })
                );
            }

            return { status: true, message: 'Voucher expiry updated' };
        } catch (error: any) {
            return { status: false, message: error.message };
        }
    }
}
