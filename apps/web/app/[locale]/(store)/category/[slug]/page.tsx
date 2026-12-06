/**
 * /category/[slug] — public category landing page (SEO wave,
 * 2026-12-06). Until now categories were reachable only as a /shop
 * filter, whose static shell cannot carry per-category SEO metadata;
 * this route gives each category a crawlable home: H1 + description
 * from the category's own fields, its SEO title/description (Admin →
 * Products → Categories) in the URL locale (SEO wave 2: the route
 * lives under app/[locale]), a self-referencing canonical with the
 * hreflang cluster, and an ItemList of its products.
 *
 * Visibility: only an ACTIVE, non-deleted category resolves —
 * anything else 404s, after following a recorded slug-rename
 * SeoRedirect (the category update route writes one on rename).
 * Rendering mirrors the blog: ISR + force-static, published slugs
 * pre-built, the rest on demand.
 */
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@advance-ecommerce/db";
import { listPublicProducts } from "@/catalog/server-read";
import { ThemedProductCard } from "@/themes/themed-product-card";
import { cmsStore } from "@/reports/cms";
import { FALLBACK_LOCALE, localePath, normalizeLocale, pick, type Locale } from "@/i18n/locale";
import { localeAlternates } from "@/seo/alternates";
import { buildItemListJsonLd, serializeJsonLd, siteBaseUrl } from "@/seo/json-ld";

/** The URL locale of this segment (the [locale] layout already
 *  404s unknown segments; the fallback only guards generateMetadata,
 *  which can run outside the layout's validation). */
function pageLocale(params: { locale: string }): Locale {
  return normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
}

export const revalidate = 300;
export const dynamic = "force-static";

interface CategoryRow {
  slug: string;
  nameBn: string;
  nameEn: string;
  seoTitleBn: string | null;
  seoTitleEn: string | null;
  seoDescriptionBn: string | null;
  seoDescriptionEn: string | null;
  imageUrl: string | null;
}

async function getActiveCategory(slug: string): Promise<CategoryRow | null> {
  try {
    const row = await prisma.category.findFirst({
      where: { slug, isActive: true, deletedAt: null },
      select: {
        slug: true,
        nameBn: true,
        nameEn: true,
        seoTitleBn: true,
        seoTitleEn: true,
        seoDescriptionBn: true,
        seoDescriptionEn: true,
        imageUrl: true,
      },
    });
    return row ?? null;
  } catch {
    return null;
  }
}

export async function generateStaticParams(): Promise<Array<{ slug: string }>> {
  try {
    const rows = await prisma.category.findMany({
      where: { isActive: true, deletedAt: null },
      select: { slug: true },
      orderBy: { sortOrder: "asc" },
      take: 500,
    });
    return rows.map((r) => ({ slug: r.slug }));
  } catch {
    return [];
  }
}

function localized(locale: Locale, bn: string | null, en: string | null): string | null {
  const primary = locale === "en" ? en : bn;
  const value = (primary ?? "").trim() || (bn ?? "").trim() || (en ?? "").trim();
  return value === "" ? null : value;
}

function categoryName(locale: Locale, row: CategoryRow): string {
  return locale === "en" ? row.nameEn || row.nameBn : row.nameBn;
}

export async function generateMetadata({
  params,
}: {
  params: { locale: string; slug: string };
}): Promise<Metadata> {
  const category = await getActiveCategory(params.slug);
  if (!category) return { title: "ক্যাটাগরি পাওয়া যায়নি" };
  // SEO wave 2: fields resolve in the URL locale; the canonical is
  // the prefixed URL with the full hreflang cluster.
  const locale = pageLocale(params);
  const name = categoryName(locale, category);
  const title = localized(locale, category.seoTitleBn, category.seoTitleEn) ?? name;
  const description =
    localized(locale, category.seoDescriptionBn, category.seoDescriptionEn) ?? undefined;
  return {
    title,
    ...(description ? { description } : {}),
    alternates: localeAlternates(locale, `/category/${params.slug}`),
    openGraph: {
      title,
      ...(description ? { description } : {}),
      type: "website",
      url: localePath(locale, `/category/${params.slug}`),
      ...(category.imageUrl ? { images: [{ url: category.imageUrl, alt: name }] } : {}),
    },
  };
}

export default async function CategoryPage({
  params,
}: {
  params: { locale: string; slug: string };
}) {
  const locale = pageLocale(params);
  const category = await getActiveCategory(params.slug);
  if (!category) {
    // Renamed category? Follow the recorded redirect (path-keyed row
    // from the update route; the bare-slug CMS shape is checked too
    // for parity with the blog pattern). SEO wave 2: recorded targets
    // are unprefixed paths; the redirect keeps THIS page's locale
    // prefix so the visitor stays in-language.
    const pathTarget = await cmsStore
      .resolvePathRedirect(`/category/${params.slug}`)
      .catch(() => null);
    if (pathTarget && pathTarget !== `/category/${params.slug}`)
      redirect(localePath(locale, pathTarget));
    const slugTarget = await cmsStore.resolveRedirect(params.slug).catch(() => null);
    if (slugTarget && slugTarget !== params.slug) {
      const targetCategory = await getActiveCategory(slugTarget);
      if (targetCategory) redirect(localePath(locale, `/category/${slugTarget}`));
    }
    notFound();
  }
  const name = categoryName(locale, category);
  const description = localized(locale, category.seoDescriptionBn, category.seoDescriptionEn);
  const { products } = await listPublicProducts({
    categorySlug: params.slug,
    page: 1,
    pageSize: 24,
  });

  const baseUrl = siteBaseUrl();
  const itemListJsonLd = {
    "@context": "https://schema.org",
    ...buildItemListJsonLd(
      products.map((p) => ({
        name: pick(locale, p.title),
        url: `${baseUrl}${localePath(locale, `/product/${p.slug}`)}`,
      })),
    ),
  };

  return (
    <main className="mx-auto min-w-0 max-w-[1440px] px-4 py-6 sm:px-6 lg:py-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(itemListJsonLd) }}
      />
      <h1 className="break-words font-display text-h1 text-text-main [overflow-wrap:anywhere]">
        {name}
      </h1>
      {description ? (
        <p className="mt-2 max-w-3xl whitespace-pre-line text-sm leading-7 text-text-muted">
          {description}
        </p>
      ) : null}
      {products.length > 0 ? (
        <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4 xl:gap-5">
          {products.map((p) => (
            <ThemedProductCard key={p.id} product={p} />
          ))}
        </div>
      ) : (
        <p className="mt-6 rounded-2xl border border-dashed border-border bg-card px-6 py-12 text-center text-sm text-text-muted">
          {locale === "en"
            ? "No products are available in this category yet."
            : "এই ক্যাটাগরিতে এখনো কোনো পণ্য নেই।"}
        </p>
      )}
    </main>
  );
}
