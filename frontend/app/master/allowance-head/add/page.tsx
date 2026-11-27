"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, startTransition, addTransitionType } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { createAllowanceHeadsBulk } from "@/lib/actions/allowance-head";
import { createEmptySlabRow, type SlabFormRow, validateAndBuildSlabs } from "@/lib/allowance-slab";
import { toast } from "sonner";
import { ArrowLeft, Loader2, Trash2, DollarSign, Plus } from "lucide-react";
import Link from "next/link";

type AllowanceHeadItem = {
  id: number;
  name: string;
  calculationType: string;
  amount: string;
  percentage: string;
  slabs: SlabFormRow[];
};

export default function AddAllowanceHeadPage() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [items, setItems] = useState<AllowanceHeadItem[]>([
    { id: 1, name: "", calculationType: "Amount", amount: "", percentage: "", slabs: [createEmptySlabRow("0")] },
  ]);

  const addRow = () => {
    setItems([
      ...items,
      { id: Date.now(), name: "", calculationType: "Amount", amount: "", percentage: "", slabs: [createEmptySlabRow("0")] },
    ]);
  };

  const removeRow = (id: number) => {
    if (items.length > 1) setItems(items.filter((it) => it.id !== id));
  };

  const updateItem = (id: number, field: keyof AllowanceHeadItem, value: string) => {
    setItems((prevItems) => 
      prevItems.map((it) => (it.id === id ? { ...it, [field]: value } : it))
    );
  };

  const updateCalculationType = (id: number, value: string) => {
    setItems((prevItems) =>
      prevItems.map((it) => {
        if (it.id === id) {
          return {
            ...it,
            calculationType: value,
            amount: value === "Amount" ? it.amount : "",
            percentage: value === "Percentage" ? it.percentage : "",
            slabs: value === "Slab" ? (it.slabs.length ? it.slabs : [createEmptySlabRow("0")]) : it.slabs,
          };
        }
        return it;
      })
    );
  };

  const addSlabRow = (itemId: number) => {
    setItems((prevItems) =>
      prevItems.map((it) => {
        if (it.id !== itemId) return it;
        const lastSlab = it.slabs[it.slabs.length - 1];
        const nextMin =
          lastSlab?.maxSalary && !Number.isNaN(Number(lastSlab.maxSalary))
            ? String(Number(lastSlab.maxSalary) + 1)
            : "";
        return { ...it, slabs: [...it.slabs, createEmptySlabRow(nextMin)] };
      })
    );
  };

  const removeSlabRow = (itemId: number, slabIndex: number) => {
    setItems((prevItems) =>
      prevItems.map((it) => {
        if (it.id !== itemId || it.slabs.length <= 1) return it;
        return { ...it, slabs: it.slabs.filter((_, idx) => idx !== slabIndex) };
      })
    );
  };

  const updateSlabField = (itemId: number, slabIndex: number, field: keyof SlabFormRow, value: string) => {
    setItems((prevItems) =>
      prevItems.map((it) => {
        if (it.id !== itemId) return it;
        return {
          ...it,
          slabs: it.slabs.map((slab, idx) => (idx === slabIndex ? { ...slab, [field]: value } : slab)),
        };
      })
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const namedItems = items.filter((it) => it.name.trim());

    if (!namedItems.length) {
      toast.error("Please enter at least one allowance head name");
      return;
    }

    const payload: any[] = [];
    for (const it of namedItems) {
      const name = it.name.trim();
      const calculationType = it.calculationType || "Amount";
      const entry: any = { name, calculationType };

      if (calculationType === "Amount") {
        if (!it.amount) {
          toast.error(`Amount is required for "${name}" when calculation type is Amount`);
          return;
        }
        entry.amount = parseFloat(it.amount);
      } else if (calculationType === "Percentage") {
        if (!it.percentage) {
          toast.error(`Percentage is required for "${name}" when calculation type is Percentage`);
          return;
        }
        entry.percentage = parseFloat(it.percentage);
      } else if (calculationType === "Slab") {
        const { slabs, error } = validateAndBuildSlabs(name, it.slabs);
        if (error || !slabs) {
          toast.error(error || `Invalid salary slabs for "${name}"`);
          return;
        }
        entry.slabs = slabs;
      }

      payload.push(entry);
    }

    startTransition(async () => {
      const result = await createAllowanceHeadsBulk(payload);
      if (result.status) {
        toast.success(result.message || "Allowance Head created successfully");
        startTransition(() => {
          addTransitionType("nav-back");
          router.push("/master/allowance-head/list");
        });
      } else {
        toast.error(result.message || "Failed to create allowance heads");
      }
    });
  };

  const handleCancel = () => {
    startTransition(() => {
      addTransitionType("nav-back");
      router.push("/master/allowance-head/list");
    });
  };

  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-6">
        <Link href="/master/allowance-head/list" transitionTypes={["nav-back"]}>
          <Button variant="ghost" size="sm">
            <ArrowLeft className="h-4 w-4 mr-2" />
            Back to List
          </Button>
        </Link>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <DollarSign className="h-5 w-5" />
            Add Allowance Heads
          </CardTitle>
          <CardDescription>Create one or more allowance heads for your organization</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="space-y-4">
              {items.map((item, index) => (
                <div key={item.id} className="border rounded-lg p-5 bg-card shadow-sm hover:shadow-md transition-shadow">
                  <div className="flex items-center justify-between mb-5">
                    <div className="flex items-center gap-2">
                      <div className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-primary-foreground font-semibold text-xs">
                        {index + 1}
                      </div>
                      <Label className="text-base font-semibold">Allowance Head {index + 1}</Label>
                    </div>
                    {items.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => removeRow(item.id)}
                        disabled={isPending}
                        className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                  
                  {/* Compact Horizontal Layout */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {/* Allowance Name */}
                    <div className="space-y-2">
                      <Label htmlFor={`name-${item.id}`} className="text-sm font-medium">
                        Allowance Name <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id={`name-${item.id}`}
                        placeholder="Enter allowance head name"
                        value={item.name}
                        onChange={(e) => updateItem(item.id, "name", e.target.value)}
                        disabled={isPending}
                        required
                        className="h-10"
                      />
                    </div>

                    {/* Calculation Type Radio Buttons */}
                    <div className="space-y-2">
                      <Label className="text-sm font-medium">
                        Calculation Type <span className="text-destructive">*</span>
                      </Label>
                      <div className="flex items-center h-10 border rounded-md px-3 bg-background">
                        <RadioGroup
                          value={item.calculationType}
                          onValueChange={(value) => {
                            updateCalculationType(item.id, value);
                          }}
                          disabled={isPending}
                          className="flex gap-4 flex-wrap"
                        >
                          <div className="flex items-center space-x-2">
                            <RadioGroupItem value="Amount" id={`calc-amount-${item.id}`} />
                            <Label htmlFor={`calc-amount-${item.id}`} className="cursor-pointer font-normal text-sm">
                              Amount
                            </Label>
                          </div>
                          <div className="flex items-center space-x-2">
                            <RadioGroupItem value="Percentage" id={`calc-percentage-${item.id}`} />
                            <Label htmlFor={`calc-percentage-${item.id}`} className="cursor-pointer font-normal text-sm">
                              Percent
                            </Label>
                          </div>
                          <div className="flex items-center space-x-2">
                            <RadioGroupItem value="Slab" id={`calc-slab-${item.id}`} />
                            <Label htmlFor={`calc-slab-${item.id}`} className="cursor-pointer font-normal text-sm">
                              Salary Slab
                            </Label>
                          </div>
                        </RadioGroup>
                      </div>
                    </div>

                    {/* Amount, Percentage or Salary Slab Summary */}
                    <div className="space-y-2">
                      {item.calculationType === "Amount" ? (
                        <>
                          <Label htmlFor={`amount-${item.id}`} className="text-sm font-medium">
                            Amount <span className="text-destructive">*</span>
                          </Label>
                          <Input
                            id={`amount-${item.id}`}
                            type="number"
                            step="0.01"
                            min="0"
                            placeholder="0.00"
                            value={item.amount}
                            onChange={(e) => updateItem(item.id, "amount", e.target.value)}
                            disabled={isPending}
                            required
                            className="h-10"
                          />
                        </>
                      ) : item.calculationType === "Percentage" ? (
                        <>
                          <Label htmlFor={`percentage-${item.id}`} className="text-sm font-medium">
                            Percentage <span className="text-destructive">*</span>
                          </Label>
                          <Input
                            id={`percentage-${item.id}`}
                            type="number"
                            step="0.01"
                            min="0"
                            max="100"
                            placeholder="0.00"
                            value={item.percentage}
                            onChange={(e) => updateItem(item.id, "percentage", e.target.value)}
                            disabled={isPending}
                            required
                            className="h-10"
                          />
                        </>
                      ) : (
                        <>
                          <Label className="text-sm font-medium">Salary Slabs</Label>
                          <div className="h-10 flex items-center px-3 border rounded-md bg-background text-sm text-muted-foreground">
                            {item.slabs.length} slab{item.slabs.length > 1 ? "s" : ""} configured below
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {item.calculationType === "Slab" && (
                    <div className="mt-4 pt-4 border-t space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <Label className="text-sm font-medium">
                            Salary Range Slabs <span className="text-destructive">*</span>
                          </Label>
                          <p className="text-xs text-muted-foreground">
                            Example: 0 – 30,000 → 1,500 | 30,001 – 50,000 → 2,500 | 50,001+ (leave Max empty) → 3,000
                          </p>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => addSlabRow(item.id)}
                          disabled={isPending}
                        >
                          <Plus className="h-3.5 w-3.5 mr-1" />
                          Add Slab
                        </Button>
                      </div>

                      <div className="space-y-2">
                        {item.slabs.map((slab, slabIdx) => (
                          <div key={slabIdx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end bg-background p-2.5 rounded-md border">
                            <div className="sm:col-span-4 space-y-1">
                              <Label className="text-xs">Min Salary *</Label>
                              <Input
                                type="number"
                                min="0"
                                step="1"
                                placeholder="0"
                                value={slab.minSalary}
                                onChange={(e) => updateSlabField(item.id, slabIdx, "minSalary", e.target.value)}
                                disabled={isPending}
                                required
                                className="h-9"
                              />
                            </div>
                            <div className="sm:col-span-4 space-y-1">
                              <Label className="text-xs">Max Salary (Empty = Above)</Label>
                              <Input
                                type="number"
                                min="0"
                                step="1"
                                placeholder="No limit (above)"
                                value={slab.maxSalary}
                                onChange={(e) => updateSlabField(item.id, slabIdx, "maxSalary", e.target.value)}
                                disabled={isPending}
                                className="h-9"
                              />
                            </div>
                            <div className="sm:col-span-3 space-y-1">
                              <Label className="text-xs">Allowance Amount *</Label>
                              <Input
                                type="number"
                                min="0"
                                step="0.01"
                                placeholder="0.00"
                                value={slab.amount}
                                onChange={(e) => updateSlabField(item.id, slabIdx, "amount", e.target.value)}
                                disabled={isPending}
                                required
                                className="h-9"
                              />
                            </div>
                            <div className="sm:col-span-1 flex justify-end">
                              {item.slabs.length > 1 && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-9 w-9 text-destructive hover:text-destructive"
                                  onClick={() => removeSlabRow(item.id, slabIdx)}
                                  disabled={isPending}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="flex flex-col sm:flex-row gap-3 justify-between items-start sm:items-center pt-4 border-t">
              <div className="flex gap-2">
                <Button type="submit" disabled={isPending} size="lg">
                  {isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Create {items.length > 1 ? `${items.length} Allowance Heads` : "Allowance Head"}
                </Button>
                <Button type="button" variant="outline" onClick={() => {
                  startTransition(() => {
                    addTransitionType("nav-back");
                    router.back();
                  });
                }} size="lg" disabled={isPending}>
                  Cancel
                </Button>
              </div>
              <Button
                type="button"
                variant="ghost"
                onClick={addRow}
                disabled={isPending}
                className="text-primary hover:text-primary hover:bg-primary/10"
              >
                <DollarSign className="h-4 w-4 mr-2" />
                Add More Allowance Head
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
