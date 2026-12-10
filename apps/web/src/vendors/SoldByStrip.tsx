/**
 * "Sold by <shop>" attribution strip (Phase 4) — presentational,
 * server/client safe (no hooks; locale arrives as a prop). Rendered
 * by the PDP above the theme composition and optionally under
 * product cards via ThemedProductCard's `soldBy` prop. Callers only
 * pass a vendor when module.multi_vendor is ON and the listing is
 * APPROVED for an ACTIVE vendor (src/vendors/public-presence.ts);
 * otherwise nothing renders and themes are byte-identical.
 */
import Link from "next/link";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { BrandMark } from "@/themes/brand-mark";
import type { SoldByVendor } from "./public-presence";

const STRINGS = {
  bn: { soldBy: "বিক্রেতা: {name}", visitShop: "দোকানটি দেখুন" },
  en: { soldBy: "Sold by {name}", visitShop: "Visit shop" },
} satisfies Record<Locale, Record<string, string>>;

export function SoldByStrip({
  vendor,
  locale,
  className,
  compact = false,
}: {
  vendor: SoldByVendor;
  locale: Locale;
  className?: string;
  /** Single-line attribution for under product cards. */
  compact?: boolean;
}) {
  const s = pick(locale, STRINGS);
  if (compact) {
    return (
      <p className={`min-w-0 truncate px-1 pt-1.5 text-xs text-text-muted ${className ?? ""}`}>
        <Link
          href={`/vendor-shop/${vendor.slug}`}
          className="inline-flex min-h-11 items-center underline-offset-2 hover:underline"
        >
          {interpolate(s.soldBy, { name: vendor.name })}
        </Link>
      </p>
    );
  }
  return (
    <div
      className={`flex min-w-0 flex-wrap items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 shadow-card ${className ?? ""}`}
    >
      <BrandMark
        name={vendor.name}
        logoUrl={vendor.logoUrl}
        className="h-10 w-10 shrink-0 rounded-xl text-sm"
        imgClassName="p-1"
      />
      <p className="min-w-0 flex-1 truncate text-sm text-text-muted">
        {interpolate(s.soldBy, { name: vendor.name })}
      </p>
      <Link
        href={`/vendor-shop/${vendor.slug}`}
        className="inline-flex min-h-11 shrink-0 items-center rounded-xl border border-border px-4 text-sm font-semibold text-text-main transition hover:bg-bg-app"
      >
        {s.visitShop}
      </Link>
    </div>
  );
}
