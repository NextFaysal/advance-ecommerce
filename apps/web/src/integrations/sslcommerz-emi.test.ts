/**
 * SSLCommerz EMI adapter tests (W3) — mock fetch + in-memory store,
 * no real gateway calls. Covers: EMI init payload fields (and their
 * absence on plain orders), total_amount = principal, validation
 * evidence capture (chosen / not_applied / failed), callback replay
 * idempotency incl. the PAID-replay evidence self-heal, and the
 * mandatory refund_trans_id.
 * Run: npx tsx --test src/integrations/sslcommerz-emi.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSslCommerzInitPayload,
  createSslCommerzGateway,
  parseSslValidationResponse,
} from "./sslcommerz";
import type { LiveAttemptRecord, LivePaymentStore } from "../payments/live-store";
import type { PaymentInitiateInput } from "./payment";

const CREDS = { storeId: "teststore", storePassword: "testpass" };
const PRINCIPAL = 1_200_000; // ৳12,000

function initiateInput(patch: Partial<PaymentInitiateInput> = {}): PaymentInitiateInput {
  return {
    orderId: "order-1",
    amountPoisha: PRINCIPAL,
    customerPhone: "+8801712345678",
    returnUrl: "https://shop.example/api/v1/public/payments/sslcommerz/callback",
    cancelUrl: "https://shop.example/track",
    idempotencyKey: "prepaid-order-1",
    ...patch,
  };
}

test("EMI payload: emi fields present, total_amount is principal only", () => {
  const payload = buildSslCommerzInitPayload(
    CREDS,
    initiateInput({ emi: { months: 12 } }),
    "LIVE-SSL-TEST",
  );
  assert.equal(payload.emi_option, "1");
  assert.equal(payload.emi_selected_inst, "12");
  assert.equal(payload.emi_max_inst_option, "12");
  assert.equal(payload.emi_allow_only, "1");
  // Principal only — customer-borne interest is NOT added here; the
  // gateway charges it on top and validation amount stays exact.
  assert.equal(payload.total_amount, "12000.00");
});

test("plain payload carries no emi fields (byte-identical behaviour)", () => {
  const payload = buildSslCommerzInitPayload(CREDS, initiateInput(), "LIVE-SSL-TEST");
  for (const key of ["emi_option", "emi_selected_inst", "emi_max_inst_option", "emi_allow_only"]) {
    assert.equal(key in payload, false, key);
  }
  assert.equal(payload.total_amount, "12000.00");
});

test("validation parse captures emi evidence defensively", () => {
  const rec = parseSslValidationResponse({
    status: "VALID",
    tran_id: "LIVE-SSL-TEST",
    amount: "12000.00",
    currency_type: "BDT",
    bank_tran_id: "BANK123",
    emi_instalment: "12",
    emi_amount: "1080.00",
    card_issuer: "BRAC Bank Ltd",
  });
  assert.equal(rec?.amountPoisha, PRINCIPAL);
  assert.deepEqual(rec?.emi, {
    instalment: 12,
    chargePoisha: 108_000,
    cardIssuer: "BRAC Bank Ltd",
  });
  const plain = parseSslValidationResponse({
    status: "VALID",
    tran_id: "LIVE-SSL-TEST",
    amount: "12000.00",
  });
  assert.deepEqual(plain?.emi, { instalment: null, chargePoisha: null, cardIssuer: null });
});

/* In-memory LivePaymentStore fake (records EMI evidence calls). */
function fakeStore() {
  const attempts = new Map<string, LiveAttemptRecord>();
  const emiCalls: Array<{ orderId: string; outcome: string; instalment: number | null }> = [];
  const store: LivePaymentStore = {
    async getOrCreateAttempt(input) {
      const existing = attempts.get(input.attemptId);
      if (existing) return existing;
      const attempt: LiveAttemptRecord = {
        attemptId: input.attemptId,
        method: input.method,
        orderId: input.orderRef,
        amountPoisha: input.amountPoisha,
        paidPoisha: 0,
        refundedPoisha: 0,
        gatewayTransactionId: input.gatewayTransactionId,
        gatewayResponseRef: null,
        status: "UNPAID",
      };
      attempts.set(input.attemptId, attempt);
      return attempt;
    },
    async findAttemptById(attemptId) {
      return attempts.get(attemptId) ?? null;
    },
    async findAttemptByResponseRef() {
      return null;
    },
    async setGatewayResponseRef(attemptId, ref) {
      const a = attempts.get(attemptId);
      if (a) a.gatewayResponseRef = ref;
    },
    async applyStatus(attemptId, status, paidPoisha) {
      const a = attempts.get(attemptId);
      if (!a) return null;
      a.status = status;
      if (paidPoisha !== undefined) a.paidPoisha = paidPoisha;
      return a;
    },
    async recordRefund({ attemptId, amountPoisha }) {
      const a = attempts.get(attemptId);
      if (!a) return null;
      a.refundedPoisha += amountPoisha;
      a.status = a.refundedPoisha >= a.paidPoisha ? "REFUNDED" : "PARTIALLY_REFUNDED";
      return { status: a.status, refundedPoisha: a.refundedPoisha };
    },
    async applyEmiEvidence(orderId, outcome, evidence) {
      emiCalls.push({ orderId, outcome, instalment: evidence.instalment });
    },
    async markOrderPayment() {},
  };
  return { store, attempts, emiCalls };
}

function gatewayWith(validation: Record<string, unknown>, fake: ReturnType<typeof fakeStore>) {
  const urls: string[] = [];
  const fetchFn = async (url: string) => {
    urls.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => validation,
    } as Response;
  };
  const gateway = createSslCommerzGateway(CREDS, {
    mode: "live",
    fetchFn,
    store: fake.store,
  });
  return { gateway, urls };
}

async function initiatedAttempt(fake: ReturnType<typeof fakeStore>) {
  const attempt = await fake.store.getOrCreateAttempt({
    method: "sslcommerz",
    orderRef: "order-1",
    amountPoisha: PRINCIPAL,
    attemptId: "LIVE-SSL-TEST",
    gatewayTransactionId: "LIVE-SSL-TEST",
    idempotencyKey: "prepaid-order-1",
  });
  return attempt;
}

test("verify paid + instalment evidence -> chosen capture", async () => {
  const fake = fakeStore();
  await initiatedAttempt(fake);
  const { gateway } = gatewayWith(
    {
      status: "VALID",
      tran_id: "LIVE-SSL-TEST",
      amount: "12000.00",
      currency_type: "BDT",
      bank_tran_id: "BANK123",
      emi_instalment: "12",
      emi_amount: "1080.00",
      card_issuer: "BRAC Bank Ltd",
    },
    fake,
  );
  const result = await gateway.verify({
    paymentAttemptId: "LIVE-SSL-TEST",
    gatewayTransactionId: "val-1",
    idempotencyKey: "ssl-ipn:LIVE-SSL-TEST:val-1",
  });
  assert.equal(result.status, "PAID");
  assert.deepEqual(fake.emiCalls, [{ orderId: "order-1", outcome: "paid", instalment: 12 }]);
});

test("verify paid without EMI evidence -> not_applied capture (paid in full)", async () => {
  const fake = fakeStore();
  await initiatedAttempt(fake);
  const { gateway } = gatewayWith(
    { status: "VALID", tran_id: "LIVE-SSL-TEST", amount: "12000.00", currency_type: "BDT" },
    fake,
  );
  const result = await gateway.verify({
    paymentAttemptId: "LIVE-SSL-TEST",
    gatewayTransactionId: "val-1",
    idempotencyKey: "k",
  });
  assert.equal(result.status, "PAID");
  assert.deepEqual(fake.emiCalls, [{ orderId: "order-1", outcome: "paid", instalment: null }]);
});

test("verify invalid record -> FAILED + EMI failed capture", async () => {
  const fake = fakeStore();
  await initiatedAttempt(fake);
  const { gateway } = gatewayWith(
    { status: "INVALID_TRANSACTION", tran_id: "LIVE-SSL-TEST", amount: "12000.00" },
    fake,
  );
  const result = await gateway.verify({
    paymentAttemptId: "LIVE-SSL-TEST",
    gatewayTransactionId: "val-1",
    idempotencyKey: "k",
  });
  assert.equal(result.status, "FAILED");
  assert.deepEqual(fake.emiCalls, [{ orderId: "order-1", outcome: "failed", instalment: null }]);
});

test("callback replay on PAID attempt re-captures evidence, stays PAID", async () => {
  const fake = fakeStore();
  const attempt = await initiatedAttempt(fake);
  attempt.status = "PAID";
  attempt.paidPoisha = PRINCIPAL;
  const { gateway } = gatewayWith(
    {
      status: "VALIDATED",
      tran_id: "LIVE-SSL-TEST",
      amount: "12000.00",
      emi_instalment: "6",
      emi_amount: "540.00",
      card_issuer: "City Bank",
    },
    fake,
  );
  const result = await gateway.verify({
    paymentAttemptId: "LIVE-SSL-TEST",
    gatewayTransactionId: "val-1",
    idempotencyKey: "k",
  });
  assert.equal(result.status, "PAID");
  assert.deepEqual(fake.emiCalls, [{ orderId: "order-1", outcome: "paid", instalment: 6 }]);
});

test("refund sends mandatory refund_trans_id (unique, retry-stable)", async () => {
  const fake = fakeStore();
  const attempt = await initiatedAttempt(fake);
  attempt.status = "PAID";
  attempt.paidPoisha = PRINCIPAL;
  attempt.gatewayResponseRef = "BANK123";
  const { gateway, urls } = gatewayWith({ status: "success" }, fake);
  const refund = () =>
    gateway.refund({
      paymentId: "LIVE-SSL-TEST",
      amountPoisha: 100_000,
      reason: "customer request",
      idempotencyKey: "refund-1",
    });
  await refund();
  await refund();
  const params = urls.map((u) => new URL(u).searchParams);
  assert.ok(params[0].get("refund_trans_id"), "refund_trans_id present");
  assert.equal(params[0].get("refund_trans_id"), params[0].get("refe_id"));
  // Same idempotency key -> same refund_trans_id (no double refund).
  assert.equal(params[0].get("refund_trans_id"), params[1].get("refund_trans_id"));
});
