"use client";

/**
 * Sticky buy bar — Part B wiring (Agent 21).
 * The visibility DECISION stays in the pure stickyBarState()
 * (src/storefront-ux/sticky-bar.ts). This component only MEASURES:
 * IntersectionObserver watches the buy box and the page footer, and a
 * scroll/resize listener feeds fresh metrics into stickyBarState().
 * Mobile-first: the bar renders only below the md breakpoint.
 */
import { useEffect, useState } from "react";
import { formatBdt } from "@advance-ecommerce/validators";
import { useDigitText } from "@/components/ui/numerals";
import { interpolate, pick } from "@/i18n/locale";
import { useLocale } from "@/i18n/LocaleProvider";
import { setBuyBarVisible } from "../buy-bar-presence";
import { stickyBarState, type StickyBarState } from "../sticky-bar";
import { UX_STRINGS } from "../strings";

export function StickyBuyBar({
  titleBn,
  pricePoisha,
  inStock,
  buyBoxId = "buy-box",
}: {
  titleBn: string;
  /** Integer poisha — lowest active variant price. */
  pricePoisha: number;
  inStock: boolean;
  buyBoxId?: string;
}) {
  const digits = useDigitText();
  const { locale, t } = useLocale();
  const s = pick(locale, UX_STRINGS);
  const [state, setState] = useState<StickyBarState>({ visible: false, reason: "buy_box_visible" });

  // Publish visibility for the other fixed-bottom surfaces
  // (CompareTray, ConsentBanner) so they stack above this bar
  // instead of covering it — see buy-bar-presence.ts. A separate
  // unmount-only effect clears the signal when the PDP goes away.
  useEffect(() => {
    setBuyBarVisible(state.visible);
  }, [state.visible]);
  useEffect(() => {
    return () => {
      setBuyBarVisible(false);
    };
  }, []);

  useEffect(() => {
    const buyBox = document.getElementById(buyBoxId);
    const footer = document.querySelector("footer");

    function measure() {
      const boxRect = buyBox?.getBoundingClientRect();
      const footRect = footer?.getBoundingClientRect();
      setState(
        stickyBarState({
          scrollY: window.scrollY,
          buyBoxTop: boxRect ? boxRect.top + window.scrollY : 0,
          buyBoxBottom: boxRect ? boxRect.bottom + window.scrollY : 0,
          footerTop: footRect ? footRect.top + window.scrollY : null,
          viewportHeight: window.innerHeight,
          inStock,
        }),
      );
    }

    measure();
    const observer = new IntersectionObserver(measure, { threshold: 0 });
    if (buyBox) observer.observe(buyBox);
    if (footer) observer.observe(footer);
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [buyBoxId, inStock]);

  return (
    <>
      {/* In-flow spacer (mobile only — same md breakpoint as the bar):
          reserves the fixed bar's height at the end of the PDP so the
          page footer's tail can never slide underneath the bar at
          scroll-end. Rendered only when the bar can appear (in
          stock); every themed composition mounts this component, so
          this one spacer covers all themes. */}
      {inStock ? (
        <div
          aria-hidden="true"
          className="h-[calc(4.5rem+env(safe-area-inset-bottom))] md:hidden"
        />
      ) : null}
      {state.visible ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-2px_10px_rgba(0,0,0,0.08)] backdrop-blur md:hidden">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-text-main">{titleBn}</p>
              <p className="text-base font-bold text-brand-700 dark:text-brand-300">{interpolate(s.priceFromTemplate, { price: digits(formatBdt(pricePoisha)) })}</p>
            </div>
            {/* Checkout (Step 12) wires this to cart/order creation, same as the buy box. */}
            <button type="button" className="min-h-11 shrink-0 rounded-lg bg-brand-600 px-5 py-3 text-sm font-bold text-white shadow-card transition hover:bg-brand-700 active:scale-[0.98]">
              {t.orderNow}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
