"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  AURORA_CART_DRAWER,
  AURORA_SHELL_SLOTS,
  getCartDrawerSlot,
  getShellSlots,
} from "@/themes/client-slot-registry";
import { stripLocalePrefix } from "@/i18n/locale";
import { ThemeBoundary } from "@/themes/theme-boundary";
import { useThemeView } from "@/themes/theme-view";
import { DEFAULT_PACKAGE_ID } from "@/themes/registry";
import { subscribeCartDrawerOpen } from "@/themes/cart-drawer-events";
import type { PublicCategoryNode } from "@/catalog/category-tree";
import type {
  FooterMenuGroup,
  SiteContentConfigured,
  SiteMenuItem,
  StripStartItem,
} from "@/cms/site-content-types";
import type { SocialLinks } from "@/identity/types";
import ResellerRefCapture from "@/reseller/RefCapture";
import AffiliateCapture from "@/loyalty/AffiliateCapture";
import ReferralCapture from "@/loyalty/ReferralCapture";
import dynamic from "next/dynamic";

// Exit-intent popup, lazy-mounted (perf wave, audit item 2): it is
// never visible at first paint — it self-gates on its public config
// fetch and only fires on a desktop exit gesture or a 60s touch
// dwell — so its code splits out of the shell's First Load chunk and
// loads with hydration, long before either trigger can occur. All
// trigger/suppression logic stays inside the component, untouched.
const ExitIntentPopup = dynamic(
  () => import("@/marketing/components/ExitIntentPopup").then((m) => m.ExitIntentPopup),
  { ssr: false },
);

// Install prompt + chat bubble, lazy-mounted (perf wave O1): both are
// fixed-position overlays that render nothing until a browser event
// (beforeinstallprompt) or a user tap summons them, so — like the
// exit-intent popup above — their code splits out of the shell's
// First Load chunk and loads with hydration. All gating logic stays
// inside the components, untouched. The attribution captures below
// deliberately stay STATIC imports: they must run eagerly on first
// paint to capture ?ref= / ?aff= / ?referral= before anything can
// navigate away.
const InstallPrompt = dynamic(() => import("@/pwa/install-prompt"), { ssr: false });
const ChatBubble = dynamic(
  () => import("@/storefront-shell/ChatBubble").then((m) => m.ChatBubble),
  { ssr: false },
);
// Phase 4 vendor presence: the "Sell on <store>" footer strip.
// Self-gating (renders nothing unless the vendor flags are ON —
// it checks GET /api/v1/public/vendor-applications itself), lazy
// like the overlays above so locked installs pay no bundle cost.
const SellStrip = dynamic(
  () => import("@/vendors/SellStrip").then((m) => m.SellStrip),
  { ssr: false },
);
// Phase 7 affiliate discoverability: the "Earn with <store>"
// footer strip. Self-gating like SellStrip (renders nothing unless
// module.loyalty is ON — it checks GET
// /api/v1/public/affiliate/apply itself), lazy for the same reason.
const AffiliateStrip = dynamic(
  () => import("@/loyalty/AffiliateStrip").then((m) => m.AffiliateStrip),
  { ssr: false },
);

// Storefront shell mount (integration for Agent 31): header + footer on
// storefront routes only — never on /admin or /offline. Later, brandName
// can be passed from public settings to both components.
// Design refresh: the header renders a fixed mobile bottom nav, so page
// content gets bottom padding on small screens to keep the footer
// reachable — except on /product/*, where the PDP sticky buy bar owns
// the bottom edge and the nav is hidden (see SiteHeader).
//
// Design v3 (§4 mega menu): categories are loaded from the EXISTING
// public categories API (GET /api/v1/public/categories — force-dynamic,
// the same repository data path the shop/home pages read server-side)
// and passed into SiteHeader for the mega menu. Since Wave 13-2 the
// API returns the category TREE (roots with nested `children`), which
// the mega menu renders as grouped sub-categories. This shell is a client
// component (it needs usePathname), and the middleware only sets
// x-pathname for /admin + /dashboard, so a server-side pathname read
// here would break the /product/* bottom-nav rule — the fetch stays
// client-side against the public API. Until it resolves, `categories`
// stays undefined and SiteHeader shows its loading state (the header
// row itself always renders; no fake categories are ever invented).
const HIDDEN_PREFIXES = ["/admin", "/offline"];

interface SiteContentResponse {
  stripStartItems?: StripStartItem[];
  headerMenu: SiteMenuItem[];
  footerMenu: FooterMenuGroup[];
  // Homepage brands pick (slugs) — the homepage reads it server-side;
  // declared here only so the payload type stays complete. Optional
  // for pre-picker API payloads.
  homeBrandSlugs?: string[];
  configured: SiteContentConfigured;
}

interface PublicSettings {
  storeName?: string;
  logoUrl?: string;
  faviconUrl?: string;
  supportPhone?: string;
  supportEmail?: string;
  storeAddress?: string;
  // Business identity (identity core slice): forwarded to the theme
  // header/footer slots + ChatBubble. The favicon is server-side
  // metadata now (app/layout.tsx) — faviconUrl is kept in the type
  // for payload completeness but no longer swapped client-side.
  tagline?: string;
  whatsappNumber?: string;
  tradeLicence?: string;
  showDeveloperCredit?: boolean;
  socialLinks?: SocialLinks;
  /** Allowlisted settings map (public settings route) — presence
   *  distinguishes a real payload from the error fallback. */
  settings?: Record<string, string>;
}

export default function StorefrontShell({
  children,
  initialSettings,
}: {
  children: ReactNode;
  /**
   * Server-resolved public identity (app/layout.tsx via
   * getBusinessIdentity), so the FIRST paint — and the SSR HTML
   * crawlers/no-JS visitors get — already carries the merchant's
   * real store name/logo/tagline. Without it the shell started
   * with settings=undefined and every theme header/footer rendered
   * the neutral fallback ("আমার দোকান" / "My Store") until the
   * client fetch below resolved, then swapped — a visible
   * wrong-brand flash on every cold load (observed live on bice
   * 2026-12-15: title KIRON, header/footer fallback). The client
   * fetch still runs and refreshes this state, so an admin edit
   * shows up without waiting for a fresh SSR.
   */
  initialSettings?: PublicSettings;
}) {
  const pathname = usePathname();
  // Theme slots (S3a): Header/Footer are resolved from the active
  // package (ThemeView context, mounted server-side by ThemeShell)
  // through the client-safe slot registry — a static-import lookup,
  // never a component passed across the RSC boundary. Per-slot
  // Aurora fallback is built into the registry, and each slot is
  // additionally wrapped in a ThemeBoundary whose fallback is the
  // Aurora slot with the same props, so a throwing theme header or
  // footer degrades to Aurora instead of breaking the page.
  const themeView = useThemeView();
  const slots = getShellSlots(themeView.packageId);
  const Header = slots.Header;
  const Footer = slots.Footer;
  const AuroraHeader = AURORA_SHELL_SLOTS.Header;
  const AuroraFooter = AURORA_SHELL_SLOTS.Footer;
  // CartDrawer slot (S3b): mounted beside the other floating
  // elements with the shell owning its open state. Aurora's drawer
  // is the explicit NullCartDrawer (Theme #1 has no drawer; the
  // header cart links to /cart). Packages with a real drawer (S4a+)
  // open it via the cart-drawer-events subscription below.
  const CartDrawer = getCartDrawerSlot(themeView.packageId);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);

  // Drawer-open requests (S4a): packages that own a drawer ask for
  // it through the cart-drawer-events window event (their header
  // cart action / post-add tap) because they render deep inside the
  // shell and cannot reach this state directly. Aurora never
  // dispatches the event, so this listener is a no-op under Theme
  // #1 — opening state only ever flips for a package whose drawer
  // slot exists to receive it.
  useEffect(() => subscribeCartDrawerOpen(() => setCartDrawerOpen(true)), []);
  const [categories, setCategories] = useState<ReadonlyArray<PublicCategoryNode> | undefined>(undefined);
  const [siteContent, setSiteContent] = useState<SiteContentResponse | undefined>(undefined);
  const [settings, setSettings] = useState<PublicSettings | undefined>(initialSettings);

  // Speed wave S3: the hidden check moves ABOVE the data fetches so
  // they can gate on it — on /admin (and /offline) this shell renders
  // bare children, and it must also FETCH nothing there. Previously
  // the three public-API fetches below fired on every admin page
  // load and their results were thrown away by the hidden branch.
  // The effects depend on `hidden`, so a soft navigation from an
  // admin path to a storefront path starts the fetches then.
  const hidden = HIDDEN_PREFIXES.some((p) => pathname?.startsWith(p));

  useEffect(() => {
    if (hidden) return;
    let live = true;
    fetch("/api/v1/public/settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { success?: boolean; data?: PublicSettings } | null) => {
        if (live && json?.data) {
          // Merge, never blank out: the server-resolved identity
          // (initialSettings) must survive a public-settings payload
          // whose identity fields come back empty (stale CDN copy /
          // transient read failure) — otherwise header/footer revert
          // to the "আমার দোকান" fallback after first paint.
          const fetched = json.data;
          setSettings((prev) => {
            if (!prev) return fetched;
            // Wave I1: a TRUSTED payload (real settings map present)
            // reporting an explicitly empty logo/favicon means the
            // owner REMOVED it — clear the old one instead of
            // resurrecting it forever. The error fallback (empty
            // map, everything blank) stays untrusted, so a transient
            // failure still cannot blank the identity.
            const trusted =
              fetched.settings !== undefined &&
              Object.keys(fetched.settings).length > 0;
            const merged: PublicSettings = { ...prev };
            for (const [key, value] of Object.entries(fetched)) {
              const empty =
                value === "" ||
                value === undefined ||
                (value !== null &&
                  typeof value === "object" &&
                  Object.values(value).every((v) => !v));
              const explicitClear =
                trusted && value === "" && (key === "logoUrl" || key === "faviconUrl");
              if (!empty || explicitClear) {
                (merged as Record<string, unknown>)[key] = value;
              }
            }
            return merged;
          });
          // No client favicon swap: app/layout.tsx emits
          // branding.favicon_url in the server metadata, so the
          // tab icon is correct at first paint and never stale.
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [hidden]);

  useEffect(() => {
    if (hidden) return;
    let live = true;
    fetch("/api/v1/public/categories")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { data?: unknown } | null) => {
        if (live && json && Array.isArray(json.data)) {
          setCategories(json.data as PublicCategoryNode[]);
        }
      })
      .catch(() => {
        // Mega menu stays hidden — never block the shell on this fetch.
      });
    return () => {
      live = false;
    };
  }, [hidden]);

  // CMS site content (Admin → Content): header/footer menus saved by
  // the owner. Menus are passed down ONLY for sections the owner has
  // actually configured (API meta.configured) — until then the header
  // and footer render their built-in defaults, which are identical to
  // the API's default payload, so nothing shifts when this resolves.
  useEffect(() => {
    if (hidden) return;
    let live = true;
    fetch("/api/v1/public/site-content")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { data?: SiteContentResponse; meta?: { configured?: SiteContentConfigured } } | null) => {
        if (live && json?.data && json.meta?.configured) {
          setSiteContent({ ...json.data, configured: json.meta.configured });
        }
      })
      .catch(() => {
        // Built-in default menus stay — never block the shell on this.
      });
    return () => {
      live = false;
    };
  }, [hidden]);

  if (hidden) return <>{children}</>;
  // SEO wave 2: a /bn|/en/product/… URL is a product page too.
  const isProductPage = (pathname ? stripLocalePrefix(pathname) : "").startsWith("/product/");
  // Mobile bottom padding (S4b): the pb-16 exists only to clear
  // Aurora's fixed mobile bottom nav. Packages without a bottom
  // nav (Bazaar) must not inherit the empty space, so the padding
  // applies only when the resolved package is the default one.
  // Aurora behaviour is byte-identical (product pages already
  // skipped it; other packages now skip it too).
  const hasMobileBottomNav = themeView.packageId === DEFAULT_PACKAGE_ID;
  const headerProps = {
    brandName: settings?.storeName || undefined,
    logoUrl: settings?.logoUrl || undefined,
    tagline: settings?.tagline || undefined,
    whatsappNumber: settings?.whatsappNumber || undefined,
    tradeLicence: settings?.tradeLicence || undefined,
    socialLinks: settings?.socialLinks,
    categories,
    headerMenu: siteContent?.configured.headerMenu ? siteContent.headerMenu : undefined,
    // Wave J1: empty/absent = strip unchanged, so no configured gate.
    stripStartItems: siteContent?.stripStartItems,
  };
  const footerProps = {
    brandName: settings?.storeName || undefined,
    logoUrl: settings?.logoUrl || undefined,
    supportPhone: settings?.supportPhone || undefined,
    supportEmail: settings?.supportEmail || undefined,
    storeAddress: settings?.storeAddress || undefined,
    tagline: settings?.tagline || undefined,
    whatsappNumber: settings?.whatsappNumber || undefined,
    tradeLicence: settings?.tradeLicence || undefined,
    socialLinks: settings?.socialLinks,
    showDeveloperCredit: settings?.showDeveloperCredit,
    footerMenu: siteContent?.configured.footerMenu ? siteContent.footerMenu : undefined,
  };
  return (
    <div className={isProductPage || !hasMobileBottomNav ? undefined : "pb-16 lg:pb-0"}>
      <ThemeBoundary
        slotName="Header"
        packageId={themeView.packageId}
        fallback={<AuroraHeader {...headerProps} />}
      >
        <Header {...headerProps} />
      </ThemeBoundary>
      {children}
      <SellStrip storeName={settings?.storeName} />
      <AffiliateStrip storeName={settings?.storeName} />
      <ThemeBoundary
        slotName="Footer"
        packageId={themeView.packageId}
        fallback={<AuroraFooter {...footerProps} />}
      >
        <Footer {...footerProps} />
      </ThemeBoundary>
      <InstallPrompt />
      {/* CartDrawer slot (S3b): the active package's slide-in cart.
          Aurora's NullCartDrawer renders nothing, so this mount is
          invisible today; the boundary fallback is the same Aurora
          drawer with the same props. */}
      <ThemeBoundary
        slotName="CartDrawer"
        packageId={themeView.packageId}
        fallback={
          <AURORA_CART_DRAWER open={cartDrawerOpen} onClose={() => setCartDrawerOpen(false)} />
        }
      >
        <CartDrawer open={cartDrawerOpen} onClose={() => setCartDrawerOpen(false)} />
      </ThemeBoundary>
      {/* Reseller attribution (wave 6): captures ?ref=CODE into
          localStorage on any storefront page; renders nothing. Only
          mounted in this storefront branch — never on /admin. */}
      <ResellerRefCapture />
      {/* Affiliate attribution (wave 3B): captures ?aff=CODE into
          localStorage on any storefront page; renders nothing. The
          ?aff= param is the affiliate programme's own — ?ref= stays
          the reseller programme's. */}
      <AffiliateCapture />
      {/* Loyalty referral (wave 4B): captures ?referral=CODE into
          localStorage on any storefront page; renders nothing. The
          ?referral= param is the referral programme's own — ?ref=
          stays the reseller programme's, ?aff= the affiliate's. */}
      <ReferralCapture />
      {/* Exit-intent popup (ADV-18 remainder): self-gating — renders
          nothing unless the public config endpoint returns an
          enabled config; suppression + page exclusions live inside.
          Lazy-loaded via next/dynamic above (audit item 2). */}
      <ExitIntentPopup />
      <ChatBubble
        storeName={settings?.storeName}
        supportPhone={settings?.supportPhone}
        whatsappNumber={settings?.whatsappNumber}
        logoUrl={settings?.logoUrl}
      />
    </div>
  );
}
