/**
 * ============================================================================
 * IVAR ERP - COURIERIFY vs ERP ORDER LINE RECONCILIATION (BULK & SINGLE)
 * ============================================================================
 *
 * Compares orders fetched from Courierify GET /orders API against IVAR ERP
 * SalesOrders for a given date range (default: 2026-11-09 to 2026-12-04) and
 * reconciles two mismatch types:
 *
 *   Type 1 (ERP < Courierify): Items missing in ERP (e.g. ERP has 4, API has 5)
 *   Type 2 (ERP > Courierify): Extra/removed items in ERP (e.g. API has 4, ERP has 5)
 *   Type 3 (Mixed diff)      : Same or different counts with swapped/changed items
 *
 * Safety & Accounting Guarantees:
 * - 100% Read-Only DRY-RUN by default. Persists only with `--commit`.
 * - Exports full CSV audit report to `reports/`.
 * - Skips & flags orders with existing POS Returns/Claims, Return STNs
 *   (OUTLET_TO_WAREHOUSE), FBR SYNCED invoices, unmapped barcodes, or
 *   unexplained total variances (> PKR 10) unless explicitly overridden.
 * - Uses CourierifyService WOST (18% tax-inclusive) financial math.
 * - Reconciles linked Outbound STN (TransferRequestItem), StockLedger
 *   (WH-KHI Outbound, OMS-IV Inbound, OMS-IV POS_SALE), and WH-KHI InventoryItem
 *   inside per-order atomic transactions (`prisma.$transaction`).
 *
 * Usage:
 *   Dry-run (9 Nov - 4 Dec) : bun scripts/reconcile_courierify_line_mismatches.ts
 *   Custom range dry-run    : bun scripts/reconcile_courierify_line_mismatches.ts --from=2026-11-09 --to=2026-12-04
 *   Single order dry-run    : bun scripts/reconcile_courierify_line_mismatches.ts --order=132046
 *   Live commit             : bun scripts/reconcile_courierify_line_mismatches.ts --commit
 * ============================================================================
 */

import { MovementType, PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const IS_COMMIT = process.argv.includes('--commit');
const ALLOW_TOTAL_VARIANCE = process.argv.includes('--allow-total-variance');
const FROM_ARG = process.argv.find((a) => a.startsWith('--from='));
const TO_ARG = process.argv.find((a) => a.startsWith('--to='));
const ORDER_ARG = process.argv.find((a) => a.startsWith('--order='));
const TYPES_ARG = process.argv.find((a) => a.startsWith('--types='));

const FROM_DATE = FROM_ARG ? FROM_ARG.split('=')[1].trim() : '2026-11-09';
const TO_DATE = TO_ARG ? TO_ARG.split('=')[1].trim() : '2026-12-04';
const SINGLE_ORDER = ORDER_ARG ? ORDER_ARG.split('=')[1].trim() : null;
const ALLOWED_TYPES = new Set(
  (TYPES_ARG ? TYPES_ARG.split('=')[1] : '1,2,3')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

const COURIERIFY_BASE_URL =
  process.env.COURIERIFY_BASE_URL || 'https://courierify.growzar.com/api/external';
const COURIERIFY_API_KEY =
  process.env.COURIERIFY_API_KEY ||
  'ckf_live_b66e29e4e0ca950af6ed47229156e3c8e3ef95d1517edaa89a0c2754c58a9c3b';

const VOUCHER_PREFIX_REGEX = /^(GFT|EXC|CRD|CRP|OGT|RFD|SHP)-/i;

function decryptPassword(encryptedText: string, masterKeyString: string): string {
  if (!masterKeyString || masterKeyString.length < 32) {
    throw new Error('MASTER_ENCRYPTION_KEY must be at least 32 characters');
  }
  const masterKey = Buffer.from(masterKeyString.slice(0, 32), 'utf-8');
  const parts = encryptedText.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted text format');
  }
  const iv = Buffer.from(parts[0], 'hex');
  const authTag = Buffer.from(parts[1], 'hex');
  const encrypted = parts[2];

  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

async function resolveTenantConnection(): Promise<{ tenantDbUrl: string; tenantName: string }> {
  const envDbUrl = process.env.DATABASE_URL || '';
  if (!envDbUrl) {
    throw new Error('DATABASE_URL is not defined in environment or .env file');
  }

  const testPool = new Pool({ connectionString: envDbUrl });
  let hasItemTable = false;
  try {
    const res = await testPool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'Item'
      );
    `);
    hasItemTable = !!res.rows[0]?.exists;
  } catch (err: any) {
    console.warn(`Database connection check warning: ${err.message}`);
  } finally {
    await testPool.end();
  }

  if (hasItemTable) {
    return { tenantDbUrl: envDbUrl, tenantName: 'Direct DATABASE_URL (Tenant)' };
  }

  const mgmtUrl = process.env.DATABASE_URL_MANAGEMENT || envDbUrl;
  const mgmtPool = new Pool({ connectionString: mgmtUrl });

  try {
    const res = await mgmtPool.query(`
      SELECT "name", "dbName", "dbUser", "dbPassword", "dbHost", "dbPort", "dbUrl"
      FROM "Company"
      WHERE status = 'active'
      ORDER BY "createdAt" DESC
      LIMIT 1;
    `);

    if (res.rows.length === 0) {
      throw new Error('No active Company found in ivar_management database.');
    }

    const company = res.rows[0];
    const masterKey = process.env.MASTER_ENCRYPTION_KEY || '';

    let tenantDbUrl = company.dbUrl;

    if (company.dbPassword && masterKey) {
      try {
        const plainPass = decryptPassword(company.dbPassword, masterKey);
        const user = encodeURIComponent(company.dbUser || '');
        const pass = encodeURIComponent(plainPass);
        const host = company.dbHost || 'localhost';
        const port = company.dbPort || 5432;
        tenantDbUrl = `postgresql://${user}:${pass}@${host}:${port}/${company.dbName}?schema=public`;
      } catch (err: any) {
        console.warn(`⚠️  Password decryption warning: ${err.message}`);
      }
    }

    return { tenantDbUrl, tenantName: `${company.name} (${company.dbName})` };
  } finally {
    await mgmtPool.end();
  }
}

async function fetchJsonWithRetry(url: string, retries = 3): Promise<any> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${COURIERIFY_API_KEY}`,
          'x-api-key': COURIERIFY_API_KEY,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.status === 429) {
        const retryAfterSec = parseInt(res.headers.get('Retry-After') || '5', 10) || 5;
        console.warn(`   ⚠️ Courierify rate limit (429). Sleeping ${retryAfterSec}s...`);
        await new Promise((r) => setTimeout(r, retryAfterSec * 1000));
        continue;
      }

      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} on ${url}: ${txt.slice(0, 200)}`);
      }

      return await res.json();
    } catch (err: any) {
      clearTimeout(timeout);
      if (attempt === retries) throw err;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
}

async function fetchSingleCourierifyOrder(orderRef: string): Promise<any | null> {
  const cleanRef = orderRef.replace(/^#+/, '').trim();
  const candidates = [
    `${COURIERIFY_BASE_URL}/orders/${encodeURIComponent('#' + cleanRef)}`,
    `${COURIERIFY_BASE_URL}/orders/${encodeURIComponent(cleanRef)}`,
  ];
  for (const url of candidates) {
    try {
      const json = await fetchJsonWithRetry(url, 2);
      const order = json?.order || json;
      if (order && (order.orderName || order.id)) return order;
    } catch {
      // try next
    }
  }
  return null;
}

async function fetchAllCourierifyOrdersInRange(fromDate: string, toDate: string): Promise<any[]> {
  const allOrders: any[] = [];
  const seenIds = new Set<string>();
  let cursor: string | null = null;
  let page = 0;

  // PKT (+05:00) inclusive date boundaries
  const startMs = new Date(`${fromDate}T00:00:00.000+05:00`).getTime();
  const endMs = new Date(`${toDate}T23:59:59.999+05:00`).getTime();

  while (true) {
    page++;
    const params = new URLSearchParams({
      limit: '200',
      startDate: fromDate,
      endDate: toDate,
    });
    if (cursor) params.set('cursor', cursor);

    const url = `${COURIERIFY_BASE_URL}/orders?${params.toString()}`;
    const json = await fetchJsonWithRetry(url);
    const pageOrders: any[] = Array.isArray(json?.orders) ? json.orders : [];

    for (const o of pageOrders) {
      const key = String(o.id || o.orderId || o.orderName);
      if (seenIds.has(key)) continue;
      seenIds.add(key);

      const dtStr = o.orderedAt || o.createdAt;
      const dtMs = dtStr ? new Date(dtStr).getTime() : NaN;
      if (!isNaN(dtMs) && (dtMs < startMs || dtMs > endMs)) {
        continue;
      }
      allOrders.push(o);
    }

    process.stdout.write(`\r   📥 Fetched page ${page} (${allOrders.length} orders in range)...`);

    const hasMore = Boolean(json?.pagination?.hasMore);
    const nextCursor = json?.pagination?.nextCursor || null;
    if (!hasMore || !nextCursor || nextCursor === cursor || pageOrders.length === 0) {
      break;
    }
    cursor = nextCursor;
    await new Promise((r) => setTimeout(r, 120));
  }
  console.log('');
  return allOrders;
}

function normalizeRef(raw?: string | null): string {
  return String(raw || '').replace(/^#+/, '').trim().toUpperCase();
}

function extractDiscountCodes(orderData: any): string[] {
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
  return Array.from(new Set(codes));
}

function buildOrderItemsFinancials(
  resolvedLines: Array<{
    item: any;
    qty: number;
    retailPrice: number;
    taxRate: number;
    taxDivisor: number;
    lineGross: number;
  }>,
  promoDiscountGross: number,
) {
  const totalGross = resolvedLines.reduce((sum, l) => sum + l.lineGross, 0);
  let orderSubtotalWOST = 0;
  let orderDiscountWOST = 0;
  let orderTaxAmount = 0;
  let orderGrandTotal = 0;

  const orderItemsData: Array<{
    itemId: string;
    quantity: number;
    unitPrice: number;
    discountPercent: number;
    discountAmount: number;
    taxPercent: number;
    taxAmount: number;
    lineTotal: number;
  }> = [];

  for (const line of resolvedLines) {
    const shareOfGrossDiscount =
      totalGross > 0 && promoDiscountGross > 0
        ? Math.round((line.lineGross / totalGross) * promoDiscountGross * 100) / 100
        : 0;

    const wostPerUnit = line.retailPrice / line.taxDivisor;
    const lineTotalWOST = Math.round(wostPerUnit * line.qty * 100) / 100;
    const lineDiscountWOST =
      shareOfGrossDiscount > 0
        ? Math.round((shareOfGrossDiscount / line.taxDivisor) * 100) / 100
        : 0;
    const afterDiscWOST = Math.max(0, lineTotalWOST - lineDiscountWOST);
    const lineTaxAmt = Math.round(afterDiscWOST * (line.taxRate / 100) * 100) / 100;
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
      itemId: line.item.id,
      quantity: line.qty,
      unitPrice: line.retailPrice,
      discountPercent: discPct,
      discountAmount: lineDiscountWOST,
      taxPercent: line.taxRate,
      taxAmount: lineTaxAmt,
      lineTotal,
    });
  }

  return {
    orderSubtotalWOST: Math.round(orderSubtotalWOST * 100) / 100,
    orderDiscountWOST: Math.round(orderDiscountWOST * 100) / 100,
    orderTaxAmount: Math.round(orderTaxAmount * 100) / 100,
    orderGrandTotal: Math.round(orderGrandTotal * 100) / 100,
    orderItemsData,
  };
}

function csvEscape(val: any): string {
  const str = String(val ?? '');
  return `"${str.replace(/"/g, '""')}"`;
}

type MismatchType = 'TYPE_1_MISSING_IN_ERP' | 'TYPE_2_EXTRA_IN_ERP' | 'TYPE_3_MIXED_DIFF';

interface ReconcilePlan {
  mismatchType: MismatchType;
  erpOrder: any;
  cOrder: any;
  outboundStn: any | null;
  hasPosSaleLedgers: boolean;
  erpTotalQty: number;
  courierifyTotalQty: number;
  addedItems: Array<{ item: any; deltaQty: number; targetQty: number }>;
  removedItems: Array<{ item: any; removeQty: number; targetQty: number }>;
  targetItemMap: Map<string, { item: any; qty: number; retailPrice: number }>;
  financials: {
    orderSubtotalWOST: number;
    orderDiscountWOST: number;
    orderTaxAmount: number;
    orderGrandTotal: number;
    targetGrandTotal: number;
    targetCashAmount: number | null;
    orderItemsData: Array<{
      itemId: string;
      quantity: number;
      unitPrice: number;
      discountPercent: number;
      discountAmount: number;
      taxPercent: number;
      taxAmount: number;
      lineTotal: number;
    }>;
  };
}

async function main() {
  console.log('\n=============================================================');
  console.log('🚀 IVAR ERP - COURIERIFY vs ERP ORDER LINE RECONCILIATION');
  console.log('=============================================================');
  console.log(
    `🛡️  Mode       : ${IS_COMMIT ? '🔥 LIVE COMMIT (Writing Changes to DB)' : '🛡️  DRY-RUN (100% Read-Only Preview)'}`,
  );
  if (SINGLE_ORDER) {
    console.log(`🎯 Single     : #${SINGLE_ORDER.replace(/^#/, '')}`);
  } else {
    console.log(`📅 Date Range : ${FROM_DATE} to ${TO_DATE} (Asia/Karachi PKT)`);
  }
  console.log('-------------------------------------------------------------');

  const { tenantDbUrl, tenantName } = await resolveTenantConnection();
  console.log(`🔌 Tenant DB  : ${tenantName}`);

  const pool = new Pool({ connectionString: tenantDbUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    await prisma.$connect();

    // 1. Fetch Courierify orders
    console.log('\n⏳ [1/4] Fetching orders from Courierify API...');
    let courierifyOrders: any[] = [];
    if (SINGLE_ORDER) {
      const single = await fetchSingleCourierifyOrder(SINGLE_ORDER);
      if (!single) {
        throw new Error(`Order "${SINGLE_ORDER}" not found on Courierify API.`);
      }
      courierifyOrders = [single];
    } else {
      courierifyOrders = await fetchAllCourierifyOrdersInRange(FROM_DATE, TO_DATE);
    }
    console.log(`✅ Loaded ${courierifyOrders.length} Courierify orders`);

    // 2. Load ERP Master Items, Rates, Locations, and SalesOrders
    console.log('\n⏳ [2/4] Loading ERP Master Catalog & SalesOrders...');
    const allItems = await prisma.item.findMany({
      select: {
        id: true,
        itemId: true,
        sku: true,
        barCode: true,
        description: true,
        unitPrice: true,
        unitCost: true,
        taxRate1: true,
        isActive: true,
        size: { select: { name: true } },
        color: { select: { name: true } },
      },
    });

    const allSettings = await prisma.tenantItemSetting.findMany({
      select: { itemId: true, averageCost: true, standardCost: true, valuationMethod: true },
    });
    const settingByItemId = new Map(allSettings.map((s) => [s.itemId, s]));

    const itemById = new Map<string, any>();
    const itemByBarcode = new Map<string, any>();
    const itemBySkuAndSize = new Map<string, any>();

    // Index inactive first, then active so active items always take precedence
    const sortedItems = [...allItems].sort((a, b) => Number(a.isActive) - Number(b.isActive));
    for (const it of sortedItems) {
      itemById.set(it.id, it);
      if (it.barCode) {
        itemByBarcode.set(String(it.barCode).trim().toLowerCase(), it);
      }
      if (it.sku && it.size?.name) {
        const skuKey = it.sku.trim().toUpperCase();
        const sizeKey = it.size.name.trim().toLowerCase();
        itemBySkuAndSize.set(`${skuKey}__${sizeKey}`, it);
        if (sizeKey === 'medium') itemBySkuAndSize.set(`${skuKey}__m`, it);
        if (sizeKey === 'large') itemBySkuAndSize.set(`${skuKey}__l`, it);
        if (sizeKey === 'small') itemBySkuAndSize.set(`${skuKey}__s`, it);
        if (sizeKey === 'x-large') itemBySkuAndSize.set(`${skuKey}__xl`, it);
        if (sizeKey === 'xx-large') itemBySkuAndSize.set(`${skuKey}__xxl`, it);
      }
    }

    const getRateDecimal = (itemId: string): Prisma.Decimal => {
      const s = settingByItemId.get(itemId);
      const it = itemById.get(itemId);
      const val = s
        ? s.valuationMethod === 'STANDARD'
          ? s.standardCost
          : s.averageCost
        : null;
      return new Prisma.Decimal(val ?? it?.unitCost ?? 0);
    };

    const omsLocation = await prisma.location.findFirst({
      where: {
        OR: [{ code: 'OMS-IV' }, { code: { contains: 'OMS-IV', mode: 'insensitive' } }],
        isDeleted: false,
      },
    });
    const warehouseKhi = await prisma.warehouse.findFirst({
      where: {
        OR: [
          { code: 'WH-KHI' },
          { code: { contains: 'WH-KHI', mode: 'insensitive' } },
          { name: { contains: 'Warehouse-IV', mode: 'insensitive' } },
        ],
      },
    });

    // Query ERP SalesOrders directly by all Courierify references (no createdAt cutoff so backfilled orders are never missed)
    const refCandidates = new Set<string>();
    const crfCandidates = new Set<string>();
    for (const co of courierifyOrders) {
      const raw = String(co.orderName || co.orderNumber || '').trim();
      const clean = normalizeRef(raw);
      if (raw) refCandidates.add(raw);
      if (clean) {
        refCandidates.add(clean);
        refCandidates.add(`#${clean}`);
        crfCandidates.add(`CRF-${clean}`);
      }
      if (co.orderId) refCandidates.add(String(co.orderId).trim());
      if (co.id) refCandidates.add(String(co.id).trim());
    }

    const refList = Array.from(refCandidates);
    const crfList = Array.from(crfCandidates);
    const erpOrders: any[] = [];
    const seenErpOrderIds = new Set<string>();

    const CHUNK_SIZE = 1000;
    for (let i = 0; i < refList.length; i += CHUNK_SIZE) {
      const chunk = refList.slice(i, i + CHUNK_SIZE);
      const crfChunk = crfList.slice(i, i + CHUNK_SIZE);
      const batch = await prisma.salesOrder.findMany({
        where: {
          OR: [
            { referenceNumber: { in: chunk } },
            { orderNumber: { in: chunk } },
            ...(crfChunk.length > 0 ? [{ orderNumber: { in: crfChunk } }] : []),
          ],
        },
        include: {
          items: true,
          returns: { select: { id: true } },
          claims: { select: { id: true } },
        },
      });
      for (const eo of batch) {
        if (!seenErpOrderIds.has(eo.id)) {
          seenErpOrderIds.add(eo.id);
          erpOrders.push(eo);
        }
      }
    }

    const erpByRef = new Map<string, any>();
    const erpByOrderNo = new Map<string, any>();
    for (const eo of erpOrders) {
      if (eo.referenceNumber) {
        erpByRef.set(normalizeRef(eo.referenceNumber), eo);
      }
      if (eo.orderNumber) {
        erpByOrderNo.set(eo.orderNumber.trim().toUpperCase(), eo);
      }
      const noteMatch = eo.notes?.match(/Online Order:\s*#?([A-Za-z0-9-]+)/i);
      if (noteMatch?.[1]) {
        const nr = normalizeRef(noteMatch[1]);
        if (!erpByRef.has(nr)) erpByRef.set(nr, eo);
      }
    }

    console.log(`✅ Loaded ${allItems.length} ERP items and ${erpOrders.length} matching ERP SalesOrders`);

    // Preload STNs for matched orders in chunks (so late-created STNs are never missed)
    const allStns: any[] = [];
    const seenStnIds = new Set<string>();
    const STN_CHUNK = 150;
    for (let i = 0; i < erpOrders.length; i += STN_CHUNK) {
      const chunk = erpOrders.slice(i, i + STN_CHUNK);
      const orClauses = chunk.flatMap((o) => [
        { notes: { contains: `ref:${o.id}` } },
        { notes: { contains: o.orderNumber } },
      ]);
      if (orClauses.length === 0) continue;
      const stnBatch = await prisma.transferRequest.findMany({
        where: {
          transferType: { in: ['WAREHOUSE_TO_OUTLET', 'OUTLET_TO_WAREHOUSE'] },
          OR: orClauses,
        },
        include: { items: true },
        orderBy: { createdAt: 'asc' },
      });
      for (const s of stnBatch) {
        if (!seenStnIds.has(s.id)) {
          seenStnIds.add(s.id);
          allStns.push(s);
        }
      }
    }

    // 3. Compare orders & build reconciliation plans
    console.log('\n⏳ [3/4] Comparing Courierify API lines vs ERP SalesOrder lines...');

    const counts: Record<string, number> = {
      TOTAL_COURIERIFY: courierifyOrders.length,
      MATCHED_OK: 0,
      TYPE_1_MISSING_IN_ERP: 0,
      TYPE_2_EXTRA_IN_ERP: 0,
      TYPE_3_MIXED_DIFF: 0,
      NOT_IN_ERP: 0,
      COURIERIFY_NO_LINES: 0,
      SKIPPED_FBR_SYNCED: 0,
      SKIPPED_HAS_POS_RETURN_OR_CLAIM: 0,
      SKIPPED_HAS_RETURN_STN: 0,
      SKIPPED_UNMAPPED_BARCODE: 0,
      SKIPPED_TOTAL_VARIANCE: 0,
    };

    const plans: ReconcilePlan[] = [];
    const csvRows: string[] = [];

    for (const cOrder of courierifyOrders) {
      const rawRef = cOrder.orderName || cOrder.orderNumber || cOrder.orderId || cOrder.id;
      const cleanRef = normalizeRef(rawRef);
      const orderIdRef = normalizeRef(cOrder.orderId);

      const erpOrder =
        erpByRef.get(cleanRef) ||
        (orderIdRef ? erpByRef.get(orderIdRef) : null) ||
        erpByOrderNo.get(`CRF-${cleanRef}`);

      const orderDtPkt = cOrder.orderedAt
        ? new Date(cOrder.orderedAt).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })
        : '';

      if (!erpOrder) {
        counts.NOT_IN_ERP++;
        continue;
      }

      const apiLines: any[] = cOrder.items?.lines || cOrder.lineItems || [];
      if (apiLines.length === 0) {
        counts.COURIERIFY_NO_LINES++;
        continue;
      }

      // Resolve Courierify lines -> ERP items
      let unmappedReason: string | null = null;
      const targetItemMap = new Map<string, { item: any; qty: number; retailPrice: number }>();

      for (const line of apiLines) {
        const bc =
          line.barcode || line.barCode || line.item_barcode || line.variant_barcode || '';
        const bcKey = String(bc).trim().toLowerCase();
        const skuKey = String(line.sku || '').trim().toLowerCase();

        let matched = (bcKey ? itemByBarcode.get(bcKey) : null) || (skuKey ? itemByBarcode.get(skuKey) : null);

        if (!matched && line.sku) {
          const apiSku = String(line.sku).trim().toUpperCase();
          const fullVariant = `${line.variantTitle || ''} ${line.title || ''}`.toLowerCase();
          const sizeMatch = fullVariant.match(
            /\b(xx-large|xxl|2xl|x-large|xl|large|medium|small|xs|s|m|l|\d{2})\b/i,
          );
          if (sizeMatch) {
            matched = itemBySkuAndSize.get(`${apiSku}__${sizeMatch[1].toLowerCase()}`);
          }
        }

        if (!matched) {
          unmappedReason = `Unmapped barcode="${bc || 'N/A'}" sku="${line.sku || 'N/A'}" title="${line.title || ''}"`;
          break;
        }

        const qty = Number(line.quantity) || 1;
        const apiPrice = Number(line.unitPrice ?? line.price ?? 0);
        const isZeroOrder = Number(cOrder.money?.total ?? 1) === 0;
        const erpExistingLine = erpOrder.items.find((ei: any) => ei.itemId === matched.id);
        const retailPrice =
          apiPrice > 0
            ? apiPrice
            : isZeroOrder
              ? 0
              : Number(erpExistingLine?.unitPrice || matched.unitPrice || 0);

        const existing = targetItemMap.get(matched.id);
        if (existing) {
          const prevGross = existing.retailPrice * existing.qty;
          const newQty = existing.qty + qty;
          existing.qty = newQty;
          existing.retailPrice =
            newQty > 0 ? Math.round(((prevGross + retailPrice * qty) / newQty) * 100) / 100 : 0;
        } else {
          targetItemMap.set(matched.id, { item: matched, qty, retailPrice });
        }
      }

      if (unmappedReason) {
        counts.SKIPPED_UNMAPPED_BARCODE++;
        csvRows.push(
          [
            erpOrder.orderNumber,
            erpOrder.referenceNumber || rawRef,
            orderDtPkt,
            erpOrder.status,
            erpOrder.paymentStatus,
            'UNMAPPED',
            'SKIPPED_UNMAPPED_BARCODE',
            erpOrder.items.reduce((s: number, l: any) => s + Number(l.quantity || 1), 0),
            apiLines.reduce((s: number, l: any) => s + (Number(l.quantity) || 1), 0),
            erpOrder.grandTotal,
            '',
            cOrder.money?.total ?? '',
            '',
            '',
            '',
            unmappedReason,
          ]
            .map(csvEscape)
            .join(','),
        );
        continue;
      }

      // Build ERP item map
      const erpItemMap = new Map<string, { lines: any[]; qty: number }>();
      let erpTotalQty = 0;
      for (const el of erpOrder.items) {
        const q = Number(el.quantity || 1);
        erpTotalQty += q;
        const entry = erpItemMap.get(el.itemId);
        if (entry) {
          entry.lines.push(el);
          entry.qty += q;
        } else {
          erpItemMap.set(el.itemId, { lines: [el], qty: q });
        }
      }

      let courierifyTotalQty = 0;
      for (const v of targetItemMap.values()) courierifyTotalQty += v.qty;

      // Compute diff
      const addedItems: Array<{ item: any; deltaQty: number; targetQty: number }> = [];
      const removedItems: Array<{ item: any; removeQty: number; targetQty: number }> = [];

      for (const [itemId, t] of targetItemMap.entries()) {
        const erpQty = erpItemMap.get(itemId)?.qty || 0;
        if (t.qty > erpQty) {
          addedItems.push({ item: t.item, deltaQty: t.qty - erpQty, targetQty: t.qty });
        }
      }
      for (const [itemId, e] of erpItemMap.entries()) {
        const targetQty = targetItemMap.get(itemId)?.qty || 0;
        if (e.qty > targetQty) {
          removedItems.push({
            item: itemById.get(itemId) || { id: itemId, sku: 'UNKNOWN', barCode: '' },
            removeQty: e.qty - targetQty,
            targetQty,
          });
        }
      }

      if (addedItems.length === 0 && removedItems.length === 0) {
        counts.MATCHED_OK++;
        continue;
      }

      const mismatchType: MismatchType =
        addedItems.length > 0 && removedItems.length === 0
          ? 'TYPE_1_MISSING_IN_ERP'
          : removedItems.length > 0 && addedItems.length === 0
            ? 'TYPE_2_EXTRA_IN_ERP'
            : 'TYPE_3_MIXED_DIFF';

      const typeCode =
        mismatchType === 'TYPE_1_MISSING_IN_ERP'
          ? '1'
          : mismatchType === 'TYPE_2_EXTRA_IN_ERP'
            ? '2'
            : '3';
      if (!ALLOWED_TYPES.has(typeCode)) {
        continue;
      }

      const addedSummary = addedItems
        .map((a) => `+${a.deltaQty}× ${a.item.sku} (${a.item.barCode || 'N/A'})`)
        .join('; ');
      const removedSummary = removedItems
        .map((r) => `-${r.removeQty}× ${r.item.sku} (${r.item.barCode || 'N/A'})`)
        .join('; ');

      // Find linked STNs
      const stnFromNotes = erpOrder.notes?.match(/STN:\s*(TR-\d+)/i)?.[1];
      const linkedStns = allStns.filter(
        (s) =>
          s.notes?.includes(`ref:${erpOrder.id}`) ||
          s.notes?.includes(erpOrder.orderNumber) ||
          (cleanRef && s.notes?.includes(`#${cleanRef}`)) ||
          (stnFromNotes && s.requestNo === stnFromNotes),
      );
      const outboundStn = linkedStns.find((s) => s.transferType === 'WAREHOUSE_TO_OUTLET') || null;
      const returnStn = linkedStns.find((s) => s.transferType === 'OUTLET_TO_WAREHOUSE') || null;

      // Safety skips
      const pushSkipRow = (actionStatus: string, note: string) => {
        csvRows.push(
          [
            erpOrder.orderNumber,
            erpOrder.referenceNumber || rawRef,
            orderDtPkt,
            erpOrder.status,
            erpOrder.paymentStatus,
            mismatchType,
            actionStatus,
            erpTotalQty,
            courierifyTotalQty,
            erpOrder.grandTotal,
            '',
            cOrder.money?.total ?? '',
            addedSummary,
            removedSummary,
            outboundStn?.requestNo || '',
            note,
          ]
            .map(csvEscape)
            .join(','),
        );
      };

      if (erpOrder.fbrStatus === 'SYNCED' || erpOrder.fbrInvoiceNumber) {
        counts.SKIPPED_FBR_SYNCED++;
        pushSkipRow('SKIPPED_FBR_SYNCED', `FBR already synced: ${erpOrder.fbrInvoiceNumber || 'SYNCED'}`);
        continue;
      }

      if (
        erpOrder.returns.length > 0 ||
        erpOrder.claims.length > 0 ||
        erpOrder.returnNumber ||
        erpOrder.refundNumber
      ) {
        counts.SKIPPED_HAS_POS_RETURN_OR_CLAIM++;
        pushSkipRow('SKIPPED_HAS_POS_RETURN_OR_CLAIM', 'Order already has POS return/refund/claim');
        continue;
      }

      if (returnStn || erpOrder.status === 'returned' || erpOrder.status === 'cancelled') {
        counts.SKIPPED_HAS_RETURN_STN++;
        pushSkipRow(
          'SKIPPED_HAS_RETURN_STN',
          `Status=${erpOrder.status}, ReturnSTN=${returnStn?.requestNo || 'none'} (review manually like #132473)`,
        );
        continue;
      }

      // Compute Financials using CourierifyService WOST math
      const voucherAmt = Number(erpOrder.voucherAmount || 0);
      const discountCodes = extractDiscountCodes(cOrder);
      const hasOnlyVoucherCodes =
        discountCodes.length > 0 && discountCodes.every((c) => VOUCHER_PREFIX_REGEX.test(c));
      const totalDiscountGross = Math.max(
        Number(cOrder.discounts?.total || 0),
        Number(cOrder.money?.discountTotal || 0),
      );
      const promoDiscountGross =
        voucherAmt > 0
          ? Math.max(0, totalDiscountGross - voucherAmt)
          : hasOnlyVoucherCodes
            ? 0
            : totalDiscountGross;

      const resolvedLines = Array.from(targetItemMap.values()).map((entry) => {
        const taxRate = Number(entry.item.taxRate1 || 18);
        const taxDivisor = 1 + taxRate / 100;
        return {
          item: entry.item,
          qty: entry.qty,
          retailPrice: entry.retailPrice,
          taxRate,
          taxDivisor,
          lineGross: entry.retailPrice * entry.qty,
        };
      });

      const fin = buildOrderItemsFinancials(resolvedLines, promoDiscountGross);

      const dcMatch = erpOrder.notes?.match(/Delivery Charges:\s*Rs\.?\s*([\d.,]+)/i);
      const existingDc = dcMatch?.[1] ? parseFloat(dcMatch[1].replace(/,/g, '')) || 0 : 0;
      const apiMoneyTotal = Number(cOrder.money?.total ?? 0);
      const inferredDc =
        existingDc > 0
          ? existingDc
          : apiMoneyTotal > fin.orderGrandTotal
            ? Math.round((apiMoneyTotal - fin.orderGrandTotal) * 100) / 100
            : 0;

      const rawTargetTotal = fin.orderGrandTotal + inferredDc;
      const targetGrandTotal =
        Math.abs(rawTargetTotal - Math.round(rawTargetTotal)) <= 0.05
          ? Math.round(rawTargetTotal)
          : Math.round(rawTargetTotal * 100) / 100;

      if (
        !ALLOW_TOTAL_VARIANCE &&
        apiMoneyTotal > 0 &&
        Math.abs(targetGrandTotal - apiMoneyTotal) > 10
      ) {
        counts.SKIPPED_TOTAL_VARIANCE++;
        pushSkipRow(
          'SKIPPED_TOTAL_VARIANCE',
          `Computed total PKR ${targetGrandTotal} vs Courierify money.total PKR ${apiMoneyTotal} (diff > 10)`,
        );
        continue;
      }

      const existingCard = Number(erpOrder.cardAmount || 0);
      const targetCashAmount =
        existingCard === 0 && voucherAmt === 0
          ? targetGrandTotal
          : erpOrder.cashAmount !== null || erpOrder.tenderType === 'split'
            ? Math.max(0, targetGrandTotal - existingCard - voucherAmt)
            : null;

      // Check if POS_SALE ledgers exist
      const posSaleCount = await prisma.stockLedger.count({
        where: { referenceId: erpOrder.id, referenceType: 'POS_SALE' },
      });

      counts[mismatchType]++;
      plans.push({
        mismatchType,
        erpOrder,
        cOrder,
        outboundStn,
        hasPosSaleLedgers: posSaleCount > 0,
        erpTotalQty,
        courierifyTotalQty,
        addedItems,
        removedItems,
        targetItemMap,
        financials: {
          ...fin,
          targetGrandTotal,
          targetCashAmount,
        },
      });

      csvRows.push(
        [
          erpOrder.orderNumber,
          erpOrder.referenceNumber || rawRef,
          orderDtPkt,
          erpOrder.status,
          erpOrder.paymentStatus,
          mismatchType,
          IS_COMMIT ? 'WILL_COMMIT' : 'DRY_RUN_PLAN',
          erpTotalQty,
          courierifyTotalQty,
          erpOrder.grandTotal,
          targetGrandTotal,
          apiMoneyTotal || '',
          addedSummary,
          removedSummary,
          outboundStn?.requestNo || '',
          `Subtotal ${erpOrder.subtotal} -> ${fin.orderSubtotalWOST}; Total ${erpOrder.grandTotal} -> ${targetGrandTotal}`,
        ]
          .map(csvEscape)
          .join(','),
      );
    }

    // Export CSV audit report
    const reportsDir = path.resolve(__dirname, '../reports');
    if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive: true });
    const csvName = SINGLE_ORDER
      ? `reconcile_mismatches_order_${SINGLE_ORDER.replace(/^#/, '')}.csv`
      : `reconcile_mismatches_${FROM_DATE}_to_${TO_DATE}.csv`;
    const csvPath = path.join(reportsDir, csvName);
    const csvHeader = [
      'Order_Number',
      'Reference_Number',
      'Order_Date_PKT',
      'Status',
      'Payment_Status',
      'Mismatch_Type',
      'Action_Status',
      'ERP_Qty',
      'Courierify_Qty',
      'ERP_Total',
      'Target_Total',
      'Courierify_API_Total',
      'Added_Items',
      'Removed_Items',
      'Outbound_STN',
      'Notes',
    ].join(',');
    fs.writeFileSync(csvPath, [csvHeader, ...csvRows].join('\n'), 'utf-8');

    console.log('\n-------------------------------------------------------------');
    console.log('📊 RECONCILIATION SCAN SUMMARY:');
    console.log('-------------------------------------------------------------');
    console.log(`   Total Courierify Orders Fetched : ${counts.TOTAL_COURIERIFY}`);
    console.log(`   Already Matched (OK)            : ${counts.MATCHED_OK}`);
    console.log(`   Type 1 (ERP < Courierify / Add) : ${counts.TYPE_1_MISSING_IN_ERP}`);
    console.log(`   Type 2 (ERP > Courierify / Rem) : ${counts.TYPE_2_EXTRA_IN_ERP}`);
    console.log(`   Type 3 (Mixed Item Diff)        : ${counts.TYPE_3_MIXED_DIFF}`);
    console.log(`   Not Found in ERP                : ${counts.NOT_IN_ERP}`);
    console.log(`   Skipped (Return STN / Canc/Ret) : ${counts.SKIPPED_HAS_RETURN_STN}`);
    console.log(`   Skipped (POS Return / Claim)    : ${counts.SKIPPED_HAS_POS_RETURN_OR_CLAIM}`);
    console.log(`   Skipped (FBR Synced)            : ${counts.SKIPPED_FBR_SYNCED}`);
    console.log(`   Skipped (Unmapped Barcode)      : ${counts.SKIPPED_UNMAPPED_BARCODE}`);
    console.log(`   Skipped (Total Variance > 10)   : ${counts.SKIPPED_TOTAL_VARIANCE}`);
    console.log(`📁 Audit CSV Report : reports/${csvName}`);
    console.log('-------------------------------------------------------------');

    if (plans.length > 0) {
      console.log('\n🔍 PREVIEW OF ORDERS TO RECONCILE (up to 15):');
      for (const p of plans.slice(0, 15)) {
        console.log(
          `   • ${p.erpOrder.orderNumber} (${p.erpOrder.referenceNumber}) [${p.mismatchType}] | Qty: ${p.erpTotalQty} ➡️ ${p.courierifyTotalQty} | Total: PKR ${p.erpOrder.grandTotal} ➡️ PKR ${p.financials.targetGrandTotal} | STN: ${p.outboundStn?.requestNo || 'None'}`,
        );
        for (const a of p.addedItems) {
          console.log(`       + ADD ${a.deltaQty}× ${a.item.sku} [${a.item.size?.name || ''}/${a.item.color?.name || ''}] (${a.item.barCode})`);
        }
        for (const r of p.removedItems) {
          console.log(`       - REM ${r.removeQty}× ${r.item.sku} [${r.item.size?.name || ''}/${r.item.color?.name || ''}] (${r.item.barCode})`);
        }
      }
    }

    if (!IS_COMMIT) {
      console.log('\n🛡️  DRY-RUN COMPLETE! Review reports/' + csvName + ' before committing.');
      console.log('💡 To commit these changes live, run:');
      console.log(
        `   bun scripts/reconcile_courierify_line_mismatches.ts --from=${FROM_DATE} --to=${TO_DATE} --commit`,
      );
      console.log('=============================================================\n');
      return;
    }

    if (plans.length === 0) {
      console.log('\n🎉 No actionable orders to commit!');
      return;
    }

    // 4. Execute Per-Order Atomic Transactions
    console.log(`\n⏳ [4/4] Committing ${plans.length} order reconciliations...`);
    let committed = 0;
    let failed = 0;

    for (const p of plans) {
      try {
        await prisma.$transaction(
          async (tx) => {
            const order = p.erpOrder;

            // A. Reconcile SalesOrderItem rows
            for (const rem of p.removedItems) {
              if (rem.targetQty === 0) {
                await tx.salesOrderItem.deleteMany({
                  where: { salesOrderId: order.id, itemId: rem.item.id },
                });
              }
            }

            for (const finLine of p.financials.orderItemsData) {
              const existingRows = await tx.salesOrderItem.findMany({
                where: { salesOrderId: order.id, itemId: finLine.itemId },
                orderBy: { createdAt: 'asc' },
              });

              if (existingRows.length > 0) {
                await tx.salesOrderItem.update({
                  where: { id: existingRows[0].id },
                  data: {
                    quantity: finLine.quantity,
                    unitPrice: new Prisma.Decimal(finLine.unitPrice),
                    discountPercent: new Prisma.Decimal(finLine.discountPercent),
                    discountAmount: new Prisma.Decimal(finLine.discountAmount),
                    taxPercent: new Prisma.Decimal(finLine.taxPercent),
                    taxAmount: new Prisma.Decimal(finLine.taxAmount),
                    lineTotal: new Prisma.Decimal(finLine.lineTotal),
                  },
                });
                if (existingRows.length > 1) {
                  await tx.salesOrderItem.deleteMany({
                    where: { id: { in: existingRows.slice(1).map((r) => r.id) } },
                  });
                }
              } else {
                await tx.salesOrderItem.create({
                  data: {
                    salesOrderId: order.id,
                    itemId: finLine.itemId,
                    quantity: finLine.quantity,
                    unitPrice: new Prisma.Decimal(finLine.unitPrice),
                    discountPercent: new Prisma.Decimal(finLine.discountPercent),
                    discountAmount: new Prisma.Decimal(finLine.discountAmount),
                    taxPercent: new Prisma.Decimal(finLine.taxPercent),
                    taxAmount: new Prisma.Decimal(finLine.taxAmount),
                    lineTotal: new Prisma.Decimal(finLine.lineTotal),
                  },
                });
              }
            }

            // B. Update SalesOrder financials & notes
            let updatedNotes = order.notes || '';
            if (/Total Order:\s*Rs\.?\s*[\d.,]+/i.test(updatedNotes)) {
              updatedNotes = updatedNotes.replace(
                /Total Order:\s*Rs\.?\s*[\d.,]+/i,
                `Total Order: Rs. ${p.financials.targetGrandTotal}`,
              );
            }
            if (
              p.financials.targetCashAmount !== null &&
              /COD to Collect:\s*Rs\.?\s*[\d.,]+/i.test(updatedNotes)
            ) {
              updatedNotes = updatedNotes.replace(
                /COD to Collect:\s*Rs\.?\s*[\d.,]+/i,
                `COD to Collect: Rs. ${p.financials.targetCashAmount}`,
              );
            }
            const auditTag = `[RECONCILED ${p.mismatchType}] Synced items (${p.erpTotalQty} -> ${p.courierifyTotalQty}, PKR ${order.grandTotal} -> PKR ${p.financials.targetGrandTotal})`;
            if (!updatedNotes.includes('[RECONCILED TYPE_')) {
              updatedNotes = updatedNotes ? `${updatedNotes} | ${auditTag}` : auditTag;
            }

            await tx.salesOrder.update({
              where: { id: order.id },
              data: {
                subtotal: new Prisma.Decimal(p.financials.orderSubtotalWOST.toFixed(2)),
                discountAmount: new Prisma.Decimal(p.financials.orderDiscountWOST.toFixed(2)),
                taxAmount: new Prisma.Decimal(p.financials.orderTaxAmount.toFixed(2)),
                grandTotal: new Prisma.Decimal(p.financials.targetGrandTotal.toFixed(2)),
                ...(p.financials.targetCashAmount !== null
                  ? { cashAmount: new Prisma.Decimal(p.financials.targetCashAmount.toFixed(2)) }
                  : {}),
                notes: updatedNotes,
              },
            });

            // C. Reconcile Outbound STN, StockLedger & InventoryItem
            const resolvedWhId = p.outboundStn?.fromWarehouseId || warehouseKhi?.id;
            const resolvedLocId = p.outboundStn?.toLocationId || omsLocation?.id || order.locationId;

            if (p.outboundStn && resolvedWhId && resolvedLocId) {
              const stn = p.outboundStn;

              // C1. Added items on STN
              for (const add of p.addedItems) {
                const rate = getRateDecimal(add.item.id);
                const existingTr = await tx.transferRequestItem.findFirst({
                  where: { transferRequestId: stn.id, itemId: add.item.id },
                });
                if (existingTr) {
                  await tx.transferRequestItem.update({
                    where: { id: existingTr.id },
                    data: {
                      quantity: new Prisma.Decimal(add.targetQty),
                      fulfilledQty: new Prisma.Decimal(add.targetQty),
                    },
                  });
                } else {
                  await tx.transferRequestItem.create({
                    data: {
                      transferRequestId: stn.id,
                      itemId: add.item.id,
                      quantity: new Prisma.Decimal(add.targetQty),
                      fulfilledQty: new Prisma.Decimal(add.targetQty),
                    },
                  });
                }

                // WH-KHI Outbound (-deltaQty) + WH-KHI InventoryItem decrement
                await tx.stockLedger.create({
                  data: {
                    itemId: add.item.id,
                    warehouseId: resolvedWhId,
                    locationId: null,
                    qty: new Prisma.Decimal(-add.deltaQty),
                    movementType: MovementType.OUTBOUND,
                    referenceType: 'TRANSFER_REQUEST',
                    referenceId: stn.id,
                    rate,
                    unitCost: rate,
                  },
                });
                const whStock = await tx.inventoryItem.findFirst({
                  where: {
                    itemId: add.item.id,
                    warehouseId: resolvedWhId,
                    locationId: null,
                    status: 'AVAILABLE',
                  },
                });
                if (whStock) {
                  await tx.inventoryItem.update({
                    where: { id: whStock.id },
                    data: { quantity: { decrement: add.deltaQty } },
                  });
                } else {
                  await tx.inventoryItem.create({
                    data: {
                      itemId: add.item.id,
                      warehouseId: resolvedWhId,
                      locationId: null,
                      quantity: new Prisma.Decimal(-add.deltaQty),
                      status: 'AVAILABLE',
                    },
                  });
                }

                // OMS-IV Inbound (+deltaQty) & POS_SALE Outbound (-deltaQty) -> net 0 at OMS-IV
                await tx.stockLedger.create({
                  data: {
                    itemId: add.item.id,
                    warehouseId: resolvedWhId,
                    locationId: resolvedLocId,
                    qty: new Prisma.Decimal(add.deltaQty),
                    movementType: MovementType.INBOUND,
                    referenceType: 'TRANSFER_REQUEST',
                    referenceId: stn.id,
                    rate,
                    unitCost: rate,
                  },
                });
                await tx.stockLedger.create({
                  data: {
                    itemId: add.item.id,
                    warehouseId: resolvedWhId,
                    locationId: resolvedLocId,
                    qty: new Prisma.Decimal(-add.deltaQty),
                    movementType: MovementType.OUTBOUND,
                    referenceType: 'POS_SALE',
                    referenceId: order.id,
                    rate,
                    unitCost: rate,
                  },
                });
              }

              // C2. Removed items on STN
              for (const rem of p.removedItems) {
                if (rem.targetQty === 0) {
                  await tx.transferRequestItem.deleteMany({
                    where: { transferRequestId: stn.id, itemId: rem.item.id },
                  });
                } else {
                  await tx.transferRequestItem.updateMany({
                    where: { transferRequestId: stn.id, itemId: rem.item.id },
                    data: {
                      quantity: new Prisma.Decimal(rem.targetQty),
                      fulfilledQty: new Prisma.Decimal(rem.targetQty),
                    },
                  });
                }

                // Restore WH-KHI InventoryItem ONLY by actual WH-KHI outbound ledger qty being removed
                const whOutLedgers = await tx.stockLedger.findMany({
                  where: {
                    referenceType: 'TRANSFER_REQUEST',
                    referenceId: stn.id,
                    itemId: rem.item.id,
                    locationId: null,
                    movementType: MovementType.OUTBOUND,
                  },
                });
                const currentWhOutAbs = whOutLedgers.reduce((s, l) => s + Math.abs(Number(l.qty)), 0);
                const actualRestoreQty = Math.min(rem.removeQty, currentWhOutAbs);

                if (rem.targetQty === 0) {
                  await tx.stockLedger.deleteMany({
                    where: {
                      referenceType: 'TRANSFER_REQUEST',
                      referenceId: stn.id,
                      itemId: rem.item.id,
                    },
                  });
                  await tx.stockLedger.deleteMany({
                    where: {
                      referenceType: 'POS_SALE',
                      referenceId: order.id,
                      itemId: rem.item.id,
                    },
                  });
                } else {
                  const rate = getRateDecimal(rem.item.id);
                  await tx.stockLedger.create({
                    data: {
                      itemId: rem.item.id,
                      warehouseId: resolvedWhId,
                      locationId: null,
                      qty: new Prisma.Decimal(actualRestoreQty),
                      movementType: MovementType.INBOUND,
                      referenceType: 'TRANSFER_REQUEST',
                      referenceId: stn.id,
                      rate,
                      unitCost: rate,
                    },
                  });
                  await tx.stockLedger.create({
                    data: {
                      itemId: rem.item.id,
                      warehouseId: resolvedWhId,
                      locationId: resolvedLocId,
                      qty: new Prisma.Decimal(-rem.removeQty),
                      movementType: MovementType.OUTBOUND,
                      referenceType: 'TRANSFER_REQUEST',
                      referenceId: stn.id,
                      rate,
                      unitCost: rate,
                    },
                  });
                  await tx.stockLedger.create({
                    data: {
                      itemId: rem.item.id,
                      warehouseId: resolvedWhId,
                      locationId: resolvedLocId,
                      qty: new Prisma.Decimal(rem.removeQty),
                      movementType: MovementType.INBOUND,
                      referenceType: 'POS_SALE',
                      referenceId: order.id,
                      rate,
                      unitCost: rate,
                    },
                  });
                }

                if (actualRestoreQty > 0) {
                  const whStock = await tx.inventoryItem.findFirst({
                    where: {
                      itemId: rem.item.id,
                      warehouseId: resolvedWhId,
                      locationId: null,
                      status: 'AVAILABLE',
                    },
                  });
                  if (whStock) {
                    await tx.inventoryItem.update({
                      where: { id: whStock.id },
                      data: { quantity: { increment: actualRestoreQty } },
                    });
                  } else {
                    await tx.inventoryItem.create({
                      data: {
                        itemId: rem.item.id,
                        warehouseId: resolvedWhId,
                        locationId: null,
                        quantity: new Prisma.Decimal(actualRestoreQty),
                        status: 'AVAILABLE',
                      },
                    });
                  }
                }
              }
            } else if (p.hasPosSaleLedgers && resolvedWhId && resolvedLocId) {
              // Order has POS_SALE ledger entries directly without STN
              for (const add of p.addedItems) {
                const rate = getRateDecimal(add.item.id);
                await tx.stockLedger.create({
                  data: {
                    itemId: add.item.id,
                    warehouseId: resolvedWhId,
                    locationId: resolvedLocId,
                    qty: new Prisma.Decimal(-add.deltaQty),
                    movementType: MovementType.OUTBOUND,
                    referenceType: 'POS_SALE',
                    referenceId: order.id,
                    rate,
                    unitCost: rate,
                  },
                });
                const omsStock = await tx.inventoryItem.findFirst({
                  where: { itemId: add.item.id, locationId: resolvedLocId, status: 'AVAILABLE' },
                });
                if (omsStock) {
                  await tx.inventoryItem.update({
                    where: { id: omsStock.id },
                    data: { quantity: { decrement: add.deltaQty } },
                  });
                }
              }
              for (const rem of p.removedItems) {
                if (rem.targetQty === 0) {
                  await tx.stockLedger.deleteMany({
                    where: { referenceType: 'POS_SALE', referenceId: order.id, itemId: rem.item.id },
                  });
                } else {
                  const rate = getRateDecimal(rem.item.id);
                  await tx.stockLedger.create({
                    data: {
                      itemId: rem.item.id,
                      warehouseId: resolvedWhId,
                      locationId: resolvedLocId,
                      qty: new Prisma.Decimal(rem.removeQty),
                      movementType: MovementType.INBOUND,
                      referenceType: 'POS_SALE',
                      referenceId: order.id,
                      rate,
                      unitCost: rate,
                    },
                  });
                }
                const omsStock = await tx.inventoryItem.findFirst({
                  where: { itemId: rem.item.id, locationId: resolvedLocId, status: 'AVAILABLE' },
                });
                if (omsStock) {
                  await tx.inventoryItem.update({
                    where: { id: omsStock.id },
                    data: { quantity: { increment: rem.removeQty } },
                  });
                }
              }
            }
          },
          { maxWait: 20000, timeout: 60000 },
        );
        committed++;
        console.log(
          `   ✅ [${committed}/${plans.length}] ${p.erpOrder.orderNumber} (${p.erpOrder.referenceNumber}) reconciled`,
        );
      } catch (err: any) {
        failed++;
        console.error(
          `   ❌ Failed ${p.erpOrder.orderNumber} (${p.erpOrder.referenceNumber}): ${err.message}`,
        );
      }
    }

    console.log('\n=============================================================');
    console.log(`🎉 FINISHED: ${committed} committed, ${failed} failed.`);
    console.log('=============================================================\n');
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('\n❌ Script error:', err);
  process.exit(1);
});
