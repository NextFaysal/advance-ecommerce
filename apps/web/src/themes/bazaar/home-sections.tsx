/**
 * Bazaar HomeSections slot — doc 24 wave T3 / doc 25 wave S4b.
 *
 * The grocery-layout home composition, in the reference layout's
 * section order, built ONLY from the data the home page passes in
 * (HomeSectionsProps — the same fetch Aurora receives):
 *
 *   hero (asymmetric carousel + narrow promo) → trust strip →
 *   Top Selling rail → Combo Deals rail (real bundle products) →
 *   full-width promo banner (a third CMS slide, when one exists) →
 *   testimonials → Featured Categories carousel → Our Brands →
 *   per-category rails → Just For You grid + LOAD MORE.
 *
 * Aurora-only mechanics (flash countdown, spin wheel, social-proof
 * ticker, why-us band, newsletter) do NOT render here — doc 24 T3.
 * The one invisible exception is VisitorIdBootstrap: it renders
 * nothing and only keeps the platform's marketing-mechanics
 * bootstrap running under this theme, gated by the same flag.
 *
 * Honest-data rules, enforced by construction:
 * - Category rails group the fetched products by their REAL
 *   `categorySlug` (PublicProduct carries it). A rail renders only
 *   for a category that actually has fetched products; membership
 *   is never invented. The page fetches a flat featured list (8
 *   products), so rails are necessarily thin — the closing
 *   "Just For You" grid always carries the full list + LOAD MORE.
 * - "Our Brands" renders the live Brand ENTITIES the page passes
 *   in (HomeSectionsProps.brands — listPublicBrands): recorded
 *   logos where Admin → Brands has one, monogram tiles otherwise;
 *   tiles link to the /brand/<slug> landings.
 * - Combo Deals are the catalogue's real BUNDLE-type products
 *   (HomeSectionsProps.bundleProducts); an empty fetch renders no
 *   rail.
 * - Testimonials are the real approved homepage reviews.
 * - No sales counts, ranks or ratings are fabricated anywhere.
 *
 * Option gating (homeShowBrands / homeShowTestimonials /
 * homeShowCombos) happens in the client islands — this server
 * composition stays option-free and passes the data through,
 * exactly like Aurora's.
 */
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { VisitorIdBootstrap } from "@/marketing/components/VisitorIdBootstrap";
import { ThemedProductCard } from "../themed-product-card";
import type { HomeSectionsProps } from "../slots";
import BazaarHomeHero from "./home-hero";
import BazaarHomeCategories from "./home-categories";
import BazaarHomeTopSelling from "./home-top-selling";
import BazaarHomeCombos from "./home-combos";
import BazaarHomePromoBanner from "./home-promo-banner";
import BazaarHomeBrands from "./home-brands";
import BazaarHomeTestimonials from "./home-testimonials";
import { pick } from "@/i18n/locale";
import { BAZAAR_STRINGS } from "./strings";

/* Our own generic service points (icon + line), drawn from the
   platform's real storefront promises — COD, nationwide delivery,
   easy returns, verified quality. Copy comes from BAZAAR_STRINGS
   (doc 30) and is assembled inside the component per locale. */

/** Rail section heading: title left with a short orange underline,
 *  "VIEW ALL ITEMS →" right — the reference rail anatomy. */
function RailHeading({ title, href, viewAllLabel }: { title: string; href: string; viewAllLabel: string }) {
  return (
    <div className="flex items-end justify-between gap-3">
      <div className="min-w-0 flex-1">
        <h2 className="break-words font-display text-xl font-extrabold leading-snug text-text-main [overflow-wrap:anywhere] sm:text-2xl">{title}</h2>
        <span aria-hidden="true" className="mt-1.5 block h-[3px] w-10 rounded-full bg-primary" />
      </div>
      <Link href={href} className="inline-flex min-h-[44px] shrink-0 items-center text-sm font-bold text-primary hover:underline">
        {viewAllLabel}
      </Link>
    </div>
  );
}

export default async function BazaarHomeSections({
  locale,
  products,
  topSellingProducts,
  bundleProducts,
  brands: brandsProp,
  categories,
  heroSlides,
  customerReviews,
  mechanicsOn,
  heroStats,
}: HomeSectionsProps) {
  // SEO wave 2: the locale arrives via props (the page's [locale] segment).
  const s = pick(locale, BAZAAR_STRINGS);
  const TRUST_ITEMS = [
    { icon: "banknote", title: s.trustCodTitle, text: s.trustCodText },
    { icon: "truck", title: s.trustDeliveryTitle, text: s.trustDeliveryText },
    { icon: "rotate-ccw", title: s.trustReturnTitle, text: s.trustReturnText },
    { icon: "shield", title: s.trustQualityTitle, text: s.trustQualityText },
  ] as const;
  // Per-category rails from the REAL categorySlug on each fetched
  // product; categories keep the catalog's own order, capped at 3.
  const byCategory = new Map<string, typeof products>();
  for (const p of products) {
    const list = byCategory.get(p.categorySlug);
    if (list) list.push(p);
    else byCategory.set(p.categorySlug, [p]);
  }
  const rails = categories
    .filter((c) => (byCategory.get(c.slug)?.length ?? 0) > 0)
    .slice(0, 3)
    .map((c) => ({ category: c, items: byCategory.get(c.slug)! }));

  // Our Brands: live Brand ENTITIES from the page's
  // listPublicBrands() (brand experience wave, 2026-12-09) — the
  // rail renders logos/slugs/counts from Brand rows, never raw
  // product brandName strings. Absent prop (older callers) = no rail.
  const brands = brandsProp ?? [];

  // Full-width banner slot: a third CMS slide, when the merchant
  // has one, sits right after the Combo Deals rail.
  const bannerSlide = heroSlides.length >= 3 ? heroSlides[2]! : null;

  return (
    <main className="mx-auto min-w-0 max-w-[1440px] px-4 sm:px-6">
      {/* Invisible mechanics bootstrap (renders nothing) — parity
          with Aurora's mount, same flag gate. */}
      {mechanicsOn ? <VisitorIdBootstrap /> : null}

      {/* ---------- Hero: asymmetric carousel + narrow promo ---------- */}
      {/* Hero side slot pick (S4 fix): never blindly categories[0] —
          an imageless, 0-product first category rendered as a big
          blank gradient tile that read as a broken hero photo.
          Prefer a category with an image, then one with products. */}
      <BazaarHomeHero
        slides={heroSlides}
        firstCategory={
          categories.find((c) => c.imageUrl) ??
          categories.find((c) => c.productCount > 0) ??
          categories[0] ??
          null
        }
      />
      {heroStats ? <div className="mt-4">{heroStats}</div> : null}

      {/* ---------- Trust strip (our own generic service points) ---------- */}
      <section className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label={s.ourBenefitsAria}>
        {TRUST_ITEMS.map((item) => (
          <div
            key={item.title}
            className="flex items-center gap-3 rounded-lg border border-border bg-card p-3.5 shadow-card"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-secondary text-primary">
              <Icon name={item.icon} size={22} />
            </span>
            <span className="min-w-0">
              <span className="block break-words text-sm font-bold leading-snug text-text-main">
                {item.title}
              </span>
              {/* Bundle B fix: the explanatory line was hidden below
                  sm — the only real content loss on mobile home. It
                  now shows at every width, one size smaller on
                  phones; the 2-col grid rhythm is unchanged. */}
              <span className="mt-0.5 block break-words text-[11px] leading-4 text-text-muted sm:text-xs sm:leading-5">
                {item.text}
              </span>
            </span>
          </div>
        ))}
      </section>

      {/* ---------- Top Selling (real 90-day sales ranking, Wave B) ---------- */}
      <BazaarHomeTopSelling products={topSellingProducts ?? products} />

      {/* ---------- Combo Deals (real bundle products) ---------- */}
      <BazaarHomeCombos products={bundleProducts ?? []} />

      {/* ---------- Full-width banner (third CMS slide, if any) ---------- */}
      {bannerSlide ? <BazaarHomePromoBanner slide={bannerSlide} /> : null}

      {/* ---------- Testimonials (real approved reviews) ---------- */}
      <BazaarHomeTestimonials reviews={customerReviews} />

      {/* ---------- Featured Categories ---------- */}
      <BazaarHomeCategories categories={categories} />

      {/* ---------- Our Brands (real brand names only) ---------- */}
      <BazaarHomeBrands brands={brands} />

      {/* ---------- Category rails (real membership only) ---------- */}
      {rails.map(({ category, items }) => (
        <section key={category.slug} className="mt-12" aria-label={category.name[locale] || category.name.bn}>
          <RailHeading title={category.name[locale] || category.name.bn} href={`/shop?category=${category.slug}`} viewAllLabel={s.viewAllItems} />
          <div className="mt-5 grid grid-cols-2 items-stretch gap-3 md:grid-cols-3 xl:grid-cols-4">
            {items.map((p) => (
              <ThemedProductCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      ))}

      {/* ---------- Just For You: the full fetched list ---------- */}
      {products.length > 0 ? (
        <section className="mt-12" aria-label={s.justForYouAria}>
          <RailHeading title={s.justForYou} href="/shop" viewAllLabel={s.viewAllItems} />
          <div className="mt-5 grid grid-cols-2 items-stretch gap-3 md:grid-cols-3 xl:grid-cols-4">
            {products.map((p) => (
              <ThemedProductCard key={p.id} product={p} />
            ))}
          </div>
          <div className="mt-6 text-center">
            <Link
              href="/shop"
              className="inline-flex h-12 items-center rounded-md border border-primary bg-card px-8 text-sm font-bold text-primary shadow-card transition hover:bg-primary hover:text-primary-foreground"
            >
              {s.loadMore}
            </Link>
          </div>
        </section>
      ) : null}

      <div className="mb-10" />
    </main>
  );
}
