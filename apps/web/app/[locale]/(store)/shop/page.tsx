import type { Metadata } from "next";
import { Suspense } from "react";
import { ShopBrowser } from "../../../(store)/shop/ShopBrowser";
import { FALLBACK_LOCALE, normalizeLocale, pick, type Locale } from "@/i18n/locale";
import { localeAlternates } from "@/seo/alternates";
import { STORE_STRINGS } from "../../../(store)/store-strings";

/**
 * Locale-prefixed shop (fix 2026-12-19): /shop was missing from the
 * middleware v1-surface list, so /en/shop and /bn/shop 308'd to the
 * unprefixed /shop, which SSR'd in the store default (Bangla) —
 * the English shop was unreachable by URL. Shop now joins the other
 * indexable surfaces (home/PDP/category) under /bn/shop + /en/shop;
 * the middleware rewrites unprefixed /shop to the store default's
 * segment, exactly like "/". The [locale] layout pins the client
 * locale context, so ShopBrowser renders/links in the URL language.
 * Same static-shell contract as app/(store)/shop/page.tsx (kept as
 * the unprefixed fallback): no data fetching, no searchParams,
 * force-static + ISR; filter state stays client-side via the
 * cached public APIs.
 */
export const dynamic = "force-static";
export const revalidate = 300;

function pageLocale(params: { locale: string }): Locale {
  return normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
}

export async function generateMetadata({
  params,
}: {
  params: { locale: string };
}): Promise<Metadata> {
  const locale = pageLocale(params);
  const s = pick(locale, STORE_STRINGS);
  return {
    title: s.shopDefaultTitle,
    description: s.shopMetaDescription,
    // Self-canonical per locale + full hreflang cluster; query
    // variants (filters/sort) canonical to the bare locale shop.
    alternates: localeAlternates(locale, "/shop"),
  };
}

export default function LocaleShopPage({ params }: { params: { locale: string } }) {
  const s = pick(pageLocale(params), STORE_STRINGS);
  return (
    <>
      <h1 className="sr-only">{s.shopDefaultTitle}</h1>
      <Suspense fallback={null}>
        <ShopBrowser />
      </Suspense>
    </>
  );
}
