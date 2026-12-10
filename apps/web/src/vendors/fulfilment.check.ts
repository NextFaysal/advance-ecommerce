/**
 * Pure checks for the Phase 5 vendor fulfilment state machine.
 * Run: `npx tsx src/vendors/fulfilment.check.ts` (non-zero on failure).
 * DB-backed paths are proven against scratch Postgres in the phase
 * report, not here. Not imported by app code.
 */
import assert from "node:assert/strict";
import {
  availableVendorActions,
  vendorActionAllowed,
  VENDOR_ACTION_TARGET,
} from "./fulfilment";

let n = 0;
const check = (label: string, fn: () => void) => { fn(); n += 1; console.log(`ok ${n} - ${label}`); };

check("happy path PENDING→CONFIRMED→PACKED→READY_TO_SHIP→SHIPPED", () => {
  assert.equal(vendorActionAllowed("PENDING", "accept"), true);
  assert.equal(VENDOR_ACTION_TARGET.accept, "CONFIRMED");
  assert.equal(vendorActionAllowed("CONFIRMED", "pack"), true);
  assert.equal(vendorActionAllowed("PROCESSING", "pack"), true);
  assert.equal(vendorActionAllowed("PACKED", "ready"), true);
  assert.equal(vendorActionAllowed("READY_TO_SHIP", "ship-courier"), true);
  assert.equal(vendorActionAllowed("PACKED", "ship-manual"), true);
});

check("no skipping: cannot pack/ship a PENDING slice, cannot ship CONFIRMED", () => {
  assert.equal(vendorActionAllowed("PENDING", "pack"), false);
  assert.equal(vendorActionAllowed("PENDING", "ship-courier"), false);
  assert.equal(vendorActionAllowed("CONFIRMED", "ship-courier"), false);
  assert.equal(vendorActionAllowed("CONFIRMED", "ready"), false);
});

check("cancel-request only while unshipped; withdraw only from CANCEL_REQUESTED", () => {
  for (const s of ["PENDING", "CONFIRMED", "PROCESSING", "PACKED", "READY_TO_SHIP"]) {
    assert.equal(vendorActionAllowed(s, "cancel-request"), true, s);
  }
  for (const s of ["SHIPPED", "DELIVERED", "FAILED", "RETURNED", "CANCELLED"]) {
    assert.equal(vendorActionAllowed(s, "cancel-request"), false, s);
  }
  assert.deepEqual(availableVendorActions("CANCEL_REQUESTED"), ["withdraw-cancel"]);
});

check("terminal/shipped slices expose no vendor write actions", () => {
  for (const s of ["SHIPPED", "DELIVERED", "FAILED", "RETURNING", "RETURNED", "CANCELLED"]) {
    assert.deepEqual(availableVendorActions(s), [], s);
  }
});

console.log(`fulfilment.check: ${n} checks passed`);
