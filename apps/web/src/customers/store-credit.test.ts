/**
 * Store-credit pure math tests — CRM W7.
 * Run: npx tsx --test src/customers/store-credit.test.ts (apps/web)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_STORE_CREDIT_ADJUST_POISHA,
  sizeStoreCreditApplication,
  storeCreditRestoreTarget,
  validateStoreCreditAdjust,
} from "./store-credit-math";

test("validateStoreCreditAdjust accepts signed delta + reason", () => {
  assert.deepEqual(validateStoreCreditAdjust({ deltaPoisha: 5000, reason: "Goodwill" }), {
    ok: true,
    deltaPoisha: 5000,
    reason: "Goodwill",
  });
  const deduct = validateStoreCreditAdjust({ deltaPoisha: -2500, reason: "  Correction  " });
  assert.equal(deduct.ok, true);
  if (deduct.ok) assert.equal(deduct.reason, "Correction");
});

test("validateStoreCreditAdjust rejects zero/fraction/over-cap/no-reason", () => {
  for (const deltaPoisha of [0, 1.5, Number.NaN, MAX_STORE_CREDIT_ADJUST_POISHA + 1, "500"]) {
    const r = validateStoreCreditAdjust({ deltaPoisha, reason: "valid reason" });
    assert.equal(r.ok, false, String(deltaPoisha));
  }
  for (const reason of ["", "ab", null, 42]) {
    const r = validateStoreCreditAdjust({ deltaPoisha: 100, reason });
    assert.equal(r.ok, false, String(reason));
    if (!r.ok) assert.equal(r.code, "REASON_REQUIRED");
  }
});

test("sizeStoreCreditApplication caps at balance and order total", () => {
  assert.deepEqual(
    sizeStoreCreditApplication({ requestedPoisha: 3000, balancePoisha: 10000, orderTotalPoisha: 8000 }),
    { appliedPoisha: 3000, cappedBy: null },
  );
  assert.deepEqual(
    sizeStoreCreditApplication({ requestedPoisha: 9000, balancePoisha: 5000, orderTotalPoisha: 8000 }),
    { appliedPoisha: 5000, cappedBy: "BALANCE" },
  );
  assert.deepEqual(
    sizeStoreCreditApplication({ requestedPoisha: 9000, balancePoisha: 10000, orderTotalPoisha: 8000 }),
    { appliedPoisha: 8000, cappedBy: "ORDER_TOTAL" },
  );
  // Use-max (null request) takes min(balance, total).
  assert.deepEqual(
    sizeStoreCreditApplication({ requestedPoisha: null, balancePoisha: 10000, orderTotalPoisha: 8000 }),
    { appliedPoisha: 8000, cappedBy: "ORDER_TOTAL" },
  );
  assert.deepEqual(
    sizeStoreCreditApplication({ requestedPoisha: 1000, balancePoisha: 0, orderTotalPoisha: 8000 }),
    { appliedPoisha: 0, cappedBy: "BALANCE" },
  );
  assert.deepEqual(
    sizeStoreCreditApplication({ requestedPoisha: 1000, balancePoisha: 5000, orderTotalPoisha: 0 }),
    { appliedPoisha: 0, cappedBy: "ORDER_TOTAL" },
  );
});

test("storeCreditRestoreTarget: full, proportional, degenerate", () => {
  assert.equal(
    storeCreditRestoreTarget({ appliedPoisha: 4000, full: true, cumulativeReturnedPoisha: 0, earnBasePoisha: 100000 }),
    4000,
  );
  // Half the merchandise base returned -> half the credit back.
  assert.equal(
    storeCreditRestoreTarget({ appliedPoisha: 4000, full: false, cumulativeReturnedPoisha: 50000, earnBasePoisha: 100000 }),
    2000,
  );
  // Floor, never above applied.
  assert.equal(
    storeCreditRestoreTarget({ appliedPoisha: 1001, full: false, cumulativeReturnedPoisha: 1, earnBasePoisha: 3 }),
    333,
  );
  assert.equal(
    storeCreditRestoreTarget({ appliedPoisha: 4000, full: false, cumulativeReturnedPoisha: 200000, earnBasePoisha: 100000 }),
    4000,
  );
  assert.equal(
    storeCreditRestoreTarget({ appliedPoisha: 0, full: true, cumulativeReturnedPoisha: 0, earnBasePoisha: 0 }),
    0,
  );
  assert.equal(
    storeCreditRestoreTarget({ appliedPoisha: 4000, full: false, cumulativeReturnedPoisha: 5000, earnBasePoisha: 0 }),
    0,
  );
});
