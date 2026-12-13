/**
 * Real EMI pilot E2E (W4, 2026-12-13) — seeded, mock gateway.
 *
 * No scratch Postgres is available on this VM (nothing listening on
 * 5432, DATABASE_URL unset), so this is the store-level pilot pattern
 * the earlier programmes used: an in-memory order store + in-memory
 * LivePaymentStore, driving the REAL production modules end to end —
 * engine quote -> selection validation/snapshot -> SSLCommerz init
 * payload -> mock validation through the real adapter verify() ->
 * evidence application via the real nextEmiStatus() machine (the
 * exact decision order-db.applyEmiGatewayEvidence persists) ->
 * replay / not_applied / failed / below-minimum / non-EMI control.
 * The only simulated parts are persistence and the gateway HTTP
 * responses; every money/status decision is production code.
 *
 * Run TWICE and compare counts:
 *   npx tsx --test src/payments/emi/pilot.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allPlans,
  cheapestMonthly,
  planQuote,
  toPublicEmiConfigV2,
  validateEmiConfig,
  type EmiConfig,
} from "./engine";
import {
  emiCollectionBlock,
  emiOrderView,
  nextEmiStatus,
  validateEmiSelection,
  type EmiGatewayEvidence,
  type EmiOrderSnapshot,
  type EmiOrderStatus,
} from "./order";
import {
  buildSslCommerzInitPayload,
  createSslCommerzGateway,
} from "../../integrations/sslcommerz";
import type {
  LiveAttemptRecord,
  LivePaymentStore,
} from "../live-store";

/* ---------------- seeded config: module.emi ON + merchant config -- */

const seeded = validateEmiConfig({
  version: 2,
  enabled: true,
  gateway: "sslcommerz",
  minOrderPoisha: 500_000, // ৳5,000
  banks: [
    { id: "brac-bank", name: "BRAC Bank", nameBn: "ব্র্যাক ব্যাংক", enabled: true },
    { id: "city-bank", name: "City Bank", nameBn: "সিটি ব্যাংক", enabled: true },
    { id: "old-bank", name: "Old Bank", enabled: false },
  ],
  tenures: [
    { months: 6, rateBps: 450, bearer: "merchant" }, // merchant-borne
    { months: 12, rateBps: 900, bearer: "customer" }, // customer-borne
  ],
  bankOverrides: [{ bankId: "city-bank", months: 12, rateBps: 0, bearer: "bank" }],
});
assert.equal(seeded.ok, true);
const config: EmiConfig = seeded.ok ? seeded.config : (null as never);
const PRINCIPAL = 1_200_000; // ৳12,000 final total

/* ---------------- in-memory order store (store-level pilot) ------- */

interface PilotOrder {
  id: string;
  totalPoisha: number;
  snapshot: EmiOrderSnapshot | null;
  emiStatus: EmiOrderStatus;
  evidence: EmiGatewayEvidence;
  notes: string[];
}
const orders = new Map<string, PilotOrder>();
let orderSeq = 0;

/** Mirror of order-db.applyEmiGatewayEvidence's decision + writes. */
function applyEvidence(orderId: string, outcome: "paid" | "failed", evidence: EmiGatewayEvidence) {
  const order = orders.get(orderId);
  if (!order || !order.snapshot || order.emiStatus === "none") return;
  const current = order.emiStatus;
  const next = nextEmiStatus(current, outcome, evidence);
  order.emiStatus = next;
  order.evidence = {
    instalment: evidence.instalment ?? order.evidence.instalment,
    chargePoisha: evidence.chargePoisha ?? order.evidence.chargePoisha,
    cardIssuer: evidence.cardIssuer ?? order.evidence.cardIssuer,
  };
  if (next === "not_applied" && current !== "not_applied") {
    order.notes.push("EMI not applied — admin attention");
  }
}

/** Checkout order-create seam: validate selection, freeze snapshot. */
function createOrder(input: {
  principalPoisha: number;
  emi?: { bankId: string; months: number };
}): { ok: true; order: PilotOrder } | { ok: false; code: string } {
  let snapshot: EmiOrderSnapshot | null = null;
  if (input.emi) {
    const r = validateEmiSelection({
      selection: input.emi,
      paymentMethod: "sslcommerz",
      principalPoisha: input.principalPoisha,
      offered: true, // module.emi flag ON + merchant toggle ON
      config,
    });
    if (!r.ok) return { ok: false, code: r.code }; // 422, NO order
    snapshot = r.snapshot;
  }
  orderSeq += 1;
  const order: PilotOrder = {
    id: `pilot-order-${orderSeq}`,
    totalPoisha: input.principalPoisha,
    snapshot,
    emiStatus: snapshot ? "pending" : "none",
    evidence: { instalment: null, chargePoisha: null, cardIssuer: null },
    notes: [],
  };
  orders.set(order.id, order);
  return { ok: true, order };
}

/* ---------------- mock gateway (real adapter, fake HTTP+store) ---- */

function fakeLiveStore() {
  const attempts = new Map<string, LiveAttemptRecord>();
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
      applyEvidence(orderId, outcome, evidence);
    },
    async markOrderPayment() {},
  };
  return { store, attempts };
}

const CREDS = { storeId: "pilotstore", storePassword: "pilotpass" };

function mockGateway(validation: Record<string, unknown>, fake: ReturnType<typeof fakeLiveStore>) {
  const initBodies: string[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.includes("/gwprocess/")) {
      initBodies.push(String(init?.body ?? ""));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: "SUCCESS",
          GatewayPageURL: "https://sandbox.sslcommerz.example/pay/pilot",
        }),
      } as Response;
    }
    return { ok: true, status: 200, json: async () => validation } as Response;
  };
  const gateway = createSslCommerzGateway(CREDS, { mode: "live", fetchFn, store: fake.store });
  return { gateway, initBodies };
}

async function initiateAndVerify(
  order: PilotOrder,
  validation: Record<string, unknown>,
  keySuffix: string,
) {
  const fake = fakeLiveStore();
  const { gateway, initBodies } = mockGateway(validation, fake);
  const init = await gateway.initiate({
    orderId: order.id,
    amountPoisha: order.totalPoisha, // principal only
    customerPhone: "+8801712345678",
    returnUrl: "https://shop.example/api/v1/public/payments/sslcommerz/callback",
    cancelUrl: "https://shop.example/track",
    idempotencyKey: `prepaid-${order.id}-${keySuffix}`,
    ...(order.snapshot ? { emi: { months: order.snapshot.months } } : {}),
  });
  const attempt = [...fake.attempts.values()][0];
  const verify = () =>
    gateway.verify({
      paymentAttemptId: init.paymentAttemptId,
      gatewayTransactionId: `val-${keySuffix}`,
      idempotencyKey: `ssl-ipn:${init.paymentAttemptId}:val-${keySuffix}`,
    });
  return { fake, gateway, init, initBodies, attempt, verify };
}

/* ---------------- the pilot flow ---------------------------------- */

test("pilot 1: PDP quote math (customer-borne, merchant-borne, bank override)", () => {
  const customer = planQuote(PRINCIPAL, 12, "brac-bank", config);
  assert.ok(customer);
  assert.equal(customer.interestPoisha, 108_000); // 9% of ৳12,000
  assert.equal(customer.totalPayablePoisha, 1_308_000);
  assert.equal(customer.monthlyPoisha, 109_000);
  assert.equal(customer.schedulePoisha.reduce((a, b) => a + b, 0), 1_308_000);

  const merchant = planQuote(PRINCIPAL, 6, "brac-bank", config);
  assert.ok(merchant);
  assert.equal(merchant.merchantCostPoisha, 54_000); // 4.5% merchant cost
  assert.equal(merchant.totalPayablePoisha, PRINCIPAL); // customer pays principal
  assert.equal(merchant.monthlyPoisha, 200_000);

  const bankPromo = planQuote(PRINCIPAL, 12, "city-bank", config);
  assert.ok(bankPromo);
  assert.equal(bankPromo.bearer, "bank");
  assert.equal(bankPromo.totalPayablePoisha, PRINCIPAL);

  assert.deepEqual(allPlans(PRINCIPAL, config, "brac-bank").map((p) => p.months), [6, 12]);
  assert.deepEqual(cheapestMonthly(PRINCIPAL, config, "brac-bank"), {
    months: 12,
    monthlyPoisha: 109_000,
  });
  // Public projection hides the merchant's absorbed rate.
  const pub = toPublicEmiConfigV2(config);
  assert.equal(pub.tenures.find((t) => t.months === 6)?.rateBps, 0);
  assert.equal(pub.tenures.find((t) => t.months === 12)?.rateBps, 900);
  assert.deepEqual(pub.banks.map((b) => b.id), ["brac-bank", "city-bank"]);
});

test("pilot 2: checkout selection -> order with frozen snapshot -> EMI initiation payload", async () => {
  const created = createOrder({
    principalPoisha: PRINCIPAL,
    emi: { bankId: "brac-bank", months: 12 },
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const order = created.order;
  assert.equal(order.emiStatus, "pending");
  assert.equal(order.snapshot?.monthlyPoisha, 109_000);
  assert.equal(order.snapshot?.totalPayablePoisha, 1_308_000);
  assert.equal(order.snapshot?.bearer, "customer");
  // While pending, no payment link may collect this principal.
  assert.equal(emiCollectionBlock(order.emiStatus)?.code, "EMI_COLLECTION_BLOCKED");

  const payload = buildSslCommerzInitPayload(
    CREDS,
    {
      orderId: order.id,
      amountPoisha: order.totalPoisha,
      customerPhone: "+8801712345678",
      returnUrl: "https://shop.example/callback",
      cancelUrl: "https://shop.example/track",
      idempotencyKey: `prepaid-${order.id}`,
      emi: { months: 12 },
    },
    "LIVE-SSL-PILOT",
  );
  assert.equal(payload.emi_option, "1");
  assert.equal(payload.emi_selected_inst, "12");
  assert.equal(payload.emi_max_inst_option, "12");
  assert.equal(payload.emi_allow_only, "1");
  assert.equal(payload.total_amount, "12000.00"); // principal only

  // Real adapter initiation against the mock gateway HTTP layer.
  const flow = await initiateAndVerify(order, {}, "chosen");
  assert.equal(flow.init.status, "UNPAID");
  assert.ok(flow.init.redirectUrl);
  const initParams = new URLSearchParams(flow.initBodies[0]);
  assert.equal(initParams.get("emi_option"), "1");
  assert.equal(initParams.get("emi_selected_inst"), "12");
  assert.equal(initParams.get("emi_allow_only"), "1");
  assert.equal(initParams.get("total_amount"), "12000.00");
  // Mock validation success WITH instalment evidence -> chosen.
  const fake2 = flow.fake;
  const { gateway } = mockGateway(
    {
      status: "VALID",
      tran_id: flow.attempt.attemptId,
      amount: "12000.00",
      currency_type: "BDT",
      bank_tran_id: "BANK-PILOT-1",
      emi_instalment: "12",
      emi_amount: "1080.00",
      card_issuer: "BRAC Bank Ltd",
    },
    fake2,
  );
  const result = await gateway.verify({
    paymentAttemptId: flow.attempt.attemptId,
    gatewayTransactionId: "val-chosen",
    idempotencyKey: "ssl-ipn:chosen",
  });
  assert.equal(result.status, "PAID");
  assert.equal(order.emiStatus, "chosen");
  assert.deepEqual(order.evidence, {
    instalment: 12,
    chargePoisha: 108_000,
    cardIssuer: "BRAC Bank Ltd",
  });
  // Chosen: payment links stay blocked (principal is with the bank).
  assert.equal(emiCollectionBlock(order.emiStatus)?.code, "EMI_COLLECTION_BLOCKED");

  // Callback replay: same validation again -> still chosen, evidence
  // unchanged, no duplicate attention note.
  const replay = await gateway.verify({
    paymentAttemptId: flow.attempt.attemptId,
    gatewayTransactionId: "val-chosen",
    idempotencyKey: "ssl-ipn:chosen-replay",
  });
  assert.equal(replay.status, "PAID");
  assert.equal(order.emiStatus, "chosen");
  assert.equal(order.evidence.instalment, 12);
  assert.equal(order.notes.length, 0);
});

test("pilot 3: paid without EMI evidence -> not_applied + admin attention", async () => {
  const created = createOrder({
    principalPoisha: PRINCIPAL,
    emi: { bankId: "city-bank", months: 6 },
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const order = created.order;
  assert.equal(order.snapshot?.bearer, "merchant");
  assert.equal(order.snapshot?.merchantCostPoisha, 54_000);

  const fake = fakeLiveStore();
  const attempt = await fake.store.getOrCreateAttempt({
    method: "sslcommerz",
    orderRef: order.id,
    amountPoisha: order.totalPoisha,
    attemptId: "LIVE-SSL-PILOT-NA",
    gatewayTransactionId: "LIVE-SSL-PILOT-NA",
    idempotencyKey: `prepaid-${order.id}`,
  });
  const { gateway } = mockGateway(
    {
      status: "VALID",
      tran_id: attempt.attemptId,
      amount: "12000.00",
      currency_type: "BDT",
      bank_tran_id: "BANK-PILOT-2",
      // No emi_* fields: customer paid in full.
    },
    fake,
  );
  const result = await gateway.verify({
    paymentAttemptId: attempt.attemptId,
    gatewayTransactionId: "val-na",
    idempotencyKey: "ssl-ipn:na",
  });
  assert.equal(result.status, "PAID");
  assert.equal(order.emiStatus, "not_applied");
  assert.equal(order.notes.length, 1);
  const view = emiOrderView({
    emiBankId: order.snapshot?.bankId ?? null,
    emiBankName: order.snapshot?.bankName ?? null,
    emiMonths: order.snapshot?.months ?? null,
    emiRateBps: order.snapshot?.rateBps ?? null,
    emiMonthlyPoisha: order.snapshot?.monthlyPoisha ?? null,
    emiInterestPoisha: order.snapshot?.interestPoisha ?? null,
    emiBearer: order.snapshot?.bearer ?? null,
    emiTotalPayablePoisha: order.snapshot?.totalPayablePoisha ?? null,
    emiMerchantCostPoisha: order.snapshot?.merchantCostPoisha ?? null,
    emiSchedulePoisha: order.snapshot?.schedulePoisha ?? null,
    emiStatus: order.emiStatus,
    emiGatewayInstalment: order.evidence.instalment,
    emiGatewayChargePoisha: order.evidence.chargePoisha,
    emiCardIssuer: order.evidence.cardIssuer,
  });
  assert.equal(view?.needsAttention, true);
});

test("pilot 4: gateway failure -> failed, collection unblocked for staff", async () => {
  const created = createOrder({
    principalPoisha: PRINCIPAL,
    emi: { bankId: "brac-bank", months: 6 },
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const order = created.order;
  const fake = fakeLiveStore();
  const attempt = await fake.store.getOrCreateAttempt({
    method: "sslcommerz",
    orderRef: order.id,
    amountPoisha: order.totalPoisha,
    attemptId: "LIVE-SSL-PILOT-F",
    gatewayTransactionId: "LIVE-SSL-PILOT-F",
    idempotencyKey: `prepaid-${order.id}`,
  });
  const { gateway } = mockGateway(
    { status: "INVALID_TRANSACTION", tran_id: attempt.attemptId, amount: "12000.00" },
    fake,
  );
  const result = await gateway.verify({
    paymentAttemptId: attempt.attemptId,
    gatewayTransactionId: "val-f",
    idempotencyKey: "ssl-ipn:f",
  });
  assert.equal(result.status, "FAILED");
  assert.equal(order.emiStatus, "failed");
  // Staff may now re-initiate EMI or explicitly collect in full.
  assert.equal(emiCollectionBlock(order.emiStatus), null);
});

test("pilot 5: below-minimum after coupon -> 422 code, NO order created", () => {
  const before = orders.size;
  const created = createOrder({
    principalPoisha: 600_000 - 150_000, // coupon drops ৳6,000 -> ৳4,500
    emi: { bankId: "brac-bank", months: 6 },
  });
  assert.equal(created.ok, false);
  if (!created.ok) assert.equal(created.code, "EMI_BELOW_MINIMUM");
  assert.equal(orders.size, before);
});

test("pilot 6: non-EMI order unchanged (no emi payload, status none, evidence no-op)", async () => {
  const created = createOrder({ principalPoisha: PRINCIPAL });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const order = created.order;
  assert.equal(order.emiStatus, "none");
  assert.equal(order.snapshot, null);
  const payload = buildSslCommerzInitPayload(
    CREDS,
    {
      orderId: order.id,
      amountPoisha: order.totalPoisha,
      customerPhone: "+8801712345678",
      returnUrl: "https://shop.example/callback",
      cancelUrl: "https://shop.example/track",
      idempotencyKey: `prepaid-${order.id}`,
    },
    "LIVE-SSL-PILOT-PLAIN",
  );
  for (const key of ["emi_option", "emi_selected_inst", "emi_max_inst_option", "emi_allow_only"]) {
    assert.equal(key in payload, false, key);
  }
  assert.equal(payload.total_amount, "12000.00");
  // Even instalment evidence cannot invent an EMI order.
  applyEvidence(order.id, "paid", { instalment: 12, chargePoisha: 1, cardIssuer: "X" });
  assert.equal(order.emiStatus, "none");
  assert.equal(emiCollectionBlock(order.emiStatus), null);
});
