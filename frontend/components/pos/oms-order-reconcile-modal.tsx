"use client";

import { useState, useEffect, useMemo } from "react";
import { toast } from "sonner";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Checkbox } from "@/components/ui/checkbox";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import {
    AlertTriangle,
    Search,
    Plus,
    Trash2,
    Loader2,
    CheckCircle2,
    Copy,
    Truck,
    ShoppingBag,
} from "lucide-react";
import { authFetch } from "@/lib/auth";
import { cn, formatCurrency } from "@/lib/utils";

interface EditablePosItem {
    itemId: string;
    barCode: string;
    sku: string;
    description: string;
    size?: string | null;
    color?: string | null;
    quantity: number;
    unitPrice: number;
    taxRate: number;
}

export function OmsOrderReconcileModal({
    order,
    open,
    onOpenChange,
    onSuccess,
}: {
    order: any;
    open: boolean;
    onOpenChange: (v: boolean) => void;
    onSuccess: () => void;
}) {
    const [fullOrder, setFullOrder] = useState<any>(null);
    const [transfers, setTransfers] = useState<any[]>([]);
    const [isLoadingOrder, setIsLoadingOrder] = useState(false);

    const [editableItems, setEditableItems] = useState<EditablePosItem[]>([]);
    const [deliveryCharges, setDeliveryCharges] = useState<number>(0);
    const [promoDiscount, setPromoDiscount] = useState<number>(0);
    const [clearRedFlag, setClearRedFlag] = useState<boolean>(true);
    const [triggerFbrSync, setTriggerFbrSync] = useState<boolean>(false);
    const [resolutionNote, setResolutionNote] = useState<string>("");

    const [searchQuery, setSearchQuery] = useState("");
    const [searchResults, setSearchResults] = useState<any[]>([]);
    const [isSearching, setIsSearching] = useState(false);
    const [isSaving, setIsSaving] = useState(false);

    useEffect(() => {
        if (!open || !order?.id) return;

        setSearchQuery("");
        setSearchResults([]);
        setResolutionNote("");
        setClearRedFlag(true);
        setTriggerFbrSync(false);

        const loadDetails = async () => {
            setIsLoadingOrder(true);
            try {
                const [orderRes, trRes] = await Promise.all([
                    authFetch(`/pos-sales/orders/${order.id}`),
                    authFetch(`/api/transfer-request?search=${encodeURIComponent(order.id)}`).catch(() => null),
                ]);

                const loaded = orderRes.ok && orderRes.data?.status ? orderRes.data.data : order;
                setFullOrder(loaded);

                if (trRes?.ok && Array.isArray(trRes.data?.data)) {
                    setTransfers(trRes.data.data);
                } else {
                    setTransfers([]);
                }

                const initialItems: EditablePosItem[] = (loaded.items || []).map((oi: any) => ({
                    itemId: oi.itemId,
                    barCode: oi.item?.barCode || "-",
                    sku: oi.item?.sku || "-",
                    description: oi.item?.description || "Unknown Item",
                    size: typeof oi.item?.size === "object" ? oi.item?.size?.name : oi.item?.size,
                    color: typeof oi.item?.color === "object" ? oi.item?.color?.name : oi.item?.color,
                    quantity: Number(oi.quantity || 1),
                    unitPrice: Number(oi.unitPrice || 0),
                    taxRate: Number(oi.taxPercent ?? oi.item?.taxRate1 ?? 18),
                }));
                setEditableItems(initialItems);

                const dcMatch = loaded.notes?.match(/Delivery Charges:\s*Rs\.?\s*([\d.,]+)/i);
                setDeliveryCharges(dcMatch?.[1] ? parseFloat(dcMatch[1].replace(/,/g, "")) || 0 : 0);

                const discMatch = loaded.notes?.match(/Discount:\s*Rs\.?\s*([\d.,]+)/i);
                setPromoDiscount(discMatch?.[1] ? parseFloat(discMatch[1].replace(/,/g, "")) || 0 : 0);
            } catch {
                toast.error("Failed to load order details");
            } finally {
                setIsLoadingOrder(false);
            }
        };

        loadDetails();
    }, [open, order?.id]);

    // Debounced ERP Item Search (barcode prioritized, includes all active ERP items)
    useEffect(() => {
        const q = searchQuery.trim();
        if (!q) {
            setSearchResults([]);
            return;
        }
        const timer = setTimeout(async () => {
            setIsSearching(true);
            try {
                const res = await authFetch("/pos-sales/lookup", {
                    params: { q, includeAll: "true" },
                });
                if (res.ok && res.data?.status) {
                    setSearchResults(res.data.data || []);
                }
            } catch {
                // ignore transient lookup failure
            } finally {
                setIsSearching(false);
            }
        }, 250);
        return () => clearTimeout(timer);
    }, [searchQuery]);

    const addErpItemToOrder = (erpItem: any, qty = 1, customUnitPrice?: number) => {
        const itemId = erpItem.id;
        const unitPrice =
            customUnitPrice !== undefined && customUnitPrice > 0
                ? customUnitPrice
                : Number(erpItem.unitPrice || erpItem.price || 0);

        setEditableItems((prev) => {
            const idx = prev.findIndex((p) => p.itemId === itemId);
            if (idx !== -1) {
                const copy = [...prev];
                copy[idx] = {
                    ...copy[idx],
                    quantity: copy[idx].quantity + qty,
                };
                return copy;
            }
            return [
                ...prev,
                {
                    itemId,
                    barCode: erpItem.barCode || erpItem.upc || "-",
                    sku: erpItem.sku || "-",
                    description: erpItem.description || erpItem.name || "Item",
                    size: typeof erpItem.size === "object" ? erpItem.size?.name : erpItem.size,
                    color: typeof erpItem.color === "object" ? erpItem.color?.name : erpItem.color,
                    quantity: qty,
                    unitPrice,
                    taxRate: Number(erpItem.taxRate1 ?? erpItem.taxPercent ?? 18),
                },
            ];
        });
    };

    const snapshot = fullOrder?.courierifySnapshot || order?.courierifySnapshot || null;
    const snapshotLines: any[] = snapshot?.items?.lines || [];
    const expectedCount =
        fullOrder?.expectedItemCount ??
        order?.expectedItemCount ??
        snapshot?.items?.count ??
        null;

    const currentTotalQty = editableItems.reduce((s, it) => s + Number(it.quantity || 0), 0);
    const itemsGrossSum = editableItems.reduce(
        (s, it) => s + Number(it.unitPrice || 0) * Number(it.quantity || 0),
        0,
    );
    const estimatedGrandTotal = Math.max(0, itemsGrossSum - promoDiscount + deliveryCharges);

    const targetReferenceTotal = useMemo(() => {
        if (snapshot?.money?.total) return Number(snapshot.money.total);
        return Number(fullOrder?.grandTotal || order?.grandTotal || 0);
    }, [snapshot, fullOrder, order]);

    const totalDiff = Math.round((estimatedGrandTotal - targetReferenceTotal) * 100) / 100;

    // Preview STN deltas vs current order items
    const stnDeltaPreview = useMemo(() => {
        const oldMap = new Map<string, { qty: number; label: string }>();
        for (const oi of fullOrder?.items || []) {
            const cur = oldMap.get(oi.itemId) || {
                qty: 0,
                label: oi.item?.barCode || oi.item?.sku || oi.itemId,
            };
            cur.qty += Number(oi.quantity || 0);
            oldMap.set(oi.itemId, cur);
        }
        const newMap = new Map<string, { qty: number; label: string }>();
        for (const ni of editableItems) {
            const cur = newMap.get(ni.itemId) || {
                qty: 0,
                label: ni.barCode || ni.sku || ni.itemId,
            };
            cur.qty += Number(ni.quantity || 0);
            newMap.set(ni.itemId, cur);
        }
        const allIds = new Set([...oldMap.keys(), ...newMap.keys()]);
        const diffs: Array<{ itemId: string; label: string; oldQty: number; newQty: number; delta: number }> = [];
        for (const id of allIds) {
            const o = oldMap.get(id);
            const n = newMap.get(id);
            const oldQty = o?.qty || 0;
            const newQty = n?.qty || 0;
            if (oldQty !== newQty) {
                diffs.push({
                    itemId: id,
                    label: n?.label || o?.label || id,
                    oldQty,
                    newQty,
                    delta: newQty - oldQty,
                });
            }
        }
        return diffs;
    }, [fullOrder?.items, editableItems]);

    const copyText = (txt: string) => {
        navigator.clipboard.writeText(txt);
        toast.success(`Copied "${txt}"`);
    };

    const handleSave = async () => {
        if (editableItems.length === 0) {
            toast.error("Please add at least one ERP item before saving.");
            return;
        }
        setIsSaving(true);
        try {
            const res = await authFetch(`/pos-sales/orders/${order.id}/reconcile-oms`, {
                method: "PATCH",
                body: {
                    items: editableItems.map((it) => ({
                        itemId: it.itemId,
                        quantity: Number(it.quantity),
                        unitPrice: Number(it.unitPrice),
                    })),
                    deliveryCharges,
                    promoDiscountGross: promoDiscount,
                    clearRedFlag,
                    triggerFbrSync,
                    resolutionNote: resolutionNote.trim() || undefined,
                },
            });

            if (res.ok && res.data?.status) {
                toast.success(res.data.message || "Order & TR/STN updated successfully");
                onSuccess();
                onOpenChange(false);
            } else {
                toast.error(res.data?.message || "Failed to reconcile order");
            }
        } catch {
            toast.error("Failed to save reconciled order");
        } finally {
            setIsSaving(false);
        }
    };

    const displayOrder = fullOrder || order;
    const isFbrSynced =
        displayOrder?.fbrStatus === "SYNCED" || Boolean(displayOrder?.fbrInvoiceNumber);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent noScroll className="sm:max-w-[1280px] w-[96vw] max-h-[92vh] flex flex-col p-0 gap-0">
                <DialogHeader className="px-6 py-4 pr-12 border-b shrink-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <DialogTitle className="flex items-center gap-2 text-lg font-bold">
                            <span>Edit & Reconcile OMS Order</span>
                            <Badge variant="outline" className="font-mono">
                                {displayOrder?.orderNumber}
                            </Badge>
                            {displayOrder?.referenceNumber && (
                                <Badge variant="secondary" className="font-mono">
                                    Ref: {displayOrder.referenceNumber}
                                </Badge>
                            )}
                            {displayOrder?.isRedFlagged && (
                                <Badge variant="destructive" className="gap-1">
                                    <AlertTriangle className="h-3 w-3" /> Red Flagged
                                </Badge>
                            )}
                        </DialogTitle>
                    </div>
                </DialogHeader>

                <ScrollArea className="flex-1 max-h-[calc(92vh-140px)]">
                    <div className="p-6 space-y-5">
                        {isLoadingOrder ? (
                            <div className="flex items-center justify-center py-12">
                                <Loader2 className="h-6 w-6 animate-spin text-primary mr-2" />
                                <span className="text-sm text-muted-foreground">Loading order & STN data...</span>
                            </div>
                        ) : (
                            <>
                                {displayOrder?.isRedFlagged && displayOrder?.redFlagReason && (
                                    <div className="rounded-xl border border-red-300 bg-red-50/80 dark:bg-red-950/30 p-3.5 flex items-start gap-3">
                                        <AlertTriangle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
                                        <div className="text-xs space-y-1">
                                            <p className="font-bold text-red-700 dark:text-red-400">
                                                Mismatch Detected ({displayOrder.items?.length || 0} matched vs Expected {displayOrder.expectedItemCount ?? "?"})
                                            </p>
                                            <p className="text-red-600/90 dark:text-red-300">{displayOrder.redFlagReason}</p>
                                        </div>
                                    </div>
                                )}

                                {isFbrSynced && (
                                    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 font-medium">
                                        This order is already fiscalized with FBR ({displayOrder.fbrInvoiceNumber}). Items cannot be edited.
                                    </div>
                                )}

                                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                                    {/* LEFT: Courierify Snapshot */}
                                    <div className="border rounded-xl p-4 bg-muted/20 space-y-3">
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex items-center gap-2">
                                                <ShoppingBag className="h-4 w-4 text-blue-600" />
                                                <h3 className="text-xs font-bold uppercase tracking-wider">
                                                    Courierify Webhook Snapshot
                                                </h3>
                                            </div>
                                        </div>

                                        {snapshotLines.length > 0 ? (
                                            <div className="space-y-2 max-h-[320px] overflow-y-auto pr-1">
                                                <div className="text-[11px] text-muted-foreground bg-background border rounded-lg px-3 py-2">
                                                    Courierify Count: <strong>{snapshot?.items?.count ?? snapshotLines.length}</strong>
                                                    {snapshot?.money?.total !== undefined && (
                                                        <span className="ml-3">Order Total: <strong>{formatCurrency(Number(snapshot.money.total))}</strong></span>
                                                    )}
                                                </div>
                                                {snapshotLines.map((line: any, idx: number) => {
                                                    const isSkipped = (snapshot?.unmatchedLines || []).some(
                                                        (u: any) =>
                                                            (u.barcode && u.barcode === line.barcode) ||
                                                            (u.sku && u.sku === line.sku && u.title === line.title),
                                                    );
                                                    return (
                                                        <div
                                                            key={idx}
                                                            className={cn(
                                                                "rounded-lg border p-2.5 text-xs bg-background space-y-1",
                                                                isSkipped && "border-red-300 bg-red-50/50",
                                                            )}
                                                        >
                                                            <div className="flex items-start justify-between gap-2">
                                                                <div className="min-w-0">
                                                                    <p className="font-semibold">{line.title}</p>
                                                                    {line.variantTitle && (
                                                                        <p className="text-[11px] text-muted-foreground">{line.variantTitle}</p>
                                                                    )}
                                                                </div>
                                                                <Badge variant={isSkipped ? "destructive" : "outline"} className="text-[10px] shrink-0">
                                                                    {isSkipped ? "Skipped" : "Matched"}
                                                                </Badge>
                                                            </div>
                                                            <div className="flex items-center justify-between font-mono text-[11px] pt-1">
                                                                <div className="flex items-center gap-2">
                                                                    <span>BC: <strong>{line.barcode || "NONE"}</strong></span>
                                                                    {line.barcode && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => copyText(line.barcode)}
                                                                            className="text-muted-foreground hover:text-foreground"
                                                                            title="Copy barcode"
                                                                        >
                                                                            <Copy className="h-3 w-3" />
                                                                        </button>
                                                                    )}
                                                                    <span className="text-muted-foreground">SKU: {line.sku || "-"}</span>
                                                                </div>
                                                                <span>{line.quantity} × {formatCurrency(Number(line.unitPrice || 0))}</span>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        ) : (
                                            <div className="text-xs text-muted-foreground py-8 text-center">
                                                No stored Courierify webhook snapshot for this order.
                                            </div>
                                        )}
                                    </div>

                                    {/* RIGHT: Editable ERP POS Items */}
                                    <div className="border rounded-xl p-4 space-y-3">
                                        <div className="flex items-center justify-between">
                                            <h3 className="text-xs font-bold uppercase tracking-wider">
                                                POS Order Items ({editableItems.length} {editableItems.length === 1 ? "Item" : "Items"} · Qty: {currentTotalQty})
                                            </h3>
                                            {expectedCount !== null && (
                                                <Badge
                                                    variant="outline"
                                                    className={cn(
                                                        "text-[10px]",
                                                        editableItems.length === expectedCount || currentTotalQty === expectedCount
                                                            ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                                                            : "border-red-300 bg-red-50 text-red-700",
                                                    )}
                                                >
                                                    Expected: {expectedCount}
                                                </Badge>
                                            )}
                                        </div>

                                        {/* Barcode / SKU Search */}
                                        <div className="relative">
                                            <Search className="h-3.5 w-3.5 absolute left-3 top-2.5 text-muted-foreground" />
                                            <Input
                                                placeholder="Scan or search ERP barcode / SKU / name to add item..."
                                                value={searchQuery}
                                                onChange={(e) => setSearchQuery(e.target.value)}
                                                disabled={isFbrSynced}
                                                className="pl-8 h-8 text-xs"
                                            />
                                            {isSearching && (
                                                <Loader2 className="h-3.5 w-3.5 animate-spin absolute right-3 top-2.5 text-muted-foreground" />
                                            )}
                                        </div>

                                        {searchResults.length > 0 && (
                                            <div className="border rounded-lg max-h-40 overflow-y-auto divide-y bg-background shadow-sm">
                                                {searchResults.map((item) => (
                                                    <div
                                                        key={item.id}
                                                        className="flex items-center justify-between px-3 py-1.5 text-xs hover:bg-muted/40"
                                                    >
                                                        <div className="min-w-0 pr-2">
                                                            <p className="font-semibold truncate">{item.description || item.name}</p>
                                                            <p className="text-[10px] font-mono text-muted-foreground">
                                                                BC: <strong className="text-foreground">{item.barCode || item.upc || "-"}</strong> | SKU: {item.sku} | {formatCurrency(Number(item.unitPrice || item.price || 0))}
                                                            </p>
                                                        </div>
                                                        <Button
                                                            size="sm"
                                                            variant="ghost"
                                                            className="h-6 px-2 text-xs text-primary"
                                                            onClick={() => {
                                                                addErpItemToOrder(item, 1);
                                                                setSearchQuery("");
                                                                setSearchResults([]);
                                                            }}
                                                        >
                                                            <Plus className="h-3 w-3 mr-1" /> Add
                                                        </Button>
                                                    </div>
                                                ))}
                                            </div>
                                        )}

                                        <div className="border rounded-lg overflow-x-auto max-h-[260px]">
                                            <Table>
                                                <TableHeader className="bg-muted/40">
                                                    <TableRow className="h-8">
                                                        <TableHead className="text-[10px] font-bold">Item / Barcode</TableHead>
                                                        <TableHead className="text-[10px] font-bold w-20 text-center">Qty</TableHead>
                                                        <TableHead className="text-[10px] font-bold w-28 text-right">Retail Price</TableHead>
                                                        <TableHead className="text-[10px] font-bold w-10"></TableHead>
                                                    </TableRow>
                                                </TableHeader>
                                                <TableBody>
                                                    {editableItems.length === 0 ? (
                                                        <TableRow>
                                                            <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-6">
                                                                No ERP items on this order. Search by barcode above to add items.
                                                            </TableCell>
                                                        </TableRow>
                                                    ) : (
                                                        editableItems.map((it, idx) => (
                                                            <TableRow key={it.itemId}>
                                                                <TableCell className="py-2">
                                                                    <p className="text-xs font-semibold leading-tight">{it.description}</p>
                                                                    <p className="text-[10px] font-mono text-muted-foreground">
                                                                        BC: {it.barCode} | {it.sku}
                                                                    </p>
                                                                </TableCell>
                                                                <TableCell className="py-2">
                                                                    <Input
                                                                        type="number"
                                                                        min={1}
                                                                        disabled={isFbrSynced}
                                                                        className="h-7 text-xs text-center font-mono"
                                                                        value={it.quantity}
                                                                        onChange={(e) => {
                                                                            const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                                                                            setEditableItems((prev) =>
                                                                                prev.map((row, i) =>
                                                                                    i === idx ? { ...row, quantity: val } : row,
                                                                                ),
                                                                            );
                                                                        }}
                                                                    />
                                                                </TableCell>
                                                                <TableCell className="py-2">
                                                                    <Input
                                                                        type="number"
                                                                        min={0}
                                                                        disabled={isFbrSynced}
                                                                        className="h-7 text-xs text-right font-mono"
                                                                        value={it.unitPrice}
                                                                        onChange={(e) => {
                                                                            const val = Math.max(0, parseFloat(e.target.value) || 0);
                                                                            setEditableItems((prev) =>
                                                                                prev.map((row, i) =>
                                                                                    i === idx ? { ...row, unitPrice: val } : row,
                                                                                ),
                                                                            );
                                                                        }}
                                                                    />
                                                                </TableCell>
                                                                <TableCell className="py-2 text-right">
                                                                    <button
                                                                        type="button"
                                                                        disabled={isFbrSynced}
                                                                        onClick={() =>
                                                                            setEditableItems((prev) =>
                                                                                prev.filter((_, i) => i !== idx),
                                                                            )
                                                                        }
                                                                        className="text-muted-foreground hover:text-destructive"
                                                                    >
                                                                        <Trash2 className="h-3.5 w-3.5" />
                                                                    </button>
                                                                </TableCell>
                                                            </TableRow>
                                                        ))
                                                    )}
                                                </TableBody>
                                            </Table>
                                        </div>

                                        {/* Totals & Charges */}
                                        <div className="grid grid-cols-2 gap-3 pt-1">
                                            <div>
                                                <Label className="text-[10px] uppercase text-muted-foreground">Delivery Charges (Rs.)</Label>
                                                <Input
                                                    type="number"
                                                    min={0}
                                                    disabled={isFbrSynced}
                                                    className="h-8 text-xs font-mono mt-1"
                                                    value={deliveryCharges}
                                                    onChange={(e) => setDeliveryCharges(Math.max(0, parseFloat(e.target.value) || 0))}
                                                />
                                            </div>
                                            <div>
                                                <Label className="text-[10px] uppercase text-muted-foreground">Promo Discount (Rs.)</Label>
                                                <Input
                                                    type="number"
                                                    min={0}
                                                    disabled={isFbrSynced}
                                                    className="h-8 text-xs font-mono mt-1"
                                                    value={promoDiscount}
                                                    onChange={(e) => setPromoDiscount(Math.max(0, parseFloat(e.target.value) || 0))}
                                                />
                                            </div>
                                        </div>

                                        <div className="rounded-lg bg-muted/40 p-3 text-xs space-y-1 font-mono">
                                            <div className="flex justify-between">
                                                <span>New Estimated Total:</span>
                                                <span className="font-bold text-foreground">{formatCurrency(estimatedGrandTotal)}</span>
                                            </div>
                                            <div className="flex justify-between text-muted-foreground">
                                                <span>Shopify / Target Total:</span>
                                                <span>{formatCurrency(targetReferenceTotal)}</span>
                                            </div>
                                            <div className="flex justify-between pt-1 border-t">
                                                <span>Difference:</span>
                                                <span
                                                    className={cn(
                                                        "font-bold",
                                                        Math.abs(totalDiff) <= 5 ? "text-emerald-600" : "text-amber-600",
                                                    )}
                                                >
                                                    {Math.abs(totalDiff) <= 5 ? "Matched ✓" : formatCurrency(totalDiff)}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <Separator />

                                {/* TR/STN & Stock Impact Preview */}
                                <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 dark:bg-indigo-950/20 p-4 space-y-2">
                                    <div className="flex items-center justify-between">
                                        <div className="flex items-center gap-2 text-xs font-bold text-indigo-700 dark:text-indigo-300 uppercase tracking-wider">
                                            <Truck className="h-4 w-4" /> TR / STN & Stock Impact
                                        </div>
                                        <div className="flex flex-wrap gap-1.5">
                                            {transfers.length > 0 ? (
                                                transfers.map((tr) => (
                                                    <Badge key={tr.id} variant="outline" className="font-mono text-[10px] bg-background">
                                                        {tr.requestNo} ({tr.transferType === "WAREHOUSE_TO_OUTLET" ? "Outbound" : "Return"})
                                                    </Badge>
                                                ))
                                            ) : (
                                                <Badge variant="outline" className="text-[10px] bg-background">
                                                    {["booked", "delivered"].includes(String(displayOrder?.status || "").toLowerCase())
                                                        ? "New Outbound TR/STN will be generated"
                                                        : "Pending shipment (TR/STN creates on booking)"}
                                                </Badge>
                                            )}
                                        </div>
                                    </div>

                                    {stnDeltaPreview.length > 0 ? (
                                        <div className="flex flex-wrap gap-2 pt-1">
                                            {stnDeltaPreview.map((d) => (
                                                <Badge
                                                    key={d.itemId}
                                                    variant="outline"
                                                    className={cn(
                                                        "font-mono text-[10px]",
                                                        d.delta > 0
                                                            ? "bg-emerald-50 text-emerald-700 border-emerald-300"
                                                            : "bg-amber-50 text-amber-700 border-amber-300",
                                                    )}
                                                >
                                                    {d.label}: {d.oldQty} → {d.newQty} ({d.delta > 0 ? `+${d.delta}` : d.delta} WH-KHI Out)
                                                </Badge>
                                            ))}
                                        </div>
                                    ) : (
                                        <p className="text-[11px] text-muted-foreground">
                                            No item quantity changes compared to current POS order.
                                        </p>
                                    )}
                                </div>

                                {/* Resolution Options */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                                    <div className="space-y-2.5">
                                        {displayOrder?.isRedFlagged && (
                                            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                                                <Checkbox
                                                    checked={clearRedFlag}
                                                    onCheckedChange={(v) => setClearRedFlag(Boolean(v))}
                                                />
                                                Clear Red Flag after saving
                                            </label>
                                        )}
                                        {!isFbrSynced && ["booked", "delivered", "completed"].includes(String(displayOrder?.status || "").toLowerCase()) && (
                                            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                                                <Checkbox
                                                    checked={triggerFbrSync}
                                                    onCheckedChange={(v) => setTriggerFbrSync(Boolean(v))}
                                                />
                                                Submit invoice to FBR immediately after saving
                                            </label>
                                        )}
                                    </div>
                                    <div>
                                        <Label className="text-[10px] uppercase text-muted-foreground">Audit Note (Optional)</Label>
                                        <Input
                                            placeholder="e.g., Added missing Quarter Zipper after barcode fix"
                                            value={resolutionNote}
                                            onChange={(e) => setResolutionNote(e.target.value)}
                                            className="h-8 text-xs mt-1"
                                        />
                                    </div>
                                </div>
                            </>
                        )}
                    </div>
                </ScrollArea>

                <DialogFooter className="px-6 py-3 border-t bg-muted/20 shrink-0 gap-2">
                    <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={isSaving}>
                        Cancel
                    </Button>
                    <Button
                        onClick={handleSave}
                        disabled={isSaving || isLoadingOrder || isFbrSynced || editableItems.length === 0}
                        className="gap-2"
                    >
                        {isSaving ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                            <CheckCircle2 className="h-4 w-4" />
                        )}
                        Save & Update Order + TR/STN
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
