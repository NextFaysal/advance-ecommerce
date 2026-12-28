"use client";

/**
 * Unified language system (doc 30) — the visitor/staff language picker.
 *
 * A segmented বাংলা | English control. Choosing a language persists it
 * (cookie + localStorage via useLocale().setLocale) and refreshes the
 * route so SERVER components re-render too — they resolve the locale
 * from the `ae-locale` cookie (getRequestLocale), so after the refresh
 * the whole page, not just client islands, is in the chosen language.
 *
 * SEO wave 2: on a locale-prefixed page (/bn/... or /en/...) the URL
 * IS the language, so choosing NAVIGATES to the same path under the
 * new prefix (path + query preserved) instead of only refreshing —
 * and still persists the choice via setLocale. Unprefixed pages keep
 * the persist + refresh behaviour: since 2026-12-28 the middleware
 * rewrites unprefixed v1 surfaces (home, shop, product, …) to the
 * ae-locale cookie's segment, so the refresh after persisting
 * re-renders the server body in the chosen language too, not just
 * the shell. The pressed state follows the provider locale, which
 * the provider syncs to the URL prefix / stored choice before paint
 * — e.g. /en/cart 308s to /cart with the cookie pinned to en, and
 * English shows pressed there with no Bangla flash.
 */
import { usePathname, useRouter } from "next/navigation";
import {
  LOCALES,
  LOCALE_SELF_NAMES,
  localePath,
  matchLocalePrefix,
  stripLocalePrefix,
  type Locale,
} from "./locale";
import { useLocale } from "./LocaleProvider";

export function LanguageSwitcher({ className = "" }: { className?: string }) {
  const { locale, setLocale, t } = useLocale();
  const router = useRouter();
  const pathname = usePathname();

  function choose(next: Locale) {
    const prefix = pathname ? matchLocalePrefix(pathname) : null;
    if (prefix !== null && pathname) {
      if (next === prefix) {
        // Already on the chosen language's URL — just persist it.
        setLocale(next);
        return;
      }
      setLocale(next);
      const base = stripLocalePrefix(pathname);
      const search = typeof window !== "undefined" ? window.location.search : "";
      router.push(`${localePath(next, base)}${search}`);
      return;
    }
    // No early return when `next` is already pressed: shell state can
    // agree with the choice while the cookie (what middleware and
    // server components read) does not — localStorage kept a choice
    // the cookie lost. Re-persisting + refreshing re-syncs the body;
    // when everything already agrees it is one harmless RSC refresh.
    setLocale(next);
    router.refresh();
  }

  return (
    <div
      role="group"
      aria-label={t.language}
      className={`inline-flex items-center rounded-full border border-border bg-card p-0.5 text-sm shadow-sm ${className}`}
    >
      {LOCALES.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => choose(option)}
          aria-pressed={option === locale}
          className={`min-h-[32px] rounded-full px-3 font-medium transition motion-fast ${
            option === locale
              ? "bg-primary text-primary-foreground shadow"
              : "text-text-muted hover:text-text-main"
          }`}
        >
          {LOCALE_SELF_NAMES[option]}
        </button>
      ))}
    </div>
  );
}
