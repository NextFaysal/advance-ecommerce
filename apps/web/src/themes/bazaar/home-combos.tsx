"use client";

/**
 * Bazaar "Combo Deals" rail — client island mirroring the Top
 * Selling rail's anatomy (heading + orange underline, circular
 * arrow buttons, snap scroll track), gated by the package's
 * `homeShowCombos` merchant option (read from the ThemeView
 * context, like the brands/testimonials islands).
 *
 * The products are REAL: the home page fetches the store's ACTIVE
 * bundle-type products (HomeSectionsProps.bundleProducts) and this
 * rail renders them through the shared themed card, whose own
 * compareAt-based saving badge carries the deal signal — no
 * discount figure is invented here. With the option off, or no
 * live bundles in the catalogue, the section renders nothing.
 *
 * "View All" points at the bundle-filtered shop (/shop?type=BUNDLE):
 * ShopBrowser and the public products API both honour the type
 * filter, so the rail's full set is one click away.
 */
import { useRef } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import type { PublicProduct } from "@/catalog/types";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { ThemedProductCard } from "../themed-product-card";
import { useThemeView } from "../theme-view";
import { BAZAAR_STRINGS } from "./strings";
import { RAIL_FADE_CLASS } from "@/storefront-ux/responsive";

export default function BazaarHomeCombos({
  products,
}: {
  products: PublicProduct[];
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const themeView = useThemeView();
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);

  if (themeView.options.homeShowCombos === false) return null;
  if (products.length === 0) return null;

  const scrollBy = (dir: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollBy({ left: dir * Math.round(track.clientWidth * 0.8), behavior: "smooth" });
  };

  return (
    <section className="mt-12" aria-label={s.comboDealsAria}>
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="break-words font-display text-xl font-extrabold leading-snug text-text-main [overflow-wrap:anywhere] sm:text-2xl">
            {s.comboDeals}
          </h2>
          <span aria-hidden="true" className="mt-1.5 block h-[3px] w-10 rounded-full bg-primary" />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/shop?type=BUNDLE"
            className="inline-flex min-h-[44px] items-center text-sm font-bold text-primary hover:underline"
          >
            {s.viewAllItems}
          </Link>
          <div className="hidden gap-2 sm:flex">
            <button
              type="button"
              onClick={() => scrollBy(-1)}
              aria-label={s.prevProductsAria}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-card transition hover:opacity-90"
            >
              <Icon name="chevron-right" size={18} className="rotate-180" />
            </button>
            <button
              type="button"
              onClick={() => scrollBy(1)}
              aria-label={s.nextProductsAria}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-card transition hover:opacity-90"
            >
              <Icon name="chevron-right" size={18} />
            </button>
          </div>
        </div>
      </div>

      <div
        ref={trackRef}
        className={`scrollbar-none -mx-4 mt-5 flex snap-x gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 ${RAIL_FADE_CLASS}`}
      >
        {products.map((p) => (
          <div key={p.id} className="w-[240px] shrink-0 snap-start sm:w-[264px]">
            <ThemedProductCard product={p} />
          </div>
        ))}
      </div>
    </section>
  );
}
