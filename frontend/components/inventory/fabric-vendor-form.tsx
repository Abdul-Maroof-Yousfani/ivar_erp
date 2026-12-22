'use client';

import { useState, useEffect, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Autocomplete, AutocompleteOption } from '@/components/ui/autocomplete';
import {
  fabricVendorTrackerApi,
  supplierApi,
  itemApi,
  categoryApi,
  warehouseApi,
  inventoryApi,
  FabricVendorTracker,
  Supplier,
  MasterItem,
  Warehouse,
} from '@/lib/api';
import { toast } from 'sonner';
import { AlertCircle, CheckCircle, CheckCircle2, Scale, Package, Clock, History, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { formatUom } from '@/lib/utils';

interface FabricVendorFormProps {
  initialData?: FabricVendorTracker | null;
  mode?: 'issue' | 'settle' | 'add-accessories';
  onSuccess: () => void;
  onClose: () => void;
}

export function FabricVendorForm({ initialData, mode, onSuccess, onClose }: FabricVendorFormProps) {
  const effectiveMode = mode || (initialData ? 'settle' : 'issue');
  const isEditMode = effectiveMode === 'settle' && !!initialData;
  const isAddAccessoriesMode = effectiveMode === 'add-accessories' && !!initialData;

  // Form states for Issue Phase (Step A)
  const [supplierId, setSupplierId] = useState(initialData?.supplierId || '');
  const [itemId, setItemId] = useState(initialData?.itemId || '');
  const [warehouseId, setWarehouseId] = useState(initialData?.warehouseId || '');
  const [qtyIssued, setQtyIssued] = useState(initialData ? Number(initialData.qtyIssued) : 0);
  const [issueDate, setIssueDate] = useState(
    initialData?.issueDate ? new Date(initialData.issueDate).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]
  );
  const [notes, setNotes] = useState(initialData?.notes || '');

  // Form states for THIS Consumption Log Entry (Step B)
  const [newQtyUsed, setNewQtyUsed] = useState<number>(0);
  const [newQtyReturned, setNewQtyReturned] = useState<number>(0);
  const [newQtyShortage, setNewQtyShortage] = useState<number>(0);
  const [consumptionDate, setConsumptionDate] = useState(new Date().toISOString().split('T')[0]);
  const [logNotes, setLogNotes] = useState('');

  // Options states
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [items, setItems] = useState<MasterItem[]>([]);
  const [accessoryItems, setAccessoryItems] = useState<MasterItem[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Issue Mode: optional accessories issued alongside fabric
  const [issueAccessories, setIssueAccessories] = useState<
    Array<{ rowId: string; itemId: string; warehouseId: string; qtyIssued: number }>
  >([]);

  // Settlement Mode: per-accessory settlement inputs
  const [accSettlements, setAccSettlements] = useState<
    Record<string, { qtyUsed: number; qtyReturned: number; qtyShortage: number }>
  >({});

  const selectedItemUom = useMemo(() => {
    const rawUom = isEditMode
      ? initialData?.item?.uom
      : items.find((i) => i.id === itemId)?.uom;
    return formatUom(rawUom);
  }, [isEditMode, initialData?.item?.uom, items, itemId]);

  const supplierOptions = useMemo<AutocompleteOption[]>(
    () =>
      suppliers.map((s) => ({
        value: s.id,
        label: `${s.name} (${s.code})`,
        description: s.phone || s.email || '',
      })),
    [suppliers]
  );

  const toItemOption = (i: MasterItem): AutocompleteOption => {
    const metaParts = [
      i.itemId ? `Code: ${i.itemId}` : null,
      i.barCode ? `Barcode: ${i.barCode}` : null,
      i.uom ? `UOM: ${i.uom}` : null,
    ].filter(Boolean);
    const desc = i.description || i.name || 'No description';
    return {
      value: i.id,
      label: i.sku,
      description: metaParts.length > 0 ? `${desc} (${metaParts.join(' • ')})` : desc,
    };
  };

  const itemOptions = useMemo<AutocompleteOption[]>(
    () => items.map(toItemOption),
    [items]
  );

  const accessoryOptions = useMemo<AutocompleteOption[]>(
    () => accessoryItems.map(toItemOption),
    [accessoryItems]
  );

  const warehouseOptions = useMemo<AutocompleteOption[]>(
    () =>
      warehouses.map((w) => ({
        value: w.id,
        label: w.code ? `${w.name} (${w.code})` : w.name,
        description: w.code || '',
      })),
    [warehouses]
  );

  // Available stock state
  const [availableStock, setAvailableStock] = useState<number | null>(null);
  const [loadingStock, setLoadingStock] = useState(false);
  const [accessoryStockMap, setAccessoryStockMap] = useState<Record<string, number | null>>({});

  // Fetch available stock for selected accessory + warehouse pairs
  useEffect(() => {
    if (effectiveMode === 'settle') return;
    const defaultWh = isAddAccessoriesMode ? (initialData?.warehouseId || '') : warehouseId;
    const pairs = issueAccessories
      .map((r) => ({ itemId: r.itemId, whId: r.warehouseId || defaultWh }))
      .filter((p) => p.itemId && p.whId);

    const uniqueKeys = Array.from(new Set(pairs.map((p) => `${p.itemId}::${p.whId}`)));
    const missing = uniqueKeys.filter((k) => !(k in accessoryStockMap));
    if (missing.length === 0) return;

    let cancelled = false;
    Promise.all(
      missing.map(async (key) => {
        const [aId, wId] = key.split('::');
        try {
          const res = await inventoryApi.getStockLevel(aId, wId);
          return [key, Number(res.totalQuantity) || 0] as const;
        } catch {
          return [key, null] as const;
        }
      })
    ).then((entries) => {
      if (cancelled) return;
      setAccessoryStockMap((prev) => {
        const next = { ...prev };
        for (const [k, v] of entries) next[k] = v;
        return next;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [issueAccessories, warehouseId, effectiveMode, isAddAccessoriesMode, initialData?.warehouseId, accessoryStockMap]);

  // Fetch options for new issues or adding accessories to existing tracker
  useEffect(() => {
    let ignore = false;
    if (effectiveMode === 'settle') return;

    const loadOptions = async () => {
      try {
        const [suppliersRes, itemsRes, warehousesRes, categoriesRes] = await Promise.all([
          supplierApi.getAll(),
          itemApi.getAll({ itemType: 'RAW_FABRIC', limit: 500 }),
          warehouseApi.getAll(),
          categoryApi.getAll().catch(() => ({ data: [] as Array<{ id: string; name: string }> })),
        ]);

        const catList = Array.isArray(categoriesRes?.data)
          ? categoriesRes.data
          : Array.isArray(categoriesRes)
            ? categoriesRes
            : [];
        const accCategoryIds = catList
          .filter((c: { name?: string }) =>
            ['accessories', 'accessory'].includes((c.name || '').trim().toLowerCase()),
          )
          .map((c: { id: string }) => c.id);

        const accRes = accCategoryIds.length
          ? await itemApi.getAll({ categoryIds: accCategoryIds, limit: 500 })
          : await itemApi.getAll({ itemType: 'ACCESSORY', limit: 500 });

        if (!ignore) {
          setSuppliers(suppliersRes.data || []);
          setItems(itemsRes.data || []);
          setAccessoryItems(accRes.data || []);
          setWarehouses(warehousesRes || []);
        }
      } catch (error) {
        if (!ignore) {
          console.error('Failed to load options', error);
          toast.error('Failed to load form dropdown options');
        }
      } finally {
        if (!ignore) {
          setLoadingOptions(false);
        }
      }
    };

    void loadOptions();
    return () => {
      ignore = true;
    };
  }, [effectiveMode]);

  // Fetch available stock when both itemId and warehouseId are selected
  useEffect(() => {
    let isCancelled = false;
    if (!isEditMode && itemId && warehouseId) {
      queueMicrotask(() => {
        if (!isCancelled) {
          setLoadingStock(true);
          setAvailableStock(null);
        }
      });
      inventoryApi
        .getStockLevel(itemId, warehouseId)
        .then((res) => {
          if (!isCancelled) {
            setAvailableStock(Number(res.totalQuantity) || 0);
          }
        })
        .catch((err) => {
          if (!isCancelled) {
            console.error('Failed to fetch stock level:', err);
            setAvailableStock(null);
          }
        })
        .finally(() => {
          if (!isCancelled) {
            setLoadingStock(false);
          }
        });
    } else {
      queueMicrotask(() => {
        if (!isCancelled) {
          setAvailableStock(null);
        }
      });
    }
    return () => {
      isCancelled = true;
    };
  }, [itemId, warehouseId, isEditMode]);

  // Calculations for Edit / Consumption Mode
  const qtyIssuedTotal = isEditMode && initialData ? Number(initialData.qtyIssued) : 0;
  const prevUsed = isEditMode && initialData ? Number(initialData.qtyUsed || 0) : 0;
  const prevReturned = isEditMode && initialData ? Number(initialData.qtyReturned || 0) : 0;
  const prevShortage = isEditMode && initialData ? Number(initialData.qtyShortage || 0) : 0;
  const prevTotalAccounted = prevUsed + prevReturned + prevShortage;
  const remainingBalance = qtyIssuedTotal - prevTotalAccounted;

  const thisEntryTotal = newQtyUsed + newQtyReturned + newQtyShortage;
  const projectedTotalAccounted = prevTotalAccounted + thisEntryTotal;
  const projectedRemaining = qtyIssuedTotal - projectedTotalAccounted;

  const accessorySettlementEntries = Object.entries(accSettlements)
    .map(([trackerAccessoryId, vals]) => ({
      trackerAccessoryId,
      qtyUsed: Number(vals.qtyUsed || 0),
      qtyReturned: Number(vals.qtyReturned || 0),
      qtyShortage: Number(vals.qtyShortage || 0),
    }))
    .filter((a) => a.qtyUsed + a.qtyReturned + a.qtyShortage > 0);

  const accessoriesValid = accessorySettlementEntries.every((entry) => {
    const acc = initialData?.accessories?.find((a) => a.id === entry.trackerAccessoryId);
    if (!acc) return false;
    const rem =
      Number(acc.qtyIssued) -
      Number(acc.qtyUsed || 0) -
      Number(acc.qtyReturned || 0) -
      Number(acc.qtyShortage || 0);
    return entry.qtyUsed + entry.qtyReturned + entry.qtyShortage <= rem + 0.0001;
  });

  const isValidConsumption =
    !isEditMode ||
    ((thisEntryTotal > 0 || accessorySettlementEntries.length > 0) &&
      thisEntryTotal <= remainingBalance + 0.0001 &&
      accessoriesValid);

  const allAccessoriesCompleting =
    !initialData?.accessories?.length ||
    initialData.accessories.every((acc) => {
      const entry = accSettlements[acc.id];
      const added = entry
        ? Number(entry.qtyUsed || 0) + Number(entry.qtyReturned || 0) + Number(entry.qtyShortage || 0)
        : 0;
      const totalAcc =
        Number(acc.qtyUsed || 0) +
        Number(acc.qtyReturned || 0) +
        Number(acc.qtyShortage || 0) +
        added;
      return totalAcc >= Number(acc.qtyIssued) - 0.0001;
    });

  const isCompleting =
    isEditMode &&
    (Math.abs(projectedRemaining) < 0.0001 || projectedRemaining <= 0) &&
    allAccessoriesCompleting;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);

    try {
      if (isAddAccessoriesMode && initialData) {
        const validAccessories = issueAccessories
          .filter((a) => a.itemId && Number(a.qtyIssued) > 0)
          .map((a) => ({
            itemId: a.itemId,
            warehouseId: a.warehouseId || initialData.warehouseId,
            qtyIssued: Number(a.qtyIssued),
          }));

        if (validAccessories.length === 0) {
          toast.error('Please add at least one accessory with quantity > 0');
          setSubmitting(false);
          return;
        }

        for (const acc of validAccessories) {
          const stockKey = `${acc.itemId}::${acc.warehouseId}`;
          const stock = accessoryStockMap[stockKey];
          if (stock !== undefined && stock !== null && acc.qtyIssued > stock + 0.0001) {
            const meta = accessoryItems.find((i) => i.id === acc.itemId);
            toast.error(`Insufficient stock for ${meta?.sku || 'accessory'}. Available: ${stock}`);
            setSubmitting(false);
            return;
          }
        }

        await fabricVendorTrackerApi.addAccessories(initialData.id, {
          accessories: validAccessories,
        });

        toast.success(
          `${validAccessories.length} accessory item(s) issued to ${initialData.trackerNumber}!`,
        );
      } else if (isEditMode && initialData) {
        if (thisEntryTotal <= 0 && accessorySettlementEntries.length === 0) {
          toast.error('Please enter quantity for used, returned, or shortage');
          setSubmitting(false);
          return;
        }

        if (thisEntryTotal > remainingBalance + 0.0001) {
          toast.error(
            `Entered quantity (${thisEntryTotal} ${selectedItemUom}) exceeds remaining unaccounted fabric (${remainingBalance.toFixed(2)} ${selectedItemUom})`
          );
          setSubmitting(false);
          return;
        }

        if (!accessoriesValid) {
          toast.error('Accessory settlement quantity exceeds remaining issued quantity');
          setSubmitting(false);
          return;
        }

        await fabricVendorTrackerApi.updateConsumption(initialData.id, {
          qtyUsed: newQtyUsed,
          qtyReturned: newQtyReturned,
          qtyShortage: newQtyShortage,
          consumptionDate,
          notes: logNotes,
          accessories: accessorySettlementEntries.length > 0 ? accessorySettlementEntries : undefined,
        });

        if (isCompleting) {
          toast.success('Consignment fully accounted & completed!');
        } else {
          toast.success(
            `Settlement logged! (${projectedRemaining.toFixed(2)} ${selectedItemUom} fabric remaining with vendor)`
          );
        }
      } else {
        if (!supplierId || !itemId || !warehouseId || qtyIssued <= 0) {
          toast.error('Please fill in all required fields');
          setSubmitting(false);
          return;
        }

        const validAccessories = issueAccessories
          .filter((a) => a.itemId && Number(a.qtyIssued) > 0)
          .map((a) => ({
            itemId: a.itemId,
            warehouseId: a.warehouseId || warehouseId,
            qtyIssued: Number(a.qtyIssued),
          }));

        for (const acc of validAccessories) {
          const stockKey = `${acc.itemId}::${acc.warehouseId}`;
          const stock = accessoryStockMap[stockKey];
          if (stock !== undefined && stock !== null && acc.qtyIssued > stock + 0.0001) {
            const meta = accessoryItems.find((i) => i.id === acc.itemId);
            toast.error(`Insufficient stock for ${meta?.sku || 'accessory'}. Available: ${stock}`);
            setSubmitting(false);
            return;
          }
        }

        await fabricVendorTrackerApi.create({
          supplierId,
          itemId,
          warehouseId,
          qtyIssued,
          issueDate,
          notes,
          accessories: validAccessories.length > 0 ? validAccessories : undefined,
        });

        toast.success(
          validAccessories.length > 0
            ? `Fabric & ${validAccessories.length} accessory item(s) issued to vendor!`
            : 'Fabric issued to vendor successfully!'
        );
      }

      onSuccess();
    } catch (error: unknown) {
      console.error(error);
      const errMsg =
        error instanceof Error
          ? error.message
          : typeof error === 'object' && error !== null && 'message' in error
            ? String((error as { message: unknown }).message)
            : 'Something went wrong';
      toast.error(errMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const renderAccessoryIssueSection = (defaultWhId: string, required = false) => (
    <div className={required ? 'space-y-2.5' : 'border-t border-border pt-3.5 space-y-2.5'}>
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
            <Package className="h-4 w-4 text-indigo-600" />
            {required ? 'Accessories / Packaging to Issue' : 'Accessories / Packaging (Optional)'}
          </h4>
          <p className="text-[11px] text-muted-foreground">
            Issue boxes, stickers, care cards, or tags alongside this fabric.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={() =>
            setIssueAccessories((prev) => [
              ...prev,
              {
                rowId: `acc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                itemId: '',
                warehouseId: defaultWhId || '',
                qtyIssued: 0,
              },
            ])
          }
        >
          <Plus className="h-3.5 w-3.5 mr-1" />
          Add Accessory
        </Button>
      </div>

      {issueAccessories.length > 0 && (
        <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
          {issueAccessories.map((row) => {
            const accMeta = accessoryItems.find((a) => a.id === row.itemId);
            const accUom = formatUom(accMeta?.uom, 'Pcs');
            const effWhId = row.warehouseId || defaultWhId;
            const stockKey = row.itemId && effWhId ? `${row.itemId}::${effWhId}` : '';
            const accStock = stockKey && stockKey in accessoryStockMap ? accessoryStockMap[stockKey] : undefined;
            return (
              <div
                key={row.rowId}
                className="p-2.5 rounded-lg border border-border bg-muted/20 space-y-1.5"
              >
                <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
                  <div className="md:col-span-6 space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">Accessory Item</label>
                    <Autocomplete
                      options={accessoryOptions}
                      value={row.itemId}
                      onValueChange={(val) =>
                        setIssueAccessories((prev) =>
                          prev.map((r) => (r.rowId === row.rowId ? { ...r, itemId: val } : r))
                        )
                      }
                      placeholder="Select accessory..."
                      searchPlaceholder="Search by SKU, code, barcode..."
                      className="h-9 text-xs"
                    />
                  </div>
                  <div className="md:col-span-3 space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">Warehouse</label>
                    <Autocomplete
                      options={warehouseOptions}
                      value={row.warehouseId || defaultWhId}
                      onValueChange={(val) =>
                        setIssueAccessories((prev) =>
                          prev.map((r) => (r.rowId === row.rowId ? { ...r, warehouseId: val } : r))
                        )
                      }
                      placeholder="Same store"
                      searchPlaceholder="Search warehouse..."
                      className="h-9 text-xs"
                    />
                  </div>
                  <div className="md:col-span-2 space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">Qty ({accUom})</label>
                    <Input
                      type="number"
                      min="0.0001"
                      step="any"
                      value={row.qtyIssued || ''}
                      onChange={(e) =>
                        setIssueAccessories((prev) =>
                          prev.map((r) =>
                            r.rowId === row.rowId ? { ...r, qtyIssued: Number(e.target.value) } : r
                          )
                        )
                      }
                      placeholder="0"
                      className="h-9 text-xs font-mono"
                    />
                  </div>
                  <div className="md:col-span-1 flex justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9 text-destructive hover:bg-destructive/10"
                      onClick={() =>
                        setIssueAccessories((prev) => prev.filter((r) => r.rowId !== row.rowId))
                      }
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                {row.itemId && effWhId && (
                  <div className="flex items-center gap-1.5">
                    <Package className="h-3.5 w-3.5 text-muted-foreground" />
                    {accStock === undefined ? (
                      <span className="text-xs text-muted-foreground animate-pulse">Checking stock...</span>
                    ) : accStock !== null ? (
                      <Badge
                        variant="outline"
                        className={`text-xs font-semibold ${
                          accStock > 0
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : 'border-red-200 bg-red-50 text-red-700'
                        }`}
                      >
                        Available: {accStock.toLocaleString()} {accUom}
                      </Badge>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {isAddAccessoriesMode && initialData ? (
        <div className="space-y-4">
          <div className="bg-muted/40 p-3 rounded-xl border border-border grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <span className="text-muted-foreground block text-[11px]">Tracker #</span>
              <span className="font-mono font-bold text-indigo-600">{initialData.trackerNumber}</span>
            </div>
            <div>
              <span className="text-muted-foreground block text-[11px]">Vendor</span>
              <span className="font-semibold text-foreground truncate block">{initialData.supplier?.name}</span>
            </div>
            <div>
              <span className="text-muted-foreground block text-[11px]">Fabric</span>
              <span className="font-semibold text-foreground truncate block">{initialData.item?.sku}</span>
            </div>
            <div>
              <span className="text-muted-foreground block text-[11px]">Default Warehouse</span>
              <span className="font-semibold text-foreground truncate block">{initialData.warehouse?.name}</span>
            </div>
          </div>
          {renderAccessoryIssueSection(initialData.warehouseId, true)}
        </div>
      ) : isEditMode && initialData ? (
        // Consumption / Settlement Mode (Step B)
        <div className="space-y-4">
          {/* Summary Box */}
          <div className="bg-muted/40 dark:bg-muted/20 p-3.5 rounded-xl border border-border space-y-2.5">
            <div className="flex items-center justify-between border-b border-border/60 pb-2">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Fabric Consignment:</span>
                <span className="font-mono font-bold text-xs bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded border border-indigo-500/20">
                  {initialData.trackerNumber}
                </span>
              </div>
              <span className="text-xs text-muted-foreground">
                Issued: {new Date(initialData.issueDate).toLocaleDateString()}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <span className="text-muted-foreground block text-[11px]">CMT Vendor</span>
                <span className="font-semibold text-foreground truncate block">{initialData.supplier?.name}</span>
              </div>
              <div>
                <span className="text-muted-foreground block text-[11px]">Fabric (Item)</span>
                <span className="font-semibold text-foreground truncate block">{initialData.item?.description || initialData.item?.sku}</span>
              </div>
              <div>
                <span className="text-muted-foreground block text-[11px]">Source Warehouse</span>
                <span className="font-semibold text-foreground truncate block">{initialData.warehouse?.name}</span>
              </div>
              <div>
                <span className="text-muted-foreground block text-[11px]">Total Issued</span>
                <span className="font-bold font-mono text-indigo-600 dark:text-indigo-400 block">{qtyIssuedTotal.toLocaleString()} {selectedItemUom}</span>
              </div>
            </div>
          </div>

          {/* Accounted & Remaining Summary */}
          <div className="grid grid-cols-3 gap-3">
            <div className="p-3 bg-muted/40 dark:bg-muted/20 border border-border rounded-xl">
              <span className="text-[11px] font-medium text-muted-foreground block">Previously Used</span>
              <span className="text-base font-bold font-mono text-foreground mt-0.5 block">{prevUsed.toLocaleString()} {selectedItemUom}</span>
            </div>
            <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded-xl">
              <span className="text-[11px] font-medium text-blue-700 dark:text-blue-300 block">Previously Returned</span>
              <span className="text-base font-bold font-mono text-blue-700 dark:text-blue-300 mt-0.5 block">{prevReturned.toLocaleString()} {selectedItemUom}</span>
            </div>
            <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl">
              <span className="text-[11px] font-medium text-amber-800 dark:text-amber-300 block">Balance Remaining</span>
              <span className="text-base font-bold font-mono text-amber-800 dark:text-amber-300 mt-0.5 block">{remainingBalance.toLocaleString()} {selectedItemUom}</span>
            </div>
          </div>

          {/* Previous Consumption Logs History Timeline (if any) */}
          {initialData.consumptionLogs && initialData.consumptionLogs.length > 0 && (
            <div className="space-y-2 border-t border-border pt-3">
              <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <History className="h-3.5 w-3.5 text-indigo-500" /> Previous Settlement Logs
              </h4>
              <div className="max-h-32 overflow-y-auto space-y-1.5 pr-1">
                {initialData.consumptionLogs.map((log, idx) => (
                  <div key={log.id || idx} className="p-2 bg-muted/30 border border-border rounded-lg text-xs flex items-center justify-between">
                    <div>
                      <span className="font-semibold text-foreground">
                        Log #{initialData.consumptionLogs!.length - idx} &bull; {new Date(log.consumptionDate || log.createdAt).toLocaleDateString()}
                      </span>
                      {log.notes && <p className="text-muted-foreground italic text-[11px] mt-0.5">{log.notes}</p>}
                    </div>
                    <div className="flex gap-1.5 font-mono text-[11px]">
                      {Number(log.qtyUsed) > 0 && <Badge variant="outline" className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30">Used: {log.qtyUsed} {selectedItemUom}</Badge>}
                      {Number(log.qtyReturned) > 0 && <Badge variant="outline" className="bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/30">Returned: {log.qtyReturned} {selectedItemUom}</Badge>}
                      {Number(log.qtyShortage) > 0 && <Badge variant="outline" className="bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30">Shortage: {log.qtyShortage} {selectedItemUom}</Badge>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Form to Log New Batch Settlement */}
          <div className="border-t border-border pt-3.5 space-y-3.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                <Scale className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                This Settlement Entry
              </h4>
              <span className="text-[11px] text-muted-foreground">
                Max available: <strong className="font-mono text-foreground">{remainingBalance} {selectedItemUom}</strong>
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="qtyUsed" className="text-xs font-semibold text-foreground flex items-center justify-between">
                  <span>Qty Used</span>
                  <span className="text-[10px] text-muted-foreground font-normal">{selectedItemUom}</span>
                </Label>
                <Input
                  id="qtyUsed"
                  type="number"
                  min="0"
                  max={remainingBalance}
                  step="0.0001"
                  value={newQtyUsed || ''}
                  onChange={(e) => setNewQtyUsed(e.target.value === '' ? 0 : Number(e.target.value))}
                  placeholder="0"
                  className="h-9 font-mono text-sm bg-background border-input"
                />
                <p className="text-[10px] text-muted-foreground">Manual cutting / usage</p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="qtyReturned" className="text-xs font-semibold text-foreground flex items-center justify-between">
                  <span>Qty Returned</span>
                  <span className="text-[10px] text-blue-600 dark:text-blue-400 font-semibold font-mono">Restocked</span>
                </Label>
                <Input
                  id="qtyReturned"
                  type="number"
                  min="0"
                  max={remainingBalance}
                  step="0.0001"
                  value={newQtyReturned || ''}
                  onChange={(e) => setNewQtyReturned(e.target.value === '' ? 0 : Number(e.target.value))}
                  placeholder="0"
                  className="h-9 font-mono text-sm bg-background border-input"
                />
                <p className="text-[10px] text-blue-600 dark:text-blue-400">Adds back to warehouse</p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="qtyShortage" className="text-xs font-semibold text-foreground flex items-center justify-between">
                  <span>Qty Shortage</span>
                  <span className="text-[10px] text-red-600 dark:text-red-400 font-semibold font-mono">Loss / Defect</span>
                </Label>
                <Input
                  id="qtyShortage"
                  type="number"
                  min="0"
                  max={remainingBalance}
                  step="0.0001"
                  value={newQtyShortage || ''}
                  onChange={(e) => setNewQtyShortage(e.target.value === '' ? 0 : Number(e.target.value))}
                  placeholder="0"
                  className="h-9 font-mono text-sm bg-background border-input"
                />
                <p className="text-[10px] text-muted-foreground">Wastage / damaged roll</p>
              </div>
            </div>

            {/* Validation & Projected Indicator */}
            <div className="bg-muted/40 dark:bg-muted/20 p-3.5 rounded-xl border border-border space-y-2.5">
              <div className="flex justify-between items-center text-xs">
                <span className="text-muted-foreground font-medium flex items-center gap-1.5">
                  Accounted After Entry:
                  <strong className="font-mono text-sm text-foreground">{projectedTotalAccounted.toFixed(2)}</strong>
                  <span className="text-muted-foreground font-normal">/ {qtyIssuedTotal} {selectedItemUom}</span>
                </span>
                {thisEntryTotal > remainingBalance + 0.0001 ? (
                  <Badge variant="outline" className="bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/30 text-[11px] font-semibold">
                    <AlertCircle className="h-3 w-3 mr-1" /> Exceeds Remaining ({remainingBalance} {selectedItemUom})
                  </Badge>
                ) : isCompleting ? (
                  <Badge variant="outline" className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[11px] font-semibold">
                    <CheckCircle className="h-3 w-3 mr-1" /> Will Mark COMPLETED
                  </Badge>
                ) : (
                  <Badge variant="outline" className="bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/30 text-[11px] font-semibold">
                    <Clock className="h-3 w-3 mr-1" /> Status: PARTIAL ({projectedRemaining.toFixed(2)} {selectedItemUom} left)
                  </Badge>
                )}
              </div>

              {/* Progress Visualizer */}
              <div className="w-full h-2 bg-muted rounded-full overflow-hidden flex">
                <div
                  className={`h-full transition-all duration-300 ${isCompleting ? 'bg-emerald-500' : 'bg-indigo-600'}`}
                  style={{ width: `${Math.min(100, (projectedTotalAccounted / qtyIssuedTotal) * 100)}%` }}
                  title={`Accounted: ${projectedTotalAccounted} ${selectedItemUom}`}
                />
              </div>

              <div className="grid grid-cols-3 text-[11px] text-muted-foreground pt-1 border-t border-border/50 text-center font-mono">
                <div>Prev: <strong className="text-foreground">{prevTotalAccounted} {selectedItemUom}</strong></div>
                <div>This Entry: <strong className="text-indigo-600 dark:text-indigo-400">{thisEntryTotal} {selectedItemUom}</strong></div>
                <div>Remaining: <strong className="text-amber-700 dark:text-amber-400">{projectedRemaining > 0 ? projectedRemaining.toFixed(2) : 0} {selectedItemUom}</strong></div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="consumptionDate" className="text-xs font-semibold text-foreground">Settlement Date</Label>
                <Input
                  id="consumptionDate"
                  type="date"
                  required
                  value={consumptionDate}
                  onChange={(e) => setConsumptionDate(e.target.value)}
                  className="h-9 text-xs bg-background"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="logNotes" className="text-xs font-semibold text-foreground">Settlement Notes / Remarks</Label>
                <Input
                  id="logNotes"
                  type="text"
                  value={logNotes}
                  onChange={(e) => setLogNotes(e.target.value)}
                  placeholder={`e.g. 20 ${selectedItemUom} fabric returned to store`}
                  className="h-9 text-xs bg-background"
                />
              </div>
            </div>
          </div>

          {/* Issued Accessories Settlement */}
          {initialData.accessories && initialData.accessories.length > 0 && (
            <div className="border-t border-border pt-3.5 space-y-2.5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                <Package className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                Issued Accessories Settlement
              </h4>
              <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                {initialData.accessories.map((acc) => {
                  const accUom = formatUom(acc.item?.uom, 'Pcs');
                  const accIssued = Number(acc.qtyIssued || 0);
                  const accUsed = Number(acc.qtyUsed || 0);
                  const accRet = Number(acc.qtyReturned || 0);
                  const accShort = Number(acc.qtyShortage || 0);
                  const accRem = Math.max(0, accIssued - accUsed - accRet - accShort);
                  const vals = accSettlements[acc.id] || { qtyUsed: 0, qtyReturned: 0, qtyShortage: 0 };

                  return (
                    <div key={acc.id} className="p-2.5 rounded-lg border border-border bg-muted/20 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-semibold text-foreground">{acc.item?.sku}</span>
                          {acc.item?.description && (
                            <span className="text-muted-foreground ml-1.5">— {acc.item.description}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[11px]">
                          <span>Issued: <strong>{accIssued} {accUom}</strong></span>
                          <span>Used: <strong>{accUsed}</strong></span>
                          <span>Ret: <strong>{accRet}</strong></span>
                          <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-700 border-amber-500/30">
                            Rem: {accRem.toFixed(2)} {accUom}
                          </Badge>
                        </div>
                      </div>
                      {accRem > 0.0001 && (
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <Label className="text-[10px] text-muted-foreground">Used ({accUom})</Label>
                            <Input
                              type="number"
                              min="0"
                              max={accRem}
                              step="0.01"
                              value={vals.qtyUsed || ''}
                              onChange={(e) =>
                                setAccSettlements((prev) => ({
                                  ...prev,
                                  [acc.id]: { ...vals, qtyUsed: e.target.value === '' ? 0 : Number(e.target.value) },
                                }))
                              }
                              placeholder="0"
                              className="h-8 text-xs font-mono"
                            />
                          </div>
                          <div>
                            <Label className="text-[10px] text-blue-600">Returned ({accUom})</Label>
                            <Input
                              type="number"
                              min="0"
                              max={accRem}
                              step="0.01"
                              value={vals.qtyReturned || ''}
                              onChange={(e) =>
                                setAccSettlements((prev) => ({
                                  ...prev,
                                  [acc.id]: { ...vals, qtyReturned: e.target.value === '' ? 0 : Number(e.target.value) },
                                }))
                              }
                              placeholder="0"
                              className="h-8 text-xs font-mono"
                            />
                          </div>
                          <div>
                            <Label className="text-[10px] text-red-600">Shortage ({accUom})</Label>
                            <Input
                              type="number"
                              min="0"
                              max={accRem}
                              step="0.01"
                              value={vals.qtyShortage || ''}
                              onChange={(e) =>
                                setAccSettlements((prev) => ({
                                  ...prev,
                                  [acc.id]: { ...vals, qtyShortage: e.target.value === '' ? 0 : Number(e.target.value) },
                                }))
                              }
                              placeholder="0"
                              className="h-8 text-xs font-mono"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        // Issue Mode (Step A)
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-sm font-semibold">Vendor (Supplier)</label>
              {loadingOptions ? (
                <div className="h-10 bg-muted animate-pulse rounded-md" />
              ) : (
                <Autocomplete
                  options={supplierOptions}
                  value={supplierId}
                  onValueChange={setSupplierId}
                  placeholder="Select Vendor"
                  searchPlaceholder="Search vendor by name or code..."
                  className="h-10"
                />
              )}
            </div>

            <div className="space-y-2">
              <label className="text-sm font-semibold">Fabric (Item)</label>
              {loadingOptions ? (
                <div className="h-10 bg-muted animate-pulse rounded-md" />
              ) : (
                <Autocomplete
                  options={itemOptions}
                  value={itemId}
                  onValueChange={setItemId}
                  placeholder="Select Fabric"
                  searchPlaceholder="Search by SKU, item code, barcode, or description..."
                  className="h-10"
                />
              )}
              {/* Available Stock Indicator */}
              {itemId && warehouseId && (
                <div className="flex items-center gap-1.5 mt-1">
                  <Package className="h-3.5 w-3.5 text-muted-foreground" />
                  {loadingStock ? (
                    <span className="text-xs text-muted-foreground animate-pulse">Checking stock...</span>
                  ) : availableStock !== null ? (
                    <Badge
                      variant="outline"
                      className={`text-xs font-semibold ${availableStock > 0
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-red-200 bg-red-50 text-red-700'
                        }`}
                    >
                      Available: {availableStock.toLocaleString()} {selectedItemUom}
                    </Badge>
                  ) : null}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-sm font-semibold">Source Store / Warehouse</label>
              {loadingOptions ? (
                <div className="h-10 bg-muted animate-pulse rounded-md" />
              ) : (
                <Autocomplete
                  options={warehouseOptions}
                  value={warehouseId}
                  onValueChange={setWarehouseId}
                  placeholder="Select Warehouse"
                  searchPlaceholder="Search warehouse..."
                  className="h-10"
                />
              )}
            </div>

            <div className="space-y-2">
              <label className="text-sm font-semibold">Qty Issued ({selectedItemUom})</label>
              <Input
                type="number"
                min="0.0001"
                step="any"
                required
                value={qtyIssued || ''}
                onChange={(e) => setQtyIssued(Number(e.target.value))}
                placeholder="e.g. 100"
                className="h-10"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-sm font-semibold">Issue Date</label>
              <Input
                type="date"
                required
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
                className="h-10"
              />
            </div>

            <div className="space-y-2">
              <label className="text-sm font-semibold">Notes / Remarks</label>
              <Input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional remarks"
                className="h-10"
              />
            </div>
          </div>

          {renderAccessoryIssueSection(warehouseId, false)}
        </div>
      )}

      <div className="flex justify-end gap-2.5 border-t border-border pt-4">
        <Button variant="outline" type="button" size="sm" onClick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          className="bg-indigo-600 hover:bg-indigo-700 text-white font-medium shadow-2xs"
          disabled={submitting || (isEditMode && !isValidConsumption)}
        >
          {submitting ? (
            'Saving...'
          ) : isAddAccessoriesMode ? (
            'Issue Accessories to Tracker'
          ) : isEditMode ? (
            isCompleting ? (
              <>
                <CheckCircle2 className="h-4 w-4 mr-1.5" />
                Save Settlement & Mark Complete
              </>
            ) : (
              <>
                <Scale className="h-4 w-4 mr-1.5" />
                Save Settlement Entry
              </>
            )
          ) : (
            'Issue Fabric to Vendor'
          )}
        </Button>
      </div>
    </form>
  );
}
