"use client";

/**
 * Unified language system (doc 30) — client context.
 *
 * Mounted once in the root layout with the SERVER-resolved locale
 * (visitor cookie override → store default). On mount it re-reads the
 * stored choice (localStorage may hold a choice the cookie lost) and
 * adopts it; it then listens for the same-tab change event and the
 * cross-tab `storage` event so every mounted surface switches together —
 * that "everything switches at once" behaviour is the whole point.
 *
 * Adoption happens in a layout effect (before paint), not a passive
 * effect, so a visitor whose stored choice differs from the SSR
 * default never sees a flash of the wrong language in the shell /
 * client pages (live audit 2026-12-28). The first client render still
 * matches the SSR HTML exactly — the correction lands pre-paint, so
 * there is no hydration mismatch.
 *
 * URL prefix wins (2026-12-28): this root provider also wraps the
 * shell (header/footer/strips), which lives OUTSIDE the pinned
 * /[locale]/ provider. On a /bn/... or /en/... page the URL is the
 * language for the body, so it is the language for the shell too —
 * a stored preference must not flip the chrome against the URL
 * (that was the "/en/blog body English, shell Bangla" fight). The
 * prefix is also persisted via setStoredLocale, consistent with the
 * middleware pinning the ae-locale cookie to the prefix: visiting a
 * prefixed URL adopts that language as the visitor's choice, so
 * unprefixed pages afterwards agree with it. Unprefixed pages
 * (admin included) keep the stored-choice behaviour unchanged.
 *
 * `setLocale` persists the choice (cookie + localStorage via
 * setStoredLocale) and updates state; components re-render in the new
 * language without a reload. On a prefixed page it persists but does
 * NOT flip state against the URL — the switcher navigates to the new
 * prefix and the pathname sync below (or the pinned remount) applies
 * it there.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  LOCALE_CHANGE_EVENT,
  LOCALE_COOKIE,
  LOCALE_STORAGE_KEY,
  getStoredLocale,
  matchLocalePrefix,
  normalizeLocale,
  pick,
  setStoredLocale,
  type Locale,
} from "./locale";
import { COMMON_STRINGS, type CommonStrings } from "./dictionaries";

interface LocaleContextValue {
  locale: Locale;
  isBn: boolean;
  setLocale: (locale: Locale) => void;
  /** The shared dictionary (src/i18n/dictionaries.ts) for the active locale. */
  t: CommonStrings;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

/** useLayoutEffect warns during SSR; on the server it is a no-op
 *  passive effect, on the client it runs before paint. */
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** The ae-locale cookie's locale, or null — used to spot a stored
 *  choice the cookie lost (localStorage kept it, cookie did not). */
function readCookieLocale(): Locale | null {
  try {
    const match = document.cookie.match(new RegExp(`(?:^|; )${LOCALE_COOKIE}=([^;]*)`));
    return match ? normalizeLocale(decodeURIComponent(match[1] ?? "")) : null;
  } catch {
    return null;
  }
}

export function LocaleProvider({
  defaultLocale,
  pinned = false,
  children,
}: {
  /** Server-resolved locale (cookie override → store default). */
  defaultLocale: Locale;
  /**
   * Pin the context to `defaultLocale`: skip the mount-time adoption
   * of the stored choice and ignore later change/storage events. Used
   * by the /[locale]/ segment layout, where the URL IS the language —
   * a stored preference from another surface must never flip the
   * chrome against the URL. `setLocale` still persists (the switcher
   * on a prefixed page persists, then navigates to the new prefix,
   * which remounts this provider pinned to that locale).
   */
  pinned?: boolean;
  children: ReactNode;
}) {
  const [locale, setLocaleState] = useState<Locale>(defaultLocale);
  const pathname = usePathname();
  const router = useRouter();
  const urlPrefix = pathname ? matchLocalePrefix(pathname) : null;
  // Latest prefix for the event listeners / setLocale, which must not
  // re-subscribe or change identity on every navigation.
  const urlPrefixRef = useRef<Locale | null>(urlPrefix);
  urlPrefixRef.current = urlPrefix;

  // Mount-time adoption, before paint: URL prefix first, then the
  // stored choice. Runs once — later navigations are handled by the
  // pathname sync below, later choices by setLocale / the listeners.
  useIsomorphicLayoutEffect(() => {
    if (pinned) return;
    const prefix = urlPrefixRef.current;
    if (prefix !== null) {
      // URL wins for the shell too; persist it (middleware already
      // pinned the cookie — this aligns localStorage with it).
      if (getStoredLocale() !== prefix) setStoredLocale(prefix);
      setLocaleState(prefix);
      return;
    }
    const stored = getStoredLocale();
    if (stored === null) return;
    setLocaleState(stored);
    if (readCookieLocale() !== stored) {
      // localStorage kept a choice the cookie lost: the server just
      // rendered (and middleware just rewrote) in the store default /
      // stale cookie language. Re-persist and refresh once so server
      // bodies agree with the shell. After the refresh the cookie
      // matches, so this cannot loop; the effect itself runs once.
      setStoredLocale(stored);
      router.refresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Client-side navigation onto a prefixed URL (a shared /en/... link
  // clicked from an unprefixed page, the switcher's prefix push):
  // sync the shell to the URL before paint, persisting as on mount.
  // Navigating OFF a prefix re-adopts the stored choice: normally it
  // equals the prefix just persisted, so nothing changes — but if
  // another tab changed the choice while this tab sat on a prefixed
  // page (its storage event was ignored above, URL wins), the stored
  // choice and the cookie now agree with each other, not with this
  // tab's state, and the unprefixed body will render in it.
  useIsomorphicLayoutEffect(() => {
    if (pinned) return;
    if (urlPrefix !== null) {
      if (getStoredLocale() !== urlPrefix) setStoredLocale(urlPrefix);
      setLocaleState((current) => (current === urlPrefix ? current : urlPrefix));
      return;
    }
    const stored = getStoredLocale();
    if (stored !== null && stored !== locale) setLocaleState(stored);
  }, [pinned, urlPrefix, locale]);

  useEffect(() => {
    if (pinned) return;
    const onChange = () => {
      // On a prefixed page the URL wins — a stored-choice change
      // (another surface, preference sync) must not flip the shell
      // against the body. The switcher's own change is applied by
      // the navigation to the new prefix.
      if (urlPrefixRef.current !== null) return;
      const next = getStoredLocale();
      if (next !== null) setLocaleState(next);
    };
    const onStorage = (event: StorageEvent) => {
      if (urlPrefixRef.current !== null) return;
      if (event.key === LOCALE_STORAGE_KEY) {
        const next = normalizeLocale(event.newValue);
        if (next !== null) setLocaleState(next);
      }
    };
    window.addEventListener(LOCALE_CHANGE_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(LOCALE_CHANGE_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
    // `pinned` is fixed for a mounted provider's lifetime.
  }, [pinned]);

  const setLocale = useCallback((next: Locale) => {
    setStoredLocale(next);
    // Prefixed page: persist only — state follows the URL until the
    // navigation to the new prefix lands (pathname sync above, or
    // the pinned provider remounting). Flipping state here would put
    // the shell in the new language around a body still in the old.
    const prefix = urlPrefixRef.current;
    if (prefix === null || prefix === next) setLocaleState(next);
  }, []);

  return (
    <LocaleContext.Provider
      value={{ locale, isBn: locale === "bn", setLocale, t: pick(locale, COMMON_STRINGS) }}
    >
      {children}
    </LocaleContext.Provider>
  );
}

export function useLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (ctx === null) {
    throw new Error("useLocale must be used inside <LocaleProvider> (mounted in the root layout)");
  }
  return ctx;
}
