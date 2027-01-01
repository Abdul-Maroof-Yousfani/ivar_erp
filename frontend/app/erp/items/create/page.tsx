"use client";

import { useState, useEffect, useRef, startTransition, addTransitionType } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Steps } from "@/components/ui/steps-indicator";
import { MasterSelect } from "@/components/form/master-select";
import { MultiSelect } from "@/components/ui/multi-select";
import { Button } from "@/components/ui/button";
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { CalendarIcon, Upload, ArrowLeft, Sparkles } from "lucide-react";
import { format } from "date-fns";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";
import { getBrands } from "@/lib/actions/brand";
import { getDivisions } from "@/lib/actions/division";
import { getCategories } from "@/lib/actions/category";
import { getGenders } from "@/lib/actions/gender";
import { getColors } from "@/lib/actions/color";
import { getSilhouettes } from "@/lib/actions/silhouette";
import { getChannelClasses } from "@/lib/actions/channel-class";
import { getItemClasses } from "@/lib/actions/item-class";
import { getItemSubclasses } from "@/lib/actions/item-subclass";
import { getSeasons } from "@/lib/actions/season";
import { getSizes } from "@/lib/actions/size";
import { getSegments } from "@/lib/actions/segment";
import { createItem, getNextItemId } from "@/lib/actions/items";
import { getTaxRates } from "@/lib/actions/tax-rate";
import { getHsCodes } from "@/lib/actions/hs-code";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import { uploadFile } from "@/lib/upload";
import Cropper from "react-easy-crop";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PermissionGuard } from "@/components/auth/permission-guard";
import { QRCodeSVG } from "qrcode.react";
import {
    generateBarcode, BARCODE_PATTERNS, type BarcodePattern,
} from "@/lib/barcode";
import JsBarcode from "jsbarcode";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
    DropdownMenuSeparator, DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { Wand2, RefreshCw, Printer, CheckCircle2, ChevronDown, ScanBarcode } from "lucide-react";

// --- Validation Schemas ---

const itemFormSchema = z.object({
    // Step 1: Basic Info
    itemType: z.enum(["FINISHED", "RAW_FABRIC"]),
    uom: z.string().optional(),
    rollSize: z.coerce.number().min(0).optional(),
    brandId: z.string().optional(),
    description: z.string().optional(),
    sku: z.string().min(1, "SKU is required"),
    // itemId removed (auto-generated)
    barCode: z.string().optional(),
    hsCodeId: z.string().optional(),
    isActive: z.boolean(),
    imageUrl: z.string().optional(),

    // Step 2: Classification (Masters)
    divisionId: z.string().optional(),
    categoryId: z.string().optional(),
    subCategoryId: z.string().optional(),
    itemClassId: z.string().optional(),
    itemSubclassId: z.string().optional(),
    channelClassId: z.string().optional(),
    genderId: z.string().optional(),
    seasonId: z.string().optional(),
    // uomId removed
    segmentId: z.string().optional(),

    // Step 3: Pricing & Discount
    unitPrice: z.coerce.number().min(0),
    fob: z.coerce.number().min(0).optional(),
    unitCost: z.coerce.number().min(0).optional(),
    taxRate1: z.coerce.number().min(0).optional(),
    taxRate2: z.coerce.number().min(0).optional(),
    discountRate: z.coerce.number().min(0).optional(),
    discountAmount: z.coerce.number().min(0).optional(),
    discountStartDate: z.date().optional(),
    discountEndDate: z.date().optional(),

    // Step 4: Attributes
    sizeIds: z.array(z.string()).optional().default([]),
    colorIds: z.array(z.string()).optional().default([]),
    silhouetteId: z.string().optional(),
    case: z.string().optional(),
    band: z.string().optional(),
    movementType: z.string().optional(),
    heelHeight: z.string().optional(),
    width: z.string().optional(),
});

type ItemFormValues = z.infer<typeof itemFormSchema>;

const DEFAULT_STEPS = ["Basic Details", "Classification", "Pricing & Discounts", "Attributes", "Review"];

// ─── Inline barcode preview (used in form + success screen) ──────────────────
// Uses JsBarcode (CODE128) — same library as the print modal for consistency.

function SvgBarcodePreview({ value, height = 36 }: { value: string; height?: number }) {
    const svgRef = useRef<SVGSVGElement>(null);
    useEffect(() => {
        if (svgRef.current && value) {
            try {
                JsBarcode(svgRef.current, value, {
                    format: "CODE128",
                    width: 1.2,
                    height,
                    displayValue: false,
                    margin: 4,
                    background: "#ffffff",
                    lineColor: "#000000",
                });
            } catch (e) {
                console.error("Barcode preview error:", e);
            }
        }
    }, [value, height]);
    return <svg ref={svgRef} style={{ display: "block", maxWidth: "100%", height: "auto" }} />;
}

// ─── Success screen ───────────────────────────────────────────────────────────

function CreatedItemSuccess({
    items,
    onCreateAnother,
    onGoToList,
}: {
    items: { barCode: string; sku: string; description: string; unitPrice: number; itemId: string }[];
    onCreateAnother: () => void;
    onGoToList: () => void;
}) {
    const handlePrint = () => {
        const styleId = "barcode-success-print-styles";
        if (!document.getElementById(styleId)) {
            const style = document.createElement("style");
            style.id = styleId;
            style.textContent = `
                @media print {
                    body > *:not(#barcode-success-root) { display: none !important; }
                    #barcode-success-root {
                        display: flex !important;
                        flex-wrap: wrap;
                        align-items: center;
                        justify-content: center;
                        gap: 16px;
                        position: absolute;
                        inset: 0;
                        background: white;
                        z-index: 99999;
                    }
                    .barcode-print-item {
                        page-break-inside: avoid;
                    }
                    @page { margin: 8mm; }
                }
            `;
            document.head.appendChild(style);
        }
        let root = document.getElementById("barcode-success-root");
        if (!root) {
            root = document.createElement("div");
            root.id = "barcode-success-root";
            document.body.appendChild(root);
        }
        const printEl = document.getElementById("barcode-success-labels-container");
        if (printEl) root.innerHTML = printEl.innerHTML;
        window.print();
        setTimeout(() => { if (root) root.innerHTML = ""; }, 1000);
    };

    const hasBarcodes = items.some(item => item.barCode);

    return (
        <div className="flex flex-col items-center gap-8 py-10 px-4 text-center">
            {/* Success icon */}
            <div className="flex flex-col items-center gap-3">
                <div className="w-16 h-16 rounded-full bg-green-100 flex items-center justify-center">
                    <CheckCircle2 className="h-9 w-9 text-green-600" />
                </div>
                <div>
                    <h2 className="text-2xl font-bold">Items Created!</h2>
                    <p className="text-muted-foreground text-sm mt-1">
                        {items.length} item variant(s) have been added to the catalog.
                    </p>
                </div>
            </div>

            {/* Barcode label cards */}
            <div id="barcode-success-labels-container" className="flex flex-wrap justify-center gap-4">
                {items.map((item, idx) => {
                    const price = Number(item.unitPrice).toLocaleString("en-US", {
                        style: "currency", currency: "PKR", minimumFractionDigits: 0,
                    });
                    
                    return (
                        <div
                            key={idx}
                            className="barcode-print-item bg-white border-2 border-border rounded-xl shadow-md px-8 py-6 flex flex-col items-center gap-3 min-w-64"
                        >
                            {item.description && (
                                <div className="text-base font-bold tracking-tight text-center leading-tight max-w-xs">
                                    {item.description}
                                </div>
                            )}
                            <div className="text-xs text-muted-foreground font-mono">{item.sku}</div>

                            {item.barCode ? (
                                <>
                                    <div className="my-1">
                                        <SvgBarcodePreview value={item.barCode} height={56} />
                                    </div>
                                    <div className="text-sm font-mono font-semibold tracking-widest text-foreground">
                                        {item.barCode}
                                    </div>
                                    <div className="mt-1">
                                        <QRCodeSVG value={item.barCode} size={72} level="M" />
                                    </div>
                                </>
                            ) : (
                                <div className="text-sm text-muted-foreground italic py-4">No barcode assigned</div>
                            )}

                            <div className="text-xl font-bold mt-1">{price}</div>
                        </div>
                    );
                })}
            </div>

            {/* Actions */}
            <div className="flex flex-wrap gap-3 justify-center">
                {hasBarcodes && (
                    <Button variant="outline" onClick={handlePrint} className="gap-2">
                        <Printer className="h-4 w-4" /> Print Labels
                    </Button>
                )}
                <Button variant="outline" onClick={onCreateAnother} className="gap-2">
                    <ScanBarcode className="h-4 w-4" /> Create Another
                </Button>
                <Button onClick={onGoToList} className="gap-2">
                    <ArrowLeft className="h-4 w-4" /> Back to List
                </Button>
            </div>
        </div>
    );
}

export default function ItemCreatePage() {
    const router = useRouter();
    const [currentStep, setCurrentStep] = useState(0);
    const [masters, setMasters] = useState<{
        brands: any[];
        divisions: any[];
        categories: any[];
        genders: any[];
        colors: any[];
        silhouettes: any[];
        channelClasses: any[];
        itemClasses: any[];
        itemSubclasses: any[];
        seasons: any[];
        // uoms removed
        sizes: any[];
        segments: any[];
        taxRates: { id: string; taxRate1: number }[];
        hsCodes: any[];
    }>({
        brands: [],
        divisions: [],
        categories: [],
        genders: [],
        colors: [],
        silhouettes: [],
        channelClasses: [],
        itemClasses: [],
        itemSubclasses: [],
        seasons: [],
        // uoms removed
        sizes: [],
        segments: [],
        taxRates: [],
        hsCodes: [],
    });

    const [loading, setLoading] = useState(true);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [nextItemId, setNextItemId] = useState<string>("");
    const [createdItems, setCreatedItems] = useState<{
        barCode: string;
        sku: string;
        description: string;
        unitPrice: number;
        itemId: string;
    }[] | null>(null);

    const form = useForm({
        resolver: zodResolver(itemFormSchema),
        defaultValues: {
            itemType: "FINISHED",
            uom: "Meter",
            rollSize: undefined,
            brandId: "",
            description: "",
            sku: "",
            barCode: "",
            hsCodeId: "",
            isActive: true,
            unitPrice: 0,
            fob: 0,
            unitCost: 0,
            taxRate1: 0,
            taxRate2: 0,
            discountRate: 0,
            discountAmount: 0,
        },
        mode: "onChange",
    });

    const watchItemType = form.watch("itemType") || "FINISHED";
    const STEPS = watchItemType === "RAW_FABRIC"
        ? ["Fabric Details", "Review"]
        : DEFAULT_STEPS;

    const watchBrandId = form.watch("brandId");
    const watchCategoryId = form.watch("categoryId");
    const watchItemClassId = form.watch("itemClassId");

    // Image Upload State
    const [cropDialogOpen, setCropDialogOpen] = useState(false);
    const [cropSrc, setCropSrc] = useState<string | null>(null);
    const [crop, setCrop] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
    const [zoom, setZoom] = useState(1);
    const [croppedAreaPixels, setCroppedAreaPixels] = useState<any>(null);
    const [imagePreview, setImagePreview] = useState<string | null>(null);

    const onCropComplete = (_: any, areaPixels: any) => setCroppedAreaPixels(areaPixels);

    async function getCroppedBlob(imageSrc: string, area: any): Promise<Blob> {
        const image: HTMLImageElement = await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = reject;
            img.src = imageSrc;
        });
        const canvas = document.createElement('canvas');
        canvas.width = area.width;
        canvas.height = area.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(
            image,
            area.x,
            area.y,
            area.width,
            area.height,
            0,
            0,
            area.width,
            area.height
        );
        return await new Promise((resolve) => canvas.toBlob((b) => resolve(b!), 'image/jpeg', 0.9));
    }

    const handleCropDialogClose = (open: boolean) => {
        if (!open) {
            setCropSrc(null);
            setCrop({ x: 0, y: 0 });
            setZoom(1);
            setCroppedAreaPixels(null);
        }
        setCropDialogOpen(open);
    };

    const handleImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const src = URL.createObjectURL(file);
        setCropSrc(src);
        setCropDialogOpen(true);
    };

    const confirmCropAndUpload = async () => {
        if (!cropSrc || !croppedAreaPixels) return;
        try {
            const blob = await getCroppedBlob(cropSrc, croppedAreaPixels);
            const file = new File([blob], 'item-image.jpg', { type: 'image/jpeg' });

            const reader = new FileReader();
            reader.onloadend = () => setImagePreview(reader.result as string);
            reader.readAsDataURL(file);

            const uploaded = await uploadFile(file);
            form.setValue("imageUrl", uploaded.url);
            toast.success("Image uploaded successfully");

            handleCropDialogClose(false);
        } catch (err: any) {
            toast.error(err?.message || "Failed to upload image");
            handleCropDialogClose(false);
        }
    };

    useEffect(() => {
        const fetchMasters = async () => {
            setLoading(true);
            try {
                const [
                    brands, divisions, categories, genders, colors,
                    silhouettes, channelClasses, itemClasses, itemSubclasses,
                    seasons, sizes, segments, nextIdResp, taxRates, hsCodes
                ] = await Promise.all([
                    getBrands(), getDivisions(), getCategories(), getGenders(), getColors(),
                    getSilhouettes(), getChannelClasses(), getItemClasses(), getItemSubclasses(),
                    getSeasons(), getSizes(), getSegments(), getNextItemId(), getTaxRates(),
                    getHsCodes()
                ]);

                setMasters({
                    brands: brands.data || [],
                    divisions: divisions.data || [],
                    categories: categories.data || [],
                    genders: genders.data || [],
                    colors: colors.data || [],
                    silhouettes: silhouettes.data || [],
                    channelClasses: channelClasses.data || [],
                    itemClasses: itemClasses.data || [],
                    itemSubclasses: itemSubclasses.data || [],
                    seasons: seasons.data || [],
                    // uoms removed
                    sizes: sizes.data || [],
                    segments: segments.data || [],
                    taxRates: taxRates.data || [],
                    hsCodes: hsCodes.data || [],
                });
                if (nextIdResp?.status && nextIdResp?.data?.nextId) {
                    setNextItemId(nextIdResp.data.nextId);
                }
            } catch (error) {
                console.error("Failed to fetch masters:", error);
                toast.error("Failed to load master data");
            } finally {
                setLoading(false);
            }
        };

        fetchMasters();
    }, []);

    // Filtered masters for dependent dropdowns
    const filteredDivisions = masters.divisions.filter((d: any) => d.brandId === watchBrandId);
    const filteredSubCategories = masters.categories.filter((c: any) => c.parentId === watchCategoryId);
    const filteredItemSubclasses = masters.itemSubclasses.filter((s: any) => s.itemClassId === watchItemClassId);

    const nextStep = async () => {
        const fieldsToValidate = getFieldsForStep(currentStep);
        const isValid = await form.trigger(fieldsToValidate);
        if (isValid) {
            if (watchItemType === "FINISHED" && currentStep === 0) {
                const brandId = form.getValues("brandId");
                if (!brandId) {
                    form.setError("brandId", { type: "manual", message: "Brand is required" });
                    return;
                }
            }
            setCurrentStep((prev) => Math.min(prev + 1, STEPS.length - 1));
        }
    };

    const prevStep = () => {
        setCurrentStep((prev) => Math.max(prev - 1, 0));
    };

    const onSubmit = async (data: ItemFormValues) => {
        if (isSubmitting) return;
        if (watchItemType === "FINISHED" && !data.brandId) {
            form.setError("brandId", { type: "manual", message: "Brand is required" });
            return;
        }
        setIsSubmitting(true);
        try {
            const sizes = data.sizeIds?.length ? data.sizeIds : [undefined];
            const colors = data.colorIds?.length ? data.colorIds : [undefined];
            const totalVariants = colors.length * sizes.length;

            const results: Array<{
                status: boolean;
                message?: string;
                label: string;
            }> = [];
            const successfulItems: {
                barCode: string;
                sku: string;
                description: string;
                unitPrice: number;
                itemId: string;
            }[] = [];
            let successCount = 0;

            let variantIndex = 1;
            for (const colorId of colors) {
                for (const sizeId of sizes) {
                    const color = masters.colors.find((c: any) => c.id === colorId);
                    const size = masters.sizes.find((s: any) => s.id === sizeId);
                    const variantLabel = [
                        size?.name || (sizeId ? sizeId : null),
                        color?.name || (colorId ? colorId : null),
                    ]
                        .filter(Boolean)
                        .join(" / ") || "Default";

                    const variantSku = data.sku; // SKU remains the same base SKU

                    // Append a numeric counter to the base barcode only if there are multiple variants
                    let variantBarCode = data.barCode;
                    if (variantBarCode && totalVariants > 1) {
                        variantBarCode = `${variantBarCode}${variantIndex.toString().padStart(2, '0')}`;
                    }
                    variantIndex++;

                    const itemData = {
                        ...data,
                        sku: variantSku,
                        barCode: variantBarCode,
                        sizeId,
                        colorId,
                    };
                    delete (itemData as any).sizeIds;
                    delete (itemData as any).colorIds;

                    const result = await createItem(itemData);
                    results.push({
                        status: Boolean(result?.status),
                        message: result?.message,
                        label: variantLabel,
                    });
                    if (result.status) {
                        successCount++;
                        successfulItems.push({
                            barCode: variantBarCode || "",
                            sku: variantSku,
                            description: data.description || "",
                            unitPrice: data.unitPrice || 0,
                            itemId: result.data?.itemId || nextItemId,
                        });
                    }
                }
            }

            const failedResults = results.filter((r) => !r.status);
            const formatFailureDetails = (failures: typeof failedResults) => {
                const shown = failures.slice(0, 4);
                const remaining = failures.length - shown.length;
                return (
                    <div className="mt-1 space-y-1 text-xs">
                        {shown.map((f, idx) => (
                            <div key={idx}>
                                <span className="font-semibold">{f.label}:</span>{" "}
                                {f.message || "Failed to create"}
                            </div>
                        ))}
                        {remaining > 0 && (
                            <div className="text-muted-foreground">
                                ...and {remaining} more variant(s)
                            </div>
                        )}
                    </div>
                );
            };

            if (successCount > 0) {
                toast.success(
                    totalVariants > 1
                        ? `${successCount} of ${totalVariants} item variant(s) created successfully`
                        : "Item created successfully",
                );
                setCreatedItems(successfulItems);
            } else if (totalVariants === 1) {
                toast.error(failedResults[0]?.message || "Failed to create item", {
                    duration: 7000,
                });
            } else {
                toast.error(`Could not create ${failedResults.length} variant(s)`, {
                    description: formatFailureDetails(failedResults),
                    duration: 9000,
                });
            }

            if (failedResults.length > 0 && successCount > 0) {
                toast.error(`Skipped ${failedResults.length} variant(s)`, {
                    description: formatFailureDetails(failedResults),
                    duration: 9000,
                });
            }
        } catch (error) {
            console.error("Error creating item:", error);
            toast.error("An unexpected error occurred");
        } finally {
            setIsSubmitting(false);
        }
    };

    const getFieldsForStep = (step: number): (keyof ItemFormValues)[] => {
        if (watchItemType === "RAW_FABRIC") {
            switch (step) {
                case 0:
                    return ["itemType", "brandId", "segmentId", "sku", "barCode", "isActive", "description", "uom", "rollSize", "colorIds", "unitCost", "unitPrice"];
                default:
                    return [];
            }
        }
        switch (step) {
            case 0:
                return ["itemType", "brandId", "segmentId", "sku", "barCode", "hsCodeId", "isActive", "description"];
            case 1:
                return ["divisionId", "categoryId", "subCategoryId", "itemClassId", "itemSubclassId", "channelClassId", "genderId", "seasonId"];
            case 2:
                return ["unitPrice", "fob", "unitCost", "taxRate1", "taxRate2", "discountRate", "discountAmount", "discountStartDate", "discountEndDate"];
            case 3:
                return ["sizeIds", "colorIds", "silhouetteId", "case", "band", "movementType", "heelHeight", "width"];
            default:
                return [];
        }
    };

    return (
        <PermissionGuard permissions="erp.item.create">
        <div className="container mx-auto py-10 max-w-5xl">
            <div className="mb-8 flex items-center justify-between">
                <div>
                    <h1 className="text-3xl font-bold tracking-tight">Create New Item</h1>
                    <p className="text-muted-foreground">Add a new item to your inventory catalog.</p>
                </div>
                <Link href="/erp/items/list" transitionTypes={["nav-back"]}>
                    <Button variant="outline">
                        <ArrowLeft className="mr-2 h-4 w-4" /> Back to List
                    </Button>
                </Link>
            </div>

            <Steps steps={STEPS} currentStep={currentStep} />

            <div className="mt-8">
                {loading ? (
                    <div className="flex items-center justify-center p-20">
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
                    </div>
                ) : createdItems ? (
                    <Card>
                        <CardContent className="pt-6">
                            <CreatedItemSuccess
                                items={createdItems}
                                onCreateAnother={() => {
                                    setCreatedItems(null);
                                    form.reset();
                                    setCurrentStep(0);
                                    setImagePreview(null);
                                    // Refresh next item ID
                                    getNextItemId().then((r) => {
                                        if (r?.status && r?.data?.nextId) setNextItemId(r.data.nextId);
                                    });
                                }}
                                onGoToList={() => {
                                    startTransition(() => {
                                        addTransitionType("nav-back");
                                        router.push("/erp/items/list");
                                    });
                                }}
                            />
                        </CardContent>
                    </Card>
                ) : (
                    <Form {...form}>
                        <form onSubmit={form.handleSubmit(onSubmit)}>

                            <Card>
                                <CardHeader>
                                    <CardTitle>{STEPS[currentStep]}</CardTitle>
                                    <CardDescription>Enter the details for {STEPS[currentStep].toLowerCase()}.</CardDescription>
                                </CardHeader>
                                <CardContent className="space-y-6">

                                    {/* STEP 1: BASIC DETAILS */}
                                    {currentStep === 0 && (
                                        <>
                                            {/* Item Type Switcher */}
                                            <FormField
                                                control={form.control}
                                                name="itemType"
                                                render={({ field }) => (
                                                    <FormItem className="mb-8">
                                                        <FormLabel className="text-sm font-semibold tracking-wide text-foreground uppercase">Item Workflow Type</FormLabel>
                                                        <FormControl>
                                                            <div className="grid grid-cols-2 gap-4 bg-muted p-1.5 rounded-xl border border-border shadow-inner">
                                                                <button
                                                                    type="button"
                                                                    className={cn(
                                                                        "flex items-center justify-center gap-2 py-3 px-4 rounded-lg text-sm font-medium transition-all duration-200",
                                                                        field.value === "FINISHED"
                                                                            ? "bg-white text-primary shadow-sm scale-[1.02]"
                                                                            : "text-muted-foreground hover:text-foreground hover:bg-white/50"
                                                                    )}
                                                                    onClick={() => {
                                                                        field.onChange("FINISHED");
                                                                        form.setValue("uom", "Meter");
                                                                    }}
                                                                >
                                                                    <div className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                                                                    Finished Goods
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    className={cn(
                                                                        "flex items-center justify-center gap-2 py-3 px-4 rounded-lg text-sm font-medium transition-all duration-200",
                                                                        field.value === "RAW_FABRIC"
                                                                            ? "bg-white text-primary shadow-sm scale-[1.02]"
                                                                            : "text-muted-foreground hover:text-foreground hover:bg-white/50"
                                                                    )}
                                                                    onClick={() => {
                                                                        field.onChange("RAW_FABRIC");
                                                                        form.setValue("uom", "Meter");
                                                                    }}
                                                                >
                                                                    <div className="h-2 w-2 rounded-full bg-blue-500 animate-pulse" />
                                                                    Production Fabric
                                                                </button>
                                                            </div>
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />

                                            {watchItemType === "FINISHED" ? (
                                                <>
                                                    {/* Image Upload Section */}
                                                    <div className="flex flex-col items-center gap-6 mb-6">
                                                        <div
                                                            className="relative cursor-pointer group"
                                                            onClick={() => document.getElementById("item-image-input")?.click()}
                                                        >
                                                            {imagePreview ? (
                                                                <img
                                                                    src={imagePreview}
                                                                    alt="Item preview"
                                                                    className="w-40 h-40 rounded-md object-cover border-4 border-border group-hover:opacity-80 transition-opacity"
                                                                />
                                                            ) : (
                                                                <div className="w-40 h-40 rounded-md bg-muted flex items-center justify-center border-4 border-border group-hover:bg-muted/80 transition-colors">
                                                                    <div className="flex flex-col items-center text-muted-foreground">
                                                                        <Upload className="h-10 w-10 mb-2" />
                                                                        <span className="text-xs">Upload Image</span>
                                                                    </div>
                                                                </div>
                                                            )}
                                                        </div>
                                                        <input
                                                            type="file"
                                                            id="item-image-input"
                                                            className="hidden"
                                                            accept="image/*"
                                                            onChange={handleImageChange}
                                                        />
                                                    </div>

                                                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                                        <FormField
                                                            control={form.control}
                                                            name="brandId"
                                                            render={({ field }) => (
                                                                <MasterSelect
                                                                    label="Brand (Concept)"
                                                                    field={field}
                                                                    options={masters.brands}
                                                                />
                                                            )}
                                                        />
                                                        <FormField
                                                            control={form.control}
                                                            name="segmentId"
                                                            render={({ field }) => (
                                                                <MasterSelect
                                                                    label="Segment"
                                                                    field={field}
                                                                    options={masters.segments}
                                                                />
                                                            )}
                                                        />
                                                        <FormField
                                                            control={form.control}
                                                            name="sku"
                                                            render={({ field }: { field: any }) => (
                                                                <FormItem>
                                                                    <FormLabel>SKU</FormLabel>
                                                                    <FormControl>
                                                                        <Input placeholder="Enter SKU" {...field} value={field.value ?? ""} />
                                                                    </FormControl>
                                                                    <FormMessage />
                                                                </FormItem>
                                                            )}
                                                        />
                                                        <FormField
                                                            control={form.control}
                                                            name="hsCodeId"
                                                            render={({ field }) => (
                                                                <MasterSelect
                                                                    label="HS Code"
                                                                    field={field}
                                                                    options={masters.hsCodes.map(h => ({ id: h.id, name: h.hsCode }))}
                                                                />
                                                            )}
                                                        />
                                                        <FormField
                                                            control={form.control}
                                                            name="barCode"
                                                            render={({ field }: { field: any }) => (
                                                                <FormItem>
                                                                    <FormLabel>Barcode</FormLabel>
                                                                    <div className="flex gap-2">
                                                                        <FormControl>
                                                                            <Input
                                                                                placeholder="EAN / UPC / Code128"
                                                                                {...field}
                                                                                value={field.value ?? ""}
                                                                                className="font-mono"
                                                                            />
                                                                        </FormControl>
                                                                        <DropdownMenu>
                                                                            <DropdownMenuTrigger asChild>
                                                                                <Button
                                                                                    type="button"
                                                                                    variant="outline"
                                                                                    size="icon"
                                                                                    className="shrink-0"
                                                                                    title="Auto-generate barcode"
                                                                                >
                                                                                    <Sparkles className="h-4 w-4 text-primary" />
                                                                                </Button>
                                                                            </DropdownMenuTrigger>
                                                                            <DropdownMenuContent align="end" className="w-52">
                                                                                <DropdownMenuLabel className="text-xs text-muted-foreground">
                                                                                    Generate barcode
                                                                                </DropdownMenuLabel>
                                                                                <DropdownMenuSeparator />
                                                                                {BARCODE_PATTERNS.map((p) => (
                                                                                    <DropdownMenuItem
                                                                                        key={p.value}
                                                                                        onClick={() => field.onChange(generateBarcode(p.value as BarcodePattern, form.getValues("sku")))}
                                                                                    >
                                                                                        <div>
                                                                                            <div className="font-medium text-sm">{p.label}</div>
                                                                                            <div className="text-xs text-muted-foreground">{p.description}</div>
                                                                                        </div>
                                                                                    </DropdownMenuItem>
                                                                                ))}
                                                                                {field.value && (
                                                                                    <>
                                                                                        <DropdownMenuSeparator />
                                                                                        <DropdownMenuItem
                                                                                            onClick={() => {
                                                                                                const v = field.value as string;
                                                                                                const pattern: BarcodePattern =
                                                                                                    /^\d{13}$/.test(v) ? "ean13" :
                                                                                                    /^\d{12}$/.test(v) ? "upca" :
                                                                                                    /^[A-Z0-9]{10}$/.test(v) ? "code128" : "sku";
                                                                                                field.onChange(generateBarcode(pattern, form.getValues("sku")));
                                                                                            }}
                                                                                        >
                                                                                            <RefreshCw className="h-3.5 w-3.5 mr-2" />
                                                                                            Regenerate
                                                                                        </DropdownMenuItem>
                                                                                    </>
                                                                                )}
                                                                            </DropdownMenuContent>
                                                                        </DropdownMenu>
                                                                    </div>
                                                                    {field.value && (
                                                                        <div className="mt-2 flex items-center gap-3 p-2 rounded-md bg-muted/50 border">
                                                                            <SvgBarcodePreview value={field.value} />
                                                                            <span className="text-xs font-mono text-muted-foreground break-all">{field.value}</span>
                                                                        </div>
                                                                    )}
                                                                    <FormMessage />
                                                                </FormItem>
                                                            )}
                                                        />

                                                        <FormField
                                                            control={form.control}
                                                            name="description"
                                                            render={({ field }: { field: any }) => (
                                                                <FormItem className="col-span-full">
                                                                    <FormLabel>Description</FormLabel>
                                                                    <FormControl>
                                                                        <Textarea
                                                                            placeholder="Enter item description..."
                                                                            className="resize-none"
                                                                            {...field}
                                                                            value={field.value ?? ""}
                                                                        />
                                                                    </FormControl>
                                                                    <FormMessage />
                                                                </FormItem>
                                                            )}
                                                        />
                                                        <FormField
                                                            control={form.control}
                                                            name="isActive"
                                                            render={({ field }) => (
                                                                <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-4 col-span-full">
                                                                    <FormControl>
                                                                        <Checkbox
                                                                            checked={field.value}
                                                                            onCheckedChange={field.onChange}
                                                                        />
                                                                    </FormControl>
                                                                    <div className="space-y-1 leading-none">
                                                                        <FormLabel>
                                                                            Active Item
                                                                        </FormLabel>
                                                                        <FormDescription>
                                                                            This item will be visible in sales and inventory channels.
                                                                        </FormDescription>
                                                                    </div>
                                                                </FormItem>
                                                            )}
                                                        />
                                                    </div>
                                                </>
                                            ) : (
                                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 border p-6 rounded-xl bg-slate-50/50 backdrop-blur-sm">
                                                    <FormField
                                                        control={form.control}
                                                        name="uom"
                                                        render={({ field }: { field: any }) => (
                                                            <FormItem>
                                                                <FormLabel>Unit of Measure (UOM)</FormLabel>
                                                                <Select onValueChange={field.onChange} value={field.value || "Meter"}>
                                                                    <FormControl>
                                                                        <SelectTrigger>
                                                                            <SelectValue placeholder="Select UOM" />
                                                                        </SelectTrigger>
                                                                    </FormControl>
                                                                    <SelectContent>
                                                                        <SelectItem value="Meter">Meter</SelectItem>
                                                                        <SelectItem value="Yard">Yard</SelectItem>
                                                                        <SelectItem value="Kg">Kg</SelectItem>
                                                                        <SelectItem value="Roll">Roll</SelectItem>
                                                                    </SelectContent>
                                                                </Select>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="rollSize"
                                                        render={({ field }: { field: any }) => (
                                                            <FormItem>
                                                                <FormLabel>Roll Size / Length</FormLabel>
                                                                <FormControl>
                                                                    <Input
                                                                        type="number"
                                                                        placeholder="e.g. 1000 or 3000"
                                                                        {...field}
                                                                        value={field.value ?? ""}
                                                                    />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="colorIds"
                                                        render={({ field }) => (
                                                            <FormItem className="flex flex-col">
                                                                <FormLabel>Color(s)</FormLabel>
                                                                <FormControl>
                                                                    <MultiSelect
                                                                        options={masters.colors.map((c: any) => ({ value: c.id, label: c.name }))}
                                                                        value={field.value || []}
                                                                        onValueChange={field.onChange}
                                                                        placeholder="Select Color(s)"
                                                                    />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="brandId"
                                                        render={({ field }) => (
                                                            <MasterSelect
                                                                label="Brand (Concept)"
                                                                field={field}
                                                                options={masters.brands}
                                                            />
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="sku"
                                                        render={({ field }: { field: any }) => (
                                                            <FormItem>
                                                                <FormLabel>Fabric Code / SKU</FormLabel>
                                                                <FormControl>
                                                                    <Input placeholder="Enter SKU" {...field} value={field.value ?? ""} />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="unitCost"
                                                        render={({ field }: { field: any }) => (
                                                            <FormItem>
                                                                <FormLabel>Cost per Unit (Estimated)</FormLabel>
                                                                <FormControl>
                                                                    <Input type="number" placeholder="0.00" {...field} value={field.value ?? ""} />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="unitPrice"
                                                        render={({ field }: { field: any }) => (
                                                            <FormItem>
                                                                <FormLabel>Retail / Issue Price (Optional)</FormLabel>
                                                                <FormControl>
                                                                    <Input type="number" placeholder="0.00" {...field} value={field.value ?? ""} />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="barCode"
                                                        render={({ field }: { field: any }) => (
                                                            <FormItem>
                                                                <FormLabel>Barcode (Optional)</FormLabel>
                                                                <div className="flex gap-2">
                                                                    <FormControl>
                                                                        <Input
                                                                            placeholder="Barcode"
                                                                            {...field}
                                                                            value={field.value ?? ""}
                                                                            className="font-mono"
                                                                        />
                                                                    </FormControl>
                                                                    <DropdownMenu>
                                                                        <DropdownMenuTrigger asChild>
                                                                            <Button
                                                                                type="button"
                                                                                variant="outline"
                                                                                size="icon"
                                                                                className="shrink-0"
                                                                                title="Auto-generate barcode"
                                                                            >
                                                                                <Sparkles className="h-4 w-4 text-primary" />
                                                                            </Button>
                                                                        </DropdownMenuTrigger>
                                                                        <DropdownMenuContent align="end" className="w-52">
                                                                            <DropdownMenuLabel className="text-xs text-muted-foreground">
                                                                                Generate barcode
                                                                            </DropdownMenuLabel>
                                                                            <DropdownMenuSeparator />
                                                                            {BARCODE_PATTERNS.map((p) => (
                                                                                <DropdownMenuItem
                                                                                    key={p.value}
                                                                                    onClick={() => field.onChange(generateBarcode(p.value as BarcodePattern, form.getValues("sku")))}
                                                                                >
                                                                                    <div>
                                                                                        <div className="font-medium text-sm">{p.label}</div>
                                                                                        <div className="text-xs text-muted-foreground">{p.description}</div>
                                                                                    </div>
                                                                                </DropdownMenuItem>
                                                                            ))}
                                                                            {field.value && (
                                                                                <>
                                                                                    <DropdownMenuSeparator />
                                                                                    <DropdownMenuItem
                                                                                        onClick={() => {
                                                                                            const v = field.value as string;
                                                                                            const pattern: BarcodePattern =
                                                                                                /^\d{13}$/.test(v) ? "ean13" :
                                                                                                /^\d{12}$/.test(v) ? "upca" :
                                                                                                /^[A-Z0-9]{10}$/.test(v) ? "code128" : "sku";
                                                                                            field.onChange(generateBarcode(pattern, form.getValues("sku")));
                                                                                        }}
                                                                                    >
                                                                                        <RefreshCw className="h-3.5 w-3.5 mr-2" />
                                                                                        Regenerate
                                                                                    </DropdownMenuItem>
                                                                                </>
                                                                            )}
                                                                        </DropdownMenuContent>
                                                                    </DropdownMenu>
                                                                </div>
                                                                {field.value && (
                                                                    <div className="mt-2 flex items-center gap-3 p-2 rounded-md bg-muted/50 border">
                                                                        <SvgBarcodePreview value={field.value} />
                                                                        <span className="text-xs font-mono text-muted-foreground break-all">{field.value}</span>
                                                                    </div>
                                                                )}
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="description"
                                                        render={({ field }: { field: any }) => (
                                                            <FormItem className="col-span-full">
                                                                <FormLabel>Fabric Details / Description</FormLabel>
                                                                <FormControl>
                                                                    <Textarea
                                                                        placeholder="Enter description, weight, composite..."
                                                                        className="resize-none"
                                                                        {...field}
                                                                        value={field.value ?? ""}
                                                                    />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="isActive"
                                                        render={({ field }) => (
                                                            <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-4 col-span-full">
                                                                <FormControl>
                                                                    <Checkbox
                                                                        checked={field.value}
                                                                        onCheckedChange={field.onChange}
                                                                    />
                                                                </FormControl>
                                                                <div className="space-y-1 leading-none">
                                                                    <FormLabel>
                                                                        Active Fabric Item
                                                                    </FormLabel>
                                                                    <FormDescription>
                                                                        This fabric will be available for POs, Direct Invoices, and issues.
                                                                    </FormDescription>
                                                                </div>
                                                            </FormItem>
                                                        )}
                                                    />
                                                </div>
                                            )}

                                            <Dialog open={cropDialogOpen} onOpenChange={handleCropDialogClose}>
                                                <DialogContent className="sm:max-w-[480px]">
                                                    <DialogHeader>
                                                        <DialogTitle>Crop Item Image</DialogTitle>
                                                    </DialogHeader>
                                                    <div className="relative w-full h-80 bg-muted rounded-md overflow-hidden">
                                                        {cropSrc && (
                                                            <Cropper
                                                                image={cropSrc}
                                                                crop={crop}
                                                                zoom={zoom}
                                                                aspect={1}
                                                                onCropChange={setCrop}
                                                                onZoomChange={setZoom}
                                                                onCropComplete={onCropComplete}
                                                            />
                                                        )}
                                                    </div>
                                                    <DialogFooter>
                                                        <div className="flex w-full justify-end gap-2">
                                                            <Button variant="outline" onClick={() => handleCropDialogClose(false)}>Cancel</Button>
                                                            <Button onClick={confirmCropAndUpload}>Save</Button>
                                                        </div>
                                                    </DialogFooter>
                                                </DialogContent>
                                            </Dialog>

                                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                                <FormField

                                                    control={form.control}
                                                    name="segmentId"
                                                    render={({ field }) => (
                                                        <MasterSelect
                                                            label="Segment"
                                                            field={field}
                                                            options={masters.segments}

                                                        />
                                                    )}
                                                />
                                                <FormField
                                                    control={form.control}
                                                    name="brandId"
                                                    render={({ field }) => (
                                                        <MasterSelect
                                                            label="Concept (Brand)"
                                                            field={field}
                                                            options={masters.brands}
                                                        />
                                                    )}
                                                />
                                                <FormItem>
                                                    <FormLabel>Item ID (Auto)</FormLabel>
                                                    <FormControl>
                                                        <Input value={nextItemId || ""} disabled />
                                                    </FormControl>
                                                </FormItem>
                                                <FormField
                                                    control={form.control}
                                                    name="sku"
                                                    render={({ field }: { field: any }) => (
                                                        <FormItem>
                                                            <FormLabel>SKU <span className="text-red-500">*</span></FormLabel>
                                                            <FormControl>
                                                                <Input placeholder="SKU Number" {...field} value={field.value ?? ""} />
                                                            </FormControl>
                                                            <FormMessage />
                                                        </FormItem>
                                                    )}
                                                />
                                                <FormField
                                                    control={form.control}
                                                    name="barCode"
                                                    render={({ field }: { field: any }) => (
                                                        <FormItem>
                                                            <FormLabel>Barcode</FormLabel>
                                                            <div className="flex gap-2">
                                                                <FormControl>
                                                                    <Input
                                                                        placeholder="EAN / UPC / Code128"
                                                                        {...field}
                                                                        value={field.value ?? ""}
                                                                        className="font-mono"
                                                                    />
                                                                </FormControl>
                                                                <DropdownMenu>
                                                                    <DropdownMenuTrigger asChild>
                                                                        <Button
                                                                            type="button"
                                                                            variant="outline"
                                                                            size="icon"
                                                                            className="shrink-0"
                                                                            title="Auto-generate barcode"
                                                                        >
                                                                            <Wand2 className="h-4 w-4" />
                                                                        </Button>
                                                                    </DropdownMenuTrigger>
                                                                    <DropdownMenuContent align="end" className="w-52">
                                                                        <DropdownMenuLabel className="text-xs text-muted-foreground">
                                                                            Generate barcode
                                                                        </DropdownMenuLabel>
                                                                        <DropdownMenuSeparator />
                                                                        {BARCODE_PATTERNS.map((p) => (
                                                                            <DropdownMenuItem
                                                                                key={p.value}
                                                                                onClick={() => field.onChange(generateBarcode(p.value as BarcodePattern, form.getValues("sku")))}
                                                                            >
                                                                                <div>
                                                                                    <div className="font-medium text-sm">{p.label}</div>
                                                                                    <div className="text-xs text-muted-foreground">{p.description}</div>
                                                                                </div>
                                                                            </DropdownMenuItem>
                                                                        ))}
                                                                        {field.value && (
                                                                            <>
                                                                                <DropdownMenuSeparator />
                                                                                <DropdownMenuItem
                                                                                    onClick={() => {
                                                                                        // Re-generate with same pattern by detecting format
                                                                                        const v = field.value as string;
                                                                                        const pattern: BarcodePattern =
                                                                                            /^\d{13}$/.test(v) ? "ean13" :
                                                                                            /^\d{12}$/.test(v) ? "upca" :
                                                                                            /^[A-Z0-9]{10}$/.test(v) ? "code128" : "sku";
                                                                                        field.onChange(generateBarcode(pattern, form.getValues("sku")));
                                                                                    }}
                                                                                >
                                                                                    <RefreshCw className="h-3.5 w-3.5 mr-2" />
                                                                                    Regenerate
                                                                                </DropdownMenuItem>
                                                                            </>
                                                                        )}
                                                                    </DropdownMenuContent>
                                                                </DropdownMenu>
                                                            </div>
                                                            {field.value && (
                                                                <div className="mt-2 flex items-center gap-3 p-2 rounded-md bg-muted/50 border">
                                                                    <SvgBarcodePreview value={field.value} />
                                                                    <span className="text-xs font-mono text-muted-foreground break-all">{field.value}</span>
                                                                </div>
                                                            )}
                                                            <FormMessage />
                                                        </FormItem>
                                                    )}
                                                />
                                                <FormField
                                                    control={form.control}
                                                    name="hsCodeId"
                                                    render={({ field }) => (
                                                        <MasterSelect
                                                            label="HS Code"
                                                            field={field}
                                                            options={masters.hsCodes.map(h => ({ id: h.id, name: h.hsCode }))}
                                                        />
                                                    )}
                                                />
                                                <FormField
                                                    control={form.control}
                                                    name="description"
                                                    render={({ field }: { field: any }) => (
                                                        <FormItem className="col-span-full">
                                                            <FormLabel>Description</FormLabel>
                                                            <FormControl>
                                                                <Textarea placeholder="Detailed product description..." {...field} value={field.value ?? ""} />
                                                            </FormControl>
                                                            <FormMessage />
                                                        </FormItem>
                                                    )}
                                                />
                                                <FormField
                                                    control={form.control}
                                                    name="isActive"
                                                    render={({ field }) => (
                                                        <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-4 col-span-full">
                                                            <FormControl>
                                                                <Checkbox
                                                                    checked={field.value}
                                                                    onCheckedChange={field.onChange}
                                                                />
                                                            </FormControl>
                                                            <div className="space-y-1 leading-none">
                                                                <FormLabel>
                                                                    Active Item
                                                                </FormLabel>
                                                                <FormDescription>
                                                                    This item will be visible in sales and inventory channels.
                                                                </FormDescription>
                                                            </div>
                                                        </FormItem>
                                                    )}
                                                />
                                            </div>
                                        </>
                                    )}

                                    {/* STEP 2: CLASSIFICATION */}
                                    {watchItemType === "FINISHED" && currentStep === 1 && (
                                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                            <FormField
                                                control={form.control}
                                                name="divisionId"
                                                render={({ field }) => (
                                                    <MasterSelect
                                                        label="Division"
                                                        field={field}
                                                        options={filteredDivisions}
                                                        disabled={!watchBrandId}
                                                    />
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="categoryId"
                                                render={({ field }) => (
                                                    <MasterSelect
                                                        label="Category"
                                                        field={field}
                                                        options={masters.categories.filter((c: any) => !c.parentId)}
                                                    />
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="subCategoryId"
                                                render={({ field }) => (
                                                    <MasterSelect
                                                        label="Sub Category"
                                                        field={field}
                                                        options={filteredSubCategories}
                                                        disabled={!watchCategoryId}
                                                    />
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="itemClassId"
                                                render={({ field }) => (
                                                    <MasterSelect
                                                        label="Item Class"
                                                        field={field}
                                                        options={masters.itemClasses}
                                                    />
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="itemSubclassId"
                                                render={({ field }) => (
                                                    <MasterSelect
                                                        label="Item Subclass"
                                                        field={field}
                                                        options={filteredItemSubclasses}
                                                        disabled={!watchItemClassId}
                                                    />
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="channelClassId"
                                                render={({ field }) => (
                                                    <MasterSelect
                                                        label="Channel Class"
                                                        field={field}
                                                        options={masters.channelClasses}
                                                    />
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="genderId"
                                                render={({ field }) => (
                                                    <MasterSelect
                                                        label="Gender"
                                                        field={field}
                                                        options={masters.genders}
                                                    />
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="seasonId"
                                                render={({ field }) => (
                                                    <MasterSelect
                                                        label="Season"
                                                        field={field}
                                                        options={masters.seasons}
                                                    />
                                                )}
                                            />
                                            {/* UOM removed */}

                                        </div>
                                    )}

                                    {/* STEP 3: PRICING & DISCOUNTS */}
                                    {watchItemType === "FINISHED" && currentStep === 2 && (
                                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                            <FormField
                                                control={form.control}
                                                name="unitPrice"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>Unit Price</FormLabel>
                                                        <FormControl>
                                                            <Input type="number" {...field} value={field.value ?? ""} />
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="fob"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>FOB</FormLabel>
                                                        <FormControl>
                                                            <Input type="number" {...field} value={field.value ?? ""} />
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="unitCost"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>Unit Cost</FormLabel>
                                                        <FormControl>
                                                            <Input type="number" {...field} value={field.value ?? ""} />
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="taxRate1"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>Tax Rate 1 (%)</FormLabel>
                                                        <Select
                                                            value={field.value !== undefined && field.value !== null ? String(field.value) : ""}
                                                            onValueChange={(val) => field.onChange(Number(val))}
                                                        >
                                                            <FormControl>
                                                                <SelectTrigger>
                                                                    <SelectValue placeholder="Select Tax Rate 1" />
                                                                </SelectTrigger>
                                                            </FormControl>
                                                            <SelectContent>
                                                                {masters.taxRates.map((tr) => (
                                                                    <SelectItem key={tr.id} value={String(tr.taxRate1)}>
                                                                        {tr.taxRate1}%
                                                                    </SelectItem>
                                                                ))}
                                                            </SelectContent>
                                                        </Select>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="taxRate2"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>Tax Rate 2 (%)</FormLabel>
                                                        <FormControl>
                                                            <Input type="number" {...field} value={field.value ?? ""} />
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />

                                            <div className="col-span-full border-t my-4 py-4">
                                                <h3 className="font-semibold mb-4">Discount Information</h3>
                                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                                    <FormField
                                                        control={form.control}
                                                        name="discountRate"
                                                        render={({ field }: { field: any }) => (
                                                            <FormItem>
                                                                <FormLabel>Discount Rate (%)</FormLabel>
                                                                <FormControl>
                                                                    <Input type="number" {...field} value={field.value ?? ""} />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="discountAmount"
                                                        render={({ field }: { field: any }) => (
                                                            <FormItem>
                                                                <FormLabel>Discount Amount</FormLabel>
                                                                <FormControl>
                                                                    <Input type="number" {...field} value={field.value ?? ""} />
                                                                </FormControl>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="discountStartDate"
                                                        render={({ field }) => (
                                                            <FormItem className="flex flex-col">
                                                                <FormLabel>Discount Start Date</FormLabel>
                                                                <Popover>
                                                                    <PopoverTrigger asChild>
                                                                        <FormControl>
                                                                            <Button
                                                                                variant={"outline"}
                                                                                className={cn(
                                                                                    "pl-3 text-left font-normal",
                                                                                    !field.value && "text-muted-foreground"
                                                                                )}
                                                                            >
                                                                                {field.value ? (
                                                                                    format(field.value, "PPP")
                                                                                ) : (
                                                                                    <span>Pick a date</span>
                                                                                )}
                                                                                <CalendarIcon className="ml-auto h-4 w-4 opacity-50" />
                                                                            </Button>
                                                                        </FormControl>
                                                                    </PopoverTrigger>
                                                                    <PopoverContent className="w-auto p-0" align="start">
                                                                        <Calendar
                                                                            mode="single"
                                                                            selected={field.value}
                                                                            onSelect={field.onChange}
                                                                            disabled={(date) =>
                                                                                date < new Date("1900-01-01")
                                                                            }
                                                                            initialFocus
                                                                        />
                                                                    </PopoverContent>
                                                                </Popover>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                    <FormField
                                                        control={form.control}
                                                        name="discountEndDate"
                                                        render={({ field }) => (
                                                            <FormItem className="flex flex-col">
                                                                <FormLabel>Discount End Date</FormLabel>
                                                                <Popover>
                                                                    <PopoverTrigger asChild>
                                                                        <FormControl>
                                                                            <Button
                                                                                variant={"outline"}
                                                                                className={cn(
                                                                                    "pl-3 text-left font-normal",
                                                                                    !field.value && "text-muted-foreground"
                                                                                )}
                                                                            >
                                                                                {field.value ? (
                                                                                    format(field.value, "PPP")
                                                                                ) : (
                                                                                    <span>Pick a date</span>
                                                                                )}
                                                                                <CalendarIcon className="ml-auto h-4 w-4 opacity-50" />
                                                                            </Button>
                                                                        </FormControl>
                                                                    </PopoverTrigger>
                                                                    <PopoverContent className="w-auto p-0" align="start">
                                                                        <Calendar
                                                                            mode="single"
                                                                            selected={field.value}
                                                                            onSelect={field.onChange}
                                                                            disabled={(date) =>
                                                                                date < new Date("1900-01-01")
                                                                            }
                                                                            initialFocus
                                                                        />
                                                                    </PopoverContent>
                                                                </Popover>
                                                                <FormMessage />
                                                            </FormItem>
                                                        )}
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    {/* STEP 4: ATTRIBUTES */}
                                    {watchItemType === "FINISHED" && currentStep === 3 && (
                                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                                            <FormField
                                                control={form.control}
                                                name="sizeIds"
                                                render={({ field }) => (
                                                    <FormItem className="flex flex-col">
                                                        <FormLabel>Size(s)</FormLabel>
                                                        <FormControl>
                                                            <MultiSelect
                                                                options={masters.sizes.map((s: any) => ({ value: s.id, label: s.name }))}
                                                                value={field.value || []}
                                                                onValueChange={field.onChange}
                                                                placeholder="Select Size(s)"
                                                            />
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="colorIds"
                                                render={({ field }) => (
                                                    <FormItem className="flex flex-col">
                                                        <FormLabel>Color(s)</FormLabel>
                                                        <FormControl>
                                                            <MultiSelect
                                                                options={masters.colors.map((c: any) => ({ value: c.id, label: c.name }))}
                                                                value={field.value || []}
                                                                onValueChange={field.onChange}
                                                                placeholder="Select Color(s)"
                                                            />
                                                        </FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="silhouetteId"
                                                render={({ field }) => (
                                                    <MasterSelect
                                                        label="Silhouette"
                                                        field={field}
                                                        options={masters.silhouettes}
                                                    />
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="case"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>Case</FormLabel>
                                                        <FormControl><Input {...field} value={field.value ?? ""} /></FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="band"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>Band</FormLabel>
                                                        <FormControl><Input {...field} value={field.value ?? ""} /></FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="movementType"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>Movement Type</FormLabel>
                                                        <FormControl><Input {...field} value={field.value ?? ""} /></FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="heelHeight"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>Heel Height</FormLabel>
                                                        <FormControl><Input {...field} value={field.value ?? ""} /></FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                            <FormField
                                                control={form.control}
                                                name="width"
                                                render={({ field }: { field: any }) => (
                                                    <FormItem>
                                                        <FormLabel>Width</FormLabel>
                                                        <FormControl><Input {...field} value={field.value ?? ""} /></FormControl>
                                                        <FormMessage />
                                                    </FormItem>
                                                )}
                                            />
                                        </div>
                                    )}

                                    {/* STEP 5: REVIEW */}
                                    {((watchItemType === "RAW_FABRIC" && currentStep === 1) || (watchItemType === "FINISHED" && currentStep === 4)) && (
                                        <div className="space-y-6">
                                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                                {watchItemType === "FINISHED" && (
                                                    <div className="border p-3 rounded-md bg-white">
                                                        <Label className="text-muted-foreground text-xs">Image</Label>
                                                        <div className="font-medium">
                                                            {imagePreview ? (
                                                                <img src={imagePreview} alt="Item" className="w-16 h-16 object-cover rounded mt-1" />
                                                            ) : "N/A"}
                                                        </div>
                                                    </div>
                                                )}
                                                <div className="border p-3 rounded-md bg-white">
                                                    <Label className="text-muted-foreground text-xs">Item ID</Label>
                                                    <div className="font-medium">{nextItemId}</div>
                                                </div>
                                                <div className="border p-3 rounded-md bg-white">
                                                    <Label className="text-muted-foreground text-xs">SKU</Label>
                                                    <div className="font-medium">{form.getValues("sku")}</div>
                                                </div>
                                                {watchItemType === "RAW_FABRIC" && (
                                                    <div className="border p-3 rounded-md bg-white">
                                                        <Label className="text-muted-foreground text-xs">UOM</Label>
                                                        <div className="font-medium">{form.getValues("uom") || "N/A"}</div>
                                                    </div>
                                                )}
                                                {watchItemType === "RAW_FABRIC" && (
                                                    <div className="border p-3 rounded-md bg-white">
                                                        <Label className="text-muted-foreground text-xs">Color</Label>
                                                        <div className="font-medium">
                                                            {(masters.colors.find((c: any) => c.id === form.getValues("colorIds")?.[0]))?.name || "N/A"}
                                                        </div>
                                                    </div>
                                                )}
                                                <div className="border p-3 rounded-md bg-white">
                                                    <Label className="text-muted-foreground text-xs">Brand (Concept)</Label>
                                                    <div className="font-medium">
                                                        {(masters.brands.find((b: any) => b.id === form.getValues("brandId")) as any)?.name || "N/A"}
                                                    </div>
                                                </div>
                                                {watchItemType === "FINISHED" && (
                                                    <>
                                                        <div className="border p-3 rounded-md bg-white">
                                                            <Label className="text-muted-foreground text-xs">Division</Label>
                                                            <div className="font-medium">
                                                                {(masters.divisions.find((d: any) => d.id === form.getValues("divisionId")) as any)?.name || "N/A"}
                                                            </div>
                                                        </div>
                                                        <div className="border p-3 rounded-md bg-white">
                                                            <Label className="text-muted-foreground text-xs">Category</Label>
                                                            <div className="font-medium">
                                                                {(masters.categories.find((c: any) => c.id === form.getValues("categoryId")) as any)?.name || "N/A"}
                                                            </div>
                                                        </div>
                                                    </>
                                                )}
                                                <div className="border p-3 rounded-md bg-white">
                                                    <Label className="text-muted-foreground text-xs">Cost Price</Label>
                                                    <div className="font-medium">{String(form.getValues("unitCost") || 0)}</div>
                                                </div>
                                                <div className="border p-3 rounded-md bg-white">
                                                    <Label className="text-muted-foreground text-xs">Price</Label>
                                                    <div className="font-medium">{String(form.getValues("unitPrice") || 0)}</div>
                                                </div>
                                                {watchItemType === "FINISHED" && (
                                                    <>
                                                        <div className="border p-3 rounded-md bg-white">
                                                            <Label className="text-muted-foreground text-xs">Selected Size(s)</Label>
                                                            <div className="font-medium">
                                                                {(form.getValues("sizeIds") || []).length > 0
                                                                    ? (form.getValues("sizeIds") || [])
                                                                        .map((sid: string) => masters.sizes.find((s: any) => s.id === sid)?.name || sid)
                                                                        .join(", ")
                                                                    : "None"}
                                                            </div>
                                                        </div>
                                                        <div className="border p-3 rounded-md bg-white">
                                                            <Label className="text-muted-foreground text-xs">Selected Color(s)</Label>
                                                            <div className="font-medium">
                                                                {(form.getValues("colorIds") || []).length > 0
                                                                    ? (form.getValues("colorIds") || [])
                                                                        .map((cid: string) => masters.colors.find((c: any) => c.id === cid)?.name || cid)
                                                                        .join(", ")
                                                                    : "None"}
                                                            </div>
                                                        </div>
                                                        <div className="border p-3 rounded-md bg-white">
                                                            <Label className="text-muted-foreground text-xs">Total Variants</Label>
                                                            <div className="font-medium">
                                                                {Math.max((form.getValues("sizeIds") || []).length, 1) *
                                                                    Math.max((form.getValues("colorIds") || []).length, 1)}
                                                            </div>
                                                        </div>
                                                    </>
                                                )}
                                            </div>
                                            <div className="bg-muted p-4 rounded-md">
                                                <p className="text-sm font-medium">Please review the information above before submitting. Creation is final for this step.</p>
                                            </div>
                                        </div>
                                    )}

                                </CardContent>
                                <CardFooter className="flex justify-between">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        onClick={prevStep}
                                        disabled={currentStep === 0 || isSubmitting}
                                    >
                                        Previous
                                    </Button>

                                    {currentStep < STEPS.length - 1 ? (
                                        <Button type="button" onClick={nextStep}>
                                            Next Step
                                        </Button>
                                    ) : (
                                        <Button type="submit" disabled={isSubmitting}>
                                            {isSubmitting ? "Creating..." : "Create Item"}
                                        </Button>
                                    )}
                                </CardFooter>
                            </Card>
                        </form>
                    </Form>
                )}
            </div>
            {/* <pre className="mt-10 p-4 bg-gray-100 rounded text-xs">{JSON.stringify(form.watch(), null, 2)}</pre> */}
        </div>
        </PermissionGuard>
    );
}
