/**
 * Per-vendor parcel shipping quote — PURE core (programme Phase 5).
 *
 * Import-free apart from ./shipping-core, so the math is testable
 * without DB/Settings and identical wherever it runs. The server
 * seam (./vendor-shipping.ts) resolves which vendor each cart line
 * belongs to and feeds lines in here; this module only groups and
 * prices.
 *
 * DECISIONS (Phase 5, config-consistent):
 *  - PER_VENDOR (module.multi_vendor ON + marketplace.shippingMode
 *    PER_VENDOR): the cart is grouped into one parcel per vendor
 *    plus one house parcel (lines with no approved listing of an
 *    ACTIVE vendor). Each parcel is priced with the EXISTING zone /
 *    weight-slab rules (calculateShipping) on that parcel's own
 *    weight, and the customer pays the SUM — each seller really
 *    ships a separate parcel, so each parcel carries its own base
 *    charge and its own weight surcharge.
 *  - Free-shipping threshold is PER PARCEL: a parcel is free when
 *    that parcel's own merchandise subtotal reaches
 *    shipping.free_above_poisha. One seller's large basket must not
 *    make another seller's parcel free (the merchant would eat a
 *    second courier charge the threshold never priced in), and a
 *    house parcel likewise stands on its own subtotal. This is the
 *    only reading consistent with PER_VENDOR quoting; PER_ORDER
 *    keeps the historical order-level threshold untouched.
 *  - COD fee stays ORDER-LEVEL, charged once (there is no per-parcel
 *    COD config; the courier collects one COD amount for the order).
 *    It is returned verbatim from the rates, exactly as
 *    calculateShipping does — the caller adds it for COD only.
 *  - Pickup collapses to ONE order-level pickup charge even in
 *    PER_VENDOR mode: the customer collects once, so charging the
 *    pickup fee per seller would multiply a single collection.
 *    perVendorApplied reports false for pickup so callers do not
 *    present a per-seller breakdown or freeze parcel amounts.
 *  - PER_ORDER (or flag OFF, which the server seam maps to
 *    PER_ORDER): exactly the pre-Phase-5 behaviour — one
 *    calculateShipping over the order's total weight and subtotal.
 *    Byte-identical totals, one synthetic house parcel in the
 *    breakdown so callers have a uniform shape.
 *  - Missing weight (0 / negative / non-finite) contributes 0 g;
 *    the parcel still pays its zone base charge — the same
 *    treatment a weightless order gets today.
 *
 * All money is integer poisha. Nothing here throws.
 */
import {
  calculateShipping,
  type ShippingRates,
  type ShippingZone,
} from "./shipping-core";

export type ParcelShippingMode = "PER_VENDOR" | "PER_ORDER";

/** One priced cart line, already attributed (server seam). */
export interface ParcelQuoteLine {
  /** Vendor id, or null for a house (own-stock) line. */
  vendorId: string | null;
  /** Display name for the breakdown; null/absent for house lines. */
  vendorName?: string | null;
  /** Line merchandise total (unit price × quantity), poisha. */
  subtotalPoisha: number;
  /** Line weight in grams (per-unit weight × quantity). */
  weightGrams: number;
}

export interface ParcelQuote {
  /** Slice key: the vendorId, or "__house__" (repository convention). */
  key: string;
  vendorId: string | null;
  vendorName: string | null;
  isHouse: boolean;
  subtotalPoisha: number;
  weightGrams: number;
  /** This parcel's delivery charge (0 when its threshold waived it). */
  shippingPoisha: number;
  zone: ShippingZone;
  freeShippingApplied: boolean;
  weightSurchargePoisha: number;
}

export interface ParcelShippingQuote {
  /** The configured mode this quote ran under. */
  mode: ParcelShippingMode;
  /** True only when parcels were actually quoted per seller
   *  (PER_VENDOR and not pickup). */
  perVendorApplied: boolean;
  /** Customer shipping total: sum of parcel charges. */
  shippingPoisha: number;
  /** Configured COD fee, once, verbatim — caller adds it for COD only. */
  codFeePoisha: number;
  zone: ShippingZone;
  /** True only when EVERY parcel's charge was waived by the
   *  free-shipping threshold (a partly-free cart reports false;
   *  the per-parcel flags carry the detail). */
  freeShippingApplied: boolean;
  /** Deterministic order: vendors by id, house last (the sub-order
   *  slice order in orders/repository). */
  parcels: ParcelQuote[];
}

export const HOUSE_PARCEL_KEY = "__house__";

function cleanAmount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function quoteParcelShipping(
  rates: ShippingRates,
  input: {
    district: string;
    shippingMethod: ShippingZone;
    /** Explicit staff-chosen zone (manual flows) — wins over
     *  district derivation, exactly as calculateShipping's zone. */
    zone?: ShippingZone;
    mode: ParcelShippingMode;
    lines: readonly ParcelQuoteLine[];
  },
): ParcelShippingQuote {
  const perVendorApplied =
    input.mode === "PER_VENDOR" && input.shippingMethod !== "pickup" && input.zone !== "pickup";

  if (!perVendorApplied) {
    // PER_ORDER / flag OFF / pickup: the historical single quote
    // over order totals — identical inputs to computeOrderShipping.
    const subtotalPoisha = input.lines.reduce((sum, l) => sum + cleanAmount(l.subtotalPoisha), 0);
    const weightGrams = input.lines.reduce((sum, l) => sum + cleanAmount(l.weightGrams), 0);
    const calc = calculateShipping(rates, {
      district: input.district,
      zone: input.zone,
      shippingMethod: input.shippingMethod,
      totalWeightGrams: weightGrams,
      subtotalPoisha,
    });
    return {
      mode: input.mode,
      perVendorApplied: false,
      shippingPoisha: calc.shippingPoisha,
      codFeePoisha: calc.codFeePoisha,
      zone: calc.zone,
      freeShippingApplied: calc.freeShippingApplied,
      parcels: [
        {
          key: HOUSE_PARCEL_KEY,
          vendorId: null,
          vendorName: null,
          isHouse: true,
          subtotalPoisha,
          weightGrams,
          shippingPoisha: calc.shippingPoisha,
          zone: calc.zone,
          freeShippingApplied: calc.freeShippingApplied,
          weightSurchargePoisha: calc.weightSurchargePoisha,
        },
      ],
    };
  }

  // Group lines into parcels: one per vendor + the house parcel.
  const groups = new Map<
    string,
    { vendorId: string | null; vendorName: string | null; subtotalPoisha: number; weightGrams: number }
  >();
  for (const line of input.lines) {
    const key = line.vendorId ?? HOUSE_PARCEL_KEY;
    const group = groups.get(key) ?? {
      vendorId: line.vendorId,
      vendorName: line.vendorId ? (line.vendorName ?? null) : null,
      subtotalPoisha: 0,
      weightGrams: 0,
    };
    if (group.vendorName === null && line.vendorName) group.vendorName = line.vendorName;
    group.subtotalPoisha += cleanAmount(line.subtotalPoisha);
    group.weightGrams += cleanAmount(line.weightGrams);
    groups.set(key, group);
  }
  // An empty cart still quotes one (house) parcel, matching the
  // single-quote path's behaviour for a zero subtotal.
  if (groups.size === 0) {
    groups.set(HOUSE_PARCEL_KEY, {
      vendorId: null,
      vendorName: null,
      subtotalPoisha: 0,
      weightGrams: 0,
    });
  }

  const ordered = [...groups.entries()].sort(([aKey, a], [bKey, b]) =>
    a.vendorId === null ? 1 : b.vendorId === null ? -1 : aKey.localeCompare(bKey),
  );
  const parcels: ParcelQuote[] = ordered.map(([key, group]) => {
    const calc = calculateShipping(rates, {
      district: input.district,
      zone: input.zone,
      shippingMethod: input.shippingMethod,
      totalWeightGrams: group.weightGrams,
      // Per-parcel free-shipping threshold (see header).
      subtotalPoisha: group.subtotalPoisha,
    });
    return {
      key,
      vendorId: group.vendorId,
      vendorName: group.vendorName,
      isHouse: group.vendorId === null,
      subtotalPoisha: group.subtotalPoisha,
      weightGrams: group.weightGrams,
      shippingPoisha: calc.shippingPoisha,
      zone: calc.zone,
      freeShippingApplied: calc.freeShippingApplied,
      weightSurchargePoisha: calc.weightSurchargePoisha,
    };
  });

  return {
    mode: input.mode,
    perVendorApplied: true,
    shippingPoisha: parcels.reduce((sum, p) => sum + p.shippingPoisha, 0),
    // COD fee once per order, never per parcel (see header).
    codFeePoisha: rates.codFeePoisha,
    zone: parcels[0]?.zone ?? "outside_dhaka",
    freeShippingApplied: parcels.every((p) => p.freeShippingApplied),
    parcels,
  };
}

/**
 * The parcel amounts to freeze on VendorSubOrder rows, keyed by
 * slice key (vendorId / "__house__"). Only meaningful when
 * perVendorApplied; callers pass undefined otherwise so the
 * repository keeps its Phase-1 allocation.
 */
export function parcelShippingByKey(quote: ParcelShippingQuote): Record<string, number> {
  const map: Record<string, number> = {};
  for (const parcel of quote.parcels) map[parcel.key] = parcel.shippingPoisha;
  return map;
}
