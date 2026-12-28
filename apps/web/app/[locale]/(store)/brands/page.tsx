/**
 * /brands — the brand index (brand experience wave, 2026-12-09).
 * Every non-deleted Brand entity (including brands with no live
 * product yet — includeEmpty) in one crawlable A–Z directory: letter-grouped cards with
 * the brand's recorded logo (or the shared BrandMark monogram —
 * never a drawn logo), name and live product count, each linking
 * to its /brand/<slug> landing. Chrome copy follows the URL
 * locale via the STRINGS table (stores-page pattern); brand names
 * are merchant data and render verbatim in both locales.
 * Rendering mirrors the category landing: ISR + force-static.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { listPublicBrands, type PublicBrand } from "@/catalog/public-brands";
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

const STRINGS = {
  bn: {
    metaTitle: "সব ব্র্যান্ড",
    metaDescription: "আমাদের সব ব্র্যান্ড একসাথে — পছন্দের ব্র্যান্ড বেছে তার পণ্য দেখুন।",
    heading: "সব ব্র্যান্ড",
    intro: "যে ব্র্যান্ডগুলোর পণ্য আমাদের কাছে পাবেন — ব্র্যান্ডে চাপ দিলেই তার সব পণ্য এক পেজে।",
    home: "হোম",
    brands: "ব্র্যান্ড",
    productCount: "{count}টি পণ্য",
    emptyTitle: "এখনো কোনো ব্র্যান্ড নেই",
    emptyBody: "Admin-এ ব্র্যান্ড যোগ হলেই তালিকাটা এখানে আসবে। ততদিন সব পণ্য শপে দেখুন।",
    shopCta: "শপে যান",
  },
  en: {
    metaTitle: "All Brands",
    metaDescription: "Browse every brand we carry — pick a brand to see all of its products.",
    heading: "All Brands",
    intro: "Every brand whose products we carry — tap a brand to see all of its products on one page.",
    home: "Home",
    brands: "Brands",
    productCount: "{count} products",
    emptyTitle: "No brands yet",
    emptyBody: "The list will appear here as soon as brands are added in Admin. Until then, browse everything in the shop.",
    shopCta: "Go to shop",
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

/** A–Z grouping by the name's first letter (grapheme-safe);
 *  non-Latin initials group under their own character, and the
 *  "#" bucket (digits/symbols) sorts last. listPublicBrands
 *  already returns name-ascending rows, so groups inherit order. */
function groupByInitial(brands: PublicBrand[]): Array<{ letter: string; items: PublicBrand[] }> {
  const groups = new Map<string, PublicBrand[]>();
  for (const brand of brands) {
    const first = Array.from(brand.name.trim())[0] ?? "#";
    const letter = /[a-zA-Z]/.test(first) ? first.toUpperCase() : /[0-9]/.test(first) ? "#" : first;
    const list = groups.get(letter);
    if (list) list.push(brand);
    else groups.set(letter, [brand]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)))
    .map(([letter, items]) => ({ letter, items }));
}

export async function generateMetadata({
  params,
}: {
  params: { locale: string };
}): Promise<Metadata> {
  const locale = pageLocale(params);
  const s = pick(locale, STRINGS);
  return {
    title: s.metaTitle,
    description: s.metaDescription,
    alternates: localeAlternates(locale, "/brands"),
    openGraph: {
      title: s.metaTitle,
      description: s.metaDescription,
      type: "website",
      url: localePath(locale, "/brands"),
    },
  };
}

export default async function BrandsIndexPage({
  params,
}: {
  params: { locale: string };
}) {
  const locale = pageLocale(params);
  const s = pick(locale, STRINGS);
  const brands = await listPublicBrands({ includeEmpty: true }).catch((): PublicBrand[] => []);
  const groups = groupByInitial(brands);

  const baseUrl = siteBaseUrl();
  const itemListJsonLd = {
    "@context": "https://schema.org",
    ...buildItemListJsonLd(
      brands.map((b) => ({
        name: b.name,
        url: `${baseUrl}${localePath(locale, `/brand/${b.slug}`)}`,
      })),
    ),
  };

  return (
    <main className="mx-auto min-w-0 max-w-[1440px] px-4 py-6 sm:px-6 lg:py-8">
      {brands.length > 0 ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(itemListJsonLd) }}
        />
      ) : null}
      <Breadcrumbs
        items={[
          { label: s.home, href: localePath(locale, "/") },
          { label: s.brands },
        ]}
      />
      <h1 className="mt-5 break-words font-display text-h1 text-text-main [overflow-wrap:anywhere]">
        {s.heading}
      </h1>
      <p className="mt-2 max-w-3xl text-sm leading-7 text-text-muted">{s.intro}</p>
      {brands.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-border bg-card px-6 py-12 text-center">
          <p className="font-display text-lg font-bold text-text-main">{s.emptyTitle}</p>
          <p className="mx-auto mt-2 max-w-md text-sm leading-7 text-text-muted">{s.emptyBody}</p>
          <Link
            href="/shop"
            className="mt-5 inline-flex min-h-[44px] items-center rounded-full bg-primary px-6 text-sm font-bold text-white transition hover:opacity-90"
          >
            {s.shopCta}
          </Link>
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.letter} className="mt-10" aria-label={group.letter}>
            <h2 className="font-display text-lg font-extrabold text-text-main">{group.letter}</h2>
            <span aria-hidden="true" className="mt-1.5 block h-[3px] w-10 rounded-full bg-primary" />
            <div className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
              {group.items.map((brand) => (
                <Link
                  key={brand.slug}
                  href={localePath(locale, `/brand/${brand.slug}`)}
                  className="flex min-h-[76px] items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 shadow-card transition duration-200 hover:shadow-lift"
                >
                  <BrandMark
                    name={brand.name}
                    logoUrl={brand.logoUrl}
                    className="h-12 w-12 rounded-xl text-base"
                  />
                  <span className="min-w-0">
                    <span className="line-clamp-2 break-words text-sm font-extrabold leading-snug text-text-main [overflow-wrap:anywhere]">
                      {brand.name}
                    </span>
                    <span className="mt-0.5 block text-xs font-medium text-text-muted">
                      <DigitText
                        text={interpolate(s.productCount, { count: brand.productCount })}
                      />
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        ))
      )}
    </main>
  );
}
