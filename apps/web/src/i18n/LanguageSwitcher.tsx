"use client";

/**
 * Unified language system (doc 30) — the visitor/staff language picker.
 *
 * A segmented বাংলা | English control. Choosing a language persists it
 * (cookie + localStorage via useLocale().setLocale) and makes the
 * SERVER-rendered body follow, so the whole page — not just client
 * islands — is in the chosen language.
 *
 * How the body follows depends on the surface:
 *
 * - v1 surfaces (home, shop, product, category/brand, blog, FAQ,
 *   stores, KB, CMS pages — isV1Surface in ./locale, the same list
 *   middleware uses): NAVIGATE to the same path under the chosen
 *   prefix (query + hash preserved, scroll position kept). The
 *   alternate-locale URL is prefetched ahead of time — on idle after
 *   mount and on hover/focus of the inactive option — so the push
 *   normally resolves from the Next router cache and the body flips
 *   with the shell instead of lagging seconds behind it (live audit
 *   2026-12-29: persist + router.refresh() left the body in the old
 *   language for 5–20s on slow server round-trips). Prefetching is
 *   safe for the cookie: middleware does not pin ae-locale on
 *   prefetch requests, so warming the other language never flips
 *   the visitor's stored choice before they actually choose it.
 *   After the push, middleware pins the cookie to the new prefix
 *   and the provider syncs the shell to the URL (Wave A invariants).
 *
 * - Everywhere else (cart, checkout, account, status, policies,
 *   admin, …): persist + router.refresh() exactly as before — those
 *   surfaces are single-URL and resolve locale from the cookie.
 *
 * Clicking the already-active language is a harmless re-sync, never
 * a navigation: it re-persists the choice, and on unprefixed pages
 * refreshes only if the cookie disagrees with the pressed state
 * (localStorage kept a choice the cookie lost — the shell can agree
 * with the choice while the server body does not).
 */
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  LOCALES,
  LOCALE_SELF_NAMES,
  isV1Surface,
  localePath,
  matchLocalePrefix,
  readCookieLocale,
  stripLocalePrefix,
  type Locale,
} from "./locale";
import { useLocale } from "./LocaleProvider";

/**
 * Prefetch dedupe across every mounted switcher instance (header,
 * footer, mobile drawer can all be alive at once): one in-flight /
 * recently-warmed prefetch per target URL per TTL window. The TTL
 * sits under the router cache's own freshness so a long-lived page
 * re-warms on hover instead of pushing a stale entry.
 */
const PREFETCH_TTL_MS = 25_000;
const prefetchedAt = new Map<string, number>();

function prefetchOnce(router: ReturnType<typeof useRouter>, href: string) {
  const now = Date.now();
  const last = prefetchedAt.get(href);
  if (last !== undefined && now - last < PREFETCH_TTL_MS) return;
  prefetchedAt.set(href, now);
  if (prefetchedAt.size > 64) {
    // Bound the map on long sessions: drop the oldest entries.
    for (const key of prefetchedAt.keys()) {
      if (prefetchedAt.size <= 32) break;
      prefetchedAt.delete(key);
    }
  }
  router.prefetch(href);
}

export function LanguageSwitcher({ className = "" }: { className?: string }) {
  const { locale, setLocale, t } = useLocale();
  const router = useRouter();
  const pathname = usePathname();

  const prefix = pathname ? matchLocalePrefix(pathname) : null;
  const unprefixed = pathname ? stripLocalePrefix(pathname) : null;
  const onV1 = unprefixed !== null && isV1Surface(unprefixed);
  // The language the body is currently in: the URL prefix when there
  // is one, else the provider locale (shell + cookie-rewritten body).
  const activeLocale = prefix ?? locale;

  /** Prefixed URL for `next` on this page, query preserved. Hash is
   *  added only for the real navigation — it is not part of a
   *  prefetch identity. */
  function targetHref(next: Locale, withHash: boolean): string | null {
    if (unprefixed === null) return null;
    const search = typeof window !== "undefined" ? window.location.search : "";
    const hash = withHash && typeof window !== "undefined" ? window.location.hash : "";
    return `${localePath(next, unprefixed)}${search}${hash}`;
  }

  function warmAlternate() {
    if (!onV1) return;
    const alternate = LOCALES.find((option) => option !== activeLocale);
    if (!alternate) return;
    const href = targetHref(alternate, false);
    if (href) prefetchOnce(router, href);
  }

  // Warm the alternate locale once the page is idle, so even a
  // no-hover tap (mobile) usually hits the router cache. Re-runs on
  // navigation to another v1 page; dedupe keeps multiple switcher
  // instances from multiplying the fetch. Never on admin / non-v1.
  useEffect(() => {
    if (!onV1) return;
    let cancelled = false;
    const warm = () => {
      if (!cancelled) warmAlternate();
    };
    let idleId: number | undefined;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(warm, { timeout: 2_000 });
    } else {
      timerId = setTimeout(warm, 600);
    }
    return () => {
      cancelled = true;
      if (idleId !== undefined && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleId);
      }
      if (timerId !== undefined) clearTimeout(timerId);
    };
    // warmAlternate reads the current pathname/locale; those are the
    // effect's real inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onV1, pathname, activeLocale]);

  function choose(next: Locale) {
    if (next === activeLocale) {
      // Already-active click: re-persist only — no navigation, no
      // loop. On an unprefixed page, refresh solely when the cookie
      // (what middleware/server read) disagrees with the choice, so
      // a desynced body re-syncs; when everything agrees this is a
      // no-op beyond persisting.
      setLocale(next);
      if (prefix === null && readCookieLocale() !== next) router.refresh();
      return;
    }
    setLocale(next);
    if (onV1) {
      const href = targetHref(next, true);
      if (href) {
        // Keep the reader's place; with a hash present, let Next do
        // its anchor jump instead.
        const hasHash = typeof window !== "undefined" && window.location.hash !== "";
        router.push(href, hasHash ? undefined : { scroll: false });
        return;
      }
    }
    // Non-v1 surface: single-URL, cookie-resolved — persist +
    // refresh exactly as before.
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
          onMouseEnter={() => {
            if (option !== activeLocale) warmAlternate();
          }}
          onFocus={() => {
            if (option !== activeLocale) warmAlternate();
          }}
          aria-pressed={option === locale}
          className={`min-h-[32px] rounded-full px-3 font-medium transition motion-fast ${
            option === locale
              ? "bg-primary-strong text-primary-foreground shadow"
              : "text-text-muted hover:text-text-main"
          }`}
        >
          {LOCALE_SELF_NAMES[option]}
        </button>
      ))}
    </div>
  );
}
