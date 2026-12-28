"use client";

/**
 * CustomerPreferenceSync — account preference server sync (Wave 4C,
 * doc 36, item A2). Mounted once inside the root LocaleProvider.
 *
 * Behaviour (contract in src/customer-auth/preferences.ts):
 *  - On mount it fetches GET /api/v1/public/account/preferences.
 *    401 = guest (or staff): the component goes dormant and every
 *    choice stays in localStorage/cookies exactly as before.
 *  - A saved server doc WINS on load/login: its locale / theme /
 *    numerals values are applied through the existing plumbing
 *    (LocaleProvider.setLocale, the selected_theme cookie +
 *    theme-style-sync helpers, setNumeralScript).
 *  - A customer with NO saved doc gets the wishlist pattern's
 *    first-sync upload: this browser's local choices are PUT once,
 *    so they start following the account from here on.
 *  - Afterwards, local changes write through: the locale / numerals /
 *    theme change events re-read the local snapshot and PUT it when
 *    it differs from the last known server state (debounced). The
 *    echo events fired BY the server-apply itself are suppressed by
 *    an applying flag + the same equality check, so applying never
 *    loops back into a save.
 *
 * Known limit: the root layout does not remount on soft navigation,
 * so a login completed via client-side routing is picked up on the
 * next full page load (the app's login flows navigate fully).
 */
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { LOCALE_CHANGE_EVENT, getStoredLocale, type Locale } from "@/i18n/locale";
import { NUMERALS_CHANGE_EVENT, getNumeralScript, setNumeralScript, type NumeralScript } from "@/lib/numerals";
import { THEME_COOKIE, themeToFullStyleString } from "@/lib/theme-engine";
import type { AppTheme } from "@/lib/themes";
import {
  applyStoreDefaultThemeCss,
  clearThemeCss,
  readSelectedThemeId,
  storeAndApplyThemeCss,
  themeCacheKey,
  THEME_CHANGE_EVENT,
} from "@/components/ui/theme-style-sync";

const PREFS_API_URL = "/api/v1/public/account/preferences";

interface PrefsSnapshot {
  locale: Locale | null;
  themeId: string | null;
  numerals: NumeralScript | null;
}

interface PrefsResponse extends PrefsSnapshot {
  updatedAt: string | null;
}

function localSnapshot(): PrefsSnapshot {
  return {
    locale: getStoredLocale(),
    themeId: readSelectedThemeId(),
    numerals: getNumeralScript(),
  };
}

function sameSnapshot(a: PrefsSnapshot, b: PrefsSnapshot): boolean {
  return a.locale === b.locale && a.themeId === b.themeId && a.numerals === b.numerals;
}

/** Apply a theme pick exactly the way ThemeProvider.setTheme does:
 *  cookie first, then instant CSS from the public catalog when the
 *  theme is found (otherwise ThemeStyleSync resolves the cookie on
 *  the next page load). */
async function applyThemePick(themeId: string | null): Promise<void> {
  if (themeId === null) {
    document.cookie = `${THEME_COOKIE}=; path=/; max-age=0; SameSite=Lax`;
    clearThemeCss();
    void applyStoreDefaultThemeCss();
    return;
  }
  document.cookie = `${THEME_COOKIE}=${themeId}; path=/; max-age=31536000; SameSite=Lax`;
  try {
    const res = await fetch("/api/v1/themes", { cache: "no-store" });
    const json = (await res.json()) as {
      data?: AppTheme[];
      meta?: { storeDefaultTheme?: AppTheme | null };
    };
    const theme =
      (json.data ?? []).find((t) => t.id === themeId) ??
      (json.meta?.storeDefaultTheme?.id === themeId ? json.meta.storeDefaultTheme : null);
    if (theme) storeAndApplyThemeCss(themeCacheKey(theme), themeToFullStyleString(theme));
  } catch {
    // Cookie is set — ThemeStyleSync resolves it on the next load.
  }
}

export default function CustomerPreferenceSync() {
  const { setLocale } = useLocale();
  const pathname = usePathname();
  const modeRef = useRef<"unknown" | "guest" | "customer">("unknown");
  const serverRef = useRef<PrefsSnapshot | null>(null);
  const applyingRef = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Speed wave S3: this sync serves CUSTOMER storefront accounts —
    // on /admin paths it must not fire the preferences fetch (staff
    // sessions 401 there anyway) nor the /api/v1/themes fetch a
    // saved theme pick would trigger. Admin locale/theme handling
    // is server-driven and never depended on this component. The
    // effect re-runs if the visitor soft-navigates from an admin
    // path to a storefront path, so the sync still starts then.
    if (pathname?.startsWith("/admin")) return;
    let cancelled = false;

    const putSnapshot = async (snapshot: PrefsSnapshot): Promise<void> => {
      try {
        const res = await fetch(PREFS_API_URL, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(snapshot),
        });
        if (res.status === 401) {
          modeRef.current = "guest";
          return;
        }
        if (!res.ok) return; // Next change event retries.
        const body = (await res.json()) as { data: PrefsResponse };
        serverRef.current = {
          locale: body.data.locale,
          themeId: body.data.themeId,
          numerals: body.data.numerals,
        };
      } catch {
        // Offline / network failure — local choices stand; the next
        // change retries the write-through.
      }
    };

    const writeThrough = (): void => {
      if (modeRef.current !== "customer" || applyingRef.current) return;
      const snapshot = localSnapshot();
      if (serverRef.current !== null && sameSnapshot(snapshot, serverRef.current)) return;
      if (debounceRef.current !== null) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        void putSnapshot(snapshot);
      }, 400);
    };

    const applyServer = (prefs: PrefsResponse): void => {
      applyingRef.current = true;
      serverRef.current = { locale: prefs.locale, themeId: prefs.themeId, numerals: prefs.numerals };
      if (prefs.locale !== null) setLocale(prefs.locale);
      if (prefs.numerals !== null) setNumeralScript(prefs.numerals);
      void applyThemePick(prefs.themeId);
      // The setters above dispatch their change events synchronously;
      // release the guard on the next tick so those echoes are eaten.
      setTimeout(() => {
        applyingRef.current = false;
      }, 0);
    };

    const initialSync = async (): Promise<void> => {
      let res: Response;
      try {
        res = await fetch(PREFS_API_URL);
      } catch {
        return; // Offline — local choices stand.
      }
      if (cancelled) return;
      if (res.status === 401) {
        modeRef.current = "guest";
        return;
      }
      if (!res.ok) return;
      modeRef.current = "customer";
      const body = (await res.json()) as { data: PrefsResponse };
      if (cancelled) return;
      if (body.data.updatedAt !== null) {
        applyServer(body.data);
      } else {
        // First sync for this account: upload this browser's local
        // choices (only when there ARE choices worth following).
        const snapshot = localSnapshot();
        if (snapshot.locale !== null || snapshot.themeId !== null || snapshot.numerals === "bn") {
          await putSnapshot(snapshot);
        } else {
          serverRef.current = { locale: null, themeId: null, numerals: null };
        }
      }
    };

    void initialSync();
    window.addEventListener(LOCALE_CHANGE_EVENT, writeThrough);
    window.addEventListener(NUMERALS_CHANGE_EVENT, writeThrough);
    window.addEventListener(THEME_CHANGE_EVENT, writeThrough);
    return () => {
      cancelled = true;
      window.removeEventListener(LOCALE_CHANGE_EVENT, writeThrough);
      window.removeEventListener(NUMERALS_CHANGE_EVENT, writeThrough);
      window.removeEventListener(THEME_CHANGE_EVENT, writeThrough);
      if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    };
    // setLocale is stable (useCallback in LocaleProvider); the sync
    // intentionally runs once per mount — plus once more whenever
    // the pathname crosses the /admin boundary (see the gate above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  return null;
}
