/**
 * B2B group pricing — ADV-14 remainder (doc 22).
 *
 * Server-only (imports the Prisma client).
 *
 * STORAGE: ONE Setting JSON document, key `b2b.groups`:
 *   { groups: [{ id, name, discountBps }],
 *     assignments: { [b2bCustomerId]: groupId },
 *     overrides:   { [groupId]: { [variantId]: pricePoisha } } }
 * No schema change (this wave's constraint). The doc is machine-shaped,
 * so it bypasses the generic settings API — which rejects unregistered
 * keys by design — and is written directly over prisma.setting with
 * category "b2b", the house pattern for Setting docs (team docs,
 * warehouse pick lists, security IP rules). A missing/corrupt doc
 * parses to the EMPTY doc: no groups, catalogue prices — pricing never
 * throws into a buyer flow.
 *
 * RESOLUTION (one rule, applied everywhere below; W7 added tiers):
 *   1. group override for (buyer's group, variant) — the negotiated
 *      contract price — wins outright, at any quantity;
 *   2. otherwise the buyer pays the LOWEST of { applicable quantity
 *      tier, catalogue − group discountBps (integer floor math, the
 *      codebase's bps convention), catalogue }.
 *   Lowest-of (rather than strict tier-beats-group) guarantees that
 *   ordering MORE can never raise the unit price and that a tier set
 *   above a group's discounted price is simply inert for that group
 *   instead of a trap. The winning source is reported honestly.
 *
 * QUANTITY TIERS (W7): a second Setting doc, key `b2b.tiers`:
 *   { variantTiers: { [variantId]: [{ minQty, unitPricePoisha }] },
 *     globalTiers:  [{ minQty, discountBps }] }
 * Per-variant absolute prices are the wholesale norm (and match the
 * override style); global %-off tiers cover the long tail without
 * pricing every variant. Same doc pattern as groups = no migration,
 * one audited whole-doc write, corrupt doc degrades to no tiers.
 * A table would buy per-row queries this read pattern (load whole
 * price book, resolve in memory) never needs.
 *
 * WHERE IT APPLIES: the B2B portal price list (portal.ts consumers +
 * GET /api/v1/public/account/b2b/products) and the lines snapshotted
 * into buyer-submitted quotation requests (src/b2b/requests.ts).
 * WHERE IT DELIBERATELY DOES NOT: retail checkout/cart, POS, staff-
 * created quotations (staff type the contract price themselves), and
 * conversions — convertQuotation never re-prices a quotation.
 */
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import type {
  B2bAppliedTier,
  B2bGlobalQuantityTier,
  B2bGroupsDoc,
  B2bPortalPriceList,
  B2bPortalProductVariant,
  B2bPriceGroup,
  B2bQuantityTier,
  B2bResolvedVariantPrice,
  B2bTierBreak,
  B2bTiersDoc,
} from "./types";

export const B2B_GROUPS_SETTING_KEY = "b2b.groups";

export const EMPTY_B2B_GROUPS_DOC: B2bGroupsDoc = {
  groups: [],
  assignments: {},
  overrides: {},
};

const priceGroupSchema = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "group id must be letters, digits, '-' or '_'"),
  name: z.string().trim().min(1).max(120),
  discountBps: z.number().int().min(0).max(10_000),
});

export const b2bGroupsDocSchema = z
  .object({
    groups: z.array(priceGroupSchema).max(100),
    assignments: z.record(z.string().min(1), z.string().min(1)),
    overrides: z.record(
      z.string().min(1),
      z.record(z.string().min(1), z.number().int().nonnegative()),
    ),
  })
  .superRefine((doc, ctx) => {
    const groupIds = new Set<string>();
    doc.groups.forEach((group, i) => {
      if (groupIds.has(group.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["groups", i, "id"],
          message: `Duplicate group id: ${group.id}`,
        });
      }
      groupIds.add(group.id);
    });
    for (const [customerId, groupId] of Object.entries(doc.assignments)) {
      if (!groupIds.has(groupId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["assignments", customerId],
          message: `Assignment references unknown group: ${groupId}`,
        });
      }
    }
    for (const groupId of Object.keys(doc.overrides)) {
      if (!groupIds.has(groupId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["overrides", groupId],
          message: `Overrides reference unknown group: ${groupId}`,
        });
      }
    }
  });

/** Parse a stored doc; anything unreadable degrades to the empty doc. */
export function parseB2bGroupsDoc(raw: string | null | undefined): B2bGroupsDoc {
  if (raw === null || raw === undefined || raw.trim() === "") return EMPTY_B2B_GROUPS_DOC;
  try {
    const parsed = b2bGroupsDocSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : EMPTY_B2B_GROUPS_DOC;
  } catch {
    return EMPTY_B2B_GROUPS_DOC;
  }
}

export async function readB2bGroupsDoc(): Promise<B2bGroupsDoc> {
  const row = await prisma.setting.findUnique({ where: { key: B2B_GROUPS_SETTING_KEY } });
  return parseB2bGroupsDoc(row?.value);
}

export async function writeB2bGroupsDoc(doc: B2bGroupsDoc, actorId: string): Promise<void> {
  const value = JSON.stringify(doc);
  await prisma.setting.upsert({
    where: { key: B2B_GROUPS_SETTING_KEY },
    create: {
      key: B2B_GROUPS_SETTING_KEY,
      value,
      valueEncrypted: false,
      isPublic: false,
      category: "b2b",
      description: "B2B group pricing (JSON, ADV-14): groups, customer assignments, per-variant price overrides",
      updatedById: actorId,
    },
    update: { value, valueEncrypted: false, updatedById: actorId },
  });
}

/**
 * Referential integrity against the live catalogue/accounts: every
 * assignment key must be a real (non-deleted) B2bCustomer and every
 * override key a real (non-deleted) ProductVariant. Returns ALL
 * problems (empty = writable); group-internal references are already
 * covered by the zod schema above.
 */
export async function validateB2bGroupsDocReferences(doc: B2bGroupsDoc): Promise<string[]> {
  const problems: string[] = [];
  const customerIds = Object.keys(doc.assignments);
  if (customerIds.length > 0) {
    const found = await prisma.b2bCustomer.findMany({
      where: { id: { in: customerIds }, deletedAt: null },
      select: { id: true },
    });
    const foundIds = new Set(found.map((c) => c.id));
    for (const id of customerIds) {
      if (!foundIds.has(id)) problems.push(`Assignment references unknown B2B customer: ${id}`);
    }
  }
  const variantIds = [...new Set(Object.values(doc.overrides).flatMap((m) => Object.keys(m)))];
  if (variantIds.length > 0) {
    const found = await prisma.productVariant.findMany({
      where: { id: { in: variantIds }, deletedAt: null },
      select: { id: true },
    });
    const foundIds = new Set(found.map((v) => v.id));
    for (const id of variantIds) {
      if (!foundIds.has(id)) problems.push(`Override references unknown variant: ${id}`);
    }
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/* Quantity tiers doc (W7)                                             */
/* ------------------------------------------------------------------ */

export const B2B_TIERS_SETTING_KEY = "b2b.tiers";

export const EMPTY_B2B_TIERS_DOC: B2bTiersDoc = {
  variantTiers: {},
  globalTiers: [],
};

/** Same ceiling as an RFQ line (requests.ts MAX_LINE_QUANTITY). */
export const B2B_TIER_MAX_MIN_QTY = 1_000_000;
const MAX_TIERS_PER_VARIANT = 20;
const MAX_TIER_VARIANTS = 2_000;
const MAX_GLOBAL_TIERS = 20;

const variantTierSchema = z.object({
  // minQty >= 2: quantity 1 is the base price. A tier at 1 would be
  // a stealth price override for EVERY buyer — that is what group
  // overrides (per group, deliberate) are for.
  minQty: z.number().int().min(2).max(B2B_TIER_MAX_MIN_QTY),
  unitPricePoisha: z.number().int().positive(),
});

const globalTierSchema = z.object({
  minQty: z.number().int().min(2).max(B2B_TIER_MAX_MIN_QTY),
  discountBps: z.number().int().min(1).max(10_000),
});

export const b2bTiersDocSchema = z
  .object({
    variantTiers: z.record(
      z.string().min(1),
      z.array(variantTierSchema).min(1).max(MAX_TIERS_PER_VARIANT),
    ),
    globalTiers: z.array(globalTierSchema).max(MAX_GLOBAL_TIERS),
  })
  .superRefine((doc, ctx) => {
    if (Object.keys(doc.variantTiers).length > MAX_TIER_VARIANTS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["variantTiers"],
        message: `Too many variants with tiers (max ${MAX_TIER_VARIANTS}).`,
      });
    }
    for (const [variantId, tiers] of Object.entries(doc.variantTiers)) {
      tiers.forEach((tier, i) => {
        const prev = tiers[i - 1];
        if (prev === undefined) return;
        if (tier.minQty <= prev.minQty) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["variantTiers", variantId, i, "minQty"],
            message: `Tier minQty must be strictly ascending (got ${tier.minQty} after ${prev.minQty}).`,
          });
        }
        if (tier.unitPricePoisha >= prev.unitPricePoisha) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["variantTiers", variantId, i, "unitPricePoisha"],
            message: `Tier price must decrease as quantity rises (got ${tier.unitPricePoisha} poisha after ${prev.unitPricePoisha}).`,
          });
        }
      });
    }
    doc.globalTiers.forEach((tier, i) => {
      const prev = doc.globalTiers[i - 1];
      if (prev === undefined) return;
      if (tier.minQty <= prev.minQty) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["globalTiers", i, "minQty"],
          message: `Global tier minQty must be strictly ascending (got ${tier.minQty} after ${prev.minQty}).`,
        });
      }
      if (tier.discountBps <= prev.discountBps) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["globalTiers", i, "discountBps"],
          message: `Global tier discount must increase as quantity rises (got ${tier.discountBps} bps after ${prev.discountBps}).`,
        });
      }
    });
  });

/** Parse a stored doc; anything unreadable degrades to no tiers. */
export function parseB2bTiersDoc(raw: string | null | undefined): B2bTiersDoc {
  if (raw === null || raw === undefined || raw.trim() === "") return EMPTY_B2B_TIERS_DOC;
  try {
    const parsed = b2bTiersDocSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : EMPTY_B2B_TIERS_DOC;
  } catch {
    return EMPTY_B2B_TIERS_DOC;
  }
}

export async function readB2bTiersDoc(): Promise<B2bTiersDoc> {
  const row = await prisma.setting.findUnique({ where: { key: B2B_TIERS_SETTING_KEY } });
  return parseB2bTiersDoc(row?.value);
}

export async function writeB2bTiersDoc(doc: B2bTiersDoc, actorId: string): Promise<void> {
  const value = JSON.stringify(doc);
  await prisma.setting.upsert({
    where: { key: B2B_TIERS_SETTING_KEY },
    create: {
      key: B2B_TIERS_SETTING_KEY,
      value,
      valueEncrypted: false,
      isPublic: false,
      category: "b2b",
      description: "B2B wholesale quantity tiers (JSON, W7): per-variant tier prices + global discount tiers",
      updatedById: actorId,
    },
    update: { value, valueEncrypted: false, updatedById: actorId },
  });
}

/**
 * Referential integrity + sanity against the live catalogue: every
 * variant key must be a real (non-deleted) ProductVariant and every
 * tier price must be at or below the variant's CURRENT catalogue
 * price — a tier above catalogue can never apply (lowest-of), so it
 * is almost certainly a taka/poisha typo and is rejected at save
 * time with the numbers named. (If catalogue later drops below a
 * stored tier, lowest-of keeps buyers safe without a rewrite.)
 */
export async function validateB2bTiersDocReferences(doc: B2bTiersDoc): Promise<string[]> {
  const problems: string[] = [];
  const variantIds = Object.keys(doc.variantTiers);
  if (variantIds.length === 0) return problems;
  const found = await prisma.productVariant.findMany({
    where: { id: { in: variantIds }, deletedAt: null },
    select: { id: true, sku: true, pricePoisha: true },
  });
  const byId = new Map(found.map((v) => [v.id, v]));
  for (const variantId of variantIds) {
    const variant = byId.get(variantId);
    if (variant === undefined) {
      problems.push(`Tiers reference unknown variant: ${variantId}`);
      continue;
    }
    for (const tier of doc.variantTiers[variantId] ?? []) {
      if (tier.unitPricePoisha > variant.pricePoisha) {
        problems.push(
          `Tier price for SKU ${variant.sku} at qty ${tier.minQty}+ is ${tier.unitPricePoisha} poisha, above its catalogue price ${variant.pricePoisha} poisha — a quantity tier must not exceed catalogue.`,
        );
      }
    }
  }
  return problems;
}

/** Highest tier whose minQty the quantity reaches, or null. Tiers
 *  are stored strictly ascending (schema-enforced). */
export function applicableVariantTier(
  tiers: readonly B2bQuantityTier[] | undefined,
  quantity: number,
): B2bQuantityTier | null {
  if (tiers === undefined) return null;
  let hit: B2bQuantityTier | null = null;
  for (const tier of tiers) {
    if (quantity >= tier.minQty) hit = tier;
  }
  return hit;
}

export function applicableGlobalTier(
  tiers: readonly B2bGlobalQuantityTier[],
  quantity: number,
): B2bGlobalQuantityTier | null {
  let hit: B2bGlobalQuantityTier | null = null;
  for (const tier of tiers) {
    if (quantity >= tier.minQty) hit = tier;
  }
  return hit;
}

/* ------------------------------------------------------------------ */
/* Resolver (pure)                                                     */
/* ------------------------------------------------------------------ */

export function assignedB2bGroup(
  doc: B2bGroupsDoc,
  b2bCustomerId: string,
): B2bPriceGroup | null {
  const groupId = doc.assignments[b2bCustomerId];
  if (!groupId) return null;
  return doc.groups.find((g) => g.id === groupId) ?? null;
}

/** Catalogue price after a bps discount — floor math, never negative. */
export function discountedPricePoisha(cataloguePricePoisha: number, discountBps: number): number {
  if (discountBps <= 0) return cataloguePricePoisha;
  if (discountBps >= 10_000) return 0;
  return Math.floor((cataloguePricePoisha * (10_000 - discountBps)) / 10_000);
}

export interface ResolveB2bVariantPriceOptions {
  /** Line quantity the price is for (default 1 = base price). */
  quantity?: number;
  /** Quantity tiers doc; omit/null = no tiers (pre-W7 behaviour). */
  tiersDoc?: B2bTiersDoc | null;
}

/**
 * THE B2B price rule (see header): override outright; otherwise the
 * lowest of { applicable quantity tier, group discount, catalogue }.
 * Pure — callers load both docs once and resolve many lines.
 * Retail checkout / POS / public catalogue never call this.
 */
export function resolveB2bVariantPrice(
  doc: B2bGroupsDoc,
  b2bCustomerId: string,
  variant: { id: string; pricePoisha: number },
  options: ResolveB2bVariantPriceOptions = {},
): B2bResolvedVariantPrice {
  const quantity =
    options.quantity !== undefined &&
    Number.isInteger(options.quantity) &&
    options.quantity >= 1
      ? options.quantity
      : 1;
  const group = assignedB2bGroup(doc, b2bCustomerId);
  const base = {
    variantId: variant.id,
    cataloguePricePoisha: variant.pricePoisha,
    group,
    quantity,
  };

  const override = group === null ? undefined : doc.overrides[group.id]?.[variant.id];
  if (override !== undefined) {
    return {
      ...base,
      effectivePricePoisha: override,
      pricingSource: "override",
      discountBpsApplied: 0,
      tierApplied: null,
    };
  }

  let bestPrice = variant.pricePoisha;
  let bestSource: B2bResolvedVariantPrice["pricingSource"] = "catalogue";
  let bestBps = 0;
  if (group !== null && group.discountBps > 0) {
    const discounted = discountedPricePoisha(variant.pricePoisha, group.discountBps);
    if (discounted < bestPrice) {
      bestPrice = discounted;
      bestSource = "group_discount";
      bestBps = group.discountBps;
    }
  }

  // Quantity tier candidate: per-variant absolute vs global %-off,
  // lowest wins; the variant tier wins a tie (more specific).
  let tier: B2bAppliedTier | null = null;
  let tierBps = 0;
  const tiersDoc = options.tiersDoc ?? null;
  if (tiersDoc !== null && quantity >= 2) {
    const variantTier = applicableVariantTier(tiersDoc.variantTiers[variant.id], quantity);
    if (variantTier !== null) {
      tier = { scope: "variant", minQty: variantTier.minQty, unitPricePoisha: variantTier.unitPricePoisha };
    }
    const globalTier = applicableGlobalTier(tiersDoc.globalTiers, quantity);
    if (globalTier !== null) {
      const globalPrice = discountedPricePoisha(variant.pricePoisha, globalTier.discountBps);
      if (tier === null || globalPrice < tier.unitPricePoisha) {
        tier = { scope: "global", minQty: globalTier.minQty, unitPricePoisha: globalPrice };
        tierBps = globalTier.discountBps;
      }
    }
  }
  if (
    tier !== null &&
    (tier.unitPricePoisha < bestPrice ||
      // Tie with the group discount: name the tier — it is the
      // quantity-driven reason the buyer reached this price.
      (tier.unitPricePoisha === bestPrice && bestSource === "group_discount"))
  ) {
    return {
      ...base,
      effectivePricePoisha: tier.unitPricePoisha,
      pricingSource: "quantity_tier",
      discountBpsApplied: tier.scope === "global" ? tierBps : 0,
      tierApplied: tier,
    };
  }

  return {
    ...base,
    effectivePricePoisha: bestPrice,
    pricingSource: bestSource,
    discountBpsApplied: bestBps,
    tierApplied: null,
  };
}

/**
 * Displayable quantity breaks for THIS buyer on one variant: the
 * effective price at each configured break (variant + global union),
 * keeping only breaks that actually drop below the quantity-1 price
 * and strictly decrease — so an override (or a deeper group
 * discount) that already beats every tier shows no misleading
 * breaks, and the buyer sees exactly what ordering more saves.
 */
export function b2bTierBreaksForVariant(
  groupsDoc: B2bGroupsDoc,
  tiersDoc: B2bTiersDoc,
  b2bCustomerId: string,
  variant: { id: string; pricePoisha: number },
): B2bTierBreak[] {
  const minQtys = [
    ...new Set([
      ...(tiersDoc.variantTiers[variant.id] ?? []).map((t) => t.minQty),
      ...tiersDoc.globalTiers.map((t) => t.minQty),
    ]),
  ].sort((a, b) => a - b);
  if (minQtys.length === 0) return [];
  const basePrice = resolveB2bVariantPrice(groupsDoc, b2bCustomerId, variant, {
    quantity: 1,
    tiersDoc,
  }).effectivePricePoisha;
  const breaks: B2bTierBreak[] = [];
  let previous = basePrice;
  for (const minQty of minQtys) {
    const price = resolveB2bVariantPrice(groupsDoc, b2bCustomerId, variant, {
      quantity: minQty,
      tiersDoc,
    }).effectivePricePoisha;
    if (price < previous) {
      breaks.push({ minQty, unitPricePoisha: price });
      previous = price;
    }
  }
  return breaks;
}

/* ------------------------------------------------------------------ */
/* Portal price list                                                   */
/* ------------------------------------------------------------------ */

function attributesLabel(attributes: unknown): string {
  if (attributes === null || typeof attributes !== "object" || Array.isArray(attributes)) return "";
  return Object.entries(attributes as Record<string, unknown>)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(" · ");
}

export interface B2bPortalPriceListOptions {
  /** 1-based product page (default 1). */
  page?: number;
  /** Products per page, clamped 1..100 (default 100 — pre-W7 cap). */
  pageSize?: number;
  /** Matches product title (bn/en), slug, or variant SKU. */
  search?: string;
}

/**
 * The portal's product/price display: ACTIVE, live (publishAt gate —
 * the same public-visibility rule as the storefront), non-deleted
 * products with at least one active variant, each variant priced for
 * THIS buyer at quantity 1 plus its effective quantity breaks (W7).
 * Search + pagination over products replace the old flat 100 cap
 * (audit Low). Cost is never selected, so it can never leak.
 */
export async function listB2bPortalPriceList(
  b2bCustomerId: string,
  options: B2bPortalPriceListOptions = {},
): Promise<B2bPortalPriceList> {
  const pageSize = Math.min(100, Math.max(1, Math.trunc(options.pageSize ?? 100) || 100));
  const requestedPage = Math.max(1, Math.trunc(options.page ?? 1) || 1);
  const search = (options.search ?? "").trim();
  const [doc, tiersDoc] = await Promise.all([readB2bGroupsDoc(), readB2bTiersDoc()]);
  const group = assignedB2bGroup(doc, b2bCustomerId);
  const now = new Date();
  const where = {
    status: "ACTIVE" as const,
    deletedAt: null,
    OR: [{ publishAt: null }, { publishAt: { lte: now } }],
    variants: { some: { isActive: true, deletedAt: null } },
    ...(search === ""
      ? {}
      : {
          AND: [
            {
              OR: [
                { titleBn: { contains: search, mode: "insensitive" as const } },
                { titleEn: { contains: search, mode: "insensitive" as const } },
                { slug: { contains: search, mode: "insensitive" as const } },
                {
                  variants: {
                    some: {
                      isActive: true,
                      deletedAt: null,
                      sku: { contains: search, mode: "insensitive" as const },
                    },
                  },
                },
              ],
            },
          ],
        }),
  };
  const totalProducts = await prisma.product.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalProducts / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const products = await prisma.product.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    skip: (page - 1) * pageSize,
    take: pageSize,
    select: {
      id: true,
      slug: true,
      titleBn: true,
      titleEn: true,
      priceOnRequest: true,
      variants: {
        where: { isActive: true, deletedAt: null },
        orderBy: { sku: "asc" },
        select: {
          id: true, sku: true, attributes: true, stock: true, pricePoisha: true,
        },
      },
    },
  });
  const out: B2bPortalProductVariant[] = [];
  for (const product of products) {
    for (const variant of product.variants) {
      const variantRef = { id: variant.id, pricePoisha: variant.pricePoisha };
      const resolved = resolveB2bVariantPrice(doc, b2bCustomerId, variantRef, {
        quantity: 1,
        tiersDoc,
      });
      out.push({
        productId: product.id,
        productSlug: product.slug,
        productNameBn: product.titleBn,
        productNameEn: product.titleEn,
        variantId: variant.id,
        sku: variant.sku,
        attributesLabel: attributesLabel(variant.attributes),
        stock: variant.stock,
        cataloguePricePoisha: variant.pricePoisha,
        effectivePricePoisha: resolved.effectivePricePoisha,
        pricingSource: resolved.pricingSource,
        priceOnRequest: product.priceOnRequest,
        tierBreaks: b2bTierBreaksForVariant(doc, tiersDoc, b2bCustomerId, variantRef),
      });
    }
  }
  return { group, products: out, page, pageSize, totalProducts, totalPages };
}

/* ------------------------------------------------------------------ */
/* Admin support                                                       */
/* ------------------------------------------------------------------ */

export interface B2bOverrideVariantOption {
  variantId: string;
  sku: string;
  productNameBn: string;
  productNameEn: string;
  productStatus: string;
  isActive: boolean;
  cataloguePricePoisha: number;
  stock: number;
}

/** Variants an admin may target with an override (any live record —
 *  an override for a temporarily inactive variant is legitimate). */
export async function listB2bOverrideVariantOptions(limit = 500): Promise<B2bOverrideVariantOption[]> {
  const rows = await prisma.productVariant.findMany({
    where: { deletedAt: null, product: { deletedAt: null } },
    orderBy: { sku: "asc" },
    take: limit,
    select: {
      id: true, sku: true, isActive: true, pricePoisha: true, stock: true,
      product: { select: { titleBn: true, titleEn: true, status: true } },
    },
  });
  return rows.map((row) => ({
    variantId: row.id,
    sku: row.sku,
    productNameBn: row.product.titleBn,
    productNameEn: row.product.titleEn,
    productStatus: row.product.status,
    isActive: row.isActive,
    cataloguePricePoisha: row.pricePoisha,
    stock: row.stock,
  }));
}

/** Display metadata for variants that already carry tiers (admin
 *  tiers card) — by id, so a configured variant is never lost behind
 *  the override picker's 500-row cap. Soft-deleted variants are
 *  omitted; saving then rejects the stale key with it named. */
export async function listB2bTierVariantOptions(
  variantIds: string[],
): Promise<B2bOverrideVariantOption[]> {
  if (variantIds.length === 0) return [];
  const rows = await prisma.productVariant.findMany({
    where: { id: { in: variantIds }, deletedAt: null, product: { deletedAt: null } },
    orderBy: { sku: "asc" },
    select: {
      id: true, sku: true, isActive: true, pricePoisha: true, stock: true,
      product: { select: { titleBn: true, titleEn: true, status: true } },
    },
  });
  return rows.map((row) => ({
    variantId: row.id,
    sku: row.sku,
    productNameBn: row.product.titleBn,
    productNameEn: row.product.titleEn,
    productStatus: row.product.status,
    isActive: row.isActive,
    cataloguePricePoisha: row.pricePoisha,
    stock: row.stock,
  }));
}
