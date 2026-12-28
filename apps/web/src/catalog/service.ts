// Catalog service — Agent 8; Prisma DB swap completed 2026-10-24.
// Persistence: PrismaCatalogRepository below is backed by the real
// generated Prisma client (@advance-ecommerce/db exports `prisma`) and
// the merged schema in packages/db/prisma/schema.prisma (Product /
// ProductVariant / ProductImage / Category / Brand / StockMovement /
// InventoryItem / Warehouse). Routes obtain it via
// getCatalogRepository() in ./api.ts, which throws DbNotReadyError
// (routes return 503 DB_NOT_READY) if the client is unavailable —
// runtime reads and writes hit the database ONLY; there is no mock
// fallback at runtime anymore. MockCatalogRepository is retained
// solely as a labelled in-memory fixture for tests.
//
// Invariants kept from the original contract:
//  - Money: integer poisha everywhere. No float.
//  - Slug unique (checked in routes, DB unique constraint is the
//    backstop); soft delete (deletedAt) respected on every read.
//  - Stock: variant.stock is a denormalized cache. Initial and adjusted
//    quantities are ALSO written to the stock_movements ledger plus
//    InventoryItem by the Prisma adapter (see the adapter notes for the
//    INITIAL_STOCK -> PURCHASE_RECEIVE mapping); if no warehouse exists
//    to book the movement against, the write reports
//    `ledgerPending: true` instead of silently dropping it.

import { z } from "zod";
import type {
  BundleComponentView,
  Category,
  DigitalFileMeta,
  FaqItem,
  LocalizedText,
  PreorderTerms,
  Product,
  ProductImage,
  ProductStatus,
  ProductType,
  ProductVariant,
  PublicProduct,
  SizeChart,
} from "./types";
import { computeBundleAvailability, isSaleActive, publicVariantStockState, toPublicProduct } from "./types";
import type { ProductFilter } from "./search";
import { applyProductFilter, expandQueryTokens } from "./search";
import { removeProductFromSearchIndex, syncProductSearchIndex } from "./indexer";
import { MOCK_CATEGORIES, MOCK_PRODUCTS } from "./mock";
import { parseMediaVariants, type MediaVariantSet } from "@/media/variants";

// SEO wave (2026-12-06): aligned with slugify() below, which keeps
// the Bengali Unicode block (U+0980–U+09FF) — generated Bangla slugs
// now validate against the same alphabet that produced them.
export const SLUG_REGEX = /^[a-z0-9\u0980-\u09ff]+(?:-[a-z0-9\u0980-\u09ff]+)*$/;

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\u0980-\u09ff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/--+/g, "-");
}

export class DbNotReadyError extends Error {
  readonly code = "DB_NOT_READY";
  constructor(message = "Catalog tables are not yet migrated and Prisma client is not generated.") {
    super(message);
    this.name = "DbNotReadyError";
  }
}

/** Typed client error for catalog payloads (F4, 2026-12-07):
 *  carries a stable machine code the route layer maps to a 400
 *  instead of leaking a raw Prisma constraint failure as a 500. */
export class CatalogValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "CatalogValidationError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Zod input schemas (every API input goes through these)
// ---------------------------------------------------------------------------

/**
 * Variant image reference (wave 16): an absolute http(s) URL
 * (CDN / uploaded media) OR a root-relative path served by this app
 * ("/uploads/…"). Everything else is rejected — other schemes
 * (javascript:, data:), protocol-relative "//host/…" (would inherit
 * the page scheme to a foreign host), bare text, and any value with
 * whitespace or control characters — because this string lands in
 * <img src> on the storefront. (Plain z.string().url() rejected the
 * root-relative form, breaking saves for app-hosted variant images.)
 */
const variantImageUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    if (/[\s\u0000-\u001f\u007f]/.test(value)) return false;
    if (value.startsWith("/")) return !value.startsWith("//");
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "imageUrl must be an http(s) URL or a root-relative path");

export const variantInputSchema = z.object({
  attributes: z.record(z.string()).default({}),
  sku: z.string().min(1).max(64),
  barcode: z.string().min(1).max(64).nullable().optional(),
  pricePoisha: z.number().int().min(0),
  compareAtPoisha: z.number().int().min(0).nullable().optional(),
  // costPoisha is staff-only: routes strip it unless the caller has
  // products.edit_cost_price (see rbac.ts). It is never returned publicly.
  costPoisha: z.number().int().min(0).nullable().optional(),
  stock: z.number().int().min(0).default(0),
  imageUrl: variantImageUrlSchema.nullable().optional(),
  isActive: z.boolean().default(true),
});

export const imageInputSchema = z.object({
  url: z.string().min(1).max(2048),
  altBn: z.string().max(255).default(""),
  altEn: z.string().max(255).default(""),
  sortOrder: z.number().int().min(0).default(0),
});

/** Size-chart Json shape (wave 14) — caps keep one product's chart a
 *  sane table: ≤12 columns, ≤50 rows, short cells. */
export const sizeChartSchema = z.object({
  headers: z.array(z.string().max(100)).min(1).max(12),
  rows: z.array(z.array(z.string().max(200)).max(12)).max(50),
});

/** FAQ Json shape (wave 14) — ≤30 Q/A pairs per product. */
export const faqItemsSchema = z
  .array(
    z.object({
      q: z.string().min(1).max(300),
      a: z.string().min(1).max(2000),
    }),
  )
  .max(30);

/** Non-negative integer or null — physicals + thresholds (wave 14). */
const nonNegativeIntOrNull = z.number().int().min(0).nullable().optional();

/** Product types (wave 15, doc 16 P7) — gated by module.product_types
 *  at the route layer; the schema accepts the payloads so the editor
 *  can round-trip them. */
export const PRODUCT_TYPES = ["SIMPLE", "DIGITAL", "BUNDLE", "PREORDER"] as const;

/** One digital file row as the editor sends it: metadata captured from
 *  the presigned upload ticket (storageKey + fileName + sizeBytes).
 *  `id` rides along on updates for readability; replace semantics key
 *  on storageKey, so the id is accepted and ignored. */
export const digitalFileInputSchema = z.object({
  id: z.string().max(64).optional(),
  storageKey: z.string().min(1).max(1024),
  fileName: z.string().min(1).max(255),
  sizeBytes: z.number().int().min(1),
});

export const bundleComponentInputSchema = z.object({
  variantId: z.string().min(1).max(64),
  quantity: z.number().int().min(1).max(10000).default(1),
});

/** Pre-order terms (wave 15): depositPercent is informational for
 *  checkout display this wave (no payment split); maxUnits caps the
 *  total non-cancelled ordered units across all orders. */
export const preorderInputSchema = z.object({
  depositPercent: z.number().int().min(0).max(100).nullable().optional(),
  expectedDate: z.string().max(32).nullable().optional(),
  maxUnits: z.number().int().min(1).nullable().optional(),
});

export const productInputSchema = z.object({
  slug: z.string().regex(SLUG_REGEX, "Slug must be lowercase letters (Latin or Bengali), digits and hyphens only"),
  titleBn: z.string().min(1).max(255),
  titleEn: z.string().min(1).max(255),
  descriptionBn: z.string().min(1),
  descriptionEn: z.string().min(1),
  categorySlug: z.string().min(1).max(128),
  brandName: z.string().max(128).nullable().optional(),
  status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]).default("DRAFT"),
  tags: z.array(z.string().max(64)).max(50).default([]),
  seoTitleBn: z.string().max(255).nullable().optional(),
  seoTitleEn: z.string().max(255).nullable().optional(),
  seoDescriptionBn: z.string().max(500).nullable().optional(),
  seoDescriptionEn: z.string().max(500).nullable().optional(),
  ogImage: z.string().url().max(2048).nullable().optional(),
  // --- Wave 14 (doc 16 P5/P6): content, scheduling, merchandising ---
  videoUrl: z.string().url().max(2048).nullable().optional(),
  sizeChart: sizeChartSchema.nullable().optional(),
  faqItems: faqItemsSchema.nullable().optional(),
  // ISO datetime strings on the wire; the adapter stores Dates.
  publishAt: z.string().datetime().nullable().optional(),
  saleStartsAt: z.string().datetime().nullable().optional(),
  saleEndsAt: z.string().datetime().nullable().optional(),
  relatedIds: z.array(z.string().min(1).max(64)).max(20).default([]),
  weightGrams: nonNegativeIntOrNull,
  lengthMm: nonNegativeIntOrNull,
  widthMm: nonNegativeIntOrNull,
  heightMm: nonNegativeIntOrNull,
  lowStockThreshold: nonNegativeIntOrNull,
  priceOnRequest: z.boolean().optional(),
  // --- Wave 15 (doc 16 P7): product types ---
  type: z.enum(PRODUCT_TYPES).default("SIMPLE"),
  digitalFiles: z.array(digitalFileInputSchema).max(50).default([]),
  bundleComponents: z.array(bundleComponentInputSchema).max(100).default([]),
  preorder: preorderInputSchema.nullable().optional(),
  images: z.array(imageInputSchema).max(20).default([]),
  variants: z.array(variantInputSchema).min(1).max(200),
});

/**
 * Variant payload for UPDATES (F4, 2026-12-07). Deliberately NOT
 * variantInputSchema: the create schema's .default()s (stock 0,
 * isActive true, attributes {}) are right for a NEW row but
 * destructive on an existing one — productUpdateSchema used to be
 * a shallow .partial() of the create schema, so the nested variant
 * defaults survived the partial and a PATCH carrying only
 * { sku, pricePoisha } parsed with stock: 0 / isActive: true /
 * attributes: {} filled in, which updateProduct then wrote over
 * the stored variant (a price-only edit wiped its stock, with a
 * ledger entry blessing the wipe). Here every field is optional
 * and NOTHING defaults: updateProduct writes exactly the fields
 * present. `id`, when sent, is the match key (SKU stays an
 * editable field); a variant WITHOUT an id matches by SKU
 * (full-payload callers that predate ids — the admin editor, bulk
 * actions) or, when nothing matches, is a create and must carry
 * sku + pricePoisha (enforced in updateProduct).
 */
export const variantUpdateInputSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  attributes: z.record(z.string()).optional(),
  sku: z.string().min(1).max(64).optional(),
  barcode: z.string().min(1).max(64).nullable().optional(),
  pricePoisha: z.number().int().min(0).optional(),
  compareAtPoisha: z.number().int().min(0).nullable().optional(),
  costPoisha: z.number().int().min(0).nullable().optional(),
  stock: z.number().int().min(0).optional(),
  imageUrl: variantImageUrlSchema.nullable().optional(),
  isActive: z.boolean().optional(),
});

export const productUpdateSchema = productInputSchema.partial().extend({
  variants: z.array(variantUpdateInputSchema).min(1).max(200).optional(),
  // Price changes are a sensitive action (audit.ts): reason is required
  // by the route whenever any variant pricePoisha changes.
  reason: z.string().max(500).optional(),
});

export type ProductInput = z.infer<typeof productInputSchema>;
export type ProductUpdateInput = z.infer<typeof productUpdateSchema>;
export type VariantInput = z.infer<typeof variantInputSchema>;
export type VariantUpdateInput = z.infer<typeof variantUpdateInputSchema>;

// ---------------------------------------------------------------------------
// Row shapes (service-internal flattened contract; the Prisma adapter
// maps real schema rows — relations included — into these shapes)
// ---------------------------------------------------------------------------

export interface ProductRow {
  id: string;
  slug: string;
  titleBn: string;
  titleEn: string;
  descriptionBn: string;
  descriptionEn: string;
  categoryId: string;
  categorySlug: string;
  categoryNameBn: string;
  categoryNameEn: string;
  brandName: string | null;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  tags: string[];
  ratingAverage: number | null;
  reviewCount: number;
  seoTitleBn: string | null;
  seoTitleEn: string | null;
  seoDescriptionBn: string | null;
  seoDescriptionEn: string | null;
  ogImage: string | null;
  videoUrl: string | null;
  sizeChart: SizeChart | null;
  faqItems: FaqItem[] | null;
  publishAt: Date | null;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
  relatedIds: string[];
  weightGrams: number | null;
  lengthMm: number | null;
  widthMm: number | null;
  heightMm: number | null;
  lowStockThreshold: number | null;
  priceOnRequest: boolean;
  type: ProductType;
  digitalFiles: DigitalFileMeta[];
  bundleComponents: BundleComponentView[];
  preorder: PreorderTerms | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  images: { id: string; url: string; altBn: string; altEn: string; sortOrder: number }[];
  variants: {
    id: string;
    productId: string;
    attributes: Record<string, string>;
    sku: string;
    barcode: string | null;
    pricePoisha: number;
    compareAtPoisha: number | null;
    costPoisha: number | null;
    stock: number;
    imageUrl: string | null;
    isActive: boolean;
  }[];
}

export interface CategoryRow {
  id: string;
  slug: string;
  nameBn: string;
  nameEn: string;
  imageUrl: string | null;
  productCount: number;
}

export function mapRowToProduct(row: ProductRow): Product {
  const images: ProductImage[] = [...row.images]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((i) => ({ id: i.id, url: i.url, altBn: i.altBn, altEn: i.altEn, sortOrder: i.sortOrder }));
  const variants: ProductVariant[] = row.variants.map((v) => ({
    id: v.id,
    productId: v.productId,
    attributes: v.attributes,
    sku: v.sku,
    barcode: v.barcode,
    pricePoisha: v.pricePoisha,
    compareAtPoisha: v.compareAtPoisha,
    costPoisha: v.costPoisha,
    stock: v.stock,
    imageUrl: v.imageUrl,
    isActive: v.isActive,
  }));
  return {
    id: row.id,
    slug: row.slug,
    title: { bn: row.titleBn, en: row.titleEn },
    description: { bn: row.descriptionBn, en: row.descriptionEn },
    categorySlug: row.categorySlug,
    categoryName: { bn: row.categoryNameBn, en: row.categoryNameEn },
    brandName: row.brandName,
    status: row.status,
    images,
    variants,
    ratingAverage: row.ratingAverage,
    reviewCount: row.reviewCount,
    tags: row.tags,
    seoTitle:
      row.seoTitleBn !== null || row.seoTitleEn !== null
        ? { bn: row.seoTitleBn ?? "", en: row.seoTitleEn ?? "" }
        : null,
    seoDescription:
      row.seoDescriptionBn !== null || row.seoDescriptionEn !== null
        ? { bn: row.seoDescriptionBn ?? "", en: row.seoDescriptionEn ?? "" }
        : null,
    ogImage: row.ogImage,
    videoUrl: row.videoUrl,
    sizeChart: row.sizeChart,
    faqItems: row.faqItems,
    publishAt: row.publishAt ? row.publishAt.toISOString() : null,
    saleStartsAt: row.saleStartsAt ? row.saleStartsAt.toISOString() : null,
    saleEndsAt: row.saleEndsAt ? row.saleEndsAt.toISOString() : null,
    relatedIds: row.relatedIds,
    weightGrams: row.weightGrams,
    lengthMm: row.lengthMm,
    widthMm: row.widthMm,
    heightMm: row.heightMm,
    lowStockThreshold: row.lowStockThreshold,
    priceOnRequest: row.priceOnRequest,
    type: row.type,
    digitalFiles: row.digitalFiles,
    bundleComponents: row.bundleComponents,
    bundleAvailability:
      row.type === "BUNDLE" ? computeBundleAvailability(row.bundleComponents) : null,
    preorder: row.preorder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Stock ledger (ledger-only, never a direct stock edit)
// ---------------------------------------------------------------------------

export interface StockLedgerEntry {
  productId: string;
  variantId: string;
  sku: string;
  type: "INITIAL_STOCK" | "ADJUSTMENT" | "RESERVE" | "COMMIT" | "RELEASE" | "RESTORE";
  quantityChange: number; // +N for initial stock, never a direct overwrite
  reason: string;
  actorId: string | null;
}

/** Pure: build INITIAL_STOCK entries for every variant with stock > 0. */
export function buildInitialStockLedgerEntries(
  productId: string,
  variants: { id: string; sku: string; stock: number }[],
  actorId: string | null,
): StockLedgerEntry[] {
  return variants
    .filter((v) => v.stock > 0)
    .map((v) => ({
      productId,
      variantId: v.id,
      sku: v.sku,
      type: "INITIAL_STOCK" as const,
      quantityChange: v.stock,
      reason: "Initial stock on product create (ledger-only)",
      actorId,
    }));
}

// ---------------------------------------------------------------------------
// Repository interface (Prisma adapter implements this once tables exist)
// ---------------------------------------------------------------------------

/**
 * Slim admin-list row (perf, 2026-12-06): exactly what the admin
 * products table renders — the minimum variant price is derived from
 * ACTIVE variants only (minVariantPricePoisha semantics), the stock
 * cell sums ALL non-deleted variants, and the count is their number,
 * so the variants carry price/stock/isActive and nothing else.
 */
export interface ProductListItem {
  id: string;
  slug: string;
  title: LocalizedText;
  status: ProductStatus;
  createdAt: string;
  variants: Array<{ pricePoisha: number; stock: number; isActive: boolean }>;
  /** Wave L1-A silent-gate hints for the admin list: a future
   *  publishAt, a disabled category, no image or no active variant
   *  each make an ACTIVE product invisible/unbuyable with no other
   *  signal in the list — the table renders a hint chip per gate. */
  publishAt: string | null;
  categoryName: LocalizedText;
  categoryIsActive: boolean;
  brandName: string | null;
  imageCount: number;
}

export interface CatalogRepository {
  /**
   * List non-deleted products. `status` semantics: a specific status
   * (ACTIVE/DRAFT/ARCHIVED) filters; "ALL" returns every status (admin
   * surfaces only — public callers must keep the ACTIVE rule below);
   * omitted status defaults to ACTIVE.
   *
   * `liveOnly` (wave 14 scheduling gate): set ONLY by public callers.
   * When true AND the resolved status is ACTIVE, products whose
   * publishAt is still in the future are excluded — a read-time gate,
   * no worker flips anything. Admin callers never set it, so drafts,
   * scheduled products and every other status read exactly as before.
   */
  listProducts(filter: ProductFilter & { status?: string; page?: number; pageSize?: number; liveOnly?: boolean }): Promise<{
    products: Product[];
    total: number;
    page: number;
    pageSize: number;
  }>;
  /**
   * Perf (2026-12-06): slim admin-list read — same filters, same
   * where, same page semantics as listProducts, but the query selects
   * ONLY the columns the admin products table renders (identity,
   * titles, status, createdAt + variant price/stock/isActive), so no
   * description/SEO/Json columns, images, digital files or bundle
   * components cross the wire. Cost columns are never selected: the
   * table displays no cost, and the by-id read remains the cost path
   * (exactly what the table's quick-edit already uses).
   */
  listProductsSlim(filter: ProductFilter & { status?: string; page?: number; pageSize?: number; liveOnly?: boolean }): Promise<{
    products: ProductListItem[];
    total: number;
    page: number;
    pageSize: number;
  }>;
  /**
   * Perf (2026-12-06): per-status counts for the admin list chips in
   * ONE grouped query — the same list where WITHOUT the status
   * condition (q / category / etc. still apply), so each number is
   * identical to the `total` a listProducts call with that status
   * would return for the same filters.
   */
  countProductsByStatus(
    filter: ProductFilter & { liveOnly?: boolean },
  ): Promise<{ ALL: number; ACTIVE: number; DRAFT: number; ARCHIVED: number }>;
  /**
   * Batch by-id read (perf wave, 2026-12-06): ONE query for any
   * number of ids — the search hydration path used to run one
   * getProductById per Meilisearch hit (N+1). Same per-row contract
   * as getProductById (soft-deleted rows are excluded); the caller
   * owns ordering (results come back in storage order).
   */
  getProductsByIds(ids: string[]): Promise<Product[]>;
  /**
   * Batched CARD-projection read by ids (perf wave, 2026-12-06): the
   * related-products rail used to run one full getProductById per
   * manual pick. Same exclusions as getProductsByIds (soft-deleted
   * rows never return); rows arrive PUBLIC-shaped via the card
   * mapper, and the DTO still carries status + publishAt so callers
   * can apply the storefront-live gate themselves.
   */
  getProductCardsByIds(ids: string[]): Promise<PublicProduct[]>;
  /**
   * PUBLIC card list (perf wave, 2026-12-06): same filters, same
   * where, same page semantics and same in-memory filter pass as
   * listProducts, but the query selects ONLY the columns the
   * storefront cards render (see PUBLIC_CARD_SELECT) and the rows
   * are mapped straight to the PUBLIC shape — no description-sized
   * relations (all images, digital files, bundle components) cross
   * the wire for a list. Fields no list consumer reads are present
   * as their empty defaults so the shape stays a full PublicProduct.
   * PDP / admin / editor reads keep using listProducts /
   * getProductById (full include).
   */
  listProductsPublicCards(filter: ProductFilter & { status?: string; page?: number; pageSize?: number; liveOnly?: boolean }): Promise<{
    products: PublicProduct[];
    total: number;
    page: number;
    pageSize: number;
  }>;
  getProductBySlug(slug: string): Promise<Product | null>;
  /**
   * PUBLIC read path: only ACTIVE, non-deleted products are visible.
   * The status rule lives HERE, in the repository layer, so no public
   * caller can ever resolve a DRAFT/ARCHIVED product by slug. Admin
   * reads keep using getProductBySlug/getProductById (all statuses).
   */
  getPublicProductBySlug(slug: string): Promise<Product | null>;
  getProductById(id: string): Promise<Product | null>;
  getCategories(): Promise<Category[]>;
  slugExists(slug: string, excludeId?: string): Promise<boolean>;
  skusExist(skus: string[]): Promise<string[]>;
  createProduct(
    input: ProductInput,
    actorId: string | null,
  ): Promise<{ product: Product; ledgerEntries: StockLedgerEntry[]; ledgerPending: boolean }>;
  updateProduct(
    id: string,
    input: ProductUpdateInput,
    actorId: string | null,
  ): Promise<{ product: Product; ledgerEntries: StockLedgerEntry[]; ledgerPending: boolean }>;
  /**
   * SOFT delete only: sets deletedAt on the product and its live
   * variants (never a hard delete — order history references variants).
   * Returns null when no product row exists at all; `alreadyDeleted`
   * distinguishes a first delete from an idempotent repeat.
   */
  deleteProduct(id: string): Promise<{ product: Product; alreadyDeleted: boolean } | null>;
}

/**
 * In-memory fixture repository over the labelled TEMPORARY MOCK data.
 * Retained for tests only — runtime routes no longer use it:
 * getCatalogRepository() in ./api.ts returns the Prisma repository or
 * throws DbNotReadyError. If the DB is empty the API returns empty
 * results, never this mock data.
 */
export class MockCatalogRepository implements CatalogRepository {
  async listProducts(filter: ProductFilter & { status?: string; page?: number; pageSize?: number; liveOnly?: boolean }) {
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 20));
    // Parity with the Prisma adapter: "ALL" = every status, a specific
    // status filters, no status defaults to ACTIVE.
    let products =
      filter.status === "ALL"
        ? [...MOCK_PRODUCTS]
        : MOCK_PRODUCTS.filter((p) => p.status === (filter.status ?? "ACTIVE"));
    // Fixture parity for the wave-14 gate: liveOnly + ACTIVE hides
    // future-publishAt products, exactly like the Prisma adapter.
    if (filter.liveOnly === true && (filter.status ?? "ACTIVE") === "ACTIVE") {
      const now = Date.now();
      products = products.filter((p) => p.publishAt === null || new Date(p.publishAt).getTime() <= now);
    }
    products = applyProductFilter(products, filter);
    const total = products.length;
    return { products: products.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize };
  }
  async listProductsSlim(filter: ProductFilter & { status?: string; page?: number; pageSize?: number; liveOnly?: boolean }) {
    // Fixture parity with the Prisma adapter: identical filtering via
    // the full list path, projected down to the slim row shape.
    const full = await this.listProducts(filter);
    return {
      ...full,
      products: full.products.map((p) => ({
        id: p.id,
        slug: p.slug,
        title: p.title,
        status: p.status,
        createdAt: p.createdAt,
        variants: p.variants.map((v) => ({
          pricePoisha: v.pricePoisha,
          stock: v.stock,
          isActive: v.isActive,
        })),
        publishAt: p.publishAt,
        categoryName: p.categoryName,
        // The mock fixture has no category isActive — assume live.
        categoryIsActive: true,
        brandName: p.brandName,
        imageCount: p.images.length,
      })),
    };
  }
  async countProductsByStatus(filter: ProductFilter & { liveOnly?: boolean }) {
    // Same set the list would page over with status "ALL" (the
    // in-memory predicates never filter by status), counted per
    // status — identical numbers to per-status list totals.
    const all = applyProductFilter([...MOCK_PRODUCTS], { ...filter, status: undefined } as ProductFilter);
    const counts = { ALL: all.length, ACTIVE: 0, DRAFT: 0, ARCHIVED: 0 };
    for (const p of all) counts[p.status] += 1;
    return counts;
  }
  async getProductsByIds(ids: string[]) {
    // Fixture parity: same rows getProductById would return, batched.
    const wanted = new Set(ids);
    return MOCK_PRODUCTS.filter((p) => wanted.has(p.id));
  }
  async getProductCardsByIds(ids: string[]) {
    // Fixture parity with the Prisma adapter's card mapper.
    const wanted = new Set(ids);
    return MOCK_PRODUCTS.filter((p) => wanted.has(p.id)).map(toPublicProduct);
  }
  async listProductsPublicCards(
    filter: ProductFilter & { status?: string; page?: number; pageSize?: number; liveOnly?: boolean },
  ) {
    // Fixture parity: identical set/order to the full list path,
    // shaped by the same toPublicProduct the Prisma adapter's card
    // mapper mirrors field-for-field.
    const full = await this.listProducts(filter);
    return { ...full, products: full.products.map(toPublicProduct) };
  }
  async getProductBySlug(slug: string) {
    return MOCK_PRODUCTS.find((p) => p.slug === slug && p.status === "ACTIVE") ?? null;
  }
  async getPublicProductBySlug(slug: string) {
    // Fixture parity with the Prisma adapter: public reads are
    // ACTIVE-only AND publishAt-gated (a future publishAt is a 404).
    const now = Date.now();
    return (
      MOCK_PRODUCTS.find(
        (p) =>
          p.slug === slug &&
          p.status === "ACTIVE" &&
          (p.publishAt === null || new Date(p.publishAt).getTime() <= now),
      ) ?? null
    );
  }
  async getProductById(id: string) {
    return MOCK_PRODUCTS.find((p) => p.id === id) ?? null;
  }
  async getCategories(): Promise<Category[]> {
    return MOCK_CATEGORIES;
  }
  async slugExists(slug: string) {
    return MOCK_PRODUCTS.some((p) => p.slug === slug);
  }
  async skusExist(skus: string[]) {
    const existing = new Set(MOCK_PRODUCTS.flatMap((p) => p.variants.map((v) => v.sku)));
    return skus.filter((s) => existing.has(s));
  }
  async createProduct(): Promise<never> {
    throw new DbNotReadyError("Product create requires migrated catalog tables + generated Prisma client.");
  }
  async updateProduct(): Promise<never> {
    throw new DbNotReadyError("Product update requires migrated catalog tables + generated Prisma client.");
  }
  async deleteProduct(): Promise<never> {
    throw new DbNotReadyError("Product delete requires migrated catalog tables + generated Prisma client.");
  }
}

// ---------------------------------------------------------------------------
// Prisma adapter — real merged schema (packages/db/prisma/schema.prisma)
// ---------------------------------------------------------------------------
// The merged schema differs from the original SCHEMA-ADDITIONS.md
// proposal in three ways this adapter absorbs:
//  1. Product has NO brandName column: brand is a Brand relation
//     (brandId). Reads flatten brand.name -> brandName; writes resolve a
//     brand name to a Brand row (find-or-create by unique name/slug).
//  2. Category is a relation: reads include it and flatten slug/names;
//     writes resolve categorySlug -> categoryId. Category has no
//     productCount column: getCategories computes it with _count over
//     non-deleted ACTIVE products.
//  3. StockMovement has no INITIAL_STOCK type and requires warehouseId,
//     quantityBefore/quantityAfter and a reference. Service-level
//     ledger types map to the DB enum via DB_STOCK_MOVEMENT_TYPE
//     (INITIAL_STOCK -> PURCHASE_RECEIVE); movements are booked against
//     the default (earliest-created active) warehouse with
//     referenceType PRODUCT_CREATE / PRODUCT_UPDATE and
//     referenceId = product id, and a matching InventoryItem row is
//     upserted so quantityOnHand tracks the variant.stock cache.

/** Real Prisma row shape for a product with catalog relations included. */
/** Slim list projection row (perf, 2026-12-06) — see listProductsSlim. */
export interface PrismaSlimProductRow {
  id: string;
  slug: string;
  titleBn: string;
  titleEn: string;
  status: string;
  createdAt: Date;
  variants: Array<{ pricePoisha: number; stock: number; isActive: boolean }>;
  publishAt: Date | null;
  category: { nameBn: string; nameEn: string; isActive: boolean };
  brand: { name: string } | null;
  _count: { images: number };
}

export interface PrismaProductRow {
  id: string;
  slug: string;
  titleBn: string;
  titleEn: string;
  descriptionBn: string;
  descriptionEn: string;
  categoryId: string;
  brandId: string | null;
  status: string;
  tags: string[];
  ratingAverage: number | null;
  reviewCount: number;
  seoTitleBn: string | null;
  seoTitleEn: string | null;
  seoDescriptionBn: string | null;
  seoDescriptionEn: string | null;
  ogImage: string | null;
  videoUrl: string | null;
  // Prisma Json columns arrive untyped; normalized in the mapper below.
  sizeChart: unknown;
  faqItems: unknown;
  publishAt: Date | null;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
  relatedIds: string[];
  weightGrams: number | null;
  lengthMm: number | null;
  widthMm: number | null;
  heightMm: number | null;
  lowStockThreshold: number | null;
  priceOnRequest: boolean;
  type: string;
  preorderDepositPercent: number | null;
  preorderExpectedDate: Date | null;
  preorderMaxUnits: number | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  category: { slug: string; nameBn: string; nameEn: string };
  brand: { name: string } | null;
  digitalFiles: {
    id: string;
    storageKey: string;
    fileName: string;
    sizeBytes: number;
    createdAt: Date;
  }[];
  bundleComponents: {
    quantity: number;
    componentVariant: {
      id: string;
      sku: string;
      stock: number;
      pricePoisha: number;
      attributes: unknown;
      product: { titleBn: string; titleEn: string; slug: string };
    };
  }[];
  images: { id: string; url: string; altBn: string; altEn: string; sortOrder: number }[];
  variants: {
    id: string;
    productId: string;
    attributes: unknown;
    sku: string;
    barcode: string | null;
    pricePoisha: number;
    compareAtPoisha: number | null;
    costPoisha: number | null;
    stock: number;
    imageUrl: string | null;
    isActive: boolean;
  }[];
}

/** Real Prisma row shape for a category with an ACTIVE-product count. */
export interface PrismaCategoryRow {
  id: string;
  slug: string;
  nameBn: string;
  nameEn: string;
  imageUrl: string | null;
  _count: { products: number };
}

function normalizeAttributes(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) out[k] = typeof v === "string" ? v : String(v);
  return out;
}

/** Defensive read of the sizeChart Json column: anything that does not
 *  match the contract shape reads as null (writes are zod-validated,
 *  so this only guards hand-edited/legacy rows). */
function normalizeSizeChart(value: unknown): SizeChart | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as { headers?: unknown; rows?: unknown };
  if (!Array.isArray(v.headers) || !v.headers.every((h) => typeof h === "string")) return null;
  if (
    !Array.isArray(v.rows) ||
    !v.rows.every((r) => Array.isArray(r) && r.every((c) => typeof c === "string"))
  ) {
    return null;
  }
  return { headers: v.headers as string[], rows: v.rows as string[][] };
}

/** Defensive read of the faqItems Json column (same rule as sizeChart). */
function normalizeFaqItems(value: unknown): FaqItem[] | null {
  if (!Array.isArray(value)) return null;
  const out: FaqItem[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const it = item as { q?: unknown; a?: unknown };
    if (typeof it.q !== "string" || typeof it.a !== "string") return null;
    out.push({ q: it.q, a: it.a });
  }
  return out;
}

/** Flatten a real Prisma product row into the service-internal ProductRow. */
export function mapPrismaRowToProductRow(row: PrismaProductRow): ProductRow {
  return {
    id: row.id,
    slug: row.slug,
    titleBn: row.titleBn,
    titleEn: row.titleEn,
    descriptionBn: row.descriptionBn,
    descriptionEn: row.descriptionEn,
    categoryId: row.categoryId,
    categorySlug: row.category.slug,
    categoryNameBn: row.category.nameBn,
    categoryNameEn: row.category.nameEn,
    brandName: row.brand?.name ?? null,
    status: row.status === "ACTIVE" || row.status === "ARCHIVED" ? row.status : "DRAFT",
    tags: row.tags,
    ratingAverage: row.ratingAverage,
    reviewCount: row.reviewCount,
    seoTitleBn: row.seoTitleBn,
    seoTitleEn: row.seoTitleEn,
    seoDescriptionBn: row.seoDescriptionBn,
    seoDescriptionEn: row.seoDescriptionEn,
    ogImage: row.ogImage,
    videoUrl: row.videoUrl,
    sizeChart: normalizeSizeChart(row.sizeChart),
    faqItems: normalizeFaqItems(row.faqItems),
    publishAt: row.publishAt,
    saleStartsAt: row.saleStartsAt,
    saleEndsAt: row.saleEndsAt,
    relatedIds: row.relatedIds ?? [],
    weightGrams: row.weightGrams,
    lengthMm: row.lengthMm,
    widthMm: row.widthMm,
    heightMm: row.heightMm,
    lowStockThreshold: row.lowStockThreshold,
    priceOnRequest: row.priceOnRequest,
    type: PRODUCT_TYPES.includes(row.type as ProductType) ? (row.type as ProductType) : "SIMPLE",
    digitalFiles: (row.digitalFiles ?? []).map((f) => ({
      id: f.id,
      storageKey: f.storageKey,
      fileName: f.fileName,
      sizeBytes: f.sizeBytes,
      createdAt: f.createdAt.toISOString(),
    })),
    bundleComponents: (row.bundleComponents ?? []).map((c) => ({
      variantId: c.componentVariant.id,
      sku: c.componentVariant.sku,
      productTitle: { bn: c.componentVariant.product.titleBn, en: c.componentVariant.product.titleEn },
      productSlug: c.componentVariant.product.slug,
      variantLabel:
        c.componentVariant.attributes && typeof c.componentVariant.attributes === "object"
          ? Object.entries(c.componentVariant.attributes as Record<string, unknown>)
              .map(([k, v]) => `${k}: ${String(v)}`)
              .join(" · ") || null
          : null,
      unitPricePoisha: c.componentVariant.pricePoisha,
      quantity: c.quantity,
      componentStock: c.componentVariant.stock,
    })),
    preorder:
      row.preorderDepositPercent !== null ||
      row.preorderExpectedDate !== null ||
      row.preorderMaxUnits !== null
        ? {
            depositPercent: row.preorderDepositPercent,
            expectedDate: row.preorderExpectedDate
              ? row.preorderExpectedDate.toISOString().slice(0, 10)
              : null,
            maxUnits: row.preorderMaxUnits,
          }
        : null,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    images: row.images,
    variants: row.variants.map((v) => ({ ...v, attributes: normalizeAttributes(v.attributes) })),
  };
}

const PRODUCT_INCLUDE = {
  category: { select: { slug: true, nameBn: true, nameEn: true } },
  brand: { select: { name: true } },
  images: true,
  variants: { where: { deletedAt: null } },
  digitalFiles: true,
  bundleComponents: {
    include: {
      componentVariant: {
        select: {
          id: true,
          sku: true,
          stock: true,
          pricePoisha: true,
          attributes: true,
          product: { select: { titleBn: true, titleEn: true, slug: true } },
        },
      },
    },
  },
};

/**
 * PUBLIC card projection (perf wave, 2026-12-06) — the select behind
 * listProductsPublicCards. Exactly the fields the storefront cards
 * read (src/catalog/ProductCard.tsx + QuickView.tsx, the per-theme
 * product-card.tsx files, home rails and the cart resolver):
 * identity/titles, brand + category flattening sources, rating,
 * price-on-request + product type, the FIRST image only (the full
 * mapper sorts images by sortOrder, so orderBy + take: 1 lands on
 * the same image the card renders today) and the card variant
 * fields. Deliberately NOT selected: every other image row,
 * digitalFiles, bundleComponents (with its nested product include),
 * SEO columns, sizeChart / faqItems Json, videoUrl, relatedIds and
 * the physical-dimension columns — none of them is read by any list
 * consumer, and they dominated the list payload.
 *
 * descriptionBn/En ARE selected: QuickView (rendered by every card)
 * shows the Bangla short description, so dropping the columns would
 * change displayed data.
 */
const PUBLIC_CARD_SELECT = {
  id: true,
  slug: true,
  titleBn: true,
  titleEn: true,
  descriptionBn: true,
  descriptionEn: true,
  status: true,
  tags: true,
  ratingAverage: true,
  reviewCount: true,
  publishAt: true,
  saleStartsAt: true,
  saleEndsAt: true,
  priceOnRequest: true,
  type: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { slug: true, nameBn: true, nameEn: true } },
  brand: { select: { name: true } },
  images: {
    select: { id: true, url: true, altBn: true, altEn: true, sortOrder: true },
    orderBy: { sortOrder: "asc" as const },
    take: 1,
  },
  variants: {
    where: { deletedAt: null },
    select: {
      id: true,
      sku: true,
      pricePoisha: true,
      compareAtPoisha: true,
      stock: true,
      isActive: true,
      imageUrl: true,
      attributes: true,
    },
  },
};

/** Row shape PUBLIC_CARD_SELECT returns (PrismaLikeClient is loosely
 *  typed, so the adapter casts to this — same pattern as
 *  PrismaSlimProductRow). */
export interface PrismaCardProductRow {
  id: string;
  slug: string;
  titleBn: string;
  titleEn: string;
  descriptionBn: string;
  descriptionEn: string;
  status: string;
  tags: string[];
  ratingAverage: number | null;
  reviewCount: number;
  publishAt: Date | null;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
  priceOnRequest: boolean;
  type: string;
  createdAt: Date;
  updatedAt: Date;
  category: { slug: string; nameBn: string; nameEn: string };
  brand: { name: string } | null;
  images: { id: string; url: string; altBn: string; altEn: string; sortOrder: number }[];
  variants: {
    id: string;
    sku: string;
    pricePoisha: number;
    compareAtPoisha: number | null;
    stock: number;
    isActive: boolean;
    imageUrl: string | null;
    attributes: unknown;
  }[];
}

/**
 * Slim DTO mapper for card rows: builds the PublicProduct field by
 * field from the selected columns ONLY (no spread of a full row —
 * there is none). Fields outside the projection take their empty
 * defaults (null / []), exactly the values a product with no SEO,
 * video, chart, files or components carries through toPublicProduct;
 * saleActive is derived from the selected sale window with the same
 * helper toPublicProduct uses.
 */
export function mapCardRowToPublicProduct(row: PrismaCardProductRow): PublicProduct {
  const saleStartsAt = row.saleStartsAt ? row.saleStartsAt.toISOString() : null;
  const saleEndsAt = row.saleEndsAt ? row.saleEndsAt.toISOString() : null;
  return {
    id: row.id,
    slug: row.slug,
    title: { bn: row.titleBn, en: row.titleEn },
    description: { bn: row.descriptionBn, en: row.descriptionEn },
    categorySlug: row.category.slug,
    categoryName: { bn: row.category.nameBn, en: row.category.nameEn },
    brandName: row.brand?.name ?? null,
    status: row.status === "ACTIVE" || row.status === "ARCHIVED" ? row.status : "DRAFT",
    images: row.images.map((i) => ({
      id: i.id,
      url: i.url,
      altBn: i.altBn,
      altEn: i.altEn,
      sortOrder: i.sortOrder,
    })),
    variants: row.variants.map((v) => ({
      id: v.id,
      productId: row.id,
      attributes: normalizeAttributes(v.attributes),
      sku: v.sku,
      barcode: null,
      pricePoisha: v.pricePoisha,
      compareAtPoisha: v.compareAtPoisha,
      // Wave B: public card payload carries stock BOOLEANS, never the
      // exact count (see publicVariantStockState in ./types). The card
      // projection does not select a per-product threshold, so the
      // global default applies.
      ...publicVariantStockState(v.stock, null),
      imageUrl: v.imageUrl,
      isActive: v.isActive,
    })),
    ratingAverage: row.ratingAverage,
    reviewCount: row.reviewCount,
    tags: row.tags,
    seoTitle: null,
    seoDescription: null,
    ogImage: null,
    videoUrl: null,
    sizeChart: null,
    faqItems: null,
    publishAt: row.publishAt ? row.publishAt.toISOString() : null,
    saleStartsAt,
    saleEndsAt,
    relatedIds: [],
    weightGrams: null,
    lengthMm: null,
    widthMm: null,
    heightMm: null,
    priceOnRequest: row.priceOnRequest,
    type: PRODUCT_TYPES.includes(row.type as ProductType) ? (row.type as ProductType) : "SIMPLE",
    digitalFiles: [],
    bundleComponents: [],
    bundleAvailability: null,
    preorder: null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    saleActive: isSaleActive({ saleStartsAt, saleEndsAt }),
  };
}

/** Service ledger vocabulary -> StockMovementType DB enum. */
const DB_STOCK_MOVEMENT_TYPE: Record<StockLedgerEntry["type"], string> = {
  INITIAL_STOCK: "PURCHASE_RECEIVE",
  ADJUSTMENT: "ADJUSTMENT",
  RESERVE: "SALE_RESERVE",
  COMMIT: "SALE_COMMIT",
  RELEASE: "SALE_RELEASE",
  RESTORE: "SALE_RESTORE",
};

interface StockMovementWrite {
  variantId: string;
  type: StockLedgerEntry["type"];
  quantityDelta: number;
  quantityBefore: number;
  quantityAfter: number;
  reason: string;
  actorId: string | null;
}

// Structural client type for the Prisma adapter: the exact delegates of
// the generated client this repository uses, typed loosely on args.
// api.ts asserts the real client against it via hasPrismaCatalog(), so
// routes stay decoupled from @prisma/client imports.
export interface PrismaLikeClient {
  product: {
    findMany: (args: Record<string, unknown>) => Promise<PrismaProductRow[]>;
    findUnique: (args: Record<string, unknown>) => Promise<PrismaProductRow | null>;
    count: (args: Record<string, unknown>) => Promise<number>;
    groupBy: (
      args: Record<string, unknown>,
    ) => Promise<Array<{ status: string; _count: { _all: number } }>>;
    create: (args: Record<string, unknown>) => Promise<PrismaProductRow>;
    update: (args: Record<string, unknown>) => Promise<PrismaProductRow>;
  };
  category: {
    findMany: (args: Record<string, unknown>) => Promise<PrismaCategoryRow[]>;
    findUnique: (args: Record<string, unknown>) => Promise<{ id: string; deletedAt: Date | null } | null>;
  };
  brand: {
    findFirst: (args: Record<string, unknown>) => Promise<{ id: string } | null>;
    create: (args: Record<string, unknown>) => Promise<{ id: string }>;
  };
  productVariant: {
    findMany: (
      args: Record<string, unknown>,
    ) => Promise<{ sku: string; id?: string; productId?: string; deletedAt?: Date | null }[]>;
    create: (args: Record<string, unknown>) => Promise<{ id: string; sku: string; stock: number }>;
    update: (args: Record<string, unknown>) => Promise<unknown>;
    // F4: the global price sort aggregates min variant price per
    // product (see productIdsInPriceOrder on the repository).
    groupBy: (
      args: Record<string, unknown>,
    ) => Promise<Array<{ productId: string; _min: { pricePoisha: number | null } }>>;
  };
  productImage: {
    deleteMany: (args: Record<string, unknown>) => Promise<unknown>;
    createMany: (args: Record<string, unknown>) => Promise<unknown>;
  };
  digitalFile: {
    deleteMany: (args: Record<string, unknown>) => Promise<unknown>;
    createMany: (args: Record<string, unknown>) => Promise<unknown>;
  };
  bundleComponent: {
    deleteMany: (args: Record<string, unknown>) => Promise<unknown>;
    createMany: (args: Record<string, unknown>) => Promise<unknown>;
  };
  warehouse: {
    findFirst: (args: Record<string, unknown>) => Promise<{ id: string } | null>;
  };
  stockMovement: {
    createMany: (args: Record<string, unknown>) => Promise<unknown>;
  };
  inventoryItem: {
    upsert: (args: Record<string, unknown>) => Promise<unknown>;
  };
  $transaction: <T>(fn: (tx: PrismaLikeClient) => Promise<T>) => Promise<T>;
  /**
   * F4: optional raw-query seam — updateProduct uses it (when the
   * client provides it, as the real generated client does) to take
   * FOR UPDATE row locks inside its transaction. Optional so a
   * partial structural client keeps working, minus the lock.
   */
  $queryRaw?: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
  /**
   * Media waves M1/M2: optional media-asset lookup — the public
   * read paths resolve MediaAsset focal points (M1) and rendition
   * variants (M2) by image URL in ONE batched query (see
   * attachImageFocalPoints). Optional so a partial structural
   * client keeps working, minus focal points and variants.
   */
  mediaAsset?: {
    findMany: (
      args: Record<string, unknown>,
    ) => Promise<
      Array<{ url: string; focalX: number | null; focalY: number | null; variants?: unknown }>
    >;
  };
}

/** Returns true only if the runtime client actually has the catalog delegates. */
export function hasPrismaCatalog(client: unknown): client is PrismaLikeClient {
  if (typeof client !== "object" || client === null) return false;
  const c = client as PrismaLikeClient;
  return (
    typeof c.product?.findMany === "function" &&
    typeof c.product?.create === "function" &&
    typeof c.category?.findMany === "function" &&
    typeof c.productVariant?.findMany === "function" &&
    typeof c.stockMovement?.createMany === "function" &&
    typeof c.$transaction === "function"
  );
}

/**
 * Prisma-backed repository against the real merged schema. Create and
 * update run inside a single $transaction: product + variants + images
 * + stock ledger (StockMovement + InventoryItem) commit or roll back
 * together.
 */
export class PrismaCatalogRepository implements CatalogRepository {
  constructor(private readonly client: PrismaLikeClient) {}

  /**
   * The list `where` shared by listProducts / listProductsSlim /
   * countProductsByStatus (extracted 2026-12-06 so the three reads
   * can never drift apart): status semantics + every filter in SQL.
   */
  private buildListWhere(
    filter: ProductFilter & { status?: string; liveOnly?: boolean },
    resolvedStatus: string,
  ): Record<string, unknown> {
    const where = {
      deletedAt: null,
      ...(filter.status === "ALL" ? {} : { status: resolvedStatus }),
    };
    // Filters live in the SQL where (wave-13 parent fix, doc 16 #17):
    // previously q/category/brand/price/stock were applied in memory
    // AFTER pagination and `total` counted only the status filter, so
    // filtered totals and page contents were wrong.
    const variantSome: Record<string, unknown> = { isActive: true, deletedAt: null };
    if (filter.inStockOnly) variantSome.stock = { gt: 0 };
    if (filter.minPricePoisha !== undefined || filter.maxPricePoisha !== undefined) {
      variantSome.pricePoisha = {
        ...(filter.minPricePoisha !== undefined ? { gte: filter.minPricePoisha } : {}),
        ...(filter.maxPricePoisha !== undefined ? { lte: filter.maxPricePoisha } : {}),
      };
    }
    // Attribute filters (wave 14): each key:value becomes a JSON-path
    // equality on the variant attributes column, ANDed INSIDE the same
    // `some` — so one single variant must carry every pair (plus the
    // stock/price conditions above), exactly like applyProductFilter.
    const attributeEntries = filter.attributeFilters ? Object.entries(filter.attributeFilters) : [];
    if (attributeEntries.length > 0) {
      variantSome.AND = attributeEntries.map(([key, value]) => ({
        attributes: { path: [key], equals: value },
      }));
    }
    const needsVariantFilter =
      filter.inStockOnly ||
      filter.minPricePoisha !== undefined ||
      filter.maxPricePoisha !== undefined ||
      attributeEntries.length > 0;
    const queryTerms = filter.query ? expandQueryTokens(filter.query) : [];
    // OR-groups (search terms, the publishAt gate) are collected into
    // one AND array so they can never overwrite each other as keys.
    const andConditions: Record<string, unknown>[] = [];
    if (queryTerms.length > 0) {
      // Wave D3 (2026-12-29): match the same fields the Meilisearch
      // document indexes (title/description both languages, brand,
      // tags, slug) — previously the Postgres fallback searched
      // titles+slug only, so on installs without Meilisearch (the
      // live demo answers engine=postgres) a term that appears only
      // in a description/brand/tag found nothing while the indexed
      // path would have matched. Terms are OR-ed (expandQueryTokens
      // already appended Banglish synonyms), so expansion only ever
      // broadens recall, in either script.
      andConditions.push({
        OR: queryTerms.flatMap((t) => [
          { titleBn: { contains: t, mode: "insensitive" } },
          { titleEn: { contains: t, mode: "insensitive" } },
          { descriptionBn: { contains: t, mode: "insensitive" } },
          { descriptionEn: { contains: t, mode: "insensitive" } },
          { slug: { contains: t, mode: "insensitive" } },
          { brand: { name: { contains: t, mode: "insensitive" } } },
          { tags: { has: t } },
        ]),
      });
    }
    // Wave-14 scheduling gate — the ONLY place the list path gates:
    // the caller must explicitly opt in with liveOnly (public callers
    // do; admin/POS/landing/jobs never set it) AND the resolved status
    // must be ACTIVE. A future publishAt then reads as "not listed".
    if (filter.liveOnly === true && resolvedStatus === "ACTIVE") {
      andConditions.push({ OR: [{ publishAt: null }, { publishAt: { lte: new Date() } }] });
    }
    return {
      ...where,
      ...(filter.categorySlug ? { category: { slug: filter.categorySlug } } : {}),
      ...(filter.brandName ? { brand: { name: filter.brandName } } : {}),
      // Product-type equality (Bazaar combo rail): the `type`
      // column is selected by PUBLIC_CARD_SELECT, and
      // applyProductFilter re-checks the same predicate in memory.
      ...(filter.type ? { type: filter.type } : {}),
      // Wave 16: rating floor in SQL (ratingAverage is maintained by
      // the reviews module) so filtered totals stay catalogue-exact.
      ...(filter.ratingMin !== undefined ? { ratingAverage: { gte: filter.ratingMin } } : {}),
      ...(needsVariantFilter ? { variants: { some: variantSome } } : {}),
      ...(andConditions.length > 0 ? { AND: andConditions } : {}),
    };
  }

  /**
   * O2 (2026-12-07): does the materialized Product.salesRank column
   * carry ANY signal yet? One indexed count. False only before the
   * first successful sales-rank refresh persists (fresh install,
   * migration just deployed) — or in a store that has never sold
   * anything, where every best-selling ordering is the newest-first
   * tail anyway and the normal SQL path handles it.
   */
  private async hasMaterializedSalesRank(): Promise<boolean> {
    const n = await this.client.product.count({ where: { salesRank: { not: null } } });
    return n > 0;
  }

  /**
   * The two list gates the batched by-id reads do NOT apply (they
   * only exclude soft-deleted rows): the status condition and the
   * wave-14 liveOnly publishAt gate, mirroring buildListWhere. Used
   * by the best-selling pre-materialization fallback, which fetches
   * through getProductsByIds / getProductCardsByIds instead of the
   * list where.
   */
  private passesListGates(
    p: { status: string; publishAt: string | null },
    filter: ProductFilter & { status?: string; liveOnly?: boolean },
    resolvedStatus: string,
  ): boolean {
    if (filter.status !== "ALL" && p.status !== resolvedStatus) return false;
    if (
      filter.liveOnly === true &&
      resolvedStatus === "ACTIVE" &&
      p.publishAt !== null &&
      new Date(p.publishAt).getTime() > Date.now()
    ) {
      return false;
    }
    return true;
  }

  /** Ranked ids from an injected salesRank map, best seller first. */
  private rankedIdsFromMap(rank: ReadonlyMap<string, number>): string[] {
    return [...rank.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  }

  /**
   * F4 (2026-12-07): GLOBAL price ordering for the list paths.
   * Prisma cannot ORDER BY an aggregate over a relation, and there
   * is no denormalized min-price column on Product — so the order
   * is resolved in two queries: the ids (+ createdAt) of every row
   * the list `where` matches, and one groupBy for the min ACTIVE
   * variant price per product. The sort itself is exact and
   * global (the old code ordered by createdAt in SQL and sorted
   * only the fetched page by price in memory, so the globally
   * cheapest product could never reach page 1). Min-price
   * semantics mirror applyProductFilter: min over active,
   * non-deleted variants; a product with none sorts as 0. Ties
   * keep the createdAt-desc order every other sort falls back to.
   */
  private async productIdsInPriceOrder(
    where: Record<string, unknown>,
    direction: "asc" | "desc",
  ): Promise<string[]> {
    const rows = await this.client.product.findMany({
      where,
      select: { id: true, createdAt: true },
    });
    if (rows.length === 0) return [];
    const groups = await this.client.productVariant.groupBy({
      by: ["productId"],
      where: {
        productId: { in: rows.map((r) => r.id) },
        isActive: true,
        deletedAt: null,
      },
      _min: { pricePoisha: true },
    });
    const minByProduct = new Map(
      groups.map((g) => [g.productId, g._min.pricePoisha ?? 0] as const),
    );
    const createdAtById = new Map(rows.map((r) => [r.id, r.createdAt.getTime()] as const));
    return rows
      .map((r) => r.id)
      .sort((a, b) => {
        const pa = minByProduct.get(a) ?? 0;
        const pb = minByProduct.get(b) ?? 0;
        if (pa !== pb) return direction === "asc" ? pa - pb : pb - pa;
        return (createdAtById.get(b) ?? 0) - (createdAtById.get(a) ?? 0);
      });
  }

  async listProducts(filter: ProductFilter & { status?: string; page?: number; pageSize?: number; liveOnly?: boolean }) {
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 20));
    // Status semantics: a specific status filters; "ALL" means every
    // status (the admin list); no status keeps the storefront-safe
    // ACTIVE default so a caller that forgets the filter can never
    // leak DRAFT/ARCHIVED products.
    const resolvedStatus = filter.status ?? "ACTIVE";
    const fullWhere = this.buildListWhere(filter, resolvedStatus);
    // O2 (2026-12-07): the best-selling sort orders by the
    // MATERIALIZED Product.salesRank column (persisted by
    // sales-rank.ts on every ranking recompute), so SQL ranks and
    // SQL pages — the Wave B full-catalogue in-memory rank is gone.
    // ORDER BY salesRank ASC NULLS LAST, then createdAt DESC
    // reproduces the Wave B ordering exactly: ranked products first
    // in rank order (rank values are unique per product — the
    // compute-time units-desc / id-asc tie-break is baked into the
    // column), and the unranked tail newest-first (the createdAt
    // tie-break only ever orders that tail).
    if (filter.sort === "best-selling") {
      if (await this.hasMaterializedSalesRank()) {
        const [rows, total] = await Promise.all([
          this.client.product.findMany({
            where: fullWhere,
            include: PRODUCT_INCLUDE,
            orderBy: [
              { salesRank: { sort: "asc", nulls: "last" } },
              { createdAt: "desc" },
            ],
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
          this.client.product.count({ where: fullWhere }),
        ]);
        const products = rows.map((r) => mapRowToProduct(mapPrismaRowToProductRow(r)));
        // Predicates-only pass: the sort is stripped so
        // applyProductFilter cannot re-rank this page against the
        // injected (possibly one-cycle-fresher) map and corrupt the
        // SQL pagination order; its filter predicates are idempotent
        // over SQL-matched rows, as on the normal path below.
        const filtered = applyProductFilter(products, { ...filter, sort: undefined });
        return { products: filtered, total, page, pageSize };
      }
      // Pre-materialization fallback: the columns carry no signal
      // yet but the caller injected a live ranking. Serve it through
      // the batched by-id read — bounded by the number of products
      // WITH qualifying sales, never a full-catalogue scan. Ranked
      // products only; the unranked newest-first tail returns once
      // the columns materialize (next successful refresh).
      if (filter.salesRank && filter.salesRank.size > 0) {
        const fetched = await this.getProductsByIds(this.rankedIdsFromMap(filter.salesRank));
        const gated = fetched.filter((p) => this.passesListGates(p, filter, resolvedStatus));
        const ranked = applyProductFilter(gated, filter);
        return {
          // Media wave M1: focal points resolved for this public
          // full-shape path too (one batched query, fail-soft).
          products: await this.attachImageFocalPoints(ranked.slice((page - 1) * pageSize, page * pageSize)),
          total: ranked.length,
          page,
          pageSize,
        };
      }
      // No signal anywhere: fall through to the normal SQL path —
      // createdAt desc, the documented newest-first degradation.
    }
    // F4: price sorts order GLOBALLY by min variant price (see
    // productIdsInPriceOrder) — the page is sliced from the fully
    // ordered id list, then hydrated in that order.
    if (filter.sort === "price-asc" || filter.sort === "price-desc") {
      const orderedIds = await this.productIdsInPriceOrder(
        fullWhere,
        filter.sort === "price-asc" ? "asc" : "desc",
      );
      const total = orderedIds.length;
      const pageIds = orderedIds.slice((page - 1) * pageSize, page * pageSize);
      const rows =
        pageIds.length > 0
          ? await this.client.product.findMany({
              where: { id: { in: pageIds } },
              include: PRODUCT_INCLUDE,
            })
          : [];
      const byId = new Map(rows.map((r) => [r.id, r] as const));
      const products = pageIds
        .map((pid) => byId.get(pid))
        .filter((r): r is PrismaProductRow => r !== undefined)
        .map((r) => mapRowToProduct(mapPrismaRowToProductRow(r)));
      // Predicates-only pass (sort stripped), the best-selling
      // discipline: applyProductFilter must not re-sort this page
      // with its page-local comparator and corrupt the global
      // order; its filter predicates are idempotent over
      // SQL-matched rows.
      const filtered = applyProductFilter(products, { ...filter, sort: undefined });
      return { products: filtered, total, page, pageSize };
    }
    const orderBy =
      filter.sort === "rating"
        ? { ratingAverage: "desc" as const }
        : { createdAt: "desc" as const };
    // Speed wave: page rows and the total count are independent —
    // run them in parallel instead of two sequential round trips.
    const [rows, total] = await Promise.all([
      this.client.product.findMany({
        where: fullWhere,
        include: PRODUCT_INCLUDE,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.client.product.count({ where: fullWhere }),
    ]);
    const products = rows.map((r) => mapRowToProduct(mapPrismaRowToProductRow(r)));
    // applyProductFilter re-checks the filter predicates (idempotent
    // over rows the SQL already matched) and applies the rating /
    // newest sorts, which have no SQL equivalent here.
    const filtered = applyProductFilter(products, filter);
    return { products: filtered, total, page, pageSize };
  }

  async listProductsSlim(filter: ProductFilter & { status?: string; page?: number; pageSize?: number; liveOnly?: boolean }) {
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 20));
    const resolvedStatus = filter.status ?? "ACTIVE";
    const fullWhere = this.buildListWhere(filter, resolvedStatus);
    const slimSelect = {
      id: true,
      slug: true,
      titleBn: true,
      titleEn: true,
      status: true,
      createdAt: true,
      publishAt: true,
      // L1-A: category/brand names for the row meta line + the
      // disabled-category hint; image count for the no-image hint.
      category: { select: { nameBn: true, nameEn: true, isActive: true } },
      brand: { select: { name: true } },
      _count: { select: { images: true } },
      variants: {
        where: { deletedAt: null },
        select: { pricePoisha: true, stock: true, isActive: true },
      },
    };
    const toListItem = (r: PrismaSlimProductRow): ProductListItem => ({
      id: r.id,
      slug: r.slug,
      title: { bn: r.titleBn, en: r.titleEn },
      status: r.status as ProductStatus,
      createdAt: r.createdAt.toISOString(),
      variants: r.variants.map((v) => ({
        pricePoisha: v.pricePoisha,
        stock: v.stock,
        isActive: v.isActive,
      })),
      publishAt: r.publishAt ? r.publishAt.toISOString() : null,
      categoryName: { bn: r.category.nameBn, en: r.category.nameEn },
      categoryIsActive: r.category.isActive,
      brandName: r.brand ? r.brand.name : null,
      imageCount: r._count.images,
    });
    // F4: price sorts order GLOBALLY by min variant price (see
    // productIdsInPriceOrder / listProducts) — previously the slim
    // path sorted only the fetched page in memory.
    if (filter.sort === "price-asc" || filter.sort === "price-desc") {
      const orderedIds = await this.productIdsInPriceOrder(
        fullWhere,
        filter.sort === "price-asc" ? "asc" : "desc",
      );
      const total = orderedIds.length;
      const pageIds = orderedIds.slice((page - 1) * pageSize, page * pageSize);
      const rows =
        pageIds.length > 0
          ? ((await this.client.product.findMany({
              where: { id: { in: pageIds } },
              select: slimSelect,
            })) as unknown as PrismaSlimProductRow[])
          : [];
      const byId = new Map(rows.map((r) => [r.id, r] as const));
      const products = pageIds
        .map((pid) => byId.get(pid))
        .filter((r): r is PrismaSlimProductRow => r !== undefined)
        .map(toListItem);
      return { products, total, page, pageSize };
    }
    const orderBy =
      filter.sort === "rating"
        ? { ratingAverage: "desc" as const }
        : { createdAt: "desc" as const };
    // Same where + paging as listProducts; only the projection is
    // narrower. Every predicate applyProductFilter would re-check in
    // memory already has its exact SQL counterpart in buildListWhere
    // (that is how listProducts works too — its in-memory pass is
    // documented there as idempotent over SQL-matched rows), so the
    // slim path only re-applies the newest tie-break in memory.
    const [rows, total] = await Promise.all([
      this.client.product.findMany({
        where: fullWhere,
        select: slimSelect,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }) as unknown as Promise<PrismaSlimProductRow[]>,
      this.client.product.count({ where: fullWhere }),
    ]);
    const products: ProductListItem[] = rows.map(toListItem);
    if (filter.sort === "newest") {
      products.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    return { products, total, page, pageSize };
  }

  async countProductsByStatus(filter: ProductFilter & { liveOnly?: boolean }) {
    // The list where WITHOUT any status condition (status "ALL"
    // drops it in buildListWhere), grouped by status in ONE query.
    // A status with no rows is simply absent from the groups -> 0.
    const fullWhere = this.buildListWhere({ ...filter, status: "ALL" }, "ACTIVE");
    const groups = await this.client.product.groupBy({
      by: ["status"],
      where: fullWhere,
      _count: { _all: true },
    });
    const counts = { ALL: 0, ACTIVE: 0, DRAFT: 0, ARCHIVED: 0 };
    for (const g of groups) {
      const n = g._count._all;
      counts.ALL += n;
      if (g.status === "ACTIVE" || g.status === "DRAFT" || g.status === "ARCHIVED") {
        counts[g.status] += n;
      }
    }
    return counts;
  }

  async getProductsByIds(ids: string[]) {
    if (ids.length === 0) return [];
    // One query for the whole batch (the search hydration N+1 fix);
    // soft-deleted rows are excluded in the where, mirroring
    // getProductById's post-check exactly.
    const rows = await this.client.product.findMany({
      where: { id: { in: ids }, deletedAt: null },
      include: PRODUCT_INCLUDE,
    });
    return rows.map((r) => mapRowToProduct(mapPrismaRowToProductRow(r)));
  }

  /**
   * Media waves M1/M2 — focal-point + rendition-variant resolution
   * for the PUBLIC read paths. Product images are URL strings on
   * the product record; the ones that came from the media library
   * share their URL with a MediaAsset row, which is where the
   * focal point and the rendition set live. ONE batched findMany
   * per repository call resolves every image URL in the result set
   * (never a query per product or per image), and the data is
   * attached onto the already-mapped view models. Images already
   * carrying resolved fields are skipped, so a path that funnels
   * through an already-enriched method (the salesRank branch of
   * listProductsPublicCards goes through getProductCardsByIds)
   * never queries twice. Variant entries are attached SLIM
   * ({ url, width }) — storage keys never enter public payloads.
   *
   * Display-only data: ANY failure (a structural client without
   * the mediaAsset delegate, a DB hiccup) leaves the products
   * untouched — a missing focal point or variant set must never
   * fail a catalog read; surfaces fall back to the centre crop and
   * the original URL.
   */
  private async attachImageFocalPoints<T extends { images: ProductImage[] }>(products: T[]): Promise<T[]> {
    try {
      const findMany = this.client.mediaAsset?.findMany;
      if (typeof findMany !== "function" || products.length === 0) return products;
      const urls = new Set<string>();
      for (const product of products) {
        for (const image of product.images) {
          if (image.focalX === undefined || image.variants === undefined) urls.add(image.url);
        }
      }
      if (urls.size === 0) return products;
      const rows = await findMany({
        where: { url: { in: [...urls] }, deletedAt: null },
        select: { url: true, focalX: true, focalY: true, variants: true },
      });
      const byUrl = new Map<
        string,
        { focalX: number | null; focalY: number | null; variants: MediaVariantSet | null }
      >();
      for (const row of rows) {
        byUrl.set(row.url, {
          focalX: row.focalX !== null && row.focalY !== null ? row.focalX : null,
          focalY: row.focalX !== null && row.focalY !== null ? row.focalY : null,
          variants: parseMediaVariants(row.variants, { slim: true }),
        });
      }
      // Stamp every queried image (hit → the data, miss → nulls) so
      // a chained second call sees resolved fields and skips its
      // query entirely.
      for (const product of products) {
        for (const image of product.images) {
          if (!urls.has(image.url)) continue;
          const hit = byUrl.get(image.url);
          image.focalX = hit ? hit.focalX : null;
          image.focalY = hit ? hit.focalY : null;
          image.variants = hit ? hit.variants : null;
        }
      }
    } catch {
      // Focal points and variants are display enhancements — see
      // the doc block.
    }
    return products;
  }

  async getProductCardsByIds(ids: string[]) {
    if (ids.length === 0) return [];
    const rows = await this.client.product.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: PUBLIC_CARD_SELECT,
    }) as unknown as PrismaCardProductRow[];
    return this.attachImageFocalPoints(rows.map(mapCardRowToPublicProduct));
  }

  async listProductsPublicCards(filter: ProductFilter & { status?: string; page?: number; pageSize?: number; liveOnly?: boolean }) {
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 20));
    // Identical status/where/order/paging to listProducts — only the
    // projection and the mapper differ (see PUBLIC_CARD_SELECT).
    const resolvedStatus = filter.status ?? "ACTIVE";
    const fullWhere = this.buildListWhere(filter, resolvedStatus);
    // O2: best-selling — the same materialized-column discipline as
    // listProducts (see there for the ordering proof and the
    // fallback contract); only the projection and the mapper differ.
    if (filter.sort === "best-selling") {
      if (await this.hasMaterializedSalesRank()) {
        const [rows, total] = await Promise.all([
          this.client.product.findMany({
            where: fullWhere,
            select: PUBLIC_CARD_SELECT,
            orderBy: [
              { salesRank: { sort: "asc", nulls: "last" } },
              { createdAt: "desc" },
            ],
            skip: (page - 1) * pageSize,
            take: pageSize,
          }) as unknown as Promise<PrismaCardProductRow[]>,
          this.client.product.count({ where: fullWhere }),
        ]);
        const products = rows.map(mapCardRowToPublicProduct);
        // Predicates-only pass (sort stripped) — see listProducts.
        const filtered = applyProductFilter(products, { ...filter, sort: undefined });
        return { products: await this.attachImageFocalPoints(filtered), total, page, pageSize };
      }
      if (filter.salesRank && filter.salesRank.size > 0) {
        const fetched = await this.getProductCardsByIds(this.rankedIdsFromMap(filter.salesRank));
        const gated = fetched.filter((p) => this.passesListGates(p, filter, resolvedStatus));
        const ranked = applyProductFilter(gated, filter);
        return {
          // Focal points ride along from getProductCardsByIds
          // (which resolves them) — no extra query on this path.
          products: ranked.slice((page - 1) * pageSize, page * pageSize),
          total: ranked.length,
          page,
          pageSize,
        };
      }
      // No signal anywhere: fall through to the normal SQL path.
    }
    // F4: price sorts order GLOBALLY by min variant price — same
    // discipline as listProducts (see there).
    if (filter.sort === "price-asc" || filter.sort === "price-desc") {
      const orderedIds = await this.productIdsInPriceOrder(
        fullWhere,
        filter.sort === "price-asc" ? "asc" : "desc",
      );
      const total = orderedIds.length;
      const pageIds = orderedIds.slice((page - 1) * pageSize, page * pageSize);
      const rows =
        pageIds.length > 0
          ? ((await this.client.product.findMany({
              where: { id: { in: pageIds } },
              select: PUBLIC_CARD_SELECT,
            })) as unknown as PrismaCardProductRow[])
          : [];
      const byId = new Map(rows.map((r) => [r.id, r] as const));
      const products = pageIds
        .map((pid) => byId.get(pid))
        .filter((r): r is PrismaCardProductRow => r !== undefined)
        .map(mapCardRowToPublicProduct);
      // Predicates-only pass (sort stripped) — see listProducts.
      const filtered = applyProductFilter(products, { ...filter, sort: undefined });
      return { products: await this.attachImageFocalPoints(filtered), total, page, pageSize };
    }
    const orderBy =
      filter.sort === "rating"
        ? { ratingAverage: "desc" as const }
        : { createdAt: "desc" as const };
    const [rows, total] = await Promise.all([
      this.client.product.findMany({
        where: fullWhere,
        select: PUBLIC_CARD_SELECT,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }) as unknown as Promise<PrismaCardProductRow[]>,
      this.client.product.count({ where: fullWhere }),
    ]);
    const products = rows.map(mapCardRowToPublicProduct);
    // The same in-memory pass listProducts applies (its predicates
    // are idempotent over SQL-matched rows; the rating/newest sorts
    // ride along) — the card DTO carries every field
    // applyProductFilter reads.
    const filtered = applyProductFilter(products, filter);
    return { products: await this.attachImageFocalPoints(filtered), total, page, pageSize };
  }

  async getProductBySlug(slug: string) {
    const row = await this.client.product.findUnique({
      where: { slug },
      include: PRODUCT_INCLUDE,
    });
    if (!row || row.deletedAt !== null) return null;
    return mapRowToProduct(mapPrismaRowToProductRow(row));
  }

  async getPublicProductBySlug(slug: string) {
    // Status filter is part of the QUERY (not a post-check): a DRAFT or
    // ARCHIVED product is indistinguishable from a missing one here.
    // The wave-14 publishAt gate rides the same where: an ACTIVE
    // product scheduled for the future is equally invisible (publishAt
    // null = always live). This repository method is public-only —
    // admin reads use getProductBySlug/getProductById, which never
    // carry this gate.
    const rows = await this.client.product.findMany({
      where: {
        slug,
        status: "ACTIVE",
        OR: [{ publishAt: null }, { publishAt: { lte: new Date() } }],
      },
      include: PRODUCT_INCLUDE,
      take: 1,
    });
    const row = rows[0];
    if (!row || row.deletedAt !== null) return null;
    const [product] = await this.attachImageFocalPoints([
      mapRowToProduct(mapPrismaRowToProductRow(row)),
    ]);
    return product ?? null;
  }

  async getProductById(id: string) {
    const row = await this.client.product.findUnique({
      where: { id },
      include: PRODUCT_INCLUDE,
    });
    if (!row || row.deletedAt !== null) return null;
    return mapRowToProduct(mapPrismaRowToProductRow(row));
  }

  async getCategories(): Promise<Category[]> {
    const rows = await this.client.category.findMany({
      where: { deletedAt: null, isActive: true },
      include: {
        _count: { select: { products: { where: { deletedAt: null, status: "ACTIVE" } } } },
      },
      orderBy: [{ sortOrder: "asc" }, { nameEn: "asc" }],
    });
    return rows.map((r) => ({
      slug: r.slug,
      name: { bn: r.nameBn, en: r.nameEn },
      imageUrl: r.imageUrl,
      productCount: r._count.products,
    }));
  }

  async slugExists(slug: string, excludeId?: string) {
    // Slug is globally unique in the schema — including soft-deleted
    // rows — so any row with this slug blocks reuse.
    const row = await this.client.product.findUnique({ where: { slug }, select: { id: true } });
    if (!row) return false;
    return excludeId === undefined || row.id !== excludeId;
  }

  async skusExist(skus: string[]) {
    if (skus.length === 0) return [];
    // SKU is globally unique in the schema — including soft-deleted
    // variants — so check every variant row, not just live ones.
    const rows = await this.client.productVariant.findMany({
      where: { sku: { in: skus } },
      select: { sku: true },
    });
    const found = new Set(rows.map((r) => r.sku));
    return skus.filter((s) => found.has(s));
  }

  /** Resolve a category slug to a live category id, or throw 404-mapped. */
  private async resolveCategoryId(client: PrismaLikeClient, categorySlug: string): Promise<string> {
    const category = await client.category.findUnique({
      where: { slug: categorySlug },
      select: { id: true, deletedAt: true },
    });
    if (!category || category.deletedAt !== null) {
      throw new Error(`Category not found: ${categorySlug}`);
    }
    return category.id;
  }

  /** Find-or-create a Brand row by its (unique) name. */
  private async resolveBrandId(client: PrismaLikeClient, brandName: string): Promise<string> {
    const byName = await client.brand.findFirst({
      where: { name: brandName, deletedAt: null },
      select: { id: true },
    });
    if (byName) return byName.id;
    const slug = slugify(brandName) || "brand";
    const bySlug = await client.brand.findFirst({
      where: { slug, deletedAt: null },
      select: { id: true },
    });
    if (bySlug) return bySlug.id;
    const created = await client.brand.create({ data: { name: brandName, slug }, select: { id: true } });
    return created.id;
  }

  /**
   * Persist stock movements to the ledger + InventoryItem against the
   * default warehouse. Returns false when no warehouse exists to book
   * against — callers surface that as ledgerPending instead of dropping
   * the entries. InventoryItem.quantityOnHand mirrors the
   * variant.stock cache (single-default-warehouse bookkeeping at this
   * stage; per-warehouse allocation lives in the inventory module).
   */
  private async persistStockMovements(
    client: PrismaLikeClient,
    rows: StockMovementWrite[],
    referenceType: string,
    referenceId: string,
  ): Promise<boolean> {
    if (rows.length === 0) return true;
    const warehouse = await client.warehouse.findFirst({
      where: { deletedAt: null, isActive: true },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (!warehouse) return false;
    await client.stockMovement.createMany({
      data: rows.map((r) => ({
        variantId: r.variantId,
        warehouseId: warehouse.id,
        type: DB_STOCK_MOVEMENT_TYPE[r.type],
        quantityDelta: r.quantityDelta,
        quantityBefore: r.quantityBefore,
        quantityAfter: r.quantityAfter,
        referenceType,
        referenceId,
        reason: r.reason,
        actorId: r.actorId,
      })),
    });
    for (const r of rows) {
      await client.inventoryItem.upsert({
        where: { variantId_warehouseId: { variantId: r.variantId, warehouseId: warehouse.id } },
        create: {
          variantId: r.variantId,
          warehouseId: warehouse.id,
          quantityOnHand: r.quantityAfter,
          quantityReserved: 0,
        },
        update: { quantityOnHand: r.quantityAfter },
      });
    }
    return true;
  }

  /**
   * Bundle component sanity (wave 15): components must be real, live
   * variants of OTHER products, never the bundle itself, and never a
   * variant of another BUNDLE (stock math stays single-level — a
   * bundle of bundles would need recursive reservation).
   */
  private async validateBundleComponents(
    client: PrismaLikeClient,
    bundleProductId: string | null,
    components: { variantId: string; quantity: number }[],
  ): Promise<void> {
    if (components.length === 0) return;
    const ids = components.map((c) => c.variantId);
    if (new Set(ids).size !== ids.length) {
      throw new Error("Bundle component variants must be unique.");
    }
    const variants = await client.productVariant.findMany({
      where: { id: { in: ids } },
      select: { id: true, productId: true, deletedAt: true },
    });
    const byId = new Map(variants.map((v) => [v.id, v]));
    for (const c of components) {
      const v = byId.get(c.variantId);
      if (!v || v.deletedAt !== null) {
        throw new Error(`Bundle component variant not found: ${c.variantId}`);
      }
      if (bundleProductId !== null && v.productId === bundleProductId) {
        throw new Error("Bundle components cannot belong to the bundle product itself.");
      }
    }
    const productIds = [...new Set(variants.map((v) => v.productId).filter((p): p is string => typeof p === "string"))];
    if (productIds.length > 0) {
      const products = await client.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, type: true },
      });
      for (const p of products) {
        if (p.type === "BUNDLE") {
          throw new Error("Bundle components cannot belong to another bundle product (no nested bundles).");
        }
      }
    }
  }

  async createProduct(input: ProductInput, actorId: string | null) {
    const result = await this.client.$transaction(async (tx) => {
      await this.validateBundleComponents(tx, null, input.bundleComponents);
      const categoryId = await this.resolveCategoryId(tx, input.categorySlug);
      const brandId =
        input.brandName !== null && input.brandName !== undefined && input.brandName !== ""
          ? await this.resolveBrandId(tx, input.brandName)
          : null;
      const row = await tx.product.create({
        data: {
          slug: input.slug,
          titleBn: input.titleBn,
          titleEn: input.titleEn,
          descriptionBn: input.descriptionBn,
          descriptionEn: input.descriptionEn,
          categoryId,
          brandId,
          status: input.status,
          tags: input.tags,
          seoTitleBn: input.seoTitleBn ?? null,
          seoTitleEn: input.seoTitleEn ?? null,
          seoDescriptionBn: input.seoDescriptionBn ?? null,
          seoDescriptionEn: input.seoDescriptionEn ?? null,
          ogImage: input.ogImage ?? null,
          videoUrl: input.videoUrl ?? null,
          sizeChart: input.sizeChart ?? null,
          faqItems: input.faqItems ?? null,
          publishAt: input.publishAt ? new Date(input.publishAt) : null,
          saleStartsAt: input.saleStartsAt ? new Date(input.saleStartsAt) : null,
          saleEndsAt: input.saleEndsAt ? new Date(input.saleEndsAt) : null,
          relatedIds: input.relatedIds,
          weightGrams: input.weightGrams ?? null,
          lengthMm: input.lengthMm ?? null,
          widthMm: input.widthMm ?? null,
          heightMm: input.heightMm ?? null,
          lowStockThreshold: input.lowStockThreshold ?? null,
          priceOnRequest: input.priceOnRequest ?? false,
          type: input.type,
          preorderDepositPercent: input.preorder?.depositPercent ?? null,
          preorderExpectedDate: input.preorder?.expectedDate
            ? new Date(input.preorder.expectedDate)
            : null,
          preorderMaxUnits: input.preorder?.maxUnits ?? null,
          digitalFiles: {
            create: input.digitalFiles.map((f) => ({
              storageKey: f.storageKey,
              fileName: f.fileName,
              sizeBytes: f.sizeBytes,
            })),
          },
          bundleComponents: {
            create: input.bundleComponents.map((c) => ({
              componentVariantId: c.variantId,
              quantity: c.quantity,
            })),
          },
          images: {
            create: input.images.map((i) => ({
              url: i.url,
              altBn: i.altBn,
              altEn: i.altEn,
              sortOrder: i.sortOrder,
            })),
          },
          variants: {
            create: input.variants.map((v) => ({
              attributes: v.attributes,
              sku: v.sku,
              barcode: v.barcode ?? null,
              pricePoisha: v.pricePoisha,
              compareAtPoisha: v.compareAtPoisha ?? null,
              costPoisha: v.costPoisha ?? null,
              stock: v.stock,
              imageUrl: v.imageUrl ?? null,
              isActive: v.isActive,
            })),
          },
        },
        include: PRODUCT_INCLUDE,
      });
      const product = mapRowToProduct(mapPrismaRowToProductRow(row));
      const ledgerEntries = buildInitialStockLedgerEntries(product.id, product.variants, actorId);
      let ledgerPending = false;
      if (ledgerEntries.length > 0) {
        const written = await this.persistStockMovements(
          tx,
          ledgerEntries.map((e) => ({
            variantId: e.variantId,
            type: e.type,
            quantityDelta: e.quantityChange,
            quantityBefore: 0,
            quantityAfter: e.quantityChange,
            reason: e.reason,
            actorId: e.actorId,
          })),
          "PRODUCT_CREATE",
          product.id,
        );
        ledgerPending = !written;
      }
      return { product, ledgerEntries, ledgerPending };
    });
    // Search-index sync (repository layer): fire-and-forget — a
    // Meilisearch outage never fails or delays the catalog write.
    syncProductSearchIndex(result.product);
    return result;
  }

  async updateProduct(id: string, input: ProductUpdateInput, actorId: string | null) {
    const result = await this.client.$transaction(async (tx) => {
      // F4 (2026-12-07): the existing-state read lives INSIDE the
      // transaction (it used to be read via this.client before the
      // transaction opened), and the product + its variant rows are
      // locked FOR UPDATE first, in id order — a concurrent order
      // claim decrementing variant.stock can no longer interleave
      // between the read and the writes below, which is what let a
      // lost update falsify the stock ledger's quantityBefore /
      // quantityAfter chain. (Skipped only when a structural test
      // client provides no $queryRaw; the real client always does.)
      if (typeof tx.$queryRaw === "function") {
        await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${id} FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "ProductVariant" WHERE "productId" = ${id} AND "deletedAt" IS NULL ORDER BY "id" FOR UPDATE`;
      }
      const existingRow = await tx.product.findUnique({
        where: { id },
        include: PRODUCT_INCLUDE,
      });
      if (!existingRow || existingRow.deletedAt !== null) throw new Error("Product not found");
      const existing = mapRowToProduct(mapPrismaRowToProductRow(existingRow));

      // Variant resolution (F4): a payload variant matches a stored
      // variant by ID when it carries one (SKU is then just an
      // editable field), else by SKU — the full-payload callers
      // that predate ids (the admin editor, bulk actions). Resolved
      // once here; the price-change check and the write loop share
      // the same matching.
      const existingById = new Map(existing.variants.map((v) => [v.id, v]));
      const existingBySku = new Map(existing.variants.map((v) => [v.sku, v]));
      const matchFor = (v: VariantUpdateInput) =>
        (v.id !== undefined ? existingById.get(v.id) : undefined) ??
        (v.sku !== undefined ? existingBySku.get(v.sku) : undefined);

      if (input.variants !== undefined) {
        // Duplicate SKUs inside one payload are refused with a
        // typed error: under SKU matching they cross-applied two
        // rows' price/stock onto one variant, and as creates they
        // would only surface as a raw unique-constraint 500.
        const seenSkus = new Set<string>();
        for (const v of input.variants) {
          if (v.sku === undefined) continue;
          if (seenSkus.has(v.sku)) {
            throw new CatalogValidationError(
              "DUPLICATE_VARIANT_SKU",
              `Duplicate SKU in payload: ${v.sku}`,
            );
          }
          seenSkus.add(v.sku);
        }
        // An id naming a variant of another product (or none) is a
        // client error, never a silent create — creating would
        // duplicate the row the caller meant to edit.
        for (const v of input.variants) {
          if (v.id !== undefined && !existingById.has(v.id)) {
            throw new CatalogValidationError(
              "VARIANT_NOT_FOUND",
              `Variant not found on this product: ${v.id}`,
            );
          }
        }
        // Two payload rows resolving to the SAME stored variant
        // would apply sequentially, the second silently winning.
        const matchedIds = new Set<string>();
        for (const v of input.variants) {
          const m = matchFor(v);
          if (!m) continue;
          if (matchedIds.has(m.id)) {
            throw new CatalogValidationError(
              "DUPLICATE_VARIANT_MATCH",
              `Two payload variants match the same stored variant: ${m.sku}`,
            );
          }
          matchedIds.add(m.id);
        }
      }

      const priceChanged =
        input.variants !== undefined &&
        input.variants.some((v) => {
          const ev = matchFor(v);
          return ev !== undefined && v.pricePoisha !== undefined && ev.pricePoisha !== v.pricePoisha;
        });
      if (priceChanged && (input.reason === undefined || input.reason.trim() === "")) {
        throw new Error("Reason is required when variant prices change (products.price_change).");
      }

      if (input.bundleComponents !== undefined) {
        await this.validateBundleComponents(tx, id, input.bundleComponents);
      }
      const ledgerEntries: StockLedgerEntry[] = [];
      const movementRows: StockMovementWrite[] = [];

      if (input.variants !== undefined) {
        const keptIds = new Set<string>();
        for (const v of input.variants) {
          const match = matchFor(v);
          if (match) {
            keptIds.add(match.id);
            // F4: write ONLY the fields the payload actually sent.
            // The update schema fills no create-time defaults, so a
            // price-only PATCH leaves stock / isActive / attributes
            // / barcode exactly as stored (previously the parsed
            // defaults overwrote all of them).
            const data: Record<string, unknown> = {};
            if (v.attributes !== undefined) data.attributes = v.attributes;
            if (v.sku !== undefined) data.sku = v.sku;
            if (v.barcode !== undefined) data.barcode = v.barcode;
            if (v.pricePoisha !== undefined) data.pricePoisha = v.pricePoisha;
            if (v.compareAtPoisha !== undefined) data.compareAtPoisha = v.compareAtPoisha;
            if (v.costPoisha !== undefined) data.costPoisha = v.costPoisha;
            if (v.stock !== undefined) data.stock = v.stock;
            if (v.imageUrl !== undefined) data.imageUrl = v.imageUrl;
            if (v.isActive !== undefined) data.isActive = v.isActive;
            await tx.productVariant.update({
              where: { id: match.id },
              data,
            });
            const nextStock = v.stock !== undefined ? v.stock : match.stock;
            if (nextStock !== match.stock) {
              const entry: StockLedgerEntry = {
                productId: id,
                variantId: match.id,
                sku: v.sku ?? match.sku,
                type: "ADJUSTMENT",
                quantityChange: nextStock - match.stock,
                reason: input.reason ?? "Stock adjustment on product update (ledger-only)",
                actorId,
              };
              ledgerEntries.push(entry);
              movementRows.push({
                variantId: match.id,
                type: "ADJUSTMENT",
                quantityDelta: nextStock - match.stock,
                quantityBefore: match.stock,
                quantityAfter: nextStock,
                reason: entry.reason,
                actorId,
              });
            }
          } else {
            // No match = a CREATE: the row has no stored state to
            // preserve, so sku + pricePoisha are required and the
            // remaining fields take the create-schema defaults.
            if (v.sku === undefined || v.pricePoisha === undefined) {
              throw new CatalogValidationError(
                "VARIANT_FIELDS_REQUIRED",
                "A new variant in an update payload must carry sku and pricePoisha.",
              );
            }
            const initialStock = v.stock ?? 0;
            const createdVariant = await tx.productVariant.create({
              data: {
                productId: id,
                attributes: v.attributes ?? {},
                sku: v.sku,
                barcode: v.barcode ?? null,
                pricePoisha: v.pricePoisha,
                compareAtPoisha: v.compareAtPoisha ?? null,
                costPoisha: v.costPoisha ?? null,
                stock: initialStock,
                imageUrl: v.imageUrl ?? null,
                isActive: v.isActive ?? true,
              },
              select: { id: true, sku: true, stock: true },
            });
            keptIds.add(createdVariant.id);
            if (initialStock > 0) {
              const entry: StockLedgerEntry = {
                productId: id,
                variantId: createdVariant.id,
                sku: v.sku,
                type: "INITIAL_STOCK",
                quantityChange: initialStock,
                reason: "Initial stock for variant added on product update (ledger-only)",
                actorId,
              };
              ledgerEntries.push(entry);
              movementRows.push({
                variantId: createdVariant.id,
                type: "INITIAL_STOCK",
                quantityDelta: initialStock,
                quantityBefore: 0,
                quantityAfter: initialStock,
                reason: entry.reason,
                actorId,
              });
            }
          }
        }
        // Variants dropped from the payload are soft-deleted, never
        // hard-deleted, so order history keeps its references.
        for (const ev of existing.variants) {
          if (!keptIds.has(ev.id)) {
            await tx.productVariant.update({
              where: { id: ev.id },
              data: { deletedAt: new Date(), isActive: false },
            });
          }
        }
      }

      if (input.images !== undefined) {
        // ProductImage has no deletedAt column — replace semantics are
        // delete + recreate, inside this transaction.
        await tx.productImage.deleteMany({ where: { productId: id } });
        if (input.images.length > 0) {
          await tx.productImage.createMany({
            data: input.images.map((i) => ({
              productId: id,
              url: i.url,
              altBn: i.altBn,
              altEn: i.altEn,
              sortOrder: i.sortOrder,
            })),
          });
        }
      }

      // Wave 15 per-type payloads — replace semantics, same contract
      // as images: when the field is present in the payload it fully
      // replaces the stored set (the editor always sends the full set).
      if (input.digitalFiles !== undefined) {
        await tx.digitalFile.deleteMany({ where: { productId: id } });
        if (input.digitalFiles.length > 0) {
          await tx.digitalFile.createMany({
            data: input.digitalFiles.map((f) => ({
              productId: id,
              storageKey: f.storageKey,
              fileName: f.fileName,
              sizeBytes: f.sizeBytes,
            })),
          });
        }
      }
      if (input.bundleComponents !== undefined) {
        await tx.bundleComponent.deleteMany({ where: { bundleProductId: id } });
        if (input.bundleComponents.length > 0) {
          await tx.bundleComponent.createMany({
            data: input.bundleComponents.map((c) => ({
              bundleProductId: id,
              componentVariantId: c.variantId,
              quantity: c.quantity,
            })),
          });
        }
      }

      const data: Record<string, unknown> = {};
      if (input.slug !== undefined) data.slug = input.slug;
      if (input.type !== undefined) data.type = input.type;
      if (input.preorder !== undefined) {
        // null clears every term; an object replaces all three.
        data.preorderDepositPercent = input.preorder?.depositPercent ?? null;
        data.preorderExpectedDate = input.preorder?.expectedDate
          ? new Date(input.preorder.expectedDate)
          : null;
        data.preorderMaxUnits = input.preorder?.maxUnits ?? null;
      }
      if (input.titleBn !== undefined) data.titleBn = input.titleBn;
      if (input.titleEn !== undefined) data.titleEn = input.titleEn;
      if (input.descriptionBn !== undefined) data.descriptionBn = input.descriptionBn;
      if (input.descriptionEn !== undefined) data.descriptionEn = input.descriptionEn;
      if (input.status !== undefined) data.status = input.status;
      if (input.tags !== undefined) data.tags = input.tags;
      if (input.seoTitleBn !== undefined) data.seoTitleBn = input.seoTitleBn;
      if (input.seoTitleEn !== undefined) data.seoTitleEn = input.seoTitleEn;
      if (input.seoDescriptionBn !== undefined) data.seoDescriptionBn = input.seoDescriptionBn;
      if (input.seoDescriptionEn !== undefined) data.seoDescriptionEn = input.seoDescriptionEn;
      if (input.ogImage !== undefined) data.ogImage = input.ogImage;
      if (input.videoUrl !== undefined) data.videoUrl = input.videoUrl;
      if (input.sizeChart !== undefined) data.sizeChart = input.sizeChart;
      if (input.faqItems !== undefined) data.faqItems = input.faqItems;
      if (input.publishAt !== undefined) {
        data.publishAt = input.publishAt ? new Date(input.publishAt) : null;
      }
      if (input.saleStartsAt !== undefined) {
        data.saleStartsAt = input.saleStartsAt ? new Date(input.saleStartsAt) : null;
      }
      if (input.saleEndsAt !== undefined) {
        data.saleEndsAt = input.saleEndsAt ? new Date(input.saleEndsAt) : null;
      }
      if (input.relatedIds !== undefined) data.relatedIds = input.relatedIds;
      if (input.weightGrams !== undefined) data.weightGrams = input.weightGrams;
      if (input.lengthMm !== undefined) data.lengthMm = input.lengthMm;
      if (input.widthMm !== undefined) data.widthMm = input.widthMm;
      if (input.heightMm !== undefined) data.heightMm = input.heightMm;
      if (input.lowStockThreshold !== undefined) data.lowStockThreshold = input.lowStockThreshold;
      if (input.priceOnRequest !== undefined) data.priceOnRequest = input.priceOnRequest;
      if (input.categorySlug !== undefined) {
        data.categoryId = await this.resolveCategoryId(tx, input.categorySlug);
      }
      if (input.brandName !== undefined) {
        data.brandId =
          input.brandName === null || input.brandName === ""
            ? null
            : await this.resolveBrandId(tx, input.brandName);
      }
      await tx.product.update({ where: { id }, data });

      let ledgerPending = false;
      if (movementRows.length > 0) {
        ledgerPending = !(await this.persistStockMovements(tx, movementRows, "PRODUCT_UPDATE", id));
      }

      const row = await tx.product.findUnique({ where: { id }, include: PRODUCT_INCLUDE });
      if (!row) throw new Error("Product not found");
      return {
        product: mapRowToProduct(mapPrismaRowToProductRow(row)),
        ledgerEntries,
        ledgerPending,
      };
    });
    // Search-index sync (repository layer): fire-and-forget, same
    // contract as createProduct — a status flip away from ACTIVE
    // makes the indexer delete the document.
    syncProductSearchIndex(result.product);
    return result;
  }

  async deleteProduct(id: string) {
    // Look the row up INCLUDING soft-deleted ones: getProductById
    // returns null for both missing and deleted, and the route must
    // distinguish "not found" (404) from "already deleted" (idempotent
    // success) — so this reads the raw row directly.
    const row = await this.client.product.findUnique({
      where: { id },
      include: PRODUCT_INCLUDE,
    });
    if (!row) return null;
    const product = mapRowToProduct(mapPrismaRowToProductRow(row));
    if (row.deletedAt !== null) {
      return { product, alreadyDeleted: true };
    }
    const now = new Date();
    await this.client.$transaction(async (tx) => {
      // Soft-delete the live variants too — the same treatment
      // updateProduct gives dropped variants: order history keeps its
      // references, but the orders repository's variant snapshots
      // filter deletedAt, so a deleted product can never be ordered
      // again. A hard delete is never performed here.
      for (const v of product.variants) {
        await tx.productVariant.update({
          where: { id: v.id },
          data: { deletedAt: now, isActive: false },
        });
      }
      await tx.product.update({ where: { id }, data: { deletedAt: now } });
    });
    // Search-index removal (repository layer, fire-and-forget — same
    // contract as the create/update sync hooks).
    removeProductFromSearchIndex(id);
    return { product, alreadyDeleted: false };
  }
}

// ---------------------------------------------------------------------------
// Service entry points (used by routes)
// ---------------------------------------------------------------------------

export function getPublicProducts(
  repo: CatalogRepository,
  filter: ProductFilter & { page?: number; pageSize?: number },
): Promise<{ products: PublicProduct[]; total: number; page: number; pageSize: number }> {
  // liveOnly: this is THE public list entry — the publishAt gate is on
  // here and only here (plus getPublicProductBySlug's own where).
  // Perf wave (2026-12-06): served by the card projection — the rows
  // arrive already PUBLIC-shaped, so no toPublicProduct pass remains.
  return repo.listProductsPublicCards({ ...filter, status: "ACTIVE", liveOnly: true });
}

export async function getPublicProductBySlug(
  repo: CatalogRepository,
  slug: string,
): Promise<PublicProduct | null> {
  // Repository public path enforces ACTIVE-only; this layer only strips
  // the staff-only cost price for the public contract.
  const product = await repo.getPublicProductBySlug(slug);
  return product ? toPublicProduct(product) : null;
}

/** Shared create validation: slug format, duplicate SKUs inside payload. */
export function validateCreateInput(input: ProductInput): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const v of input.variants) {
    if (seen.has(v.sku)) errors.push(`Duplicate SKU in payload: ${v.sku}`);
    seen.add(v.sku);
  }
  const seenComponents = new Set<string>();
  for (const c of input.bundleComponents) {
    if (seenComponents.has(c.variantId)) {
      errors.push(`Duplicate bundle component in payload: ${c.variantId}`);
    }
    seenComponents.add(c.variantId);
  }
  const seenKeys = new Set<string>();
  for (const f of input.digitalFiles) {
    if (seenKeys.has(f.storageKey)) {
      errors.push(`Duplicate digital file in payload: ${f.storageKey}`);
    }
    seenKeys.add(f.storageKey);
  }
  return errors;
}
