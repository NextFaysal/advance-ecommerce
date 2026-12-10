/**
 * Locale segment layout (SEO wave 2, 2026-12-06).
 *
 * The indexable storefront surfaces live under /bn/... and /en/...
 * so each language version gets its own crawlable, self-canonical
 * URL (the middleware rewrites the unprefixed URLs to the store
 * default's segment, and redirects prefixed non-indexable paths
 * back to their unprefixed form). This layout is the segment's
 * guard + locale source:
 *
 * - an unknown segment (e.g. /fr/...) 404s here, before any page
 *   renders;
 * - the nested LocaleProvider pins the client locale context to the
 *   URL locale, so client islands (headers, cards, the switcher)
 *   render and link in the URL's language on first paint — the root
 *   layout's provider (store default / visitor cookie) still wraps
 *   everything outside this segment.
 *
 * generateStaticParams pins the two real locales so the segment's
 * static children prerender both variants; child segments add their
 * own params (slugs) on top.
 */
import { notFound } from "next/navigation";
import { isLocale, type Locale } from "@/i18n/locale";
import { LocaleProvider } from "@/i18n/LocaleProvider";

export function generateStaticParams(): Array<{ locale: Locale }> {
  return [{ locale: "bn" }, { locale: "en" }];
}

export default function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: { locale: string };
}) {
  if (!isLocale(params.locale)) notFound();
  return (
    <LocaleProvider defaultLocale={params.locale} pinned>
      {children}
    </LocaleProvider>
  );
}
