import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getBusinessIdentity } from "@/identity/business-identity";
import { displayStoreName } from "@/identity/types";
import { pick } from "@/i18n/locale";
import { ADMIN_STRINGS } from "@/admin/strings";
import {
  ADMIN_NAV,
  filterNavByPermissions,
  filterNavForViewer,
  groupBySection,
} from "@/admin-nav/config";
import { getAdminSessionUser } from "@/lib/page-auth";
import type { PermissionKey } from "@/lib/rbac";
import { featureFlags } from "@/lib/feature-flags";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { AdminCommandPaletteLazy } from "./command-palette-lazy";
import { getRequestLocale } from "@/i18n/server";
import { Sidebar } from "@/admin-shell/Sidebar";
import { Topbar } from "@/admin-shell/Topbar";
import { MobileNav } from "@/admin-shell/MobileNav";
import { MOBILE_NAV_ITEMS } from "@/admin-shell/nav-utils";
import { PresenceHeartbeatGlobal } from "./presence-heartbeat";

// Navigation comes from src/admin-nav/config.ts (single source).
// RBAC fix wave W1 (2026-12-10, audit C-1): this layout now REALLY
// validates the session (below) — the middleware gate only checks
// that an admin_session cookie is present, which any forged value
// satisfies, so before this wave every server-rendered admin page
// was effectively unauthenticated. An invalid session redirects to
// the login page before any child renders. On top of that, each
// data-bearing page enforces its own permission via
// checkPagePermission (src/lib/page-auth.ts), and the nav below is
// filtered by the viewer's permissions as well as by feature
// flags. API routes keep their own independent guards. Flag-gated add-ons whose flag is
// OFF are HIDDEN from the nav entirely for EVERY viewer (dynamic
// sidebar rule, 2026-12-09 — no lock-badge exception, not even for
// holders of the developer-only `feature_flags.activate` permission) —
// resolved live below from the unified flag store, so enabling a flag
// in Admin → Feature Flags makes the item appear on the next render,
// and disabling one removes it. The Feature Flags / Modules items are
// never flag-gated, so the reactivation path always stays visible.
//
// Shell composition (doc 31, D2): this layout stays a thin server
// component — Sidebar / Topbar / MobileNav live in src/admin-shell/,
// with the interactive islands (sidebar collapse, mobile drawer, ⌘K
// palette, switchers) as small client components inside them.


/**
 * Admin document title — the MERCHANT's store name, never the
 * platform's. The dashboard tab reads "<Store> — অ্যাডমিন/Admin";
 * child pages that set their own title get the same store suffix
 * through the template (mirroring the root layout's shape). The
 * login segment overrides with its own bare title, which this
 * template then suffixes exactly once.
 */
export async function generateMetadata(): Promise<Metadata> {
  const [locale, identity] = await Promise.all([
    getRequestLocale(),
    getBusinessIdentity().catch(() => null),
  ]);
  const store = displayStoreName(identity?.storeName, locale);
  const adminLabel = pick(locale, ADMIN_STRINGS).admin;
  return {
    title: {
      // absolute (not default): a plain default string would ALSO
      // pass through this segment's own template and double the
      // store name in the tab.
      absolute: `${store} — ${adminLabel}`,
      template: `%s | ${store}`,
    },
  };
}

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
  // flag list is still computed only after hydration lands.
  const localePromise = getRequestLocale();
  const offFeatureFlagsPromise = (async (): Promise<string[]> => {
    // Live off-flag set: hydrate the DB flag source (TTL-cached,
    // cheap on repeat renders) and collect the nav flags that are
    // currently OFF. Passed down as a plain serialisable list; the
    // layout filters OFF items out of the nav entirely with it
    // (filterNavForViewer in src/admin-nav/config.ts), and the
    // renderers additionally receive it for isLockedAddOnNow.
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
  // Real session validation (W1): started alongside the other two
  // reads so it costs no extra serial latency (validateSessionToken
  // is memoised 30 s per token hash). A missing/invalid/forged
  // session never reaches the shell or any page below it.
  const sessionUserPromise = getAdminSessionUser();
  // Merchant identity for the shell brand lockup (sidebar / topbar /
  // mobile drawer): the store's own name + logo, resolved in the
  // same parallel batch. Fail-soft — an identity read problem must
  // never take the admin down; the lockup falls back to the neutral
  // "আমার দোকান / My Store" name and monogram tile.
  const identityPromise = getBusinessIdentity().catch(() => null);
  const [locale, offFeatureFlags, sessionUser, identity] = await Promise.all([
    localePromise,
    offFeatureFlagsPromise,
    sessionUserPromise,
    identityPromise,
  ]);
  const brand = {
    storeName: identity?.storeName ?? "",
    logoUrl: identity?.logoUrl ?? "",
  };
  if (!sessionUser) {
    redirect(`/admin/login?next=${encodeURIComponent(pathname)}`);
  }
  // Nav visibility = feature-flag rule (2026-12-09, unchanged: an
  // OFF flag hides the item for EVERY viewer) INTERSECTED with the
  // permission rule (W1): an item whose declared permission the
  // viewer's role lacks is hidden too. Before W1 the permission
  // filter existed in config.ts but was never called — every staff
  // member saw every nav item.
  const offFlagSet = new Set(offFeatureFlags);
  const grantedPermissions = sessionUser.permissions as PermissionKey[];
  const visibleNavItems = filterNavByPermissions(
    grantedPermissions,
    filterNavForViewer(ADMIN_NAV, offFlagSet),
  );
  const navGroups = groupBySection(visibleNavItems);
  const visibleMobileItems = filterNavByPermissions(
    grantedPermissions,
    filterNavForViewer(MOBILE_NAV_ITEMS, offFlagSet),
  );

  return (
    <div className="min-h-screen bg-bg-app text-text-main">
      {/* ⌘K palette, lazy (admin perf wave B1): only the eager
          listener shim in command-palette-lazy.tsx mounts here; the
          palette chunk loads on the first ⌘K / topbar-trigger press,
          which still opens it on that first press. */}
      <AdminCommandPaletteLazy
        offFeatureFlags={offFeatureFlags}
        permissions={sessionUser.permissions}
      />
      {/* Doc 35 wave 2 (guidelines P1): skip-to-content — the first
          focusable element in the shell, visually hidden until it
          receives keyboard focus, jumping past the sidebar + topbar
          straight to <main id="main-content"> below. */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-xl focus:bg-primary-strong focus:px-4 focus:py-2.5 focus:text-small focus:font-semibold focus:text-white focus:shadow-lift focus:outline-none focus:ring-2 focus:ring-ring/30"
      >
        {locale === "bn" ? "মূল কন্টেন্টে যান" : "Skip to main content"}
      </a>
      {/* Staff presence heartbeat for the current /admin path
          (renders nothing; auth screens returned above, so they
          never heartbeat). */}
      <PresenceHeartbeatGlobal />
      <div className="flex">
        <Sidebar groups={navGroups} pathname={pathname} locale={locale} offFeatureFlags={offFeatureFlags} brand={brand} />
        {/* Content column */}
        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar
            pathname={pathname}
            locale={locale}
            brand={brand}
            showQuickPos={!offFlagSet.has("module.pos")}
          />
          <main id="main-content" className="min-w-0 flex-1 px-4 py-6 pb-24 sm:px-6 md:pb-8">
            <div className="mx-auto w-full max-w-[1440px]">{children}</div>
          </main>
        </div>
      </div>

      <MobileNav groups={navGroups} mobileItems={visibleMobileItems} pathname={pathname} offFeatureFlags={offFeatureFlags} brand={brand} />
    </div>
  );
}
