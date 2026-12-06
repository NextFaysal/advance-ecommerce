/**
 * Hreflang clusters for the locale-prefixed storefront (SEO wave 2,
 * 2026-12-06).
 *
 * Every indexable surface exists in three forms: /bn<path>,
 * /en<path> and the original unprefixed <path> (which the middleware
 * rewrites to the store-default locale segment, so it serves the
 * default language's content). Each prefixed page self-canonicals
 * and declares the full cluster — bn, en, and x-default pointing at
 * the unprefixed URL, the form that predates the prefixes and keeps
 * working byte-identically.
 *
 * Values are path-relative; the root layout's metadataBase (from
 * NEXT_PUBLIC_APP_URL) makes them absolute in the rendered <link>
 * tags, exactly like the pre-existing canonicals.
 */
import { localePath, type Locale } from "@/i18n/locale";

export interface LocaleAlternates {
  canonical: string;
  languages: Record<string, string>;
}

/** The alternates block for `path` (unprefixed, e.g. "/product/x"
 *  or "/") as rendered for `locale`. */
export function localeAlternates(locale: Locale, path: string): LocaleAlternates {
  const clean = path === "" ? "/" : path;
  return {
    canonical: localePath(locale, clean),
    languages: {
      bn: localePath("bn", clean),
      en: localePath("en", clean),
      "x-default": clean,
    },
  };
}
