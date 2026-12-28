import {
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
  BadRequestException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../database/prisma.service';
import { StockLedgerService } from '../warehouse/stock-ledger/stock-ledger.service';
import { FbrService } from '../pos-sales/fbr.service';
import { PosSalesService } from '../pos-sales/pos-sales.service';
import { ShopifyService } from '../shopify/shopify.service';
import { ShopifyVoucherLifecycleService } from '../shopify/shopify-voucher-lifecycle.service';
import { MovementType, Prisma } from '@prisma/client';
import {
  CourierifyOrdersResponse,
  CourierifyOrder,
  CourierifyShipmentsResponse,
  CourierifyShipment,
  CourierifyReturnsResponse,
  CourierifySettlementsResponse,
  CourierifySettlement,
  CourierifyReceivablesResponse,
  CourierifyInventrifyReturnsResponse,
  CourierifyInventrifyReturnRatesResponse,
  CourierifyInventrifyStatusSummaryResponse,
  CourierifyNetworkLookupResponse,
  CourierifyDeliveryAnalyticsResponse,
  CourierifyWebhookEnvelope,
  CourierifyVerifyResponse,
} from './interfaces/courierify.interface';
import {
  ListOrdersQueryDto,
  ListShipmentsQueryDto,
  ShipmentActionDto,
  ReceiveReturnBatchDto,
  ReceiveReturnSingleDto,
  SettlementsQueryDto,
} from './dto/courierify.dto';

@Injectable()
export class CourierifyService {
  private readonly logger = new Logger(CourierifyService.name);

  private readonly baseUrl =
    process.env.COURIERIFY_BASE_URL ||
    'https://courierify.growzar.com/api/external';

  private readonly apiKey = process.env.COURIERIFY_API_KEY || '';
  private readonly webhookSecret = process.env.COURIERIFY_WEBHOOK_SECRET || '';

  // In-memory LRU-like set for deduplicating webhook events (up to 10,000 recent event IDs)
  private readonly processedEvents = new Set<string>();
  // Per-order async mutex queue so concurrent webhooks (e.g. shipment.cancelled + shipment.booked) serialize cleanly
  private readonly orderLocks = new Map<string, Promise<void>>();

  private async withOrderLock<T>(lockKey: string | undefined | null, fn: () => Promise<T>): Promise<T> {
    const key = String(lockKey || '')
      .replace(/^CRF-/i, '')
      .replace(/^#+/, '')
      .trim()
      .toLowerCase();
    if (!key) return fn();

    const prev = this.orderLocks.get(key) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((res) => {
      release = res;
    });
    const chained = prev.then(
      () => current,
      () => current,
    );
    this.orderLocks.set(key, chained);

    try {
      await prev.catch(() => undefined);
      return await fn();
    } finally {
      release();
      if (this.orderLocks.get(key) === chained) {
        this.orderLocks.delete(key);
      }
    }
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly stockLedgerService: StockLedgerService,
    private readonly fbrService: FbrService,
    private readonly posSalesService: PosSalesService,
    private readonly shopifyService: ShopifyService,
    @Optional()
    private readonly voucherLifecycle?: ShopifyVoucherLifecycleService,
  ) { }

  private getLifecycle(): ShopifyVoucherLifecycleService {
    return (
      this.voucherLifecycle ??
      new ShopifyVoucherLifecycleService(this.prisma, this.shopifyService)
    );
  }

  /**
   * Helper method to execute authenticated HTTP requests to Courierify API
   */
  private async request<T>(
    endpoint: string,
    options: {
      method?: string;
      params?: Record<string, any>;
      body?: any;
    } = {},
  ): Promise<T> {
    const { method = 'GET', params, body } = options;

    if (!this.apiKey) {
      this.logger.warn(
        'COURIERIFY_API_KEY is not set in environment configuration.',
      );
    }

    let url = `${this.baseUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

    if (params) {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([key, val]) => {
        if (val !== undefined && val !== null && val !== '') {
          searchParams.append(key, String(val));
        }
      });
      const queryString = searchParams.toString();
      if (queryString) {
        url += (url.includes('?') ? '&' : '?') + queryString;
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    this.logger.debug(`[Courierify API] ${method} ${url}`);

    try {
      const res = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });

      if (res.status === 429) {
        const retryAfter = res.headers.get('Retry-After') || '60';
        this.logger.warn(
          `[Courierify API] Rate limited (429). Retry after ${retryAfter}s`,
        );
        throw new HttpException(
          {
            error: 'Rate limit exceeded on Courierify API',
            errorType: 'rate_limit_exceeded',
            retryAfter: parseInt(retryAfter, 10),
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      const json = await res.json();

      if (!res.ok) {
        this.logger.error(
          `[Courierify API Error ${res.status}]: ${JSON.stringify(json)}`,
        );
        throw new HttpException(
          json || { error: 'Courierify API Error', errorType: 'api_error' },
          res.status,
        );
      }

      return json as T;
    } catch (err: any) {
      if (err instanceof HttpException) throw err;

      this.logger.error(`[Courierify API Request Failed]: ${err.message}`, err.stack);
      throw new BadRequestException(
        `Failed to communicate with Courierify API: ${err.message}`,
      );
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //  1. CONNECTION
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Verify an API key and discover shop identity & quota
   */
  async verifyConnection(): Promise<CourierifyVerifyResponse> {
    return this.request<CourierifyVerifyResponse>('/verify');
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //  2. ORDERS
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * List orders with keyset pagination and filters
   */
  async getOrders(
    query: ListOrdersQueryDto,
  ): Promise<CourierifyOrdersResponse> {
    return this.request<CourierifyOrdersResponse>('/orders', {
      params: query,
    });
  }

  /**
   * Get single order details by ID
   */
  async getOrder(id: string): Promise<CourierifyOrder> {
    const rawId = String(id || '').trim();
    // Encode '#' or special characters so fetch URL is not truncated
    const cleanId = encodeURIComponent(rawId);
    const res = await this.request<any>(`/orders/${cleanId}`);
    return res?.order || res;
  }

  /**
   * Get discount code usage and performance
   */
  async getDiscounts(): Promise<any> {
    return this.request<any>('/discounts');
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //  3. SHIPMENTS
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * List shipments/parcels
   */
  async getShipments(
    query: ListShipmentsQueryDto,
  ): Promise<CourierifyShipmentsResponse> {
    return this.request<CourierifyShipmentsResponse>('/shipments', {
      params: query,
    });
  }

  /**
   * Get single shipment details by ID
   */
  async getShipment(id: string): Promise<CourierifyShipment> {
    return this.request<CourierifyShipment>(`/shipments/${id}`);
  }

  /**
   * Perform action on shipment (retry delivery, cancel, re-route)
   */
  async actOnShipment(id: string, dto: ShipmentActionDto): Promise<any> {
    return this.request<any>(`/shipments/${id}/actions`, {
      method: 'POST',
      body: dto,
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //  4. RETURNS
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * List returned parcels
   */
  async getReturns(
    query: ListShipmentsQueryDto,
  ): Promise<CourierifyReturnsResponse> {
    return this.request<CourierifyReturnsResponse>('/returns', {
      params: query,
    });
  }

  /**
   * Mark returned parcels as received in warehouse
   */
  async receiveReturns(
    dto: ReceiveReturnBatchDto | ReceiveReturnSingleDto,
  ): Promise<any> {
    return this.request<any>('/returns/receive', {
      method: 'POST',
      body: dto,
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //  5. SETTLEMENTS (FINANCIFY)
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * List courier payouts / settlements
   */
  async getSettlements(
    query: SettlementsQueryDto,
  ): Promise<CourierifySettlementsResponse> {
    return this.request<CourierifySettlementsResponse>(
      '/financify/settlements',
      {
        params: query,
      },
    );
  }

  /**
   * Get single payout detail
   */
  async getSettlement(id: string): Promise<CourierifySettlement> {
    return this.request<CourierifySettlement>(`/financify/settlements/${id}`);
  }

  /**
   * Get outstanding COD receivables
   */
  async getReceivables(): Promise<CourierifyReceivablesResponse> {
    return this.request<CourierifyReceivablesResponse>(
      '/financify/receivables',
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //  6. INVENTORY (INVENTRIFY)
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * List received returns by line item / SKU
   */
  async getInventrifyReturns(
    query: ListOrdersQueryDto,
  ): Promise<CourierifyInventrifyReturnsResponse> {
    return this.request<CourierifyInventrifyReturnsResponse>(
      '/inventrify/returns',
      { params: query },
    );
  }

  /**
   * Get return rate percentage per SKU
   */
  async getReturnRates(): Promise<CourierifyInventrifyReturnRatesResponse> {
    return this.request<CourierifyInventrifyReturnRatesResponse>(
      '/inventrify/return-rates',
    );
  }

  /**
   * Get units by delivery status per SKU
   */
  async getStatusSummary(): Promise<CourierifyInventrifyStatusSummaryResponse> {
    return this.request<CourierifyInventrifyStatusSummaryResponse>(
      '/inventrify/status-summary',
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //  7. CUSTOMER NETWORK & ANALYTICS
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Lookup cross-merchant COD risk score for a customer phone number
   */
  async lookupCustomerNetwork(
    phone: string,
  ): Promise<CourierifyNetworkLookupResponse> {
    return this.request<CourierifyNetworkLookupResponse>('/network/lookup', {
      params: { phone },
    });
  }

  /**
   * Get aggregated delivery performance analytics
   */
  async getDeliveryAnalytics(): Promise<CourierifyDeliveryAnalyticsResponse> {
    return this.request<CourierifyDeliveryAnalyticsResponse>('/delivery');
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //  8. WEBHOOK VERIFICATION & EVENT HANDLING
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Verify HMAC-SHA256 signature for incoming webhooks
   * Signature format: sha256=<hex> — HMAC of `${timestamp}.${rawBody}`
   */
  verifyWebhookSignature(
    signature: string | undefined,
    timestampStr: string | undefined,
    rawBody: string | Buffer,
  ): boolean {
    if (!this.webhookSecret) {
      this.logger.warn(
        'COURIERIFY_WEBHOOK_SECRET is not configured. Webhook verification failed.',
      );
      return false;
    }

    if (!signature || !timestampStr) {
      return false;
    }

    const timestamp = parseInt(timestampStr, 10);
    if (isNaN(timestamp)) return false;

    // Check if timestamp is older than 5 minutes (300,000 ms) to defeat replay attacks
    const now = Date.now();
    if (Math.abs(now - timestamp) > 5 * 60 * 1000) {
      this.logger.warn(
        `Webhook timestamp expired or out of bounds: diff=${Math.abs(now - timestamp)}ms`,
      );
      return false;
    }

    const bodyString =
      typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');

    const expectedHex = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(`${timestampStr}.${bodyString}`)
      .digest('hex');

    const expectedSignature = `sha256=${expectedHex}`;

    try {
      const expectedBuf = Buffer.from(expectedSignature);
      const actualBuf = Buffer.from(signature);

      if (expectedBuf.length !== actualBuf.length) {
        return false;
      }

      return crypto.timingSafeEqual(expectedBuf, actualBuf);
    } catch (e) {
      this.logger.error('Error comparing signature timingSafeEqual', e);
      return false;
    }
  }

  /**
   * Asynchronously process verified webhook envelope
   */
  async handleWebhook(envelope: CourierifyWebhookEnvelope): Promise<void> {
    const { eventId, topic, data, occurredAt } = envelope;

    // Deduplicate eventId
    if (this.processedEvents.has(eventId)) {
      this.logger.log(`[Courierify Webhook] Duplicate eventId ignored: ${eventId}`);
      return;
    }

    // Keep set size bounded (max 10,000 items)
    if (this.processedEvents.size > 10000) {
      const firstKey = this.processedEvents.values().next().value;
      if (firstKey) this.processedEvents.delete(firstKey);
    }
    this.processedEvents.add(eventId);

    this.logger.log(
      `[Courierify Webhook] Processing event topic: "${topic}" (Id: ${eventId}, OccurredAt: ${occurredAt})`,
    );

    try {
      switch (topic) {
        case 'order.created':
        case 'order.placed':
          // On order.created/placed, record order in POS as pending WITHOUT creating an STN yet
          await this.processOmsOrderToPos(data, occurredAt, { createStn: false, syncExisting: false });
          break;
        case 'order.updated':
        case 'order.edited': {
          const updatedRoot = data?.order || data || {};
          const rawUpdatedStatus = String(updatedRoot.status || '').toLowerCase();
          if (rawUpdatedStatus === 'cancelled' || rawUpdatedStatus === 'canceled' || updatedRoot.cancelledAt) {
            await this.onOrderCancelled(data);
          } else {
            await this.processOmsOrderToPos(data, occurredAt, {
              createStn: false,
              syncExisting: true,
              forceRemoteRefresh: true,
            });
          }
          break;
        }
        case 'shipment.book':
        case 'shipment.booked':
          // On shipment.book / shipment.booked, generate Automatic Transfer Request (STN) and mark booked
          await this.onShipmentBooked(data, occurredAt);
          break;
        case 'shipment.status_changed':
          await this.onShipmentStatusChanged(data);
          break;
        case 'shipment.delivered':
          await this.onShipmentDelivered(data);
          break;
        case 'return.received':
          await this.onReturnReceived(data);
          break;
        case 'settlement.received':
          await this.onSettlementReceived(data);
          break;
        case 'order.cancelled':
        case 'order.canceled':
        case 'shipment.cancelled':
        case 'shipment.canceled':
          await this.onOrderCancelled(data);
          break;
        default:
          this.logger.log(`[Courierify Webhook] Unhandled topic: ${topic}`);
          if (topic && topic.includes('cancel')) {
            await this.onOrderCancelled(data);
          } else if (topic && topic.includes('return')) {
            await this.onReturnReceived(data);
          } else if (topic && topic.includes('shipment')) {
            await this.onShipmentBooked(data, occurredAt);
          }
      }
    } catch (error: any) {
      this.logger.error(
        `[Courierify Webhook Error] Failed to process event ${eventId} (${topic}): ${error.message}`,
        error.stack,
      );
    }
  }

  /**
   * Helper to extract all discount/voucher codes from a payload
   */
  extractDiscountCodesFromPayload(orderData: any): string[] {
    const codes: string[] = [];
    if (!orderData) return codes;

    if (Array.isArray(orderData.discounts?.codes)) {
      for (const c of orderData.discounts.codes) {
        if (typeof c === 'string' && c.trim()) codes.push(c.trim().toUpperCase());
      }
    }
    if (Array.isArray(orderData.discounts?.applications)) {
      for (const app of orderData.discounts.applications) {
        const code = app?.code || app?.title;
        if (typeof code === 'string' && code.trim()) codes.push(code.trim().toUpperCase());
      }
    }
    if (Array.isArray(orderData.discountCodes)) {
      for (const c of orderData.discountCodes) {
        if (typeof c === 'string' && c.trim()) codes.push(c.trim().toUpperCase());
      }
    }
    if (typeof orderData.discounts?.code === 'string' && orderData.discounts.code.trim()) {
      codes.push(orderData.discounts.code.trim().toUpperCase());
    }

    return Array.from(new Set(codes));
  }

  /**
   * Helper to redeem voucher(s) in POS and delete/deactivate from Shopify
   */
  async redeemOrderVouchers(
    discountCodes: string[],
    posOrderId?: string,
    locationId?: string | null,
    discountAmount?: number,
    orderRef?: string,
    merchandiseAmountsByCode?: Record<string, number>,
    shippingAmountsByCode?: Record<string, number>,
  ): Promise<void> {
    if (!discountCodes || discountCodes.length === 0) return;
    await this.getLifecycle().redeemOnlineOrderVouchers({
      discountCodes,
      merchandiseAmountsByCode,
      shippingAmountsByCode,
      fallbackDiscountAmount: discountAmount,
      orderRef,
      posOrderId,
      locationId,
      source: 'COURIERIFY',
    });
  }

  /**
   * Process incoming Courierify / OMS Order into IVAR POS:
   * 1. Location: OMS-IV (code: OMS-IV)
   * 2. Source Warehouse: Warehouse-IV (code: WH-KHI)
   * 3. Auto-creates Customer if not existing
   * 4. Calculates WOST (Without Sales Tax) discounts and taxes
   * 5. Generates STN (TransferRequest) from WH-KHI to OMS-IV with remarks, auto-accepted
   * 6. Generates full POS SalesOrder at OMS-IV with original order date & time, payment status, and cashmemo notes
   * 7. Calls FBR API (if OMS-IV has FBR enabled)
   */
  /**
   * Helper to resolve OMS Location (defaults to OMS-IV / Online)
   */
  async resolveOmsLocation(locationId?: string): Promise<any> {
    if (locationId) {
      const loc = await this.prisma.location.findUnique({
        where: { id: locationId },
      });
      if (loc) return loc;
    }
    let omsLocation = await this.prisma.location.findFirst({
      where: {
        OR: [
          { code: 'OMS-IV' },
          { code: { contains: 'OMS-IV', mode: 'insensitive' } },
          { shortCode: { equals: 'OMS-IV', mode: 'insensitive' } },
          { name: { contains: 'OMS-IV', mode: 'insensitive' } },
        ],
        isDeleted: false,
      },
    });

    if (!omsLocation) {
      omsLocation = await this.prisma.location.findFirst({
        where: { isOnline: true, isDeleted: false },
      });
    }
    return omsLocation;
  }

  /**
   * Helper to resolve Source Warehouse WH-KHI (Warehouse-IV)
   */
  async resolveWarehouseKhi(omsLocation?: any): Promise<any> {
    let warehouseKhi = await this.prisma.warehouse.findFirst({
      where: {
        OR: [
          { code: 'WH-KHI' },
          { code: { contains: 'WH-KHI', mode: 'insensitive' } },
          { name: { contains: 'Warehouse-IV', mode: 'insensitive' } },
          { name: { contains: 'WH-KHI', mode: 'insensitive' } },
        ],
        isDeleted: false,
      },
    });

    if (!warehouseKhi && omsLocation?.warehouseId) {
      warehouseKhi = await this.prisma.warehouse.findUnique({
        where: { id: omsLocation.warehouseId },
      });
    }
    if (!warehouseKhi) {
      warehouseKhi = await this.prisma.warehouse.findFirst({
        where: { isActive: true, isDeleted: false },
      });
    }
    return warehouseKhi;
  }

  /**
   * Merge unit prices from Shopify order line items onto existing Courierify lines
   * without discarding Courierify barcodes or variant metadata.
   */
  private mergeShopifyLinePrices(
    existingLines: any[],
    shopifyLineItems: any[],
  ): any[] {
    if (!Array.isArray(shopifyLineItems) || shopifyLineItems.length === 0) {
      return existingLines;
    }

    if (!Array.isArray(existingLines) || existingLines.length === 0) {
      return shopifyLineItems
        .filter((li: any) => li.current_quantity === undefined || li.current_quantity > 0)
        .map((li: any) => ({
          sku: li.sku,
          title: li.name || li.title,
          quantity: li.current_quantity ?? li.quantity,
          unitPrice: Number(li.price),
        }));
    }

    const usedShopifyIndices = new Set<number>();
    const normalize = (v: any) => String(v || '').toLowerCase().trim();
    const isActiveShopifyLine = (li: any) =>
      li.current_quantity === undefined || Number(li.current_quantity) > 0;

    const hasValidPrice = (l: any) => {
      const p = l?.unitPrice ?? l?.price;
      return p !== undefined && p !== null && p !== '' && Number(p) > 0;
    };

    return existingLines.map((line: any, idx: number) => {
      if (hasValidPrice(line)) {
        return line;
      }

      const lineSku = normalize(line.sku);
      const lineTitle = normalize(line.title);
      const lineVariant = normalize(line.variantTitle);

      const matchesTitle = (li: any) =>
        Boolean(lineTitle) &&
        (normalize(li.title) === lineTitle || normalize(li.name).startsWith(lineTitle));
      const matchesVariant = (li: any) =>
        !lineVariant ||
        normalize(li.variant_title) === lineVariant ||
        (Boolean(li.variant_title) && lineVariant.includes(normalize(li.variant_title)));

      const findMatch = (predicate: (li: any) => boolean) => {
        const activeIdx = shopifyLineItems.findIndex(
          (li: any, sIdx: number) =>
            !usedShopifyIndices.has(sIdx) && isActiveShopifyLine(li) && predicate(li),
        );
        if (activeIdx !== -1) return activeIdx;
        return shopifyLineItems.findIndex(
          (li: any, sIdx: number) => !usedShopifyIndices.has(sIdx) && predicate(li),
        );
      };

      let matchIdx = -1;
      if (lineSku && lineTitle && lineVariant) {
        matchIdx = findMatch(
          (li) => normalize(li.sku) === lineSku && matchesTitle(li) && matchesVariant(li),
        );
      }
      if (matchIdx === -1 && lineSku && lineTitle) {
        matchIdx = findMatch(
          (li) => normalize(li.sku) === lineSku && matchesTitle(li),
        );
      }
      if (matchIdx === -1 && lineTitle && lineVariant) {
        matchIdx = findMatch((li) => matchesTitle(li) && matchesVariant(li));
      }
      if (matchIdx === -1 && lineSku) {
        matchIdx = findMatch((li) => normalize(li.sku) === lineSku);
      }
      if (matchIdx === -1 && lineTitle) {
        matchIdx = findMatch((li) => matchesTitle(li));
      }
      if (
        matchIdx === -1 &&
        existingLines.length === shopifyLineItems.length &&
        !usedShopifyIndices.has(idx)
      ) {
        matchIdx = idx;
      }

      if (matchIdx !== -1) {
        usedShopifyIndices.add(matchIdx);
        const shopifyPrice = Number(shopifyLineItems[matchIdx]?.price);
        if (Number.isFinite(shopifyPrice)) {
          return { ...line, unitPrice: shopifyPrice };
        }
      }

      return line;
    });
  }

  /**
   * Compute expected pre-discount gross total for order items from Courierify money fields.
   */
  private computeTargetPreDiscountGross(
    orderData: any,
    totalDiscountGross: number,
  ): {
    targetPreDiscountGross: number;
    effectiveSubtotal: number;
    subtotalAlreadyIncludesDiscount: boolean;
    isZeroOrder: boolean;
  } {
    const advanceObj = orderData.payment?.advance || orderData.money?.advance;
    const advanceAmt = Number(
      advanceObj?.amount ??
      orderData.advancePayment ??
      orderData.advanceAmount ??
      orderData.partialPayment ??
      0,
    );
    const moneySubtotal = Number(orderData.money?.subtotal || 0);
    const moneyTotal = Number(orderData.money?.total || 0);
    const moneyCod = Number(
      orderData.cod?.amount ??
      orderData.codAmount ??
      orderData.money?.codToCollect ??
      0,
    );
    const shopifyShipping = Number(orderData._shopifyShipping || 0);

    const isZeroOrder =
      Boolean(orderData.money) &&
      moneySubtotal <= 0 &&
      moneyTotal <= 0 &&
      moneyCod <= 0 &&
      advanceAmt <= 0 &&
      totalDiscountGross <= 0;

    const subtotalAlreadyIncludesDiscount =
      moneySubtotal > 0 &&
      moneyTotal > 0 &&
      totalDiscountGross > 0 &&
      (Math.abs(moneySubtotal - totalDiscountGross - moneyTotal) <= 5 ||
        (shopifyShipping > 0 &&
          Math.abs(moneySubtotal - totalDiscountGross + shopifyShipping - moneyTotal) <= 5));

    // On edited Shopify orders (e.g. item removed after order creation), Courierify
    // updates money.total / codToCollect / items.lines, while leaving money.subtotal
    // stuck at the original pre-edit subtotal (> money.total).
    const isStaleSubtotal =
      moneySubtotal > 0 &&
      moneyTotal > 0 &&
      !subtotalAlreadyIncludesDiscount &&
      moneySubtotal > moneyTotal + 5;

    const effectiveSubtotal = isStaleSubtotal ? 0 : moneySubtotal;

    let targetPreDiscountGross = 0;
    if (effectiveSubtotal > 0) {
      targetPreDiscountGross = subtotalAlreadyIncludesDiscount
        ? effectiveSubtotal
        : effectiveSubtotal + totalDiscountGross;
    } else {
      const netTotal = moneyTotal > 0 ? moneyTotal : moneyCod + advanceAmt;
      targetPreDiscountGross =
        Math.max(0, netTotal - shopifyShipping) + totalDiscountGross;
    }

    return {
      targetPreDiscountGross,
      effectiveSubtotal,
      subtotalAlreadyIncludesDiscount,
      isZeroOrder,
    };
  }

  /**
   * Resolve retail unit prices for matched ERP lines in priority order:
   * 1. Explicit price on line (Courierify/Shopify) — restored to pre-discount retail if Shopify returned net discounted prices while discountTotal > 0
   * 2. ERP Item.unitPrice (reconciled proportionally if order subtotal differs due to markdowns)
   * 3. Remaining order total allocated to lines with missing ERP unitPrice
   * 4. Last-resort equal split only when no ERP prices exist
   */
  private resolveMatchedLinePrices(
    matchedEntries: Array<{ line: any; matched: any; qty: number }>,
    allLinesMatched: boolean,
    targetPreDiscountGross: number,
    hasSubtotal: boolean,
    isZeroOrder: boolean,
    totalDiscountGross = 0,
  ): number[] {
    const resolvedPrices = new Array<number>(matchedEntries.length).fill(0);
    const missingIndices: number[] = [];
    let explicitGrossSum = 0;

    matchedEntries.forEach((entry, idx) => {
      const rawExplicit = entry.line.unitPrice ?? entry.line.price;
      const hasExplicit =
        rawExplicit !== undefined &&
        rawExplicit !== null &&
        rawExplicit !== '' &&
        Number.isFinite(Number(rawExplicit));

      if (hasExplicit) {
        const price = Number(rawExplicit);
        resolvedPrices[idx] = price;
        explicitGrossSum += price * entry.qty;
      } else {
        missingIndices.push(idx);
      }
    });

    if (missingIndices.length === 0) {
      // Guard against double-discounting: Shopify/FoxKit line_items[].price can already be
      // post-discount (matching targetPreDiscountGross - totalDiscountGross) while Courierify
      // still sends discountTotal > 0. Restore pre-discount retail prices so subtracting
      // promoDiscountGross (or applying voucher tender) yields the true order total.
      const expectedPostDiscountGross = Math.max(
        0,
        targetPreDiscountGross - totalDiscountGross,
      );
      const explicitIsAlreadyPostDiscount =
        allLinesMatched &&
        totalDiscountGross > 0 &&
        targetPreDiscountGross > explicitGrossSum + 5 &&
        Math.abs(explicitGrossSum - expectedPostDiscountGross) <= 5;

      if (explicitIsAlreadyPostDiscount) {
        let erpKnownSum = 0;
        let allErpKnown = true;
        const erpPrices = matchedEntries.map((entry) => {
          const p = Number(entry.matched?.unitPrice ?? 0);
          if (p > 0) {
            erpKnownSum += p * entry.qty;
          } else {
            allErpKnown = false;
          }
          return p;
        });

        if (allErpKnown && Math.abs(erpKnownSum - targetPreDiscountGross) <= 5) {
          return erpPrices;
        }

        if (explicitGrossSum > 0) {
          const ratio = targetPreDiscountGross / explicitGrossSum;
          return resolvedPrices.map(
            (price) => Math.round(price * ratio * 100) / 100,
          );
        }

        if (allErpKnown && erpKnownSum > 0) {
          const ratio = targetPreDiscountGross / erpKnownSum;
          return erpPrices.map(
            (price) => Math.round(price * ratio * 100) / 100,
          );
        }

        const totalQty = matchedEntries.reduce((sum, e) => sum + e.qty, 0);
        const unitFallback =
          totalQty > 0
            ? Math.round((targetPreDiscountGross / totalQty) * 100) / 100
            : 0;
        return resolvedPrices.map(() => unitFallback);
      }

      return resolvedPrices;
    }

    const remainingTarget = Math.max(0, targetPreDiscountGross - explicitGrossSum);
    if (isZeroOrder && remainingTarget === 0) {
      return resolvedPrices;
    }

    const knownErpIndices: number[] = [];
    const zeroErpIndices: number[] = [];
    let erpKnownSum = 0;
    let zeroErpQty = 0;

    for (const idx of missingIndices) {
      const entry = matchedEntries[idx];
      const erpPrice = Number(entry.matched?.unitPrice ?? 0);
      if (erpPrice > 0) {
        knownErpIndices.push(idx);
        erpKnownSum += erpPrice * entry.qty;
      } else {
        zeroErpIndices.push(idx);
        zeroErpQty += entry.qty;
      }
    }

    if (zeroErpIndices.length === 0) {
      const shouldScaleWithSubtotal =
        hasSubtotal &&
        allLinesMatched &&
        remainingTarget > 0 &&
        erpKnownSum > 0 &&
        Math.abs(erpKnownSum - remainingTarget) > 5;
      const shouldScaleDownWithoutSubtotal =
        !hasSubtotal &&
        allLinesMatched &&
        remainingTarget > 0 &&
        erpKnownSum > remainingTarget + 5;

      const scaleFactor =
        shouldScaleWithSubtotal || shouldScaleDownWithoutSubtotal
          ? remainingTarget / erpKnownSum
          : 1;

      for (const idx of knownErpIndices) {
        const erpPrice = Number(matchedEntries[idx].matched.unitPrice);
        resolvedPrices[idx] =
          scaleFactor === 1
            ? erpPrice
            : Math.round(erpPrice * scaleFactor * 100) / 100;
      }
      return resolvedPrices;
    }

    if (knownErpIndices.length > 0) {
      if (remainingTarget > erpKnownSum) {
        for (const idx of knownErpIndices) {
          resolvedPrices[idx] = Number(matchedEntries[idx].matched.unitPrice);
        }
        const unknownPool = remainingTarget - erpKnownSum;
        const unitFallback =
          zeroErpQty > 0 ? Math.round((unknownPool / zeroErpQty) * 100) / 100 : 0;
        for (const idx of zeroErpIndices) {
          resolvedPrices[idx] = unitFallback;
        }
      } else if (remainingTarget > 0 && allLinesMatched && erpKnownSum > 0) {
        const ratio = remainingTarget / erpKnownSum;
        for (const idx of knownErpIndices) {
          resolvedPrices[idx] =
            Math.round(Number(matchedEntries[idx].matched.unitPrice) * ratio * 100) / 100;
        }
      } else {
        for (const idx of knownErpIndices) {
          resolvedPrices[idx] = Number(matchedEntries[idx].matched.unitPrice);
        }
      }
      return resolvedPrices;
    }

    // All matched items lack an ERP price: fall back to even distribution across qty
    const fallbackUnit =
      zeroErpQty > 0 && remainingTarget > 0
        ? Math.round((remainingTarget / zeroErpQty) * 100) / 100
        : 0;
    for (const idx of zeroErpIndices) {
      resolvedPrices[idx] = fallbackUnit;
    }
    return resolvedPrices;
  }

  /**
   * Match Courierify / Shopify line items strictly against ERP Item.barCode.
   * Never falls back to Item.sku so shared style SKUs cannot silently pick a wrong variant.
   */
  async matchOrderLinesByBarcode(rawLines: any[]): Promise<{
    matchedEntries: Array<{ line: any; matched: any; qty: number }>;
    unmatchedLines: Array<{
      title: string | null;
      variantTitle: string | null;
      sku: string | null;
      barcode: string | null;
      quantity: number;
      unitPrice: number | null;
      reason: string;
    }>;
  }> {
    const candidateBarcodes = Array.from(
      new Set(
        rawLines
          .flatMap((l: any) => {
            const explicitBc =
              l?.barcode || l?.barCode || l?.item_barcode || l?.variant_barcode;
            return explicitBc ? [explicitBc] : l?.sku ? [l.sku] : [];
          })
          .filter(Boolean)
          .map((s: any) => String(s).trim()),
      ),
    );

    const matchedItems =
      candidateBarcodes.length > 0
        ? await this.prisma.item.findMany({
            where: {
              isActive: true,
              barCode: { in: candidateBarcodes, mode: 'insensitive' },
            },
            select: {
              id: true,
              itemId: true,
              sku: true,
              barCode: true,
              description: true,
              unitPrice: true,
              unitCost: true,
              taxRate1: true,
              hsCodeStr: true,
              hsCode: { select: { hsCode: true } },
              size: { select: { name: true } },
              color: { select: { name: true } },
            },
          })
        : [];

    const itemLookupByBarcode = new Map<string, any>();
    for (const it of matchedItems) {
      if (it.barCode) {
        itemLookupByBarcode.set(it.barCode.toLowerCase().trim(), it);
      }
    }

    const matchedEntries: Array<{ line: any; matched: any; qty: number }> = [];
    const unmatchedLines: Array<{
      title: string | null;
      variantTitle: string | null;
      sku: string | null;
      barcode: string | null;
      quantity: number;
      unitPrice: number | null;
      reason: string;
    }> = [];

    for (const line of rawLines) {
      const explicitBarcode =
        line?.barcode ||
        line?.barCode ||
        line?.item_barcode ||
        line?.variant_barcode;
      const barcodeKey = explicitBarcode
        ? String(explicitBarcode).toLowerCase().trim()
        : null;
      const skuKey = line?.sku ? String(line.sku).toLowerCase().trim() : null;

      // Strict barcode match against Item.barCode (only try sku against Item.barCode if explicit barcode absent)
      let matched = barcodeKey ? itemLookupByBarcode.get(barcodeKey) : null;
      if (!matched && !barcodeKey && skuKey) {
        matched = itemLookupByBarcode.get(skuKey);
      }

      const qty = Number(line?.quantity ?? line?.current_quantity ?? 1) || 1;
      if (!matched) {
        unmatchedLines.push({
          title: line?.title || line?.name || null,
          variantTitle: line?.variantTitle || line?.variant_title || null,
          sku: line?.sku ? String(line.sku).trim() : null,
          barcode: explicitBarcode ? String(explicitBarcode).trim() : null,
          quantity: qty,
          unitPrice:
            line?.unitPrice !== undefined && line?.unitPrice !== null
              ? Number(line.unitPrice)
              : line?.price !== undefined && line?.price !== null
                ? Number(line.price)
                : null,
          reason: explicitBarcode
            ? 'BARCODE_NOT_FOUND_IN_ERP'
            : 'MISSING_BARCODE',
        });
        continue;
      }

      matchedEntries.push({
        line,
        matched,
        qty,
      });
    }

    return { matchedEntries, unmatchedLines };
  }

  /**
   * Evaluate whether a Courierify OMS order should be red-flagged based on items.count,
   * total quantity, and skipped/unmatched barcode lines.
   */
  evaluateRedFlag(params: {
    orderData: any;
    rawLines: any[];
    matchedEntries: Array<{ line: any; matched: any; qty: number }>;
    unmatchedLines: Array<{
      title: string | null;
      variantTitle: string | null;
      sku: string | null;
      barcode: string | null;
      quantity: number;
      unitPrice: number | null;
      reason: string;
    }>;
  }) {
    const { orderData, rawLines, matchedEntries, unmatchedLines } = params;
    const rawCount = orderData?.items?.count;
    const hasExplicitCount =
      rawCount !== undefined && rawCount !== null && !isNaN(Number(rawCount));
    const expectedItemCount = hasExplicitCount
      ? Number(rawCount)
      : rawLines.length;
    const expectedTotalQty =
      rawLines.length > 0
        ? rawLines.reduce((sum, l) => sum + (Number(l?.quantity) || 1), 0)
        : expectedItemCount;

    const matchedLineCount = matchedEntries.length;
    const matchedTotalQty = matchedEntries.reduce((sum, e) => sum + e.qty, 0);

    const reasons: string[] = [];
    if (matchedEntries.length === 0 && (rawLines.length > 0 || expectedItemCount > 0)) {
      reasons.push(
        `Zero items matched by barcode in ERP (expected ${expectedItemCount})`,
      );
    }
    if (unmatchedLines.length > 0) {
      const missed = unmatchedLines
        .map((u) => u.barcode || u.sku || u.title || 'Unknown')
        .join(', ');
      reasons.push(
        `${unmatchedLines.length} item(s) skipped due to barcode mismatch: ${missed}`,
      );
    } else if (
      hasExplicitCount &&
      matchedLineCount !== expectedItemCount &&
      matchedTotalQty !== expectedItemCount
    ) {
      reasons.push(
        `Item count mismatch: Courierify count ${expectedItemCount} vs ERP matched ${matchedLineCount} (qty ${matchedTotalQty})`,
      );
    } else if (matchedTotalQty !== expectedTotalQty) {
      reasons.push(
        `Item quantity mismatch: Expected qty ${expectedTotalQty} vs ERP matched qty ${matchedTotalQty}`,
      );
    }

    const courierifySnapshot = {
      items: {
        count: expectedItemCount,
        summary: orderData?.items?.summary || null,
        lines: rawLines.map((l: any) => ({
          title: l?.title || l?.name || null,
          variantTitle: l?.variantTitle || l?.variant_title || null,
          sku: l?.sku ? String(l.sku).trim() : null,
          barcode:
            l?.barcode ||
            l?.barCode ||
            l?.item_barcode ||
            l?.variant_barcode ||
            null,
          quantity: Number(l?.quantity) || 1,
          unitPrice:
            l?.unitPrice !== undefined && l?.unitPrice !== null
              ? Number(l.unitPrice)
              : l?.price !== undefined && l?.price !== null
                ? Number(l.price)
                : null,
        })),
      },
      unmatchedLines,
      money: orderData?.money || null,
      discounts: orderData?.discounts || null,
      capturedAt: new Date().toISOString(),
    };

    return {
      isRedFlagged: reasons.length > 0,
      redFlagReason: reasons.length > 0 ? reasons.join(' | ') : null,
      expectedItemCount,
      expectedTotalQty,
      courierifySnapshot,
    };
  }

  /**
   * Fetch live Shopify order (and Courierify fallback) with real variant barcodes
   * and run ERP barcode matching for the OMS Reconcile Modal.
   */
  async getShopifyOrderReference(orderRef: string) {
    const cleanRef = String(orderRef || '').trim();
    if (!cleanRef) {
      return { shopifyOrder: null, courierifyOrder: null, lines: [] };
    }

    const [shopifyOrder, courierifyOrder] = await Promise.all([
      this.shopifyService.getOrder(cleanRef).catch(() => null),
      this.getOrder(cleanRef).catch(() => null),
    ]);

    const cfLines: any[] =
      courierifyOrder?.items?.lines || (courierifyOrder as any)?.lineItems || [];

    const activeShopifyLines: any[] = Array.isArray(shopifyOrder?.line_items)
      ? shopifyOrder.line_items.filter(
          (li: any) =>
            li.current_quantity === undefined || Number(li.current_quantity) > 0,
        )
      : [];

    let variantBarcodes = new Map<string, string>();
    if (activeShopifyLines.length > 0) {
      const variantIds = activeShopifyLines
        .map((li: any) => li.variant_id)
        .filter(Boolean);
      variantBarcodes = await this.shopifyService.getVariantBarcodes(variantIds);
    }

    // Build unified reference lines preferring live Shopify lines (since user edits on Shopify),
    // enriched with Shopify variant barcode or Courierify barcode fallback.
    let refLines: any[] = [];
    if (activeShopifyLines.length > 0) {
      refLines = activeShopifyLines.map((li: any) => {
        const vid = li.variant_id ? String(li.variant_id) : '';
        const cfMatch = cfLines.find(
          (cf: any) =>
            (li.sku &&
              cf.sku &&
              String(cf.sku).trim().toLowerCase() ===
                String(li.sku).trim().toLowerCase()) ||
            (li.title &&
              cf.title &&
              String(cf.title).trim().toLowerCase() ===
                String(li.title).trim().toLowerCase()),
        );
        const barcode =
          variantBarcodes.get(vid) ||
          li.barcode ||
          cfMatch?.barcode ||
          cfMatch?.barCode ||
          null;
        const qty = Number(li.current_quantity ?? li.quantity ?? 1);
        const unitPrice = Number(li.price ?? cfMatch?.unitPrice ?? 0);
        return {
          title: li.title || li.name,
          variantTitle: li.variant_title || cfMatch?.variantTitle || null,
          sku: li.sku || null,
          barcode,
          quantity: qty,
          unitPrice,
        };
      });
    } else if (cfLines.length > 0) {
      refLines = cfLines.map((cf: any) => ({
        title: cf.title || cf.name,
        variantTitle: cf.variantTitle || cf.variant_title || null,
        sku: cf.sku || null,
        barcode:
          cf.barcode || cf.barCode || cf.item_barcode || cf.variant_barcode || null,
        quantity: Number(cf.quantity ?? 1),
        unitPrice: Number(cf.unitPrice ?? cf.price ?? 0),
      }));
    }

    const { matchedEntries } = await this.matchOrderLinesByBarcode(refLines);
    const matchedByLine = new Map<any, any>();
    for (const m of matchedEntries) {
      matchedByLine.set(m.line, m.matched);
    }

    const enrichedLines = refLines.map((l) => {
      const erpItem = matchedByLine.get(l) || null;
      return {
        ...l,
        erpMatched: Boolean(erpItem),
        erpItem: erpItem
          ? {
              id: erpItem.id,
              itemId: erpItem.itemId,
              sku: erpItem.sku,
              barCode: erpItem.barCode,
              description: erpItem.description,
              unitPrice: Number(erpItem.unitPrice || 0),
              taxRate1: Number(erpItem.taxRate1 || 18),
              size: erpItem.size?.name || null,
              color: erpItem.color?.name || null,
            }
          : null,
      };
    });

    const shipping = shopifyOrder
      ? Number(
          shopifyOrder.total_shipping_price_set?.shop_money?.amount ??
            (Array.isArray(shopifyOrder.shipping_lines)
              ? shopifyOrder.shipping_lines.reduce(
                  (s: number, l: any) =>
                    s + Number(l?.discounted_price ?? l?.price ?? 0),
                  0,
                )
              : 0),
        )
      : 0;

    const discountBreakdown = shopifyOrder
      ? this.shopifyService.extractOrderDiscountBreakdown?.(shopifyOrder)
      : null;

    return {
      source: shopifyOrder ? 'shopify' : courierifyOrder ? 'courierify' : 'none',
      orderName: shopifyOrder?.name || courierifyOrder?.orderName || cleanRef,
      financialStatus:
        shopifyOrder?.financial_status ||
        courierifyOrder?.payment?.financialStatus ||
        null,
      fulfillmentStatus: shopifyOrder?.fulfillment_status || null,
      cancelledAt: shopifyOrder?.cancelled_at || null,
      totalPrice: shopifyOrder
        ? Number(shopifyOrder.current_total_price ?? shopifyOrder.total_price ?? 0)
        : Number(courierifyOrder?.money?.total ?? 0),
      subtotalPrice: shopifyOrder
        ? Number(
            shopifyOrder.current_subtotal_price ?? shopifyOrder.subtotal_price ?? 0,
          )
        : Number(courierifyOrder?.money?.subtotal ?? 0),
      totalDiscounts: shopifyOrder
        ? Number(
            shopifyOrder.current_total_discounts ??
              shopifyOrder.total_discounts ??
              0,
          )
        : Number(courierifyOrder?.discounts?.total ?? 0),
      shippingCharges: shipping,
      merchandiseDiscount: discountBreakdown?.totalMerchandiseDiscount ?? 0,
      discountCodes: shopifyOrder
        ? this.shopifyService.extractDiscountCodesFromOrder(shopifyOrder)
        : courierifyOrder?.discounts?.codes || [],
      lines: enrichedLines,
    };
  }

  /**
   * Reconcile linked Outbound/Return TR/STNs + StockLedger + InventoryItem when an OMS order
   * is manually edited from Sales History. Updates existing TR/STN items in place and posts
   * immutable StockLedger deltas for WH-KHI and OMS-IV.
   */
  async syncReconciledOrderStnTx(
    tx: any,
    params: {
      salesOrder: any;
      reconciledItems: Array<{ itemId: string; quantity: number }>;
      reconciledByUserId?: string;
    },
  ): Promise<{ updatedStns: string[]; createdStn?: string }> {
    const { salesOrder, reconciledItems } = params;
    const omsLocation = await this.resolveOmsLocation(salesOrder.locationId);
    const warehouseKhi = omsLocation
      ? await this.resolveWarehouseKhi(omsLocation)
      : null;

    if (!omsLocation || !warehouseKhi) {
      throw new BadRequestException(
        'Target OMS-IV location or source WH-KHI warehouse not found',
      );
    }

    const stns = await this.getOrderStns(tx, salesOrder);
    const outboundStns = stns.filter(
      (s) => s.transferType === 'WAREHOUSE_TO_OUTLET',
    );
    const returnStns = stns.filter(
      (s) => s.transferType === 'OUTLET_TO_WAREHOUSE',
    );

    const statusLower = String(salesOrder.status || '').toLowerCase();
    const isPendingDispatch = ['pending', 'draft'].includes(statusLower);
    const isReturnedOrCancelled = ['returned', 'cancelled', 'voided'].includes(
      statusLower,
    );

    const aggTarget = this.aggregateItemsById(reconciledItems);
    const targetMap = new Map<string, number>(
      aggTarget.map((it) => [it.itemId, it.quantity]),
    );

    const updatedStns: string[] = [];
    let createdStn: string | undefined = undefined;
    const auditStamp = new Date().toISOString().slice(0, 10);

    const trackingMatch = String(salesOrder.notes || '').match(
      /Tracking:\s*([^\s|,]+)/i,
    );
    const courierMatch = String(salesOrder.notes || '').match(
      /Courier:\s*([^|,]+)/i,
    );
    const trackingNo = trackingMatch ? trackingMatch[1].trim() : 'Pending';
    const courierName = courierMatch ? courierMatch[1].trim() : 'Courier';
    const primaryRef = salesOrder.referenceNumber || salesOrder.orderNumber;

    // Helper: update TransferRequestItem rows of a TransferRequest to match `desiredItems`
    const replaceTrItems = async (tr: any, desiredItems: Array<{ itemId: string; quantity: number }>) => {
      await tx.transferRequestItem.deleteMany({
        where: { transferRequestId: tr.id },
      });
      if (desiredItems.length > 0) {
        await tx.transferRequestItem.createMany({
          data: desiredItems.map((it) => ({
            transferRequestId: tr.id,
            itemId: it.itemId,
            quantity: new Prisma.Decimal(it.quantity),
            fulfilledQty: new Prisma.Decimal(it.quantity),
          })),
        });
      }
      const nextNotes = String(tr.notes || '').includes(`[RECONCILED ${auditStamp}]`)
        ? tr.notes
        : `${tr.notes || ''} | [RECONCILED ${auditStamp}]`.trim();
      await tx.transferRequest.update({
        where: { id: tr.id },
        data: { notes: nextNotes },
      });
      updatedStns.push(tr.requestNo);
    };

    // Helper: adjust WH-KHI & OMS-IV StockLedger + InventoryItem by signed outbound delta (+ means more shipped out)
    const applyOutboundDelta = async (
      itemId: string,
      delta: number,
      stnId: string,
    ) => {
      if (delta === 0) return;

      // 1. WH-KHI leg (OUTBOUND if delta > 0, INBOUND reversal if delta < 0)
      await this.stockLedgerService.createEntry(
        {
          itemId,
          warehouseId: warehouseKhi.id,
          qty: -delta,
          movementType:
            delta > 0 ? MovementType.OUTBOUND : MovementType.INBOUND,
          referenceType: 'TRANSFER_REQUEST',
          referenceId: stnId,
          allowNegativeStock: true,
        },
        tx,
      );

      const whStock = await tx.inventoryItem.findFirst({
        where: {
          itemId,
          warehouseId: warehouseKhi.id,
          locationId: null,
          status: 'AVAILABLE',
        },
      });
      if (whStock) {
        await tx.inventoryItem.update({
          where: { id: whStock.id },
          data: { quantity: { increment: -delta } },
        });
      } else {
        await tx.inventoryItem.create({
          data: {
            itemId,
            warehouseId: warehouseKhi.id,
            locationId: null,
            quantity: -delta,
            status: 'AVAILABLE',
          },
        });
      }

      // 2. OMS-IV STN receipt leg
      await this.stockLedgerService.createEntry(
        {
          itemId,
          warehouseId: warehouseKhi.id,
          locationId: omsLocation.id,
          qty: delta,
          movementType:
            delta > 0 ? MovementType.INBOUND : MovementType.OUTBOUND,
          referenceType: 'TRANSFER_REQUEST',
          referenceId: stnId,
          allowNegativeStock: true,
        },
        tx,
      );

      // 3. OMS-IV POS_SALE leg (balances STN receipt leg)
      await this.stockLedgerService.createEntry(
        {
          itemId,
          warehouseId: warehouseKhi.id,
          locationId: omsLocation.id,
          qty: -delta,
          movementType:
            delta > 0 ? MovementType.OUTBOUND : MovementType.INBOUND,
          referenceType: 'POS_SALE',
          referenceId: salesOrder.id,
          allowNegativeStock: true,
        },
        tx,
      );
    };

    // Case 1: Pending order (not booked/dispatched yet) -> no STN yet
    if (isPendingDispatch && outboundStns.length === 0) {
      return { updatedStns };
    }

    // Case 2: No Outbound STN exists yet on a booked/delivered order (e.g., 0 items matched initially)
    if (outboundStns.length === 0 && !isReturnedOrCancelled) {
      const newStn = await this.executeOutboundStnTx(tx, {
        salesOrderId: salesOrder.id,
        primaryRef,
        courierName,
        trackingNo,
        warehouseKhiId: warehouseKhi.id,
        omsLocationId: omsLocation.id,
        items: aggTarget,
      });
      if (newStn) {
        createdStn = newStn.requestNo;
        updatedStns.push(newStn.requestNo);
      }
      return { updatedStns, createdStn };
    }

    // Case 3: Outbound STN exists and order is active (no Return STN)
    if (outboundStns.length > 0 && returnStns.length === 0 && !isReturnedOrCancelled) {
      const primaryStn = outboundStns[outboundStns.length - 1];
      const currentNetMap = this.computeNetDispatchedMap(stns);

      // Compute what primaryStn should hold so sum across all outboundStns == targetMap
      const otherStnsNet = new Map<string, number>();
      for (const s of outboundStns) {
        if (s.id === primaryStn.id) continue;
        for (const ti of s.items || []) {
          otherStnsNet.set(
            ti.itemId,
            (otherStnsNet.get(ti.itemId) || 0) +
              Number(ti.fulfilledQty ?? ti.quantity ?? 0),
          );
        }
      }

      const desiredPrimaryItems: Array<{ itemId: string; quantity: number }> = [];
      for (const [itemId, tQty] of targetMap.entries()) {
        const rem = Math.max(0, tQty - (otherStnsNet.get(itemId) || 0));
        if (rem > 0) desiredPrimaryItems.push({ itemId, quantity: rem });
      }
      await replaceTrItems(primaryStn, desiredPrimaryItems);

      const allItemIds = new Set<string>([
        ...currentNetMap.keys(),
        ...targetMap.keys(),
      ]);
      for (const itemId of allItemIds) {
        const curQty = currentNetMap.get(itemId) || 0;
        const nextQty = targetMap.get(itemId) || 0;
        await applyOutboundDelta(itemId, nextQty - curQty, primaryStn.id);
      }
      return { updatedStns };
    }

    // Case 4: Returned / Cancelled order with Return STN(s) -> keep both Outbound & Return STN aligned
    if (outboundStns.length > 0 && returnStns.length > 0) {
      const latestOut = outboundStns[outboundStns.length - 1];
      const latestRet = returnStns[returnStns.length - 1];
      await replaceTrItems(latestOut, aggTarget);
      await replaceTrItems(latestRet, aggTarget);
    }

    return { updatedStns };
  }

  /**
   * Calculate WOST, promo discount, tax, and line totals for resolved POS lines.
   */
  public buildOrderItemsFinancials(
    resolvedLines: Array<{
      item: any;
      qty: number;
      retailPrice: number;
      taxRate: number;
      taxDivisor: number;
      lineGross: number;
      orderItemId?: string;
    }>,
    promoDiscountGross: number,
  ) {
    const totalGross = resolvedLines.reduce((sum, l) => sum + l.lineGross, 0);
    let orderSubtotalWOST = 0;
    let orderDiscountWOST = 0;
    let orderTaxAmount = 0;
    let orderGrandTotal = 0;

    const orderItemsData: Array<{
      orderItemId?: string;
      itemId: string;
      quantity: number;
      unitPrice: number;
      discountPercent: number;
      discountAmount: number;
      taxPercent: number;
      taxAmount: number;
      lineTotal: number;
      sku: string;
      description: string;
      hsCode: string | null;
    }> = [];

    for (const line of resolvedLines) {
      const shareOfGrossDiscount =
        totalGross > 0 && promoDiscountGross > 0
          ? Math.round((line.lineGross / totalGross) * promoDiscountGross * 100) /
          100
          : 0;

      // WOST = Retail / (1 + Tax%)
      const wostPerUnit = line.retailPrice / line.taxDivisor;
      const lineTotalWOST = Math.round(wostPerUnit * line.qty * 100) / 100;

      // Discount on WOST = Promo Discount / (1 + Tax%)
      const lineDiscountWOST =
        shareOfGrossDiscount > 0
          ? Math.round((shareOfGrossDiscount / line.taxDivisor) * 100) / 100
          : 0;
      const afterDiscWOST = Math.max(0, lineTotalWOST - lineDiscountWOST);

      // Tax on amount after promo discount
      const lineTaxAmt =
        Math.round(afterDiscWOST * (line.taxRate / 100) * 100) / 100;
      const lineTotal = Math.round((afterDiscWOST + lineTaxAmt) * 100) / 100;

      const discPct =
        lineTotalWOST > 0 && lineDiscountWOST > 0
          ? Math.round((lineDiscountWOST / lineTotalWOST) * 100 * 100) / 100
          : 0;

      orderSubtotalWOST += lineTotalWOST;
      orderDiscountWOST += lineDiscountWOST;
      orderTaxAmount += lineTaxAmt;
      orderGrandTotal += lineTotal;

      orderItemsData.push({
        orderItemId: line.orderItemId,
        itemId: line.item.id,
        quantity: line.qty,
        unitPrice: line.retailPrice,
        discountPercent: discPct,
        discountAmount: lineDiscountWOST,
        taxPercent: line.taxRate,
        taxAmount: lineTaxAmt,
        lineTotal,
        sku: line.item.sku,
        description: line.item.description || 'Item',
        hsCode: line.item.hsCode?.hsCode || line.item.hsCodeStr || null,
      });
    }

    return {
      orderSubtotalWOST,
      orderDiscountWOST,
      orderTaxAmount,
      orderGrandTotal,
      orderItemsData,
    };
  }

  /**
   * Self-heal an unreturned, non-FBR-synced Courierify order whose line items were
   * previously split equally, inflated by a stale pre-edit Courierify subtotal, or
   * double-discounted (net discounted unitPrice stored while promoDiscountGross was
   * subtracted again) when the true order total is unambiguous.
   */
  async repairEqualSplitOrderIfNeeded(order: any): Promise<boolean> {
    if (
      !order ||
      !order.notes?.includes('Source: Courierify') ||
      order.fbrStatus === 'SYNCED' ||
      order.fbrInvoiceNumber ||
      !Array.isArray(order.items) ||
      order.items.length === 0
    ) {
      return false;
    }

    const orderUnitPrices = order.items.map((oi: any) => Number(oi.unitPrice));
    const isEqualUnitPrices = new Set(orderUnitPrices).size === 1;

    const erpPrices = order.items.map((oi: any) => Number(oi.item?.unitPrice ?? 0));
    const hasDifferentOrderVsErp = order.items.some(
      (_: any, idx: number) =>
        erpPrices[idx] > 0 && Math.abs(orderUnitPrices[idx] - erpPrices[idx]) > 0.01,
    );

    const deliveryMatch = order.notes.match(/Delivery Charges:\s*Rs\.?\s*([\d.,]+)/i);
    const deliveryCharges =
      deliveryMatch && deliveryMatch[1]
        ? parseFloat(deliveryMatch[1].replace(/,/g, '')) || 0
        : 0;

    const discountMatch = order.notes.match(/Discount:\s*Rs\.?\s*([\d.,]+)/i);
    const promoDiscountGross =
      discountMatch && discountMatch[1]
        ? parseFloat(discountMatch[1].replace(/,/g, '')) || 0
        : 0;

    let knownErpSum = 0;
    let zeroErpCount = 0;
    let zeroErpQty = 0;
    let sumOrderRetail = 0;
    for (let i = 0; i < order.items.length; i++) {
      const qty = Number(order.items[i].quantity) || 1;
      sumOrderRetail += orderUnitPrices[i] * qty;
      const erpPrice = erpPrices[i];
      if (erpPrice > 0) {
        knownErpSum += erpPrice * qty;
      } else {
        zeroErpCount++;
        zeroErpQty += qty;
      }
    }

    // Case A: Equal-split across 2+ differing ERP items matching grandTotal (e.g. #128484)
    const expectedFromGrandTotal = Math.max(
      0,
      Number(order.grandTotal) - deliveryCharges + promoDiscountGross,
    );
    const isEqualSplitMatch =
      isEqualUnitPrices &&
      hasDifferentOrderVsErp &&
      order.items.length >= 2 &&
      new Set(erpPrices).size > 1 &&
      expectedFromGrandTotal > 0 &&
      ((zeroErpCount === 0 &&
        Math.abs(knownErpSum - expectedFromGrandTotal) <= 5) ||
        (zeroErpCount === 1 &&
          knownErpSum > 0 &&
          expectedFromGrandTotal > knownErpSum));

    // Case B: Stale pre-edit Courierify subtotal (e.g. #121770: grandTotal 12750, COD 8500, ERP 4250+4250=8500)
    const tenderSum =
      Number(order.cashAmount || 0) +
      Number(order.cardAmount || 0) +
      Number(order.voucherAmount || 0);
    const expectedFromTenders = Math.max(
      0,
      tenderSum - deliveryCharges + promoDiscountGross,
    );
    const isStaleSubtotalMatch =
      isEqualUnitPrices &&
      hasDifferentOrderVsErp &&
      order.paymentStatus !== 'paid' &&
      !order.notes.includes('Advance Paid') &&
      tenderSum > 0 &&
      Number(order.grandTotal) > tenderSum + 5 &&
      zeroErpCount === 0 &&
      Math.abs(knownErpSum - expectedFromTenders) <= 5;

    // Case C: Double-discounted order (e.g. #132290: unitPrices already post-discount 15345,
    // promoDiscountGross 1705 subtracted again to grandTotal 13640, while COD tender is 15345)
    const isDoubleDiscountedMatch =
      promoDiscountGross > 0 &&
      Number(order.discountAmount || 0) > 0 &&
      tenderSum > 0 &&
      tenderSum > Number(order.grandTotal) + 5 &&
      Math.abs(tenderSum - Number(order.grandTotal) - promoDiscountGross) <= 5 &&
      Math.abs(sumOrderRetail - (tenderSum - deliveryCharges)) <= 5;

    if (!isEqualSplitMatch && !isStaleSubtotalMatch && !isDoubleDiscountedMatch) {
      return false;
    }

    const targetPreDiscountItemsGross = isStaleSubtotalMatch
      ? expectedFromTenders
      : isDoubleDiscountedMatch
        ? sumOrderRetail + promoDiscountGross
        : expectedFromGrandTotal;

    const useErpDirectlyForDoubleDiscount =
      isDoubleDiscountedMatch &&
      zeroErpCount === 0 &&
      Math.abs(knownErpSum - targetPreDiscountItemsGross) <= 5;

    const scaleRatioForDoubleDiscount =
      isDoubleDiscountedMatch && sumOrderRetail > 0
        ? targetPreDiscountItemsGross / sumOrderRetail
        : 1;

    const resolvedLines = order.items.map((oi: any, i: number) => {
      const qty = Number(oi.quantity) || 1;
      const erpPrice = erpPrices[i];
      let retailPrice: number;
      if (isDoubleDiscountedMatch) {
        retailPrice = useErpDirectlyForDoubleDiscount
          ? erpPrice
          : Math.round(orderUnitPrices[i] * scaleRatioForDoubleDiscount * 100) / 100;
      } else {
        retailPrice =
          erpPrice > 0
            ? erpPrice
            : Math.round(((targetPreDiscountItemsGross - knownErpSum) / zeroErpQty) * 100) / 100;
      }
      const taxRate = Number(oi.taxPercent || oi.item?.taxRate1 || 18);
      const taxDivisor = 1 + taxRate / 100;
      return {
        orderItemId: oi.id,
        item: {
          id: oi.itemId,
          sku: oi.item?.sku || '',
          description: oi.item?.description || 'Item',
        },
        qty,
        retailPrice,
        taxRate,
        taxDivisor,
        lineGross: retailPrice * qty,
      };
    });

    const {
      orderSubtotalWOST,
      orderDiscountWOST,
      orderTaxAmount,
      orderGrandTotal,
      orderItemsData,
    } = this.buildOrderItemsFinancials(resolvedLines, promoDiscountGross);

    const rawUpdatedGrandTotal = orderGrandTotal + deliveryCharges;
    const updatedGrandTotal =
      Math.abs(rawUpdatedGrandTotal - Math.round(rawUpdatedGrandTotal)) <= 0.05
        ? Math.round(rawUpdatedGrandTotal)
        : Math.round(rawUpdatedGrandTotal * 100) / 100;
    const updatedNotes =
      (isStaleSubtotalMatch || isDoubleDiscountedMatch) && order.notes
        ? order.notes.replace(
          /Total Order:\s*Rs\.?\s*[\d.,]+/i,
          `Total Order: Rs. ${updatedGrandTotal}`,
        )
        : order.notes;

    await this.prisma.$transaction(async (tx) => {
      for (const it of orderItemsData) {
        if (!it.orderItemId) continue;
        await tx.salesOrderItem.update({
          where: { id: it.orderItemId },
          data: {
            unitPrice: new Prisma.Decimal(it.unitPrice),
            discountPercent: new Prisma.Decimal(it.discountPercent),
            discountAmount: new Prisma.Decimal(it.discountAmount),
            taxPercent: new Prisma.Decimal(it.taxPercent),
            taxAmount: new Prisma.Decimal(it.taxAmount),
            lineTotal: new Prisma.Decimal(it.lineTotal),
          },
        });
      }

      await tx.salesOrder.update({
        where: { id: order.id },
        data: {
          subtotal: new Prisma.Decimal(orderSubtotalWOST),
          discountAmount: new Prisma.Decimal(orderDiscountWOST),
          taxAmount: new Prisma.Decimal(orderTaxAmount),
          grandTotal: new Prisma.Decimal(updatedGrandTotal),
          ...(updatedNotes !== order.notes ? { notes: updatedNotes } : {}),
        },
      });
    });

    this.logger.log(
      `[Courierify POS] Repaired item prices for order #${order.orderNumber} (${order.referenceNumber || 'N/A'}) (${isDoubleDiscountedMatch ? 'double-discount fix' : 'ERP price reconciliation'}).`,
    );
    return true;
  }

  /**
   * Find an existing POS SalesOrder matching Courierify orderName / orderId across
   * raw, `#`-prefixed, stripped, and `CRF-`-prefixed variants.
   */
  private async findExistingSalesOrder(
    ref?: string | number | null,
    orderId?: string | number | null,
    salesOrderId?: string | null,
  ): Promise<any> {
    const includeRelations = {
      items: true,
      returns: { select: { id: true } },
    };

    if (salesOrderId) {
      return this.prisma.salesOrder.findUnique({
        where: { id: salesOrderId },
        include: includeRelations,
      });
    }

    const candidates = new Set<string>();
    for (const rawVal of [ref, orderId]) {
      if (rawVal === undefined || rawVal === null || rawVal === '') continue;
      const raw = String(rawVal).trim();
      const stripped = raw.replace(/^CRF-/i, '').replace(/^#+/, '').trim();
      candidates.add(raw);
      if (stripped) {
        candidates.add(stripped);
        candidates.add(`#${stripped}`);
        candidates.add(`CRF-${stripped}`);
        candidates.add(`CRF-#${stripped}`);
      }
      candidates.add(`CRF-${raw}`);
    }

    const candidateList = Array.from(candidates).filter(Boolean);
    if (candidateList.length === 0) return null;

    return this.prisma.salesOrder.findFirst({
      where: {
        OR: [
          { referenceNumber: { in: candidateList, mode: 'insensitive' } },
          { orderNumber: { in: candidateList, mode: 'insensitive' } },
        ],
      },
      include: includeRelations,
    });
  }

  /**
   * Extract tracking numbers recorded in SalesOrder.notes in chronological order.
   */
  private extractTrackingNumbersFromNotes(notes?: string | null): string[] {
    if (!notes) return [];
    const results: string[] = [];
    const regex = /Tracking:\s*([^\s|,]+)/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(notes)) !== null) {
      const val = String(match[1] || '').trim();
      if (val && val.toLowerCase() !== 'pending') {
        results.push(val);
      }
    }
    return results;
  }

  /**
   * Fetch all COMPLETED Outbound & Return STNs belonging to a SalesOrder.
   */
  private async getOrderStns(txOrPrisma: any, salesOrder: any): Promise<any[]> {
    const stnNumbersInNotes = Array.from(
      new Set(String(salesOrder.notes || '').match(/\bTR-\d+\b/g) || []),
    );
    const strippedRef = String(salesOrder.referenceNumber || '')
      .replace(/^#+/, '')
      .trim();

    return txOrPrisma.transferRequest.findMany({
      where: {
        transferType: { in: ['WAREHOUSE_TO_OUTLET', 'OUTLET_TO_WAREHOUSE'] },
        status: 'COMPLETED',
        OR: [
          { notes: { contains: `ref:${salesOrder.id}` } },
          ...(salesOrder.orderNumber
            ? [{ notes: { contains: salesOrder.orderNumber } }]
            : []),
          ...(strippedRef
            ? [{ notes: { contains: `Order #${strippedRef} ` } }]
            : []),
          ...(stnNumbersInNotes.length > 0
            ? [{ requestNo: { in: stnNumbersInNotes } }]
            : []),
        ],
      },
      include: { items: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Compute net dispatched quantity per itemId across all Outbound (+qty) and Return (-qty) STNs.
   */
  private computeNetDispatchedMap(stns: any[]): Map<string, number> {
    const netMap = new Map<string, number>();
    for (const stn of stns) {
      const sign = stn.transferType === 'WAREHOUSE_TO_OUTLET' ? 1 : -1;
      for (const ti of stn.items || []) {
        const qty = Number(ti.fulfilledQty ?? ti.quantity ?? 0);
        if (qty <= 0) continue;
        netMap.set(ti.itemId, (netMap.get(ti.itemId) || 0) + sign * qty);
      }
    }
    return netMap;
  }

  /**
   * Generate next unique TransferRequest requestNo (TR-XXXXXX).
   */
  private async generateUniqueTrNo(tx: any): Promise<string> {
    const trCount = await tx.transferRequest.count();
    let trSeq = trCount + 1;
    let requestNo = `TR-${String(trSeq).padStart(6, '0')}`;
    while (
      await tx.transferRequest.findUnique({
        where: { requestNo },
        select: { id: true },
      })
    ) {
      trSeq++;
      requestNo = `TR-${String(trSeq).padStart(6, '0')}`;
    }
    return requestNo;
  }

  /**
   * Aggregate an item list by itemId so STNs never create duplicate item rows.
   */
  private aggregateItemsById(
    items: Array<{ itemId: string; quantity: number }>,
  ): Array<{ itemId: string; quantity: number }> {
    const map = new Map<string, number>();
    for (const it of items) {
      const qty = Number(it.quantity || 0);
      if (!it.itemId || qty <= 0) continue;
      map.set(it.itemId, (map.get(it.itemId) || 0) + qty);
    }
    return Array.from(map.entries()).map(([itemId, quantity]) => ({
      itemId,
      quantity,
    }));
  }

  /**
   * Execute an atomic Outbound STN (WH-KHI -> OMS-IV -> POS_SALE) inside an active transaction.
   */
  private async executeOutboundStnTx(
    tx: any,
    params: {
      salesOrderId: string;
      primaryRef: string;
      customerName?: string;
      courierName: string;
      trackingNo: string;
      warehouseKhiId: string;
      omsLocationId: string;
      items: Array<{ itemId: string; quantity: number }>;
      remarksPrefix?: string;
    },
  ): Promise<any | null> {
    const aggItems = this.aggregateItemsById(params.items);
    if (aggItems.length === 0) return null;

    const requestNo = await this.generateUniqueTrNo(tx);
    const label = params.remarksPrefix || 'STN for Online OMS Order';
    const custPart = params.customerName ? ` (${params.customerName})` : '';
    const stnRemarks = `${label} #${params.primaryRef}${custPart} | Courier: ${params.courierName} | Tracking: ${params.trackingNo} | ref:${params.salesOrderId}`;

    const stn = await tx.transferRequest.create({
      data: {
        requestNo,
        fromWarehouseId: params.warehouseKhiId,
        toLocationId: params.omsLocationId,
        transferType: 'WAREHOUSE_TO_OUTLET',
        status: 'COMPLETED',
        notes: stnRemarks,
        items: {
          create: aggItems.map((it) => ({
            itemId: it.itemId,
            quantity: new Prisma.Decimal(it.quantity),
            fulfilledQty: new Prisma.Decimal(it.quantity),
          })),
        },
      },
    });

    for (const it of aggItems) {
      // 1. WH-KHI Outbound
      await this.stockLedgerService.createEntry(
        {
          itemId: it.itemId,
          warehouseId: params.warehouseKhiId,
          qty: -it.quantity,
          movementType: MovementType.OUTBOUND,
          referenceType: 'TRANSFER_REQUEST',
          referenceId: stn.id,
          allowNegativeStock: true,
        },
        tx,
      );

      const whStock = await tx.inventoryItem.findFirst({
        where: {
          itemId: it.itemId,
          warehouseId: params.warehouseKhiId,
          locationId: null,
          status: 'AVAILABLE',
        },
      });
      if (whStock) {
        await tx.inventoryItem.update({
          where: { id: whStock.id },
          data: { quantity: { decrement: it.quantity } },
        });
      } else {
        await tx.inventoryItem.create({
          data: {
            itemId: it.itemId,
            warehouseId: params.warehouseKhiId,
            locationId: null,
            quantity: -it.quantity,
            status: 'AVAILABLE',
          },
        });
      }

      // 2. OMS-IV Inbound (STN receipt)
      await this.stockLedgerService.createEntry(
        {
          itemId: it.itemId,
          warehouseId: params.warehouseKhiId,
          locationId: params.omsLocationId,
          qty: it.quantity,
          movementType: MovementType.INBOUND,
          referenceType: 'TRANSFER_REQUEST',
          referenceId: stn.id,
          allowNegativeStock: true,
        },
        tx,
      );

      const omsStock = await tx.inventoryItem.findFirst({
        where: {
          itemId: it.itemId,
          locationId: params.omsLocationId,
          status: 'AVAILABLE',
        },
      });
      if (omsStock) {
        await tx.inventoryItem.update({
          where: { id: omsStock.id },
          data: { quantity: { increment: it.quantity } },
        });
      } else {
        await tx.inventoryItem.create({
          data: {
            itemId: it.itemId,
            warehouseId: params.warehouseKhiId,
            locationId: params.omsLocationId,
            quantity: it.quantity,
            status: 'AVAILABLE',
          },
        });
      }

      // 3. POS_SALE Outbound at OMS-IV (balances inbound STN)
      await this.stockLedgerService.createEntry(
        {
          itemId: it.itemId,
          warehouseId: params.warehouseKhiId,
          locationId: params.omsLocationId,
          qty: -it.quantity,
          movementType: MovementType.OUTBOUND,
          referenceType: 'POS_SALE',
          referenceId: params.salesOrderId,
          allowNegativeStock: true,
        },
        tx,
      );

      const currentOmsStock = await tx.inventoryItem.findFirst({
        where: {
          itemId: it.itemId,
          locationId: params.omsLocationId,
          status: 'AVAILABLE',
        },
      });
      if (currentOmsStock) {
        await tx.inventoryItem.update({
          where: { id: currentOmsStock.id },
          data: { quantity: { decrement: it.quantity } },
        });
      }
    }

    return stn;
  }

  /**
   * Execute an atomic Return STN (POS_CANCELLED/POS_RETURN + OMS-IV -> WH-KHI) inside an active transaction.
   */
  private async executeReturnStnTx(
    tx: any,
    params: {
      salesOrderId: string;
      primaryRef: string;
      reason: string;
      isCancelled: boolean;
      trackingNumber?: string;
      origStnRef?: string;
      warehouseKhiId: string;
      omsLocationId: string;
      items: Array<{ itemId: string; quantity: number }>;
    },
  ): Promise<any | null> {
    const aggItems = this.aggregateItemsById(params.items);
    if (aggItems.length === 0) return null;

    const requestNo = await this.generateUniqueTrNo(tx);
    const trackingInfo = params.trackingNumber
      ? ` | Tracking: ${params.trackingNumber}`
      : '';
    const origStnInfo = params.origStnRef
      ? ` | Outbound STN: ${params.origStnRef}`
      : '';
    const notes = `[AUTO-RETURN] ${params.reason} for Online OMS Order #${params.primaryRef}${trackingInfo}${origStnInfo} | ref:${params.salesOrderId}`;

    const returnStn = await tx.transferRequest.create({
      data: {
        requestNo,
        fromLocationId: params.omsLocationId,
        toWarehouseId: params.warehouseKhiId,
        transferType: 'OUTLET_TO_WAREHOUSE',
        status: 'COMPLETED',
        notes,
        items: {
          create: aggItems.map((it) => ({
            itemId: it.itemId,
            quantity: new Prisma.Decimal(it.quantity),
            fulfilledQty: new Prisma.Decimal(it.quantity),
          })),
        },
      },
    });

    for (const it of aggItems) {
      // A. Reverse POS Sale at OMS-IV (Inbound to OMS-IV)
      await this.stockLedgerService.createEntry(
        {
          itemId: it.itemId,
          warehouseId: params.warehouseKhiId,
          locationId: params.omsLocationId,
          qty: it.quantity,
          movementType: MovementType.INBOUND,
          referenceType: params.isCancelled ? 'POS_CANCELLED' : 'POS_RETURN',
          referenceId: params.salesOrderId,
          allowNegativeStock: true,
        },
        tx,
      );

      const omsStock = await tx.inventoryItem.findFirst({
        where: {
          itemId: it.itemId,
          locationId: params.omsLocationId,
          status: 'AVAILABLE',
        },
      });
      if (omsStock) {
        await tx.inventoryItem.update({
          where: { id: omsStock.id },
          data: { quantity: { increment: it.quantity } },
        });
      } else {
        await tx.inventoryItem.create({
          data: {
            itemId: it.itemId,
            warehouseId: params.warehouseKhiId,
            locationId: params.omsLocationId,
            quantity: it.quantity,
            status: 'AVAILABLE',
          },
        });
      }

      // B. Return STN: Outbound from OMS-IV
      await this.stockLedgerService.createEntry(
        {
          itemId: it.itemId,
          warehouseId: params.warehouseKhiId,
          locationId: params.omsLocationId,
          qty: -it.quantity,
          movementType: MovementType.OUTBOUND,
          referenceType: 'TRANSFER_REQUEST',
          referenceId: returnStn.id,
          allowNegativeStock: true,
        },
        tx,
      );

      const currentOmsStock = await tx.inventoryItem.findFirst({
        where: {
          itemId: it.itemId,
          locationId: params.omsLocationId,
          status: 'AVAILABLE',
        },
      });
      if (currentOmsStock) {
        await tx.inventoryItem.update({
          where: { id: currentOmsStock.id },
          data: { quantity: { decrement: it.quantity } },
        });
      }

      // C. Return STN: Inbound to WH-KHI (Stock back in warehouse)
      await this.stockLedgerService.createEntry(
        {
          itemId: it.itemId,
          warehouseId: params.warehouseKhiId,
          locationId: null,
          qty: it.quantity,
          movementType: MovementType.INBOUND,
          referenceType: 'TRANSFER_REQUEST',
          referenceId: returnStn.id,
          allowNegativeStock: true,
        },
        tx,
      );

      const whStock = await tx.inventoryItem.findFirst({
        where: {
          itemId: it.itemId,
          warehouseId: params.warehouseKhiId,
          locationId: null,
          status: 'AVAILABLE',
        },
      });
      if (whStock) {
        await tx.inventoryItem.update({
          where: { id: whStock.id },
          data: { quantity: { increment: it.quantity } },
        });
      } else {
        await tx.inventoryItem.create({
          data: {
            itemId: it.itemId,
            warehouseId: params.warehouseKhiId,
            locationId: null,
            quantity: it.quantity,
            status: 'AVAILABLE',
          },
        });
      }
    }

    return returnStn;
  }

  /**
   * Resolve Courierify + Shopify payload, match ERP items, and calculate WOST financials.
   */
  private async resolveOrderPayloadAndFinancials(
    rawOrderData: any,
    occurredAt?: string,
    forceRemoteRefresh = false,
  ) {
    let orderData: any = { ...(rawOrderData || {}) };
    const orderId = orderData.orderId || orderData.id;
    const orderName = orderData.orderName || orderData.orderNumber || orderId;
    const primaryRef = String(orderName || orderId);

    const courierName =
      orderData.shipment?.courier || orderData.courier || 'Courier';
    const trackingNo =
      orderData.shipment?.trackingNumber ||
      orderData.trackingNumber ||
      'Pending';

    if (!orderData.items?.lines && Array.isArray(orderData.lineItems)) {
      orderData.items = { lines: orderData.lineItems };
    }

    let discountCodes = this.extractDiscountCodesFromPayload(orderData);

    const hasMissingLinePrice =
      !orderData.items?.lines ||
      !Array.isArray(orderData.items.lines) ||
      orderData.items.lines.length === 0 ||
      orderData.items.lines.some((l: any) => {
        const p = l?.unitPrice ?? l?.price;
        return p === undefined || p === null || p === '' || Number(p) <= 0;
      });

    const needsFetch = forceRemoteRefresh || hasMissingLinePrice;

    if (needsFetch) {
      try {
        let fetchedOrder: any = await this.getOrder(orderId || orderName);
        if (fetchedOrder && fetchedOrder.order) {
          fetchedOrder = fetchedOrder.order;
        }
        if (fetchedOrder) {
          const hasPayloadDiscounts =
            Number(orderData.discounts?.total || 0) > 0 ||
            (Array.isArray(orderData.discounts?.codes) &&
              orderData.discounts.codes.length > 0) ||
            (Array.isArray(orderData.discounts?.applications) &&
              orderData.discounts.applications.length > 0);

          const mergedMoney =
            fetchedOrder.money || orderData.money
              ? {
                ...(fetchedOrder.money || {}),
                ...(orderData.money || {}),
                ...(fetchedOrder.money?.subtotal !== undefined &&
                  orderData.money?.subtotal === undefined
                  ? { subtotal: fetchedOrder.money.subtotal }
                  : {}),
                ...(fetchedOrder.money?.discountTotal !== undefined &&
                  orderData.money?.discountTotal === undefined
                  ? { discountTotal: fetchedOrder.money.discountTotal }
                  : {}),
              }
              : undefined;

          orderData = {
            ...fetchedOrder,
            ...orderData,
            ...(mergedMoney ? { money: mergedMoney } : {}),
            ...(fetchedOrder.discounts && !hasPayloadDiscounts
              ? { discounts: fetchedOrder.discounts }
              : {}),
          };
          if (fetchedOrder.items?.lines && fetchedOrder.items.lines.length > 0) {
            orderData.items = fetchedOrder.items;
          }
          if (fetchedOrder.customer) {
            const definedIncomingCustomer = Object.fromEntries(
              Object.entries(orderData.customer || {}).filter(
                ([, val]) => val !== undefined,
              ),
            );
            orderData.customer = {
              ...fetchedOrder.customer,
              ...definedIncomingCustomer,
            };
          }
          discountCodes = this.extractDiscountCodesFromPayload(orderData);
        }
      } catch (err: any) {
        this.logger.warn(
          `[Courierify POS] Could not fetch order ${primaryRef} from Courierify API: ${err.message}`,
        );
      }
    }

    const postMergeMissingPrice =
      !orderData.items?.lines ||
      !Array.isArray(orderData.items.lines) ||
      orderData.items.lines.length === 0 ||
      orderData.items.lines.some((l: any) => {
        const p = l?.unitPrice ?? l?.price;
        return p === undefined || p === null || p === '' || Number(p) <= 0;
      });

    const fetchId = orderId || orderName;
    const hasPosVoucherCode = discountCodes.some((c) =>
      /^(FS-)?(GFT|EXC|CRD|CRP|OGT|RFD|SHP)-/i.test(c),
    );
    if (fetchId && (postMergeMissingPrice || discountCodes.length === 0 || hasPosVoucherCode)) {
      this.logger.log(
        `[Courierify POS] Checking Shopify for true prices/discounts for ${fetchId}`,
      );
      try {
        let shopifyOrder = await this.shopifyService.getOrder(String(fetchId));
        if (!shopifyOrder && orderName) {
          const cleanName = String(orderName).replace(/^#+/, '').trim();
          shopifyOrder = await this.shopifyService.getOrder(`#${cleanName}`);
        }
        if (!shopifyOrder && primaryRef) {
          shopifyOrder = await this.shopifyService.getOrder(primaryRef);
        }
        if (shopifyOrder) {
          orderData._shopifyDiscountBreakdown =
            this.shopifyService.extractOrderDiscountBreakdown?.(shopifyOrder);
          if (postMergeMissingPrice && shopifyOrder.line_items) {
            orderData.items = {
              ...(orderData.items || {}),
              lines: this.mergeShopifyLinePrices(
                orderData.items?.lines || [],
                shopifyOrder.line_items,
              ),
            };
          }
          const shopifyShipping = Number(
            shopifyOrder.total_shipping_price_set?.shop_money?.amount ??
            (Array.isArray(shopifyOrder.shipping_lines)
              ? shopifyOrder.shipping_lines.reduce(
                (s: number, l: any) =>
                  s + Number(l?.discounted_price ?? l?.price ?? 0),
                0,
              )
              : 0),
          );
          if (Number.isFinite(shopifyShipping) && shopifyShipping > 0) {
            orderData._shopifyShipping = shopifyShipping;
          }

          const shopifyDiscountTotal = Number(
            shopifyOrder.current_total_discounts ??
            shopifyOrder.total_discounts ??
            0,
          );
          if (
            !orderData.discounts?.total &&
            !orderData.money?.discountTotal &&
            shopifyDiscountTotal > 0
          ) {
            orderData.money = orderData.money || {};
            orderData.money.discountTotal = shopifyDiscountTotal;
          }

          const shCodes =
            this.shopifyService.extractDiscountCodesFromOrder(shopifyOrder);
          for (const code of shCodes) {
            if (!discountCodes.includes(code)) discountCodes.push(code);
          }
        }
      } catch (err: any) {
        this.logger.warn(
          `[Courierify POS] Could not fetch Shopify order ${fetchId}: ${err.message}`,
        );
      }
    }

    const rawLines: Array<{
      sku: string;
      barcode?: string;
      barCode?: string;
      item_barcode?: string;
      variant_barcode?: string;
      quantity: number;
      title?: string;
      unitPrice?: number;
      price?: number;
    }> = orderData.items?.lines || [];

    if (rawLines.length === 0 && Number(orderData.items?.count || 0) === 0) {
      return null;
    }

    const { matchedEntries, unmatchedLines } =
      await this.matchOrderLinesByBarcode(rawLines);

    for (const u of unmatchedLines) {
      this.logger.warn(
        `[Courierify POS] Order ${primaryRef}: Barcode "${u.barcode || 'N/A'}" / SKU "${u.sku || 'N/A'}" did not match any active ERP item by barCode. Line flagged (qty: ${u.quantity}, title: "${u.title || 'N/A'}").`,
      );
    }

    const fallbackBreakdown =
      orderData._shopifyDiscountBreakdown ||
      this.shopifyService.extractOrderDiscountBreakdown?.(orderData) || {
        merchandiseByCode: {},
        shippingByCode: {},
        totalMerchandiseDiscount: 0,
        totalShippingDiscount: 0,
      };
    const merchandiseDiscountByCode: Record<string, number> = {
      ...(fallbackBreakdown.merchandiseByCode || {}),
    };
    const shippingDiscountByCode: Record<string, number> = {
      ...(fallbackBreakdown.shippingByCode || {}),
    };

    // Also inspect Courierify discounts.applications if Shopify order wasn't fetched
    if (Array.isArray(orderData.discounts?.applications)) {
      for (const app of orderData.discounts.applications) {
        const appCode = String(app?.code || app?.title || '')
          .toUpperCase()
          .trim();
        if (!appCode) continue;
        const targetType = String(app?.target_type || app?.targetType || '').toLowerCase();
        const appAmt = Number(app?.amount ?? app?.value ?? 0);
        if (targetType === 'shipping_line' || appCode.startsWith('FS-')) {
          if (shippingDiscountByCode[appCode] === undefined && Number.isFinite(appAmt) && appAmt > 0) {
            shippingDiscountByCode[appCode] = appAmt;
          }
        } else if (
          merchandiseDiscountByCode[appCode] === undefined &&
          String(app?.value_type || app?.valueType || '').toLowerCase() === 'fixed_amount' &&
          Number.isFinite(appAmt) &&
          appAmt > 0
        ) {
          merchandiseDiscountByCode[appCode] = appAmt;
        }
      }
    }

    const totalDiscountGross = Math.max(
      Number(orderData.discounts?.total || 0),
      Number(orderData.money?.discountTotal || 0),
    );

    const voucherPrefixRegex = /^(FS-)?(GFT|EXC|CRD|CRP|OGT|RFD|SHP)-/i;
    const primaryDiscountLookupCodes = discountCodes.map((c) =>
      c.toUpperCase().trim().replace(/^FS-/, ''),
    );
    let dbVouchers: Array<{ id: string; code: string; faceValue: any }> = [];
    if (discountCodes.length > 0) {
      dbVouchers = await this.prisma.voucher.findMany({
        where: {
          OR: [
            { code: { in: primaryDiscountLookupCodes, mode: 'insensitive' } },
            { shopifyFreeShippingCode: { in: discountCodes, mode: 'insensitive' } },
          ],
          isDeleted: false,
        },
        select: { id: true, code: true, faceValue: true },
      });
    }

    const dbVoucherCodeSet = new Set(
      dbVouchers.map((v) => v.code.toUpperCase().trim()),
    );
    const voucherCodes: string[] = [];
    const primaryVoucherCodes: string[] = [];
    const promoCodes: string[] = [];
    for (const raw of discountCodes) {
      const code = String(raw).trim().toUpperCase();
      if (code.startsWith('FS-') || dbVoucherCodeSet.has(code) || voucherPrefixRegex.test(code)) {
        voucherCodes.push(code);
        if (!code.startsWith('FS-')) {
          primaryVoucherCodes.push(code);
        }
      } else {
        promoCodes.push(code);
      }
    }

    const hasVouchers = primaryVoucherCodes.length > 0;
    const dbVoucherFaceSum = dbVouchers.reduce(
      (sum, v) => sum + Number(v.faceValue || 0),
      0,
    );

    const totalShippingDiscount = Object.values(shippingDiscountByCode).reduce(
      (s, v) => s + Number(v || 0),
      0,
    );
    const explicitVoucherMerchSum = primaryVoucherCodes.reduce(
      (s, c) => s + Number(merchandiseDiscountByCode[c] ?? 0),
      0,
    );
    const merchDiscountTotal =
      fallbackBreakdown.totalMerchandiseDiscount > 0
        ? fallbackBreakdown.totalMerchandiseDiscount
        : Math.max(0, totalDiscountGross - totalShippingDiscount);

    let voucherAmount = 0;
    let promoDiscountGross = 0;
    if (hasVouchers) {
      if (explicitVoucherMerchSum > 0) {
        voucherAmount = Math.min(
          explicitVoucherMerchSum,
          dbVoucherFaceSum > 0 ? dbVoucherFaceSum : explicitVoucherMerchSum,
        );
        promoDiscountGross = Math.max(0, merchDiscountTotal - voucherAmount);
      } else if (promoCodes.length === 0) {
        voucherAmount =
          merchDiscountTotal > 0 ? merchDiscountTotal : dbVoucherFaceSum;
        promoDiscountGross = 0;
      } else {
        voucherAmount = Math.min(
          dbVoucherFaceSum > 0 ? dbVoucherFaceSum : merchDiscountTotal,
          merchDiscountTotal,
        );
        promoDiscountGross = Math.max(0, merchDiscountTotal - voucherAmount);
      }
    } else {
      voucherAmount = 0;
      promoDiscountGross = merchDiscountTotal;
    }

    let orderSubtotalWOST = 0;
    let orderDiscountWOST = 0;
    let orderTaxAmount = 0;
    let orderGrandTotal = 0;
    let orderItemsData: Array<{
      orderItemId?: string;
      itemId: string;
      quantity: number;
      unitPrice: number;
      discountPercent: number;
      discountAmount: number;
      taxPercent: number;
      taxAmount: number;
      lineTotal: number;
      sku: string;
      description: string;
      hsCode: string | null;
    }> = [];

    const {
      targetPreDiscountGross,
      effectiveSubtotal,
      subtotalAlreadyIncludesDiscount,
      isZeroOrder,
    } = this.computeTargetPreDiscountGross(orderData, totalDiscountGross);

    if (matchedEntries.length > 0) {
      const resolvedUnitPrices = this.resolveMatchedLinePrices(
        matchedEntries,
        matchedEntries.length === rawLines.length,
        targetPreDiscountGross,
        effectiveSubtotal > 0,
        isZeroOrder,
        totalDiscountGross,
      );

      const resolvedLines = matchedEntries.map(({ matched, qty }, idx) => {
        const retailPrice = resolvedUnitPrices[idx];
        const taxRate = Number(matched.taxRate1 || 18);
        const taxDivisor = 1 + taxRate / 100;
        return {
          item: matched,
          qty,
          retailPrice,
          taxRate,
          taxDivisor,
          lineGross: retailPrice * qty,
        };
      });

      const financials = this.buildOrderItemsFinancials(
        resolvedLines,
        promoDiscountGross,
      );
      orderSubtotalWOST = financials.orderSubtotalWOST;
      orderDiscountWOST = financials.orderDiscountWOST;
      orderTaxAmount = financials.orderTaxAmount;
      orderGrandTotal = financials.orderGrandTotal;
      orderItemsData = financials.orderItemsData;

      if (voucherAmount > orderGrandTotal) {
        voucherAmount = orderGrandTotal;
      }
    } else {
      this.logger.error(
        `[Courierify POS] Order ${primaryRef}: ZERO items matched in ERP by barCode. Order will be created with Red Flag for manual reconciliation.`,
      );
    }

    const redFlag = this.evaluateRedFlag({
      orderData,
      rawLines,
      matchedEntries,
      unmatchedLines,
    });

    const rawFinancialStatus = String(
      orderData.payment?.financialStatus || '',
    ).toLowerCase();
    const isPaid = rawFinancialStatus === 'paid';
    const rawPaymentMethod = String(
      orderData.payment?.method || 'COD',
    ).toUpperCase();

    const advanceObj = orderData.payment?.advance || orderData.money?.advance;
    const advanceAmount = Number(
      advanceObj?.amount ??
        orderData.advancePayment ??
        orderData.advanceAmount ??
        orderData.partialPayment ??
        0,
    );
    const advanceMethod = advanceObj?.method || 'bank_transfer';
    const advanceRef = advanceObj?.reference || '';

    const hasMoneyTotal = Number(orderData.money?.total || 0) > 0;
    const netItemsSubtotal = subtotalAlreadyIncludesDiscount
      ? Math.max(0, effectiveSubtotal - totalDiscountGross)
      : effectiveSubtotal;
    const deliveryCharges =
      netItemsSubtotal > 0 && hasMoneyTotal
        ? Math.max(0, Number(orderData.money.total) - netItemsSubtotal)
        : Math.max(0, Number(orderData._shopifyShipping || 0));

    const rawTotalOrderAmount =
      matchedEntries.length > 0
        ? orderGrandTotal + deliveryCharges
        : Number(orderData.money?.total || 0);
    const totalOrderAmount =
      Math.abs(rawTotalOrderAmount - Math.round(rawTotalOrderAmount)) <= 0.05
        ? Math.round(rawTotalOrderAmount)
        : Math.round(rawTotalOrderAmount * 100) / 100;

    const codAmount = Number(
      orderData.cod?.amount ??
        orderData.codAmount ??
        orderData.money?.codToCollect ??
        (isPaid ? 0 : Math.max(0, totalOrderAmount - voucherAmount - advanceAmount)),
    );

    let paymentStatus = 'unpaid';
    if (isPaid || (advanceAmount > 0 && advanceAmount >= totalOrderAmount)) {
      paymentStatus = 'paid';
    } else if (advanceAmount > 0) {
      paymentStatus = 'partially_paid';
    }

    const cust = orderData.customer || {};
    const customerName = cust.name || 'Online Customer';
    const customerPhone = cust.phone ? String(cust.phone).trim() : undefined;
    const customerEmail = cust.email ? String(cust.email).trim() : undefined;
    const addressPart = cust.correctedAddress || cust.address || '';
    const cityPart = cust.correctedCity || cust.city || '';
    const fullAddress = [addressPart, cityPart].filter(Boolean).join(', ');

    const cashMemoNotes = [
      `Online Order: #${primaryRef}`,
      `Source: Courierify`,
      `Customer: ${customerName} (${customerPhone || 'N/A'})`,
      `City: ${cityPart || 'N/A'}`,
      `Address: ${fullAddress || 'N/A'}`,
      `Courier: ${courierName}`,
      `Tracking: ${trackingNo}`,
      `Payment: ${rawPaymentMethod} (${paymentStatus.toUpperCase()})`,
      `Total Order: Rs. ${totalOrderAmount || orderData.money?.total}`,
      deliveryCharges > 0 ? `Delivery Charges: Rs. ${deliveryCharges}` : null,
      advanceAmount > 0
        ? `Advance Paid: Rs. ${advanceAmount} (${advanceMethod}${advanceRef ? ' Ref: ' + advanceRef : ''})`
        : null,
      `COD to Collect: Rs. ${codAmount}`,
      voucherCodes.length > 0 ? `Vouchers: ${voucherCodes.join(', ')}` : null,
      voucherAmount > 0 ? `Voucher Tender: Rs. ${voucherAmount}` : null,
      promoDiscountGross > 0 ? `Discount: Rs. ${promoDiscountGross}` : null,
    ]
      .filter(Boolean)
      .join(' | ');

    const isCardOrOnline =
      rawPaymentMethod.includes('CARD') ||
      rawPaymentMethod.includes('GATEWAY') ||
      rawPaymentMethod.includes('ONLINE') ||
      rawPaymentMethod.includes('PREPAID') ||
      rawPaymentMethod.includes('STRIPE') ||
      rawPaymentMethod.includes('PAYFAST') ||
      rawPaymentMethod.includes('SHOPIFY');

    let resolvedTenderType = 'cash';
    let resolvedCashAmount: number | undefined = undefined;
    let resolvedCardAmount: number | undefined = undefined;

    if (advanceAmount > 0 && codAmount > 0) {
      resolvedTenderType = 'split';
      resolvedCashAmount = codAmount;
      resolvedCardAmount = advanceAmount;
    } else if (advanceAmount > 0) {
      resolvedTenderType = advanceMethod.toLowerCase().includes('cash')
        ? 'cash'
        : 'card';
      if (resolvedTenderType === 'card') {
        resolvedCardAmount = advanceAmount;
      } else {
        resolvedCashAmount = advanceAmount;
      }
    } else if (isPaid && (isCardOrOnline || rawPaymentMethod !== 'COD')) {
      const paidCardNet = Math.max(
        0,
        Number((totalOrderAmount - voucherAmount).toFixed(2)),
      );
      if (paidCardNet > 0) {
        resolvedTenderType = 'card';
        resolvedCardAmount = paidCardNet;
      } else if (voucherAmount > 0) {
        resolvedTenderType = 'voucher';
      } else {
        resolvedTenderType = 'card';
        resolvedCardAmount = totalOrderAmount;
      }
    } else if (codAmount > 0) {
      resolvedTenderType = 'cash';
      resolvedCashAmount = codAmount;
    } else if (voucherAmount > 0) {
      resolvedTenderType = 'voucher';
    }

    const orderDateRaw =
      orderData.orderedAt || orderData.createdAt || occurredAt;
    const orderDate = orderDateRaw ? new Date(orderDateRaw) : new Date();
    const validOrderDate = !isNaN(orderDate.getTime()) ? orderDate : new Date();

    return {
      orderData,
      primaryRef,
      courierName,
      trackingNo,
      rawLines,
      matchedEntries,
      orderItemsData,
      orderSubtotalWOST,
      orderDiscountWOST,
      orderTaxAmount,
      orderGrandTotal,
      totalOrderAmount,
      deliveryCharges,
      codAmount,
      advanceAmount,
      voucherAmount,
      voucherCodes,
      merchandiseDiscountByCode,
      shippingDiscountByCode,
      promoDiscountGross,
      isPaid,
      rawPaymentMethod,
      isCardOrOnline,
      paymentStatus,
      resolvedTenderType,
      resolvedCashAmount,
      resolvedCardAmount,
      cashMemoNotes,
      validOrderDate,
      customerName,
      customerPhone,
      customerEmail,
      customerCity: cityPart,
      fullAddress,
      unmatchedLines,
      redFlag,
    };
  }

  /**
   * Sync FBR for a Courierify SalesOrder if OMS-IV has FBR enabled and order isn't synced yet.
   */
  private async syncOmsOrderFbr(
    posOrder: any,
    omsLocation: any,
    resolved: NonNullable<
      Awaited<ReturnType<CourierifyService['resolveOrderPayloadAndFinancials']>>
    >,
  ): Promise<void> {
    if (
      !omsLocation?.fbrEnabled ||
      !omsLocation?.fbrBposId ||
      !omsLocation?.fbrBearerToken ||
      posOrder.isRedFlagged ||
      !resolved.orderItemsData ||
      resolved.orderItemsData.length === 0 ||
      posOrder.fbrStatus === 'SYNCED' ||
      posOrder.fbrInvoiceNumber
    ) {
      return;
    }

    try {
      const fbrItems = resolved.orderItemsData.map((it) => ({
        itemId: it.itemId,
        sku: it.sku,
        description: it.description,
        hsCode: it.hsCode,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        taxPercent: it.taxPercent,
        discountAmount: it.discountAmount,
        taxAmount: it.taxAmount,
        lineTotal: it.lineTotal,
      }));

      const fbrPayload = this.fbrService.buildPayload({
        posId: omsLocation.fbrBposId,
        usin: posOrder.orderNumber,
        orderDate: resolved.validOrderDate,
        buyerName: resolved.customerName,
        buyerPhone: resolved.customerPhone || null,
        paymentMode: resolved.isPaid ? 2 : 1,
        invoiceType: 1,
        items: fbrItems,
      });

      const fbrRes = await this.fbrService.postInvoice(
        fbrPayload,
        undefined,
        omsLocation.fbrBearerToken,
      );

      const invNum = fbrRes.FBRInvoiceNumber
        ? String(fbrRes.FBRInvoiceNumber)
        : fbrRes.InvoiceNumber;

      await this.prisma.salesOrder.update({
        where: { id: posOrder.id },
        data: {
          fbrInvoiceNumber: invNum || undefined,
          fbrQrCode: fbrRes.QRCode || undefined,
          fbrStatus: invNum ? 'SYNCED' : 'PENDING',
        },
      });
      this.logger.log(
        `[Courierify POS] FBR synced for #${posOrder.orderNumber}: Invoice ${invNum}`,
      );
    } catch (fbrErr: any) {
      this.logger.error(
        `[Courierify POS] FBR sync failed for #${posOrder.orderNumber}: ${fbrErr.message}`,
      );
      await this.prisma.salesOrder.update({
        where: { id: posOrder.id },
        data: { fbrStatus: 'FAILED' },
      });
    }
  }

  /**
   * Build updated SalesOrder.notes preserving audit tags (STNs, past tracking) while keeping
   * amounts and the latest tracking number accurate.
   */
  private mergeNotesOnOrderSync(
    existingNotes: string | null | undefined,
    params: {
      fallbackNotes: string;
      customerName?: string;
      customerPhone?: string;
      customerCity?: string;
      customerAddress?: string;
      totalOrderAmount?: number;
      codAmount?: number;
      deliveryCharges?: number;
      promoDiscountGross?: number;
      courierName: string;
      trackingNo: string;
      outboundStnNo?: string;
      returnStnNo?: string;
      syncSummary?: string;
    },
  ): string {
    let notes = existingNotes || params.fallbackNotes || '';

    const hasRealName = Boolean(
      params.customerName && params.customerName !== 'Online Customer',
    );
    const hasPhone = Boolean(params.customerPhone);
    if (hasRealName || hasPhone) {
      const existingCustomerMatch = notes.match(/Customer:\s*([^|]*)/i);
      let nextName = params.customerName || 'Online Customer';
      let nextPhone = params.customerPhone || 'N/A';
      if (existingCustomerMatch && existingCustomerMatch[1]) {
        const parenMatch = existingCustomerMatch[1]
          .trim()
          .match(/^(.*?)\s*\(([^)]*)\)\s*$/);
        if (parenMatch) {
          if (!hasRealName && parenMatch[1]?.trim()) {
            nextName = parenMatch[1].trim();
          }
          if (!hasPhone && parenMatch[2]?.trim()) {
            nextPhone = parenMatch[2].trim();
          }
        }
      }
      const customerLine = `Customer: ${nextName} (${nextPhone})`;
      if (/Customer:\s*[^|]*?(?=\s*\||$)/i.test(notes)) {
        notes = notes.replace(
          /Customer:\s*[^|]*?(?=\s*\||$)/i,
          () => customerLine,
        );
      } else {
        notes = notes ? `${notes} | ${customerLine}` : customerLine;
      }
    }

    if (params.customerCity) {
      const cityLine = `City: ${params.customerCity}`;
      if (/City:\s*[^|]*?(?=\s*\||$)/i.test(notes)) {
        notes = notes.replace(/City:\s*[^|]*?(?=\s*\||$)/i, () => cityLine);
      } else {
        notes = notes ? `${notes} | ${cityLine}` : cityLine;
      }
    }

    if (params.customerAddress) {
      const addressLine = `Address: ${params.customerAddress}`;
      if (/Address:\s*[^|]*?(?=\s*\||$)/i.test(notes)) {
        notes = notes.replace(
          /Address:\s*[^|]*?(?=\s*\||$)/i,
          () => addressLine,
        );
      } else {
        notes = notes ? `${notes} | ${addressLine}` : addressLine;
      }
    }

    if (params.totalOrderAmount !== undefined) {
      if (/Total Order:\s*Rs\.?\s*[\d.,]+/i.test(notes)) {
        notes = notes.replace(
          /Total Order:\s*Rs\.?\s*[\d.,]+/i,
          `Total Order: Rs. ${params.totalOrderAmount}`,
        );
      } else {
        notes = `${notes} | Total Order: Rs. ${params.totalOrderAmount}`;
      }
    }

    if (params.codAmount !== undefined) {
      if (/COD to Collect:\s*Rs\.?\s*[\d.,]+/i.test(notes)) {
        notes = notes.replace(
          /COD to Collect:\s*Rs\.?\s*[\d.,]+/i,
          `COD to Collect: Rs. ${params.codAmount}`,
        );
      } else {
        notes = `${notes} | COD to Collect: Rs. ${params.codAmount}`;
      }
    }

    if (params.deliveryCharges && params.deliveryCharges > 0) {
      if (/Delivery Charges:\s*Rs\.?\s*[\d.,]+/i.test(notes)) {
        notes = notes.replace(
          /Delivery Charges:\s*Rs\.?\s*[\d.,]+/i,
          `Delivery Charges: Rs. ${params.deliveryCharges}`,
        );
      } else {
        notes = `${notes} | Delivery Charges: Rs. ${params.deliveryCharges}`;
      }
    }

    if (params.promoDiscountGross && params.promoDiscountGross > 0) {
      if (/Discount:\s*Rs\.?\s*[\d.,]+/i.test(notes)) {
        notes = notes.replace(
          /Discount:\s*Rs\.?\s*[\d.,]+/i,
          `Discount: Rs. ${params.promoDiscountGross}`,
        );
      } else {
        notes = `${notes} | Discount: Rs. ${params.promoDiscountGross}`;
      }
    }

    if (params.trackingNo && params.trackingNo !== 'Pending') {
      const trackings = this.extractTrackingNumbersFromNotes(notes);
      const latestTracking = trackings[trackings.length - 1];
      if (latestTracking !== params.trackingNo) {
        const courierPart =
          params.courierName && params.courierName !== 'Courier'
            ? `Courier: ${params.courierName}`
            : null;
        const shippingNote = [courierPart, `Tracking: ${params.trackingNo}`]
          .filter(Boolean)
          .join(', ');
        notes = notes ? `${notes} | ${shippingNote}` : shippingNote;
      }
    }

    if (params.returnStnNo && !notes.includes(params.returnStnNo)) {
      notes = `${notes} | Return STN: ${params.returnStnNo}`;
    }

    if (params.outboundStnNo && !notes.includes(params.outboundStnNo)) {
      notes = `${notes} | STN: ${params.outboundStnNo}`;
    }

    if (params.syncSummary) {
      notes = `${notes} | ${params.syncSummary}`;
    }

    return notes;
  }

  /**
   * Compare existing SalesOrderItem lines vs resolved lines (aggregated by itemId).
   */
  private haveOrderItemsChanged(
    existingItems: Array<{
      itemId: string;
      quantity: any;
      unitPrice: any;
      lineTotal: any;
    }>,
    nextItems: Array<{
      itemId: string;
      quantity: number;
      unitPrice: number;
      lineTotal: number;
    }>,
  ): boolean {
    const summarize = (arr: any[]) => {
      const m = new Map<string, { qty: number; gross: number; total: number }>();
      for (const it of arr) {
        const q = Number(it.quantity || 0);
        const cur = m.get(it.itemId) || { qty: 0, gross: 0, total: 0 };
        cur.qty += q;
        cur.gross += Number(it.unitPrice || 0) * q;
        cur.total += Number(it.lineTotal || 0);
        m.set(it.itemId, cur);
      }
      return m;
    };

    const a = summarize(existingItems);
    const b = summarize(nextItems);
    if (a.size !== b.size) return true;

    for (const [itemId, aVal] of a.entries()) {
      const bVal = b.get(itemId);
      if (!bVal) return true;
      if (aVal.qty !== bVal.qty) return true;
      if (Math.abs(aVal.gross - bVal.gross) > 0.5) return true;
      if (Math.abs(aVal.total - bVal.total) > 0.5) return true;
    }
    return false;
  }

  /**
   * Sync or re-link the POS Customer record when an existing OMS order is updated or re-booked.
   */
  private async syncExistingOrderCustomer(
    existingOrder: any,
    resolved: {
      customerName: string;
      customerPhone?: string;
      customerEmail?: string;
      fullAddress: string;
    },
  ): Promise<{ customerId: string | null; customerUpdated: boolean }> {
    const hasRealName = Boolean(
      resolved.customerName && resolved.customerName !== 'Online Customer',
    );
    const hasPhone = Boolean(resolved.customerPhone);
    const hasEmail = Boolean(resolved.customerEmail);
    const hasAddress = Boolean(resolved.fullAddress);

    if (!hasRealName && !hasPhone && !hasEmail && !hasAddress) {
      return {
        customerId: existingOrder.customerId || null,
        customerUpdated: false,
      };
    }

    const updateCustomerFields = async (target: any): Promise<boolean> => {
      if (!target?.id || typeof this.prisma.customer?.update !== 'function') {
        return false;
      }
      const nextName = hasRealName ? resolved.customerName : target.name;
      const nextPhone = hasPhone ? resolved.customerPhone : target.contactNo;
      const nextEmail = hasEmail ? resolved.customerEmail : target.email;
      const nextAddress = hasAddress ? resolved.fullAddress : target.address;

      const patch: Record<string, any> = {};
      if (nextName && nextName !== target.name) patch.name = nextName;
      if (nextPhone && nextPhone !== target.contactNo) patch.contactNo = nextPhone;
      if (nextEmail && nextEmail !== target.email) patch.email = nextEmail;
      if (nextAddress && nextAddress !== target.address) patch.address = nextAddress;

      if (Object.keys(patch).length === 0) return false;

      await this.prisma.customer.update({
        where: { id: target.id },
        data: patch,
      });
      return true;
    };

    try {
      const currentCustomer =
        existingOrder.customerId &&
        typeof this.prisma.customer?.findUnique === 'function'
          ? await this.prisma.customer.findUnique({
              where: { id: existingOrder.customerId },
            })
          : null;

      let matchedCustomer: any = null;
      if (hasPhone || hasEmail) {
        matchedCustomer = await this.prisma.customer.findFirst({
          where: {
            OR: [
              ...(resolved.customerPhone
                ? [{ contactNo: resolved.customerPhone }]
                : []),
              ...(resolved.customerEmail
                ? [{ email: resolved.customerEmail }]
                : []),
            ],
          },
        });
      }

      if (matchedCustomer) {
        const updated = await updateCustomerFields(matchedCustomer);
        return {
          customerId: matchedCustomer.id,
          customerUpdated:
            updated || matchedCustomer.id !== (existingOrder.customerId || null),
        };
      }

      if (currentCustomer) {
        const linkedOrderCount =
          typeof this.prisma.salesOrder?.count === 'function'
            ? await this.prisma.salesOrder.count({
                where: { customerId: currentCustomer.id },
              })
            : 1;

        if (linkedOrderCount <= 1) {
          const updated = await updateCustomerFields(currentCustomer);
          return { customerId: currentCustomer.id, customerUpdated: updated };
        }
      }

      const custCode = `CUST-ONL-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
      const createdCustomer = await this.prisma.customer.create({
        data: {
          code: custCode,
          name: resolved.customerName,
          contactNo: resolved.customerPhone,
          email: resolved.customerEmail,
          address: resolved.fullAddress || undefined,
          customerType: 'POS',
        },
        select: { id: true },
      });
      this.logger.log(
        `[Courierify POS] Created updated customer: ${resolved.customerName} (${custCode})`,
      );
      return { customerId: createdCustomer.id, customerUpdated: true };
    } catch (err: any) {
      this.logger.warn(
        `[Courierify POS] Failed to sync customer for order #${existingOrder.orderNumber}: ${err.message}`,
      );
      return {
        customerId: existingOrder.customerId || null,
        customerUpdated: false,
      };
    }
  }

  /**
   * Sync an existing OMS POS SalesOrder when edited (`order.updated`), cancelled->rebooked,
   * or booked (`shipment.booked`). Automatically reconciles SalesOrderItem rows, financials,
   * and net Outbound/Return STNs + StockLedger movements.
   */
  private async _syncExistingOrderFromOmsUnsafe(
    existingOrder: any,
    rawOrderData: any,
    occurredAt?: string,
    options: {
      createStn?: boolean;
      status?: string;
      syncExisting?: boolean;
      forceRemoteRefresh?: boolean;
    } = {},
  ): Promise<any> {
    const primaryRef = String(
      rawOrderData?.orderName ||
        rawOrderData?.orderNumber ||
        rawOrderData?.orderId ||
        rawOrderData?.id ||
        existingOrder.referenceNumber ||
        existingOrder.orderNumber,
    );

    const courierName =
      rawOrderData?.shipment?.courier || rawOrderData?.courier || 'Courier';
    const trackingNo =
      rawOrderData?.shipment?.trackingNumber ||
      rawOrderData?.trackingNumber ||
      'Pending';

    // Protect orders that already underwent POS return/refund or delivery
    const posReturnsCount =
      existingOrder.returns?.length ??
      (await this.prisma.posReturn.count({
        where: { orderId: existingOrder.id },
      }));
    const isProtectedOrder = Boolean(
      existingOrder.returnNumber ||
        existingOrder.refundNumber ||
        posReturnsCount > 0 ||
        existingOrder.status === 'delivered' ||
        existingOrder.status === 'partially_returned',
    );

    if (isProtectedOrder) {
      this.logger.log(
        `[Courierify POS] Order #${existingOrder.orderNumber} (${primaryRef}) is already ${existingOrder.status}/returned on POS; skipping item/stock overwrite.`,
      );
      const updatedNotes = this.mergeNotesOnOrderSync(existingOrder.notes, {
        fallbackNotes: existingOrder.notes || '',
        courierName,
        trackingNo,
      });
      if (updatedNotes !== existingOrder.notes) {
        return this.prisma.salesOrder.update({
          where: { id: existingOrder.id },
          data: { notes: updatedNotes },
        });
      }
      return existingOrder;
    }

    const resolved = await this.resolveOrderPayloadAndFinancials(
      rawOrderData,
      occurredAt,
      Boolean(options.forceRemoteRefresh),
    );

    const omsLocation = await this.resolveOmsLocation(existingOrder.locationId);
    const warehouseKhi = omsLocation
      ? await this.resolveWarehouseKhi(omsLocation)
      : null;

    if (!omsLocation || !warehouseKhi) {
      this.logger.error(
        `[Courierify POS] Cannot sync order #${existingOrder.orderNumber}: missing OMS-IV or WH-KHI.`,
      );
      return existingOrder;
    }

    // If remote/payload resolution failed completely, fall back safely to note update + STN check on existing items
    if (!resolved || resolved.orderItemsData.length === 0) {
      let fallbackNotes = this.mergeNotesOnOrderSync(existingOrder.notes, {
        fallbackNotes: existingOrder.notes || '',
        courierName,
        trackingNo,
      });

      const targetStatus =
        options.createStn !== false
          ? options.status || 'booked'
          : existingOrder.status;
      const shouldBeDispatched =
        options.createStn !== false ||
        !['pending', 'draft', 'cancelled', 'returned'].includes(
          String(existingOrder.status || '').toLowerCase(),
        );

      await this.prisma.$transaction(
        async (tx) => {
          if (shouldBeDispatched && existingOrder.items?.length > 0) {
            const stns = await this.getOrderStns(tx, existingOrder);
            const netMap = this.computeNetDispatchedMap(stns);
            const outboundMissing: Array<{ itemId: string; quantity: number }> = [];
            for (const it of existingOrder.items) {
              const targetQty = Number(it.quantity || 0);
              const curNet = netMap.get(it.itemId) || 0;
              if (targetQty > curNet) {
                outboundMissing.push({
                  itemId: it.itemId,
                  quantity: targetQty - curNet,
                });
              }
            }
            if (outboundMissing.length > 0) {
              const stn = await this.executeOutboundStnTx(tx, {
                salesOrderId: existingOrder.id,
                primaryRef,
                courierName,
                trackingNo,
                warehouseKhiId: warehouseKhi.id,
                omsLocationId: omsLocation.id,
                items: outboundMissing,
              });
              if (stn) {
                fallbackNotes = this.mergeNotesOnOrderSync(fallbackNotes, {
                  fallbackNotes,
                  courierName,
                  trackingNo,
                  outboundStnNo: stn.requestNo,
                });
              }
            }
          }

          await tx.salesOrder.update({
            where: { id: existingOrder.id },
            data: {
              status: targetStatus,
              notes: fallbackNotes,
            },
          });
        },
        { maxWait: 20000, timeout: 60000 },
      );

      return this.prisma.salesOrder.findUnique({
        where: { id: existingOrder.id },
        include: { items: true },
      });
    }

    // All live lines matched ERP items? Only replace items if all active lines matched (prevents accidental item loss on unmapped SKU)
    const allLinesMatched =
      resolved.matchedEntries.length === resolved.rawLines.length &&
      resolved.orderItemsData.length > 0;

    const itemsChanged =
      allLinesMatched &&
      this.haveOrderItemsChanged(
        existingOrder.items || [],
        resolved.orderItemsData,
      );

    const financialsChanged =
      allLinesMatched &&
      (Math.abs(Number(existingOrder.grandTotal) - resolved.totalOrderAmount) > 0.05 ||
        Math.abs(Number(existingOrder.subtotal) - resolved.orderSubtotalWOST) > 0.05 ||
        Math.abs(Number(existingOrder.discountAmount) - resolved.orderDiscountWOST) > 0.05 ||
        Math.abs(Number(existingOrder.taxAmount) - resolved.orderTaxAmount) > 0.05 ||
        Math.abs(Number(existingOrder.cashAmount || 0) - (resolved.resolvedCashAmount || 0)) > 0.05);

    const targetStatus =
      options.createStn !== false
        ? options.status || 'booked'
        : existingOrder.status;

    const shouldBeDispatched =
      options.createStn !== false ||
      !['pending', 'draft', 'cancelled', 'returned'].includes(
        String(existingOrder.status || '').toLowerCase(),
      );

    const effectiveItemsForDispatch = allLinesMatched
      ? resolved.orderItemsData
      : existingOrder.items || [];

    const customerSync = await this.syncExistingOrderCustomer(
      existingOrder,
      resolved,
    );

    const txResult = await this.prisma.$transaction(
      async (tx) => {
        const stns = await this.getOrderStns(tx, existingOrder);
        const netDispatchedMap = this.computeNetDispatchedMap(stns);

        const targetDispatchedMap = new Map<string, number>();
        if (shouldBeDispatched) {
          for (const it of effectiveItemsForDispatch) {
            targetDispatchedMap.set(
              it.itemId,
              (targetDispatchedMap.get(it.itemId) || 0) + Number(it.quantity || 0),
            );
          }
        }

        const allItemIds = new Set<string>([
          ...netDispatchedMap.keys(),
          ...targetDispatchedMap.keys(),
        ]);

        const outboundDeltaItems: Array<{ itemId: string; quantity: number }> = [];
        const returnDeltaItems: Array<{ itemId: string; quantity: number }> = [];

        for (const itemId of allItemIds) {
          const curNet = netDispatchedMap.get(itemId) || 0;
          const targetQty = targetDispatchedMap.get(itemId) || 0;
          const delta = targetQty - curNet;
          if (delta > 0) {
            outboundDeltaItems.push({ itemId, quantity: delta });
          } else if (delta < 0) {
            returnDeltaItems.push({ itemId, quantity: Math.abs(delta) });
          }
        }

        if (itemsChanged || financialsChanged) {
          await tx.salesOrderItem.deleteMany({
            where: { salesOrderId: existingOrder.id },
          });
          await tx.salesOrderItem.createMany({
            data: resolved.orderItemsData.map((it) => ({
              salesOrderId: existingOrder.id,
              itemId: it.itemId,
              quantity: it.quantity,
              unitPrice: new Prisma.Decimal(it.unitPrice),
              discountPercent: new Prisma.Decimal(it.discountPercent),
              discountAmount: new Prisma.Decimal(it.discountAmount),
              taxPercent: new Prisma.Decimal(it.taxPercent),
              taxAmount: new Prisma.Decimal(it.taxAmount),
              lineTotal: new Prisma.Decimal(it.lineTotal),
            })),
          });
        }

        let returnStn: any = null;
        if (returnDeltaItems.length > 0) {
          const latestOutboundStn = [...stns]
            .reverse()
            .find((s) => s.transferType === 'WAREHOUSE_TO_OUTLET');
          returnStn = await this.executeReturnStnTx(tx, {
            salesOrderId: existingOrder.id,
            primaryRef,
            reason: `Order Edited / Item Removed`,
            isCancelled: true,
            trackingNumber:
              resolved.trackingNo !== 'Pending' ? resolved.trackingNo : undefined,
            origStnRef: latestOutboundStn?.requestNo,
            warehouseKhiId: warehouseKhi.id,
            omsLocationId: omsLocation.id,
            items: returnDeltaItems,
          });
        }

        let outboundStn: any = null;
        if (outboundDeltaItems.length > 0) {
          outboundStn = await this.executeOutboundStnTx(tx, {
            salesOrderId: existingOrder.id,
            primaryRef,
            customerName: resolved.customerName,
            courierName: resolved.courierName,
            trackingNo: resolved.trackingNo,
            warehouseKhiId: warehouseKhi.id,
            omsLocationId: omsLocation.id,
            items: outboundDeltaItems,
          });
        }

        const syncSummary =
          itemsChanged || financialsChanged
            ? `[ORDER SYNCED] Items: ${existingOrder.items?.length || 0} -> ${resolved.orderItemsData.length}, Total: Rs. ${resolved.totalOrderAmount}`
            : undefined;

        const updatedNotes = this.mergeNotesOnOrderSync(existingOrder.notes, {
          fallbackNotes: resolved.cashMemoNotes,
          customerName: resolved.customerName,
          customerPhone: resolved.customerPhone,
          customerCity: resolved.customerCity,
          customerAddress: resolved.fullAddress,
          ...(allLinesMatched
            ? {
                totalOrderAmount: resolved.totalOrderAmount,
                codAmount: resolved.codAmount,
                deliveryCharges: resolved.deliveryCharges,
                promoDiscountGross: resolved.promoDiscountGross,
              }
            : {}),
          courierName: resolved.courierName,
          trackingNo: resolved.trackingNo,
          returnStnNo: returnStn?.requestNo,
          outboundStnNo: outboundStn?.requestNo,
          syncSummary,
        });

        const nextPaymentStatus =
          existingOrder.paymentStatus === 'paid'
            ? 'paid'
            : resolved.paymentStatus;

        const shouldUpdateRedFlag = !existingOrder.redFlagResolvedAt;
        const redFlagUpdateData = shouldUpdateRedFlag
          ? {
              isRedFlagged: resolved.redFlag.isRedFlagged,
              redFlagReason: resolved.redFlag.redFlagReason,
              expectedItemCount: resolved.redFlag.expectedItemCount,
              expectedTotalQty: resolved.redFlag.expectedTotalQty,
              courierifySnapshot: resolved.redFlag.courierifySnapshot as any,
            }
          : {};

        const updatedOrder = await tx.salesOrder.update({
          where: { id: existingOrder.id },
          data: {
            status: targetStatus,
            notes: updatedNotes,
            ...(customerSync.customerId &&
            customerSync.customerId !== existingOrder.customerId
              ? { customerId: customerSync.customerId }
              : {}),
            ...redFlagUpdateData,
            ...(itemsChanged || financialsChanged
              ? {
                  subtotal: new Prisma.Decimal(resolved.orderSubtotalWOST),
                  discountAmount: new Prisma.Decimal(resolved.orderDiscountWOST),
                  taxAmount: new Prisma.Decimal(resolved.orderTaxAmount),
                  grandTotal: new Prisma.Decimal(resolved.totalOrderAmount),
                  voucherAmount:
                    resolved.voucherAmount > 0
                      ? new Prisma.Decimal(resolved.voucherAmount)
                      : null,
                  tenderType: resolved.resolvedTenderType,
                  cashAmount: resolved.resolvedCashAmount
                    ? new Prisma.Decimal(resolved.resolvedCashAmount)
                    : null,
                  cardAmount: resolved.resolvedCardAmount
                    ? new Prisma.Decimal(resolved.resolvedCardAmount)
                    : null,
                  paymentMethod: resolved.isCardOrOnline
                    ? 'card'
                    : resolved.rawPaymentMethod,
                  paymentStatus: nextPaymentStatus,
                }
              : {
                  ...(resolved.advanceAmount > 0 && !existingOrder.cardAmount
                    ? {
                        cardAmount: new Prisma.Decimal(resolved.advanceAmount),
                        ...(resolved.codAmount > 0 && !existingOrder.cashAmount
                          ? {
                              cashAmount: new Prisma.Decimal(resolved.codAmount),
                              paymentStatus: 'partially_paid',
                              tenderType: 'split',
                            }
                          : {}),
                      }
                    : {}),
                }),
          },
          include: { items: true },
        });

        return { updatedOrder, outboundStn, returnStn };
      },
      { maxWait: 20000, timeout: 60000 },
    );

    if (
      itemsChanged ||
      financialsChanged ||
      customerSync.customerUpdated ||
      txResult.outboundStn ||
      txResult.returnStn
    ) {
      this.logger.log(
        `[Courierify POS] Synced existing order #${existingOrder.orderNumber} (Ref: ${primaryRef}): ` +
          `itemsChanged=${itemsChanged}, financialsChanged=${financialsChanged}, ` +
          `customerUpdated=${customerSync.customerUpdated}, ` +
          `outboundSTN=${txResult.outboundStn?.requestNo || 'none'}, returnSTN=${txResult.returnStn?.requestNo || 'none'}, ` +
          `status=${targetStatus}`,
      );
    }

    if (txResult.outboundStn && !txResult.updatedOrder.isRedFlagged) {
      await this.syncOmsOrderFbr(txResult.updatedOrder, omsLocation, resolved);
    }

    if (resolved.voucherCodes.length > 0) {
      await this.redeemOrderVouchers(
        resolved.voucherCodes,
        existingOrder.id,
        existingOrder.locationId,
        resolved.voucherAmount,
        primaryRef,
        resolved.merchandiseDiscountByCode,
        resolved.shippingDiscountByCode,
      );
    }

    return txResult.updatedOrder;
  }

  /**
   * Process incoming Courierify / OMS Order into IVAR POS:
   * 1. Location: OMS-IV (code: OMS-IV)
   * 2. Source Warehouse: Warehouse-IV (code: WH-KHI)
   * 3. Auto-creates Customer if not existing
   * 4. Calculates WOST (Without Sales Tax) discounts and taxes
   * 5. Generates STN (TransferRequest) from WH-KHI to OMS-IV with remarks, auto-accepted (only if options.createStn !== false)
   * 6. Generates full POS SalesOrder at OMS-IV with original order date & time, payment status, and cashmemo notes
   * 7. Calls FBR API (if OMS-IV has FBR enabled and order is booked)
   */
  async processOmsOrderToPos(
    rawOrderData: any,
    occurredAt?: string,
    options: {
      createStn?: boolean;
      status?: string;
      syncExisting?: boolean;
      forceRemoteRefresh?: boolean;
    } = { createStn: true },
  ): Promise<any> {
    const root = rawOrderData?.order || rawOrderData || {};
    const lockKey = root.orderName || root.orderNumber || root.orderId || root.id;
    return this.withOrderLock(lockKey, () =>
      this._processOmsOrderToPosUnsafe(rawOrderData, occurredAt, options),
    );
  }

  private async _processOmsOrderToPosUnsafe(
    rawOrderData: any,
    occurredAt?: string,
    options: {
      createStn?: boolean;
      status?: string;
      syncExisting?: boolean;
      forceRemoteRefresh?: boolean;
    } = { createStn: true },
  ): Promise<any> {
    const orderData = rawOrderData || {};
    const orderId = orderData.orderId || orderData.id;
    const orderName = orderData.orderName || orderData.orderNumber || orderId;

    if (!orderName && !orderId) {
      this.logger.warn(
        '[Courierify POS] Order payload missing orderName/orderId. Skipping creation.',
      );
      return null;
    }

    const primaryRef = String(orderName || orderId);

    // 1. Idempotency / Reconciliation Check
    const existingOrder = await this.findExistingSalesOrder(primaryRef, orderId);

    if (existingOrder) {
      if (options.syncExisting || options.createStn !== false) {
        return this._syncExistingOrderFromOmsUnsafe(
          existingOrder,
          orderData,
          occurredAt,
          options,
        );
      }

      // Duplicate order.created / order.placed: only append missing shipping note & redeem vouchers
      const courierName =
        orderData.shipment?.courier || orderData.courier || 'Courier';
      const trackingNo =
        orderData.shipment?.trackingNumber ||
        orderData.trackingNumber ||
        'Pending';
      const updatedNotes = this.mergeNotesOnOrderSync(existingOrder.notes, {
        fallbackNotes: existingOrder.notes || '',
        courierName,
        trackingNo,
      });
      if (updatedNotes !== existingOrder.notes) {
        await this.prisma.salesOrder.update({
          where: { id: existingOrder.id },
          data: { notes: updatedNotes },
        });
      }

      const voucherPrefixRegex = /^(FS-)?(GFT|EXC|CRD|CRP|OGT|RFD|SHP)-/i;
      const discountCodes = this.extractDiscountCodesFromPayload(orderData).filter(
        (c) => voucherPrefixRegex.test(c),
      );
      if (discountCodes.length > 0) {
        const breakdown =
          this.shopifyService.extractOrderDiscountBreakdown?.(orderData) || {
            merchandiseByCode: {},
            shippingByCode: {},
            totalMerchandiseDiscount: 0,
            totalShippingDiscount: 0,
          };
        const discGross =
          breakdown.totalMerchandiseDiscount > 0
            ? breakdown.totalMerchandiseDiscount
            : Math.max(
                0,
                Math.max(
                  Number(orderData.discounts?.total || 0),
                  Number(orderData.money?.discountTotal || 0),
                ) - breakdown.totalShippingDiscount,
              );
        await this.redeemOrderVouchers(
          discountCodes,
          existingOrder.id,
          existingOrder.locationId,
          discGross,
          primaryRef,
          breakdown.merchandiseByCode,
          breakdown.shippingByCode,
        );
      }
      return existingOrder;
    }

    // 2. Resolve payload, Shopify prices, and WOST financials
    const resolved = await this.resolveOrderPayloadAndFinancials(
      orderData,
      occurredAt,
      false,
    );
    if (!resolved) {
      this.logger.warn(
        `[Courierify POS] Order ${primaryRef} has no resolvable line items. Skipping creation.`,
      );
      return null;
    }

    // 3. Resolve Target Location: OMS-IV & Source Warehouse: WH-KHI
    const omsLocation = await this.resolveOmsLocation();
    if (!omsLocation) {
      this.logger.error(
        `[Courierify POS] Target location OMS-IV not found! Cannot process order ${primaryRef}`,
      );
      return null;
    }

    const warehouseKhi = await this.resolveWarehouseKhi(omsLocation);
    if (!warehouseKhi) {
      this.logger.error(
        `[Courierify POS] Source warehouse WH-KHI not found! Cannot process order ${primaryRef}`,
      );
      return null;
    }

    // 4. Customer Resolution & Auto-Creation
    let customerId: string | null = null;
    if (resolved.customerPhone || resolved.customerEmail) {
      const existingCust = await this.prisma.customer.findFirst({
        where: {
          OR: [
            ...(resolved.customerPhone
              ? [{ contactNo: resolved.customerPhone }]
              : []),
            ...(resolved.customerEmail ? [{ email: resolved.customerEmail }] : []),
          ],
        },
        select: { id: true },
      });
      if (existingCust) customerId = existingCust.id;
    }

    if (!customerId) {
      const custCode = `CUST-ONL-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
      try {
        const createdCustomer = await this.prisma.customer.create({
          data: {
            code: custCode,
            name: resolved.customerName,
            contactNo: resolved.customerPhone,
            email: resolved.customerEmail,
            address: resolved.fullAddress || undefined,
            customerType: 'POS',
          },
          select: { id: true },
        });
        customerId = createdCustomer.id;
        this.logger.log(
          `[Courierify POS] Created new customer: ${resolved.customerName} (${custCode})`,
        );
      } catch (err: any) {
        this.logger.warn(
          `[Courierify POS] Failed to create customer: ${err.message}`,
        );
      }
    }

    const shouldCreateStn = options.createStn !== false;

    // 5. Atomic Transaction: Create POS SalesOrder + optional Outbound STN
    const createdResult = await this.prisma.$transaction(
      async (tx) => {
        const orderNumber = await this.posSalesService.generateOrderNumber(
          omsLocation.id,
          tx,
        );

        let posOrder = await tx.salesOrder.create({
          data: {
            orderNumber,
            referenceNumber: primaryRef,
            locationId: omsLocation.id,
            customerId,
            paymentMethod: resolved.isCardOrOnline
              ? 'card'
              : resolved.rawPaymentMethod,
            paymentStatus: resolved.paymentStatus,
            status: options.status || (shouldCreateStn ? 'booked' : 'pending'),
            notes: resolved.cashMemoNotes,
            subtotal: new Prisma.Decimal(resolved.orderSubtotalWOST),
            discountAmount: new Prisma.Decimal(resolved.orderDiscountWOST),
            taxAmount: new Prisma.Decimal(resolved.orderTaxAmount),
            grandTotal: new Prisma.Decimal(resolved.totalOrderAmount),
            voucherAmount:
              resolved.voucherAmount > 0
                ? new Prisma.Decimal(resolved.voucherAmount)
                : undefined,
            tenderType: resolved.resolvedTenderType,
            cashAmount: resolved.resolvedCashAmount
              ? new Prisma.Decimal(resolved.resolvedCashAmount)
              : undefined,
            cardAmount: resolved.resolvedCardAmount
              ? new Prisma.Decimal(resolved.resolvedCardAmount)
              : undefined,
            isRedFlagged: resolved.redFlag.isRedFlagged,
            redFlagReason: resolved.redFlag.redFlagReason,
            expectedItemCount: resolved.redFlag.expectedItemCount,
            expectedTotalQty: resolved.redFlag.expectedTotalQty,
            courierifySnapshot: resolved.redFlag.courierifySnapshot as any,
            createdAt: resolved.validOrderDate,
            items: {
              create: resolved.orderItemsData.map((it) => ({
                itemId: it.itemId,
                quantity: it.quantity,
                unitPrice: new Prisma.Decimal(it.unitPrice),
                discountPercent: new Prisma.Decimal(it.discountPercent),
                discountAmount: new Prisma.Decimal(it.discountAmount),
                taxPercent: new Prisma.Decimal(it.taxPercent),
                taxAmount: new Prisma.Decimal(it.taxAmount),
                lineTotal: new Prisma.Decimal(it.lineTotal),
              })),
            },
          },
        });

        let stn: any = null;
        if (shouldCreateStn && resolved.orderItemsData.length > 0) {
          stn = await this.executeOutboundStnTx(tx, {
            salesOrderId: posOrder.id,
            primaryRef,
            customerName: resolved.customerName,
            courierName: resolved.courierName,
            trackingNo: resolved.trackingNo,
            warehouseKhiId: warehouseKhi.id,
            omsLocationId: omsLocation.id,
            items: resolved.orderItemsData,
          });
          if (stn) {
            posOrder = await tx.salesOrder.update({
              where: { id: posOrder.id },
              data: { notes: `${resolved.cashMemoNotes} | STN: ${stn.requestNo}` },
            });
          }
        }

        return { posOrder, stn };
      },
      { maxWait: 20000, timeout: 60000 },
    );

    this.logger.log(
      `[Courierify POS] Created POS Order #${createdResult.posOrder.orderNumber} ${createdResult.stn ? `(STN #${createdResult.stn.requestNo})` : '(Pending Shipment - No STN yet)'}${resolved.redFlag.isRedFlagged ? ' [RED FLAGGED]' : ''} for OMS Order #${primaryRef}`,
    );

    // 6. FBR Sync (Non-blocking, only for booked, non-red-flagged shipments)
    if (shouldCreateStn && !resolved.redFlag.isRedFlagged && resolved.orderItemsData.length > 0) {
      await this.syncOmsOrderFbr(createdResult.posOrder, omsLocation, resolved);
    }

    // 7. Redeem vouchers in POS and remove/deactivate on Shopify
    if (resolved.voucherCodes.length > 0) {
      await this.redeemOrderVouchers(
        resolved.voucherCodes,
        createdResult.posOrder.id,
        omsLocation.id,
        resolved.voucherAmount,
        primaryRef,
        resolved.merchandiseDiscountByCode,
        resolved.shippingDiscountByCode,
      );
    }

    return createdResult.posOrder;
  }

  /**
   * Helper to create Automatic Transfer Request (STN) for an existing POS SalesOrder:
   * 1. Resolves OMS-IV Location and WH-KHI Warehouse.
   * 2. Creates TransferRequest (from WH-KHI to OMS-IV, status: COMPLETED, transferType: WAREHOUSE_TO_OUTLET).
   * 3. Executes Stock Ledger movements:
   *    - WH-KHI Outbound (-qty) & decrements inventoryItem at WH-KHI
   *    - OMS-IV Inbound (+qty) & increments inventoryItem at OMS-IV
   *    - Deducts POS Sale from OMS-IV (-qty) & decrements inventoryItem at OMS-IV
   * 4. Links STN to the POS SalesOrder.
   */
  async createStnForExistingOrder(
    existingOrder: any,
    shipmentPayload: any,
  ): Promise<any> {
    const courierName =
      shipmentPayload?.courier || shipmentPayload?.assignedCourier || 'Courier';
    const trackingNo = shipmentPayload?.trackingNumber || 'Pending';
    const primaryRef = existingOrder.referenceNumber || existingOrder.orderNumber;

    const omsLocation = await this.resolveOmsLocation(existingOrder.locationId);
    if (!omsLocation) {
      this.logger.error(
        `[Courierify POS] Cannot create STN: Target OMS location not found for order #${primaryRef}`,
      );
      return null;
    }

    const warehouseKhi = await this.resolveWarehouseKhi(omsLocation);
    if (!warehouseKhi) {
      this.logger.error(
        `[Courierify POS] Cannot create STN: Source warehouse WH-KHI not found for order #${primaryRef}`,
      );
      return null;
    }

    let items = existingOrder.items || [];
    if (items.length === 0) {
      items = await this.prisma.salesOrderItem.findMany({
        where: { salesOrderId: existingOrder.id },
      });
    }

    if (items.length === 0) {
      let rawLines: any[] =
        shipmentPayload?.items?.lines || shipmentPayload?.lineItems || [];
      if (rawLines.length === 0) {
        try {
          const fetchId =
            existingOrder.referenceNumber || existingOrder.orderNumber;
          const fetched: any = await this.getOrder(fetchId);
          const fOrder = fetched?.order || fetched;
          if (fOrder?.items?.lines) rawLines = fOrder.items.lines;
          else if (Array.isArray(fOrder?.lineItems)) rawLines = fOrder.lineItems;
        } catch (err: any) {
          this.logger.warn(
            `[Courierify POS] Could not fetch order ${primaryRef} for items backfill: ${err.message}`,
          );
        }
      }

      if (rawLines.length > 0) {
        const { matchedEntries } = await this.matchOrderLinesByBarcode(rawLines);
        const toCreate = matchedEntries.map(({ line, matched, qty }) => {
          const unitPrice = Number(
            line.unitPrice ?? line.price ?? matched.unitPrice ?? 0,
          );
          return {
            salesOrderId: existingOrder.id,
            itemId: matched.id,
            quantity: qty,
            unitPrice: new Prisma.Decimal(unitPrice),
            lineTotal: new Prisma.Decimal(unitPrice * qty),
            taxPercent: new Prisma.Decimal(Number(matched.taxRate1 || 18)),
          };
        });

        if (toCreate.length > 0) {
          await this.prisma.salesOrderItem.createMany({ data: toCreate });
          items = await this.prisma.salesOrderItem.findMany({
            where: { salesOrderId: existingOrder.id },
          });
          this.logger.log(
            `[Courierify POS] Successfully backfilled ${items.length} items for order #${primaryRef} via strict barcode match`,
          );
        }
      }
    }

    if (items.length === 0) {
      this.logger.warn(
        `[Courierify POS] Cannot create STN: No items found on order #${primaryRef}`,
      );
      return null;
    }

    return await this.prisma.$transaction(
      async (tx) => {
        const stn = await this.executeOutboundStnTx(tx, {
          salesOrderId: existingOrder.id,
          primaryRef,
          courierName,
          trackingNo,
          warehouseKhiId: warehouseKhi.id,
          omsLocationId: omsLocation.id,
          items: items.map((it: any) => ({
            itemId: it.itemId,
            quantity: Number(it.quantity),
          })),
        });

        this.logger.log(
          `[Courierify POS] Created Automatic STN #${stn.requestNo} for existing order #${existingOrder.orderNumber} on shipment.booked`,
        );

        return stn;
      },
      { maxWait: 20000, timeout: 60000 },
    );
  }

  /**
   * Return stock from OMS back to Warehouse WH-KHI when an order is returned or cancelled.
   * Safe across multiple bookings/cancellations and out-of-order cancellation webhooks.
   */
  async autoReturnToWarehouse(params: {
    orderName?: string;
    orderId?: string;
    salesOrderId?: string;
    reason?: string;
    trackingNumber?: string;
  }): Promise<void> {
    const lockKey = params.orderName || params.orderId || params.salesOrderId;
    return this.withOrderLock(lockKey, () =>
      this._autoReturnToWarehouseUnsafe(params),
    );
  }

  private async _autoReturnToWarehouseUnsafe(params: {
    orderName?: string;
    orderId?: string;
    salesOrderId?: string;
    reason?: string;
    trackingNumber?: string;
  }): Promise<void> {
    const ref = params.orderName || params.orderId;
    this.logger.log(
      `[OMS Auto-Return] Initiating for ref: ${ref || params.salesOrderId} (Reason: ${params.reason || 'N/A'})`,
    );

    const salesOrder = await this.findExistingSalesOrder(
      ref,
      params.orderId,
      params.salesOrderId,
    );

    if (!salesOrder) {
      this.logger.warn(
        `[OMS Auto-Return] SalesOrder not found for ref: ${ref || params.salesOrderId}. Skipping.`,
      );
      return;
    }

    const isCancelled =
      params.reason?.toLowerCase().includes('cancel') ||
      salesOrder.status === 'cancelled';
    const targetStatus = isCancelled ? 'cancelled' : 'returned';

    // Guard against delayed cancel webhook for an OLD superseded tracking number
    if (params.trackingNumber) {
      const trackings = this.extractTrackingNumbersFromNotes(salesOrder.notes);
      const latestTracking = trackings[trackings.length - 1];
      const paramTracking = String(params.trackingNumber).trim();
      const paramIdx = trackings.lastIndexOf(paramTracking);
      if (
        latestTracking &&
        latestTracking !== paramTracking &&
        paramIdx !== -1 &&
        paramIdx < trackings.length - 1
      ) {
        this.logger.warn(
          `[OMS Auto-Return] Ignoring cancel/return for superseded tracking "${paramTracking}" on order #${salesOrder.orderNumber}; active tracking "${latestTracking}" was booked afterwards.`,
        );
        return;
      }
    }

    const stns = await this.getOrderStns(this.prisma, salesOrder);

    // Deduplicate if this exact tracking already triggered a Return STN
    if (
      params.trackingNumber &&
      stns.some(
        (s) =>
          s.transferType === 'OUTLET_TO_WAREHOUSE' &&
          String(s.notes || '').includes(`Tracking: ${params.trackingNumber}`),
      )
    ) {
      this.logger.log(
        `[OMS Auto-Return] Order #${salesOrder.orderNumber} already has Return STN for tracking ${params.trackingNumber}. Skipping duplicate.`,
      );
      if (salesOrder.status !== targetStatus) {
        await this.prisma.salesOrder.update({
          where: { id: salesOrder.id },
          data: { status: targetStatus },
        });
      }
      if (isCancelled) {
        await this.getLifecycle()
          .handleOnlineOrderCancelled({
            orderRef: salesOrder.referenceNumber || undefined,
            posOrderId: salesOrder.id,
            reason: params.reason || 'Order Cancelled',
          })
          .catch(() => {});
      }
      return;
    }

    // Compute exact net dispatched stock currently out at OMS-IV for this order
    const netDispatchedMap = this.computeNetDispatchedMap(stns);
    const itemsToReturn = Array.from(netDispatchedMap.entries())
      .filter(([, qty]) => qty > 0)
      .map(([itemId, quantity]) => ({ itemId, quantity }));

    if (itemsToReturn.length === 0) {
      this.logger.log(
        `[OMS Auto-Return] Order #${salesOrder.orderNumber} has 0 net dispatched items (never left warehouse or already returned). Marking as ${targetStatus}.`,
      );
      if (salesOrder.status !== targetStatus) {
        await this.prisma.salesOrder.update({
          where: { id: salesOrder.id },
          data: { status: targetStatus },
        });
      }
      if (isCancelled) {
        await this.getLifecycle()
          .handleOnlineOrderCancelled({
            orderRef: salesOrder.referenceNumber || undefined,
            posOrderId: salesOrder.id,
            reason: params.reason || 'Order Cancelled',
          })
          .catch(() => {});
      }
      return;
    }

    const omsLocation = await this.resolveOmsLocation(salesOrder.locationId);
    if (!omsLocation) {
      this.logger.error(
        `[OMS Auto-Return] Target OMS location not found for order #${salesOrder.orderNumber}`,
      );
      return;
    }

    const warehouseKhi = await this.resolveWarehouseKhi(omsLocation);
    if (!warehouseKhi) {
      this.logger.error(
        `[OMS Auto-Return] Warehouse WH-KHI not found for order #${salesOrder.orderNumber}`,
      );
      return;
    }

    const latestOutboundStn = [...stns]
      .reverse()
      .find((s) => s.transferType === 'WAREHOUSE_TO_OUTLET');

    try {
      await this.prisma.$transaction(
        async (tx) => {
          const returnReason =
            params.reason || (isCancelled ? 'Order Cancelled' : 'Courier Return');
          const returnStn = await this.executeReturnStnTx(tx, {
            salesOrderId: salesOrder.id,
            primaryRef: salesOrder.referenceNumber || salesOrder.orderNumber,
            reason: returnReason,
            isCancelled,
            trackingNumber: params.trackingNumber,
            origStnRef: latestOutboundStn?.requestNo,
            warehouseKhiId: warehouseKhi.id,
            omsLocationId: omsLocation.id,
            items: itemsToReturn,
          });

          if (!returnStn) return;

          const updatedNotes = salesOrder.notes
            ? `${salesOrder.notes} | Return STN: ${returnStn.requestNo}`
            : `Return STN: ${returnStn.requestNo}`;

          await tx.salesOrder.update({
            where: { id: salesOrder.id },
            data: {
              status: targetStatus,
              notes: updatedNotes,
            },
          });

          this.logger.log(
            `[OMS Auto-Return] Created Return STN #${returnStn.requestNo} for order #${salesOrder.orderNumber} (${itemsToReturn.length} SKUs returned to ${warehouseKhi.code}).`,
          );
        },
        { maxWait: 20000, timeout: 60000 },
      );

      if (isCancelled) {
        await this.getLifecycle()
          .handleOnlineOrderCancelled({
            orderRef: salesOrder.referenceNumber || undefined,
            posOrderId: salesOrder.id,
            reason: params.reason || 'Order Cancelled',
          })
          .catch(() => {});
      }
    } catch (err: any) {
      this.logger.error(
        `[OMS Auto-Return] Failed for order #${salesOrder.orderNumber}: ${err.message}`,
        err.stack,
      );
    }
  }

  private async onShipmentBooked(
    data: any,
    occurredAt?: string,
  ): Promise<void> {
    const rootObj = data?.order || data || {};
    const shipmentObj = data?.shipment || rootObj?.shipment || {};
    const lockKey =
      shipmentObj.orderName ||
      rootObj.orderName ||
      data?.orderName ||
      shipmentObj.orderId ||
      rootObj.orderId ||
      data?.orderId;
    return this.withOrderLock(lockKey, () =>
      this._onShipmentBookedUnsafe(data, occurredAt),
    );
  }

  private async _onShipmentBookedUnsafe(
    data: any,
    occurredAt?: string,
  ): Promise<void> {
    const rootObj = data?.order || data || {};
    const shipmentObj = data?.shipment || rootObj?.shipment || {};
    const payload = {
      ...rootObj,
      ...shipmentObj,
      orderName: shipmentObj.orderName || rootObj.orderName || data?.orderName,
      orderId: shipmentObj.orderId || rootObj.orderId || data?.orderId,
      customer: shipmentObj.customer || rootObj.customer || data?.customer,
      money: shipmentObj.money || rootObj.money || data?.money,
      payment: shipmentObj.payment || rootObj.payment || data?.payment,
      discounts: shipmentObj.discounts || rootObj.discounts || data?.discounts,
      items: shipmentObj.items || rootObj.items || data?.items,
      lineItems: shipmentObj.lineItems || rootObj.lineItems || data?.lineItems,
      orderedAt: shipmentObj.orderedAt || rootObj.orderedAt || data?.orderedAt,
      createdAt: shipmentObj.createdAt || rootObj.createdAt || data?.createdAt,
    };
    const { orderName, orderId, trackingNumber, courier } = payload;
    this.logger.log(
      `[Shipment Booked] Order: ${orderName || orderId}, Tracking: ${trackingNumber}, Courier: ${courier}`,
    );

    const ref = orderName || orderId;
    if (!ref) {
      this.logger.warn('[Shipment Booked] Missing orderName/orderId in payload');
      return;
    }

    const existingOrder = await this.findExistingSalesOrder(ref, orderId);

    if (existingOrder) {
      await this._syncExistingOrderFromOmsUnsafe(
        existingOrder,
        payload,
        occurredAt,
        {
          createStn: true,
          status: 'booked',
          syncExisting: true,
          forceRemoteRefresh: true,
        },
      );
      return;
    }

    // Order not found locally -> create full POS order AND STN on shipment.booked
    const advanceObj =
      payload.payment?.advance || payload.money?.advance || payload.advancePayment;
    const advanceAmt = Number(advanceObj?.amount ?? advanceObj ?? 0);
    const rawCodAmt =
      payload.cod?.amount ?? payload.codAmount ?? payload.money?.codToCollect;
    const codAmt = Number(rawCodAmt ?? 0);
    const rawTotalAmt =
      payload.money?.total ??
      payload.totalAmount ??
      (rawCodAmt !== undefined ? codAmt + advanceAmt : undefined);

    const normalizedMoney: Record<string, any> = {
      currency: payload.money?.currency || 'PKR',
    };
    if (rawTotalAmt !== undefined) normalizedMoney.total = Number(rawTotalAmt);
    if (payload.money?.subtotal !== undefined) {
      normalizedMoney.subtotal = Number(payload.money.subtotal);
    }
    if (
      payload.money?.discountTotal !== undefined ||
      payload.discounts?.total !== undefined
    ) {
      normalizedMoney.discountTotal = Number(
        payload.money?.discountTotal ?? payload.discounts?.total ?? 0,
      );
    }
    if (rawCodAmt !== undefined) normalizedMoney.codToCollect = codAmt;
    if (advanceObj) {
      normalizedMoney.advance = {
        amount: advanceAmt,
        method: advanceObj.method || 'bank_transfer',
        reference: advanceObj.reference || '',
        collectedAt: advanceObj.collectedAt || occurredAt,
      };
    }

    const normalizedData = {
      ...payload,
      items: payload.items?.lines
        ? payload.items
        : { lines: payload.lineItems || [] },
      lineItems: payload.lineItems || [],
      ...(payload.discounts ? { discounts: payload.discounts } : {}),
      money: normalizedMoney,
    };

    await this._processOmsOrderToPosUnsafe(normalizedData, occurredAt, {
      createStn: true,
      status: 'booked',
    });
  }

  private async onShipmentStatusChanged(data: any): Promise<void> {
    const payload = data?.shipment || data || {};
    const { trackingNumber, status, courierStatus, orderName, orderId } = payload;
    this.logger.log(
      `[Shipment Status Changed] Tracking: ${trackingNumber}, Status: ${status} (${courierStatus})`,
    );

    const rawStatus = (status || '').toLowerCase().trim();
    const rawCourierStatus = (courierStatus || '').toLowerCase().trim();

    if (rawStatus === 'delivered' || rawCourierStatus === 'delivered') {
      await this.onShipmentDelivered(payload);
    } else if (
      rawStatus === 'returned' ||
      rawStatus === 'rto' ||
      rawStatus.includes('return') ||
      rawCourierStatus.includes('return') ||
      rawCourierStatus.includes('rto')
    ) {
      await this.autoReturnToWarehouse({
        orderName,
        orderId,
        trackingNumber,
        reason: `Courier Return (${courierStatus || status})`,
      });
    } else if (
      rawStatus === 'cancelled' ||
      rawStatus === 'canceled' ||
      rawCourierStatus.includes('cancel')
    ) {
      await this.autoReturnToWarehouse({
        orderName,
        orderId,
        trackingNumber,
        reason: `Shipment Cancelled (${courierStatus || status})`,
      });
    } else if (rawStatus === 'booked') {
      await this.onShipmentBooked(payload);
    } else if (orderName || orderId) {
      const existingOrder = await this.findExistingSalesOrder(
        orderName || orderId,
        orderId,
      );

      if (existingOrder) {
        await this.prisma.salesOrder.update({
          where: { id: existingOrder.id },
          data: { status: rawStatus || existingOrder.status },
        });
        this.logger.log(
          `[Courierify] Updated order #${existingOrder.orderNumber} status to: ${rawStatus}`,
        );
      }
    }
  }

  private async onShipmentDelivered(data: any): Promise<void> {
    const payload = data?.shipment || data || {};
    const { trackingNumber, orderName, orderId, deliveredAt, codAmount, cod } =
      payload;
    const ref = orderName || orderId;
    this.logger.log(
      `[Shipment Delivered] Order: ${ref}, Tracking: ${trackingNumber}, COD: ${codAmount || cod?.amount}`,
    );

    if (ref) {
      const existingOrder = await this.findExistingSalesOrder(ref, orderId);

      if (existingOrder) {
        await this.prisma.salesOrder.update({
          where: { id: existingOrder.id },
          data: {
            status: 'delivered',
            paymentStatus: 'paid',
          },
        });
        this.logger.log(
          `[Courierify] Marked order #${existingOrder.orderNumber} as delivered and paid`,
        );
      }
    }
  }

  private async onReturnReceived(data: any): Promise<void> {
    const payload = data?.shipment || data?.return || data || {};
    const { trackingNumber, orderName, orderId, receivedAt } = payload;
    this.logger.log(
      `[Return Received] Order: ${orderName || orderId}, Tracking: ${trackingNumber}, ReceivedAt: ${receivedAt}`,
    );

    await this.autoReturnToWarehouse({
      orderName,
      orderId,
      trackingNumber,
      reason: 'Return Received at Warehouse',
    });
  }

  /**
   * Handle order/shipment cancellation webhook and trigger auto return to warehouse if needed
   */
  async onOrderCancelled(data: any): Promise<void> {
    const payload = data?.order || data?.shipment || data || {};
    const orderName = payload.orderName || payload.name || payload.orderNumber;
    const orderId = payload.orderId || payload.id;
    const trackingNumber =
      payload.trackingNumber || payload.shipment?.trackingNumber;
    this.logger.log(
      `[Order/Shipment Cancelled] Order: ${orderName || orderId}, Tracking: ${trackingNumber}`,
    );

    await this.autoReturnToWarehouse({
      orderName,
      orderId,
      trackingNumber,
      reason: 'Order/Shipment Cancelled',
    });
  }

  private async onSettlementReceived(data: any): Promise<void> {
    const { settlementNumber, courier, netPaidAmount, parcelCount } = data || {};
    this.logger.log(
      `[Settlement Received] #${settlementNumber} from ${courier}: Net Paid = ${netPaidAmount} for ${parcelCount} parcels`,
    );
  }
}
