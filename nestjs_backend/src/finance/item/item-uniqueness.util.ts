export function normalizeItemText(value?: unknown): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeBarcode(value?: unknown): string | null {
  return normalizeItemText(value);
}

/**
 * Build a normalized uniqueness key from item name (description), size, and color.
 * Returns null if the item name (description) is empty.
 */
export function buildItemVariantKey(
  description?: unknown,
  sizeKey?: unknown,
  colorKey?: unknown,
): string | null {
  const normalizedDesc = normalizeItemText(description);
  if (!normalizedDesc) return null;
  const normalizedSize = normalizeItemText(sizeKey)?.toLowerCase() ?? '';
  const normalizedColor = normalizeItemText(colorKey)?.toLowerCase() ?? '';
  return `${normalizedDesc.toLowerCase()}::${normalizedSize}::${normalizedColor}`;
}

export interface InFileDuplicateTracker {
  itemIdSet: Set<string>;
  barCodeSet: Set<string>;
  variantKeySet: Set<string>;
}

export function createInFileDuplicateTracker(): InFileDuplicateTracker {
  return {
    itemIdSet: new Set<string>(),
    barCodeSet: new Set<string>(),
    variantKeySet: new Set<string>(),
  };
}

/**
 * Check a parsed bulk-upload row for in-file duplicates (ItemID, BarCode, and Description+Size+Color).
 */
export function findInFileDuplicates(
  record: { row: number; data: any },
  tracker: InFileDuplicateTracker,
): Array<{
  row: number;
  field: string;
  value: any;
  reason: string;
  itemId?: string;
  barCode?: string;
}> {
  const errors: Array<{
    row: number;
    field: string;
    value: any;
    reason: string;
    itemId?: string;
    barCode?: string;
  }> = [];

  const itemId = normalizeItemText(record.data.itemId) ?? undefined;
  const barCode = normalizeBarcode(record.data.barCode) ?? undefined;

  if (itemId) {
    const normId = itemId.toLowerCase();
    if (tracker.itemIdSet.has(normId)) {
      errors.push({
        row: record.row,
        field: 'ItemID',
        value: record.data.itemId,
        reason: 'Duplicate ItemID found within file.',
        itemId,
        barCode,
      });
    } else {
      tracker.itemIdSet.add(normId);
    }
  }

  if (barCode) {
    const normBc = barCode.toLowerCase();
    if (tracker.barCodeSet.has(normBc)) {
      errors.push({
        row: record.row,
        field: 'BarCode',
        value: record.data.barCode,
        reason: 'Duplicate BarCode found within file.',
        itemId,
        barCode,
      });
    } else {
      tracker.barCodeSet.add(normBc);
    }
  }

  const variantKey = buildItemVariantKey(
    record.data.description,
    record.data.size,
    record.data.color,
  );
  if (variantKey) {
    if (tracker.variantKeySet.has(variantKey)) {
      errors.push({
        row: record.row,
        field: 'Description',
        value: record.data.description,
        reason: `Duplicate item combination (Description "${normalizeItemText(record.data.description)}", Size "${normalizeItemText(record.data.size) || 'None'}", Color "${normalizeItemText(record.data.color) || 'None'}") found within file.`,
        itemId,
        barCode,
      });
    } else {
      tracker.variantKeySet.add(variantKey);
    }
  }

  return errors;
}
