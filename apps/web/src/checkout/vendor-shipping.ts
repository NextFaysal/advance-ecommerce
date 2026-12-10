/**
 * Per-vendor shipping quote — SERVER seam (programme Phase 5).
 *
 * quoteCheckoutShipping() is the one entry every server pricing
 * surface calls instead of computeOrderShipping() when it has cart
 * lines: public order create, the shipping-quote API, the loyalty
 * quote (coupon free-shipping sees the same base), abandoned
 * conversion, manual order create (incl. draft conversion, which
 * rides it), order edit, and the quotation-conversion estimate
 * (Phase 7 closed the staff-flow gap). It decides the mode and attributes lines; the math
 * lives in ./shipping-parcels.ts (pure) over the live Settings
 * rates (./shipping.ts loadShippingRates).
 *
 * MODE RULE — per-vendor quoting runs ONLY when BOTH hold:
 *   module.multi_vendor ON  AND  marketplace.shippingMode PER_VENDOR
 * Anything else (flag OFF, PER_ORDER) quotes exactly as before
 * Phase 5: one calculateShipping over the order totals, no vendor
 * resolution query at all. Flag hydration is awaited first so a
 * cold process cannot read catalogue defaults for a flipped flag
 * (the repository's programme-snapshot discipline).
 *
 * ATTRIBUTION — identical to the order snapshot resolution in
 * orders/repository (resolveVendorSnapshotsTx): a line belongs to a
 * vendor only through an APPROVED VendorProduct of an ACTIVE,
 * non-deleted vendor; earliest listing wins a contested variant.
 * A line whose listing was un-approved, or whose vendor was
 * suspended/deleted after the cart was built, therefore falls into
 * the HOUSE parcel — it is still sellable house stock (exactly as
 * the snapshot treats it), never a checkout failure, and it is
 * charged as part of the house parcel. The customer-sent shipping
 * amount is never read anywhere in this flow.
 *
 * FAILURE POSTURE — quoting must never break checkout. A flag/
 * config/vendor-resolution failure degrades to the PER_ORDER quote
 * (the pre-Phase-5 total); the repository then allocates that
 * total across slices as Phase 1 did. The degradation is logged.
 */
import { prisma } from "@advance-ecommerce/db";
import { ensureDbFeatureFlags } from "../lib/feature-flags-db";
import { isFeatureEnabled } from "../lib/feature-flags";
import { getProgrammeConfig } from "../lib/programme-config";
import { loadShippingRates, type ShippingZone } from "./shipping";
import {
  quoteParcelShipping,
  type ParcelQuoteLine,
  type ParcelShippingMode,
  type ParcelShippingQuote,
} from "./shipping-parcels";

export type { ParcelShippingQuote, ParcelQuote } from "./shipping-parcels";
export { parcelShippingByKey, HOUSE_PARCEL_KEY } from "./shipping-parcels";

/** One cart line as the caller priced it from DB snapshots. */
export interface CheckoutShippingLine {
  variantId: string;
  /** Line merchandise total (server unit price × quantity), poisha. */
  subtotalPoisha: number;
  /** Line weight in grams (server per-unit weight × quantity). */
  weightGrams: number;
}

/**
 * variantId -> { vendorId, vendorName } for APPROVED listings of
 * ACTIVE vendors — the snapshot resolution rule, verbatim. Exported
 * for the quote API's breakdown labels; order create re-resolves
 * inside its transaction for the frozen snapshot.
 */
export async function resolveLineVendors(
  variantIds: readonly string[],
): Promise<Map<string, { vendorId: string; vendorName: string }>> {
  const map = new Map<string, { vendorId: string; vendorName: string }>();
  const unique = [...new Set(variantIds)];
  if (unique.length === 0) return map;
  const listings = await prisma.vendorProduct.findMany({
    where: {
      variantId: { in: unique },
      approval: "APPROVED",
      deletedAt: null,
      vendor: { status: "ACTIVE", deletedAt: null },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      variantId: true,
      vendorId: true,
      vendor: { select: { name: true } },
    },
  });
  for (const listing of listings) {
    if (!listing.variantId || map.has(listing.variantId)) continue;
    map.set(listing.variantId, { vendorId: listing.vendorId, vendorName: listing.vendor.name });
  }
  return map;
}

/** The effective quoting mode right now (flag + programme config). */
export async function resolveParcelShippingMode(): Promise<ParcelShippingMode> {
  await ensureDbFeatureFlags().catch(() => {});
  if (!isFeatureEnabled("module.multi_vendor")) return "PER_ORDER";
  const config = await getProgrammeConfig();
  return config.marketplace.shippingMode;
}

/**
 * Price one cart's delivery. Never throws: any resolution failure
 * degrades to the PER_ORDER (pre-Phase-5) quote.
 */
export async function quoteCheckoutShipping(input: {
  district: string;
  shippingMethod: ShippingZone;
  /** Explicit staff-chosen zone (manual order / draft convert /
   *  quotation estimate): wins over district derivation so those
   *  flows keep their historical zone rule in every mode. */
  zone?: ShippingZone;
  lines: readonly CheckoutShippingLine[];
}): Promise<ParcelShippingQuote> {
  const rates = await loadShippingRates();
  let mode: ParcelShippingMode = "PER_ORDER";
  let lines: ParcelQuoteLine[] = input.lines.map((line) => ({
    vendorId: null,
    vendorName: null,
    subtotalPoisha: line.subtotalPoisha,
    weightGrams: line.weightGrams,
  }));
  try {
    mode = await resolveParcelShippingMode();
    if (mode === "PER_VENDOR" && input.shippingMethod !== "pickup" && input.zone !== "pickup") {
      const vendors = await resolveLineVendors(input.lines.map((l) => l.variantId));
      lines = input.lines.map((line) => {
        const vendor = vendors.get(line.variantId) ?? null;
        return {
          vendorId: vendor?.vendorId ?? null,
          vendorName: vendor?.vendorName ?? null,
          subtotalPoisha: line.subtotalPoisha,
          weightGrams: line.weightGrams,
        };
      });
    }
  } catch (err) {
    // Degrade to the historical single quote rather than failing
    // checkout over marketplace attribution (see header).
    console.error("[vendor-shipping] per-vendor quote degraded to PER_ORDER", err);
    mode = "PER_ORDER";
    lines = input.lines.map((line) => ({
      vendorId: null,
      vendorName: null,
      subtotalPoisha: line.subtotalPoisha,
      weightGrams: line.weightGrams,
    }));
  }
  return quoteParcelShipping(rates, {
    district: input.district,
    zone: input.zone,
    shippingMethod: input.shippingMethod,
    mode,
    lines,
  });
}
