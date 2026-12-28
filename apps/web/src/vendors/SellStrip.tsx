"use client";

/**
 * "Sell on <store>" footer strip (Phase 4) — self-gating like
 * ExitIntentPopup: renders nothing until GET
 * /api/v1/public/vendor-applications reports the vendor flags ON
 * (module.vendor_portal OR module.multi_vendor), so with the add-on
 * locked the shell is byte-identical and no /sell link exists
 * anywhere. Mounted by app/storefront-shell.tsx directly above the
 * theme Footer slot — one seam for all themes, no theme edits.
 *
 * Locale: useLocale() here is the ROOT provider (the shell lives
 * outside the pinned /[locale]/ provider). Since 2026-12-28 the root
 * provider syncs to the URL prefix on prefixed pages and adopts the
 * stored choice before paint elsewhere, so this strip always matches
 * the page body + shell language — no locale prop needed.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick, stripLocalePrefix, type Locale } from "@/i18n/locale";

const STRINGS = {
  bn: {
    heading: "{store}-এ আপনার পণ্য বিক্রি করুন",
    body: "দোকান থাকলে আবেদন করুন — অনুমোদনের পর ভেন্ডর পোর্টাল থেকে পণ্য যোগ করে বিক্রি শুরু করুন।",
    cta: "বিক্রেতা হিসেবে আবেদন করুন",
    fallbackStore: "আমাদের স্টোর",
  },
  en: {
    heading: "Sell your products on {store}",
    body: "Have a shop? Apply to sell — after approval, add products from the vendor portal and start selling.",
    cta: "Apply to sell",
    fallbackStore: "our store",
  },
} satisfies Record<Locale, Record<string, string>>;

export function SellStrip({ storeName }: { storeName?: string }) {
  const { locale } = useLocale();
  const pathname = usePathname();
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/v1/public/vendor-applications")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { data?: { enabled?: boolean } } | null) => {
        if (live && json?.data?.enabled) setEnabled(true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  if (!enabled) return null;
  // No self-link on the application page or inside the portal.
  const path = pathname ? stripLocalePrefix(pathname) : "";
  if (path === "/sell" || path.startsWith("/vendor")) return null;

  const s = pick(locale, STRINGS);
  const store = storeName?.trim() || s.fallbackStore;
  return (
    <section className="border-t border-border bg-card">
      <div className="mx-auto flex min-w-0 max-w-[1440px] flex-wrap items-center gap-4 px-4 py-6 sm:px-6">
        <div className="min-w-0 flex-1">
          <p className="font-display text-base font-bold text-text-main">
            {interpolate(s.heading, { store })}
          </p>
          <p className="mt-1 text-sm leading-6 text-text-muted">{s.body}</p>
        </div>
        <Link
          href="/sell"
          className="brand-gradient inline-flex min-h-11 shrink-0 items-center rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90"
        >
          {s.cta}
        </Link>
      </div>
    </section>
  );
}
