/**
 * Pure checks for the vendor money core. No test runner in this repo:
 * run with `npx tsx src/vendors/money-core.check.ts` (exits non-zero
 * on failure). Not imported by app code.
 */
import assert from "node:assert/strict";
import {
  computeClawback, computeSubOrderCommission, evaluateCommissionRelease,
  overrideCommission, prorateCoupon, summarizeVendorMoney, vendorRefundSourceKey,
} from "./money-core";
import { normalizeMarketplaceConfig, resolveVendorCapabilities } from "./policy";
import { planVendorStatusChange, decideProductApproval } from "./lifecycle";
import { validateVendorPayoutAmount, computeVendorPayoutBalances } from "./payouts";
import type { CommissionLine } from "./types";

let n = 0;
const check = (label: string, fn: () => void) => { fn(); n += 1; console.log(`ok ${n} - ${label}`); };

check("coupon proration sums exactly, largest remainder", () => {
  assert.deepEqual(prorateCoupon([100, 100, 100], 100), [34, 33, 33]);
  assert.deepEqual(prorateCoupon([500, 300], 10_000), [500, 300]); // capped at bases
  assert.deepEqual(prorateCoupon([0, 0], 100), [0, 0]);
});

check("commission on base after line discount + coupon, snapshot rate wins", () => {
  const line = computeSubOrderCommission({
    orderId: "o1", subOrderId: "s1", vendorId: "v1",
    items: [
      { quantity: 2, unitPricePoisha: 10_000, discountPoisha: 2_000, vendorCommissionBpsSnapshot: 500 },
      { quantity: 1, unitPricePoisha: 5_000, merchandiseBasePoisha: 4_000 },
    ],
    subOrderCommissionBps: 1000, vendorCommissionBps: 2000,
    couponSharePoisha: 2_200,
    config: { creditBasis: "DELIVERED", returnWindowDays: 0 },
    deliveredAt: "2026-12-01T00:00:00.000Z",
  });
  // bases 18000+4000=22000, coupon 2200 prorated 1800/400 -> base 19800
  assert.equal(line.basePoisha, 19_800);
  assert.equal(line.commissionPoisha, 1_980); // 10% snapshot, not item 5% / vendor 20%
  assert.equal(line.vendorEarningPoisha, 17_820);
  assert.equal(line.status, "PAYABLE"); // window 0 + DELIVERED basis
  assert.equal(line.idempotencyKey, "sub:s1");
});

check("COD basis keeps line PENDING until collected + window", () => {
  const line = computeSubOrderCommission({
    orderId: "o1", vendorId: "v1",
    items: [{ quantity: 1, unitPricePoisha: 10_000 }],
    vendorCommissionBps: 1000,
    config: { creditBasis: "COLLECTED", returnWindowDays: 7 },
    deliveredAt: "2026-12-01T00:00:00.000Z", codCollectedPoisha: 5_000,
  });
  assert.equal(line.status, "PENDING");
  assert.equal(line.idempotencyKey, "order:o1:vendor:v1"); // legacy fallback key
  const cfg = { creditBasis: "COLLECTED", returnWindowDays: 7 };
  assert.equal(evaluateCommissionRelease(line, { config: cfg, nowIso: "2026-12-20T00:00:00Z" }).reason, "COD_NOT_COLLECTED");
  assert.equal(evaluateCommissionRelease(
    { ...line, codCollectedPoisha: 10_000 }, { config: cfg, nowIso: "2026-12-05T00:00:00Z" }).reason, "RETURN_WINDOW");
  assert.equal(evaluateCommissionRelease(
    { ...line, codCollectedPoisha: 10_000 }, { config: cfg, nowIso: "2026-12-20T00:00:00Z" }).releasable, true);
});

const payableLine: CommissionLine = {
  id: "l1", orderId: "o1", vendorId: "v1", subOrderId: "s1",
  grossPoisha: 10_000, basePoisha: 10_000, commissionBps: 1000,
  commissionPoisha: 1_000, vendorEarningPoisha: 9_000, status: "PAYABLE", adjustmentPoisha: 0,
};

check("partial clawback prorates and adjusts unpaid line", () => {
  const r = computeClawback({ line: payableLine, returnedBasePoisha: 4_000, returnId: "r1", reason: "partial return" });
  assert.equal(r.commissionReversedPoisha, 400);
  assert.equal(r.earningClawedPoisha, 3_600);
  assert.equal(r.mode, "LINE_ADJUSTMENT");
  assert.deepEqual(r.lineUpdate, { status: "ADJUSTED", adjustmentPoisha: -3_600 });
  assert.equal(r.refund.sourceKey, "vendor-refund:return:r1:vendor:v1");
  assert.equal(vendorRefundSourceKey({ vendorId: "v1", returnId: "r1" }), r.refund.sourceKey);
});

check("full reversal voids unpaid line; paid line becomes debt", () => {
  const full = computeClawback({ line: payableLine, reason: "returned" });
  assert.equal(full.mode, "LINE_VOID");
  assert.equal(full.earningClawedPoisha, 9_000);
  const paid = computeClawback({ line: { ...payableLine, status: "PAID" }, reason: "returned" });
  assert.equal(paid.mode, "DEBT");
  assert.equal(paid.lineUpdate, null);
  assert.equal(paid.refund.amountPoisha, 9_000);
});

check("summary single-counts: adjustment refund not subtracted twice", () => {
  const adjusted: CommissionLine = { ...payableLine, status: "ADJUSTED", adjustmentPoisha: -3_600 };
  const s = summarizeVendorMoney({
    vendorId: "v1", lines: [adjusted],
    refunds: [{ amountPoisha: 3_600, commissionLineId: "l1" }],
    payoutRequests: [{ status: "PENDING", amountPoisha: 1_000 }],
  });
  assert.equal(s.payablePoisha, 5_400);
  assert.equal(s.availablePoisha, 4_400); // 5400 - 1000 held, refund already in adjustment
});

check("summary: paid line + debt refund + legacy paid request", () => {
  const s = summarizeVendorMoney({
    vendorId: "v1",
    lines: [{ ...payableLine, status: "PAID" }],
    refunds: [{ amountPoisha: 9_000, commissionLineId: "l1" }],
    payoutRequests: [{ status: "PAID", amountPoisha: 9_000 }],
  });
  assert.equal(s.unsettledPaidPoisha, 0); // PAID request represented by PAID line
  assert.equal(s.availablePoisha, -9_000); // debt, never disappears
  assert.equal(s.debtPoisha, 9_000);
  const legacy = summarizeVendorMoney({
    vendorId: "v1", lines: [{ ...payableLine, status: undefined }],
    payoutRequests: [{ status: "PAID", amountPoisha: 9_000 }],
  });
  assert.equal(legacy.availablePoisha, 0); // legacy PAID request subtracted once
});

check("summary: PENDING not withdrawable, VOID excluded", () => {
  const s = summarizeVendorMoney({
    vendorId: "v1",
    lines: [
      { ...payableLine, id: "a", status: "PENDING" },
      { ...payableLine, id: "b", status: "VOID" },
    ],
  });
  assert.equal(s.pendingPoisha, 9_000);
  assert.equal(s.availablePoisha, 0);
  assert.equal(s.orderCount, 1);
});

check("override via adjustment with audit; PAID rejected", () => {
  const r = overrideCommission({
    line: payableLine, newCommissionBps: 500, actorId: "admin1", reason: "promo rate",
  });
  assert.equal(r.ok, true);
  assert.equal(r.lineUpdate?.adjustmentPoisha, 500); // commission 1000 -> 500, earning +500
  assert.equal(r.audit?.deltaNetEarningPoisha, 500);
  assert.equal(overrideCommission({
    line: { ...payableLine, status: "PAID" }, newCommissionBps: 500, actorId: "a", reason: "x",
  }).ok, false);
});

check("payout validation: KYC gate, minimum, debt, available", () => {
  const balances = computeVendorPayoutBalances(100_000, []);
  const cfg = { kycRequiredForPayout: true, minPayoutPoisha: 50_000 };
  assert.equal(validateVendorPayoutAmount(60_000, balances, { config: cfg, kycStatus: "PENDING" }).ok, false);
  assert.equal(validateVendorPayoutAmount(10_000, balances, { config: cfg, kycStatus: "VERIFIED" }).ok, false);
  assert.equal(validateVendorPayoutAmount(60_000, balances, { config: cfg, kycStatus: "VERIFIED" }).ok, true);
  const debt = computeVendorPayoutBalances(-5_000, []);
  assert.equal(validateVendorPayoutAmount(60_000, debt, { config: cfg, kycStatus: "VERIFIED" }).ok, false);
});

check("flag policy: portal alone cannot move money", () => {
  const portalOnly = resolveVendorCapabilities({ multiVendor: false, vendorPortal: true });
  assert.equal(portalOnly.portalAccess, true);
  assert.equal(portalOnly.portalPayoutRequest, false);
  assert.equal(portalOnly.money, false);
  const both = resolveVendorCapabilities({ multiVendor: true, vendorPortal: true });
  assert.equal(both.portalPayoutRequest, true);
});

check("config normalizer reads programme marketplace slice", () => {
  const cfg = normalizeMarketplaceConfig({
    marketplace: {
      creditBasis: "COLLECTED", shippingMode: "PER_ORDER",
      vendorDefaultCommissionBps: 1200, kycRequiredForPayout: true, kycRequiredForListing: true,
    },
  } as never);
  assert.equal(cfg.creditBasis, "COD_COLLECTED");
  assert.equal(cfg.shippingMode, "PER_ORDER");
  assert.equal(cfg.defaultCommissionBps, 1200);
  assert.equal(cfg.requireKycForSelling, true);
});

check("suspend bumps sessionVersion; reactivate does not reset", () => {
  const suspend = planVendorStatusChange({
    vendor: { id: "v1", status: "ACTIVE", sessionVersion: 3 }, to: "SUSPENDED", actorId: "a1",
  });
  assert.equal(suspend.update?.sessionVersion, 4);
  assert.equal(suspend.revokeSessions, true);
  const back = planVendorStatusChange({
    vendor: { id: "v1", status: "SUSPENDED", sessionVersion: 4 }, to: "ACTIVE", actorId: "a1",
  });
  assert.equal(back.update?.sessionVersion, undefined); // old tokens (sv=3) stay dead
  assert.equal(planVendorStatusChange({
    vendor: { id: "v1", status: "REJECTED", sessionVersion: 4 }, to: "ACTIVE", actorId: "a1",
  }).ok, false);
});

check("product approval requires reason + publish-ready + active vendor", () => {
  const product = {
    id: "p1", vendorId: "v1", productName: "Mug", sku: "MUG-1",
    pricePoisha: 5_000, approval: "PENDING_REVIEW" as const,
  };
  assert.equal(decideProductApproval({
    vendor: { id: "v1", status: "ACTIVE" }, product, to: "REJECTED", actorId: "a1",
  }).ok, false); // no reason
  assert.equal(decideProductApproval({
    vendor: { id: "v1", status: "SUSPENDED" }, product, to: "APPROVED", actorId: "a1",
  }).ok, false);
  assert.equal(decideProductApproval({
    vendor: { id: "v1", status: "ACTIVE" }, product, to: "APPROVED", actorId: "a1",
  }).ok, true);
});

console.log(`\n${n} checks passed`);
