"use client";

/**
 * Compare tray + toggle — Part B wiring (Agent 21).
 * Selection state is browser-local (localStorage) like the wishlist;
 * the add/remove RULES (max 3, no duplicates) stay in the pure
 * src/storefront-ux/compare.ts functions. A custom event keeps the
 * toggle button, the tray and the /compare page in sync in one tab.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { fetchPublicProducts } from "@/catalog/public-client";
import { interpolate, pick } from "@/i18n/locale";
import { useLocale } from "@/i18n/LocaleProvider";
import { useThemeView } from "@/themes/theme-view";
import { useBuyBarVisible } from "../buy-bar-presence";
import { addToCompare, removeFromCompare, toggleCompare, MAX_COMPARE_PRODUCTS } from "../compare";
import { ABOVE_BUY_BAR_GAP_CLASS, TOUCH_FLOOR_CLASS } from "../responsive";
import { UX_STRINGS } from "../strings";

const STORAGE_KEY = "advance-ecommerce:compare";
const CHANGE_EVENT = "advance-ecommerce:compare-changed";

export function readCompareIds(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function writeCompareIds(ids: string[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // storage blocked — compare is a nicety, never an error.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useCompareIds(): { ids: string[]; setIds: (ids: string[]) => void } {
  const [ids, setLocal] = useState<string[]>([]);

  useEffect(() => {
    const sync = () => setLocal(readCompareIds());
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return {
    ids,
    setIds: (next: string[]) => {
      setLocal(next);
      writeCompareIds(next);
    },
  };
}

export function CompareToggleButton({ productId }: { productId: string }) {
  const { locale } = useLocale();
  const s = pick(locale, UX_STRINGS);
  const { ids, setIds } = useCompareIds();
  const [notice, setNotice] = useState<string | null>(null);
  const selected = ids.includes(productId);

  function onToggle() {
    const result = toggleCompare(ids, productId);
    if (!result.ok) {
      setNotice(
        result.error === "full"
          ? interpolate(s.compareFull, { max: MAX_COMPARE_PRODUCTS })
          : s.compareDuplicate,
      );
      return;
    }
    setNotice(null);
    setIds(result.ids);
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={selected}
        className={`rounded-lg border px-4 py-3 text-sm ${selected ? "border-primary bg-primary/10 font-semibold text-primary" : ""}`}
      >
        {selected ? s.compareAdded : s.compareAdd}
      </button>
      {notice ? <span className="text-xs text-danger">{notice}</span> : null}
    </span>
  );
}

export function CompareTray() {
  const { locale } = useLocale();
  const s = pick(locale, UX_STRINGS);
  // Only the Aurora shell renders a mobile bottom nav — the tray
  // clears it (bottom-16) under Aurora, and otherwise floats just
  // above the bottom edge with safe-area clearance. On PDPs the
  // mobile StickyBuyBar owns the bottom edge instead: while it is
  // visible the tray stacks above it (all themes alike — the bar
  // is shared), and drops back to its resting offset when the bar
  // hides. The md placement never changes (the bar is md:hidden).
  const shellIsAurora = useThemeView().packageId === "aurora";
  const buyBarVisible = useBuyBarVisible();
  const { ids, setIds } = useCompareIds();
  // Chip labels resolve from the real public catalog (ACTIVE products via
  // the public API); an id that no longer resolves falls back to the id.
  // Product titles are merchant data with bn/en variants — pick the
  // active locale's variant.
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map());

  useEffect(() => {
    let cancelled = false;
    void fetchPublicProducts().then((products) => {
      if (!cancelled) setTitles(new Map(products.map((p) => [p.id, p.title[locale]])));
    });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  if (ids.length === 0) return null;

  const labelFor = (id: string) => titles.get(id) ?? id;

  return (
    <div
      className={`fixed inset-x-0 z-40 px-4 md:bottom-[max(1rem,env(safe-area-inset-bottom))] ${
        buyBarVisible
          ? ABOVE_BUY_BAR_GAP_CLASS
          : shellIsAurora
            ? "bottom-16"
            : "bottom-[max(0.75rem,env(safe-area-inset-bottom))]"
      }`}
    >
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 shadow-lg">
        <span className="text-sm font-semibold">{interpolate(s.compareTrayLabel, { count: ids.length, max: MAX_COMPARE_PRODUCTS })}</span>
        {ids.map((id) => (
          <span key={id} className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-1 text-xs">
            <span className="max-w-[120px] truncate">{labelFor(id)}</span>
            {/* §3.5 touch floor via hit-slop: the button's box is
                44×44 (TOUCH_FLOOR_CLASS) but negative margins pull
                its layout footprint back to the glyph's size, so
                the chip keeps its compact height/width while the
                tap target meets the floor. */}
            <button
              type="button"
              aria-label={s.compareRemove}
              onClick={() => setIds(removeFromCompare(ids, id))}
              className={`-mx-4 -my-2.5 flex shrink-0 items-center justify-center rounded-full ${TOUCH_FLOOR_CLASS}`}
            >
              ✕
            </button>
          </span>
        ))}
        <span className="ml-auto flex items-center gap-2">
          {/* Same hit-slop treatment as the chip remove button:
              a 44px-tall tap target whose layout height stays at
              the tray row's natural ~24px via negative margins. */}
          <button
            type="button"
            className={`-my-2.5 inline-flex items-center justify-center px-2 text-xs text-text-muted underline ${TOUCH_FLOOR_CLASS}`}
            onClick={() => setIds([])}
          >
            {s.compareClearAll}
          </button>
          <Link href="/compare" className="rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-white">
            {s.compareView}
          </Link>
        </span>
      </div>
    </div>
  );
}
