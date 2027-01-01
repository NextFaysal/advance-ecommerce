/**
 * /sitemap.xml — created with ADV-17 (the app had no sitemap before):
 * core storefront routes + every ACTIVE product + every PUBLISHED
 * blog post (src/cms/blog.ts visibility contract). DB sections
 * degrade to the static routes when the DB is not ready.
 *
 * SEO wave (2026-12-06): /search and /track left the static list
 * (noindex / per-visitor surfaces — robots.ts disallows /track too);
 * the product query now mirrors the PDP live gate EXACTLY (ACTIVE +
 * not deleted + publishAt null-or-past, the repository's liveOnly
 * predicate) so scheduled products are not advertised before they
 * exist; and the map gained category landings (/category/<slug>),
 * published landing pages (/lp/<slug>, schedule window honoured),
 * KB articles (/kb/<slug>) and published CMS pages (/pages/<slug>).
 *
 * SEO wave 2 (2026-12-06): the indexable "v1" surfaces (home, blog,
 * FAQ, stores, products, categories, CMS pages, blog posts) are
 * listed as their /bn + /en URLs — each entry carrying the full
 * hreflang cluster (bn, en, x-default = the unprefixed URL, which
 * the middleware rewrites to the store default's version). The
 * unprefixed standalone entries for those surfaces are gone (the
 * cluster's x-default covers them); non-v1 routes (/shop, /lp, /kb,
 * policy pages…) keep their single unprefixed entries, unchanged.
 *
 * Brand experience wave (2026-12-09): the map gained the /brands
 * index and the brand landings (/brand/<slug>, live-gated exactly
 * like the brand page itself).
 */
import type { MetadataRoute } from "next";
import { prisma } from "@advance-ecommerce/db";
import { listAllPublishedPostRefs } from "@/cms/blog";
import { landingStore } from "@/landing/store";
import { listPublishedKbArticlesSafe } from "@/support/docs";
import { localePath, type Locale } from "@/i18n/locale";
import { vendorShopEnabled } from "@/vendors/public-presence";

export const dynamic = "force-dynamic";

/** Indexable surfaces that live under the [locale] segment. */
const V1_STATIC_ROUTES: { path: string; priority: number }[] = [
  { path: "/", priority: 1 },
  { path: "/blog", priority: 0.8 },
  { path: "/brands", priority: 0.6 },
  { path: "/faq", priority: 0.5 },
  { path: "/stores", priority: 0.5 },
  { path: "/developers", priority: 0.4 },
  // Shop joined the v1 surfaces 2026-12-19 (/bn/shop + /en/shop).
  { path: "/shop", priority: 0.9 },
];

/** Single-URL surfaces (no locale prefix) — listed exactly as before. */
const STATIC_ROUTES: { path: string; priority: number }[] = [
  { path: "/contact", priority: 0.5 },
  { path: "/about", priority: 0.4 },
  { path: "/shipping-policy", priority: 0.3 },
  { path: "/refund-policy", priority: 0.3 },
  { path: "/privacy", priority: 0.2 },
  { path: "/terms", priority: 0.2 },
];

const LOCALES: readonly Locale[] = ["bn", "en"];

/** The /bn + /en sitemap entries for one v1 path, each declaring the
 *  full hreflang cluster (x-default = the unprefixed URL). */
function localizedEntries(
  baseUrl: string,
  path: string,
  extra: { priority: number; lastModified?: Date },
): MetadataRoute.Sitemap {
  const languages: Record<string, string> = {
    bn: `${baseUrl}${localePath("bn", path)}`,
    en: `${baseUrl}${localePath("en", path)}`,
    "x-default": `${baseUrl}${path}`,
  };
  return LOCALES.map((locale) => ({
    url: `${baseUrl}${localePath(locale, path)}`,
    ...(extra.lastModified ? { lastModified: extra.lastModified } : {}),
    priority: extra.priority,
    alternates: { languages },
  }));
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const entries: MetadataRoute.Sitemap = [
    ...V1_STATIC_ROUTES.flatMap(({ path, priority }) =>
      localizedEntries(baseUrl, path, { priority }),
    ),
    ...STATIC_ROUTES.map(({ path, priority }) => ({
      url: `${baseUrl}${path}`,
      priority,
    })),
  ];

  try {
    const now = new Date();
    const products = await prisma.product.findMany({
      // The PDP live gate, mirrored exactly (buildListWhere's
      // liveOnly predicate in src/catalog/service.ts).
      where: {
        status: "ACTIVE",
        deletedAt: null,
        OR: [{ publishAt: null }, { publishAt: { lte: now } }],
      },
      select: { slug: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
    });
    for (const product of products) {
      entries.push(
        ...localizedEntries(baseUrl, `/product/${product.slug}`, {
          lastModified: product.updatedAt,
          priority: 0.7,
        }),
      );
    }
  } catch {
    // DB not ready — static routes only, same honest-degrade pattern
    // as the catalog server reads.
  }

  try {
    const categories = await prisma.category.findMany({
      where: { isActive: true, deletedAt: null },
      select: { slug: true, updatedAt: true },
      orderBy: { sortOrder: "asc" },
    });
    for (const category of categories) {
      entries.push(
        ...localizedEntries(baseUrl, `/category/${category.slug}`, {
          lastModified: category.updatedAt,
          priority: 0.8,
        }),
      );
    }
  } catch {
    // DB not ready — categories simply omit, like products above.
  }

  try {
    // Brand landings (brand experience wave, 2026-12-09): the page
    // resolves any non-deleted brand, but the map advertises only
    // brands with ≥1 ACTIVE, non-deleted, already-published
    // product (gated default) — no empty landings in the sitemap.
    const now = new Date();
    const brands = await prisma.brand.findMany({
      where: {
        deletedAt: null,
        products: {
          some: {
            deletedAt: null,
            status: "ACTIVE",
            OR: [{ publishAt: null }, { publishAt: { lte: now } }],
          },
        },
      },
      select: { slug: true, updatedAt: true },
      orderBy: { name: "asc" },
    });
    for (const brand of brands) {
      entries.push(
        ...localizedEntries(baseUrl, `/brand/${brand.slug}`, {
          lastModified: brand.updatedAt,
          priority: 0.7,
        }),
      );
    }
  } catch {
    // DB not ready — brands simply omit, like categories above.
  }

  try {
    const pages = await prisma.cmsPage.findMany({
      where: { status: "PUBLISHED", deletedAt: null },
      select: { slug: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
    });
    for (const page of pages) {
      entries.push(
        ...localizedEntries(baseUrl, `/pages/${page.slug}`, {
          lastModified: page.updatedAt,
          priority: 0.5,
        }),
      );
    }
  } catch {
    // DB not ready — CMS pages omit.
  }

  const posts = await listAllPublishedPostRefs();
  for (const post of posts) {
    entries.push(
      ...localizedEntries(baseUrl, `/blog/${post.slug}`, {
        lastModified: new Date(post.updatedAt),
        priority: 0.6,
      }),
    );
  }

  try {
    // Landing pages: PUBLISHED + inside the schedule window — the
    // same lazy evaluation getPublishedBySlug performs.
    const now = Date.now();
    const landingPages = await landingStore.list();
    for (const page of landingPages) {
      if (page.status !== "PUBLISHED") continue;
      if (page.schedule) {
        if (page.schedule.publishAt && Date.parse(page.schedule.publishAt) > now) continue;
        if (page.schedule.expiresAt && Date.parse(page.schedule.expiresAt) <= now) continue;
      }
      entries.push({
        url: `${baseUrl}/lp/${page.slug}`,
        lastModified: new Date(page.updatedAt),
        priority: 0.6,
      });
    }
  } catch {
    // Landing store unavailable — omit, never fail the whole map.
  }

  try {
    // Vendor shops (Phase 7): only when module.multi_vendor is ON,
    // and only ACTIVE vendors with a slug — exactly the set
    // /vendor-shop/[slug] resolves with indexable metadata
    // (SUSPENDED renders noindex, PENDING/REJECTED 404). The shop
    // route is unprefixed (not a [locale] v1 surface), so one entry
    // each, like /lp and /kb. Flag OFF = zero entries, zero change.
    if (await vendorShopEnabled()) {
      const vendors = await prisma.vendor.findMany({
        where: { status: "ACTIVE", deletedAt: null, slug: { not: null } },
        select: { slug: true, updatedAt: true },
        orderBy: { name: "asc" },
      });
      for (const vendor of vendors) {
        if (!vendor.slug) continue;
        entries.push({
          url: `${baseUrl}/vendor-shop/${vendor.slug}`,
          lastModified: vendor.updatedAt,
          priority: 0.6,
        });
      }
    }
  } catch {
    // DB/flag read unavailable — vendor shops omit, never fail the map.
  }

  try {
    const articles = await listPublishedKbArticlesSafe();
    for (const article of articles) {
      entries.push({ url: `${baseUrl}/kb/${article.slug}`, priority: 0.4 });
    }
  } catch {
    // KB doc unavailable — omit.
  }

  return entries;
}
