"use client";

/**
 * Bazaar "Our Brands" row (doc 24 wave T3 / doc 25 wave S4b;
 * brand experience wave, 2026-12-09) — client island, gated by
 * the package's `homeShowBrands` merchant option (read from the
 * ThemeView context — the section is client precisely so the
 * server composition stays option-free).
 *
 * The brands are REAL Brand ENTITIES (HomeSectionsProps.brands —
 * the home page's `listPublicBrands()`): only brands with ≥1 live
 * product, each carrying its recorded logo, slug and product
 * count. A tile shows the brand's real logo when one is recorded
 * in Admin → Brands; otherwise the shared BrandMark monogram (the
 * name's own initials — never a drawn/imitation logo). Every tile
 * links to the brand's landing page (/brand/<slug>); the heading's
 * "see all" links to the /brands index. With no live brands, or
 * the option off, the section renders nothing.
 */
import Link from "next/link";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, localePath, pick } from "@/i18n/locale";
import { useDigitText } from "@/components/ui/numerals";
import type { PublicBrand } from "@/catalog/public-brands";
import { useThemeView } from "../theme-view";
import { BrandMark } from "../brand-mark";
import { BAZAAR_STRINGS } from "./strings";
import { RAIL_FADE_CLASS } from "@/storefront-ux/responsive";

export default function BazaarHomeBrands({ brands }: { brands: PublicBrand[] }) {
  const themeView = useThemeView();
  const { locale } = useLocale();
  const digits = useDigitText();
  const s = pick(locale, BAZAAR_STRINGS);
  if (themeView.options.homeShowBrands === false) return null;
  if (brands.length === 0) return null;

  return (
    <section className="mt-12" aria-label={s.ourBrandsAria}>
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-extrabold text-text-main sm:text-2xl">
            {s.ourBrands}
          </h2>
          <span aria-hidden="true" className="mt-1.5 block h-[3px] w-10 rounded-full bg-primary" />
        </div>
        <Link
          href={localePath(locale, "/brands")}
          className="inline-flex min-h-[44px] shrink-0 items-center text-sm font-bold text-primary hover:underline"
        >
          {s.seeAll}
        </Link>
      </div>
      <div className={`scrollbar-none -mx-4 mt-5 flex snap-x gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 ${RAIL_FADE_CLASS}`}>
        {brands.map((brand) => (
          <Link
            key={brand.slug}
            href={localePath(locale, `/brand/${brand.slug}`)}
            className="flex min-h-[72px] w-[168px] shrink-0 snap-start items-center gap-3 rounded-lg border border-border bg-card px-3 py-3 shadow-card transition duration-200 hover:shadow-lift"
          >
            <BrandMark
              name={brand.name}
              logoUrl={brand.logoUrl}
              className="h-11 w-11 rounded-lg text-sm"
            />
            <span className="min-w-0">
              <span className="line-clamp-2 break-words text-sm font-extrabold leading-snug text-text-main [overflow-wrap:anywhere]">
                {brand.name}
              </span>
              <span className="mt-0.5 block text-xs font-medium text-text-muted">
                {digits(interpolate(s.brandProductCount, { count: brand.productCount }))}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
