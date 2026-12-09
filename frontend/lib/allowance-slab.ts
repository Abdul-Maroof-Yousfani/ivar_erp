import type { AllowanceSlab } from "@/lib/actions/allowance-head";

export interface SlabFormRow {
  minSalary: string;
  maxSalary: string;
  amount: string;
}

export const createEmptySlabRow = (minSalary = ""): SlabFormRow => ({
  minSalary,
  maxSalary: "",
  amount: "",
});

export function toSlabFormRows(slabs?: AllowanceSlab[] | null): SlabFormRow[] {
  if (!slabs || slabs.length === 0) {
    return [createEmptySlabRow("0")];
  }
  return slabs.map((slab) => ({
    minSalary: slab.minSalary !== undefined && slab.minSalary !== null ? String(slab.minSalary) : "0",
    maxSalary: slab.maxSalary !== undefined && slab.maxSalary !== null ? String(slab.maxSalary) : "",
    amount: slab.amount !== undefined && slab.amount !== null ? String(slab.amount) : "",
  }));
}

export function validateAndBuildSlabs(
  itemName: string,
  rows: SlabFormRow[]
): { slabs?: AllowanceSlab[]; error?: string } {
  if (!rows || rows.length === 0) {
    return { error: `At least one salary slab is required for "${itemName}"` };
  }

  const parsed: AllowanceSlab[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const minStr = row.minSalary.trim();
    const maxStr = row.maxSalary.trim();
    const amtStr = row.amount.trim();

    if (minStr === "" || amtStr === "") {
      return { error: `Min Salary and Allowance Amount are required in slab #${i + 1} for "${itemName}"` };
    }

    const minSalary = Number(minStr);
    const amount = Number(amtStr);
    const maxSalary = maxStr !== "" ? Number(maxStr) : null;

    if (!Number.isFinite(minSalary) || minSalary < 0) {
      return { error: `Invalid Min Salary in slab #${i + 1} for "${itemName}"` };
    }
    if (!Number.isFinite(amount) || amount < 0) {
      return { error: `Invalid Allowance Amount in slab #${i + 1} for "${itemName}"` };
    }
    if (maxSalary !== null && (!Number.isFinite(maxSalary) || maxSalary < minSalary)) {
      return { error: `Max Salary must be greater than or equal to Min Salary in slab #${i + 1} for "${itemName}"` };
    }

    parsed.push({ minSalary, maxSalary, amount });
  }

  parsed.sort((a, b) => a.minSalary - b.minSalary);

  for (let i = 0; i < parsed.length - 1; i++) {
    const current = parsed[i];
    const next = parsed[i + 1];
    if (current.maxSalary === null || current.maxSalary === undefined) {
      return { error: `Open-ended slab (${current.minSalary}+) for "${itemName}" must be the last slab` };
    }
    if (next.minSalary <= current.maxSalary) {
      return {
        error: `Salary slabs overlap for "${itemName}" (${current.minSalary}–${current.maxSalary} overlaps with ${next.minSalary})`,
      };
    }
  }

  return { slabs: parsed };
}

export function resolveAllowanceSlabAmount(
  slabs: AllowanceSlab[] | null | undefined,
  salary: number
): number | null {
  if (!slabs || slabs.length === 0 || !Number.isFinite(salary)) {
    return null;
  }

  const sorted = [...slabs].sort((a, b) => Number(a.minSalary) - Number(b.minSalary));
  const matched = sorted.find((slab) => {
    const min = Number(slab.minSalary);
    const max = slab.maxSalary !== null && slab.maxSalary !== undefined ? Number(slab.maxSalary) : null;
    return salary >= min && (max === null || salary <= max);
  });

  return matched ? Number(matched.amount) : null;
}

export function formatAllowanceSlabsSummary(slabs?: AllowanceSlab[] | null): string {
  if (!slabs || slabs.length === 0) return "No slabs";
  const sorted = [...slabs].sort((a, b) => Number(a.minSalary) - Number(b.minSalary));
  return sorted
    .map((slab) => {
      const min = Number(slab.minSalary).toLocaleString();
      const range =
        slab.maxSalary !== null && slab.maxSalary !== undefined
          ? `${min}–${Number(slab.maxSalary).toLocaleString()}`
          : `${min}+`;
      return `${range}: ${Number(slab.amount).toLocaleString()}`;
    })
    .join(" | ");
}
