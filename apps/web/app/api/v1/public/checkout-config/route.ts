/**
 * GET /api/v1/public/checkout-config — the storefront checkout's
 * field configuration (doc 28): labels, placeholders, visibility,
 * required flags and the merchant's extra fields, in render order.
 *
 * Public by design: this is display data the checkout renders
 * anyway (the same pattern as the public restaurant config). It
 * carries NO secrets — the checkout.fields document holds only
 * field presentation. The orders route re-enforces the same config
 * server-side (hidden fields treated as absent, required fields
 * refused when missing), so a forged or stale copy here cannot
 * smuggle a value past the rules. Edge-cached (perf wave 2B:
 * s-maxage=300 + SWR 600): the config is identical for every visitor
 * and the landing quick-order form fetches it on every render; an
 * admin edit can take up to ~5 minutes to reach every visitor,
 * which is safe precisely because the orders route re-enforces the
 * live config server-side. Reads are fail-soft — a
 * missing/corrupt doc resolves to the default config, which is the
 * original hardcoded form.
 *
 * Perf wave (2026-12-06): the response also carries the checkout's
 * module enable-flags in meta.modules — resolved HERE from the same
 * flag sources the individual public config routes use
 * (restaurant/services/rental/pod flag helpers, and the gift-cards
 * status route's marketing_mechanics read) — so the checkout page
 * fetches ONE bootstrap response and only fetches a module's
 * detailed config when its flag is on, instead of fanning out to
 * five config endpoints on every page load. The flags are display
 * gates only: the orders route re-validates every module selection
 * server-side, and the individual config routes are unchanged for
 * any other consumer.
 */
import { NextResponse } from "next/server";
import { getCheckoutFieldsConfig } from "@/checkout/fields-server";
import { catalogCacheHeaders } from "@/lib/http-cache";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { isRestaurantEnabled } from "@/restaurant/flags";
import { isServicesEnabled } from "@/services/flags";
import { isRentalEnabled } from "@/rental/flags";
import { isPodEnabled } from "@/pod/flags";

export const dynamic = "force-dynamic";

export async function GET() {
  const config = await getCheckoutFieldsConfig();
  // Hydrate the DB flag source first (the gift-cards status route
  // does the same before its read); the flag helpers then read the
  // in-process snapshot exactly as their own routes do.
  await ensureDbFeatureFlags().catch(() => {});
  const modules = {
    restaurant: isRestaurantEnabled(),
    services: isServicesEnabled(),
    rental: isRentalEnabled(),
    pod: isPodEnabled(),
    giftCards: isFeatureEnabled("module.marketing_mechanics"),
    // Programme Phase 3: loyalty points redemption section. Display
    // gate only — the loyalty-quote route and order create both
    // re-check the flag (hydrated, fail-closed) server-side.
    loyalty: isFeatureEnabled("module.loyalty"),
    // Programme Phase 5: per-vendor shipping quote + breakdown.
    // Display gate only — the shipping-quote route and order create
    // both re-check flag + marketplace.shippingMode server-side;
    // PER_ORDER still quotes through the same endpoint shape.
    multiVendor: isFeatureEnabled("module.multi_vendor"),
  };
  return NextResponse.json(
    { data: config, meta: { modules } },
    { headers: catalogCacheHeaders(300, 600) },
  );
}
