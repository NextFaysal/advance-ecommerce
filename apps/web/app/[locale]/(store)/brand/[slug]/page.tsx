/**
 * /brand/[slug] — public brand landing page (brand experience
 * wave, 2026-12-09). Until now brands were reachable only as a
 * /shop filter; this route gives each Brand entity a crawlable
 * home, mirroring the /category/[slug] landing (SEO wave): hero
 * from the brand's own recorded fields (logo, name, description —
 * Admin → Brands), a self-referencing canonical with the hreflang
 * cluster, Brand + ItemList JSON-LD, and the brand's products in
 * the standard themed card grid.
 *
 * Visibility: only a non-deleted brand with ≥1 live product
 * resolves (the exact gate listPublicBrands applies) — anything
 * else is a real 404. Unlike categories, brand renames record no
 * SeoRedirect (the taxonomy admin writes none for brands), so
 * there is no redirect-following here. Rendering mirrors the
 * category landing: ISR + force-static, published slugs
 * pre-built, the rest on demand. No loading.tsx in this segment
 * (the PDP soft-404 lesson).
 */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@advance-ecommerce/db";
import { listPublicProducts } from "@/catalog/server-read";
import { ThemedProductCard } from "@/themes/themed-product-card";
import { BrandMark } from "@/themes/brand-mark";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { DigitText } from "@/components/ui/numerals";
import {
  FALLBACK_LOCALE,
  interpolate,
  localePath,
  normalizeLocale,
  pick,
  type Locale,
} from "@/i18n/locale";
import { localeAlternates } from "@/seo/alternates";
import { buildItemListJsonLd, serializeJsonLd, siteBaseUrl } from "@/seo/json-ld";

/** Page chrome copy per locale (stores-page pattern). The brand's
 *  own name/description are merchant data and render verbatim in
 *  both locales — they are NOT in this table. */
const STRINGS = {
  bn: {
    notFoundTitle: "ব্র্যান্ড পাওয়া যায়নি",
    metaDescriptionFallback: "{name} ব্র্যান্ডের সব পণ্য একসাথে দেখুন।",
    home: "হোম",
    brands: "ব্র্যান্ড",
    productCount: "{count}টি পণ্য",
    empty: "এই ব্র্যান্ডের কোনো পণ্য এখন পাওয়া যাচ্ছে না।",
  },
  en: {
    notFoundTitle: "Brand not found",
    metaDescriptionFallback: "Shop all products from {name} in one place.",
    home: "Home",
    brands: "Brands",
    productCount: "{count} products",
    empty: "No products from this brand are available right now.",
  },
} satisfies Record<Locale, Record<string, string>>;

/** The URL locale of this segment (the [locale] layout already
 *  404s unknown segments; the fallback only guards generateMetadata,
 *  which can run outside the layout's validation). */
function pageLocale(params: { locale: string }): Locale {
  return normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
}

export const revalidate = 300;
export const dynamic = "force-static";

interface BrandRow {
  name: string;
  slug: string;
  logoUrl: string | null;
  description: string | null;
  productCount: number;
}

/** The live-product gate, identical to listPublicBrands (F4):
 *  ACTIVE, non-deleted, publishAt null-or-past. */
function liveProduct() {
  return {
    deletedAt: null,
    status: "ACTIVE" as const,
    OR: [{ publishAt: null }, { publishAt: { lte: new Date() } }],
  };
}

async function getLiveBrand(slug: string): Promise<BrandRow | null> {
  try {
    const row = await prisma.brand.findFirst({
      where: { slug, deletedAt: null, products: { some: liveProduct() } },
      select: {
        name: true,
        slug: true,
        logoUrl: true,
        description: true,
        _count: { select: { products: { where: liveProduct() } } },
      },
    });
    if (!row || row._count.products === 0) return null;
    return {
      name: row.name,
      slug: row.slug,
      logoUrl: row.logoUrl,
      description: row.description,
      productCount: row._count.products,
    };
  } catch {
    return null;
  }
}

export async function generateStaticParams(): Promise<Array<{ slug: string }>> {
  try {
    const rows = await prisma.brand.findMany({
      where: { deletedAt: null, products: { some: liveProduct() } },
      select: { slug: true },
      orderBy: { name: "asc" },
      take: 500,
    });
    return rows.map((r) => ({ slug: r.slug }));
  } catch {
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: { locale: string; slug: string };
}): Promise<Metadata> {
  const brand = await getLiveBrand(params.slug);
  if (!brand) return { title: pick(pageLocale(params), STRINGS).notFoundTitle };
  const locale = pageLocale(params);
  const s = pick(locale, STRINGS);
  const title = brand.name;
  const description =
    (brand.description ?? "").trim() ||
    interpolate(s.metaDescriptionFallback, { name: brand.name });
  return {
    title,
    description,
    alternates: localeAlternates(locale, `/brand/${params.slug}`),
    openGraph: {
      title,
      description,
      type: "website",
      url: localePath(locale, `/brand/${params.slug}`),
      ...(brand.logoUrl ? { images: [{ url: brand.logoUrl, alt: brand.name }] } : {}),
    },
  };
}

export default async function BrandPage({
  params,
}: {
  params: { locale: string; slug: string };
}) {
  const locale = pageLocale(params);
  const s = pick(locale, STRINGS);
  const brand = await getLiveBrand(params.slug);
  if (!brand) notFound();
  const { products } = await listPublicProducts({
    brandName: brand.name,
    page: 1,
    pageSize: 24,
  });

  const baseUrl = siteBaseUrl();
  const brandJsonLd = {
    "@context": "https://schema.org",
    "@type": "Brand",
    name: brand.name,
    url: `${baseUrl}${localePath(locale, `/brand/${brand.slug}`)}`,
    ...(brand.logoUrl ? { logo: brand.logoUrl } : {}),
    ...((brand.description ?? "").trim()
      ? { description: (brand.description ?? "").trim() }
      : {}),
  };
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
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(brandJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(itemListJsonLd) }}
      />
      <Breadcrumbs
        items={[
          { label: s.home, href: localePath(locale, "/") },
          { label: s.brands, href: localePath(locale, "/brands") },
          { label: brand.name },
        ]}
      />
      <div className="mt-5 flex flex-wrap items-center gap-4 sm:gap-5">
        <BrandMark
          name={brand.name}
          logoUrl={brand.logoUrl}
          className="h-20 w-20 rounded-2xl text-2xl sm:h-24 sm:w-24 sm:text-3xl"
          imgClassName="p-2"
        />
        <div className="min-w-0">
          <h1 className="break-words font-display text-h1 text-text-main [overflow-wrap:anywhere]">
            {brand.name}
          </h1>
          <p className="mt-1 text-sm font-medium text-text-muted">
            <DigitText text={interpolate(s.productCount, { count: brand.productCount })} />
          </p>
        </div>
      </div>
      {(brand.description ?? "").trim() ? (
        <p className="mt-4 max-w-3xl whitespace-pre-line text-sm leading-7 text-text-muted">
          {(brand.description ?? "").trim()}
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
          {s.empty}
        </p>
      )}
    </main>
  );
}
