/**
 * Pure checks for Phase 4 publish integrity helpers. No test runner
 * in this repo: run with `npx tsx src/vendors/publish.check.ts`
 * (exits non-zero on failure). DB-backed paths (pull/restore/sync,
 * phone resolution) are proven against a scratch Postgres in the
 * phase report, not here. Not imported by app code.
 */
import assert from "node:assert/strict";
import { deriveListingStockPrice, vendorPhoneVariants } from "./publish";
import { resolveListingCommissionBps } from "./money-core";

let n = 0;
const check = (label: string, fn: () => void) => { fn(); n += 1; console.log(`ok ${n} - ${label}`); };

check("phone variants cover normalized + legacy spellings", () => {
  assert.deepEqual(vendorPhoneVariants("+8801712345678"), [
    "+8801712345678", "01712345678", "8801712345678",
  ]);
  assert.deepEqual(vendorPhoneVariants("not-a-phone"), ["not-a-phone"]);
});

check("deriveListingStockPrice: variant wins when linked, listing otherwise", () => {
  assert.deepEqual(
    deriveListingStockPrice(
      { stock: 50, pricePoisha: 10_000, compareAtPoisha: 12_000 },
      { stock: 47, pricePoisha: 9_500, compareAtPoisha: null },
    ),
    { stock: 47, pricePoisha: 9_500, compareAtPoisha: null, derivedFromVariant: true },
  );
  assert.deepEqual(
    deriveListingStockPrice({ stock: 5, pricePoisha: 10_000 }, null),
    { stock: 5, pricePoisha: 10_000, compareAtPoisha: null, derivedFromVariant: false },
  );
  assert.deepEqual(
    deriveListingStockPrice({ pricePoisha: 10_000 }, undefined),
    { stock: 0, pricePoisha: 10_000, compareAtPoisha: null, derivedFromVariant: false },
  );
});

check("commission precedence: listing override > vendor > programme default", () => {
  assert.equal(resolveListingCommissionBps({
    listingCommissionBps: 500, vendorCommissionBps: 1000, defaultCommissionBps: 1500,
  }), 500);
  assert.equal(resolveListingCommissionBps({
    listingCommissionBps: null, vendorCommissionBps: 1000, defaultCommissionBps: 1500,
  }), 1000);
  assert.equal(resolveListingCommissionBps({
    listingCommissionBps: null, vendorCommissionBps: null, defaultCommissionBps: 1500,
  }), 1500);
  assert.equal(resolveListingCommissionBps({}), 0);
  // A 0% listing override is a real override, not "inherit".
  assert.equal(resolveListingCommissionBps({
    listingCommissionBps: 0, vendorCommissionBps: 1000,
  }), 0);
  // Snapshot-time clamp: invalid stored rates never break checkout.
  assert.equal(resolveListingCommissionBps({ listingCommissionBps: 99_999 }), 10_000);
  assert.equal(resolveListingCommissionBps({ listingCommissionBps: -5 }), 0);
});

console.log(`publish.check: ${n} checks passed`);
