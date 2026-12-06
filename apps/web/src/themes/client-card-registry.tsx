/**
 * Theme slot registry — CLIENT-safe ProductCard (doc 25 §1.4; wave S3b).
 *
 * A sibling module (not part of client-slot-registry) on purpose:
 * ThemedProductCard is rendered by leaf consumers all over the
 * storefront (home rails, search, related rails), and those bundles
 * must not drag the shop chrome or drawer chains in with the card.
 * This module imports exactly one component chain: the card itself.
 *
 * Aurora's ProductCard IS the platform's existing
 * src/catalog/ProductCard, registered in place — its props already
 * ARE the slot contract (see src/themes/slots.ts).
 *
 * PER-THEME CODE SPLIT (perf wave, 2026-12-06 — the same pattern
 * client-shop-registry.tsx established): the non-Aurora cards load
 * through next/dynamic keyed by package, one chunk per theme, so
 * only the ACTIVE theme's card downloads with a page. SSR behaviour
 * is unchanged (dynamic's default ssr path): the active theme's
 * card server-renders exactly as before and its chunk preloads with
 * the page. Aurora's card stays STATIC: it is the fallback slot
 * (doc 25 §4.4) and the ThemeBoundary fallback, so it must never
 * itself be a lazy load. The dynamic components are created once at
 * module scope so each package keeps a stable component identity
 * across renders.
 *
 * Fallback discipline matches the other registries (doc 25 §4.4):
 * unknown package or missing slot → Aurora's card.
 */
import dynamic from "next/dynamic";
import { ProductCard } from "@/catalog/ProductCard";
import { DEFAULT_PACKAGE_ID } from "./registry";
import type { ThemeProductCardSlot } from "./slots";

const BazaarProductCard = dynamic(() => import("./bazaar/product-card"));
const HaatProductCard = dynamic(() => import("./haat/product-card"));
const ShobjiProductCard = dynamic(() => import("./shobji/product-card"));
const BoighorProductCard = dynamic(() => import("./boighor/product-card"));
const CircuitProductCard = dynamic(() => import("./circuit/product-card"));
const NeelProductCard = dynamic(() => import("./neel/product-card"));

/** Registered ProductCard slots, by package id. Aurora is the fallback. */
const PACKAGE_PRODUCT_CARDS: ReadonlyMap<string, ThemeProductCardSlot> = new Map<string, ThemeProductCardSlot>([
  [DEFAULT_PACKAGE_ID, ProductCard],
  ["bazaar", BazaarProductCard],
  ["haat", HaatProductCard],
  ["shobji", ShobjiProductCard],
  ["boighor", BoighorProductCard],
  ["circuit", CircuitProductCard],
  ["neel", NeelProductCard],
]);

/** Resolve the ProductCard slot for a package (Aurora on any miss). */
export function getProductCardSlot(
  packageId: string | null | undefined,
): ThemeProductCardSlot {
  return (
    (packageId ? PACKAGE_PRODUCT_CARDS.get(packageId) : undefined) ??
    ProductCard
  );
}

/** Aurora's ProductCard — the existing shared card, unchanged. */
export const AURORA_PRODUCT_CARD = ProductCard;
