import { NextResponse, type NextRequest } from "next/server";
import {
  MAINTENANCE_PREVIEW_COOKIE,
  decideMaintenanceGate,
  parseMaintenanceConfig,
  renderMaintenanceHtml,
  type MaintenanceConfig,
} from "./src/privacy/maintenance-core";
import {
  LOCALE_COOKIE,
  isLocale,
  isV1Surface,
  localePath,
  matchLocalePrefix,
  normalizeLocale,
  stripLocalePrefix,
  type Locale,
} from "./src/i18n/locale";
import { decideAdminApiEdge } from "./src/security/admin-api-edge";

// Admin protection (edge, cookie-presence only):
// - /dashboard -> /admin redirect
// - /admin/* (except /admin/login) requires an admin_session cookie.
//   This presence check is NOT the security boundary by itself (any
//   cookie value passes it — middleware cannot validate tokens
//   against the DB at the edge). The real page boundary is the
//   admin layout (app/admin/layout.tsx), which validates the
//   session server-side via getAdminSessionUser and redirects to
//   /admin/login when it is missing/invalid/forged, plus a
//   per-page permission gate (checkPagePermission in
//   src/lib/page-auth.ts) on every data-bearing page — RBAC fix
//   wave W1, 2026-12-10 (audit C-1). Every admin API route and
//   Server Action must still validate the session server-side with
//   validateSessionToken + requirePermission (src/lib/auth.ts / rbac.ts).
//   Middleware only prevents unauthenticated page shells from rendering.
// - /admin is noindex via robots handling in the admin layout metadata.
// /admin/accept-invite is public for the same reason as login: the
// invitee has no session yet — the one-time invite token is the
// credential, validated server-side by the accept API.
//
// Admin API (Wave E, audit item 13): the matcher also covers
// /api/v1/admin/* and the branch at the top of middleware() applies
// the same presence-only idea in API form — no admin_session cookie
// => 401 JSON (never a login redirect); cookie present => straight
// through to the route's own validation. Exclusions (pre-session auth
// routes, device-token SMS ingest) are enumerated with evidence in
// src/security/admin-api-edge.ts.
const PUBLIC_ADMIN_PATHS = ["/admin/login", "/admin/accept-invite"];

/* ------------------------------------------------------------------ */
/* Maintenance mode (ADV-29 — src/privacy/maintenance*.ts)             */
/*                                                                     */
/* Middleware runs on the edge and CANNOT read the DB Settings       */
/* store, and this codebase has no settings-in-middleware pattern    */
/* (feature flags resolve server-side). So the gate polls the        */
/* app's own public GET /api/v1/public/site-status (which reads the  */
/* `site.maintenance` Setting server-side) with an in-isolate TTL    */
/* cache, and FAILS OPEN: any fetch/parse problem means "not in      */
/* maintenance" — a broken probe must never take the store down.     */
/* The probe has a hard 400ms timeout so a hung site-status route    */
/* cannot stall page loads, and a failed probe is negatively cached */
/* for 30s so an outage doesn't turn into a probe per request.      */
/* Toggling in Admin > Settings > Privacy takes effect within the   */
/* TTL (120s) plus the settings cache. The block/pass policy itself */
/* is the pure decideMaintenanceGate() from maintenance-core.        */
/* ------------------------------------------------------------------ */

const MAINTENANCE_CACHE_TTL_MS = 120_000;
const MAINTENANCE_FAILURE_CACHE_TTL_MS = 30_000;
const MAINTENANCE_PROBE_TIMEOUT_MS = 400;
let maintenanceCache: { at: number; config: MaintenanceConfig } | null = null;
let maintenanceProbeFailedAt: number | null = null;
/** Store default locale, captured from the same site-status probe
 *  (SEO wave 2 — the locale rewrite below needs it). Null until a
 *  probe succeeds; consumers fall back to env / "bn". */
let probedDefaultLocale: { at: number; locale: Locale } | null = null;

async function fetchMaintenanceConfig(origin: string): Promise<MaintenanceConfig | null> {
  const now = Date.now();
  if (maintenanceCache !== null && now - maintenanceCache.at < MAINTENANCE_CACHE_TTL_MS) {
    return maintenanceCache.config;
  }
  if (
    maintenanceProbeFailedAt !== null &&
    now - maintenanceProbeFailedAt < MAINTENANCE_FAILURE_CACHE_TTL_MS
  ) {
    return null;
  }
  try {
    const res = await fetch(`${origin}/api/v1/public/site-status`, {
      headers: { "x-maintenance-probe": "1" },
      signal: AbortSignal.timeout(MAINTENANCE_PROBE_TIMEOUT_MS),
    });
    if (!res.ok) {
      maintenanceProbeFailedAt = now;
      return null;
    }
    const body = (await res.json()) as {
      data?: {
        maintenance?: { enabled?: unknown; messageBn?: unknown; messageEn?: unknown };
        defaultLocale?: unknown;
      };
    };
    const m = body.data?.maintenance;
    if (!m) {
      maintenanceProbeFailedAt = now;
      return null;
    }
    if (isLocale(body.data?.defaultLocale)) {
      probedDefaultLocale = { at: now, locale: body.data.defaultLocale };
    }
    // Rebuild the stored-doc shape and reuse the one parser, so the
    // middleware can never drift from the server-side semantics.
    const config = parseMaintenanceConfig(
      JSON.stringify({
        enabled: m.enabled === true,
        message_bn: typeof m.messageBn === "string" ? m.messageBn : "",
        message_en: typeof m.messageEn === "string" ? m.messageEn : "",
      }),
    );
    maintenanceCache = { at: now, config };
    maintenanceProbeFailedAt = null;
    return config;
  } catch {
    maintenanceProbeFailedAt = now;
    return null;
  }
}

/** Store default locale for the unprefixed-URL rewrite: the probed
 *  value when fresh, else DEFAULT_LOCALE env, else "bn" (the same
 *  fallback chain getStoreDefaultLocale documents, minus the DB —
 *  the probe IS the DB read, via site-status). */
async function fetchDefaultLocale(origin: string): Promise<Locale> {
  if (
    probedDefaultLocale !== null &&
    Date.now() - probedDefaultLocale.at < MAINTENANCE_CACHE_TTL_MS
  ) {
    return probedDefaultLocale.locale;
  }
  // Populate the probe cache (shared with the maintenance gate);
  // failures fail open to the env/built-in fallback.
  await fetchMaintenanceConfig(origin);
  if (probedDefaultLocale !== null) return probedDefaultLocale.locale;
  const envLocale = process.env.DEFAULT_LOCALE;
  return isLocale(envLocale) ? envLocale : "bn";
}

/* ------------------------------------------------------------------ */
/* Locale-prefixed storefront (SEO wave 2, 2026-12-06)                 */
/*                                                                     */
/* The indexable "v1" surfaces — home, PDP, category landings,       */
/* brand landings + /brands index (2026-12-09), shop (2026-12-19),
* blog, CMS pages,     */
/* FAQ, stores — also live under /bn/... and /en/... so              */
/* each language version is crawlable with its own canonical +       */
/* hreflang cluster. The rules, applied AFTER the admin branches     */
/* and the maintenance-gate decision (which is always made on the    */
/* ORIGINAL pathname):                                               */
/*  (a) prefixed v1 surface → pass through; pin the ae-locale        */
/*      cookie to the prefix so client surfaces agree with the URL.  */
/*  (b) prefixed NON-v1 surface (e.g. /en/cart) → 308 to the         */
/*      unprefixed path (those surfaces stay single-URL) + cookie.   */
/*  (c) unprefixed v1 surface → internal rewrite to                  */
/*      /<visitor-locale><path>, where the visitor locale is their   */
/*      valid ae-locale cookie when present, else the store          */
/*      default. Crawlers / first-time visitors (no cookie) keep     */
/*      getting exactly what they got before — the store default —   */
/*      so canonical + hreflang behaviour is unchanged; a returning  */
/*      visitor who picked English gets the English body at the      */
/*      unprefixed URL too, instead of an English shell around a     */
/*      Bangla body (live audit 2026-12-28). The rewrite response     */
/*      carries `Vary: Cookie` so shared caches never serve one      */
/*      visitor's language to another.                               */
/* /admin, /api and dotted files never reach here (matcher + the     */
/* branches above).                                                  */
/* ------------------------------------------------------------------ */

/* isV1Surface lives in src/i18n/locale.ts — shared with the
 * LanguageSwitcher, which pushes + prefetches the alternate-locale
 * URL on exactly these surfaces (2026-12-29 switch-lag wave). */

/** Cookie attributes mirroring setStoredLocale (src/i18n/locale.ts):
 *  1-year, path=/, samesite=lax, JS-readable (no httpOnly — the
 *  client language bootstrap reads it). */
const LOCALE_COOKIE_ATTRS = {
  path: "/",
  maxAge: 60 * 60 * 24 * 365,
  sameSite: "lax",
} as const;

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Admin API edge gate (Wave E, audit item 13): /api/v1/admin/* now
  // matches middleware (see config below) and gets a cookie-PRESENCE
  // check — no admin_session cookie at all => 401 JSON at the edge,
  // in the API envelope, never an HTML login redirect. Requests with
  // the cookie pass straight through; the route still performs full
  // session validation + permission checks (the edge never trusts the
  // cookie value). The pre-session auth routes and the device-token
  // SMS ingest stay reachable — the full exclusion rationale lives in
  // src/security/admin-api-edge.ts. Passing requests return here so
  // API traffic keeps its pre-gate behaviour exactly (no maintenance
  // gate, no locale rewrite, no x-pathname header — middleware simply
  // did not run for api/ before this wave).
  if (pathname === "/api/v1/admin" || pathname.startsWith("/api/v1/admin/")) {
    const decision = decideAdminApiEdge({
      pathname,
      method: req.method,
      hasSessionCookie: req.cookies.has("admin_session"),
      hasAuthorizationHeader: req.headers.has("authorization"),
    });
    if (decision === "reject") {
      return NextResponse.json(
        { error: { code: "UNAUTHENTICATED", message: "Admin login required." } },
        { status: 401 },
      );
    }
    return NextResponse.next();
  }

  if (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) {
    const target = pathname.replace(/^\/dashboard/, "/admin");
    return NextResponse.redirect(new URL(target, req.url));
  }
  if (pathname.startsWith("/admin") && !PUBLIC_ADMIN_PATHS.some((p) => pathname === p)) {
    const hasSession = req.cookies.has("admin_session");
    if (!hasSession) {
      const loginUrl = new URL("/admin/login", req.url);
      loginUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(loginUrl);
    }
  }

  // Maintenance gate — storefront PAGE paths only. The matcher
  // excludes /api/* from this catch-all (the admin API prefix has its
  // own matcher entry but returns from the edge-gate branch above,
  // before this point), as well as _next and dotted asset paths;
  // /admin and
  // /dashboard returned or passed above and are never gated (admin
  // keeps full access, including the login). A signed-in admin can
  // preview the live storefront via ?preview=1, which sets a
  // short-lived preview cookie (cookie-presence only — the same
  // documented edge limit as the admin gate above).
  let setPreviewCookie = false;
  if (!pathname.startsWith("/admin")) {
    const config = await fetchMaintenanceConfig(req.nextUrl.origin);
    if (config !== null && config.enabled) {
      const decision = decideMaintenanceGate({
        config,
        pathname,
        hasAdminSessionCookie: req.cookies.has("admin_session"),
        hasPreviewCookie: req.cookies.get(MAINTENANCE_PREVIEW_COOKIE)?.value === "1",
        previewParam: req.nextUrl.searchParams.get("preview") === "1",
      });
      if (decision.action === "block") {
        return new NextResponse(renderMaintenanceHtml(config), {
          status: 503,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Retry-After": "3600",
            "X-Robots-Tag": "noindex",
            "Cache-Control": "no-store",
          },
        });
      }
      if (decision.action === "pass_set_preview") setPreviewCookie = true;
    }
  }

  // Expose the pathname so layouts can adapt (the admin layout renders
  // a bare auth screen for /admin/login instead of the full shell).
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-pathname", pathname);

  const finish = (res: NextResponse): NextResponse => {
    if (setPreviewCookie) {
      res.cookies.set(MAINTENANCE_PREVIEW_COOKIE, "1", {
        httpOnly: true,
        path: "/",
        sameSite: "lax",
        maxAge: 2 * 60 * 60,
      });
    }
    return res;
  };

  // Prefetch requests must NEVER pin the locale cookie (2026-12-29):
  // the LanguageSwitcher prefetches the ALTERNATE locale's URL so a
  // switch resolves from the router cache — if that prefetch's
  // Set-Cookie landed, the cookie would flip to a language the
  // visitor has not chosen yet, and their next unprefixed page would
  // render in it around a shell in the old language. Real
  // navigations (no prefetch header) pin exactly as before.
  const isPrefetch =
    req.headers.get("next-router-prefetch") === "1" ||
    req.headers.get("purpose") === "prefetch";

  // Auth aliases (2026-12-19): customer auth lives at /account
  // (OTP + password); /login, /register, /forgot-password 404'd.
  // Redirect permanently, preserving query; a locale-prefixed alias
  // (/en/login) also pins the locale cookie like rule (b) below.
  const AUTH_ALIASES = ["/login", "/register", "/forgot-password"];
  const aliasPrefix = matchLocalePrefix(pathname);
  const aliasPath = aliasPrefix !== null ? stripLocalePrefix(pathname) : pathname;
  if (AUTH_ALIASES.includes(aliasPath)) {
    const target = req.nextUrl.clone();
    target.pathname = "/account";
    const res = NextResponse.redirect(target, 308);
    if (aliasPrefix !== null && !isPrefetch) {
      res.cookies.set(LOCALE_COOKIE, aliasPrefix, LOCALE_COOKIE_ATTRS);
    }
    return finish(res);
  }

  // Locale handling — LAST, after every decision above was made on
  // the original pathname.
  const prefix = matchLocalePrefix(pathname);
  if (prefix !== null) {
    const unprefixed = stripLocalePrefix(pathname);
    if (isV1Surface(unprefixed)) {
      // (a) Prefixed v1 surface: render as-is; pin the visitor's
      // locale cookie to the URL's language (not on prefetch — see
      // isPrefetch above).
      const res = NextResponse.next({ request: { headers: requestHeaders } });
      if (!isPrefetch) res.cookies.set(LOCALE_COOKIE, prefix, LOCALE_COOKIE_ATTRS);
      return finish(res);
    }
    // (b) Prefixed non-v1 surface: the surface stays single-URL —
    // permanently redirect to the unprefixed path (query preserved),
    // still pinning the cookie so the visitor keeps the language.
    const target = req.nextUrl.clone();
    target.pathname = unprefixed;
    const res = NextResponse.redirect(target, 308);
    if (!isPrefetch) res.cookies.set(LOCALE_COOKIE, prefix, LOCALE_COOKIE_ATTRS);
    return finish(res);
  }
  if (isV1Surface(pathname)) {
    // (c) Unprefixed v1 surface: rewrite internally to the visitor's
    // chosen locale segment (valid ae-locale cookie), else the store
    // default's. No cookie (crawlers, first visit) → the default
    // locale's page, byte-identical to what this URL served before.
    // With a cookie, internal links that drop the /en|/bn prefix land
    // on a body in the chosen language, matching the shell. (The
    // switcher itself now pushes to the prefixed URL on v1 surfaces
    // — prefetched, so it feels instant; this rewrite is what makes
    // every other unprefixed link agree.)
    const visitorLocale = normalizeLocale(req.cookies.get(LOCALE_COOKIE)?.value);
    const rewriteLocale = visitorLocale ?? (await fetchDefaultLocale(req.nextUrl.origin));
    const target = req.nextUrl.clone();
    target.pathname = localePath(rewriteLocale, pathname);
    const res = NextResponse.rewrite(target, { request: { headers: requestHeaders } });
    // The same unprefixed URL now serves different languages per
    // visitor — tell shared caches the response varies by cookie.
    // Append, never clobber a Vary Next itself set.
    res.headers.append("Vary", "Cookie");
    return finish(res);
  }

  return finish(NextResponse.next({ request: { headers: requestHeaders } }));
}

export const config = {
  matcher: [
    "/dashboard",
    "/dashboard/:path*",
    "/admin",
    "/admin/:path*",
    // Admin API edge gate (Wave E): ONLY the admin API prefix enters
    // middleware from api/ — every other API route (public, partner,
    // internal keep-warm, webhooks) stays middleware-free as before,
    // and the catch-all below still excludes api/ entirely.
    "/api/v1/admin",
    "/api/v1/admin/:path*",
    // Storefront pages for the maintenance gate: everything except
    // API routes, Next internals/static assets and dotted file paths
    // (feed.xml, sitemap.xml, robots.txt, images… stay reachable).
    "/((?!api/|_next/|favicon.ico|.*\\..*).*)",
  ],
};
