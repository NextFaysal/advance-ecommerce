/**
 * Phase 5 unit proof — parent derivation from sub-order slices +
 * per-slice commission basis (pure helpers).
 * Run: npx tsx --test src/orders/suborder-derivation.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deriveParentFromSubOrders,
  subOrderCommissionBasisMet,
  subOrderDisplayLabel,
} from "./suborder-derivation";

test("no slices -> null (flags OFF zero change)", () => {
  assert.equal(deriveParentFromSubOrders([]), null);
});

test("all delivered -> DELIVERED plain", () => {
  const d = deriveParentFromSubOrders(["DELIVERED", "DELIVERED"]);
  assert.equal(d?.target, "DELIVERED");
  assert.equal(d?.displayKind, "plain");
});

test("some delivered -> SHIPPED target, partially delivered display", () => {
  const d = deriveParentFromSubOrders(["DELIVERED", "SHIPPED", "PENDING"]);
  assert.equal(d?.target, "SHIPPED");
  assert.equal(d?.displayKind, "partially_delivered");
  assert.match(subOrderDisplayLabel(d, "en") ?? "", /1 of 3/);
  assert.match(subOrderDisplayLabel(d, "bn") ?? "", /আংশিক ডেলিভারি/);
});

test("all cancelled -> CANCELLED; mixed terminal with return -> RETURNED", () => {
  assert.equal(deriveParentFromSubOrders(["CANCELLED", "CANCELLED"])?.target, "CANCELLED");
  const mixed = deriveParentFromSubOrders(["CANCELLED", "RETURNED"]);
  assert.equal(mixed?.target, "RETURNED");
  assert.equal(mixed?.displayKind, "all_returned");
});

test("delivered + returned sibling -> DELIVERED, partially returned", () => {
  const d = deriveParentFromSubOrders(["DELIVERED", "RETURNED"]);
  assert.equal(d?.target, "DELIVERED");
  assert.equal(d?.displayKind, "partially_returned");
});

test("delivered + cancelled sibling -> DELIVERED, partially cancelled", () => {
  const d = deriveParentFromSubOrders(["DELIVERED", "CANCELLED"]);
  assert.equal(d?.target, "DELIVERED");
  assert.equal(d?.displayKind, "partially_cancelled");
});

test("packed rules: all packed -> PACKED, some packed -> PROCESSING", () => {
  assert.equal(deriveParentFromSubOrders(["PACKED", "PACKED"])?.target, "PACKED");
  assert.equal(deriveParentFromSubOrders(["PACKED", "PENDING"])?.target, "PROCESSING");
  assert.equal(deriveParentFromSubOrders(["SHIPPED", "PENDING"])?.target, "SHIPPED");
});

test("all pending -> no target (never auto-confirm)", () => {
  const d = deriveParentFromSubOrders(["PENDING", "PENDING"]);
  assert.equal(d?.target, null);
  assert.equal(d?.displayKind, "plain");
});

test("single slice is always plain display", () => {
  const d = deriveParentFromSubOrders(["DELIVERED"]);
  assert.equal(d?.target, "DELIVERED");
  assert.equal(d?.displayKind, "plain");
  assert.equal(subOrderDisplayLabel(d, "en"), null);
});

test("vendor fulfilment vocabulary: READY_TO_SHIP packs, CONFIRMED processes, CANCEL_REQUESTED waits", () => {
  assert.equal(deriveParentFromSubOrders(["READY_TO_SHIP", "PACKED"])?.target, "PACKED");
  assert.equal(deriveParentFromSubOrders(["CONFIRMED", "PROCESSING"])?.target, "PROCESSING");
  assert.equal(deriveParentFromSubOrders(["CONFIRMED", "PENDING"])?.target, null);
  assert.equal(deriveParentFromSubOrders(["CANCEL_REQUESTED", "DELIVERED"])?.displayKind, "partially_delivered");
  assert.equal(deriveParentFromSubOrders(["FAILED", "PENDING"])?.target, "SHIPPED");
});

test("commission basis: per slice, independent of siblings/parent", () => {
  // COLLECTED: slice delivered + its own total collected -> met,
  // even though a sibling parcel is still in transit.
  assert.equal(
    subOrderCommissionBasisMet({
      sliceStatus: "DELIVERED",
      sliceTotalPoisha: 50_000,
      sliceCollectedPoisha: 50_000,
      creditBasis: "COLLECTED",
    }),
    true,
  );
  // COLLECTED short by 1 poisha -> not met.
  assert.equal(
    subOrderCommissionBasisMet({
      sliceStatus: "DELIVERED",
      sliceTotalPoisha: 50_000,
      sliceCollectedPoisha: 49_999,
      creditBasis: "COLLECTED",
    }),
    false,
  );
  // DELIVERED basis: delivery alone, zero collected.
  assert.equal(
    subOrderCommissionBasisMet({
      sliceStatus: "DELIVERED",
      sliceTotalPoisha: 50_000,
      sliceCollectedPoisha: 0,
      creditBasis: "DELIVERED",
    }),
    true,
  );
  // Not delivered -> never, whatever was prepaid.
  assert.equal(
    subOrderCommissionBasisMet({
      sliceStatus: "SHIPPED",
      sliceTotalPoisha: 50_000,
      sliceCollectedPoisha: 50_000,
      creditBasis: "DELIVERED",
    }),
    false,
  );
});
