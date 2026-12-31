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
import { PermissionGuard } from "@/components/auth/permission-guard";
import {
  fabricVendorTrackerApi,
  supplierApi,
  warehouseApi,
  Supplier,
  Warehouse,
} from "@/lib/api";
import { toast } from "sonner";
import {
  RefreshCw,
  Search,
  Scissors,
  Package,
  Building2,
  ArrowDownCircle,
  ArrowUpCircle,
  Layers,
  ArrowUpRight,
} from "lucide-react";

const fmtMoney = (n: number) =>
  `Rs ${Number(n || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const REF_LABELS: Record<string, string> = {
  PURCHASE_INVOICE: "Purchase Invoice",
  PURCHASE_INVOICE_CANCEL: "PI Cancelled",
  GRN: "GRN",
  PURCHASE_RETURN_PI: "Purchase Return (PI)",
  PURCHASE_RETURN_GRN: "Purchase Return (GRN)",
  PURCHASE_RETURN_LC: "Purchase Return (LC)",
  FABRIC_ISSUE: "Issued to Vendor (Fabric)",
  FABRIC_RETURN: "Returned by Vendor (Fabric)",
  ACCESSORY_ISSUE: "Issued to Vendor (Accessory)",
  ACCESSORY_RETURN: "Returned by Vendor (Accessory)",
  PRODUCTION_FABRIC_CONSUMPTION: "Production Consumed",
  PRODUCTION_ACCESSORY_CONSUMPTION: "Production Accessory Consumed",
  FABRIC_ISSUE_REVERSION: "Issue Reverted",
  FABRIC_RETURN_REVERSION: "Return Reverted",
  ACCESSORY_ISSUE_REVERSION: "Accessory Issue Reverted",
  ACCESSORY_RETURN_REVERSION: "Accessory Return Reverted",
  OPENING_BALANCE: "Opening Balance",
  ADJUSTMENT: "Adjustment",
};

type LedgerData = Awaited<ReturnType<typeof fabricVendorTrackerApi.getLedger>>;
type VendorSummaryData = Awaited<ReturnType<typeof fabricVendorTrackerApi.getVendorSummary>>;

export default function FabricAccessoriesLedgerPage() {
  const [activeTab, setActiveTab] = useState<"vendor-summary" | "fabric-ledger" | "accessory-ledger">("vendor-summary");
  const [search, setSearch] = useState("");
  const [supplierId, setSupplierId] = useState("all");
  const [warehouseId, setWarehouseId] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);

  const [vendorSummary, setVendorSummary] = useState<VendorSummaryData | null>(null);
  const [fabricLedger, setFabricLedger] = useState<LedgerData | null>(null);
  const [accessoryLedger, setAccessoryLedger] = useState<LedgerData | null>(null);
  const [loading, setLoading] = useState(true);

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
      const common = {
        supplierId: supplierId !== "all" ? supplierId : undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        search: search || undefined,
      };
      const wh = warehouseId !== "all" ? warehouseId : undefined;

      const [vs, fl, al] = await Promise.all([
        fabricVendorTrackerApi.getVendorSummary({ ...common, type: "ALL" }),
        fabricVendorTrackerApi.getLedger({ ...common, warehouseId: wh, type: "FABRIC" }),
        fabricVendorTrackerApi.getLedger({ ...common, warehouseId: wh, type: "ACCESSORY" }),
      ]);

      setVendorSummary(vs);
      setFabricLedger(fl);
      setAccessoryLedger(al);
    } catch (error) {
      console.error("Failed to load Fabric & Accessories Ledger:", error);
      toast.error("Failed to load Fabric & Accessories ledger data");
    } finally {
      setLoading(false);
    }
  }, [supplierId, warehouseId, fromDate, toDate, search]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const renderLedgerTable = (ledger: LedgerData | null, emptyText: string) => {
    const entries = ledger?.entries || [];
    return (
      <div className="overflow-x-auto">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow>
              <TableHead className="font-semibold">Date</TableHead>
              <TableHead className="font-semibold">Item (SKU)</TableHead>
              <TableHead className="font-semibold">Vendor / Party</TableHead>
              <TableHead className="font-semibold">Source & Ref</TableHead>
              <TableHead className="font-semibold">Warehouse</TableHead>
              <TableHead className="text-right font-semibold text-emerald-700">Qty In</TableHead>
              <TableHead className="text-right font-semibold text-red-600">Qty Out</TableHead>
              <TableHead className="text-right font-semibold">Rate</TableHead>
              <TableHead className="text-right font-semibold text-emerald-700">Debit (PKR)</TableHead>
              <TableHead className="text-right font-semibold text-red-600">Credit (PKR)</TableHead>
              <TableHead className="text-right font-semibold">Bal Qty</TableHead>
              <TableHead className="text-right font-semibold">Bal Value (PKR)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={12} className="text-center py-10 text-muted-foreground">
                  <RefreshCw className="h-5 w-5 animate-spin mx-auto mb-2 text-indigo-500" />
                  Loading ledger entries...
                </TableCell>
              </TableRow>
            ) : entries.length === 0 ? (
              <TableRow>
                <TableCell colSpan={12} className="text-center py-12 text-muted-foreground">
                  {emptyText}
                </TableCell>
              </TableRow>
            ) : (
              entries.map((row) => (
                <TableRow key={row.id} className="hover:bg-muted/20 text-xs">
                  <TableCell className="whitespace-nowrap tabular-nums">
                    <div>{new Date(row.createdAt).toLocaleDateString("en-PK")}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {new Date(row.createdAt).toLocaleTimeString("en-PK", { hour: "2-digit", minute: "2-digit" })}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="font-mono font-semibold">{row.sku}</div>
                    <div className="text-[11px] text-muted-foreground truncate max-w-[170px]">{row.description}</div>
                  </TableCell>
                  <TableCell>
                    {row.supplier ? (
                      <div>
                        <span className="font-medium">{row.supplier.name}</span>
                        <span className="block text-[10px] text-muted-foreground font-mono">[{row.supplier.code}]</span>
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-[10px] font-mono mb-0.5">
                      {REF_LABELS[row.referenceType] || row.referenceType}
                    </Badge>
                    <div className="font-mono text-[11px] text-indigo-600 font-semibold">{row.referenceNumber}</div>
                  </TableCell>
                  <TableCell className="text-xs">{row.warehouseName || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums font-semibold text-emerald-700">
                    {row.qtyIn > 0 ? `+${row.qtyIn.toLocaleString()} ${row.uom}` : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-semibold text-red-600">
                    {row.qtyOut > 0 ? `-${row.qtyOut.toLocaleString()} ${row.uom}` : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {row.unitRate > 0 ? row.unitRate.toLocaleString("en-PK", { minimumFractionDigits: 2 }) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-medium text-emerald-700">
                    {row.debitValue > 0 ? fmtMoney(row.debitValue) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-medium text-red-600">
                    {row.creditValue > 0 ? fmtMoney(row.creditValue) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-bold">
                    {row.runningQty.toLocaleString()} {row.uom}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-bold text-indigo-700">
                    {fmtMoney(row.runningValue)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    );
  };

  return (
    <PermissionGuard permissions={["erp.inventory.view", "erp.inventory.stock-ledger.read"]}>
      <div className="flex-1 space-y-6 p-6 max-w-[1600px] mx-auto">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              Fabric &amp; Accessories Ledger
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Track Fabric &amp; Accessories purchases, vendor-wise issues (quantity &amp; PKR amount), returns, production consumption, and closing balances.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button onClick={loadData} variant="outline" size="icon" className="h-9 w-9 shrink-0" title="Refresh">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </Button>
            <Button asChild variant="outline" className="h-9 px-3.5 whitespace-nowrap font-medium">
              <Link href="/erp/inventory/fabric-vendor-tracker">
                Vendor Tracker <ArrowUpRight className="h-3.5 w-3.5 ml-1.5" />
              </Link>
            </Button>
            <Button asChild variant="outline" className="h-9 px-3.5 whitespace-nowrap font-medium">
              <Link href="/erp/production">
                Production <ArrowUpRight className="h-3.5 w-3.5 ml-1.5" />
              </Link>
            </Button>
          </div>
        </div>

        {/* Summary KPI Cards */}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Card className="border-l-4 border-l-indigo-500">
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-xs uppercase text-muted-foreground">Total Issued to Vendors</CardTitle>
              <ArrowUpCircle className="h-4 w-4 text-indigo-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold tabular-nums">
                {fmtMoney(vendorSummary?.totals.totalIssuedAmount || 0)}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Qty Issued: {(vendorSummary?.totals.totalIssuedQty || 0).toLocaleString()} units
              </p>
            </CardContent>
          </Card>

          <Card className="border-l-4 border-l-amber-500">
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-xs uppercase text-muted-foreground">Pending With Vendors (WIP)</CardTitle>
              <Building2 className="h-4 w-4 text-amber-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold tabular-nums text-amber-600">
                {fmtMoney(vendorSummary?.totals.totalRemainingAmount || 0)}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Returned: {fmtMoney(vendorSummary?.totals.totalReturnedAmount || 0)}
              </p>
            </CardContent>
          </Card>

          <Card className="border-l-4 border-l-emerald-500">
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-xs uppercase text-muted-foreground">Fabric Closing Stock</CardTitle>
              <Scissors className="h-4 w-4 text-emerald-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold tabular-nums text-emerald-600">
                {fmtMoney(fabricLedger?.summary.closingValue || 0)}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Qty: {(fabricLedger?.summary.closingQty || 0).toLocaleString()} (In: {(fabricLedger?.summary.totalInQty || 0).toLocaleString()})
              </p>
            </CardContent>
          </Card>

          <Card className="border-l-4 border-l-blue-500">
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-xs uppercase text-muted-foreground">Accessories Closing Stock</CardTitle>
              <Package className="h-4 w-4 text-blue-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold tabular-nums text-blue-600">
                {fmtMoney(accessoryLedger?.summary.closingValue || 0)}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Qty: {(accessoryLedger?.summary.closingQty || 0).toLocaleString()} (In: {(accessoryLedger?.summary.totalInQty || 0).toLocaleString()})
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
                  placeholder="Search SKU, Tracker #, Vendor..."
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

        {/* Main Tabs */}
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as any)} className="space-y-4">
          <TabsList className="bg-muted/60 p-1">
            <TabsTrigger value="vendor-summary" className="text-xs font-medium">
              <Building2 className="h-3.5 w-3.5 mr-1.5" />
              Vendor-Wise Issue Statement ({vendorSummary?.rows.length || 0})
            </TabsTrigger>
            <TabsTrigger value="fabric-ledger" className="text-xs font-medium">
              <Scissors className="h-3.5 w-3.5 mr-1.5" />
              Fabric Ledger ({fabricLedger?.entries.length || 0})
            </TabsTrigger>
            <TabsTrigger value="accessory-ledger" className="text-xs font-medium">
              <Package className="h-3.5 w-3.5 mr-1.5" />
              Accessories Ledger ({accessoryLedger?.entries.length || 0})
            </TabsTrigger>
          </TabsList>

          {/* Tab 1: Vendor-Wise Issue Statement (Qty & Amount) */}
          <TabsContent value="vendor-summary" className="space-y-4">
            <Card>
              <CardHeader className="py-3 px-4 border-b">
                <CardTitle className="text-sm font-bold">Vendor Totals (Fabric + Accessories Combined)</CardTitle>
                <CardDescription className="text-xs">
                  Summary per vendor showing Issued, Consumed, Returned, Shortage, and Balance values in PKR.
                </CardDescription>
              </CardHeader>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="text-xs">
                      <TableHead className="font-semibold">Vendor</TableHead>
                      <TableHead className="text-right font-semibold">Fabric Issued</TableHead>
                      <TableHead className="text-right font-semibold">Accessories Issued</TableHead>
                      <TableHead className="text-right font-semibold">Total Issued (PKR)</TableHead>
                      <TableHead className="text-right font-semibold text-blue-600">Consumed (PKR)</TableHead>
                      <TableHead className="text-right font-semibold text-emerald-700">Returned (PKR)</TableHead>
                      <TableHead className="text-right font-semibold text-red-600">Shortage (PKR)</TableHead>
                      <TableHead className="text-right font-semibold text-amber-700">Remaining With Vendor (PKR)</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(vendorSummary?.vendors || []).length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={8} className="text-center py-8 text-muted-foreground text-xs">
                          No vendor issue records found.
                        </TableCell>
                      </TableRow>
                    ) : (
                      (vendorSummary?.vendors || []).map((v) => (
                        <TableRow key={v.supplierId} className="text-xs">
                          <TableCell>
                            <div className="font-semibold">{v.supplierName}</div>
                            <div className="text-[10px] text-muted-foreground font-mono">[{v.supplierCode}] • {v.issueCount} lines</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <div>{v.fabricIssuedQty.toLocaleString()}</div>
                            <div className="text-[10px] text-muted-foreground">{fmtMoney(v.fabricIssuedAmount)}</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <div>{v.accessoryIssuedQty.toLocaleString()}</div>
                            <div className="text-[10px] text-muted-foreground">{fmtMoney(v.accessoryIssuedAmount)}</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums font-bold">{fmtMoney(v.totalIssuedAmount)}</TableCell>
                          <TableCell className="text-right tabular-nums text-blue-600">{fmtMoney(v.totalUsedAmount)}</TableCell>
                          <TableCell className="text-right tabular-nums text-emerald-700">{fmtMoney(v.totalReturnedAmount)}</TableCell>
                          <TableCell className="text-right tabular-nums text-red-600">{fmtMoney(v.totalShortageAmount)}</TableCell>
                          <TableCell className="text-right tabular-nums font-bold text-amber-700">
                            {fmtMoney(v.totalRemainingAmount)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </Card>

            <Card>
              <CardHeader className="py-3 px-4 border-b">
                <CardTitle className="text-sm font-bold">Detailed Vendor Issue Lines (Quantity &amp; Amount Wise)</CardTitle>
              </CardHeader>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="text-xs">
                      <TableHead className="font-semibold">Tracker #</TableHead>
                      <TableHead className="font-semibold">Type</TableHead>
                      <TableHead className="font-semibold">Vendor</TableHead>
                      <TableHead className="font-semibold">Item (SKU)</TableHead>
                      <TableHead className="text-right font-semibold">Rate</TableHead>
                      <TableHead className="text-right font-semibold">Issued (Qty / Rs)</TableHead>
                      <TableHead className="text-right font-semibold">Used (Qty / Rs)</TableHead>
                      <TableHead className="text-right font-semibold">Returned (Qty / Rs)</TableHead>
                      <TableHead className="text-right font-semibold text-amber-700">Balance (Qty / Rs)</TableHead>
                      <TableHead className="font-semibold">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(vendorSummary?.rows || []).length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={10} className="text-center py-8 text-muted-foreground text-xs">
                          No detailed issue lines found.
                        </TableCell>
                      </TableRow>
                    ) : (
                      (vendorSummary?.rows || []).map((r) => (
                        <TableRow key={r.id} className="text-xs">
                          <TableCell className="font-mono font-semibold text-indigo-700">
                            <div>{r.trackerNumber}</div>
                            <div className="text-[10px] text-muted-foreground">{new Date(r.issueDate).toLocaleDateString("en-PK")}</div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={r.materialType === "FABRIC" ? "bg-indigo-50 text-indigo-700" : "bg-blue-50 text-blue-700"}>
                              {r.materialType}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="font-medium">{r.supplierName}</div>
                            <div className="text-[10px] text-muted-foreground font-mono">[{r.supplierCode}]</div>
                          </TableCell>
                          <TableCell>
                            <div className="font-mono font-semibold">{r.sku}</div>
                            <div className="text-[11px] text-muted-foreground truncate max-w-[160px]">{r.description}</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{fmtMoney(r.unitCost)}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            <div className="font-semibold">{r.qtyIssued.toLocaleString()} {r.uom}</div>
                            <div className="text-[11px] text-indigo-700 font-medium">{fmtMoney(r.issuedAmount)}</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <div>{r.qtyUsed.toLocaleString()} {r.uom}</div>
                            <div className="text-[10px] text-muted-foreground">{fmtMoney(r.usedAmount)}</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <div>{r.qtyReturned.toLocaleString()} {r.uom}</div>
                            <div className="text-[10px] text-muted-foreground">{fmtMoney(r.returnedAmount)}</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums font-semibold text-amber-700">
                            <div>{r.qtyRemaining.toLocaleString()} {r.uom}</div>
                            <div className="text-[11px]">{fmtMoney(r.remainingAmount)}</div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-[10px]">{r.status}</Badge>
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </Card>
          </TabsContent>

          {/* Tab 2: Fabric Ledger */}
          <TabsContent value="fabric-ledger">
            <Card>
              <CardHeader className="py-3 px-4 border-b">
                <CardTitle className="text-sm font-bold flex items-center gap-2">
                  <Layers className="h-4 w-4 text-indigo-600" />
                  Fabric Stock &amp; Value Ledger
                </CardTitle>
                <CardDescription className="text-xs">
                  Chronological Fabric ledger: Purchases / Opening In → Vendor Issues → Returns → Production Consumption → Closing Balance.
                </CardDescription>
              </CardHeader>
              {renderLedgerTable(fabricLedger, "No fabric ledger movements recorded yet.")}
            </Card>
          </TabsContent>

          {/* Tab 3: Accessories Ledger */}
          <TabsContent value="accessory-ledger">
            <Card>
              <CardHeader className="py-3 px-4 border-b">
                <CardTitle className="text-sm font-bold flex items-center gap-2">
                  <Package className="h-4 w-4 text-blue-600" />
                  Accessories Stock &amp; Value Ledger
                </CardTitle>
                <CardDescription className="text-xs">
                  Chronological Accessories ledger: Purchases / Opening In → Vendor Issues → Returns → Production Consumption → Closing Balance.
                </CardDescription>
              </CardHeader>
              {renderLedgerTable(accessoryLedger, "No accessories ledger movements recorded yet.")}
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </PermissionGuard>
  );
}
