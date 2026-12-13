/**
 * Real EMI hardening tests (W4, 2026-12-13). Pure policy: collection
 * block (payment link / advance / partial), re-initiation gate,
 * refund constraints on a live bank plan, total-locked edits, cancel
 * note, degenerate config (min=0 / sub-৳1 instalment / zero total),
 * and the staff/manual no-EMI contract.
 * Run: npx tsx --test src/payments/emi/hardening.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allPlans,
  parseEmiConfigDoc,
  planQuote,
  validateEmiConfig,
  type EmiConfig,
} from "./engine";
import {
  emiCancelNoteText,
  emiCollectionBlock,
  emiEditBlock,
  emiRefundBlock,
  emiReinitiationBlock,
  validateEmiSelection,
} from "./order";
import { manualOrderSchema } from "../../orders/manual-order";

function config(patch: Partial<EmiConfig> = {}): EmiConfig {
  return {
    version: 2,
    enabled: true,
    gateway: "sslcommerz",
    minOrderPoisha: 500_000,
    banks: [{ id: "brac-bank", name: "BRAC Bank", enabled: true }],
    tenures: [
      { months: 6, rateBps: 450, bearer: "merchant" },
      { months: 12, rateBps: 900, bearer: "customer" },
      { months: 24, rateBps: 0, bearer: "bank" },
    ],
    bankOverrides: [],
    ...patch,
  };
}

test("collection block: pending + chosen blocked, failed/not_applied/none allowed", () => {
  assert.equal(emiCollectionBlock("pending")?.code, "EMI_COLLECTION_BLOCKED");
  assert.equal(emiCollectionBlock("chosen")?.code, "EMI_COLLECTION_BLOCKED");
  assert.equal(emiCollectionBlock("failed"), null);
  assert.equal(emiCollectionBlock("not_applied"), null);
  assert.equal(emiCollectionBlock("none"), null);
  // Admin-visible reason in both languages, naming the right path.
  const block = emiCollectionBlock("pending");
  assert.ok(block && block.copy.bn.length > 20 && block.copy.en.includes("Re-initiate"));
});

test("re-initiation gate: only pending/failed may start a new session", () => {
  assert.equal(emiReinitiationBlock("pending"), null);
  assert.equal(emiReinitiationBlock("failed"), null);
  assert.equal(emiReinitiationBlock("chosen")?.code, "EMI_NOT_REINITIABLE");
  assert.equal(emiReinitiationBlock("not_applied")?.code, "EMI_NOT_REINITIABLE");
  assert.equal(emiReinitiationBlock("none")?.code, "EMI_NOT_AN_EMI_ORDER");
});

test("refund policy: chosen blocks partial + non-gateway, allows full gateway", () => {
  const refundable = 1_200_000;
  assert.equal(
    emiRefundBlock({ status: "chosen", amountPoisha: 100_000, refundablePoisha: refundable, method: "gateway" })?.code,
    "EMI_PARTIAL_REFUND_BLOCKED",
  );
  assert.equal(
    emiRefundBlock({ status: "chosen", amountPoisha: refundable, refundablePoisha: refundable, method: "bkash" })?.code,
    "EMI_REFUND_REQUIRES_GATEWAY",
  );
  assert.equal(
    emiRefundBlock({ status: "chosen", amountPoisha: refundable, refundablePoisha: refundable, method: "gateway" }),
    null,
  );
  // No live plan -> ordinary refund rules.
  for (const status of ["none", "pending", "failed", "not_applied"] as const) {
    assert.equal(
      emiRefundBlock({ status, amountPoisha: 100_000, refundablePoisha: refundable, method: "bkash" }),
      null,
      status,
    );
  }
});

test("edit policy: any total change on an EMI order is locked, same-total passes", () => {
  for (const status of ["pending", "failed", "chosen", "not_applied"] as const) {
    assert.equal(
      emiEditBlock({ status, beforeTotalPoisha: 1_200_000, afterTotalPoisha: 1_300_000 })?.code,
      "EMI_TOTAL_LOCKED",
      status,
    );
    assert.equal(
      emiEditBlock({ status, beforeTotalPoisha: 1_200_000, afterTotalPoisha: 1_100_000 })?.code,
      "EMI_TOTAL_LOCKED",
      status,
    );
    assert.equal(
      emiEditBlock({ status, beforeTotalPoisha: 1_200_000, afterTotalPoisha: 1_200_000 }),
      null,
      status,
    );
  }
  assert.equal(
    emiEditBlock({ status: "none", beforeTotalPoisha: 1_200_000, afterTotalPoisha: 9 }),
    null,
  );
});

test("cancel note: chosen warns plan survives, pending/failed reassure, none silent", () => {
  assert.ok(emiCancelNoteText("chosen")?.includes("did NOT cancel the bank EMI plan"));
  assert.ok(emiCancelNoteText("pending")?.includes("no bank instalment plan exists"));
  assert.ok(emiCancelNoteText("failed")?.includes("no bank instalment plan exists"));
  assert.equal(emiCancelNoteText("not_applied"), null);
  assert.equal(emiCancelNoteText("none"), null);
});

test("degenerate config: enabled + min 0 rejected, disabled + min 0 legal", () => {
  const bad = validateEmiConfig({ ...config(), minOrderPoisha: 0 });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.ok(bad.problems.some((p) => p.includes("minOrderPoisha")));
  const off = validateEmiConfig({ ...config(), enabled: false, minOrderPoisha: 0 });
  assert.equal(off.ok, true);
  // A stored enabled/min-0 doc (saved before W4) degrades to EMI off,
  // never to offering EMI on any amount.
  const parsed = parseEmiConfigDoc(JSON.stringify({ ...config(), minOrderPoisha: 0 }));
  assert.equal(parsed.enabled, false);
  assert.deepEqual(parsed.banks, []);
});

test("degenerate amounts: zero total 422s, sub-৳1 instalment never quoted", () => {
  const zero = validateEmiSelection({
    selection: { bankId: "brac-bank", months: 12 },
    paymentMethod: "sslcommerz",
    principalPoisha: 0,
    offered: true,
    config: config(),
  });
  assert.deepEqual(zero.ok, false);
  if (!zero.ok) assert.equal(zero.code, "EMI_INVALID_AMOUNT");

  // Merchant set a tiny floor: ৳20 over 24 months = 83 poisha/month.
  const tiny = config({ minOrderPoisha: 100 });
  assert.equal(planQuote(2_000, 24, "brac-bank", tiny), null);
  assert.equal(planQuote(2_000, 6, "brac-bank", tiny)?.monthlyPoisha, 334);
  assert.deepEqual(
    allPlans(2_000, tiny, "brac-bank").map((p) => p.months),
    [6, 12],
  );
  const sel = validateEmiSelection({
    selection: { bankId: "brac-bank", months: 24 },
    paymentMethod: "sslcommerz",
    principalPoisha: 2_000,
    offered: true,
    config: tiny,
  });
  assert.equal(sel.ok, false);
  if (!sel.ok) assert.equal(sel.code, "EMI_BELOW_MINIMUM");
});

test("below-minimum after discounts: final total is what counts", () => {
  // ৳6,000 cart, coupon/loyalty/gift-card/store-credit bring the
  // final principal to ৳4,500 < ৳5,000 floor -> honest refusal.
  const r = validateEmiSelection({
    selection: { bankId: "brac-bank", months: 6 },
    paymentMethod: "sslcommerz",
    principalPoisha: 600_000 - 150_000,
    offered: true,
    config: config(),
  });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, "EMI_BELOW_MINIMUM");
    assert.equal(r.minOrderPoisha, 500_000);
  }
});

test("staff/manual orders have no EMI path: schema strips any emi field", () => {
  const parsed = manualOrderSchema.parse({
    phone: "01712345678",
    customerName: "Test Customer",
    address: {
      division: "Dhaka",
      district: "Dhaka",
      upazila: "Mirpur",
      addressLine: "House 1, Road 2",
    },
    items: [{ variantId: "v1", quantity: 1, unitPricePoisha: 1_200_000 }],
    // Manual methods are cod/bkash/nagad only — there is not even a
    // card method to hang EMI on.
    paymentMethod: "bkash",
    emi: { bankId: "brac-bank", months: 12 },
  } as never);
  assert.equal("emi" in parsed, false);
});
