import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ShopifyService } from './shopify.service';

export interface RedeemOnlineOrderVouchersParams {
  discountCodes: string[];
  merchandiseAmountsByCode?: Record<string, number>;
  shippingAmountsByCode?: Record<string, number>;
  fallbackDiscountAmount?: number;
  shopifyOrderId?: string;
  orderRef?: string;
  posOrderId?: string;
  locationId?: string | null;
  source: 'SHOPIFY_WEBHOOK' | 'COURIERIFY';
  topic?: string;
}

export interface RedeemOnlineResult {
  redeemedCodes: string[];
  skippedCodes: string[];
  createdCreditVouchers: Array<{ code: string; faceValue: number }>;
  standaloneFreeShippingCodes: string[];
}

export interface CancelOnlineOrderVouchersParams {
  shopifyOrderId?: string;
  orderRef?: string;
  posOrderId?: string;
  reason?: string;
}

const VOUCHER_PREFIX_REGEX = /^(FS-)?(GFT|EXC|CRD|CRP|OGT|RFD|SHP)-/i;

@Injectable()
export class ShopifyVoucherLifecycleService {
  private readonly logger = new Logger(ShopifyVoucherLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly shopifyService: ShopifyService,
  ) {}

  private buildOrderIdOrFilters(params: {
    shopifyOrderId?: string;
    orderRef?: string;
    posOrderId?: string;
  }): any[] {
    const filters: any[] = [];
    if (params.shopifyOrderId) {
      filters.push({ notes: { contains: `[ShopifyOrder:${params.shopifyOrderId}]` } });
      filters.push({ notes: { contains: `Order ID: ${params.shopifyOrderId}` } });
    }
    if (params.orderRef) {
      const cleanRef = String(params.orderRef).trim();
      filters.push({ notes: { contains: `[OrderRef:${cleanRef}]` } });
      filters.push({ notes: { contains: `Order #${cleanRef}` } });
    }
    if (params.posOrderId) {
      filters.push({ orderId: params.posOrderId });
    }
    return filters;
  }

  /**
   * Atomically redeem online vouchers for an order while strictly separating
   * merchandise voucher spending from paired Free Shipping (FS-*) discounts.
   * Safe against concurrent/retried/out-of-order orders/create, orders/paid, and Courierify events.
   */
  async redeemOnlineOrderVouchers(
    params: RedeemOnlineOrderVouchersParams,
  ): Promise<RedeemOnlineResult> {
    const result: RedeemOnlineResult = {
      redeemedCodes: [],
      skippedCodes: [],
      createdCreditVouchers: [],
      standaloneFreeShippingCodes: [],
    };

    const normalizedCodes = Array.from(
      new Set(
        (params.discountCodes || [])
          .map((c) => String(c || '').trim().toUpperCase())
          .filter(Boolean),
      ),
    );
    if (normalizedCodes.length === 0) return result;

    const fsCodes = normalizedCodes.filter((c) => c.startsWith('FS-'));
    const primaryCodes = normalizedCodes.filter((c) => !c.startsWith('FS-'));
    const primaryCodeSet = new Set(primaryCodes);

    const merchMap = params.merchandiseAmountsByCode || {};
    const shippingMap = params.shippingAmountsByCode || {};

    for (const code of primaryCodes) {
      try {
        const txOutcome = await this.prisma.$transaction(async (tx) => {
          const voucher = await tx.voucher.findFirst({
            where: {
              code: { equals: code, mode: 'insensitive' },
              isDeleted: false,
            },
          });

          if (!voucher) {
            return { status: 'NOT_FOUND' as const };
          }

          // Check order-level idempotency first
          const orderFilters = this.buildOrderIdOrFilters(params);
          if (orderFilters.length > 0) {
            const existingTx = await tx.voucherTransaction.findFirst({
              where: {
                voucherId: voucher.id,
                action: { in: ['REDEEMED_ONLINE', 'PARTIAL_REDEEMED_ONLINE'] },
                OR: orderFilters,
              },
            });
            if (existingTx) {
              return { status: 'ALREADY_PROCESSED' as const, voucher };
            }
          }

          if (params.posOrderId) {
            const existingRedemption = await tx.voucherRedemption.findUnique({
              where: {
                voucherId_orderId: {
                  voucherId: voucher.id,
                  orderId: params.posOrderId,
                },
              },
            });
            if (existingRedemption) {
              return { status: 'ALREADY_PROCESSED' as const, voucher };
            }
          }

          if (voucher.isRedeemed || !voucher.isActive) {
            return { status: 'ALREADY_REDEEMED' as const, voucher };
          }

          const currentBalance = Number(
            (voucher as any).remainingBalance ?? voucher.faceValue ?? 0,
          );

          // Atomic conditional claim prevents concurrent orders/create + orders/paid race conditions
          const claimed = await tx.voucher.updateMany({
            where: {
              id: voucher.id,
              isRedeemed: false,
              isActive: true,
              isDeleted: false,
            },
            data: {
              remainingBalance: 0,
              isRedeemed: true,
              isActive: false,
              shopifySyncStatus: 'REDEEMED_ONLINE',
              shopifySyncedAt: new Date(),
            },
          });

          if (claimed.count !== 1) {
            return { status: 'RACE_LOST' as const, voucher };
          }
          const explicitMerch = merchMap[code];
          const merchUsed =
            explicitMerch !== undefined
              ? explicitMerch
              : params.fallbackDiscountAmount !== undefined &&
                  params.fallbackDiscountAmount > 0
                ? params.fallbackDiscountAmount
                : currentBalance;

          const amountToDeduct = parseFloat(
            Math.max(0, Math.min(Number(merchUsed), currentBalance)).toFixed(2),
          );
          const remainingBalance = parseFloat(
            Math.max(0, currentBalance - amountToDeduct).toFixed(2),
          );

          const pairedFsCode =
            (voucher as any).shopifyFreeShippingCode || `FS-${voucher.code}`;
          const shippingWaived = parseFloat(
            Number(shippingMap[pairedFsCode] ?? 0).toFixed(2),
          );

          const markerParts: string[] = [];
          if (params.shopifyOrderId) {
            markerParts.push(`[ShopifyOrder:${params.shopifyOrderId}]`);
          }
          if (params.orderRef) {
            markerParts.push(`[OrderRef:${params.orderRef}]`);
          }
          if (params.posOrderId) {
            markerParts.push(`[POSOrder:${params.posOrderId}]`);
          }
          const markers = markerParts.join(' ');

          const orderLabel = params.shopifyOrderId
            ? `Order ID: ${params.shopifyOrderId}`
            : `Order #${params.orderRef || params.posOrderId || 'OMS'}`;

          const shippingNote =
            shippingWaived > 0
              ? ` | Shipping discount (${pairedFsCode}): Rs ${shippingWaived} (excluded from voucher)`
              : '';

          await tx.voucherTransaction.create({
            data: {
              voucherId: voucher.id,
              orderId: params.posOrderId || undefined,
              locationId: params.locationId || undefined,
              action: 'REDEEMED_ONLINE',
              amountUsed: new Prisma.Decimal(amountToDeduct),
              notes:
                remainingBalance > 0
                  ? `Redeemed on Shopify -- ${orderLabel} ${markers}. Merchandise Used: Rs ${amountToDeduct}. Remaining balance: Rs ${remainingBalance}${shippingNote}`
                  : `Fully redeemed on Shopify -- ${orderLabel} ${markers}. Merchandise Used: Rs ${amountToDeduct}${shippingNote}`,
            },
          });

          if (params.posOrderId) {
            await tx.voucherRedemption.upsert({
              where: {
                voucherId_orderId: {
                  voucherId: voucher.id,
                  orderId: params.posOrderId,
                },
              },
              update: {
                amountUsed: new Prisma.Decimal(amountToDeduct),
              },
              create: {
                voucherId: voucher.id,
                orderId: params.posOrderId,
                amountUsed: new Prisma.Decimal(amountToDeduct),
              },
            });
          }

          let creditVoucher: any = null;
          if (remainingBalance > 0) {
            const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
            const newCreditCode = `CRD-${rand}`;
            creditVoucher = await tx.voucher.create({
              data: {
                code: newCreditCode,
                voucherType: 'CREDIT',
                faceValue: new Prisma.Decimal(remainingBalance),
                remainingBalance: new Prisma.Decimal(remainingBalance),
                description: `Credit voucher for unused balance from ${voucher.code}`,
                customerId: voucher.customerId,
                issuedByLocationId: params.locationId || voucher.issuedByLocationId,
                sourceOrderId: params.posOrderId || undefined,
                expiresAt: null,
                isActive: true,
                isRedeemed: false,
                transactions: {
                  create: {
                    action: 'ISSUED',
                    amountUsed: new Prisma.Decimal(0),
                    locationId: params.locationId || undefined,
                    notes: `Credit voucher issued for unused balance of ${voucher.code} (${orderLabel}) ${markers}`,
                  },
                },
              },
            });
          }

          return {
            status: 'REDEEMED' as const,
            voucher,
            amountToDeduct,
            remainingBalance,
            shippingWaived,
            creditVoucher,
          };
        });

        if (txOutcome.status === 'NOT_FOUND') {
          if (VOUCHER_PREFIX_REGEX.test(code)) {
            await this.shopifyService.expirePriceRuleByCode(code).catch(() => {});
          }
          continue;
        }

        if (txOutcome.status !== 'REDEEMED') {
          result.skippedCodes.push(code);
          this.logger.log(
            `[${params.source}] Skipping voucher ${code} (${txOutcome.status})`,
          );
          continue;
        }

        result.redeemedCodes.push(code);
        const { voucher, creditVoucher, remainingBalance } = txOutcome;

        // Deactivate primary and paired free shipping discounts on Shopify
        if ((voucher as any).shopifyPriceRuleId) {
          await this.shopifyService
            .expirePriceRule((voucher as any).shopifyPriceRuleId)
            .catch((err) =>
              this.logger.error(
                `Failed to expire redeemed voucher ${code}: ${err.message}`,
              ),
            );
        } else {
          await this.shopifyService.expirePriceRuleByCode(code).catch((err) =>
            this.logger.error(
              `Failed to expire redeemed voucher ${code} by code: ${err.message}`,
            ),
          );
        }

        if ((voucher as any).shopifyFreeShippingRuleId) {
          await this.shopifyService
            .expirePriceRule((voucher as any).shopifyFreeShippingRuleId)
            .catch((err) =>
              this.logger.error(
                `Failed to expire free shipping rule for ${code}: ${err.message}`,
              ),
            );
        } else if ((voucher as any).shopifyFreeShippingCode) {
          await this.shopifyService
            .expirePriceRuleByCode((voucher as any).shopifyFreeShippingCode)
            .catch((err) =>
              this.logger.error(
                `Failed to expire free shipping code ${(voucher as any).shopifyFreeShippingCode}: ${err.message}`,
              ),
            );
        }

        // Push newly generated CRD voucher to Shopify & annotate POS order notes
        if (creditVoucher) {
          result.createdCreditVouchers.push({
            code: creditVoucher.code,
            faceValue: remainingBalance,
          });

          try {
            const pushRes = await this.shopifyService.pushVoucherToShopify({
              id: creditVoucher.id,
              code: creditVoucher.code,
              voucherType: 'CREDIT',
              faceValue: remainingBalance,
              expiresAt: null,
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
            } else {
              await this.prisma.voucher.update({
                where: { id: creditVoucher.id },
                data: { shopifySyncStatus: 'FAILED' },
              });
            }
          } catch (err: any) {
            this.logger.error(
              `Failed to push Credit Voucher ${creditVoucher.code} to Shopify: ${err.message}`,
            );
          }

          if (params.posOrderId) {
            try {
              const existingOrder = await this.prisma.salesOrder.findUnique({
                where: { id: params.posOrderId },
                select: { notes: true },
              });
              if (
                existingOrder &&
                !String(existingOrder.notes || '').includes(creditVoucher.code)
              ) {
                const updatedNotes = `${existingOrder.notes || ''} | Credit Voucher Issued: ${creditVoucher.code} (Rs. ${remainingBalance})`.trim();
                await this.prisma.salesOrder.update({
                  where: { id: params.posOrderId },
                  data: { notes: updatedNotes },
                });
              }
            } catch (err: any) {
              this.logger.warn(
                `Could not append credit voucher note to POS order: ${err.message}`,
              );
            }
          }
        }
      } catch (err: any) {
        this.logger.error(
          `[${params.source}] Error redeeming voucher ${code}: ${err.message}`,
        );
      }
    }

    // Handle paired FS-* codes (either accompanying a primary code or used standalone on an unrelated order)
    for (const fsCode of fsCodes) {
      const expectedParentCode = fsCode.replace(/^FS-/, '');
      const hasPrimaryInSameOrder = primaryCodeSet.has(expectedParentCode);

      if (hasPrimaryInSameOrder) {
        // Primary loop already handled deactivation; ensure code is expired as safety net if ruleId was missing
        continue;
      }

      // Standalone FS-* misuse on an order WITHOUT its parent EXC-* voucher:
      // Deactivate FS-* and audit on parent voucher WITHOUT touching parent EXC-* balance.
      try {
        const parentVoucher = await this.prisma.voucher.findFirst({
          where: {
            isDeleted: false,
            OR: [
              { shopifyFreeShippingCode: { equals: fsCode, mode: 'insensitive' } },
              { code: { equals: expectedParentCode, mode: 'insensitive' } },
            ],
          },
        });

        if (parentVoucher) {
          const orderFilters = this.buildOrderIdOrFilters(params);
          const alreadyAudited =
            orderFilters.length > 0
              ? await this.prisma.voucherTransaction.findFirst({
                  where: {
                    voucherId: parentVoucher.id,
                    action: 'FREE_SHIPPING_USED_STANDALONE',
                    OR: orderFilters,
                  },
                })
              : null;

          if (!alreadyAudited) {
            const fsAmt = parseFloat(Number(shippingMap[fsCode] ?? 0).toFixed(2));
            const markerParts: string[] = [];
            if (params.shopifyOrderId) {
              markerParts.push(`[ShopifyOrder:${params.shopifyOrderId}]`);
            }
            if (params.orderRef) {
              markerParts.push(`[OrderRef:${params.orderRef}]`);
            }
            if (params.posOrderId) {
              markerParts.push(`[POSOrder:${params.posOrderId}]`);
            }

            await this.prisma.voucherTransaction.create({
              data: {
                voucherId: parentVoucher.id,
                orderId: params.posOrderId || undefined,
                locationId: params.locationId || undefined,
                action: 'FREE_SHIPPING_USED_STANDALONE',
                amountUsed: new Prisma.Decimal(0),
                notes: `Paired free shipping code ${fsCode} used without ${parentVoucher.code} ${markerParts.join(' ')} (Shipping waived: Rs ${fsAmt}). Parent voucher balance Rs ${Number(parentVoucher.remainingBalance ?? parentVoucher.faceValue)} preserved.`,
              },
            });
          }

          if ((parentVoucher as any).shopifyFreeShippingRuleId) {
            await this.shopifyService
              .expirePriceRule((parentVoucher as any).shopifyFreeShippingRuleId)
              .catch(() => {});
          } else {
            await this.shopifyService.expirePriceRuleByCode(fsCode).catch(() => {});
          }
          result.standaloneFreeShippingCodes.push(fsCode);
        } else if (VOUCHER_PREFIX_REGEX.test(fsCode)) {
          await this.shopifyService.expirePriceRuleByCode(fsCode).catch(() => {});
          result.standaloneFreeShippingCodes.push(fsCode);
        }
      } catch (err: any) {
        this.logger.error(
          `[${params.source}] Error handling standalone free shipping code ${fsCode}: ${err.message}`,
        );
      }
    }

    return result;
  }

  /**
   * Handle cancellation of an online Shopify/Courierify order that had redeemed a voucher.
   * - Idempotent via RESTORED_ONLINE_CANCEL / CANCEL_RESTORE_SKIPPED.
   * - If a partial-balance CRD-* child voucher was created:
   *   - If CRD-* is STILL unused, void it (and delete/expire it on Shopify) and restore original voucher.
   *   - If CRD-* was ALREADY redeemed, skip restoration to prevent double-crediting.
   */
  async handleOnlineOrderCancelled(
    params: CancelOnlineOrderVouchersParams,
  ): Promise<{ restoredCodes: string[]; skippedCodes: string[] }> {
    const restoredCodes: string[] = [];
    const skippedCodes: string[] = [];

    const orderFilters = this.buildOrderIdOrFilters(params);
    if (orderFilters.length === 0) {
      return { restoredCodes, skippedCodes };
    }

    const redeemedTxs = await this.prisma.voucherTransaction.findMany({
      where: {
        action: { in: ['REDEEMED_ONLINE', 'PARTIAL_REDEEMED_ONLINE'] },
        OR: orderFilters,
      },
    });

    const processedVoucherIds = new Set<string>();

    for (const rtx of redeemedTxs) {
      if (processedVoucherIds.has(rtx.voucherId)) continue;
      processedVoucherIds.add(rtx.voucherId);

      try {
        const outcome = await this.prisma.$transaction(async (tx) => {
          const alreadyHandled = await tx.voucherTransaction.findFirst({
            where: {
              voucherId: rtx.voucherId,
              action: { in: ['RESTORED_ONLINE_CANCEL', 'CANCEL_RESTORE_SKIPPED'] },
              OR: orderFilters,
            },
          });
          if (alreadyHandled) {
            return { status: 'ALREADY_HANDLED' as const };
          }

          const voucher = await tx.voucher.findUnique({
            where: { id: rtx.voucherId },
          });
          if (!voucher || voucher.isDeleted) {
            return { status: 'NOT_FOUND' as const };
          }

          // Check if a child CRD-* voucher was issued for this order
          const childCrd = await tx.voucher.findFirst({
            where: {
              voucherType: 'CREDIT',
              isDeleted: false,
              OR: [
                { description: { contains: `unused balance from ${voucher.code}` } },
                { description: { contains: `unused balance of ${voucher.code}` } },
              ],
              transactions: {
                some: {
                  action: 'ISSUED',
                  OR: orderFilters,
                },
              },
            },
          });

          const markerParts: string[] = [];
          if (params.shopifyOrderId) {
            markerParts.push(`[ShopifyOrder:${params.shopifyOrderId}]`);
          }
          if (params.orderRef) {
            markerParts.push(`[OrderRef:${params.orderRef}]`);
          }
          if (params.posOrderId) {
            markerParts.push(`[POSOrder:${params.posOrderId}]`);
          }
          const markers = markerParts.join(' ');

          if (childCrd && childCrd.isRedeemed) {
            await tx.voucherTransaction.create({
              data: {
                voucherId: voucher.id,
                orderId: params.posOrderId || undefined,
                action: 'CANCEL_RESTORE_SKIPPED',
                amountUsed: new Prisma.Decimal(0),
                notes: `Order cancelled ${markers} (${params.reason || 'Cancelled'}), but child credit voucher ${childCrd.code} was already redeemed -- skipped restore.`,
              },
            });
            return { status: 'CHILD_ALREADY_REDEEMED' as const, code: voucher.code };
          }

          if (childCrd && !childCrd.isRedeemed) {
            await tx.voucher.update({
              where: { id: childCrd.id },
              data: {
                isActive: false,
                isDeleted: true,
                deletedAt: new Date(),
                remainingBalance: new Prisma.Decimal(0),
              },
            });
            await tx.voucherTransaction.create({
              data: {
                voucherId: childCrd.id,
                orderId: params.posOrderId || undefined,
                action: 'VOIDED',
                amountUsed: new Prisma.Decimal(0),
                notes: `Voided because parent order was cancelled ${markers}`,
              },
            });
          }

          const restoredBalance = Number(voucher.faceValue);
          await tx.voucher.update({
            where: { id: voucher.id },
            data: {
              isRedeemed: false,
              isActive: true,
              remainingBalance: new Prisma.Decimal(restoredBalance),
              shopifySyncStatus: voucher.shopifyPriceRuleId ? 'SYNCED' : voucher.shopifySyncStatus,
            },
          });

          await tx.voucherTransaction.create({
            data: {
              voucherId: voucher.id,
              orderId: params.posOrderId || undefined,
              action: 'RESTORED_ONLINE_CANCEL',
              amountUsed: new Prisma.Decimal(0),
              notes: `Restored Rs ${restoredBalance} due to online order cancellation ${markers}${childCrd ? ` (voided unused ${childCrd.code})` : ''}`,
            },
          });

          return {
            status: 'RESTORED' as const,
            voucher,
            childCrd,
          };
        });

        if (outcome.status === 'RESTORED') {
          restoredCodes.push(outcome.voucher.code);

          if ((outcome.childCrd as any)?.shopifyPriceRuleId) {
            await this.shopifyService
              .deletePriceRule((outcome.childCrd as any).shopifyPriceRuleId)
              .catch(() => {});
          }
          if ((outcome.voucher as any).shopifyPriceRuleId) {
            await this.shopifyService
              .reactivatePriceRule(
                (outcome.voucher as any).shopifyPriceRuleId,
                outcome.voucher.expiresAt,
              )
              .catch(() => {});
          }
          if ((outcome.voucher as any).shopifyFreeShippingRuleId) {
            await this.shopifyService
              .reactivatePriceRule(
                (outcome.voucher as any).shopifyFreeShippingRuleId,
                outcome.voucher.expiresAt,
              )
              .catch(() => {});
          }
        } else if (outcome.status === 'CHILD_ALREADY_REDEEMED') {
          skippedCodes.push(outcome.code);
        }
      } catch (err: any) {
        this.logger.error(
          `Error restoring voucher ${rtx.voucherId} on order cancellation: ${err.message}`,
        );
      }
    }

    return { restoredCodes, skippedCodes };
  }
}
