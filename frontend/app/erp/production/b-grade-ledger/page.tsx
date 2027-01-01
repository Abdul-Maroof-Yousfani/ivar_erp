"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  productionApi,
  supplierApi,
  warehouseApi,
  BGradeInventoryItem,
  Supplier,
  Warehouse,
} from "@/lib/api";
import { toast } from "sonner";
import {
  RefreshCw,
  Search,
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  Layers,
  ArrowUpRight,
} from "lucide-react";

const fmtMoney = (n: number) =>
  `Rs ${Number(n || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const B_GRADE_REF_LABELS: Record<string, string> = {
  PRODUCTION_B_GRADE: "Production Batch (B-Grade In)",
  B_GRADE_REFRESH_SEND: "Dispatched for Refresh",
  B_GRADE_REFRESH_OUT: "Direct Refresh Out",
  B_GRADE_REFRESH_RETURN: "Returned as Defective B-Grade",
  B_GRADE_REFRESH_CANCEL: "Refresh Order Cancelled (In)",
};

type BGradeLedgerData = Awaited<ReturnType<typeof productionApi.getBGradeLedger>>;

export default function BGradeStockLedgerPage() {
  const [ledger, setLedger] = useState<BGradeLedgerData | null>(null);
  const [inventory, setInventory] = useState<BGradeInventoryItem[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState("");
  const [supplierId, setSupplierId] = useState("all");
  const [warehouseId, setWarehouseId] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  useEffect(() => {
    Promise.all([
      supplierApi.getAll().catch(() => ({ data: [] })),
      warehouseApi.getAll().catch(() => []),
    ]).then(([supRes, whRes]) => {
      setSuppliers(Array.isArray(supRes?.data) ? supRes.data : Array.isArray(supRes) ? supRes : []);
      setWarehouses(Array.isArray(whRes) ? whRes : []);
    });
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ledgerRes, invRes] = await Promise.all([
        productionApi.getBGradeLedger({
          supplierId: supplierId !== "all" ? supplierId : undefined,
          warehouseId: warehouseId !== "all" ? warehouseId : undefined,
          from: fromDate || undefined,
          to: toDate || undefined,
          search: search || undefined,
        }),
        productionApi.getBGradeInventory().catch(() => []),
      ]);
      setLedger(ledgerRes);
      setInventory(Array.isArray(invRes) ? invRes : []);
    } catch (error) {
      console.error("Failed to load B-Grade Stock Ledger:", error);
      toast.error("Failed to load B-Grade Stock Ledger");
    } finally {
      setLoading(false);
    }
  }, [supplierId, warehouseId, fromDate, toDate, search]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const entries = ledger?.entries || [];

  return (
    <div className="flex-1 space-y-6 p-6 max-w-[1600px] mx-auto">
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            B-Grade Stock Ledger
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Dedicated chronological ledger for B-Grade defective garments — Production In, Refresh Dispatches Out, Returned B-Grade In, and Running Stock &amp; Valuation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button onClick={loadData} variant="outline" size="icon" className="h-9 w-9 shrink-0" title="Refresh">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </Button>
          <Button asChild variant="outline" className="h-9 px-3.5 whitespace-nowrap font-medium">
            <Link href="/erp/production/b-grade-refresh">
              B-Grade Refresh <ArrowUpRight className="h-3.5 w-3.5 ml-1.5" />
            </Link>
          </Button>
          <Button asChild variant="outline" className="h-9 px-3.5 whitespace-nowrap font-medium">
            <Link href="/erp/production">
              Production <ArrowUpRight className="h-3.5 w-3.5 ml-1.5" />
            </Link>
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card className="border-l-4 border-l-emerald-500">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-xs uppercase text-muted-foreground">Total B-Grade In (Received)</CardTitle>
            <ArrowDownCircle className="h-4 w-4 text-emerald-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-emerald-600">
              {(ledger?.summary.totalInQty || 0).toLocaleString()} pcs
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Valuation In: {fmtMoney(ledger?.summary.totalInValuation || 0)}
            </p>
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-red-500">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-xs uppercase text-muted-foreground">Dispatched / Refreshed Out</CardTitle>
            <ArrowUpCircle className="h-4 w-4 text-red-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-red-600">
              {(ledger?.summary.totalOutQty || 0).toLocaleString()} pcs
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Valuation Out: {fmtMoney(ledger?.summary.totalOutValuation || 0)}
            </p>
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-amber-500">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-xs uppercase text-muted-foreground">Closing B-Grade Stock</CardTitle>
            <AlertTriangle className="h-4 w-4 text-amber-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-amber-600">
              {(ledger?.summary.closingQty || 0).toLocaleString()} pcs
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Closing Valuation (50% Cost): {fmtMoney(ledger?.summary.closingValuation || 0)}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="text-xs text-muted-foreground mb-1 block">Search</label>
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search SKU, Batch/Order #, Vendor..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8 h-9 text-xs"
              />
            </div>
          </div>
          <div>
            <label className="text-xs text-muted-foreground mb-1 block">Vendor</label>
            <Select value={supplierId} onValueChange={setSupplierId}>
              <SelectTrigger className="h-9 text-xs">
                <SelectValue placeholder="All Vendors" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Vendors</SelectItem>
                {suppliers.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs text-muted-foreground mb-1 block">Warehouse</label>
            <Select value={warehouseId} onValueChange={setWarehouseId}>
              <SelectTrigger className="h-9 text-xs">
                <SelectValue placeholder="All Warehouses" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Warehouses</SelectItem>
                {warehouses.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs text-muted-foreground mb-1 block">From Date</label>
            <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="h-9 text-xs" />
          </div>
          <div>
            <label className="text-xs text-muted-foreground mb-1 block">To Date</label>
            <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="h-9 text-xs" />
          </div>
        </CardContent>
      </Card>

      {/* Tabs */}
      <Tabs defaultValue="ledger" className="space-y-4">
        <TabsList className="bg-muted/60 p-1">
          <TabsTrigger value="ledger" className="text-xs font-medium">
            <Layers className="h-3.5 w-3.5 mr-1.5" />
            B-Grade Transaction Ledger ({entries.length})
          </TabsTrigger>
          <TabsTrigger value="batches" className="text-xs font-medium">
            <AlertTriangle className="h-3.5 w-3.5 mr-1.5" />
            Batch-Wise B-Grade Stock ({inventory.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="ledger">
          <Card>
            <CardHeader className="py-3 px-4 border-b">
              <CardTitle className="text-sm font-bold">Chronological B-Grade Stock &amp; Valuation Ledger</CardTitle>
              <CardDescription className="text-xs">
                Every B-Grade inbound and outbound movement with running piece balance and 50% valuation balance.
              </CardDescription>
            </CardHeader>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow className="text-xs">
                    <TableHead className="font-semibold">Date</TableHead>
                    <TableHead className="font-semibold">Article (SKU)</TableHead>
                    <TableHead className="font-semibold">Vendor</TableHead>
                    <TableHead className="font-semibold">Source &amp; Ref</TableHead>
                    <TableHead className="font-semibold">Warehouse</TableHead>
                    <TableHead className="text-right font-semibold text-emerald-700">Qty In</TableHead>
                    <TableHead className="text-right font-semibold text-red-600">Qty Out</TableHead>
                    <TableHead className="text-right font-semibold">B-Unit Value</TableHead>
                    <TableHead className="text-right font-semibold text-emerald-700">In Value</TableHead>
                    <TableHead className="text-right font-semibold text-red-600">Out Value</TableHead>
                    <TableHead className="text-right font-semibold">Running Qty</TableHead>
                    <TableHead className="text-right font-semibold text-amber-700">Running Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? (
                    <TableRow>
                      <TableCell colSpan={12} className="text-center py-10 text-muted-foreground">
                        <RefreshCw className="h-5 w-5 animate-spin mx-auto mb-2 text-amber-500" />
                        Loading B-Grade ledger...
                      </TableCell>
                    </TableRow>
                  ) : entries.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={12} className="text-center py-12 text-muted-foreground">
                        No B-Grade stock movements found.
                      </TableCell>
                    </TableRow>
                  ) : (
                    entries.map((row) => (
                      <TableRow key={row.id} className="text-xs hover:bg-muted/20">
                        <TableCell className="whitespace-nowrap tabular-nums">
                          {new Date(row.createdAt).toLocaleDateString("en-PK")}
                        </TableCell>
                        <TableCell>
                          <div className="font-mono font-semibold">
                            {row.sku} {row.sizeName ? `(${row.sizeName})` : ""}
                          </div>
                          <div className="text-[11px] text-muted-foreground truncate max-w-[170px]">{row.description}</div>
                        </TableCell>
                        <TableCell>
                          {row.supplier ? (
                            <div>
                              <span className="font-medium">{row.supplier.name}</span>
                              <span className="block text-[10px] text-muted-foreground font-mono">[{row.supplier.code}]</span>
                            </div>
                          ) : (
                            "—"
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[10px] mb-0.5">
                            {B_GRADE_REF_LABELS[row.referenceType] || row.referenceType}
                          </Badge>
                          <div className="font-mono text-[11px] text-indigo-600 font-semibold">{row.referenceNumber}</div>
                        </TableCell>
                        <TableCell>{row.warehouseName || "—"}</TableCell>
                        <TableCell className="text-right tabular-nums font-semibold text-emerald-700">
                          {row.qtyIn > 0 ? `+${row.qtyIn.toLocaleString()} pcs` : "—"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums font-semibold text-red-600">
                          {row.qtyOut > 0 ? `-${row.qtyOut.toLocaleString()} pcs` : "—"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">
                          {fmtMoney(row.unitValue)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-emerald-700">
                          {row.inValue > 0 ? fmtMoney(row.inValue) : "—"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-red-600">
                          {row.outValue > 0 ? fmtMoney(row.outValue) : "—"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums font-bold">
                          {row.runningQty.toLocaleString()} pcs
                        </TableCell>
                        <TableCell className="text-right tabular-nums font-bold text-amber-700">
                          {fmtMoney(row.runningValuation)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="batches">
          <Card>
            <CardHeader className="py-3 px-4 border-b">
              <CardTitle className="text-sm font-bold">Batch-Wise Current B-Grade Stock Balance</CardTitle>
            </CardHeader>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow className="text-xs">
                    <TableHead className="font-semibold">Batch #</TableHead>
                    <TableHead className="font-semibold">Article</TableHead>
                    <TableHead className="font-semibold">CMT Vendor</TableHead>
                    <TableHead className="font-semibold">B-Grade WH</TableHead>
                    <TableHead className="text-right font-semibold">Total B</TableHead>
                    <TableHead className="text-right font-semibold">Refreshed</TableHead>
                    <TableHead className="text-right font-semibold text-amber-700">Remaining B</TableHead>
                    <TableHead className="text-right font-semibold">B-Unit Value</TableHead>
                    <TableHead className="text-right font-semibold">Remaining Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {inventory.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center py-8 text-muted-foreground text-xs">
                        No batch-level B-grade inventory found.
                      </TableCell>
                    </TableRow>
                  ) : (
                    inventory.map((it) => (
                      <TableRow key={it.id} className="text-xs">
                        <TableCell className="font-mono font-semibold text-indigo-700">{it.batchNumber}</TableCell>
                        <TableCell>
                          <div className="font-mono font-semibold">
                            {it.articleItem?.sku} {it.sizeName ? `(${it.sizeName})` : ""}
                          </div>
                          <div className="text-[11px] text-muted-foreground">{it.articleItem?.description}</div>
                        </TableCell>
                        <TableCell>{it.supplier?.name || "—"}</TableCell>
                        <TableCell>{it.bGradeWarehouse?.name || "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{it.qtyBGradeTotal} pcs</TableCell>
                        <TableCell className="text-right tabular-nums">{it.qtyRefreshed} pcs</TableCell>
                        <TableCell className="text-right tabular-nums font-bold text-amber-700">
                          {it.qtyRemainingBGrade} pcs
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{fmtMoney(it.bUnitValue)}</TableCell>
                        <TableCell className="text-right tabular-nums font-bold">
                          {fmtMoney(it.remainingValuation)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
