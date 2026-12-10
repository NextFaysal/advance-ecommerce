/**
 * Vendor publish integrity — Phase 4 domain service. Server-only.
 *
 * Three integrity seams that used to live only in admin routes (or
 * nowhere):
 *
 * 1. PHONE IDENTITY. Portal login is phone+OTP, so one live vendor
 *    per normalized phone (+8801XXXXXXXXX) is an identity invariant.
 *    The Phase 4 migration normalizes legacy spellings and creates a
 *    partial unique index when the data allows it; this module is
 *    the code half that holds regardless:
 *      - resolveVendorByPhone: deterministic login lookup. Matches
 *        the normalized number AND its legacy spellings (01...,
 *        8801..., +8801...) so pre-migration rows still resolve —
 *        but if more than one live vendor matches, the result is
 *        AMBIGUOUS and login must refuse (never findFirst-and-hope,
 *        which would hand one vendor's portal to another).
 *      - assertVendorPhoneAvailable: create/approve/edit guard.
 *        Domain create (db-store.addVendor / replaceVendor) calls
 *        it; admin create already guards inline, application
 *        approve should call it too (coordinator call-site).
 *
 * 2. SUSPEND / REACTIVATE CATALOG SYNC. Suspending (or rejecting) a
 *    vendor pulls their APPROVED listings' catalog products from
 *    ACTIVE to DRAFT in the same breath as the status change
 *    (db-store.setVendorStatus wires this). Suspension stamps
 *    VendorProduct.catalogSuspendedAt on exactly the listings it
 *    pulled; reactivation restores ONLY stamped, still-APPROVED
 *    listings. A product staff drafted by hand carries no stamp and
 *    is never resurrected. Known limit: if staff manually re-draft
 *    a product DURING suspension intending it to stay down,
 *    reactivation still restores it (the stamp cannot tell the two
 *    DRAFTs apart) — staff should un-approve the listing instead,
 *    which clears restore eligibility. A catalog product shared
 *    with another ACTIVE vendor's approved listing is not pulled.
 *
 * 3. LISTING <-> CATALOG SYNC. Order-create decrements the linked
 *    ProductVariant.stock, so the variant is stock truth once a
 *    listing is published: db-store reads derive stock from the
 *    variant (deriveListingStockPrice), and syncListingFromCatalog
 *    writes variant stock/price back into the listing row for
 *    readers of the raw columns. The reverse direction,
 *    syncListingEditToCatalog, pushes a vendor's edited
 *    price/stock onto the variant for an APPROVED listing of an
 *    ACTIVE vendor — without touching catalog Product.status, so a
 *    staff-drafted product stays drafted until a publish decision.
 *
 * The admin approve/publish transaction itself stays in
 * app/api/v1/admin/vendors/publish.ts (route ownership); it should
 * stamp publishedAt via markListingPublished inside its transaction
 * (coordinator call-site) — until then publishedAt is stamped by
 * syncListingEditToCatalog only when it finds the product ACTIVE.
 *
 * SCHEMA-TRANSITION NOTE (house pattern): Phase 4 columns
 * (commissionBps / publishedAt / catalogSuspendedAt) are read/written
 * through structural casts so this compiles and degrades against a
 * pre-migration client/DB: marker writes that fail with an
 * unknown-column error are skipped, but the catalog DRAFT pull
 * itself always lands.
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@advance-ecommerce/validators";

/* ------------------------------------------------------------------ */
/* Structural row access for Phase 4 columns                           */
/* ------------------------------------------------------------------ */

type AnyRow = Record<string, unknown>;
interface LooseDelegate {
  findMany(args: AnyRow): Promise<AnyRow[]>;
  update(args: { where: AnyRow; data: AnyRow; select?: AnyRow }): Promise<AnyRow>;
  updateMany(args: { where: AnyRow; data: AnyRow }): Promise<{ count: number }>;
}
const loose = (delegate: unknown): LooseDelegate => delegate as LooseDelegate;

function isMissingPhase4Column(err: unknown): boolean {
  const text = String(err);
  return text.includes("catalogSuspendedAt") || text.includes("publishedAt")
    || text.includes("commissionBps");
}

/** Minimal client shape so callers can pass a transaction client. */
export interface VendorPublishClient {
  vendor: unknown;
  vendorProduct: unknown;
  product: unknown;
  productVariant: unknown;
}
const asClient = (client?: VendorPublishClient): VendorPublishClient =>
  client ?? (prisma as unknown as VendorPublishClient);

/* ------------------------------------------------------------------ */
/* 1. Phone identity                                                   */
/* ------------------------------------------------------------------ */

/**
 * Every stored spelling that means this normalized number: the
 * normalized form plus legacy 01... / 8801... / +8801... variants.
 * Input must already be normalized (normalizeBdPhone output);
 * anything else yields just itself.
 */
export function vendorPhoneVariants(normalizedPhone: string): string[] {
  const local = normalizedPhone.startsWith("+880")
    ? `0${normalizedPhone.slice(4)}`
    : null;
  if (!local || !/^01[3-9]\d{8}$/.test(local)) return [normalizedPhone];
  // "+88" + local IS the normalized form; dedupe keeps the set clean.
  return [...new Set([normalizedPhone, local, `88${local}`, `+88${local}`])];
}

export interface VendorPhoneMatch {
  id: string;
  name: string;
  status: string;
  phone: string;
}

export type VendorByPhoneResolution =
  | { kind: "found"; vendor: VendorPhoneMatch }
  | { kind: "not_found" }
  | { kind: "ambiguous"; count: number; vendorIds: string[] };

/**
 * Deterministic login lookup: exact normalized number, legacy
 * spellings included, live vendors only. Two or more matches is
 * AMBIGUOUS — callers must refuse login, never pick one.
 */
export async function resolveVendorByPhone(
  normalizedPhone: string,
  client?: VendorPublishClient,
): Promise<VendorByPhoneResolution> {
  const db = asClient(client);
  const rows = await loose(db.vendor).findMany({
    where: { phone: { in: vendorPhoneVariants(normalizedPhone) }, deletedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 3,
    select: { id: true, name: true, status: true, phone: true },
  });
  if (rows.length === 0) return { kind: "not_found" };
  if (rows.length > 1) {
    return {
      kind: "ambiguous",
      count: rows.length,
      vendorIds: rows.map((r) => r.id as string),
    };
  }
  const row = rows[0];
  return {
    kind: "found",
    vendor: {
      id: row.id as string,
      name: row.name as string,
      status: row.status as string,
      phone: row.phone as string,
    },
  };
}

export class VendorPhoneConflictError extends Error {
  readonly code = "VENDOR_PHONE_CONFLICT";
  constructor(
    readonly normalizedPhone: string,
    readonly conflictingVendorId: string,
    readonly conflictingVendorName: string,
    readonly conflictingVendorStatus: string,
  ) {
    super(
      `Phone already registered to vendor "${conflictingVendorName}" (${conflictingVendorStatus}). Portal login is phone-based, so one live vendor per phone.`,
    );
    this.name = "VendorPhoneConflictError";
  }
}

/**
 * Guard for every path that mints or re-phones a vendor (domain
 * create, application approve, admin create/edit). Throws
 * VendorPhoneConflictError when a DIFFERENT live vendor already
 * holds the number in any spelling. Returns the normalized phone.
 * The partial unique index is the race backstop where it exists;
 * this guard is what produces the readable error.
 */
export async function assertVendorPhoneAvailable(
  phone: string,
  opts: { excludeVendorId?: string; client?: VendorPublishClient } = {},
): Promise<string> {
  const normalized = normalizeBdPhone(phone);
  if (!normalized) throw new Error("A valid BD mobile number is required (01[3-9]XXXXXXXX).");
  const resolution = await resolveVendorByPhone(normalized, opts.client);
  if (resolution.kind === "found" && resolution.vendor.id !== opts.excludeVendorId) {
    throw new VendorPhoneConflictError(
      normalized, resolution.vendor.id, resolution.vendor.name, resolution.vendor.status,
    );
  }
  if (resolution.kind === "ambiguous") {
    const other = resolution.vendorIds.find((id) => id !== opts.excludeVendorId);
    if (other) {
      throw new VendorPhoneConflictError(normalized, other, "(duplicate legacy records)", "AMBIGUOUS");
    }
  }
  return normalized;
}

/* ------------------------------------------------------------------ */
/* 2. Suspend / reactivate catalog sync                                */
/* ------------------------------------------------------------------ */

export interface CatalogPullResult {
  /** Listing ids pulled ACTIVE -> DRAFT (and stamped, on suspend). */
  pulledListingIds: string[];
  /** Catalog product ids actually flipped to DRAFT. */
  draftedProductIds: string[];
  /** Products left ACTIVE because another ACTIVE vendor's approved
   *  listing shares them. */
  skippedSharedProductIds: string[];
  /** False pre-migration: pull landed but no restore stamp could be
   *  written, so reactivation cannot auto-restore. */
  markerWritten: boolean;
}

interface ListingLink {
  id: string;
  productId: string | null;
  approval: string;
  catalogSuspendedAt: Date | string | null;
}

async function vendorListings(
  db: VendorPublishClient,
  vendorId: string,
): Promise<ListingLink[]> {
  const base = {
    where: { vendorId, deletedAt: null, productId: { not: null } },
    select: { id: true, productId: true, approval: true },
  };
  try {
    const rows = await loose(db.vendorProduct).findMany({
      ...base,
      select: { ...base.select, catalogSuspendedAt: true },
    });
    return rows.map((r) => ({
      id: r.id as string,
      productId: (r.productId as string | null) ?? null,
      approval: r.approval as string,
      catalogSuspendedAt: (r.catalogSuspendedAt as Date | string | null) ?? null,
    }));
  } catch (err) {
    if (!isMissingPhase4Column(err)) throw err;
    const rows = await loose(db.vendorProduct).findMany(base);
    return rows.map((r) => ({
      id: r.id as string,
      productId: (r.productId as string | null) ?? null,
      approval: r.approval as string,
      catalogSuspendedAt: null,
    }));
  }
}

/**
 * Pull a vendor's live catalog presence: every APPROVED listing
 * whose catalog product is ACTIVE goes DRAFT. On SUSPENDED the
 * pulled listings are stamped catalogSuspendedAt (restore intent);
 * on REJECTED stamps are cleared instead (terminal — no restore).
 * Idempotent: already-DRAFT products are untouched and keep any
 * earlier stamp, so a repeated suspend never loses restore intent.
 */
export async function pullVendorCatalog(
  vendorId: string,
  opts: { reason: "SUSPENDED" | "REJECTED"; client?: VendorPublishClient; now?: Date },
): Promise<CatalogPullResult> {
  const db = asClient(opts.client);
  const now = opts.now ?? new Date();
  const listings = (await vendorListings(db, vendorId))
    .filter((l) => l.approval === "APPROVED" && l.productId);
  const result: CatalogPullResult = {
    pulledListingIds: [], draftedProductIds: [],
    skippedSharedProductIds: [], markerWritten: true,
  };
  if (listings.length === 0) return result;

  const productIds = [...new Set(listings.map((l) => l.productId as string))];
  const products = await loose(db.product).findMany({
    where: { id: { in: productIds }, deletedAt: null },
    select: { id: true, status: true },
  });
  const activeProductIds = new Set(
    products.filter((p) => p.status === "ACTIVE").map((p) => p.id as string),
  );

  // A product another ACTIVE vendor also sells through must stay up.
  const shared = new Set<string>();
  if (activeProductIds.size > 0) {
    const others = await loose(db.vendorProduct).findMany({
      where: {
        productId: { in: [...activeProductIds] },
        vendorId: { not: vendorId },
        approval: "APPROVED",
        deletedAt: null,
        vendor: { status: "ACTIVE", deletedAt: null },
      },
      select: { productId: true },
    });
    for (const o of others) if (o.productId) shared.add(o.productId as string);
  }

  const toDraft = [...activeProductIds].filter((id) => !shared.has(id));
  result.skippedSharedProductIds = [...shared];
  if (toDraft.length > 0) {
    await loose(db.product).updateMany({
      where: { id: { in: toDraft }, status: "ACTIVE" },
      data: { status: "DRAFT" },
    });
    result.draftedProductIds = toDraft;
  }
  const pulled = listings.filter(
    (l) => l.productId && toDraft.includes(l.productId),
  );
  result.pulledListingIds = pulled.map((l) => l.id);

  try {
    if (opts.reason === "SUSPENDED" && pulled.length > 0) {
      await loose(db.vendorProduct).updateMany({
        where: { id: { in: result.pulledListingIds } },
        data: { catalogSuspendedAt: now },
      });
    }
    if (opts.reason === "REJECTED") {
      await loose(db.vendorProduct).updateMany({
        where: { vendorId, catalogSuspendedAt: { not: null } },
        data: { catalogSuspendedAt: null },
      });
    }
  } catch (err) {
    if (!isMissingPhase4Column(err)) throw err;
    result.markerWritten = false;
  }
  return result;
}

export interface CatalogRestoreResult {
  restoredListingIds: string[];
  restoredProductIds: string[];
  /** Stamps cleared without restoring (listing no longer APPROVED,
   *  product deleted/missing, or product already ACTIVE). */
  clearedListingIds: string[];
}

/**
 * Reactivation restore: ONLY listings stamped by suspension, still
 * APPROVED, with a live catalog product go back ACTIVE. Every stamp
 * is cleared either way — restore intent is single-use, so a later
 * staff draft can never be resurrected by a stale stamp.
 */
export async function restoreVendorCatalog(
  vendorId: string,
  opts: { client?: VendorPublishClient; now?: Date } = {},
): Promise<CatalogRestoreResult> {
  const db = asClient(opts.client);
  const now = opts.now ?? new Date();
  const result: CatalogRestoreResult = {
    restoredListingIds: [], restoredProductIds: [], clearedListingIds: [],
  };
  let stamped: ListingLink[];
  try {
    stamped = (await vendorListings(db, vendorId))
      .filter((l) => l.catalogSuspendedAt !== null);
  } catch (err) {
    if (isMissingPhase4Column(err)) return result;
    throw err;
  }
  if (stamped.length === 0) return result;

  const eligible = stamped.filter((l) => l.approval === "APPROVED" && l.productId);
  const productIds = [...new Set(eligible.map((l) => l.productId as string))];
  const products = productIds.length > 0
    ? await loose(db.product).findMany({
        where: { id: { in: productIds }, deletedAt: null },
        select: { id: true, status: true },
      })
    : [];
  const liveProductIds = new Set(products.map((p) => p.id as string));
  const toActivate = [...new Set(
    eligible
      .filter((l) => l.productId && liveProductIds.has(l.productId))
      .map((l) => l.productId as string),
  )];
  if (toActivate.length > 0) {
    await loose(db.product).updateMany({
      where: { id: { in: toActivate }, deletedAt: null },
      data: { status: "ACTIVE" },
    });
    result.restoredProductIds = toActivate;
  }
  result.restoredListingIds = eligible
    .filter((l) => l.productId && toActivate.includes(l.productId))
    .map((l) => l.id);
  result.clearedListingIds = stamped
    .map((l) => l.id)
    .filter((id) => !result.restoredListingIds.includes(id));

  await loose(db.vendorProduct).updateMany({
    where: { id: { in: stamped.map((l) => l.id) } },
    data: { catalogSuspendedAt: null },
  }).catch((err: unknown) => {
    if (!isMissingPhase4Column(err)) throw err;
  });
  if (result.restoredListingIds.length > 0) {
    await loose(db.vendorProduct).updateMany({
      where: { id: { in: result.restoredListingIds } },
      data: { publishedAt: now },
    }).catch((err: unknown) => {
      if (!isMissingPhase4Column(err)) throw err;
    });
  }
  return result;
}

/**
 * Stamp a publish decision: publishedAt = now, restore stamp
 * cleared (a fresh publish supersedes suspension intent). For the
 * admin publish transaction (coordinator call-site); safe no-op
 * pre-migration.
 */
export async function markListingPublished(
  vendorProductId: string,
  opts: { client?: VendorPublishClient; now?: Date } = {},
): Promise<void> {
  const db = asClient(opts.client);
  await loose(db.vendorProduct).update({
    where: { id: vendorProductId },
    data: { publishedAt: opts.now ?? new Date(), catalogSuspendedAt: null },
    select: { id: true },
  }).catch((err: unknown) => {
    if (!isMissingPhase4Column(err)) throw err;
  });
}

/** Clear restore intent without publishing (staff REJECTED /
 *  CHANGES_REQUESTED decision on a previously suspended listing). */
export async function clearListingRestoreIntent(
  vendorProductId: string,
  opts: { client?: VendorPublishClient } = {},
): Promise<void> {
  const db = asClient(opts.client);
  await loose(db.vendorProduct).update({
    where: { id: vendorProductId },
    data: { catalogSuspendedAt: null },
    select: { id: true },
  }).catch((err: unknown) => {
    if (!isMissingPhase4Column(err)) throw err;
  });
}

/* ------------------------------------------------------------------ */
/* 3. Listing <-> catalog sync                                         */
/* ------------------------------------------------------------------ */

export interface ListingStockPrice {
  stock: number;
  pricePoisha: number;
  compareAtPoisha: number | null;
  /** True when values came from the linked variant (sale truth). */
  derivedFromVariant: boolean;
}

/**
 * Effective stock/price for display: the linked variant wins (order
 * -create decrements variant stock; staff may reprice the variant),
 * the listing row is the fallback for free-standing listings.
 */
export function deriveListingStockPrice(
  listing: { stock?: number | null; pricePoisha: number; compareAtPoisha?: number | null },
  variant: { stock: number; pricePoisha: number; compareAtPoisha: number | null } | null | undefined,
): ListingStockPrice {
  if (!variant) {
    return {
      stock: listing.stock ?? 0,
      pricePoisha: listing.pricePoisha,
      compareAtPoisha: listing.compareAtPoisha ?? null,
      derivedFromVariant: false,
    };
  }
  return {
    stock: variant.stock,
    pricePoisha: variant.pricePoisha,
    compareAtPoisha: variant.compareAtPoisha,
    derivedFromVariant: true,
  };
}

export type ListingSyncOutcome =
  | { ok: true; synced: true; productStatus: string | null }
  | { ok: true; synced: false; reason: string }
  | { ok: false; reason: string };

async function loadListingForSync(db: VendorPublishClient, vendorProductId: string) {
  const rows = await loose(db.vendorProduct).findMany({
    where: { id: vendorProductId, deletedAt: null },
    select: {
      id: true, vendorId: true, productId: true, variantId: true,
      pricePoisha: true, compareAtPoisha: true, stock: true, approval: true,
      vendor: { select: { status: true, deletedAt: true } },
    },
  });
  return rows[0] ?? null;
}

/**
 * Portal edit / stock adjustment push: an APPROVED listing of an
 * ACTIVE vendor writes its price/compare-at/stock onto the linked
 * variant. Catalog Product.status is deliberately untouched — if
 * staff drafted the product, it stays drafted; only a publish
 * decision (or suspension restore) flips status. Call AFTER saving
 * the listing edit.
 */
export async function syncListingEditToCatalog(
  vendorProductId: string,
  opts: { client?: VendorPublishClient; now?: Date } = {},
): Promise<ListingSyncOutcome> {
  const db = asClient(opts.client);
  const listing = await loadListingForSync(db, vendorProductId);
  if (!listing) return { ok: false, reason: "Vendor product not found." };
  if (!listing.variantId) {
    return { ok: true, synced: false, reason: "Listing is not linked to a catalog variant yet (publish first)." };
  }
  if (listing.approval !== "APPROVED") {
    return { ok: true, synced: false, reason: `Listing is ${String(listing.approval)}; edits sync to catalog only once APPROVED.` };
  }
  const vendor = listing.vendor as { status: string; deletedAt: Date | null } | null;
  if (!vendor || vendor.deletedAt || vendor.status !== "ACTIVE") {
    return { ok: true, synced: false, reason: "Vendor is not ACTIVE; catalog sync held." };
  }
  await loose(db.productVariant).update({
    where: { id: listing.variantId as string },
    data: {
      pricePoisha: listing.pricePoisha as number,
      compareAtPoisha: (listing.compareAtPoisha as number | null) ?? null,
      stock: (listing.stock as number | null) ?? 0,
      isActive: true,
      deletedAt: null,
    },
    select: { id: true },
  });
  let productStatus: string | null = null;
  if (listing.productId) {
    const products = await loose(db.product).findMany({
      where: { id: listing.productId as string },
      select: { status: true, deletedAt: true },
    });
    productStatus = products[0] && !products[0].deletedAt
      ? (products[0].status as string) : null;
    if (productStatus === "ACTIVE") {
      await markListingPublished(vendorProductId, opts);
    }
  }
  return { ok: true, synced: true, productStatus };
}

/**
 * Catalog -> listing write-back: variant stock/price (post-sale
 * decrements, staff repricing) copied into the listing row so raw
 * column readers stop showing stale values. Display paths should
 * still prefer deriveListingStockPrice; this is the persistence
 * half for admin lists/exports that read the row directly.
 */
export async function syncListingFromCatalog(
  vendorProductId: string,
  opts: { client?: VendorPublishClient } = {},
): Promise<ListingSyncOutcome> {
  const db = asClient(opts.client);
  const listing = await loadListingForSync(db, vendorProductId);
  if (!listing) return { ok: false, reason: "Vendor product not found." };
  if (!listing.variantId) {
    return { ok: true, synced: false, reason: "Listing is not linked to a catalog variant." };
  }
  const variants = await loose(db.productVariant).findMany({
    where: { id: listing.variantId as string },
    select: { stock: true, pricePoisha: true, compareAtPoisha: true },
  });
  const variant = variants[0];
  if (!variant) return { ok: true, synced: false, reason: "Linked variant no longer exists." };
  await loose(db.vendorProduct).update({
    where: { id: vendorProductId },
    data: {
      stock: variant.stock as number,
      pricePoisha: variant.pricePoisha as number,
      compareAtPoisha: (variant.compareAtPoisha as number | null) ?? null,
    },
    select: { id: true },
  });
  return { ok: true, synced: true, productStatus: null };
}
