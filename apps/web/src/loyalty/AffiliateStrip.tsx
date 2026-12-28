"use client";

/**
 * "Earn with <store>" affiliate footer strip (Phase 7) — the
 * affiliate twin of vendors/SellStrip: self-gating, renders nothing
 * until GET /api/v1/public/affiliate/apply reports module.loyalty
 * ON, so with the add-on locked the shell is unchanged and no
 * /affiliate link exists anywhere. Mounted by
 * app/storefront-shell.tsx beside SellStrip, directly above the
 * theme Footer slot — one seam for all themes, no theme edits.
 * Hidden on /affiliate* itself (no self-link inside the portal).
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
    heading: "{store}-এর লিংক শেয়ার করে কমিশন আয় করুন",
    body: "অ্যাফিলিয়েট পার্টনার হিসেবে আবেদন করুন — অনুমোদনের পর নিজের লিংক দিয়ে হওয়া প্রতিটি ডেলিভারি অর্ডারে কমিশন পাবেন।",
    cta: "অ্যাফিলিয়েট হিসেবে আবেদন করুন",
    fallbackStore: "আমাদের স্টোর",
  },
  en: {
    heading: "Share {store} links and earn commission",
    body: "Apply to become an affiliate partner — after approval, earn commission on every delivered order placed through your link.",
    cta: "Apply as an affiliate",
    fallbackStore: "our store",
  },
} satisfies Record<Locale, Record<string, string>>;

export function AffiliateStrip({ storeName }: { storeName?: string }) {
  const { locale } = useLocale();
  const pathname = usePathname();
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/v1/public/affiliate/apply")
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
  if (path === "/affiliate" || path.startsWith("/affiliate/")) return null;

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
          href="/affiliate/apply"
          className="brand-gradient inline-flex min-h-11 shrink-0 items-center rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90"
        >
          {s.cta}
        </Link>
      </div>
    </section>
  );
}
