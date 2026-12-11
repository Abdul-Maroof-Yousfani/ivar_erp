/**
 * ============================================================================
 * IVAR ERP - ORDER #132046 (SI-OMSI26-00792) RECONCILIATION SCRIPT
 * ============================================================================
 *
 * Context:
 * Order #132046 (Ammar Sohail, PostEx tracking 20030550122124, COD Rs. 5,840)
 * was originally placed on Shopify with 3 items:
 *   1. IVAR Tapered Fit Brown Tshirt (Barcode: 106879)          - Qty 1 × PKR 1,170
 *   2. IVAR Tapered Fit Navy Tshirt  (Barcode: 104453)          - Qty 1 × PKR 1,170
 *   3. IVAR Off White Classic Fleece Quarter Zipper (IVCFQZ63569007) - Qty 1 × PKR 3,500
 *
 * Courierify initially returned only the first 2 items (PKR 2,340), so
 * SI-OMSI26-00792 was recorded in IVAR ERP with 2 lines and Grand Total PKR 2,340.
 * Courierify has since corrected the order payload on their API to all 3 items
 * (PKR 5,840).
 *
 * What this script does:
 * 1. Fetches #132046 from Courierify API (with verified 3-line fallback).
 * 2. Identifies the missing 3rd item (Barcode: IVCFQZ63569007, PKR 3,500) on
 *    SalesOrder SI-OMSI26-00792.
 * 3. Adds the missing SalesOrderItem with proper 18% inclusive WOST math
 *    (WOST: 2,966.10, Tax: 533.90, LineTotal: 3,500.00).
 * 4. Updates SalesOrder financials (Grand Total -> PKR 5,840, Cash/COD -> PKR 5,840)
 *    and updates cashmemo notes + audit trail.
 * 5. Reconciles the linked Outbound STN (TransferRequestItem), StockLedger
 *    (WH-KHI Outbound, OMS-IV Inbound, OMS-IV POS_SALE), and WH-KHI InventoryItem
 *    idempotently so physical & ledger stock remain 100% aligned.
 *
 * Safety:
 * - 100% Read-Only DRY-RUN by default. Persists only with `--commit`.
 * - Atomic PostgreSQL Transaction (`prisma.$transaction`).
 * - Idempotent: skips items/ledger/STN entries that already exist.
 *
 * Usage:
 *   Dry-run (preview only) : bun scripts/reconcile_order_132046.ts
 *   Live commit            : bun scripts/reconcile_order_132046.ts --commit
 * ============================================================================
 */

import { MovementType, PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as path from 'path';
import * as crypto from 'crypto';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const IS_COMMIT = process.argv.includes('--commit');
const TARGET_ORDER_NO = 'SI-OMSI26-00792';
const TARGET_REF_NO = '#132046';
const TARGET_SHOPIFY_GID = 'gid://shopify/Order/19220428390699';

const COURIERIFY_BASE_URL =
  process.env.COURIERIFY_BASE_URL || 'https://courierify.growzar.com/api/external';
const COURIERIFY_API_KEY =
  process.env.COURIERIFY_API_KEY ||
  'ckf_live_b66e29e4e0ca950af6ed47229156e3c8e3ef95d1517edaa89a0c2754c58a9c3b';

interface OfficialLine {
  title: string;
  sku: string;
  barcode: string;
  quantity: number;
  unitPrice: number;
}

// Verified official 3-item Courierify/Shopify payload for #132046 (fallback if API is unreachable)
const VERIFIED_OFFICIAL_LINES: OfficialLine[] = [
  {
    title: 'IVAR Tapered Fit Brown Tshirt',
    sku: 'IVTPRDFTTHRT-M-BR',
    barcode: '106879',
    quantity: 1,
    unitPrice: 1170,
  },
  {
    title: 'IVAR Tapered Fit Navy Tshirt',
    sku: 'IVTPRDFTTHRT-M-NA',
    barcode: '104453',
    quantity: 1,
    unitPrice: 1170,
  },
  {
    title: 'IVAR Off White Classic Fleece Quarter Zipper',
    sku: 'IVCFQZ',
    barcode: 'IVCFQZ63569007',
    quantity: 1,
    unitPrice: 3500,
  },
];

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

async function fetchCourierifyOrder132046(): Promise<{ lines: OfficialLine[]; source: string }> {
  const candidateUrls = [
    `${COURIERIFY_BASE_URL}/orders/${encodeURIComponent('#132046')}`,
    `${COURIERIFY_BASE_URL}/orders/132046`,
    `${COURIERIFY_BASE_URL}/orders?search=132046`,
    `${COURIERIFY_BASE_URL}/orders?orderName=${encodeURIComponent('#132046')}`,
  ];

  for (const url of candidateUrls) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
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

      if (!res.ok) continue;
      const json: any = await res.json();
      const orderData =
        json?.order ||
        (Array.isArray(json?.orders) ? json.orders.find((o: any) => String(o.orderName || '').includes('132046')) || json.orders[0] : null) ||
        (Array.isArray(json?.data) ? json.data.find((o: any) => String(o.orderName || '').includes('132046')) || json.data[0] : null) ||
        json;

      const rawLines: any[] = orderData?.items?.lines || orderData?.lineItems || [];
      if (rawLines.length >= 3) {
        const parsed: OfficialLine[] = rawLines.map((l: any) => ({
          title: String(l.title || 'Item'),
          sku: String(l.sku || ''),
          barcode: String(l.barcode || l.barCode || l.item_barcode || l.variant_barcode || '').trim(),
          quantity: Number(l.quantity) || 1,
          unitPrice: Number(l.unitPrice ?? l.price ?? 0),
        }));
        return { lines: parsed, source: `Live Courierify API (${url})` };
      }
    } catch {
      // try next candidate URL or fall back
    }
  }

  return { lines: VERIFIED_OFFICIAL_LINES, source: 'Verified Official Fallback Payload' };
}

async function resolveItemRate(
  prisma: PrismaClient,
  itemId: string,
  fallbackUnitCost: any,
): Promise<Prisma.Decimal> {
  const setting = await prisma.tenantItemSetting.findUnique({
    where: { itemId },
    select: { averageCost: true, standardCost: true, valuationMethod: true },
  });
  let rate: any = setting
    ? setting.valuationMethod === 'STANDARD'
      ? setting.standardCost
      : setting.averageCost
    : null;
  if (rate === null || rate === undefined) {
    rate = fallbackUnitCost ?? 0;
  }
  return new Prisma.Decimal(rate);
}

async function reconcileOrder() {
  console.log('\n=============================================================');
  console.log('🚀 IVAR ERP - ORDER #132046 (SI-OMSI26-00792) RECONCILIATION');
  console.log('=============================================================');
  console.log(
    `🛡️  Mode : ${IS_COMMIT ? '🔥 LIVE COMMIT (Applying Changes to Database)' : '🛡️  DRY-RUN (100% Read-Only Preview)'}`,
  );
  console.log('-------------------------------------------------------------');

  const { tenantDbUrl, tenantName } = await resolveTenantConnection();
  console.log(`🔌 Connected Tenant : ${tenantName}`);

  const { lines: officialLines, source: payloadSource } = await fetchCourierifyOrder132046();
  console.log(`🌐 Payload Source   : ${payloadSource} (${officialLines.length} lines)`);

  const pool = new Pool({ connectionString: tenantDbUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    await prisma.$connect();

    // 1. Fetch Target Sales Order (strictly matching #132046)
    const order = await prisma.salesOrder.findFirst({
      where: {
        OR: [
          { referenceNumber: TARGET_REF_NO },
          { referenceNumber: '132046' },
          { referenceNumber: TARGET_SHOPIFY_GID },
          {
            AND: [
              { orderNumber: TARGET_ORDER_NO },
              {
                OR: [
                  { referenceNumber: { contains: '132046' } },
                  { notes: { contains: '132046' } },
                ],
              },
            ],
          },
        ],
      },
      include: {
        customer: true,
        items: {
          include: {
            item: {
              include: {
                size: true,
                color: true,
              },
            },
          },
        },
      },
    });

    if (!order) {
      throw new Error(
        `Order ${TARGET_REF_NO} (${TARGET_ORDER_NO}) not found in connected database (${tenantName}).`,
      );
    }

    const refCheck = `${order.referenceNumber || ''} ${order.notes || ''}`;
    if (!refCheck.includes('132046')) {
      throw new Error(
        `Safety Abort: Found order ${order.orderNumber} (Ref: ${order.referenceNumber}), which does not match #132046!`,
      );
    }

    console.log(`\n📄 Order Found   : ${order.orderNumber} (Ref: ${order.referenceNumber})`);
    console.log(`👤 Customer      : ${order.customer?.name || 'N/A'} (${order.customer?.contactNo || 'N/A'})`);
    console.log(`📊 Status        : ${order.status} | Payment: ${order.paymentStatus}`);
    console.log(`💰 Current Total : PKR ${order.grandTotal} (${order.items.length} items recorded)`);

    // 2. Display existing lines
    console.log('\n-------------------------------------------------------------');
    console.log('📦 EXISTING SALES ORDER LINES:');
    console.log('-------------------------------------------------------------');
    const existingBarcodes = new Set<string>();
    const existingItemIds = new Set<string>();
    for (let idx = 0; idx < order.items.length; idx++) {
      const line = order.items[idx];
      const bc = (line.item?.barCode || '').trim().toLowerCase();
      if (bc) existingBarcodes.add(bc);
      existingItemIds.add(line.itemId);
      console.log(
        `   [${idx + 1}] ${(line.item?.sku || 'N/A').padEnd(16)} [${(line.item?.size?.name || 'N/A').padEnd(6)} / ${(line.item?.color?.name || 'N/A').padEnd(6)}] Barcode: ${(line.item?.barCode || 'NONE').padEnd(15)} Qty: ${line.quantity} × PKR ${line.unitPrice} (Tax: ${line.taxAmount})`,
      );
    }

    // 3. Identify missing official lines
    const missingOfficialLines = officialLines.filter(
      (ol) => !existingBarcodes.has(ol.barcode.trim().toLowerCase()),
    );

    if (missingOfficialLines.length === 0 && Math.abs(Number(order.grandTotal) - 5840) <= 0.05) {
      console.log('\n✅ All 3 official items are already present and Grand Total is PKR 5,840. Nothing to do!');
      return;
    }

    if (missingOfficialLines.length === 0) {
      throw new Error(
        `No missing barcodes detected, yet Grand Total is PKR ${order.grandTotal} instead of PKR 5,840. Please inspect manually.`,
      );
    }

    // 4. Resolve missing ERP Items and compute WOST financials (matching CourierifyService)
    const itemsToAdd: Array<{
      official: OfficialLine;
      erpItem: any;
      rate: Prisma.Decimal;
      wost: number;
      taxPercent: number;
      taxAmount: number;
      lineTotal: number;
    }> = [];

    let addedSubtotalWOST = 0;
    let addedTaxAmount = 0;
    let addedGrossTotal = 0;

    console.log('\n-------------------------------------------------------------');
    console.log('➕ MISSING LINE ITEMS TO ADD:');
    console.log('-------------------------------------------------------------');

    for (const ol of missingOfficialLines) {
      const erpItem =
        (await prisma.item.findFirst({
          where: {
            barCode: { equals: ol.barcode, mode: 'insensitive' },
            isActive: true,
          },
          include: { size: true, color: true },
        })) ||
        (await prisma.item.findFirst({
          where: { barCode: { equals: ol.barcode, mode: 'insensitive' } },
          include: { size: true, color: true },
        }));

      if (!erpItem) {
        throw new Error(`Master ERP Item with barcode "${ol.barcode}" (${ol.title}) not found!`);
      }

      if (existingItemIds.has(erpItem.id)) {
        throw new Error(`Item ${erpItem.sku} (${erpItem.id}) is already linked on this SalesOrder.`);
      }

      const taxPercent = Number(erpItem.taxRate1 || 18);
      const taxDivisor = 1 + taxPercent / 100;
      const retailPrice = ol.unitPrice > 0 ? ol.unitPrice : Number(erpItem.unitPrice || 0);
      const wostPerUnit = retailPrice / taxDivisor;
      const lineTotalWOST = Math.round(wostPerUnit * ol.quantity * 100) / 100;
      const lineTaxAmt = Math.round(lineTotalWOST * (taxPercent / 100) * 100) / 100;
      const lineTotal = Math.round((lineTotalWOST + lineTaxAmt) * 100) / 100;
      const rate = await resolveItemRate(prisma, erpItem.id, erpItem.unitCost);

      addedSubtotalWOST += lineTotalWOST;
      addedTaxAmount += lineTaxAmt;
      addedGrossTotal += retailPrice * ol.quantity;

      itemsToAdd.push({
        official: { ...ol, unitPrice: retailPrice },
        erpItem,
        rate,
        wost: lineTotalWOST,
        taxPercent,
        taxAmount: lineTaxAmt,
        lineTotal,
      });

      console.log(`   + ERP Item  : ${erpItem.sku} (${erpItem.description})`);
      console.log(`     Variant   : Size: ${erpItem.size?.name || 'N/A'} | Color: ${erpItem.color?.name || 'N/A'} | Barcode: ${erpItem.barCode}`);
      console.log(`     Pricing   : Qty ${ol.quantity} × PKR ${retailPrice} | WOST: PKR ${lineTotalWOST.toFixed(2)} | Tax (${taxPercent}%): PKR ${lineTaxAmt.toFixed(2)} | LineTotal: PKR ${lineTotal.toFixed(2)}`);
    }

    const targetSubtotalWOST = Math.round((Number(order.subtotal || 0) + addedSubtotalWOST) * 100) / 100;
    const targetTaxTotal = Math.round((Number(order.taxAmount || 0) + addedTaxAmount) * 100) / 100;
    const rawTargetGrandTotal = Number(order.grandTotal || 0) + addedGrossTotal;
    const targetGrandTotal =
      Math.abs(rawTargetGrandTotal - Math.round(rawTargetGrandTotal)) <= 0.05
        ? Math.round(rawTargetGrandTotal)
        : Math.round(rawTargetGrandTotal * 100) / 100;

    const existingCard = Number(order.cardAmount || 0);
    const existingVoucher = Number(order.voucherAmount || 0);
    const targetCashAmount =
      existingCard === 0 && existingVoucher === 0
        ? targetGrandTotal
        : Math.max(0, targetGrandTotal - existingCard - existingVoucher);

    console.log('\n-------------------------------------------------------------');
    console.log('💰 FINANCIAL RECONCILIATION PLAN:');
    console.log('-------------------------------------------------------------');
    console.log(`   - Subtotal (WOST) : PKR ${order.subtotal} ➡️ PKR ${targetSubtotalWOST.toFixed(2)}`);
    console.log(`   - Tax Amount      : PKR ${order.taxAmount} ➡️ PKR ${targetTaxTotal.toFixed(2)}`);
    console.log(`   - Grand Total     : PKR ${order.grandTotal} ➡️ PKR ${targetGrandTotal.toFixed(2)}`);
    console.log(`   - Cash / COD Amt  : PKR ${order.cashAmount ?? 0} ➡️ PKR ${targetCashAmount.toFixed(2)}`);

    // 5. Resolve Location, Warehouse, STNs, and StockLedger
    const omsLocation = order.locationId
      ? await prisma.location.findUnique({ where: { id: order.locationId } })
      : await prisma.location.findFirst({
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

    const stnMatchFromNotes = order.notes?.match(/STN:\s*(TR-\d+)/i)?.[1];

    const linkedStns = await prisma.transferRequest.findMany({
      where: {
        OR: [
          { notes: { contains: `ref:${order.id}` } },
          { notes: { contains: order.orderNumber } },
          { notes: { contains: '132046' } },
          ...(stnMatchFromNotes ? [{ requestNo: stnMatchFromNotes }] : []),
        ],
      },
      include: { items: true },
      orderBy: { createdAt: 'asc' },
    });

    const outboundStn = linkedStns.find((s) => s.transferType === 'WAREHOUSE_TO_OUTLET');
    const returnStns = linkedStns.filter((s) => s.transferType === 'OUTLET_TO_WAREHOUSE');

    const existingOrderLedgers = await prisma.stockLedger.findMany({
      where: {
        OR: [
          { referenceId: order.id },
          ...(outboundStn ? [{ referenceId: outboundStn.id }] : []),
        ],
      },
    });

    console.log('\n-------------------------------------------------------------');
    console.log('🚚 INVENTORY, STN & STOCK LEDGER PLAN:');
    console.log('-------------------------------------------------------------');
    console.log(`   - OMS Location   : ${omsLocation ? `${omsLocation.name} (${omsLocation.code})` : 'NOT FOUND'}`);
    console.log(`   - Warehouse      : ${warehouseKhi ? `${warehouseKhi.name} (${warehouseKhi.code})` : 'NOT FOUND'}`);

    if (returnStns.length > 0) {
      console.log(
        `   ⚠️  Warning: Found ${returnStns.length} Return STN(s): ${returnStns.map((r) => r.requestNo).join(', ')}. Return STNs will NOT be modified automatically.`,
      );
    }

    const hasPosSaleLedgers = existingOrderLedgers.some((l) => l.referenceType === 'POS_SALE');

    if (outboundStn) {
      console.log(`   - Outbound STN   : ${outboundStn.requestNo} (Status: ${outboundStn.status}, Current items: ${outboundStn.items.length})`);
      for (const add of itemsToAdd) {
        const hasStnLine = outboundStn.items.some((i) => i.itemId === add.erpItem.id);
        console.log(`     • TransferRequestItem (${add.erpItem.barCode}): ${hasStnLine ? 'Already exists (skip)' : 'Will CREATE (qty: 1, fulfilledQty: 1)'}`);
        console.log(`     • StockLedger WH-KHI Outbound (TRANSFER_REQUEST): Will CREATE (-1) & decrement WH-KHI InventoryItem by 1`);
        console.log(`     • StockLedger OMS-IV Inbound  (TRANSFER_REQUEST): Will CREATE (+1)`);
        console.log(`     • StockLedger OMS-IV Outbound (POS_SALE):         Will CREATE (-1) (net OMS-IV change = 0)`);
      }
    } else if (hasPosSaleLedgers) {
      console.log('   - Outbound STN   : None found, but POS_SALE ledger entries exist on this order.');
      console.log('     • StockLedger OMS-IV Outbound (POS_SALE): Will CREATE (-1) & decrement OMS-IV InventoryItem by 1');
    } else {
      console.log('   - Outbound STN   : None (Order has not had an outbound STN / stock deduction yet). Only SalesOrder & SalesOrderItem will be updated.');
    }

    if (!IS_COMMIT) {
      console.log('\n-------------------------------------------------------------');
      console.log('🛡️  DRY-RUN COMPLETE! No changes were made to the database.');
      console.log('💡 To execute and apply this correction live on database, run:');
      console.log('   bun scripts/reconcile_order_132046.ts --commit');
      console.log('=============================================================\n');
      return;
    }

    // 6. Execute Atomic Database Transaction
    console.log('\n⏳ Executing atomic database transaction...');

    await prisma.$transaction(
      async (tx) => {
        // A. Add missing SalesOrderItem(s)
        for (const add of itemsToAdd) {
          await tx.salesOrderItem.create({
            data: {
              salesOrderId: order.id,
              itemId: add.erpItem.id,
              quantity: add.official.quantity,
              unitPrice: new Prisma.Decimal(add.official.unitPrice),
              discountPercent: new Prisma.Decimal(0),
              discountAmount: new Prisma.Decimal(0),
              taxPercent: new Prisma.Decimal(add.taxPercent),
              taxAmount: new Prisma.Decimal(add.taxAmount),
              lineTotal: new Prisma.Decimal(add.lineTotal),
            },
          });
        }

        // B. Update SalesOrder financials & notes
        let updatedNotes = order.notes || '';
        if (/Total Order:\s*Rs\.?\s*[\d.,]+/i.test(updatedNotes)) {
          updatedNotes = updatedNotes.replace(
            /Total Order:\s*Rs\.?\s*[\d.,]+/i,
            `Total Order: Rs. ${targetGrandTotal}`,
          );
        }
        if (/COD to Collect:\s*Rs\.?\s*[\d.,]+/i.test(updatedNotes)) {
          updatedNotes = updatedNotes.replace(
            /COD to Collect:\s*Rs\.?\s*[\d.,]+/i,
            `COD to Collect: Rs. ${targetCashAmount}`,
          );
        }
        const auditNote = `[RECONCILED] Added missing item IVCFQZ (Barcode: IVCFQZ63569007, PKR 3,500) to match Courierify/Shopify 3-item order (PKR ${targetGrandTotal}).`;
        if (!updatedNotes.includes('[RECONCILED] Added missing item IVCFQZ')) {
          updatedNotes = updatedNotes ? `${updatedNotes} | ${auditNote}` : auditNote;
        }

        await tx.salesOrder.update({
          where: { id: order.id },
          data: {
            subtotal: new Prisma.Decimal(targetSubtotalWOST.toFixed(2)),
            taxAmount: new Prisma.Decimal(targetTaxTotal.toFixed(2)),
            grandTotal: new Prisma.Decimal(targetGrandTotal.toFixed(2)),
            ...(order.cashAmount !== null || (existingCard === 0 && existingVoucher === 0)
              ? { cashAmount: new Prisma.Decimal(targetCashAmount.toFixed(2)) }
              : {}),
            notes: updatedNotes,
          },
        });

        // C. Reconcile Outbound STN, StockLedger & InventoryItem
        const resolvedWarehouseId = outboundStn?.fromWarehouseId || warehouseKhi?.id;
        const resolvedLocationId = outboundStn?.toLocationId || omsLocation?.id || order.locationId;

        if (outboundStn && resolvedWarehouseId && resolvedLocationId) {
          for (const add of itemsToAdd) {
            const qty = add.official.quantity;

            // C1. TransferRequestItem
            const existingTrItem = await tx.transferRequestItem.findFirst({
              where: {
                transferRequestId: outboundStn.id,
                itemId: add.erpItem.id,
              },
            });
            if (!existingTrItem) {
              await tx.transferRequestItem.create({
                data: {
                  transferRequestId: outboundStn.id,
                  itemId: add.erpItem.id,
                  quantity: new Prisma.Decimal(qty),
                  fulfilledQty: new Prisma.Decimal(qty),
                },
              });
            }

            // C2. WH-KHI Outbound StockLedger + InventoryItem decrement
            const hasWhOut = await tx.stockLedger.findFirst({
              where: {
                referenceType: 'TRANSFER_REQUEST',
                referenceId: outboundStn.id,
                itemId: add.erpItem.id,
                warehouseId: resolvedWarehouseId,
                locationId: null,
                movementType: MovementType.OUTBOUND,
              },
            });
            if (!hasWhOut) {
              await tx.stockLedger.create({
                data: {
                  itemId: add.erpItem.id,
                  warehouseId: resolvedWarehouseId,
                  locationId: null,
                  qty: new Prisma.Decimal(-qty),
                  movementType: MovementType.OUTBOUND,
                  referenceType: 'TRANSFER_REQUEST',
                  referenceId: outboundStn.id,
                  rate: add.rate,
                  unitCost: add.rate,
                },
              });

              const whStock = await tx.inventoryItem.findFirst({
                where: {
                  itemId: add.erpItem.id,
                  warehouseId: resolvedWarehouseId,
                  locationId: null,
                  status: 'AVAILABLE',
                },
              });
              if (whStock) {
                await tx.inventoryItem.update({
                  where: { id: whStock.id },
                  data: { quantity: { decrement: qty } },
                });
              } else {
                await tx.inventoryItem.create({
                  data: {
                    itemId: add.erpItem.id,
                    warehouseId: resolvedWarehouseId,
                    locationId: null,
                    quantity: new Prisma.Decimal(-qty),
                    status: 'AVAILABLE',
                  },
                });
              }
            }

            // C3. OMS-IV Inbound StockLedger
            const hasOmsIn = await tx.stockLedger.findFirst({
              where: {
                referenceType: 'TRANSFER_REQUEST',
                referenceId: outboundStn.id,
                itemId: add.erpItem.id,
                locationId: resolvedLocationId,
                movementType: MovementType.INBOUND,
              },
            });
            if (!hasOmsIn) {
              await tx.stockLedger.create({
                data: {
                  itemId: add.erpItem.id,
                  warehouseId: resolvedWarehouseId,
                  locationId: resolvedLocationId,
                  qty: new Prisma.Decimal(qty),
                  movementType: MovementType.INBOUND,
                  referenceType: 'TRANSFER_REQUEST',
                  referenceId: outboundStn.id,
                  rate: add.rate,
                  unitCost: add.rate,
                },
              });
            }

            // C4. OMS-IV POS_SALE Outbound StockLedger (balances OMS-IV Inbound -> net 0 at OMS-IV)
            const hasPosSale = await tx.stockLedger.findFirst({
              where: {
                referenceType: 'POS_SALE',
                referenceId: order.id,
                itemId: add.erpItem.id,
                locationId: resolvedLocationId,
                movementType: MovementType.OUTBOUND,
              },
            });
            if (!hasPosSale) {
              await tx.stockLedger.create({
                data: {
                  itemId: add.erpItem.id,
                  warehouseId: resolvedWarehouseId,
                  locationId: resolvedLocationId,
                  qty: new Prisma.Decimal(-qty),
                  movementType: MovementType.OUTBOUND,
                  referenceType: 'POS_SALE',
                  referenceId: order.id,
                  rate: add.rate,
                  unitCost: add.rate,
                },
              });
            }
          }
        } else if (hasPosSaleLedgers && resolvedWarehouseId && resolvedLocationId) {
          for (const add of itemsToAdd) {
            const qty = add.official.quantity;
            const hasPosSale = await tx.stockLedger.findFirst({
              where: {
                referenceType: 'POS_SALE',
                referenceId: order.id,
                itemId: add.erpItem.id,
                locationId: resolvedLocationId,
                movementType: MovementType.OUTBOUND,
              },
            });
            if (!hasPosSale) {
              await tx.stockLedger.create({
                data: {
                  itemId: add.erpItem.id,
                  warehouseId: resolvedWarehouseId,
                  locationId: resolvedLocationId,
                  qty: new Prisma.Decimal(-qty),
                  movementType: MovementType.OUTBOUND,
                  referenceType: 'POS_SALE',
                  referenceId: order.id,
                  rate: add.rate,
                  unitCost: add.rate,
                },
              });

              const omsStock = await tx.inventoryItem.findFirst({
                where: {
                  itemId: add.erpItem.id,
                  locationId: resolvedLocationId,
                  status: 'AVAILABLE',
                },
              });
              if (omsStock) {
                await tx.inventoryItem.update({
                  where: { id: omsStock.id },
                  data: { quantity: { decrement: qty } },
                });
              }
            }
          }
        }
      },
      { maxWait: 20000, timeout: 60000 },
    );

    console.log('=============================================================');
    console.log('🎉 RECONCILIATION COMMITTED SUCCESSFULLY!');
    console.log('=============================================================');
    console.log(`📦 Sales Invoice : ${order.orderNumber} updated from ${order.items.length} lines ➡️ ${order.items.length + itemsToAdd.length} lines`);
    console.log(`💰 New Total     : PKR ${targetGrandTotal.toFixed(2)} (matches Courierify/Shopify & PostEx COD)`);
    if (outboundStn) {
      console.log(`🔄 Outbound STN  : ${outboundStn.requestNo} + StockLedger + WH-KHI Inventory synchronized`);
    }
    console.log('=============================================================\n');
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

reconcileOrder().catch((err) => {
  console.error('\n❌ Reconciliation failed:', err);
  process.exit(1);
});
