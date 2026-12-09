/**
 * Public brands list (Wave 14-2, doc 16 §P6).
 *
 * Backs GET /api/v1/public/brands and the /shop sidebar. Until now the
 * shop derived its brand facet from the CURRENT RESULT SET (so brands
 * vanished as soon as a filter excluded their products, and a brand
 * whose products were all filtered out could never be discovered).
 * This read is independent of any result set: every live brand that
 * has at least one ACTIVE, non-deleted product, with that count.
 *
 * Talks to Prisma directly (like category-tree.ts / taxonomy-admin.ts)
 * because the catalog repository contract has no brand-list method.
 * DB failures propagate — the route turns them into the standard
 * error shape and the shop page degrades to hiding the facet.
 */
import { prisma } from "@advance-ecommerce/db";

export interface PublicBrand {
  name: string;
  slug: string;
  /** Brand logo as recorded in Admin → Brands; null renders a
   *  monogram tile on storefront surfaces (never a drawn logo). */
  logoUrl: string | null;
  /** Merchant-written brand description (Admin → Brands); null when
   *  the merchant has not written one. */
  description: string | null;
  productCount: number;
}

export async function listPublicBrands(): Promise<PublicBrand[]> {
  // F4 (2026-12-07): the LIVE gate, identical to the product lists'
  // liveOnly predicate (buildListWhere in service.ts): a product
  // counts only when it is ACTIVE, non-deleted AND already
  // published (publishAt null or in the past). The old predicate
  // skipped publishAt, so a brand whose products were all scheduled
  // for the future leaked into the public facet with a count the
  // shop could never list.
  const liveProduct = () => ({
    deletedAt: null,
    status: "ACTIVE" as const,
    OR: [{ publishAt: null }, { publishAt: { lte: new Date() } }],
  });
  const rows = await prisma.brand.findMany({
    where: {
      deletedAt: null,
      products: { some: liveProduct() },
    },
    select: {
      name: true,
      slug: true,
      logoUrl: true,
      description: true,
      _count: {
        select: { products: { where: liveProduct() } },
      },
    },
    orderBy: [{ name: "asc" }],
  });
  return rows
    .map((r) => ({
      name: r.name,
      slug: r.slug,
      logoUrl: r.logoUrl,
      description: r.description,
      productCount: r._count.products,
    }))
    .filter((b) => b.productCount > 0);
}
