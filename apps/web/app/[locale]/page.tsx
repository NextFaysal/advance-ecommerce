import type { Metadata } from "next";
import { listActiveBundleProducts, listActivePublicProducts, listCategories, listTopSellingPublicProducts } from "@/catalog/server-read";
import { listPublicBrands } from "@/catalog/public-brands";
import { CountUp } from "@/components/ui/count-up";
import { getActiveHeroSlides, getStorefrontSiteContent } from "@/cms/site-content";
import { marketingMechanicsEnabled } from "@/marketing/docs";
import { getRunningHeroExperiment } from "@/marketing/experiments";
import { listHomepageReviews } from "@/reviews/store";
import { getThemeSlots, AURORA_SLOTS } from "@/themes/slot-registry";
import { resolveStorefrontThemeFromStore } from "@/themes/resolution-server";
import { ThemeBoundary } from "@/themes/theme-boundary";
import type { HomeSectionsProps } from "@/themes/slots";
import { FALLBACK_LOCALE, localePath, normalizeLocale, pick, type Locale } from "@/i18n/locale";
import { getStoreSeoDefaults } from "@/seo/store";
import { localeAlternates } from "@/seo/alternates";
import { buildHomeJsonLd, serializeJsonLd } from "@/seo/json-ld";
import { displayStoreName, socialLinkUrls } from "@/identity/types";
import { STORE_STRINGS } from "../(store)/store-strings";

// NOTE on location: the home lives under the [locale] segment
// (SEO wave 2) as app/[locale]/page.tsx, rendering /bn and /en; the
// middleware rewrites the unprefixed "/" to the store default's
// segment. The sibling (store) group under this segment holds the
// other indexable surfaces; shop/cart/search stay unprefixed under
// app/(store)/. This file is the Step 11 home skeleton.
// Data: real catalog DB via src/catalog/server-read (ACTIVE products +
// live categories). An empty DB renders honest empty states — no mock data.
// Design refresh (Direction A — Premium): editorial hero, trust row,
// tinted category tiles, flash-sale + featured rails, inverse "why us"
// band, testimonials, newsletter. Sections with no data hide themselves
// entirely — the homepage never shows a bare empty box.
// Wave 46: statically rendered with ISR (revalidate 180s since the
// 2026-12-06 perf wave; was 60s) — the two
// per-visitor personalisations that forced force-dynamic moved
// client-side: the hero A/B variant (HeroExperiment component +
// /api/v1/public/experiments/hero) and the spin wheel's signed-in
// state (SpinWheelWidget resolves /account/me on mount).
// Wave S3a (doc 25): the section composition itself is now the active
// theme package's HomeSections slot (Aurora's lives in
// src/themes/aurora/home-sections.tsx, moved verbatim from this
// file). This page keeps ALL data fetching and passes the loaded
// objects to the slot unchanged; theme resolution reads only
// store-global catalog data (no request APIs), so the ISR behaviour
// above is unchanged.
export const revalidate = 180;
export const dynamic = "force-static";

/** The URL locale of this segment (the [locale] layout already
 *  404s unknown segments; the fallback only guards generateMetadata,
 *  which can run outside the layout's validation). */
function pageLocale(params: { locale: string }): Locale {
  return normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
}

// SEO wave 2: metadata + the hero stat labels follow the URL locale
// (the /bn or /en segment this render belongs to) — ISR-safe, since
// the locale is a route param, not a cookie/header. The unprefixed
// home URL is rewritten by middleware to the store default's segment,
// so it keeps rendering the store default exactly as doc 30 requires.
export async function generateMetadata({
  params,
}: {
  params: { locale: string };
}): Promise<Metadata> {
  const locale = pageLocale(params);
  const s = pick(locale, STORE_STRINGS);
  // SEO wave (2026-12-06): the OG title is the STORE's name (never
  // the platform's), the OG image falls back seo.default_og_image →
  // first hero slide image → store logo, and the page self-canonicals
  // to its prefixed URL with the full hreflang cluster (SEO wave 2).
  const seo = await getStoreSeoDefaults(locale);
  const heroSlides = await getActiveHeroSlides().catch(() => []);
  const ogImage =
    seo.defaultOgImage || heroSlides.find((slide) => slide.imageUrl)?.imageUrl || seo.logoUrl;
  return {
    // Home title is the store's own name (absolute — the root
    // template would otherwise append it to itself), with the
    // generic strapline only as the unset-name fallback tail.
    title: {
      absolute: seo.storeName
        ? displayStoreName(seo.storeName, locale)
        : `${displayStoreName(seo.storeName, locale)} — ${s.homeMetaTitle}`,
    },
    // Explicit SEO description wins, then the store tagline, then
    // the built-in generic copy (identity core slice).
    description: seo.defaultDescription || seo.tagline || s.homeMetaDescription,
    alternates: localeAlternates(locale, "/"),
    openGraph: {
      title: displayStoreName(seo.storeName, locale),
      description: seo.defaultDescription || seo.tagline || s.homeOgDescription,
      type: "website",
      // No SEO image / hero slide / logo → dynamic store-name card
      // (app/opengraph-image.tsx) so shares are never blank (W4).
      images: [
        ogImage
          ? { url: ogImage }
          : {
              url: "/opengraph-image",
              width: 1200,
              height: 630,
              alt: displayStoreName(seo.storeName, locale),
            },
      ],
    },
  };
}

export default async function Home({ params }: { params: { locale: string } }) {
  const locale = pageLocale(params);
  const s = pick(locale, STORE_STRINGS);
  const [products, topSellingProducts, bundleProducts, categories, siteContent, customerReviews] = await Promise.all([
    listActivePublicProducts(8),
    // Wave B: the "Top Selling" rails' real sales ranking (90-day
    // units sold, newest-backfilled) — packages without such a rail
    // ignore the prop.
    listTopSellingPublicProducts(8),
    // ACTIVE bundle (combo) products for packages with a combo
    // rail (Bazaar); fail-safe [] inside the helper, and packages
    // without the rail ignore the prop.
    listActiveBundleProducts(10),
    listCategories(),
    // CMS site content (Admin → Content): hero campaign slides +
    // the homepage brands pick, in ONE read (the same store
    // getActiveHeroSlides reads — its active-only filtering is
    // already applied here). Fail-safe: the store degrades to
    // defaults/[] on any DB problem, and [] slides render the
    // static hero below — byte-identical to the pre-CMS homepage.
    getStorefrontSiteContent(),
    // "Customer words" = REAL approved product reviews (rating >= 4),
    // never written-in quotes. Fail-safe to [] — and [] renders no
    // section at all, exactly like the other data-driven sections.
    listHomepageReviews(6).catch(() => []),
  ]);
  const heroSlides = siteContent.content.heroSlides;
  // Live Brand ENTITIES for the brands rails (Bazaar, Shobji) —
  // the rails render from Brand rows (logo, slug, count), never
  // from raw product brandName strings. Owner pick (Admin →
  // Content → homepage brands): a non-empty homeBrandSlugs shows
  // exactly those brands in selection order — fetched with
  // includeEmpty so a picked brand with no live products yet still
  // shows; slugs whose brand was deleted simply drop out. Empty
  // pick = the gated list (brands with ≥1 live product), exactly
  // as before. Fail-safe [] renders no rail, like every other
  // data-driven section.
  const homeBrandSlugs = siteContent.content.homeBrandSlugs ?? [];
  const brands =
    homeBrandSlugs.length > 0
      ? await listPublicBrands({ includeEmpty: true })
          .then((all) => {
            const bySlug = new Map(all.map((b) => [b.slug, b]));
            return homeBrandSlugs.flatMap((slug) => {
              const brand = bySlug.get(slug);
              return brand ? [brand] : [];
            });
          })
          .catch(() => [])
      : await listPublicBrands().catch(() => []);
  // A/B hero experiment (ADV-18B): the per-visitor resolution now
  // happens client-side (HeroExperiment fetches
  // /api/v1/public/experiments/hero, which runs resolveHeroForVisitor
  // with the same exposure recording) so this page can render
  // statically. Server-side we only compute whether a variant COULD
  // apply: mechanics flag on AND a hero experiment running — the
  // running check needs no visitor id. Fail-safe to false.
  const mechanicsOn = marketingMechanicsEnabled();
  const experimentActive = mechanicsOn
    ? await getRunningHeroExperiment()
        .then((experiment) => experiment !== null)
        .catch(() => false)
    : false;
  // Real catalogue totals for the hero stat row (Design v3) — summed
  // from the same category fetch; the row hides when the store is empty.
  const totalProducts = categories.reduce((sum, c) => sum + c.productCount, 0);

  // Real catalogue stats — animated counters (v3); hidden entirely
  // while the catalogue is empty. Used by both hero variants.
  const heroStats = totalProducts > 0 ? (
    <dl className="mt-8 flex flex-wrap gap-x-10 gap-y-4 border-t border-border pt-5">
      <div>
        <dd className="text-2xl font-extrabold tabular-nums text-text-main">
          <CountUp value={totalProducts} />+
        </dd>
        <dt className="mt-0.5 text-xs font-medium text-text-muted">{s.homeStatProducts}</dt>
      </div>
      <div>
        <dd className="text-2xl font-extrabold tabular-nums text-text-main">
          <CountUp value={categories.length} />
        </dd>
        <dt className="mt-0.5 text-xs font-medium text-text-muted">{s.homeStatCategories}</dt>
      </div>
      <div>
        <dd className="text-2xl font-extrabold tabular-nums text-text-main">
          <CountUp value={64} />
        </dd>
        <dt className="mt-0.5 text-xs font-medium text-text-muted">{s.homeStatDistricts}</dt>
      </div>
    </dl>
  ) : null;

  // Theme slot resolution (S3a): the section composition is the
  // active package's HomeSections slot, with Aurora as the registry
  // fallback per slot and as the ThemeBoundary fallback at runtime.
  const { themeView } = await resolveStorefrontThemeFromStore();
  const HomeSections = getThemeSlots(themeView.packageId).HomeSections;
  const AuroraHomeSections = AURORA_SLOTS.HomeSections;
  const sectionsProps: HomeSectionsProps = {
    locale,
    products,
    topSellingProducts,
    bundleProducts,
    brands,
    categories,
    heroSlides,
    customerReviews,
    mechanicsOn,
    experimentActive,
    heroStats,
  };

  // SEO wave (2026-12-06): Organization + WebSite (SearchAction)
  // JSON-LD, built from the store's own public settings. Emitted on
  // the home page only — it describes the store/website, not every
  // page — and rendered through the shared safe serializer. SEO
  // wave 2: the WebSite/Organization URL is this locale's canonical
  // home URL (prefixed), matching the page's own canonical.
  const seo = await getStoreSeoDefaults(locale);
  const homeJsonLd = buildHomeJsonLd({
    name: displayStoreName(seo.storeName, locale),
    url: seo.baseUrl ? `${seo.baseUrl}${localePath(locale, "/")}` : localePath(locale, "/"),
    ...(seo.logoUrl ? { logo: seo.logoUrl } : {}),
    ...(seo.supportPhone ? { phone: seo.supportPhone } : {}),
    ...(seo.supportEmail ? { email: seo.supportEmail } : {}),
    ...(seo.storeAddress ? { address: seo.storeAddress } : {}),
    ...(seo.tradeLicence ? { tradeLicence: seo.tradeLicence } : {}),
    sameAs: socialLinkUrls(seo.socialLinks),
  });

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(homeJsonLd) }}
      />
      <ThemeBoundary
        slotName="HomeSections"
        packageId={themeView.packageId}
        fallback={<AuroraHomeSections {...sectionsProps} />}
      >
        <HomeSections {...sectionsProps} />
      </ThemeBoundary>
    </>
  );
}
