/**
 * Vendor portal API shared helpers (Phase 4 self-service).
 *
 * Gate policy (src/vendors/policy.ts, enforced here at every route):
 *  - portal access / reads / onboarding (profile, KYC): module.vendor_portal
 *  - money + product writes: BOTH module.vendor_portal AND module.multi_vendor
 * Session verification (portal-auth) re-checks vendor status +
 * sessionVersion on every request, so a SUSPENDED/REJECTED vendor's
 * old token is dead immediately, and reactivation never revives it.
 *
 * Errors are coded and bilingual: { error: { code, message (bn),
 * messageEn } } — clients render by their locale, never parse text.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import {
  isVendorPortalEnabled,
  isVendorPortalMoneyEnabled,
  VENDOR_SESSION_COOKIE,
  verifyVendorSessionToken,
} from "@/vendors/portal-auth";

export function vendorError(
  code: string,
  messageBn: string,
  messageEn: string,
  status: number,
  details?: unknown,
): NextResponse {
  return NextResponse.json(
    { error: { code, message: messageBn, messageEn, ...(details !== undefined ? { details } : {}) } },
    { status },
  );
}

export const ERR = {
  portalLocked: () =>
    vendorError("FEATURE_LOCKED", "ভেন্ডর পোর্টাল এই স্টোরে বন্ধ আছে।", "The vendor portal is locked for this install (module.vendor_portal is OFF).", 403),
  moneyLocked: () =>
    vendorError("FEATURE_LOCKED", "মার্কেটপ্লেস মডিউল বন্ধ থাকায় পণ্য/পে-আউট পরিবর্তন করা যাচ্ছে না।", "Marketplace is locked (module.multi_vendor is OFF): product and payout writes are disabled.", 403),
  unauthorized: () =>
    vendorError("UNAUTHORIZED", "আগে লগইন করুন।", "Please log in first.", 401),
  notFound: (bn = "পাওয়া যায়নি।", en = "Not found.") => vendorError("NOT_FOUND", bn, en, 404),
  invalid: (bn: string, en: string, details?: unknown) =>
    vendorError("VALIDATION_ERROR", bn, en, 400, details),
} as const;

export type VendorGateResult =
  | { ok: true; vendorId: string; vendor: VendorRow }
  | { ok: false; response: NextResponse };

export type VendorRow = NonNullable<Awaited<ReturnType<typeof prisma.vendor.findFirst>>>;

/**
 * Resolve the signed-in vendor or the error response to return.
 * `money: true` additionally requires module.multi_vendor (product /
 * payout writes). Suspended/rejected vendors fail session verify.
 */
export async function requireVendor(opts: { money?: boolean } = {}): Promise<VendorGateResult> {
  await ensureDbFeatureFlags().catch(() => {});
  if (!isVendorPortalEnabled()) return { ok: false, response: ERR.portalLocked() };
  if (opts.money && !isVendorPortalMoneyEnabled()) return { ok: false, response: ERR.moneyLocked() };
  const store = await cookies();
  const vendorId = await verifyVendorSessionToken(store.get(VENDOR_SESSION_COOKIE)?.value);
  if (!vendorId) return { ok: false, response: ERR.unauthorized() };
  const vendor = await prisma.vendor.findFirst({ where: { id: vendorId, deletedAt: null } });
  if (!vendor || (vendor.status !== "PENDING" && vendor.status !== "ACTIVE")) {
    return { ok: false, response: ERR.unauthorized() };
  }
  return { ok: true, vendorId, vendor };
}

/* ------------------------------------------------------------------ */
/* VendorProduct rich-field (de)serialization                          */
/*                                                                     */
/* Schema reality: VendorProduct has ONE productName column (no       */
/* nameBn/nameEn) and an `attributes` Json. Bilingual names live in   */
/* attributes { nameBn, nameEn }; productName mirrors nameBn (the     */
/* bn-first default the admin publish flow copies to titleBn/En).     */
/* Variants: schema supports ONE catalog variant per listing          */
/* (variantId) and publish creates exactly that — listings are        */
/* single-variant until the schema grows VendorProductVariant.        */
/* ------------------------------------------------------------------ */

export interface VendorProductAttrs {
  nameBn?: string;
  nameEn?: string;
  /** Vendor-chosen brand name (no column; catalog Brand find-or-created
   *  by this name at publish). Null/absent = no brand. */
  brandName?: string | null;
  [key: string]: unknown;
}

export function productAttrs(attributes: unknown): VendorProductAttrs {
  return attributes && typeof attributes === "object" && !Array.isArray(attributes)
    ? (attributes as VendorProductAttrs)
    : {};
}

export type VendorProductRow = NonNullable<
  Awaited<ReturnType<typeof prisma.vendorProduct.findFirst>>
>;

export interface VendorProductView {
  id: string;
  nameBn: string;
  nameEn: string;
  productName: string;
  sku: string;
  pricePoisha: number;
  compareAtPoisha: number | null;
  stock: number;
  weightGrams: number | null;
  descriptionBn: string | null;
  descriptionEn: string | null;
  categoryId: string | null;
  brandName: string | null;
  imageUrls: string[];
  approval: string;
  rejectionReason: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  /** Published = APPROVED and linked to a live (ACTIVE) catalog product. */
  published: boolean;
  catalogSlug: string | null;
  catalogUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export function serializeVendorProduct(
  row: VendorProductRow,
  catalog?: { slug: string; status: string; brandName?: string | null } | null,
): VendorProductView {
  const attrs = productAttrs(row.attributes);
  const published = row.approval === "APPROVED" && Boolean(row.productId) && catalog?.status === "ACTIVE";
  return {
    id: row.id,
    nameBn: attrs.nameBn ?? row.productName,
    nameEn: attrs.nameEn ?? row.productName,
    productName: row.productName,
    sku: row.sku,
    pricePoisha: row.pricePoisha,
    compareAtPoisha: row.compareAtPoisha,
    stock: row.stock,
    weightGrams: row.weightGrams,
    descriptionBn: row.descriptionBn,
    descriptionEn: row.descriptionEn,
    categoryId: row.categoryId,
    // Vendor's chosen brand wins; fall back to the published catalog
    // product's brand for listings created before brand selection.
    brandName:
      (typeof attrs.brandName === "string" && attrs.brandName.trim()
        ? attrs.brandName
        : null) ?? catalog?.brandName ?? null,
    imageUrls: row.imageUrls ?? [],
    approval: row.approval,
    rejectionReason: row.rejectionReason,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    published,
    catalogSlug: catalog?.slug ?? null,
    catalogUrl: published && catalog ? `/products/${catalog.slug}` : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Catalog slug/status for a batch of listings, one query. */
export async function catalogByProductId(
  rows: readonly VendorProductRow[],
): Promise<Map<string, { slug: string; status: string; brandName: string | null }>> {
  const ids = [...new Set(rows.map((r) => r.productId).filter((v): v is string => Boolean(v)))];
  const map = new Map<string, { slug: string; status: string; brandName: string | null }>();
  if (ids.length === 0) return map;
  const products = await prisma.product.findMany({
    where: { id: { in: ids } },
    select: { id: true, slug: true, status: true, brand: { select: { name: true } } },
  });
  for (const p of products) {
    map.set(p.id, { slug: p.slug, status: p.status, brandName: p.brand?.name ?? null });
  }
  return map;
}

export async function serializeVendorProducts(
  rows: readonly VendorProductRow[],
): Promise<VendorProductView[]> {
  const catalog = await catalogByProductId(rows);
  return rows.map((r) => serializeVendorProduct(r, r.productId ? catalog.get(r.productId) : null));
}

/**
 * SKU uniqueness: a vendor SKU must not collide with (a) another live
 * vendor listing (any vendor — publish would clash in the catalog),
 * or (b) an existing catalog variant that is not this listing's own.
 */
export async function skuConflict(
  sku: string,
  excludeListingId?: string,
  ownVariantId?: string | null,
): Promise<boolean> {
  const [listing, variant] = await Promise.all([
    prisma.vendorProduct.findFirst({
      where: {
        sku,
        deletedAt: null,
        ...(excludeListingId ? { id: { not: excludeListingId } } : {}),
      },
      select: { id: true },
    }),
    prisma.productVariant.findFirst({
      where: { sku, deletedAt: null },
      select: { id: true },
    }),
  ]);
  if (listing) return true;
  if (variant && variant.id !== ownVariantId) return true;
  return false;
}

export const SKU_CONFLICT = () =>
  vendorError(
    "SKU_CONFLICT",
    "এই SKU ইতিমধ্যে অন্য পণ্যে ব্যবহৃত হচ্ছে — অন্য SKU দিন।",
    "This SKU is already used by another product — choose a different SKU.",
    409,
  );
