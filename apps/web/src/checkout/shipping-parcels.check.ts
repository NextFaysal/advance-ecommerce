/**
 * Pure checks for per-vendor parcel shipping (programme Phase 5).
 * No test runner in this repo: run with
 * `npx tsx src/checkout/shipping-parcels.check.ts`
 * (exits non-zero on failure). Not imported by app code.
 */
import assert from "node:assert/strict";
import { calculateShipping, type ShippingRates } from "./shipping-core";
import { parcelShippingByKey, quoteParcelShipping } from "./shipping-parcels";

let n = 0;
const check = (label: string, fn: () => void) => {
  fn();
  n += 1;
  console.log(`ok ${n} - ${label}`);
};

const RATES: ShippingRates = {
  insideDhakaPoisha: 6000,
  outsideDhakaPoisha: 12000,
  pickupPoisha: 3000,
  freeAbovePoisha: 0,
  codFeePoisha: 1500,
  weightSlabs: [
    { upToGrams: 1000, addPoisha: 0 },
    { upToGrams: 3000, addPoisha: 2000 },
  ],
};

const house = (subtotalPoisha: number, weightGrams = 0) => ({
  vendorId: null,
  subtotalPoisha,
  weightGrams,
});
const vendor = (vendorId: string, subtotalPoisha: number, weightGrams = 0) => ({
  vendorId,
  vendorName: `Shop ${vendorId}`,
  subtotalPoisha,
  weightGrams,
});

check("PER_ORDER equals the legacy single quote exactly", () => {
  const lines = [vendor("v1", 50_000, 2500), house(30_000, 800)];
  const quote = quoteParcelShipping(RATES, {
    district: "Chattogram",
    shippingMethod: "outside_dhaka",
    mode: "PER_ORDER",
    lines,
  });
  const legacy = calculateShipping(RATES, {
    district: "Chattogram",
    shippingMethod: "outside_dhaka",
    totalWeightGrams: 3300,
    subtotalPoisha: 80_000,
  });
  assert.equal(quote.shippingPoisha, legacy.shippingPoisha);
  assert.equal(quote.codFeePoisha, legacy.codFeePoisha);
  assert.equal(quote.zone, legacy.zone);
  assert.equal(quote.perVendorApplied, false);
  assert.equal(quote.parcels.length, 1);
});

check("PER_VENDOR sums one base charge per parcel (2 vendors + house)", () => {
  const quote = quoteParcelShipping(RATES, {
    district: "Dhaka",
    shippingMethod: "inside_dhaka",
    mode: "PER_VENDOR",
    lines: [vendor("v2", 10_000), vendor("v1", 20_000), house(5_000), vendor("v1", 1_000)],
  });
  assert.equal(quote.perVendorApplied, true);
  // 3 parcels × ৳60 inside-Dhaka base.
  assert.equal(quote.shippingPoisha, 18_000);
  assert.deepEqual(
    quote.parcels.map((p) => p.key),
    ["v1", "v2", "__house__"], // vendors by id, house last
  );
  assert.equal(quote.parcels[0]?.subtotalPoisha, 21_000); // v1 lines merged
  assert.deepEqual(parcelShippingByKey(quote), { v1: 6000, v2: 6000, __house__: 6000 });
});

check("PER_VENDOR single seller equals the legacy quote", () => {
  const quote = quoteParcelShipping(RATES, {
    district: "Khulna",
    shippingMethod: "outside_dhaka",
    mode: "PER_VENDOR",
    lines: [vendor("v1", 40_000, 2000)],
  });
  const legacy = calculateShipping(RATES, {
    district: "Khulna",
    shippingMethod: "outside_dhaka",
    totalWeightGrams: 2000,
    subtotalPoisha: 40_000,
  });
  assert.equal(quote.shippingPoisha, legacy.shippingPoisha); // 12000 + 2000 slab
  assert.equal(quote.parcels.length, 1);
});

check("weight slabs apply per parcel, not on combined weight", () => {
  // Each parcel 900 g (inside the 1 kg base allowance) → no surcharge,
  // even though the combined 1.8 kg would enter band 2 as one parcel.
  const quote = quoteParcelShipping(RATES, {
    district: "Dhaka",
    shippingMethod: "inside_dhaka",
    mode: "PER_VENDOR",
    lines: [vendor("v1", 10_000, 900), vendor("v2", 10_000, 900)],
  });
  assert.equal(quote.shippingPoisha, 12_000);
  assert.ok(quote.parcels.every((p) => p.weightSurchargePoisha === 0));
  // One heavy parcel pays its own surcharge; the light one does not.
  const heavy = quoteParcelShipping(RATES, {
    district: "Dhaka",
    shippingMethod: "inside_dhaka",
    mode: "PER_VENDOR",
    lines: [vendor("v1", 10_000, 2500), house(10_000, 100)],
  });
  assert.equal(heavy.parcels[0]?.shippingPoisha, 8000); // 6000 + 2000
  assert.equal(heavy.parcels[1]?.shippingPoisha, 6000);
  assert.equal(heavy.shippingPoisha, 14_000);
});

check("free-shipping threshold is per parcel", () => {
  const rates = { ...RATES, freeAbovePoisha: 100_000 };
  const quote = quoteParcelShipping(rates, {
    district: "Dhaka",
    shippingMethod: "inside_dhaka",
    mode: "PER_VENDOR",
    // Order subtotal 110,000 clears the threshold, but only v1's
    // parcel does — the house parcel still pays.
    lines: [vendor("v1", 100_000), house(10_000)],
  });
  assert.equal(quote.parcels[0]?.shippingPoisha, 0);
  assert.equal(quote.parcels[0]?.freeShippingApplied, true);
  assert.equal(quote.parcels[1]?.shippingPoisha, 6000);
  assert.equal(quote.shippingPoisha, 6000);
  assert.equal(quote.freeShippingApplied, false); // not every parcel free
  // Same cart PER_ORDER: order-level threshold frees everything.
  const perOrder = quoteParcelShipping(rates, {
    district: "Dhaka",
    shippingMethod: "inside_dhaka",
    mode: "PER_ORDER",
    lines: [vendor("v1", 100_000), house(10_000)],
  });
  assert.equal(perOrder.shippingPoisha, 0);
  assert.equal(perOrder.freeShippingApplied, true);
});

check("COD fee is once per order, never per parcel", () => {
  const quote = quoteParcelShipping(RATES, {
    district: "Dhaka",
    shippingMethod: "inside_dhaka",
    mode: "PER_VENDOR",
    lines: [vendor("v1", 10_000), vendor("v2", 10_000), house(10_000)],
  });
  assert.equal(quote.codFeePoisha, 1500);
});

check("pickup collapses to one charge even in PER_VENDOR", () => {
  const quote = quoteParcelShipping(RATES, {
    district: "Dhaka",
    shippingMethod: "pickup",
    mode: "PER_VENDOR",
    lines: [vendor("v1", 10_000), house(10_000)],
  });
  assert.equal(quote.shippingPoisha, 3000);
  assert.equal(quote.perVendorApplied, false);
  assert.equal(quote.parcels.length, 1);
  assert.equal(quote.zone, "pickup");
});

check("missing/negative weight and subtotal clamp to 0, base still charged", () => {
  const quote = quoteParcelShipping(RATES, {
    district: "Sylhet",
    shippingMethod: "outside_dhaka",
    mode: "PER_VENDOR",
    lines: [vendor("v1", -500, Number.NaN), house(10_000, -100)],
  });
  assert.equal(quote.shippingPoisha, 24_000); // 2 × outside base
  assert.equal(quote.parcels[0]?.weightGrams, 0);
  assert.equal(quote.parcels[0]?.subtotalPoisha, 0);
});

check("empty cart quotes one house parcel like the legacy path", () => {
  const quote = quoteParcelShipping(RATES, {
    district: "Dhaka",
    shippingMethod: "inside_dhaka",
    mode: "PER_VENDOR",
    lines: [],
  });
  assert.equal(quote.shippingPoisha, 6000);
  assert.equal(quote.parcels.length, 1);
  assert.equal(quote.parcels[0]?.isHouse, true);
});

check("zone derives from district for every parcel", () => {
  const quote = quoteParcelShipping(RATES, {
    district: "ঢাকা",
    shippingMethod: "outside_dhaka", // customer pick cannot override district
    mode: "PER_VENDOR",
    lines: [vendor("v1", 10_000), house(10_000)],
  });
  assert.equal(quote.zone, "inside_dhaka");
  assert.equal(quote.shippingPoisha, 12_000);
});

console.log(`\n${n} checks passed`);
