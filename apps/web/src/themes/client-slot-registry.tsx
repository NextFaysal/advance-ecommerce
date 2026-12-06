/**
 * Theme slot registry — CLIENT-safe side (doc 25 §1.4; waves S3a + S3b).
 *
 * The storefront shell (app/storefront-shell.tsx) is a client
 * component: it owns the pathname gating and the client-side
 * category/menu fetches, and renders Header + Footer. It resolves
 * the active package's shell slots through this module — a plain
 * lookup keyed by the packageId from the ThemeView context, exactly
 * as doc 25 §1.4 prescribes ("client components import the registry
 * directly and index it by packageId"). No component ever crosses
 * the RSC boundary as a prop.
 *
 * Header/Footer live here, and (S3b) the CartDrawer: the shell mounts
 * it beside its other floating elements. Aurora's drawer is the
 * explicit NullCartDrawer (renders nothing — Theme #1 has no
 * drawer); a package with a real drawer registers it here and the
 * shell's mount point does not change. HomeSections/PdpComposition
 * render async server sections and cannot enter the client bundle,
 * so they are registered only in the server-side registry
 * (src/themes/slot-registry.tsx); ProductCard and ShopChrome have
 * their own client siblings (client-card-registry.ts,
 * client-shop-registry.ts) so leaf consumers never drag the shop
 * chrome or drawer chains into their bundles.
 *
 * PER-THEME CODE SPLIT (perf wave, 2026-12-06 — the same pattern
 * client-shop-registry.tsx established): the non-Aurora shell slots
 * and cart drawers load through next/dynamic keyed by package, one
 * chunk per theme, so only the ACTIVE theme's shell downloads with
 * a page. The per-theme shell-slots modules are plain
 * { Header, Footer } pairs over the same default-export components,
 * so the dynamic slots below register those components directly —
 * the rendered output is identical and SSR behaviour is unchanged
 * (dynamic's default ssr path). Aurora stays STATIC throughout: it
 * is the fallback (doc 25 §4.4) and the ThemeBoundary fallback, so
 * it must never itself be a lazy load. The dynamic components are
 * created once at module scope so each package keeps a stable
 * component identity across renders.
 *
 * Fallback discipline matches the server registry (doc 25 §4.4):
 * per-slot Aurora fallback — unknown package or missing slot →
 * Aurora's component for that slot.
 */
import dynamic from "next/dynamic";
import { AURORA_SHELL_SLOTS } from "./aurora/shell-slots";
import { NullCartDrawer } from "./aurora/cart-drawer";
import { DEFAULT_PACKAGE_ID } from "./registry";
import type { ThemeCartDrawerSlot, ThemeShellSlots } from "./slots";

const BazaarHeader = dynamic(() => import("./bazaar/header"));
const BazaarFooter = dynamic(() => import("./bazaar/footer"));
const HaatHeader = dynamic(() => import("./haat/header"));
const HaatFooter = dynamic(() => import("./haat/footer"));
const ShobjiHeader = dynamic(() => import("./shobji/header"));
const ShobjiFooter = dynamic(() => import("./shobji/footer"));
const BoighorHeader = dynamic(() => import("./boighor/header"));
const BoighorFooter = dynamic(() => import("./boighor/footer"));
const CircuitHeader = dynamic(() => import("./circuit/header"));
const CircuitFooter = dynamic(() => import("./circuit/footer"));
const NeelHeader = dynamic(() => import("./neel/header"));
const NeelFooter = dynamic(() => import("./neel/footer"));

const BazaarCartDrawer = dynamic(() => import("./bazaar/cart-drawer"));
const HaatCartDrawer = dynamic(() => import("./haat/cart-drawer"));
const ShobjiCartDrawer = dynamic(() => import("./shobji/cart-drawer"));
const BoighorCartDrawer = dynamic(() => import("./boighor/cart-drawer"));
const CircuitCartDrawer = dynamic(() => import("./circuit/cart-drawer"));
const NeelCartDrawer = dynamic(() => import("./neel/cart-drawer"));

/** Registered shell slot maps, by package id. Aurora is the fallback. */
const PACKAGE_SHELL_SLOTS: ReadonlyMap<string, Partial<ThemeShellSlots>> = new Map<string, Partial<ThemeShellSlots>>([
  [DEFAULT_PACKAGE_ID, AURORA_SHELL_SLOTS],
  ["bazaar", { Header: BazaarHeader, Footer: BazaarFooter }],
  ["haat", { Header: HaatHeader, Footer: HaatFooter }],
  ["shobji", { Header: ShobjiHeader, Footer: ShobjiFooter }],
  ["boighor", { Header: BoighorHeader, Footer: BoighorFooter }],
  ["circuit", { Header: CircuitHeader, Footer: CircuitFooter }],
  ["neel", { Header: NeelHeader, Footer: NeelFooter }],
]);

/**
 * Resolve the shell slots (Header/Footer) for a package, with
 * per-slot Aurora fallback.
 */
export function getShellSlots(packageId: string | null | undefined): ThemeShellSlots {
  const own = packageId ? PACKAGE_SHELL_SLOTS.get(packageId) : undefined;
  return {
    Header: own?.Header ?? AURORA_SHELL_SLOTS.Header,
    Footer: own?.Footer ?? AURORA_SHELL_SLOTS.Footer,
  };
}

/** Aurora's shell slots — the shell uses these as the ThemeBoundary
 *  fallback for the resolved Header/Footer. */
export { AURORA_SHELL_SLOTS };

/** Registered CartDrawer slots, by package id. Aurora is the fallback. */
const PACKAGE_CART_DRAWERS: ReadonlyMap<string, ThemeCartDrawerSlot> = new Map<string, ThemeCartDrawerSlot>([
  [DEFAULT_PACKAGE_ID, NullCartDrawer],
  ["bazaar", BazaarCartDrawer],
  ["haat", HaatCartDrawer],
  ["shobji", ShobjiCartDrawer],
  ["boighor", BoighorCartDrawer],
  ["circuit", CircuitCartDrawer],
  ["neel", NeelCartDrawer],
]);

/** Resolve the CartDrawer slot for a package (Aurora on any miss). */
export function getCartDrawerSlot(
  packageId: string | null | undefined,
): ThemeCartDrawerSlot {
  return (
    (packageId ? PACKAGE_CART_DRAWERS.get(packageId) : undefined) ??
    NullCartDrawer
  );
}

/** Aurora's CartDrawer — the explicit null drawer (renders nothing). */
export const AURORA_CART_DRAWER = NullCartDrawer;
