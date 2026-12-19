"use client";

/**
 * Bazaar "Top Selling" rail (doc 24 wave T3 / doc 25 wave S4b) —
 * client island: horizontal cards (BazaarProductCardHorizontal) in
 * a scrollable rail with orange circular arrow buttons.
 *
 * Data note (Wave B): the rail is fed by the home page's
 * `topSellingProducts` prop — products ranked by REAL units sold
 * over the last 90 days (src/catalog/sales-rank.ts, via
 * listTopSellingPublicProducts), backfilled with the newest ACTIVE
 * products when a store's sales history is too thin to fill the
 * rail. The label ("সেরা বিক্রি / Top Selling") is now earned by
 * the ordering; still, no sales figures, ranks or "sold" counts
 * are printed anywhere in the rail — the cards show only the real
 * price/discount/type signals the shared card anatomy uses.
 */
import { useRef } from "react";
import { Icon } from "@/components/ui/icon";
import type { PublicProduct } from "@/catalog/types";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { BazaarProductCardHorizontal } from "./product-card";
import { BAZAAR_STRINGS } from "./strings";
import { RAIL_FADE_CLASS } from "@/storefront-ux/responsive";

export default function BazaarHomeTopSelling({
  products,
}: {
  products: PublicProduct[];
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const { locale } = useLocale();
  const s = pick(locale, BAZAAR_STRINGS);

  if (products.length === 0) return null;

  const scrollBy = (dir: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollBy({ left: dir * Math.round(track.clientWidth * 0.8), behavior: "smooth" });
  };

  return (
    <section className="mt-12" aria-label={s.topSellingAria}>
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="break-words font-display text-xl font-extrabold text-text-main sm:text-2xl">
            {s.topSelling}
          </h2>
          <span aria-hidden="true" className="mt-1.5 block h-[3px] w-10 rounded-full bg-primary" />
        </div>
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

      <div
        ref={trackRef}
        className={`scrollbar-none -mx-4 mt-5 flex snap-x gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-1 sm:pr-4 ${RAIL_FADE_CLASS}`}
      >
        {products.map((p) => (
          /* Bundle B fix: fluid width on phones (~82vw, capped at
             the old 300px) so the next card peeks in with its title
             visible instead of one giant card + a sliver at 320px. */
          <div key={p.id} className="w-[82vw] max-w-[300px] shrink-0 snap-start sm:w-[360px] sm:max-w-[360px]">
            <BazaarProductCardHorizontal product={p} />
          </div>
        ))}
      </div>
    </section>
  );
}
