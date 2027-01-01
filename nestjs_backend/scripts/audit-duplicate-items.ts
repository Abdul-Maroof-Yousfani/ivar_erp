/**
 * 100% READ-ONLY audit script for Item uniqueness:
 * 1. Duplicate Barcodes (trimmed, case-insensitive)
 * 2. Duplicate (Description / Item Name, Size, Color) combinations (trimmed, case-insensitive)
 *
 * Usage:
 *   bun scripts/audit-duplicate-items.ts
 */

import 'dotenv/config';
import { PrismaClient as ManagementClient } from '@prisma/management-client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as crypto from 'crypto';

function decrypt(encryptedText: string, masterKeyString: string): string {
  const masterKey = Buffer.from(masterKeyString.slice(0, 32), 'utf-8');
  const [ivHex, authTagHex, encrypted] = encryptedText.split(':');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    masterKey,
    Buffer.from(ivHex, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  return decipher.update(encrypted, 'hex', 'utf8') + decipher.final('utf8');
}

async function getTenantPool(): Promise<{ pool: Pool; label: string }> {
  const directUrl = process.env.DATABASE_URL;
  if (directUrl) {
    const testPool = new Pool({ connectionString: directUrl });
    try {
      const check = await testPool.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'Item'
        );
      `);
      if (check.rows[0]?.exists) {
        return { pool: testPool, label: 'Direct DATABASE_URL' };
      }
    } catch {
      // fall through to management DB resolution
    }
    await testPool.end();
  }

  const managementUrl =
    process.env.DATABASE_URL_MANAGEMENT || process.env.DATABASE_URL;
  const masterKey = process.env.MASTER_ENCRYPTION_KEY;
  if (!managementUrl || !masterKey) {
    throw new Error(
      'Missing DATABASE_URL_MANAGEMENT / MASTER_ENCRYPTION_KEY to resolve tenant DB',
    );
  }

  const mPool = new Pool({ connectionString: managementUrl });
  const mClient = new ManagementClient({ adapter: new PrismaPg(mPool) } as any);
  await mClient.$connect();
  const company = await mClient.company.findFirst({
    where: { status: 'active' },
    orderBy: { createdAt: 'desc' },
  });
  if (!company) {
    await mClient.$disconnect();
    await mPool.end();
    throw new Error('No active company found in management DB');
  }

  const decPassword = decrypt(company.dbPassword!, masterKey);
  const encUser = encodeURIComponent(company.dbUser || '');
  const encPassword = encodeURIComponent(decPassword);
  const connectionString = `postgresql://${encUser}:${encPassword}@${company.dbHost || 'localhost'}:${company.dbPort || 5432}/${company.dbName}?schema=public`;
  await mClient.$disconnect();
  await mPool.end();

  return {
    pool: new Pool({ connectionString }),
    label: `${company.name} (${company.dbName})`,
  };
}

async function auditDuplicateItems() {
  const { pool, label } = await getTenantPool();
  const client = await pool.connect();

  try {
    console.log(`\n=== READ-ONLY ITEM UNIQUENESS AUDIT (${label}) ===\n`);

    // 1. Duplicate Barcodes (trimmed, case-insensitive)
    const dupBarcodesRes = await client.query(`
      SELECT
        LOWER(TRIM("barCode")) AS normalized_barcode,
        COUNT(*) AS cnt,
        ARRAY_AGG("itemId" ORDER BY "updatedAt" DESC, id DESC) AS item_ids,
        ARRAY_AGG("barCode" ORDER BY "updatedAt" DESC, id DESC) AS raw_barcodes,
        ARRAY_AGG(COALESCE(description, '') ORDER BY "updatedAt" DESC, id DESC) AS descriptions
      FROM "Item"
      WHERE "barCode" IS NOT NULL AND TRIM("barCode") != ''
      GROUP BY LOWER(TRIM("barCode"))
      HAVING COUNT(*) > 1
      ORDER BY cnt DESC, normalized_barcode ASC;
    `);

    console.log(
      `[1] Duplicate Barcode groups (trimmed, case-insensitive): ${dupBarcodesRes.rows.length}`,
    );
    for (const row of dupBarcodesRes.rows.slice(0, 25)) {
      console.log(
        `  - Barcode "${row.normalized_barcode}" (${row.cnt}x): itemIds=${JSON.stringify(row.item_ids)} raw=${JSON.stringify(row.raw_barcodes)}`,
      );
    }
    if (dupBarcodesRes.rows.length > 25) {
      console.log(
        `  ... and ${dupBarcodesRes.rows.length - 25} more duplicate barcode groups.`,
      );
    }

    // 2. Duplicate (Description / Item Name, Size, Color)
    const dupVariantsRes = await client.query(`
      SELECT
        LOWER(TRIM(i.description)) AS normalized_desc,
        COALESCE(s.name, 'None') AS size_name,
        COALESCE(c.name, 'None') AS color_name,
        COUNT(*) AS cnt,
        ARRAY_AGG(i."itemId" ORDER BY i."updatedAt" DESC, i.id DESC) AS item_ids,
        ARRAY_AGG(COALESCE(i."barCode", '') ORDER BY i."updatedAt" DESC, i.id DESC) AS barcodes,
        ARRAY_AGG(i.sku ORDER BY i."updatedAt" DESC, i.id DESC) AS skus
      FROM "Item" i
      LEFT JOIN "Size" s ON s.id = i."sizeId"
      LEFT JOIN "Color" c ON c.id = i."colorId"
      WHERE i.description IS NOT NULL AND TRIM(i.description) != ''
      GROUP BY LOWER(TRIM(i.description)), i."sizeId", i."colorId", s.name, c.name
      HAVING COUNT(*) > 1
      ORDER BY cnt DESC, normalized_desc ASC;
    `);

    console.log(
      `\n[2] Duplicate (Description + Size + Color) groups: ${dupVariantsRes.rows.length}`,
    );
    for (const row of dupVariantsRes.rows.slice(0, 25)) {
      console.log(
        `  - "${row.normalized_desc}" | Size=${row.size_name} | Color=${row.color_name} (${row.cnt}x): itemIds=${JSON.stringify(row.item_ids)} barcodes=${JSON.stringify(row.barcodes)} skus=${JSON.stringify(row.skus)}`,
      );
    }
    if (dupVariantsRes.rows.length > 25) {
      console.log(
        `  ... and ${dupVariantsRes.rows.length - 25} more duplicate variant groups.`,
      );
    }

    console.log('\nAudit complete (no database changes made).\n');
  } finally {
    client.release();
    await pool.end();
  }
}

auditDuplicateItems().catch((err) => {
  console.error('Audit failed:', err);
  process.exit(1);
});
