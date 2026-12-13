/**
 * Real EMI order wiring tests (W3). Pure-logic: selection
 * re-validation, snapshot math, gateway-evidence parsing, the
 * status machine under replay, fraud adjustment, read view.
 * Adapter-level tests (payload fields, verify capture, refund
 * refund_trans_id) live in src/integrations/sslcommerz-emi.test.ts.
 * Run: npx tsx --test src/payments/emi/order.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EmiConfig } from "./engine";
import {
  adjustFraudEnforcementForEmi,
  emiOrderView,
  nextEmiStatus,
  parseEmiGatewayEvidence,
  validateEmiSelection,
  type EmiGatewayEvidence,
  type EmiOrderRow,
} from "./order";

function config(patch: Partial<EmiConfig> = {}): EmiConfig {
  return {
    version: 2,
    enabled: true,
    gateway: "sslcommerz",
    minOrderPoisha: 500_000, // ৳5,000
    banks: [
      { id: "brac-bank", name: "BRAC Bank", nameBn: "ব্র্যাক ব্যাংক", enabled: true },
      { id: "city-bank", name: "City Bank", enabled: true },
      { id: "old-bank", name: "Old Bank", enabled: false },
    ],
    tenures: [
      { months: 3, rateBps: 0, bearer: "bank" },
      { months: 6, rateBps: 450, bearer: "merchant" },
      { months: 12, rateBps: 900, bearer: "customer" },
    ],
    bankOverrides: [{ bankId: "city-bank", months: 12, rateBps: 0, bearer: "bank" }],
    ...patch,
  };
}

const PRINCIPAL = 1_200_000; // ৳12,000

function select(patch: Record<string, unknown> = {}) {
  return validateEmiSelection({
    selection: { bankId: "brac-bank", months: 12 },
    paymentMethod: "sslcommerz",
    principalPoisha: PRINCIPAL,
    offered: true,
    config: config(),
    ...patch,
  } as Parameters<typeof validateEmiSelection>[0]);
}

test("valid selection snapshots the server quote (customer-borne)", () => {
  const r = select();
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.snapshot.bankId, "brac-bank");
  assert.equal(r.snapshot.bankName, "BRAC Bank");
  assert.equal(r.snapshot.months, 12);
  assert.equal(r.snapshot.rateBps, 900);
  assert.equal(r.snapshot.interestPoisha, 108_000); // 9% of ৳12,000
  assert.equal(r.snapshot.bearer, "customer");
  assert.equal(r.snapshot.totalPayablePoisha, PRINCIPAL + 108_000);
  assert.equal(r.snapshot.merchantCostPoisha, 0);
  assert.equal(
    r.snapshot.schedulePoisha.reduce((a, b) => a + b, 0),
    r.snapshot.totalPayablePoisha,
  );
  assert.equal(r.snapshot.monthlyPoisha, r.snapshot.schedulePoisha[0]);
});

test("merchant-borne: customer pays principal, cost recorded", () => {
  const r = select({ selection: { bankId: "brac-bank", months: 6 } });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.snapshot.bearer, "merchant");
  assert.equal(r.snapshot.totalPayablePoisha, PRINCIPAL);
  assert.equal(r.snapshot.merchantCostPoisha, 54_000); // 4.5%
});

test("bank override wins over tenure default", () => {
  const r = select({ selection: { bankId: "city-bank", months: 12 } });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.snapshot.bearer, "bank");
  assert.equal(r.snapshot.interestPoisha, 0);
  assert.equal(r.snapshot.totalPayablePoisha, PRINCIPAL);
});

test("rejections carry honest codes, never a silent downgrade", () => {
  assert.deepEqual(
    [select({ offered: false }), select({ config: config({ enabled: false }) })].map(
      (r) => (r.ok ? "ok" : r.code),
    ),
    ["EMI_NOT_OFFERED", "EMI_NOT_OFFERED"],
  );
  const cod = select({ paymentMethod: "cod" });
  assert.equal(cod.ok ? "ok" : cod.code, "EMI_REQUIRES_SSLCOMMERZ");
  const bkash = select({ paymentMethod: "bkash" });
  assert.equal(bkash.ok ? "ok" : bkash.code, "EMI_REQUIRES_SSLCOMMERZ");
  const unknownBank = select({ selection: { bankId: "nope", months: 12 } });
  assert.equal(unknownBank.ok ? "ok" : unknownBank.code, "EMI_BANK_NOT_OFFERED");
  const disabledBank = select({ selection: { bankId: "old-bank", months: 12 } });
  assert.equal(disabledBank.ok ? "ok" : disabledBank.code, "EMI_BANK_NOT_OFFERED");
  const tenure = select({ selection: { bankId: "brac-bank", months: 9 } });
  assert.equal(tenure.ok ? "ok" : tenure.code, "EMI_TENURE_NOT_OFFERED");
  const below = select({ principalPoisha: 499_999 });
  assert.equal(below.ok ? "ok" : below.code, "EMI_BELOW_MINIMUM");
  if (!below.ok) assert.equal(below.minOrderPoisha, 500_000);
  const atMin = select({ principalPoisha: 500_000 });
  assert.equal(atMin.ok, true);
});

test("evidence parsing is defensive (strings, empty, garbage)", () => {
  assert.deepEqual(
    parseEmiGatewayEvidence({
      emi_instalment: "12",
      emi_amount: "1080.50",
      card_issuer: "BRAC Bank Ltd",
    }),
    { instalment: 12, chargePoisha: 108_050, cardIssuer: "BRAC Bank Ltd" },
  );
  assert.deepEqual(parseEmiGatewayEvidence({ emi_instalment: 6, emi_amount: 540 }), {
    instalment: 6,
    chargePoisha: 54_000,
    cardIssuer: null,
  });
  for (const raw of [
    {},
    { emi_instalment: "", emi_amount: "", card_issuer: "" },
    { emi_instalment: "0", emi_amount: "abc" },
    { emi_instalment: "-3", emi_amount: "1.234" },
    null,
    "nope",
  ]) {
    assert.deepEqual(parseEmiGatewayEvidence(raw), {
      instalment: null,
      chargePoisha: null,
      cardIssuer: null,
    });
  }
});

const WITH_EMI: EmiGatewayEvidence = { instalment: 12, chargePoisha: 108_000, cardIssuer: "BRAC" };
const NO_EMI: EmiGatewayEvidence = { instalment: null, chargePoisha: null, cardIssuer: null };

test("status machine: pending -> chosen / not_applied / failed", () => {
  assert.equal(nextEmiStatus("pending", "paid", WITH_EMI), "chosen");
  assert.equal(nextEmiStatus("pending", "paid", NO_EMI), "not_applied");
  assert.equal(nextEmiStatus("pending", "failed", NO_EMI), "failed");
});

test("status machine is replay-idempotent and never downgrades chosen", () => {
  // Same outcome applied twice = same status (callback + IPN replay).
  assert.equal(nextEmiStatus("chosen", "paid", WITH_EMI), "chosen");
  assert.equal(nextEmiStatus("not_applied", "paid", NO_EMI), "not_applied");
  assert.equal(nextEmiStatus("failed", "failed", NO_EMI), "failed");
  // A stray failure record never un-chooses / un-pays.
  assert.equal(nextEmiStatus("chosen", "failed", NO_EMI), "chosen");
  assert.equal(nextEmiStatus("not_applied", "failed", NO_EMI), "not_applied");
  // Late success heals failed / not_applied when evidence shows EMI.
  assert.equal(nextEmiStatus("failed", "paid", WITH_EMI), "chosen");
  assert.equal(nextEmiStatus("failed", "paid", NO_EMI), "not_applied");
  assert.equal(nextEmiStatus("not_applied", "paid", WITH_EMI), "chosen");
  // Evidence never invents EMI on a plain order.
  assert.equal(nextEmiStatus("none", "paid", WITH_EMI), "none");
  assert.equal(nextEmiStatus("none", "failed", NO_EMI), "none");
});

test("fraud: EMI degrades require_advance/OTP, hard block stays", () => {
  const base = { blocked: false, blockKind: null, advanceRequired: true, requiresOtp: true };
  const adjusted = adjustFraudEnforcementForEmi(base, true);
  assert.equal(adjusted.advanceRequired, false);
  assert.equal(adjusted.requiresOtp, false);
  assert.equal(adjusted.emiAdjusted, true);
  // Non-EMI untouched.
  const plain = adjustFraudEnforcementForEmi(base, false);
  assert.equal(plain.advanceRequired, true);
  assert.equal(plain.emiAdjusted, false);
  // Blacklist / blocked customer still blocks even with EMI.
  const blocked = adjustFraudEnforcementForEmi({ ...base, blocked: true }, true);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.emiAdjusted, false);
});

function row(patch: Partial<EmiOrderRow> = {}): EmiOrderRow {
  return {
    emiBankId: "brac-bank",
    emiBankName: "BRAC Bank",
    emiMonths: 12,
    emiRateBps: 900,
    emiMonthlyPoisha: 109_000,
    emiInterestPoisha: 108_000,
    emiBearer: "customer",
    emiTotalPayablePoisha: 1_308_000,
    emiMerchantCostPoisha: 0,
    emiSchedulePoisha: Array(12).fill(109_000),
    emiStatus: "pending",
    emiGatewayInstalment: null,
    emiGatewayChargePoisha: null,
    emiCardIssuer: null,
    ...patch,
  };
}

test("read view: null for non-EMI, attention flags honest", () => {
  assert.equal(emiOrderView(row({ emiBankId: null, emiStatus: "none" })), null);
  const pending = emiOrderView(row());
  assert.equal(pending?.status, "pending");
  assert.equal(pending?.needsAttention, false);
  const notApplied = emiOrderView(row({ emiStatus: "not_applied" }));
  assert.equal(notApplied?.needsAttention, true);
  const chosenMatch = emiOrderView(row({ emiStatus: "chosen", emiGatewayInstalment: 12 }));
  assert.equal(chosenMatch?.needsAttention, false);
  const chosenMismatch = emiOrderView(row({ emiStatus: "chosen", emiGatewayInstalment: 6 }));
  assert.equal(chosenMismatch?.needsAttention, true);
  // Garbage schedule degrades to empty, never crashes the invoice.
  assert.deepEqual(emiOrderView(row({ emiSchedulePoisha: "junk" }))?.schedulePoisha, []);
});
