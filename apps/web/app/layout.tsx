import "./globals.css";
// Self-hosted brand fonts (Wave D, 2026-12-06): the @font-face faces
// for Hind Siliguri / Plus Jakarta Sans / Noto Sans Bengali /
// JetBrains Mono live in src/styles/fonts.css over the woff2 files in
// public/fonts/ — no Google Fonts CDN request any more. The family
// names match the --font-* stacks in globals.css and the theme token
// stacks literally, which is why next/font/google (hashed names) is
// still not used.
import "@/styles/fonts.css";
import type { Metadata, Viewport } from "next";
import RegisterSW from "./register-sw";
import TrackingShell from "./tracking-shell";
import StorefrontShell from "./storefront-shell";
import ThemeShell from "@/storefront-shell/ThemeShell";
import ThemeStyleSync from "@/components/ui/theme-style-sync";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { getStoreDefaultLocale } from "@/i18n/server";
import { getStoreSeoDefaults, fallbackDescription } from "@/seo/store";
import { displayStoreName } from "@/identity/types";
import { getBusinessIdentity } from "@/identity/business-identity";
import { getSetting, getSettingsVersion } from "@/lib/settings";
import { versionedAssetUrl } from "@/identity/asset-url";
import { LocaleProvider } from "@/i18n/LocaleProvider";
import CustomerPreferenceSync from "@/customer-auth/preference-sync";

// SEO wave (2026-12-06): the root metadata is generated from the
// STORE's own settings (Admin → Settings → SEO + general.store_name),
// never the platform's name: title template "<page> | <store>",
// the merchant's default description (seo.default_description_* in
// the store default locale, store-name fallback), default OG image
// (seo.default_og_image, else the store logo) and the Google Search
// Console verification token when one is saved. metadataBase comes
// from NEXT_PUBLIC_APP_URL so every page's relative canonical/OG
// URLs resolve absolutely; when the env is unset it stays undefined
// and Next keeps its relative behaviour, exactly as before.
export async function generateMetadata(): Promise<Metadata> {
  const seo = await getStoreSeoDefaults();
  // Wave I1: versioned favicon/OG URLs (?v=<settings updatedAt>)
  // so a replaced-at-same-URL logo/favicon is not served stale
  // from browser/CDN caches.
  const brandingVersion = await getSettingsVersion([
    "branding.logo_url",
    "branding.favicon_url",
    "seo.default_og_image",
  ]);
  const storeName = displayStoreName(seo.storeName, seo.locale);
  const description =
    seo.defaultDescription || fallbackDescription(seo.storeName, seo.locale, seo.tagline);
  const ogImage = versionedAssetUrl(seo.defaultOgImage || seo.logoUrl, brandingVersion);
  return {
    ...(seo.baseUrl ? { metadataBase: new URL(seo.baseUrl) } : {}),
    title: { default: storeName, template: `%s | ${storeName}` },
    description,
    manifest: "/api/pwa-manifest/store",
    // Merchant favicon (branding.favicon_url) server-side — the
    // source of truth, no client swap. Type is left to the browser
    // when a custom URL is set (it may be .ico/.png/.svg); the
    // built-in fallback keeps its known SVG type.
    icons: [
      seo.faviconUrl
        ? { rel: "icon", url: versionedAssetUrl(seo.faviconUrl, brandingVersion) }
        : { rel: "icon", type: "image/svg+xml", url: "/favicon.svg" },
      // iOS home-screen icon (Safari ignores the web manifest's icons).
      { rel: "apple-touch-icon", type: "image/png", url: "/icons/icon-192.png" },
    ],
    openGraph: {
      siteName: storeName,
      title: storeName,
      description,
      type: "website",
      locale: seo.locale === "en" ? "en_US" : "bn_BD",
      // Share-image fallback (W4, 2026-12-19): with no SEO OG image
      // and no logo configured the homepage shipped NO og:image, so
      // Facebook/WhatsApp shares were blank. /opengraph-image is a
      // dynamic next/og route (app/opengraph-image.tsx) rendering
      // the store name — no binary asset needed (snapshot pushes
      // are text-only, a new PNG would never reach production).
      images: [
        ogImage
          ? { url: ogImage }
          : { url: "/opengraph-image", width: 1200, height: 630, alt: storeName },
      ],
    },
    ...(seo.gscVerification ? { verification: { google: seo.gscVerification } } : {}),
    // iOS "Add to Home Screen" behaviour: launch standalone (no Safari
    // chrome) with the store name — the Apple-side half of the customer
    // PWA (see apps/customer-app/README.md). Android/desktop use the web
    // manifest above; theme colour is in the viewport export below.
    appleWebApp: {
      capable: true,
      title: storeName,
      statusBarStyle: "default",
    },
  };
}

// Browser chrome colour for the PWA / mobile browser UI. Neutral
// (W4, 2026-12-19): the old indigo #4F46E5 was a platform default
// that clashed with merchant themes (e.g. Bazaar orange/green);
// white/black chrome matches every theme. Matches the dynamic
// manifest theme_color (app/api/pwa-manifest/[segment]).
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#111111" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Ensure DB feature flags are hydrated for all consumers across the process
  try {
    await ensureDbFeatureFlags();
  } catch {
    // Database unreachable — fallback gracefully to catalogue defaults
  }

  // Unified language system (doc 30): the store default locale comes from
  // the `general.locale` setting (owner-set in Admin → Settings). The
  // visitor's own override lives in the `ae-locale` cookie/localStorage
  // and is adopted client-side by LocaleProvider (plus a pre-paint script
  // below for <html lang>), so this layout still never calls cookies()
  // and pages stay eligible for static rendering / ISR.
  const defaultLocale = await getStoreDefaultLocale();

  // Public identity for the storefront shell's first paint: without
  // it the client shell rendered the fallback store name
  // ("আমার দোকান") in header/footer until its settings fetch
  // resolved. getBusinessIdentity is fail-soft per key ("" when
  // unconfigured/unreachable) and its reads ride the settings memo,
  // so this adds no uncached DB work on a warm isolate. storeBin is
  // deliberately NOT forwarded — it is non-public (admin/invoice).
  const identity = await getBusinessIdentity();
  const brandingVersion = await getSettingsVersion([
    "branding.logo_url",
    "branding.favicon_url",
  ]);
  const initialSettings = {
    storeName: identity.storeName || undefined,
    logoUrl: identity.logoUrl ? versionedAssetUrl(identity.logoUrl, brandingVersion) : undefined,
    faviconUrl: identity.faviconUrl
      ? versionedAssetUrl(identity.faviconUrl, brandingVersion)
      : undefined,
    supportPhone: identity.supportPhone || undefined,
    supportEmail: identity.supportEmail || undefined,
    storeAddress: identity.storeAddress || undefined,
    tagline: identity.tagline || undefined,
    whatsappNumber: identity.whatsappNumber || undefined,
    tradeLicence: identity.tradeLicence || undefined,
    showDeveloperCredit:
      (await getSetting("general.show_developer_credit").catch(() => null)) !== "false",
    socialLinks: identity.socialLinks,
  };

  // Selected-theme CSS is applied entirely on the client (bootstrap
  // script below + ThemeStyleSync) so this layout never calls cookies()
  // and pages stay eligible for static rendering / ISR.

  return (
    <html lang={defaultLocale} suppressHydrationWarning>
      {/* Brand fonts are SELF-HOSTED (Wave D, 2026-12-06): the
          @font-face rules are imported at the top of this layout from
          src/styles/fonts.css and the woff2 files are served from
          public/fonts/ — no Google Fonts CDN round-trip, no print-media
          swap script. font-display: swap in the faces keeps first paint
          on the fallback stack, exactly as the old CDN arrangement did.
          PDFs are unaffected — src/pdf embeds Hind Siliguri from
          base64 data. */}
      <body className="min-h-screen bg-background font-sans text-foreground antialiased selection:bg-ring selection:text-white">
        {/* Speed wave S5: the three bootstrap scripts below used to be
            direct children of <html> (before <body>). <script> is not
            valid there — the browser HTML parser relocates them, the
            served DOM no longer matches React's tree, and hydration of
            the ENTIRE root failed on every page load (React #418/#423),
            leaving shell client islands (admin breadcrumb, sidebar…)
            dependent on whole-root error recovery. They now sit as the
            first children of <body>: valid nesting, and they still run
            during parsing, before any visible content is painted, so
            the no-flash guarantees below are unchanged. */}
        {/* Language bootstrap (doc 30): apply the visitor's stored language
            to <html lang> BEFORE first paint, mirroring the theme bootstrap
            below. Keys must stay in sync with src/i18n/locale.ts. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              // URL locale prefix wins (2026-12-19): /en/... must not
              // paint with the SSR default lang="bn" — the root layout
              // cannot see the [locale] param, so the prefix is read
              // from location before the stored-choice fallback.
              '(function(){try{var p=location.pathname;var l=(p==="/en"||p.indexOf("/en/")===0)?"en":(p==="/bn"||p.indexOf("/bn/")===0)?"bn":null;if(!l){l=localStorage.getItem("advance-ecommerce:locale");if(l!=="bn"&&l!=="en"){var m=document.cookie.match(/(?:^|; )ae-locale=([^;]*)/);l=m?decodeURIComponent(m[1]):null}}if(l==="bn"||l==="en"){document.documentElement.lang=l}}catch(e){}})();',
          }}
        />
        {/* Theme bootstrap (Design v3): apply the stored/system dark-mode
            preference BEFORE first paint so the ThemeToggle never flashes
            light. Must stay in sync with src/components/ui/theme-toggle.tsx
            (same localStorage key "theme", same .dark class on <html>). */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              '(function(){try{var t=localStorage.getItem("theme");if(t==="dark"||(!t&&window.matchMedia("(prefers-color-scheme: dark)").matches)){document.documentElement.classList.add("dark")}}catch(e){}})();',
          }}
        />
        {/* Selected-theme bootstrap: inject the cached theme CSS BEFORE
            first paint so a themed visitor never flashes the default
            tokens. The CSS text is computed by ThemeStyleSync /
            ThemeProvider and cached in localStorage under "ae-theme-css"
            (keys must stay in sync with
            src/components/ui/theme-style-sync.tsx). The injected <style>
            lands in <head> after globals.css, so it overrides default
            tokens without !important. No cache entry = default theme. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              '(function(){try{var css=localStorage.getItem("ae-theme-css");if(css){var s=document.createElement("style");s.setAttribute("data-theme-override","true");s.textContent=css;(document.head||document.documentElement).appendChild(s);}}catch(e){}})();',
          }}
        />
        <RegisterSW />
        <ThemeStyleSync />
        {/* ThemeShell (S3a): resolves the store theme server-side
            (store-global catalog data only — still no cookies() in
            this layout) and mounts the ThemeView context the theme
            slot system consumes. Renders no markup of its own. */}
        <LocaleProvider defaultLocale={defaultLocale}>
          <CustomerPreferenceSync />
          <ThemeShell>
            <StorefrontShell initialSettings={initialSettings}>
              <TrackingShell>{children}</TrackingShell>
            </StorefrontShell>
          </ThemeShell>
        </LocaleProvider>
      </body>
    </html>
  );
}
