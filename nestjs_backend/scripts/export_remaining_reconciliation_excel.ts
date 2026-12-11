/**
 * ============================================================================
 * IVAR ERP - EXPORT REMAINING RECONCILIATION ORDERS TO EXCEL FOR HOD ERP
 * ============================================================================
 *
 * Reads the reconciliation audit CSV (or a custom CSV via --csv=...) and
 * generates a professionally formatted, multi-sheet Excel workbook (.xlsx)
 * containing all remaining (SKIPPED_*) orders that need HOD / ERP Team review:
 *
 *   Sheet 1: Summary               - Category counts, financial impact & HOD checklist
 *   Sheet 2: 1. Unmapped Barcodes  - Missing/mismatched barcodes (e.g. 102894-102898)
 *   Sheet 3: 2. Return STN Orders  - Orders with Auto-Return STNs (delivered vs returned)
 *   Sheet 4: 3. POS Return & Claim - Orders with existing POS returns/claims
 *   Sheet 5: All Remaining Orders  - Combined flat table for easy filtering
 *
 * Usage:
 *   bun scripts/export_remaining_reconciliation_excel.ts
 *   bun scripts/export_remaining_reconciliation_excel.ts --csv=reports/reconcile_mismatches_2026-11-09_to_2026-12-04.csv
 *   bun scripts/export_remaining_reconciliation_excel.ts --csv=... --out=reports/hod_remaining.xlsx
 * ============================================================================
 */

import * as fs from 'fs';
import * as path from 'path';
import { parse } from 'csv-parse/sync';
import * as ExcelJS from 'exceljs';

const CSV_ARG = process.argv.find((a) => a.startsWith('--csv='));
const OUT_ARG = process.argv.find((a) => a.startsWith('--out='));

const DEFAULT_CSV = path.resolve(
  __dirname,
  '../reports/reconcile_mismatches_2026-11-09_to_2026-12-04.csv',
);
const DEFAULT_OUT = path.resolve(
  __dirname,
  '../reports/remaining_orders_for_hod_erp_2026-11-09_to_2026-12-04.xlsx',
);

const CSV_PATH = CSV_ARG ? path.resolve(process.cwd(), CSV_ARG.split('=')[1].trim()) : DEFAULT_CSV;
const OUT_PATH = OUT_ARG ? path.resolve(process.cwd(), OUT_ARG.split('=')[1].trim()) : DEFAULT_OUT;

interface CsvRow {
  Order_Number: string;
  Reference_Number: string;
  Order_Date_PKT: string;
  Status: string;
  Payment_Status: string;
  Mismatch_Type: string;
  Action_Status: string;
  ERP_Qty: string;
  Courierify_Qty: string;
  ERP_Total: string;
  Target_Total: string;
  Courierify_API_Total: string;
  Added_Items: string;
  Removed_Items: string;
  Outbound_STN: string;
  Notes: string;
}

function toNum(v: any): number | null {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function parseUnmappedDetails(notes: string): {
  barcode: string;
  sku: string;
  title: string;
  suggestion: string;
} {
  const bc = notes.match(/barcode="([^"]*)"/i)?.[1] || '';
  const sku = notes.match(/sku="([^"]*)"/i)?.[1] || '';
  const title = notes.match(/title="([^"]*)"/i)?.[1] || '';

  let suggestion = 'Verify & create/map barcode in ERP Item Master';
  const sizeNum = sku.match(/-(\d{2})$/)?.[1];
  const relaxedMap: Record<string, string> = {
    '102894': '102889 (IVREFTDE BLACK 30) or 105598 (IVSTRFTDEJE BLACK 30)',
    '102895': '102890 (IVREFTDE BLACK 32) or 105599 (IVSTRFTDEJE BLACK 32)',
    '102896': '102891 (IVREFTDE BLACK 34) or 105600 (IVSTRFTDEJE BLACK 34)',
    '102897': '102892 (IVREFTDE BLACK 36) or 105601 (IVSTRFTDEJE BLACK 36)',
    '102898': '102893 (IVREFTDE BLACK 38) or 105602 (IVSTRFTDEJE BLACK 38)',
    '104824': '104538 (IVPLGUPNT MALAYSIA 38)',
  };
  if (relaxedMap[bc]) {
    suggestion = `Confirm ERP item: ${relaxedMap[bc]} (or add barcode ${bc} to ERP)`;
  } else if (bc === 'N/A' || !bc) {
    suggestion = `Missing barcode & SKU on Shopify/Courierify for "${title || 'Item'}". Update on Shopify/Courierify & ERP.${sizeNum ? ` (Size ${sizeNum})` : ''}`;
  }

  return { barcode: bc, sku, title, suggestion };
}

function extractReturnStn(notes: string): string {
  return notes.match(/ReturnSTN=(TR-\d+)/i)?.[1] || '';
}

function styleHeaderRow(row: ExcelJS.Row, fillHex = '1E293B') {
  row.height = 26;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10, name: 'Calibri' };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillHex } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });
}

function styleDataRow(row: ExcelJS.Row, zebra: boolean, statusFillHex?: string) {
  row.height = 22;
  row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    cell.font = { size: 10, name: 'Calibri', color: { argb: 'FF0F172A' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: zebra ? 'FFF8FAFC' : 'FFFFFFFF' },
    };
    cell.alignment = { vertical: 'middle', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    };
    if (statusFillHex && colNumber === 4) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusFillHex } };
      cell.font = { bold: true, size: 10, name: 'Calibri' };
    }
  });
}

function autoFitColumns(ws: ExcelJS.Worksheet, maxWidth = 44) {
  ws.columns.forEach((col) => {
    let maxLen = 12;
    col.eachCell?.({ includeEmpty: false }, (cell) => {
      const val = cell.value ? String(cell.value) : '';
      const firstLineLen = val.split('\n')[0].length;
      if (firstLineLen + 3 > maxLen) maxLen = firstLineLen + 3;
    });
    col.width = Math.min(maxLen, maxWidth);
  });
}

async function run() {
  if (!fs.existsSync(CSV_PATH)) {
    throw new Error(`CSV file not found: ${CSV_PATH}`);
  }

  const raw = fs.readFileSync(CSV_PATH, 'utf-8');
  const allRows: CsvRow[] = parse(raw, { columns: true, skip_empty_lines: true });

  // Only remaining (skipped) orders that were NOT committed
  const remaining = allRows.filter((r) => r.Action_Status.startsWith('SKIPPED_'));

  const unmapped = remaining.filter((r) => r.Action_Status === 'SKIPPED_UNMAPPED_BARCODE');
  const returnStn = remaining
    .filter((r) => r.Action_Status === 'SKIPPED_HAS_RETURN_STN')
    .sort((a, b) => a.Status.localeCompare(b.Status)); // delivered before returned
  const posReturn = remaining.filter((r) => r.Action_Status === 'SKIPPED_HAS_POS_RETURN_OR_CLAIM');
  const otherSkipped = remaining.filter(
    (r) =>
      r.Action_Status !== 'SKIPPED_UNMAPPED_BARCODE' &&
      r.Action_Status !== 'SKIPPED_HAS_RETURN_STN' &&
      r.Action_Status !== 'SKIPPED_HAS_POS_RETURN_OR_CLAIM',
  );

  const wb = new ExcelJS.Workbook();
  wb.creator = 'IVAR ERP Reconciliation Tool';
  wb.created = new Date();

  // =========================================================================
  // SHEET 1: SUMMARY
  // =========================================================================
  const wsSummary = wb.addWorksheet('Summary');
  wsSummary.views = [{ showGridLines: true }];

  wsSummary.mergeCells('A1:F1');
  const titleCell = wsSummary.getCell('A1');
  titleCell.value = 'IVAR ERP - Remaining Courierify Reconciliation Orders (09 Nov - 04 Dec 2026)';
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' }, name: 'Calibri' };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  wsSummary.getRow(1).height = 32;

  wsSummary.mergeCells('A2:F2');
  const subCell = wsSummary.getCell('A2');
  subCell.value =
    'Note: 41 clean mismatched orders (40 Type-1 + 1 Type-3) have already been reconciled & committed. The 58 orders below were skipped by safety guards and require HOD / ERP Team review.';
  subCell.font = { italic: true, size: 10, color: { argb: 'FF334155' }, name: 'Calibri' };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  subCell.alignment = { vertical: 'middle', indent: 1 };
  wsSummary.getRow(2).height = 22;

  wsSummary.addRow([]);
  const sumHeader = wsSummary.addRow([
    '#',
    'Remaining Category',
    'Order Count',
    'ERP Total (PKR)',
    'Courierify API Total (PKR)',
    'Action Required by HOD / ERP Team',
  ]);
  styleHeaderRow(sumHeader, '1E3A8A');

  const sumBy = (arr: CsvRow[], field: 'ERP_Total' | 'Courierify_API_Total') =>
    arr.reduce((s, r) => s + (toNum(r[field]) || 0), 0);

  const deliveredRet = returnStn.filter((r) => r.Status.toLowerCase() === 'delivered');
  const returnedRet = returnStn.filter((r) => r.Status.toLowerCase() !== 'delivered');

  const summaryData = [
    [
      1,
      'Unmapped Barcodes (34 Denim + 1 Gurkha + 1 Scuba)',
      unmapped.length,
      sumBy(unmapped, 'ERP_Total'),
      sumBy(unmapped, 'Courierify_API_Total'),
      'Confirm/add ERP Item barcodes (102894-102898 for IVAR Black Straight Fit Denim, 104824 vs 104538 for Malaysia Gurkha 38, and Scuba Jacket #136309). Once mapped, script can auto-reconcile all 35-36.',
    ],
    [
      2,
      'Delivered Orders with Return STN (Auto-Return Conflict)',
      deliveredRet.length,
      sumBy(deliveredRet, 'ERP_Total'),
      sumBy(deliveredRet, 'Courierify_API_Total'),
      'First tracking cancelled (creating Return STN) then re-booked & delivered. Review Return STN vs delivered items & adjust WH-KHI stock (same workflow as #132473).',
    ],
    [
      3,
      'Returned Orders with Return STN',
      returnedRet.length,
      sumBy(returnedRet, 'ERP_Total'),
      sumBy(returnedRet, 'Courierify_API_Total'),
      'Order returned to warehouse. Confirm physical items received in Return STN vs Courierify/Shopify order lines.',
    ],
    [
      4,
      'Orders with Existing POS Return / Claim',
      posReturn.length,
      sumBy(posReturn, 'ERP_Total'),
      sumBy(posReturn, 'Courierify_API_Total'),
      'POS return/refund/claim already processed in ERP. Check individually so return/refund vouchers are not disturbed.',
    ],
  ];

  if (otherSkipped.length > 0) {
    summaryData.push([
      5,
      'Other Skipped Orders',
      otherSkipped.length,
      sumBy(otherSkipped, 'ERP_Total'),
      sumBy(otherSkipped, 'Courierify_API_Total'),
      'Review notes in All Remaining Orders tab.',
    ]);
  }

  summaryData.forEach((d, idx) => {
    const r = wsSummary.addRow(d);
    styleDataRow(r, idx % 2 === 1);
    r.height = 36;
    r.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    r.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };
    r.getCell(3).font = { bold: true, size: 11, name: 'Calibri' };
    r.getCell(4).numFmt = '#,##0.00';
    r.getCell(5).numFmt = '#,##0.00';
  });

  const totalRow = wsSummary.addRow([
    '',
    'TOTAL REMAINING',
    remaining.length,
    sumBy(remaining, 'ERP_Total'),
    sumBy(remaining, 'Courierify_API_Total'),
    'Fill "HOD Action / Decision" column in tabs 1, 2, and 3 and return sheet.',
  ]);
  totalRow.height = 26;
  totalRow.eachCell((cell) => {
    cell.font = { bold: true, size: 11, name: 'Calibri', color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF1E3A8A' } },
      bottom: { style: 'medium', color: { argb: 'FF1E3A8A' } },
      left: { style: 'thin', color: { argb: 'FF93C5FD' } },
      right: { style: 'thin', color: { argb: 'FF93C5FD' } },
    };
  });
  totalRow.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };
  totalRow.getCell(4).numFmt = '#,##0.00';
  totalRow.getCell(5).numFmt = '#,##0.00';

  // Barcode quick-reference box on Summary sheet
  wsSummary.addRow([]);
  const refTitle = wsSummary.addRow(['UNMAPPED BARCODES BREAKDOWN (36 Orders)']);
  wsSummary.mergeCells(`A${refTitle.number}:F${refTitle.number}`);
  refTitle.getCell(1).font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' }, name: 'Calibri' };
  refTitle.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7C2D12' } };
  refTitle.height = 24;

  const refHdr = wsSummary.addRow([
    'Barcode',
    'Shopify SKU',
    'Order Count',
    'Product Title',
    'ERP Catalog Finding',
    'HOD Confirmation Needed',
  ]);
  styleHeaderRow(refHdr, '9A3412');

  const bcGroups = new Map<string, { sku: string; title: string; count: number; suggestion: string }>();
  for (const u of unmapped) {
    const info = parseUnmappedDetails(u.Notes);
    const k = `${info.barcode}||${info.sku}||${info.title}`;
    const cur = bcGroups.get(k);
    if (cur) cur.count++;
    else bcGroups.set(k, { sku: info.sku, title: info.title, count: 1, suggestion: info.suggestion });
  }
  let gIdx = 0;
  for (const [k, g] of Array.from(bcGroups.entries()).sort((a, b) => b[1].count - a[1].count)) {
    const bc = k.split('||')[0];
    const row = wsSummary.addRow([bc, g.sku, g.count, g.title, g.suggestion, '']);
    styleDataRow(row, gIdx % 2 === 1);
    row.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF9C3' } };
    gIdx++;
  }

  wsSummary.getColumn(1).width = 14;
  wsSummary.getColumn(2).width = 42;
  wsSummary.getColumn(3).width = 14;
  wsSummary.getColumn(4).width = 28;
  wsSummary.getColumn(5).width = 36;
  wsSummary.getColumn(6).width = 62;

  // =========================================================================
  // SHEET 2: UNMAPPED BARCODES (36)
  // =========================================================================
  const wsUnmapped = wb.addWorksheet('1. Unmapped Barcodes');
  wsUnmapped.views = [{ state: 'frozen', ySplit: 1 }];
  const hUnmapped = wsUnmapped.addRow([
    'Invoice #',
    'Shopify Order #',
    'Order Date (PKT)',
    'ERP Status',
    'Payment Status',
    'ERP Qty',
    'Courierify Qty',
    'ERP Total (PKR)',
    'Courierify Total (PKR)',
    'Diff (PKR)',
    'Unmapped Barcode',
    'Shopify SKU',
    'Product Title',
    'ERP Suggestion',
    'HOD Action / Decision',
  ]);
  styleHeaderRow(hUnmapped, '9A3412');

  unmapped.forEach((r, idx) => {
    const info = parseUnmappedDetails(r.Notes);
    const erpTot = toNum(r.ERP_Total) || 0;
    const apiTot = toNum(r.Courierify_API_Total) || 0;
    const row = wsUnmapped.addRow([
      r.Order_Number,
      r.Reference_Number,
      r.Order_Date_PKT,
      r.Status,
      r.Payment_Status,
      toNum(r.ERP_Qty),
      toNum(r.Courierify_Qty),
      erpTot,
      apiTot,
      Math.round((apiTot - erpTot) * 100) / 100,
      info.barcode,
      info.sku,
      info.title,
      info.suggestion,
      '',
    ]);
    styleDataRow(row, idx % 2 === 1);
    row.getCell(8).numFmt = '#,##0.00';
    row.getCell(9).numFmt = '#,##0.00';
    row.getCell(10).numFmt = '#,##0.00';
    row.getCell(15).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF9C3' } };
  });
  autoFitColumns(wsUnmapped, 48);

  // =========================================================================
  // SHEET 3: RETURN STN ORDERS (17)
  // =========================================================================
  const wsRetStn = wb.addWorksheet('2. Return STN Orders');
  wsRetStn.views = [{ state: 'frozen', ySplit: 1 }];
  const hRetStn = wsRetStn.addRow([
    'Invoice #',
    'Shopify Order #',
    'Order Date (PKT)',
    'ERP Status',
    'Payment Status',
    'Mismatch Type',
    'ERP Qty',
    'Courierify Qty',
    'ERP Total (PKR)',
    'Courierify Total (PKR)',
    'Diff (PKR)',
    'Missing in ERP (To Add)',
    'Extra in ERP (To Remove)',
    'Outbound STN',
    'Return STN',
    'Notes',
    'HOD Action / Decision',
  ]);
  styleHeaderRow(hRetStn, '1E3A8A');

  returnStn.forEach((r, idx) => {
    const erpTot = toNum(r.ERP_Total) || 0;
    const apiTot = toNum(r.Courierify_API_Total) || 0;
    const isDelivered = r.Status.toLowerCase() === 'delivered';
    const row = wsRetStn.addRow([
      r.Order_Number,
      r.Reference_Number,
      r.Order_Date_PKT,
      r.Status,
      r.Payment_Status,
      r.Mismatch_Type,
      toNum(r.ERP_Qty),
      toNum(r.Courierify_Qty),
      erpTot,
      apiTot,
      Math.round((apiTot - erpTot) * 100) / 100,
      r.Added_Items,
      r.Removed_Items,
      r.Outbound_STN,
      extractReturnStn(r.Notes),
      r.Notes,
      '',
    ]);
    styleDataRow(row, idx % 2 === 1, isDelivered ? 'FFFEF3C7' : 'FFFEE2E2');
    row.getCell(9).numFmt = '#,##0.00';
    row.getCell(10).numFmt = '#,##0.00';
    row.getCell(11).numFmt = '#,##0.00';
    row.getCell(17).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF9C3' } };
  });
  autoFitColumns(wsRetStn, 44);

  // =========================================================================
  // SHEET 4: POS RETURN / CLAIM ORDERS (5)
  // =========================================================================
  const wsPosRet = wb.addWorksheet('3. POS Return & Claim');
  wsPosRet.views = [{ state: 'frozen', ySplit: 1 }];
  const hPosRet = wsPosRet.addRow([
    'Invoice #',
    'Shopify Order #',
    'Order Date (PKT)',
    'ERP Status',
    'Payment Status',
    'Mismatch Type',
    'ERP Qty',
    'Courierify Qty',
    'ERP Total (PKR)',
    'Courierify Total (PKR)',
    'Diff (PKR)',
    'Missing in ERP (To Add)',
    'Extra in ERP (To Remove)',
    'Outbound STN',
    'Notes',
    'HOD Action / Decision',
  ]);
  styleHeaderRow(hPosRet, '4C1D95');

  posReturn.forEach((r, idx) => {
    const erpTot = toNum(r.ERP_Total) || 0;
    const apiTot = toNum(r.Courierify_API_Total) || 0;
    const row = wsPosRet.addRow([
      r.Order_Number,
      r.Reference_Number,
      r.Order_Date_PKT,
      r.Status,
      r.Payment_Status,
      r.Mismatch_Type,
      toNum(r.ERP_Qty),
      toNum(r.Courierify_Qty),
      erpTot,
      apiTot,
      Math.round((apiTot - erpTot) * 100) / 100,
      r.Added_Items,
      r.Removed_Items,
      r.Outbound_STN,
      r.Notes,
      '',
    ]);
    styleDataRow(row, idx % 2 === 1);
    row.getCell(9).numFmt = '#,##0.00';
    row.getCell(10).numFmt = '#,##0.00';
    row.getCell(11).numFmt = '#,##0.00';
    row.getCell(16).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF9C3' } };
  });
  autoFitColumns(wsPosRet, 44);

  // =========================================================================
  // SHEET 5: ALL REMAINING ORDERS (58)
  // =========================================================================
  const wsAll = wb.addWorksheet('All Remaining Orders');
  wsAll.views = [{ state: 'frozen', ySplit: 1 }];
  const hAll = wsAll.addRow([
    'Invoice #',
    'Shopify Order #',
    'Order Date (PKT)',
    'ERP Status',
    'Payment Status',
    'Mismatch Type',
    'Skip Reason',
    'ERP Qty',
    'Courierify Qty',
    'ERP Total (PKR)',
    'Courierify Total (PKR)',
    'Diff (PKR)',
    'Added Items',
    'Removed Items',
    'Outbound STN',
    'Notes',
    'HOD Action / Decision',
  ]);
  styleHeaderRow(hAll, '334155');

  remaining.forEach((r, idx) => {
    const erpTot = toNum(r.ERP_Total) || 0;
    const apiTot = toNum(r.Courierify_API_Total) || 0;
    const row = wsAll.addRow([
      r.Order_Number,
      r.Reference_Number,
      r.Order_Date_PKT,
      r.Status,
      r.Payment_Status,
      r.Mismatch_Type,
      r.Action_Status,
      toNum(r.ERP_Qty),
      toNum(r.Courierify_Qty),
      erpTot,
      apiTot,
      Math.round((apiTot - erpTot) * 100) / 100,
      r.Added_Items,
      r.Removed_Items,
      r.Outbound_STN,
      r.Notes,
      '',
    ]);
    styleDataRow(row, idx % 2 === 1);
    row.getCell(10).numFmt = '#,##0.00';
    row.getCell(11).numFmt = '#,##0.00';
    row.getCell(12).numFmt = '#,##0.00';
    row.getCell(17).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF9C3' } };
  });
  autoFitColumns(wsAll, 44);

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  await wb.xlsx.writeFile(OUT_PATH);

  console.log('\n=============================================================');
  console.log('📊 EXCEL REPORT GENERATED FOR HOD ERP');
  console.log('=============================================================');
  console.log(`📁 Output File          : ${OUT_PATH}`);
  console.log(`📦 Total Remaining Rows : ${remaining.length}`);
  console.log(`   - Unmapped Barcodes  : ${unmapped.length}`);
  console.log(`   - Return STN Orders  : ${returnStn.length} (${deliveredRet.length} delivered, ${returnedRet.length} returned)`);
  console.log(`   - POS Return / Claim : ${posReturn.length}`);
  if (otherSkipped.length > 0) {
    console.log(`   - Other Skipped      : ${otherSkipped.length}`);
  }
  console.log('=============================================================\n');
}

run().catch((err) => {
  console.error('❌ Excel export failed:', err);
  process.exit(1);
});
