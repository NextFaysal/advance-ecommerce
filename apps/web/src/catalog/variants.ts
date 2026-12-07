// Variant builder — Step 8/9 contract.
// Generates the full cartesian product of attribute values, with a deterministic SKU.
// The admin editor (app/admin/products/new) uses this; the real DB write happens
// in the Step 8 Prisma service, which must keep the same SKU rule.

import type { ProductAttribute, ProductVariant } from "./types";

export interface VariantDraft {
  attributes: Record<string, string>;
  sku: string;
  barcode: string | null;
  pricePoisha: number;
  compareAtPoisha: number | null;
  costPoisha: number | null;
  stock: number;
  imageUrl: string | null;
}

function slugifySegment(value: string): string {
  // Keep it deterministic and URL-safe. When no latin chars remain
  // (e.g. a Bangla value like লাল), fall back to a stable FNV-1a
  // hash of the value itself — NOT a constant: the old constant
  // "var" made every Bangla value slugify identically, so লাল / নীল
  // / সবুজ variants all generated the SAME SKU and collided.
  const latin = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (latin) return latin;
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `var-${(hash >>> 0).toString(36)}`;
}

/**
 * Hard cap on generated drafts (F4, 2026-12-07). The cartesian
 * product grows multiplicatively — 10 attributes × 10 values is
 * 10^10 rows — and the generator used to try to build every one in
 * memory, hanging/OOM-ing the admin editor tab. 200 matches the
 * schema's own per-product variant cap (productInputSchema variants
 * max 200): anything above it could never be saved anyway.
 */
export const MAX_VARIANT_DRAFTS = 200;

/** Typed refusal for an over-cap combination set: the admin must
 *  reduce the option count — drafts are NEVER silently truncated,
 *  because a partial variant set saved as if complete would quietly
 *  drop sellable combinations. */
export class VariantCombinationLimitError extends Error {
  readonly code = "VARIANT_COMBINATION_LIMIT";
  readonly combinations: number;
  readonly limit: number;
  constructor(combinations: number, limit: number) {
    super(
      `Variant combinations (${combinations}) exceed the limit of ${limit}. Reduce the number of options per attribute.`,
    );
    this.name = "VariantCombinationLimitError";
    this.combinations = combinations;
    this.limit = limit;
  }
}

/** Cartesian product of attribute values, in definition order. */
export function generateVariantDrafts(
  productSlug: string,
  attributes: ProductAttribute[],
  defaults: {
    pricePoisha: number;
    compareAtPoisha?: number | null;
    costPoisha?: number | null;
    stock?: number;
  },
): VariantDraft[] {
  if (attributes.length === 0) {
    return [
      {
        attributes: {},
        sku: productSlug.toUpperCase(),
        barcode: null,
        pricePoisha: defaults.pricePoisha,
        compareAtPoisha: defaults.compareAtPoisha ?? null,
        costPoisha: defaults.costPoisha ?? null,
        stock: defaults.stock ?? 0,
        imageUrl: null,
      },
    ];
  }

  // Normalise the attribute set BEFORE counting/building (F4):
  // duplicate keys keep the FIRST definition (the old loop let a
  // repeated key overwrite the combo value while still multiplying
  // the combination count), and duplicate values inside one
  // attribute are dropped so the same combination is never built
  // twice.
  const seenKeys = new Set<string>();
  const normalized: ProductAttribute[] = [];
  for (const attr of attributes) {
    if (seenKeys.has(attr.key)) continue;
    seenKeys.add(attr.key);
    normalized.push({ ...attr, values: [...new Set(attr.values)] });
  }

  // Count BEFORE building: the product of the value counts is the
  // exact draft count, so an over-cap set is refused up front
  // instead of after allocating an unbounded combos array.
  const combinations = normalized.reduce((n, a) => n * a.values.length, 1);
  if (combinations > MAX_VARIANT_DRAFTS) {
    throw new VariantCombinationLimitError(combinations, MAX_VARIANT_DRAFTS);
  }

  let combos: Record<string, string>[] = [{}];
  for (const attr of normalized) {
    const next: Record<string, string>[] = [];
    for (const combo of combos) {
      for (const value of attr.values) {
        next.push({ ...combo, [attr.key]: value });
      }
    }
    combos = next;
  }

  // SKU uniqueness within the draft set: distinct values can still
  // slugify to the same segment ("Red Blue" vs "Red-Blue"), so a
  // colliding SKU gets a deterministic -2 / -3 … suffix in combo
  // order. Non-colliding SKUs keep the historical format exactly, so
  // existing products' SKUs are never renamed by a regeneration.
  const skuCounts = new Map<string, number>();
  return combos.map((combo, index) => {
    const segments = normalized.map((a) => slugifySegment(combo[a.key] ?? ""));
    const baseSku = `${productSlug.toUpperCase()}-${segments.join("-").toUpperCase()}`;
    const seen = skuCounts.get(baseSku) ?? 0;
    skuCounts.set(baseSku, seen + 1);
    const sku = seen === 0 ? baseSku : `${baseSku}-${seen + 1}`;
    return {
      attributes: combo,
      sku,
      barcode: null, // Assigned on save by barcode service (EAN/UPC) or manual entry
      pricePoisha: defaults.pricePoisha,
      compareAtPoisha: defaults.compareAtPoisha ?? null,
      costPoisha: defaults.costPoisha ?? null,
      stock: defaults.stock ?? 0,
      imageUrl: null,
      // index kept out of SKU so re-ordering attributes does not rename existing SKUs
      _index: index,
    } as VariantDraft;
  });
}

/** Find a variant by exact attribute selection, or null. */
export function findVariant(
  variants: ProductVariant[],
  selection: Record<string, string>,
): ProductVariant | null {
  return (
    variants.find((v) => {
      const keys = Object.keys(selection);
      return (
        keys.length === Object.keys(v.attributes).length &&
        keys.every((k) => v.attributes[k] === selection[k])
      );
    }) ?? null
  );
}

/** Validate a draft before save: unique SKU, non-negative price/stock, price in poisha. */
export function validateVariantDrafts(drafts: VariantDraft[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const d of drafts) {
    if (!d.sku) errors.push("Variant SKU missing");
    if (seen.has(d.sku)) errors.push(`Duplicate SKU: ${d.sku}`);
    seen.add(d.sku);
    if (!Number.isInteger(d.pricePoisha) || d.pricePoisha < 0) {
      errors.push(`Invalid price (poisha) for SKU ${d.sku}`);
    }
    if (!Number.isInteger(d.stock) || d.stock < 0) {
      errors.push(`Invalid stock for SKU ${d.sku}`);
    }
  }
  return errors;
}
