/**
 * PWA constants — Agent 12 (Step 30 base).
 * Single source of truth for the manifest paths, service worker
 * caches and the offline shell. Keep values in sync with
 * apps/web/public/sw.js (plain JS, cannot import this file).
 *
 * Manifest CONTENT is dynamic (app/api/pwa-manifest/[segment]):
 * the installed app's name is the merchant's store name from
 * Business Identity, never a hardcoded platform name. The static
 * public/*.webmanifest files are unreferenced neutral fallbacks.
 */

export const STORE_MANIFEST_PATH = "/api/pwa-manifest/store";
export const PWA_LANG = "bn";
/** Neutral chrome (W4) — merchant themes vary, no platform colour. */
export const PWA_THEME_COLOR = "#FFFFFF";
export const PWA_BACKGROUND_COLOR = "#FFFFFF";

export const PWA_START_URL = "/";
export const PWA_SCOPE = "/";
export const PWA_DISPLAY = "standalone" as const;

/**
 * Segment PWAs (wave 58): separate installable apps over existing
 * routes/APIs, each with its OWN dynamic manifest segment and its
 * own scope — the shared service worker (scope "/") already covers
 * them, so there is deliberately no second worker.
 */
export const RIDER_MANIFEST_PATH = "/api/pwa-manifest/rider";
export const RIDER_PWA_START_URL = "/rider";
export const RIDER_PWA_SCOPE = "/rider/";

export const OWNER_MANIFEST_PATH = "/api/pwa-manifest/owner";
export const OWNER_PWA_START_URL = "/owner";
export const OWNER_PWA_SCOPE = "/owner/";

export const WAREHOUSE_MANIFEST_PATH = "/api/pwa-manifest/warehouse";
export const WAREHOUSE_PWA_START_URL = "/warehouse";
export const WAREHOUSE_PWA_SCOPE = "/warehouse/";

export const SERVICE_WORKER_PATH = "/sw.js";
export const OFFLINE_URL = "/offline";

/**
 * Icon paths are PLACEHOLDERS: the PNG files do not exist in the repo
 * yet. A designer/icon step must drop real 192/512 (and maskable 512)
 * PNGs at these exact paths before the PWA is installable in Chrome —
 * until then the manifest validates but install prompts may not fire.
 */
export const PWA_ICONS = [
  { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
  { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
  { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
] as const;

export const PWA_SHORTCUTS = [
  { name: "New Order", shortName: "New Order", url: "/admin/orders?action=new" },
  { name: "Orders", shortName: "Orders", url: "/admin/orders" },
  { name: "Scan", shortName: "Scan", url: "/admin/scan" },
] as const;

/** Bump CACHE_VERSION whenever the offline shell changes. */
export const CACHE_VERSION = "v4";
export const STATIC_CACHE = `advance-ecommerce-static-${CACHE_VERSION}`;
export const PAGE_CACHE = `advance-ecommerce-pages-${CACHE_VERSION}`;

/** URLs precached at SW install: the offline shell only. */
export const PRECACHE_URLS: readonly string[] = [OFFLINE_URL, STORE_MANIFEST_PATH];

/** Path prefixes that must NEVER be cached: all API + auth routes. */
export const NEVER_CACHE_PREFIXES: readonly string[] = ["/api/", "/admin/login"];
