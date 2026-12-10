/**
 * Public vendor presence (Phase 4) — server-only read/gate layer for
 * the storefront vendor surfaces: the "Sell on <store>" application
 * page (/sell), the public vendor shop (/vendor-shop/[slug]), and
 * the PDP / product-card "Sold by" attribution.
 *
 * FLAG POLICY (src/vendors/policy.ts): `module.multi_vendor` is the
 * marketplace switch, `module.vendor_portal` is portal access only.
 *  - Application page/API: EITHER flag ON (a portal-only install may
 *    onboard vendors; approval itself is admin-side multi_vendor).
 *  - Public shop + sold-by attribution: multi_vendor ON only — these
 *    are marketplace catalogue surfaces.
 * Both OFF = every surface here 404s / renders nothing, zero change
 * to the storefront.
 *
 * PRIVACY: public projections never carry phone, email, addressLine,
 * payout details, commission, or KYC state. District/division (the
 * shop's public locality) are the most specific location fields.
 */
import { prisma } from "@advance-ecommerce/db";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { isFeatureEnabled } from "@/lib/feature-flags";

export async function vendorSellEnabled(): Promise<boolean> {
  await ensureDbFeatureFlags();
  return (
    isFeatureEnabled("module.vendor_portal") ||
    isFeatureEnabled("module.multi_vendor")
  );
}

export async function vendorShopEnabled(): Promise<boolean> {
  await ensureDbFeatureFlags();
  return isFeatureEnabled("module.multi_vendor");
}

export interface PublicVendorShopProduct {
  productId: string;
  slug: string;
  titleBn: string;
  titleEn: string;
  imageUrl: string | null;
  pricePoisha: number | null;
  compareAtPoisha: number | null;
  priceOnRequest: boolean;
  inStock: boolean;
}

export interface PublicVendorShop {
  name: string;
  slug: string;
  logoUrl: string | null;
  descriptionBn: string | null;
  descriptionEn: string | null;
  district: string | null;
  division: string | null;
  /** ISO date the vendor was approved (fallback: row creation). */
  memberSince: string;
  products: PublicVendorShopProduct[];
}

export type PublicVendorShopResult =
  | { state: "active"; shop: PublicVendorShop }
  /** Suspended vendor: shop exists but is paused — no products. */
  | { state: "paused"; name: string; slug: string; logoUrl: string | null }
  | { state: "not_found" };

/** Live-product gate, identical to the brand landing: ACTIVE,
 *  non-deleted, publishAt null-or-past. */
function liveProductWhere() {
  return {
    deletedAt: null,
    status: "ACTIVE" as const,
    OR: [{ publishAt: null }, { publishAt: { lte: new Date() } }],
  };
}

export async function getPublicVendorShop(
  slug: string,
): Promise<PublicVendorShopResult> {
  if (!(await vendorShopEnabled())) return { state: "not_found" };
  const clean = slug.trim().toLowerCase();
  if (!clean) return { state: "not_found" };
  let vendor;
  try {
    vendor = await prisma.vendor.findFirst({
      where: { slug: clean, deletedAt: null },
      select: {
        id: true,
        name: true,
        slug: true,
        logoUrl: true,
        descriptionBn: true,
        descriptionEn: true,
        district: true,
        division: true,
        status: true,
        approvedAt: true,
        createdAt: true,
      },
    });
  } catch {
    return { state: "not_found" };
  }
  if (!vendor || !vendor.slug) return { state: "not_found" };
  if (vendor.status === "SUSPENDED") {
    return {
      state: "paused",
      name: vendor.name,
      slug: vendor.slug,
      logoUrl: vendor.logoUrl,
    };
  }
  // PENDING / REJECTED vendors have no public presence at all.
  if (vendor.status !== "ACTIVE") return { state: "not_found" };

  let products: PublicVendorShopProduct[] = [];
  try {
    const links = await prisma.vendorProduct.findMany({
      where: {
        vendorId: vendor.id,
        approval: "APPROVED",
        deletedAt: null,
        productId: { not: null },
        product: liveProductWhere(),
      },
      orderBy: { updatedAt: "desc" },
      take: 96,
      select: {
        product: {
          select: {
            id: true,
            slug: true,
            titleBn: true,
            titleEn: true,
            priceOnRequest: true,
            images: {
              orderBy: { sortOrder: "asc" },
              take: 1,
              select: { url: true },
            },
            variants: {
              where: { isActive: true, deletedAt: null },
              select: { pricePoisha: true, compareAtPoisha: true, stock: true },
            },
          },
        },
      },
    });
    const seen = new Set<string>();
    for (const link of links) {
      const p = link.product;
      if (!p || seen.has(p.id)) continue;
      seen.add(p.id);
      const prices = p.variants.map((v) => v.pricePoisha);
      const minPrice = prices.length > 0 ? Math.min(...prices) : null;
      const cheapest = p.variants.find((v) => v.pricePoisha === minPrice);
      products.push({
        productId: p.id,
        slug: p.slug,
        titleBn: p.titleBn,
        titleEn: p.titleEn,
        imageUrl: p.images[0]?.url ?? null,
        pricePoisha: p.priceOnRequest ? null : minPrice,
        compareAtPoisha:
          !p.priceOnRequest &&
          cheapest?.compareAtPoisha != null &&
          minPrice != null &&
          cheapest.compareAtPoisha > minPrice
            ? cheapest.compareAtPoisha
            : null,
        priceOnRequest: p.priceOnRequest,
        inStock: p.variants.some((v) => v.stock > 0),
      });
      if (products.length >= 48) break;
    }
  } catch {
    products = [];
  }

  return {
    state: "active",
    shop: {
      name: vendor.name,
      slug: vendor.slug,
      logoUrl: vendor.logoUrl,
      descriptionBn: vendor.descriptionBn,
      descriptionEn: vendor.descriptionEn,
      district: vendor.district,
      division: vendor.division,
      memberSince: (vendor.approvedAt ?? vendor.createdAt).toISOString(),
      products,
    },
  };
}

export interface SoldByVendor {
  name: string;
  slug: string;
  logoUrl: string | null;
}

/**
 * "Sold by" attribution for one catalog product: the ACTIVE vendor
 * whose APPROVED listing publishes it. Null when flags are off, the
 * product is house stock, or the vendor is not publicly active —
 * callers render nothing, exactly as before this phase.
 */
export async function getSoldByForProduct(
  productId: string,
): Promise<SoldByVendor | null> {
  if (!(await vendorShopEnabled())) return null;
  try {
    const link = await prisma.vendorProduct.findFirst({
      where: {
        productId,
        approval: "APPROVED",
        deletedAt: null,
        vendor: { status: "ACTIVE", deletedAt: null, slug: { not: null } },
      },
      orderBy: { updatedAt: "desc" },
      select: { vendor: { select: { name: true, slug: true, logoUrl: true } } },
    });
    if (!link?.vendor.slug) return null;
    return {
      name: link.vendor.name,
      slug: link.vendor.slug,
      logoUrl: link.vendor.logoUrl,
    };
  } catch {
    return null;
  }
}

/**
 * Batch "Sold by" for catalog lists (Phase 7): productId -> vendor
 * for every APPROVED listing of an ACTIVE vendor among `productIds`
 * (most recently updated listing wins, mirroring
 * getSoldByForProduct). ONE query for the whole page of cards.
 * Empty map when multi_vendor is OFF or on any failure — callers
 * attach nothing and payloads stay byte-identical.
 */
export async function getSoldByForProducts(
  productIds: readonly string[],
): Promise<Map<string, SoldByVendor>> {
  const map = new Map<string, SoldByVendor>();
  const unique = [...new Set(productIds)];
  if (unique.length === 0) return map;
  try {
    if (!(await vendorShopEnabled())) return map;
    const links = await prisma.vendorProduct.findMany({
      where: {
        productId: { in: unique },
        approval: "APPROVED",
        deletedAt: null,
        vendor: { status: "ACTIVE", deletedAt: null, slug: { not: null } },
      },
      orderBy: { updatedAt: "desc" },
      select: {
        productId: true,
        vendor: { select: { name: true, slug: true, logoUrl: true } },
      },
    });
    for (const link of links) {
      if (!link.productId || !link.vendor.slug || map.has(link.productId)) continue;
      map.set(link.productId, {
        name: link.vendor.name,
        slug: link.vendor.slug,
        logoUrl: link.vendor.logoUrl,
      });
    }
  } catch {
    return new Map();
  }
  return map;
}

/**
 * Attach `soldBy` to a catalog list page (Phase 7). Products with
 * no vendor attribution are returned WITHOUT the key (a stale
 * soldBy from an earlier cached read is stripped), so flag-OFF /
 * house-stock payloads carry no vendor field at all.
 */
export async function attachSoldByToProducts<
  T extends { id: string; soldBy?: SoldByVendor | null },
>(products: readonly T[]): Promise<T[]> {
  if (products.length === 0) return [...products];
  const byProductId = await getSoldByForProducts(products.map((p) => p.id));
  return products.map((product) => {
    const soldBy = byProductId.get(product.id);
    if (soldBy) return { ...product, soldBy };
    if (product.soldBy === undefined) return product;
    const { soldBy: _stale, ...rest } = product;
    return rest as T;
  });
}
