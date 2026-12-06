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
 */
import type { MetadataRoute } from "next";
import { prisma } from "@advance-ecommerce/db";
import { listAllPublishedPostRefs } from "@/cms/blog";
import { landingStore } from "@/landing/store";
import { listPublishedKbArticlesSafe } from "@/support/docs";

export const dynamic = "force-dynamic";

const STATIC_ROUTES: { path: string; priority: number }[] = [
  { path: "/", priority: 1 },
  { path: "/shop", priority: 0.9 },
  { path: "/blog", priority: 0.8 },
  { path: "/faq", priority: 0.5 },
  { path: "/contact", priority: 0.5 },
  { path: "/about", priority: 0.4 },
  { path: "/shipping-policy", priority: 0.3 },
  { path: "/refund-policy", priority: 0.3 },
  { path: "/privacy", priority: 0.2 },
  { path: "/terms", priority: 0.2 },
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const entries: MetadataRoute.Sitemap = STATIC_ROUTES.map(({ path, priority }) => ({
    url: `${baseUrl}${path}`,
    priority,
  }));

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
      entries.push({
        url: `${baseUrl}/product/${product.slug}`,
        lastModified: product.updatedAt,
        priority: 0.7,
      });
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
      entries.push({
        url: `${baseUrl}/category/${category.slug}`,
        lastModified: category.updatedAt,
        priority: 0.8,
      });
    }
  } catch {
    // DB not ready — categories simply omit, like products above.
  }

  try {
    const pages = await prisma.cmsPage.findMany({
      where: { status: "PUBLISHED", deletedAt: null },
      select: { slug: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
    });
    for (const page of pages) {
      entries.push({
        url: `${baseUrl}/pages/${page.slug}`,
        lastModified: page.updatedAt,
        priority: 0.5,
      });
    }
  } catch {
    // DB not ready — CMS pages omit.
  }

  const posts = await listAllPublishedPostRefs();
  for (const post of posts) {
    entries.push({
      url: `${baseUrl}/blog/${post.slug}`,
      lastModified: new Date(post.updatedAt),
      priority: 0.6,
    });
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
    const articles = await listPublishedKbArticlesSafe();
    for (const article of articles) {
      entries.push({ url: `${baseUrl}/kb/${article.slug}`, priority: 0.4 });
    }
  } catch {
    // KB doc unavailable — omit.
  }

  return entries;
}
