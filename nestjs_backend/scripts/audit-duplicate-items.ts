/**
 * 100% READ-ONLY audit script for Item uniqueness:
 * 1. Duplicate Barcodes (trimmed, case-insensitive)
 * 2. Duplicate (Description / Item Name, Size, Color) combinations (trimmed, case-insensitive)
 *
 * Usage:
 *   bun scripts/audit-duplicate-items.ts
 *   bun scripts/audit-duplicate-items.ts --csv
 *   bun scripts/audit-duplicate-items.ts --csv --out=./duplicate-items-audit.csv
 */

import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { PrismaClient as ManagementClient } from '@prisma/management-client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool, PoolClient } from 'pg';
import * as crypto from 'crypto';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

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

interface CliOptions {
  csv: boolean;
  outPath: string;
}

function parseCliArgs(): CliOptions {
  const args = process.argv.slice(2);
  let csv = false;
  let outPath = path.resolve(process.cwd(), 'duplicate-items-audit.csv');

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--csv') {
      csv = true;
    } else if (arg.startsWith('--out=')) {
      csv = true;
      outPath = path.resolve(process.cwd(), arg.slice('--out='.length));
    } else if (arg === '--out' && args[i + 1]) {
      csv = true;
      outPath = path.resolve(process.cwd(), args[i + 1]);
      i++;
    }
  }

  return { csv, outPath };
}

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

interface ItemDetailRow {
  id: string;
  item_id: string;
  sku: string | null;
  bar_code: string | null;
  description: string | null;
  size_name: string | null;
  color_name: string | null;
  brand_name: string | null;
  category_name: string | null;
  item_type: string | null;
  unit_price: number | null;
  unit_cost: number | null;
  is_active: boolean;
  status: string | null;
  created_at: Date;
  updated_at: Date;
}

interface ItemUsageInfo {
  stockQty: number;
  totalReferences: number;
  breakdown: string;
}

async function collectItemUsage(
  client: PoolClient,
  itemUuids: string[],
): Promise<Map<string, ItemUsageInfo>> {
  const usageMap = new Map<string, ItemUsageInfo>();
  for (const id of itemUuids) {
    usageMap.set(id, { stockQty: 0, totalReferences: 0, breakdown: '' });
  }
  if (itemUuids.length === 0) return usageMap;

  const perItemCounts = new Map<string, Map<string, number>>();
  for (const id of itemUuids) {
    perItemCounts.set(id, new Map());
  }

  // 1. Discover all single-column FKs referencing "Item"(id) in public schema
  const fkRes = await client.query<{
    table_name: string;
    column_name: string;
  }>(`
    SELECT
      cl.relname AS table_name,
      att.attname AS column_name
    FROM pg_constraint con
    JOIN pg_class cl ON cl.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = cl.relnamespace
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
    WHERE con.contype = 'f'
      AND con.confrelid = '"Item"'::regclass
      AND nsp.nspname = 'public'
      AND array_length(con.conkey, 1) = 1
    ORDER BY cl.relname, att.attname;
  `);

  const refTargets: Array<{ table: string; column: string }> = fkRes.rows.map(
    (r) => ({ table: r.table_name, column: r.column_name }),
  );

  // 2. Also include non-FK inventory tables referencing Item.id via "itemId"
  const extraTables = ['InventoryItem', 'StockReserve'];
  for (const tableName of extraTables) {
    const regCheck = await client.query<{ exists: string | null }>(
      `SELECT to_regclass($1)::text AS exists`,
      [`public.${quoteIdent(tableName)}`],
    );
    if (
      regCheck.rows[0]?.exists &&
      !refTargets.some((t) => t.table === tableName && t.column === 'itemId')
    ) {
      refTargets.push({ table: tableName, column: 'itemId' });
    }
  }

  for (const { table, column } of refTargets) {
    const countRes = await client.query<{ item_uuid: string; cnt: number }>(
      `SELECT ${quoteIdent(column)} AS item_uuid, COUNT(*)::int AS cnt
       FROM ${quoteIdent(table)}
       WHERE ${quoteIdent(column)} = ANY($1::text[])
       GROUP BY ${quoteIdent(column)}`,
      [itemUuids],
    );
    for (const row of countRes.rows) {
      const counts = perItemCounts.get(row.item_uuid);
      if (counts && row.cnt > 0) {
        counts.set(table, (counts.get(table) || 0) + row.cnt);
      }
    }
  }

  // 3. Sum available/total quantity from InventoryItem if table exists
  const invCheck = await client.query<{ exists: string | null }>(
    `SELECT to_regclass('public."InventoryItem"')::text AS exists`,
  );
  if (invCheck.rows[0]?.exists) {
    const stockRes = await client.query<{ item_uuid: string; qty: string }>(
      `SELECT "itemId" AS item_uuid, COALESCE(SUM(quantity), 0)::text AS qty
       FROM "InventoryItem"
       WHERE "itemId" = ANY($1::text[])
       GROUP BY "itemId"`,
      [itemUuids],
    );
    for (const row of stockRes.rows) {
      const info = usageMap.get(row.item_uuid);
      if (info) {
        info.stockQty = Number(row.qty) || 0;
      }
    }
  }

  for (const [id, counts] of perItemCounts.entries()) {
    const info = usageMap.get(id)!;
    let total = 0;
    const parts: string[] = [];
    for (const [table, cnt] of Array.from(counts.entries()).sort(
      (a, b) => b[1] - a[1],
    )) {
      total += cnt;
      parts.push(`${table}:${cnt}`);
    }
    info.totalReferences = total;
    info.breakdown = parts.length > 0 ? parts.join('; ') : 'None';
  }

  return usageMap;
}

interface DuplicateGroupInput {
  conflictType: 'DUPLICATE_BARCODE' | 'DUPLICATE_VARIANT';
  groupNo: number;
  groupSize: number;
  groupKey: string;
  uuids: string[];
}

async function writeDuplicatesCsv(
  client: PoolClient,
  groups: DuplicateGroupInput[],
  outPath: string,
): Promise<{ rowCount: number; resolvedPath: string }> {
  const allUuids = Array.from(new Set(groups.flatMap((g) => g.uuids)));
  const itemMap = new Map<string, ItemDetailRow>();

  if (allUuids.length > 0) {
    const itemsRes = await client.query<ItemDetailRow>(
      `
      SELECT
        i.id,
        i."itemId" AS item_id,
        i.sku,
        i."barCode" AS bar_code,
        i.description,
        COALESCE(s.name, 'None') AS size_name,
        COALESCE(c.name, 'None') AS color_name,
        COALESCE(b.name, '') AS brand_name,
        COALESCE(cat.name, '') AS category_name,
        i.item_type,
        i."unitPrice" AS unit_price,
        i.unit_cost,
        i."isActive" AS is_active,
        i.status,
        i."createdAt" AS created_at,
        i."updatedAt" AS updated_at
      FROM "Item" i
      LEFT JOIN "Size" s ON s.id = i."sizeId"
      LEFT JOIN "Color" c ON c.id = i."colorId"
      LEFT JOIN "Brand" b ON b.id = i."brandId"
      LEFT JOIN "Category" cat ON cat.id = i."categoryId"
      WHERE i.id = ANY($1::text[])
      `,
      [allUuids],
    );
    for (const row of itemsRes.rows) {
      itemMap.set(row.id, row);
    }
  }

  const usageMap = await collectItemUsage(client, allUuids);

  const headers = [
    'Conflict Type',
    'Group No',
    'Group Size',
    'Group Key',
    'Item ID',
    'SKU',
    'Barcode',
    'Description',
    'Size',
    'Color',
    'Brand',
    'Category',
    'Item Type',
    'Unit Price',
    'Unit Cost',
    'Is Active',
    'Status',
    'Total Stock Qty',
    'Total References',
    'Usage Breakdown',
    'Created At',
    'Updated At',
    'Suggested Action',
    'Client Decision',
  ];

  const lines: string[] = [headers.map(escapeCsvCell).join(',')];
  let rowCount = 0;

  for (const group of groups) {
    const items = group.uuids
      .map((uuid) => itemMap.get(uuid))
      .filter((item): item is ItemDetailRow => Boolean(item));

    // Sort so primary/in-use/barcoded/oldest items appear first inside each group
    items.sort((a, b) => {
      const ua = usageMap.get(a.id)!;
      const ub = usageMap.get(b.id)!;
      const aInUse = ua.totalReferences > 0 || ua.stockQty !== 0 ? 1 : 0;
      const bInUse = ub.totalReferences > 0 || ub.stockQty !== 0 ? 1 : 0;
      if (aInUse !== bInUse) return bInUse - aInUse;
      if (ua.totalReferences !== ub.totalReferences) {
        return ub.totalReferences - ua.totalReferences;
      }
      const aHasBc = (a.bar_code || '').trim() ? 1 : 0;
      const bHasBc = (b.bar_code || '').trim() ? 1 : 0;
      if (aHasBc !== bHasBc) return bHasBc - aHasBc;
      if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
      const aTime = new Date(a.created_at).getTime();
      const bTime = new Date(b.created_at).getTime();
      if (aTime !== bTime) return aTime - bTime;
      return a.item_id.localeCompare(b.item_id);
    });

    const distinctNonEmptyBarcodes = new Set(
      items
        .map((i) => (i.bar_code || '').trim().toLowerCase())
        .filter(Boolean),
    );
    const hasMultipleDistinctBarcodes = distinctNonEmptyBarcodes.size > 1;

    items.forEach((item, idx) => {
      const usage = usageMap.get(item.id)!;
      const inUse = usage.totalReferences > 0 || usage.stockQty !== 0;
      const hasBarcode = Boolean((item.bar_code || '').trim());

      let suggestedAction: string;
      if (group.conflictType === 'DUPLICATE_BARCODE') {
        suggestedAction =
          idx === 0
            ? 'Keep (Primary)'
            : inUse
              ? 'Merge / Change Barcode (In use)'
              : 'Delete or Change Barcode (0 usage)';
      } else if (hasMultipleDistinctBarcodes && hasBarcode) {
        suggestedAction = inUse
          ? 'Review (Distinct barcode + in use — rename if separate product, or merge)'
          : 'Review (Distinct barcode, 0 usage — rename if separate product, or delete)';
      } else if (idx === 0) {
        suggestedAction = inUse
          ? 'Keep (Primary — in use)'
          : 'Keep (Primary — oldest/barcoded)';
      } else {
        suggestedAction = inUse
          ? 'Merge into Primary (Duplicate also has stock/transactions)'
          : 'Safe to Delete/Deactivate (Duplicate, 0 stock, 0 usage)';
      }

      const row = [
        group.conflictType,
        group.groupNo,
        group.groupSize,
        group.groupKey,
        item.item_id,
        item.sku ?? '',
        item.bar_code ?? '',
        item.description ?? '',
        item.size_name ?? 'None',
        item.color_name ?? 'None',
        item.brand_name ?? '',
        item.category_name ?? '',
        item.item_type ?? '',
        item.unit_price ?? '',
        item.unit_cost ?? '',
        item.is_active ? 'true' : 'false',
        item.status ?? '',
        usage.stockQty,
        usage.totalReferences,
        usage.breakdown,
        new Date(item.created_at).toISOString(),
        new Date(item.updated_at).toISOString(),
        suggestedAction,
        '',
      ];
      lines.push(row.map(escapeCsvCell).join(','));
      rowCount++;
    });
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, '\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
  return { rowCount, resolvedPath: outPath };
}

async function auditDuplicateItems() {
  const cli = parseCliArgs();
  const { pool, label } = await getTenantPool();
  const client = await pool.connect();

  try {
    console.log(`\n=== READ-ONLY ITEM UNIQUENESS AUDIT (${label}) ===\n`);

    // 1. Duplicate Barcodes (trimmed, case-insensitive)
    const dupBarcodesRes = await client.query(`
      SELECT
        LOWER(TRIM("barCode")) AS normalized_barcode,
        COUNT(*) AS cnt,
        ARRAY_AGG(id ORDER BY "updatedAt" DESC, id DESC) AS uuids,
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
        ARRAY_AGG(i.id ORDER BY i."updatedAt" DESC, i.id DESC) AS uuids,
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

    if (cli.csv) {
      const groups: DuplicateGroupInput[] = [
        ...dupBarcodesRes.rows.map((row, i) => ({
          conflictType: 'DUPLICATE_BARCODE' as const,
          groupNo: i + 1,
          groupSize: Number(row.cnt),
          groupKey: row.normalized_barcode,
          uuids: row.uuids as string[],
        })),
        ...dupVariantsRes.rows.map((row, i) => ({
          conflictType: 'DUPLICATE_VARIANT' as const,
          groupNo: i + 1,
          groupSize: Number(row.cnt),
          groupKey: `${row.normalized_desc} | Size=${row.size_name} | Color=${row.color_name}`,
          uuids: row.uuids as string[],
        })),
      ];

      const { rowCount, resolvedPath } = await writeDuplicatesCsv(
        client,
        groups,
        cli.outPath,
      );
      console.log(
        `\nCSV exported (${rowCount} item rows across ${groups.length} groups): ${resolvedPath}`,
      );
    } else {
      console.log(
        '\nTip: Run with --csv to export all duplicate groups with stock & usage details.',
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
