import { cookies, headers } from "next/headers";
import { ADMIN_NAV, filterNavForViewer, groupBySection } from "@/admin-nav/config";
import { featureFlags } from "@/lib/feature-flags";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { validateSessionToken } from "@/lib/auth";
import { AdminCommandPaletteLazy } from "./command-palette-lazy";
import { getRequestLocale } from "@/i18n/server";
import { Sidebar } from "@/admin-shell/Sidebar";
import { Topbar } from "@/admin-shell/Topbar";
import { MobileNav } from "@/admin-shell/MobileNav";
import { MOBILE_NAV_ITEMS } from "@/admin-shell/nav-utils";
import { PresenceHeartbeatGlobal } from "./presence-heartbeat";

// Navigation comes from src/admin-nav/config.ts (single source).
// Showing an item here is UX only — every admin API route still enforces
// its session + permission server-side. Flag-gated add-ons whose flag is
// OFF are HIDDEN from the nav entirely (client Lite rule, 2026-12-06),
// except for holders of the developer-only `feature_flags.activate`
// permission, who still see them with a lock badge — resolved live
// below from the unified flag store, so enabling a flag in
// Admin → Feature Flags makes the item appear on the next render.
//
// Shell composition (doc 31, D2): this layout stays a thin server
// component — Sidebar / Topbar / MobileNav live in src/admin-shell/,
// with the interactive islands (sidebar collapse, mobile drawer, ⌘K
// palette, switchers) as small client components inside them.


export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // Auth screens (login / 2FA / invite acceptance) render WITHOUT the
  // admin shell: an unauthenticated visitor must never see the
  // navigation or topbar.
  const pathname = (await headers()).get("x-pathname") ?? "";
  if (pathname.startsWith("/admin/login") || pathname.startsWith("/admin/accept-invite")) {
    return (
      <>
        {/* JetBrains Mono (font-mono for IDs / SKUs / data tables) is
            self-hosted app-wide since Wave D (2026-12-06): the root
            layout imports src/styles/fonts.css, whose @font-face faces
            cover every family including JetBrains Mono — no CDN link
            is needed in this shell any more. */}
        <div className="min-h-screen bg-bg-app text-text-main">{children}</div>
      </>
    );
  }

  // Speed wave S5: locale, flag hydration and the session read are
  // independent, but they used to run as three SEQUENTIAL awaits, so
  // a cold render paid setting-resolution + flag-table hydration +
  // session validation one after another (each a Neon round-trip
  // chain at ~224 ms/RTT). They now start together and the render
  // waits for the slowest, not the sum. Results are identical: the
  // flag list is still computed only after hydration lands, and the
  // session branch keeps its fail-closed catch.
  const localePromise = getRequestLocale();
  const offFeatureFlagsPromise = (async (): Promise<string[]> => {
    // Live add-on lock state: hydrate the DB flag source (TTL-cached,
    // cheap on repeat renders) and collect the nav flags that are
    // currently OFF. Passed down as a plain serialisable list; the nav
    // renderers show the lock badge only for items whose flag is in it
    // (isLockedAddOnNow in src/admin-nav/config.ts).
    await ensureDbFeatureFlags();
    return [
      ...new Set(
        ADMIN_NAV.map((item) => item.featureFlag).filter(
          (key): key is string =>
            key !== null && !featureFlags.isFeatureEnabled(key),
        ),
      ),
    ];
  })();
  // Client Lite visibility (2026-12-06): resolve the viewer's own
  // permissions from the session cookie (same validateSessionToken
  // the API guards use). Holders of the developer-only
  // `feature_flags.activate` permission (the platform developer) see
  // disabled modules with their lock badge; everyone else does not
  // see them at all — sidebar, mobile nav and command palette alike.
  // Fail-closed: an unresolvable session hides the disabled modules.
  const canActivateModulesPromise = (async (): Promise<boolean> => {
    try {
      const token = (await cookies()).get("admin_session")?.value;
      const session = token ? await validateSessionToken(token) : null;
      return session?.user.permissions.includes("feature_flags.activate") ?? false;
    } catch {
      return false;
    }
  })();
  const [locale, offFeatureFlags, canActivateModules] = await Promise.all([
    localePromise,
    offFeatureFlagsPromise,
    canActivateModulesPromise,
  ]);
  const offFlagSet = new Set(offFeatureFlags);
  const visibleNavItems = filterNavForViewer(ADMIN_NAV, offFlagSet, canActivateModules);
  const navGroups = groupBySection(visibleNavItems);
  const visibleMobileItems = filterNavForViewer(MOBILE_NAV_ITEMS, offFlagSet, canActivateModules);

  return (
    <div className="min-h-screen bg-bg-app text-text-main">
      {/* ⌘K palette, lazy (admin perf wave B1): only the eager
          listener shim in command-palette-lazy.tsx mounts here; the
          palette chunk loads on the first ⌘K / topbar-trigger press,
          which still opens it on that first press. */}
      <AdminCommandPaletteLazy offFeatureFlags={offFeatureFlags} canActivateModules={canActivateModules} />
      {/* Doc 35 wave 2 (guidelines P1): skip-to-content — the first
          focusable element in the shell, visually hidden until it
          receives keyboard focus, jumping past the sidebar + topbar
          straight to <main id="main-content"> below. */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-xl focus:bg-brand-600 focus:px-4 focus:py-2.5 focus:text-small focus:font-semibold focus:text-white focus:shadow-lift focus:outline-none focus:ring-2 focus:ring-brand-300"
      >
        {locale === "bn" ? "মূল কন্টেন্টে যান" : "Skip to main content"}
      </a>
      {/* Staff presence heartbeat for the current /admin path
          (renders nothing; auth screens returned above, so they
          never heartbeat). */}
      <PresenceHeartbeatGlobal />
      <div className="flex">
        <Sidebar groups={navGroups} pathname={pathname} locale={locale} offFeatureFlags={offFeatureFlags} />
        {/* Content column */}
        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar
            pathname={pathname}
            locale={locale}
            showQuickPos={canActivateModules || !offFlagSet.has("module.pos")}
          />
          <main id="main-content" className="min-w-0 flex-1 px-4 py-6 pb-24 sm:px-6 md:pb-8">
            <div className="mx-auto w-full max-w-[1440px]">{children}</div>
          </main>
        </div>
      </div>

      <MobileNav groups={navGroups} mobileItems={visibleMobileItems} pathname={pathname} offFeatureFlags={offFeatureFlags} />
    </div>
  );
}
