"use client";

import { ColumnDef, Row } from "@tanstack/react-table";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { HighlightText } from "@/components/common/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EllipsisIcon, Loader2, Pencil, Trash2, Monitor, Wifi, WifiOff } from "lucide-react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Location, updateLocations, deleteLocation, updateLocationOtherInfo, updateLocationOnlineStatus } from "@/lib/actions/location";
import { getCities, City } from "@/lib/actions/city";
import { useAuth } from "@/components/providers/auth-provider";
import { ManagePosModal } from "./pos-management-modal";
import { ChartOfAccountSelect } from "@/components/ui/chart-of-account-select";
import { getChartOfAccountsTree } from "@/lib/actions/chart-of-account";

export type LocationRow = Location & {
  id: string;
  pos?: {
    id: string;
    posId: string;
    name: string;
    status: string;
  }[];
};

export const columns: ColumnDef<LocationRow>[] = [
  {
    id: "select",
    header: ({ table }) => (
      <Checkbox
        checked={
          table.getIsAllPageRowsSelected() ||
          (table.getIsSomePageRowsSelected() && "indeterminate")
        }
        onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
        aria-label="Select all"
      />
    ),
    cell: ({ row }) => (
      <Checkbox
        checked={row.getIsSelected()}
        onCheckedChange={(value) => row.toggleSelected(!!value)}
        aria-label="Select row"
      />
    ),
    enableSorting: false,
    enableHiding: false,
    size: 28,
  },
  {
    header: "Name",
    accessorKey: "name",
    size: 200,
    enableSorting: true,
    cell: ({ row }) => <HighlightText text={row.original.name} />,
  },
  {
    header: "Code",
    accessorKey: "code",
    size: 200,
    enableSorting: true,
    cell: ({ row }) => <HighlightText text={row.original.code} />,
  },
  {
    header: "Short Code",
    accessorKey: "shortCode",
    size: 150,
    enableSorting: true,
    cell: ({ row }) => row.original.shortCode || <span className="text-muted-foreground italic">N/A</span>,
  },
  {
    header: "City",
    accessorKey: "city.name",
    size: 150,
    enableSorting: true,
    cell: ({ row }) => row.original.city?.name || <span className="text-muted-foreground italic">N/A</span>,
  },
  {
    header: "POS Terminals",
    accessorKey: "pos",
    size: 200,
    cell: ({ row }) => {
      const posList = row.original.pos || [];
      if (posList.length === 0) return <span className="text-muted-foreground italic">None</span>;
      return (
        <div className="flex flex-wrap gap-1">
          {posList.map((p) => (
            <Badge key={p.id} variant={p.status === 'active' ? 'outline' : 'secondary'} className="text-[10px] px-1.5 py-0">
              {p.posId}
            </Badge>
          ))}
        </div>
      );
    },
  },
  {
    header: "Address",
    accessorKey: "address",
    size: 250,
    cell: ({ row }) => <span className="truncate max-w-[240px] block">{row.original.address || <span className="text-muted-foreground italic">No address</span>}</span>,
  },
  {
    header: "Cash GL Code",
    accessorKey: "cashGLCode",
    size: 130,
    cell: ({ row }) => row.original.cashGLCode || <span className="text-muted-foreground italic">None</span>,
  },
  {
    header: "Status",
    accessorKey: "status",
    size: 100,
    cell: ({ row }) => (
      <Badge variant={row.original.status === "active" ? "default" : "secondary"}>
        {row.original.status}
      </Badge>
    ),
    enableSorting: true,
  },
  {
    header: "Online",
    accessorKey: "isOnline",
    size: 100,
    cell: ({ row }) => {
      const online = row.original.isOnline;
      return (
        <div className="flex items-center gap-1.5">
          <span
            className={`h-2 w-2 rounded-full flex-shrink-0 ${
              online ? "bg-green-500 shadow-[0_0_4px_1px_rgba(34,197,94,0.5)]" : "bg-gray-400"
            }`}
          />
          <span className={`text-xs font-medium ${online ? "text-green-600 dark:text-green-400" : "text-muted-foreground"}`}>
            {online ? "Online" : "Offline"}
          </span>
        </div>
      );
    },
    enableSorting: true,
  },
  {
    header: "Created At",
    accessorKey: "createdAt",
    size: 150,
    cell: ({ row }) => new Date(row.original.createdAt).toLocaleDateString(),
    enableSorting: true,
  },
  {
    id: "actions",
    header: () => <span className="sr-only">Actions</span>,
    cell: ({ row }) => <RowActions row={row} />,
    size: 60,
    enableHiding: false,
  },
];

type RowActionsProps = {
  row: Row<LocationRow>;
};

import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";

type EditLocationFormState = {
  name: string;
  code: string;
  shortCode: string;
  cityId: string;
  phone: string;
  address: string;
  latitude: string;
  longitude: string;
  geoFenceEnabled: boolean;
  geoFenceRadius: string;
  ipWhitelistEnabled: boolean;
  ipWhitelist: string;
  fbrEnabled: boolean;
  fbrBposId: string;
  fbrNtn: string;
  fbrSellerName: string;
  fbrBearerToken: string;
};

function buildInitialEditForm(location: LocationRow): EditLocationFormState {
  return {
    name: location.name || "",
    code: location.code || "",
    shortCode: location.shortCode || "",
    cityId: location.cityId || "",
    phone: location.phone || "",
    address: location.address || "",
    latitude:
      location.latitude !== null && location.latitude !== undefined
        ? String(location.latitude)
        : "",
    longitude:
      location.longitude !== null && location.longitude !== undefined
        ? String(location.longitude)
        : "",
    geoFenceEnabled: Boolean(location.geoFenceEnabled),
    geoFenceRadius:
      location.geoFenceRadius !== null && location.geoFenceRadius !== undefined
        ? String(location.geoFenceRadius)
        : "100",
    ipWhitelistEnabled: Boolean(location.ipWhitelistEnabled),
    ipWhitelist: location.ipWhitelist || "",
    fbrEnabled: Boolean(location.fbrEnabled),
    fbrBposId: location.fbrBposId || "",
    fbrNtn: location.fbrNtn || "",
    fbrSellerName: location.fbrSellerName || "",
    fbrBearerToken: location.fbrBearerToken || "",
  };
}

function RowActions({ row }: RowActionsProps) {
  const location = row.original;
  const router = useRouter();
  const { hasPermission } = useAuth();
  const [isPending, startTransition] = useTransition();
  const [editDialog, setEditDialog] = useState(false);
  const [activeTab, setActiveTab] = useState("general");
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [posModal, setPosModal] = useState(false);
  const [cities, setCities] = useState<City[]>([]);

  // Local state for Cash GL Account selection
  const [accountsTree, setAccountsTree] = useState<any[]>([]);
  const [flatAccounts, setFlatAccounts] = useState<any[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [cashGLCode, setCashGLCode] = useState<string | null>(location.cashGLCode || null);

  // Controlled form state so inactive/unmounted tabs keep all field values intact
  const [formState, setFormState] = useState<EditLocationFormState>(() =>
    buildInitialEditForm(location)
  );

  const updateFormField = <K extends keyof EditLocationFormState>(
    field: K,
    value: EditLocationFormState[K]
  ) => {
    setFormState((prev) => ({ ...prev, [field]: value }));
  };

  const handleAccountChange = (val: string) => {
    setSelectedAccountId(val);
    if (!val) {
      setCashGLCode(null);
      return;
    }
    const selected = flatAccounts.find((a) => a.id === val);
    setCashGLCode(selected ? selected.code : null);
  };

  const canEdit = hasPermission("master.location.update");
  const canDelete = hasPermission("master.location.delete");
  const canManagePos = hasPermission("master.pos.read");

  if (!canEdit && !canDelete && !canManagePos) {
    return null;
  }

  const fetchCities = async () => {
    const result = await getCities();
    if (result.status && result.data) {
      setCities(result.data);
    }
  };

  const handleEditOpen = () => {
    setActiveTab("general");
    setFormState(buildInitialEditForm(location));
    setCashGLCode(location.cashGLCode || null);
    setSelectedAccountId("");
    fetchCities();
    getChartOfAccountsTree().then((res) => {
      if (res.status && res.data) {
        setAccountsTree(res.data);
        const flat: any[] = [];
        const walk = (list: any[]) => {
          for (const node of list) {
            flat.push(node);
            if (node.children?.length) walk(node.children);
          }
        };
        walk(res.data);
        setFlatAccounts(flat);

        if (location.cashGLCode) {
          const acc = flat.find((a) => a.code === location.cashGLCode);
          setSelectedAccountId(acc ? acc.id : "");
        } else {
          setSelectedAccountId("");
        }
      }
    });
    setEditDialog(true);
  };

  const handleEditSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    if (!formState.name.trim()) {
      setActiveTab("general");
      toast.error("Location name is required");
      return;
    }
    if (!formState.code.trim()) {
      setActiveTab("general");
      toast.error("Location code is required");
      return;
    }
    if (formState.fbrEnabled && !formState.fbrBposId.trim()) {
      setActiveTab("fbr");
      toast.error("FBR BPOS ID is required when FBR Integration is enabled");
      return;
    }

    startTransition(async () => {
      const resGeneral = await updateLocations([{
        id: location.id,
        name: formState.name.trim(),
        code: formState.code.trim(),
        shortCode: formState.shortCode.trim() || null,
        address: formState.address,
        cityId: formState.cityId,
        cashGLCode,
      }]);

      if (!resGeneral.status) {
        toast.error(resGeneral.message || "Failed to update general info");
        return;
      }

      const latVal = formState.latitude !== "" ? Number(formState.latitude) : undefined;
      const lngVal = formState.longitude !== "" ? Number(formState.longitude) : undefined;
      const radiusVal = formState.geoFenceRadius !== "" ? Number(formState.geoFenceRadius) : undefined;

      const resOther = await updateLocationOtherInfo(location.id, {
        phone: formState.phone,
        latitude: latVal !== undefined && !Number.isNaN(latVal) ? latVal : undefined,
        longitude: lngVal !== undefined && !Number.isNaN(lngVal) ? lngVal : undefined,
        geoFenceEnabled: formState.geoFenceEnabled,
        geoFenceRadius: radiusVal !== undefined && !Number.isNaN(radiusVal) ? radiusVal : undefined,
        ipWhitelistEnabled: formState.ipWhitelistEnabled,
        ipWhitelist: formState.ipWhitelist,
        fbrEnabled: formState.fbrEnabled,
        fbrBposId: formState.fbrBposId,
        fbrNtn: formState.fbrNtn,
        fbrSellerName: formState.fbrSellerName,
        fbrBearerToken: formState.fbrBearerToken,
      });

      if (resOther.status) {
        toast.success("Location details updated successfully");
        setEditDialog(false);
        router.refresh();
      } else {
        toast.error(resOther.message || "Failed to update additional details");
      }
    });
  };

  const handleDeleteConfirm = async () => {
    startTransition(async () => {
      const result = await deleteLocation(location.id);
      if (result.status) {
        toast.success(result.message);
        setDeleteDialog(false);
        router.refresh();
      } else {
        toast.error(result.message);
      }
    });
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <div className="flex justify-end">
            <Button size="icon" variant="ghost" className="shadow-none" aria-label="Actions">
              <EllipsisIcon size={16} />
            </Button>
          </div>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canEdit && (
            <DropdownMenuItem onClick={handleEditOpen}>
              <Pencil className="h-4 w-4 mr-2" />
              Edit
            </DropdownMenuItem>
          )}
          {canEdit && (
            <DropdownMenuItem
              onClick={async () => {
                const res = await updateLocationOnlineStatus(location.id, !location.isOnline);
                if (res.status) {
                  toast.success(`Marked as ${!location.isOnline ? 'Online' : 'Offline'}`);
                  router.refresh();
                } else {
                  toast.error(res.message || 'Failed to update online status');
                }
              }}
            >
              {location.isOnline ? (
                <><WifiOff className="h-4 w-4 mr-2" />Mark Offline</>
              ) : (
                <><Wifi className="h-4 w-4 mr-2" />Mark Online</>
              )}
            </DropdownMenuItem>
          )}
          {canManagePos && (
            <DropdownMenuItem onClick={() => setPosModal(true)}>
              <Monitor className="h-4 w-4 mr-2" />
              Manage POS
            </DropdownMenuItem>
          )}          {canDelete && (
            <DropdownMenuItem
              onClick={() => setDeleteDialog(true)}
              className="text-destructive focus:text-destructive"
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Delete
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <ManagePosModal
        open={posModal}
        onOpenChange={setPosModal}
        locationId={location.id}
        locationName={location.name}
      />

      {/* Edit Dialog */}
      <Dialog open={editDialog} onOpenChange={setEditDialog}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit Location</DialogTitle>
            <DialogDescription>Update the location details</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleEditSubmit} noValidate>
            <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="general">General Info</TabsTrigger>
                <TabsTrigger value="security">Security & Access</TabsTrigger>
                <TabsTrigger value="fbr">FBR Integration</TabsTrigger>
              </TabsList>

              <TabsContent value="general" className="space-y-4 py-4">
                <div className="grid grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="edit-name">Name</Label>
                    <Input
                      id="edit-name"
                      name="name"
                      value={formState.name}
                      onChange={(e) => updateFormField("name", e.target.value)}
                      disabled={isPending}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="edit-code">Location Code</Label>
                    <Input
                      id="edit-code"
                      name="code"
                      value={formState.code}
                      onChange={(e) => updateFormField("code", e.target.value)}
                      disabled={isPending}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="edit-short-code">Short Code (Optional)</Label>
                    <Input
                      id="edit-short-code"
                      name="shortCode"
                      value={formState.shortCode}
                      onChange={(e) => updateFormField("shortCode", e.target.value)}
                      disabled={isPending}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="edit-city">City</Label>
                    <Select
                      name="cityId"
                      value={formState.cityId || undefined}
                      onValueChange={(val) => {
                        if (val) updateFormField("cityId", val);
                      }}
                      disabled={isPending}
                    >
                      <SelectTrigger id="edit-city">
                        <SelectValue placeholder="Select City" />
                      </SelectTrigger>
                      <SelectContent>
                        {cities.map((city) => (
                          <SelectItem key={city.id} value={city.id}>
                            {city.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="edit-phone">Phone</Label>
                    <Input
                      id="edit-phone"
                      name="phone"
                      value={formState.phone}
                      onChange={(e) => updateFormField("phone", e.target.value)}
                      disabled={isPending}
                      placeholder="e.g. +92 300 1234567"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="edit-address">Address</Label>
                    <Input
                      id="edit-address"
                      name="address"
                      value={formState.address}
                      onChange={(e) => updateFormField("address", e.target.value)}
                      disabled={isPending}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Cash GL Account</Label>
                    <ChartOfAccountSelect
                      accounts={accountsTree}
                      value={selectedAccountId}
                      onValueChange={handleAccountChange}
                      placeholder="Select Cash GL Account"
                      disabled={isPending}
                    />
                    {cashGLCode && !selectedAccountId && (
                      <p className="text-[10px] text-muted-foreground font-mono">
                        Current GL Code: {cashGLCode}
                      </p>
                    )}
                  </div>
                </div>
              </TabsContent>

              <TabsContent value="security" className="space-y-6 py-4">
                <div className="space-y-4 border rounded-lg p-4">
                  <Label className="text-base block">Coordinates</Label>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="edit-latitude">Latitude</Label>
                      <Input
                        id="edit-latitude"
                        name="latitude"
                        type="number"
                        step="any"
                        value={formState.latitude}
                        onChange={(e) => updateFormField("latitude", e.target.value)}
                        placeholder="e.g. 34.0151"
                        disabled={isPending}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="edit-longitude">Longitude</Label>
                      <Input
                        id="edit-longitude"
                        name="longitude"
                        type="number"
                        step="any"
                        value={formState.longitude}
                        onChange={(e) => updateFormField("longitude", e.target.value)}
                        placeholder="e.g. 71.5249"
                        disabled={isPending}
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-4 border rounded-lg p-4">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <Label className="text-base">Geo-Fencing</Label>
                      <p className="text-sm text-muted-foreground">Restrict login to a specific radius</p>
                    </div>
                    <Switch
                      checked={formState.geoFenceEnabled}
                      onCheckedChange={(checked) => updateFormField("geoFenceEnabled", checked)}
                      disabled={isPending}
                    />
                  </div>
                  {formState.geoFenceEnabled && (
                    <div className="pt-2 pl-2 border-l-2 border-primary/20 ml-1">
                      <Label htmlFor="edit-radius">Radius (meters)</Label>
                      <Input
                        id="edit-radius"
                        name="geoFenceRadius"
                        type="number"
                        value={formState.geoFenceRadius}
                        onChange={(e) => updateFormField("geoFenceRadius", e.target.value)}
                        disabled={isPending}
                        min={10}
                        className="mt-1.5 max-w-[200px]"
                      />
                    </div>
                  )}
                </div>

                <div className="space-y-4 border rounded-lg p-4">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <Label className="text-base">IP Whitelisting</Label>
                      <p className="text-sm text-muted-foreground">Restrict login to specific IP addresses</p>
                    </div>
                    <Switch
                      checked={formState.ipWhitelistEnabled}
                      onCheckedChange={(checked) => updateFormField("ipWhitelistEnabled", checked)}
                      disabled={isPending}
                    />
                  </div>
                  {formState.ipWhitelistEnabled && (
                    <div className="pt-2 pl-2 border-l-2 border-primary/20 ml-1">
                      <Label htmlFor="edit-ips">Allowed IPs (comma separated)</Label>
                      <Input
                        id="edit-ips"
                        name="ipWhitelist"
                        value={formState.ipWhitelist}
                        onChange={(e) => updateFormField("ipWhitelist", e.target.value)}
                        disabled={isPending}
                        placeholder="192.168.1.1, 10.0.0.1"
                        className="mt-1.5"
                      />
                    </div>
                  )}
                </div>
              </TabsContent>

              <TabsContent value="fbr" className="space-y-4 py-4">
                <div className="space-y-4 border rounded-lg p-4">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <Label className="text-base">FBR POS Integration</Label>
                      <p className="text-sm text-muted-foreground">Enable FBR real-time sales reporting for this location</p>
                    </div>
                    <Switch
                      checked={formState.fbrEnabled}
                      onCheckedChange={(checked) => updateFormField("fbrEnabled", checked)}
                      disabled={isPending}
                    />
                  </div>
                  {formState.fbrEnabled && (
                    <div className="space-y-4 pt-2 pl-2 border-l-2 border-primary/20 ml-1">
                      <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label htmlFor="edit-fbr-bpos">FBR BPOS ID</Label>
                          <Input
                            id="edit-fbr-bpos"
                            name="fbrBposId"
                            value={formState.fbrBposId}
                            onChange={(e) => updateFormField("fbrBposId", e.target.value)}
                            disabled={isPending}
                            placeholder="e.g. 123456"
                            required={formState.fbrEnabled}
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="edit-fbr-ntn">FBR NTN</Label>
                          <Input
                            id="edit-fbr-ntn"
                            name="fbrNtn"
                            value={formState.fbrNtn}
                            onChange={(e) => updateFormField("fbrNtn", e.target.value)}
                            disabled={isPending}
                            placeholder="e.g. 1234567-8"
                          />
                        </div>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="edit-fbr-seller">Seller Name</Label>
                        <Input
                          id="edit-fbr-seller"
                          name="fbrSellerName"
                          value={formState.fbrSellerName}
                          onChange={(e) => updateFormField("fbrSellerName", e.target.value)}
                          disabled={isPending}
                          placeholder="e.g. Speed Limit Retail"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="edit-fbr-token">FBR Bearer Token</Label>
                        <Input
                          id="edit-fbr-token"
                          name="fbrBearerToken"
                          value={formState.fbrBearerToken}
                          onChange={(e) => updateFormField("fbrBearerToken", e.target.value)}
                          disabled={isPending}
                          placeholder="FBR Bearer Token for authorization"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </TabsContent>
            </Tabs>

            <DialogFooter className="mt-6">
              <Button type="button" variant="outline" onClick={() => setEditDialog(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Save Changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Dialog */}
      <AlertDialog open={deleteDialog} onOpenChange={setDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Location</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete &quot;{location.name}&quot;? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteConfirm}
              disabled={isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
