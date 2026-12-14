/**
 * ============================================================================
 * IVAR ERP - ORDER #125324 (SI-OMSI26-03193) PRICING RECONCILIATION
 * ============================================================================
 * 
 * Context:
 * Order #125324 was placed on Shopify on 12-Oct-2026 for Customer Dhanraj Dhanu.
 * Actual Shopify Line Items & Prices:
 *   1. Ivar Black Suede Hudson Penny Loafers (42)       : Rs. 5,250 (15% off: Net 4,462.50)
 *   2. IVAR Black Pleated Gurkha Pants (40)             : Rs. 1,912 (15% off: Net 1,625.20)
 *   3. IVAR Olive Green Waffle Knit Henley (XL)         : Rs. 1,960 (15% off: Net 1,666.00)
 *   4. IVAR Black Contrast J/C Polo (XL)                : Rs. 1,530 (15% off: Net 1,300.50)
 *   Total Gross: Rs. 10,652 | 15% Discount: Rs. 1,598 | Grand Total: Rs. 9,054
 * 
 * What happened:
 * When imported into POS, Courierify line items lacked unit prices. In ERP, the 4 items'
 * regular tag prices summed to Rs. 14,500. The import logic proportionally scaled all items
 * down by 10,652 / 14,500 = 0.7346, resulting in Loafers being recorded at Net Rs. 3,278
 * (under-priced by Rs. 1,185) and Gurkha Pants recorded at Net Rs. 2,654 (over-priced by Rs. 1,029).
 * 
 * What this script does:
 * - Updates the 4 SalesOrderItem lines of SI-OMSI26-03193 with true Shopify prices.
 * - Preserves the exact same Grand Total (Rs. 9,054) and Discount (Rs. 1,354 WOST).
 * - Enables 100% accurate POS exchanges and returns.
 * 
 * Safety:
 * - 100% Read-Only DRY-RUN by default. Persists only with `--commit`.
 * - Atomic PostgreSQL Transaction (`prisma.$transaction`).
 * 
 * Usage:
 *   Dry-run (preview only) : bun scripts/reconcile_order_125324.ts
 *   Live commit            : bun scripts/reconcile_order_125324.ts --commit
 * ============================================================================
 */

import { PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as path from 'path';
import * as crypto from 'crypto';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const IS_COMMIT = process.argv.includes('--commit');
const TARGET_ORDER_NO = 'SI-OMSI26-03193';
const TARGET_REF_NO = '#125324';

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

async function getTenantPrisma(): Promise<{ prisma: PrismaClient; tenantName: string }> {
  const masterUrl = process.env.DATABASE_URL_MANAGEMENT;
  const masterKey = process.env.MASTER_ENCRYPTION_KEY;

  if (masterUrl && masterKey) {
    const masterPool = new Pool({ connectionString: masterUrl });
    const masterClient = new PrismaClient({
      adapter: new PrismaPg(masterPool) as any,
    });

    try {
      const tenant = await (masterClient as any).tenant.findFirst({
        where: {
          OR: [
            { name: { equals: 'ivar', mode: 'insensitive' } },
            { slug: { equals: 'ivar', mode: 'insensitive' } },
            { dbName: { contains: 'ivar', mode: 'insensitive' } },
          ],
        },
      });

      if (tenant) {
        const decryptedPass = decryptPassword(tenant.dbPassword, masterKey);
        const tenantUrl = `postgresql://${tenant.dbUser}:${encodeURIComponent(decryptedPass)}@${tenant.dbHost}:${tenant.dbPort}/${tenant.dbName}?schema=public`;
        const tenantPool = new Pool({ connectionString: tenantUrl });
        const tenantPrisma = new PrismaClient({
          adapter: new PrismaPg(tenantPool) as any,
        });
        await masterClient.$disconnect();
        return { prisma: tenantPrisma, tenantName: `${tenant.name} (${tenant.dbName})` };
      }
    } catch (e: any) {
      console.warn('Could not connect via Management DB, falling back to DATABASE_URL:', e.message);
    }
    await masterClient.$disconnect();
  }

  const fallbackUrl = process.env.DATABASE_URL!;
  const pool = new Pool({ connectionString: fallbackUrl });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) as any });
  return { prisma, tenantName: 'DATABASE_URL fallback' };
}

// True Shopify Line Items for #125324
// 15% discount applied across all 4 items
const TRUE_SHOPIFY_LINES = [
  {
    key: 'LOAFERS',
    skuMatch: 'IVSUHUDSNPNYLOF',
    title: 'Ivar Black Suede Hudson Penny Loafers',
    retailPrice: 5250,
    grossDiscount: 787.50, // 15%
    wost: 4449.15,         // 5250 / 1.18
    discountWost: 667.37,  // 787.50 / 1.18
    taxAmount: 680.72,     // (4449.15 - 667.37) * 0.18
    netTotal: 4462.50,     // 5250 - 787.50
  },
  {
    key: 'GURKHA',
    skuMatch: 'IVPLGUPNT',
    title: 'IVAR Black Pleated Gurkha Pants',
    retailPrice: 1912,
    grossDiscount: 286.80, // 15%
    wost: 1620.34,         // 1912 / 1.18
    discountWost: 243.05,  // 286.80 / 1.18
    taxAmount: 247.91,     // (1620.34 - 243.05) * 0.18
    netTotal: 1625.20,     // 1912 - 286.80
  },
  {
    key: 'HENLEY',
    skuMatch: 'IVWFKNFLSLVHNLY',
    title: 'IVAR Olive Green Waffle Knit Full Sleeve Henley',
    retailPrice: 1960,
    grossDiscount: 294.00, // 15%
    wost: 1661.02,         // 1960 / 1.18
    discountWost: 249.15,  // 294.00 / 1.18
    taxAmount: 254.13,     // (1661.02 - 249.15) * 0.18
    netTotal: 1666.00,     // 1960 - 294.00
  },
  {
    key: 'POLO',
    skuMatch: 'IVCNTRSTJCPO',
    title: 'IVAR Black Contrast J/C Polo',
    retailPrice: 1530,
    grossDiscount: 229.50, // 15%
    wost: 1296.61,         // 1530 / 1.18
    discountWost: 194.49,  // 229.50 / 1.18
    taxAmount: 198.38,     // (1296.61 - 194.49) * 0.18
    netTotal: 1300.50,     // 1530 - 229.50
  },
];

async function main() {
  console.log('='.repeat(65));
  console.log('🚀 IVAR ERP - ORDER #125324 PRICING RECONCILIATION');
  console.log('='.repeat(65));
  console.log(`🛡️  Mode : ${IS_COMMIT ? '🔥 LIVE COMMIT (Applying Changes to Database)' : '🛡️  DRY-RUN (100% Read-Only Preview)'}`);
  console.log('-'.repeat(65));

  const { prisma, tenantName } = await getTenantPrisma();
  console.log(`🔌 Connected Tenant : ${tenantName}\n`);

  try {
    // 1. Fetch Order
    const order = await prisma.salesOrder.findFirst({
      where: {
        OR: [
          { orderNumber: TARGET_ORDER_NO },
          { referenceNumber: TARGET_REF_NO },
          { referenceNumber: '125324' },
          { notes: { contains: '125324' } },
        ],
      },
      include: {
        customer: true,
        items: {
          include: {
            item: true,
          },
        },
      },
    });

    if (!order) {
      console.error(`❌ Order not found matching "${TARGET_ORDER_NO}" or "${TARGET_REF_NO}"`);
      process.exit(1);
    }

    console.log(`📄 Order Found : ${order.orderNumber} (Ref: ${order.referenceNumber})`);
    console.log(`👤 Customer    : ${order.customer?.name} (${order.customer?.contactNo || 'N/A'})`);
    console.log(`💰 Grand Total  : PKR ${Number(order.grandTotal).toLocaleString()} (${order.items.length} items recorded)`);
    console.log(`📊 Current Status: ${order.status} | Payment: ${order.paymentStatus}\n`);

    console.log('-'.repeat(65));
    console.log('🔍 LINE ITEMS BREAKDOWN & COMPARISON:');
    console.log('-'.repeat(65));

    const matchedPlans: Array<{
      orderItemId: string;
      sku: string;
      title: string;
      currentWost: number;
      currentNet: number;
      targetRetail: number;
      targetWost: number;
      targetDiscWost: number;
      targetTax: number;
      targetNet: number;
    }> = [];

    for (const item of order.items) {
      const sku = item.item?.sku || '';
      const desc = item.item?.description || '';

      const matchedPlan = TRUE_SHOPIFY_LINES.find(
        (p) => sku.toUpperCase().includes(p.skuMatch) || desc.toUpperCase().includes(p.skuMatch)
      );

      const curWost = Number(item.unitPrice);
      const curNet = Number(item.lineTotal);

      if (matchedPlan) {
        matchedPlans.push({
          orderItemId: item.id,
          sku,
          title: matchedPlan.title,
          currentWost: curWost,
          currentNet: curNet,
          targetRetail: matchedPlan.retailPrice,
          targetWost: matchedPlan.wost,
          targetDiscWost: matchedPlan.discountWost,
          targetTax: matchedPlan.taxAmount,
          targetNet: matchedPlan.netTotal,
        });

        console.log(`📦 [Item] ${matchedPlan.title}`);
        console.log(`   SKU           : ${sku}`);
        console.log(`   Current in DB : WOST: PKR ${curWost.toFixed(2)} | Net: PKR ${curNet.toFixed(2)}`);
        console.log(`   ➡️ Target True : Retail: PKR ${matchedPlan.retailPrice} | WOST: PKR ${matchedPlan.wost.toFixed(2)} | Net: PKR ${matchedPlan.netTotal.toFixed(2)}`);
        console.log(`   Discrepancy   : PKR ${(matchedPlan.netTotal - curNet) >= 0 ? '+' : ''}${(matchedPlan.netTotal - curNet).toFixed(2)}\n`);
      } else {
        console.warn(`⚠️ Unrecognized line item in order: SKU ${sku} (${desc})`);
      }
    }

    if (matchedPlans.length !== 4) {
      console.warn(`⚠️ Expected 4 matched lines, found ${matchedPlans.length}. Proceeding with caution.`);
    }

    // Totals calculation
    const totalTargetWost = matchedPlans.reduce((s, p) => s + p.targetWost, 0);
    const totalTargetDiscWost = matchedPlans.reduce((s, p) => s + p.targetDiscWost, 0);
    const totalTargetTax = matchedPlans.reduce((s, p) => s + p.targetTax, 0);
    const totalTargetNet = matchedPlans.reduce((s, p) => s + p.targetNet, 0);

    console.log('-'.repeat(65));
    console.log('💰 FINANCIAL SUMMARY COMPARISON:');
    console.log('-'.repeat(65));
    console.log(`   - Subtotal (WOST) : PKR ${Number(order.subtotal).toFixed(2)} ➡️ PKR ${totalTargetWost.toFixed(2)}`);
    console.log(`   - Discount (WOST) : PKR ${Number(order.discountAmount).toFixed(2)} ➡️ PKR ${totalTargetDiscWost.toFixed(2)}`);
    console.log(`   - Sales Tax (18%) : PKR ${Number(order.taxAmount).toFixed(2)} ➡️ PKR ${totalTargetTax.toFixed(2)}`);
    console.log(`   - Grand Total     : PKR ${Number(order.grandTotal).toFixed(2)} ➡️ PKR ${Math.round(totalTargetNet)}.00 (UNCHANGED)`);
    console.log('-'.repeat(65));

    if (!IS_COMMIT) {
      console.log('\n🛡️  DRY-RUN COMPLETE. No database changes were applied.');
      console.log('👉 To apply these corrections to the database, run:');
      console.log('   bun scripts/reconcile_order_125324.ts --commit\n');
      return;
    }

    // Live Commit
    console.log('\n🔥 COMMITTING CHANGES IN ATOMIC TRANSACTION...');

    await prisma.$transaction(async (tx) => {
      // 1. Update each SalesOrderItem line
      for (const plan of matchedPlans) {
        await tx.salesOrderItem.update({
          where: { id: plan.orderItemId },
          data: {
            unitPrice: new Prisma.Decimal(plan.targetWost),
            discountPercent: new Prisma.Decimal(15),
            discountAmount: new Prisma.Decimal(plan.targetDiscWost),
            taxPercent: new Prisma.Decimal(18),
            taxAmount: new Prisma.Decimal(plan.targetTax),
            lineTotal: new Prisma.Decimal(plan.targetNet),
          },
        });
      }

      // 2. Update SalesOrder header financials
      const updatedNotes = order.notes && !order.notes.includes('[RECONCILED')
        ? `${order.notes} | [RECONCILED 23-NOV-2026] Line item prices reconciled with true Shopify purchase prices (Loafers: Rs. 5,250, Pants: Rs. 1,912, Henley: Rs. 1,960, Polo: Rs. 1,530 with 15% discount).`
        : order.notes;

      await tx.salesOrder.update({
        where: { id: order.id },
        data: {
          subtotal: new Prisma.Decimal(Math.round(totalTargetWost * 100) / 100),
          discountAmount: new Prisma.Decimal(Math.round(totalTargetDiscWost * 100) / 100),
          taxAmount: new Prisma.Decimal(Math.round(totalTargetTax * 100) / 100),
          grandTotal: new Prisma.Decimal(9054),
          notes: updatedNotes,
        },
      });
    });

    console.log('✅ TRANSACTION COMMITTED SUCCESSFULLY!');
    console.log('🎉 Order #125324 line item prices are now 100% aligned with Shopify.');
    console.log('   When customer exchanges/returns any item on POS, the correct refund/exchange credit will be issued.');

  } catch (err: any) {
    console.error('❌ Error during reconciliation:', err.message);
  } finally {
    await prisma.$disconnect();
  }
}

main();

