/**
 * Phase 7 money-path tests — vendor commission (pure).
 *
 * Gaps beyond money-core.check.ts: exactly-once keys, commission
 * override convergence, clawback/debt sequences, COLLECTED vs
 * DELIVERED release basis, flag-OFF capabilities, payout validation
 * ordering. DB halves (unique-key insert replay in db-store,
 * reversal-hooks cumulative target, payout-store holds) are
 * pilot-covered; here we pin the pure cores they delegate to.
 *
 * Run: npx tsx --test src/vendors/money-paths.test.ts (apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  commissionLineKey,
  commissionOnBase,
  commissionTransitionAllowed,
  computeClawback,
  computeSubOrderCommission,
  effectiveCommissionStatus,
  evaluateCommissionRelease,
  lineNetEarningPoisha,
  matureCommissionLines,
  overrideCommission,
  prorateCoupon,
  resolveListingCommissionBps,
  summarizeVendorMoney,
  vendorRefundSourceKey,
} from "./money-core";
import {
  DEFAULT_MARKETPLACE_CONFIG,
  normalizeMarketplaceConfig,
  resolveVendorCapabilities,
} from "./policy";
import {
  assertVendorEnabled,
  assertVendorPortalEnabled,
  assertVendorPortalMoneyEnabled,
  vendorCapabilities,
  VendorModuleLockedError,
  type VendorFlagKey,
  type VendorFlagStore,
} from "./flags";
import {
  computeVendorPayoutBalances,
  decideVendorPayout,
  validateVendorPayoutAmount,
} from "./payouts";
import type { CommissionLine } from "./types";

const payableLine: CommissionLine = {
  id: "l1", orderId: "o1", vendorId: "v1", subOrderId: "s1",
  grossPoisha: 10_000, basePoisha: 10_000, commissionBps: 1000,
  commissionPoisha: 1_000, vendorEarningPoisha: 9_000,
  status: "PAYABLE", adjustmentPoisha: 0,
  payableAt: "2026-12-08T00:00:00.000Z", codCollectedPoisha: 10_000,
};

/* ------------------------------------------------------------------ */
/* Exactly-once keys                                                   */
/* ------------------------------------------------------------------ */

test("keys: one commission line per sub-order, legacy per order+vendor", () => {
  assert.equal(commissionLineKey({ orderId: "o1", vendorId: "v1", subOrderId: "s1" }), "sub:s1");
  assert.equal(commissionLineKey({ orderId: "o1", vendorId: "v1" }), "order:o1:vendor:v1");
  assert.equal(
    commissionLineKey({ orderId: "o1", vendorId: "v1", subOrderId: null }),
    "order:o1:vendor:v1",
  );
  // Same sub-order replayed under a different order id still collides
  // (the sub-order is the unit of exactly-once); different vendors on
  // one legacy order do not.
  assert.equal(
    commissionLineKey({ orderId: "oX", vendorId: "v9", subOrderId: "s1" }),
    commissionLineKey({ orderId: "o1", vendorId: "v1", subOrderId: "s1" }),
  );
  assert.notEqual(
    commissionLineKey({ orderId: "o1", vendorId: "v1" }),
    commissionLineKey({ orderId: "o1", vendorId: "v2" }),
  );
});

test("keys: refund source key precedence return > sub-order > line > order", () => {
  const all = {
    vendorId: "v1", returnId: "r1", subOrderId: "s1",
    commissionLineId: "l1", orderId: "o1",
  };
  assert.equal(vendorRefundSourceKey(all), "vendor-refund:return:r1:vendor:v1");
  assert.equal(
    vendorRefundSourceKey({ ...all, returnId: null }),
    "vendor-refund:sub:s1:vendor:v1",
  );
  assert.equal(
    vendorRefundSourceKey({ ...all, returnId: null, subOrderId: null }),
    "vendor-refund:line:l1",
  );
  assert.equal(
    vendorRefundSourceKey({ vendorId: "v1", orderId: "o1" }),
    "vendor-refund:order:o1:vendor:v1",
  );
  // Replay of the same return = same key (DB unique makes it a no-op);
  // a second partial return has its own returnId = its own row.
  assert.equal(vendorRefundSourceKey(all), vendorRefundSourceKey({ ...all }));
  assert.notEqual(
    vendorRefundSourceKey(all),
    vendorRefundSourceKey({ ...all, returnId: "r2" }),
  );
  // Same return, two vendors: separate clawbacks.
  assert.notEqual(
    vendorRefundSourceKey(all),
    vendorRefundSourceKey({ ...all, vendorId: "v2" }),
  );
});

/* ------------------------------------------------------------------ */
/* Commission rate resolution + line computation                       */
/* ------------------------------------------------------------------ */

test("rate resolution: listing override > vendor > default; explicit 0 wins", () => {
  assert.equal(resolveListingCommissionBps({
    listingCommissionBps: 500, vendorCommissionBps: 1000, defaultCommissionBps: 1500,
  }), 500);
  assert.equal(resolveListingCommissionBps({
    listingCommissionBps: null, vendorCommissionBps: 1000, defaultCommissionBps: 1500,
  }), 1000);
  assert.equal(resolveListingCommissionBps({ defaultCommissionBps: 1500 }), 1500);
  assert.equal(resolveListingCommissionBps({}), 0);
  // A deliberate 0% listing override is NOT "inherit" (nullish, not falsy).
  assert.equal(resolveListingCommissionBps({
    listingCommissionBps: 0, vendorCommissionBps: 1000,
  }), 0);
  // Snapshot-time backstop clamps junk instead of throwing at checkout.
  assert.equal(resolveListingCommissionBps({ listingCommissionBps: 99_999 }), 10_000);
  assert.equal(resolveListingCommissionBps({ listingCommissionBps: -5 }), 0);
  assert.equal(resolveListingCommissionBps({ listingCommissionBps: Number.NaN }), 0);
});

test("line computation: mixed item snapshots, shipping only when explicitly deducted", () => {
  const line = computeSubOrderCommission({
    orderId: "o1", subOrderId: "s1", vendorId: "v1",
    items: [
      { quantity: 1, unitPricePoisha: 10_000, vendorCommissionBpsSnapshot: 500 },
      { quantity: 1, unitPricePoisha: 10_000, vendorCommissionBpsSnapshot: 1500 },
    ],
    vendorCommissionBps: 1000,
    shippingChargePoisha: 6_000,
    config: { creditBasis: "DELIVERED", returnWindowDays: 7 },
    deliveredAt: "2026-12-01T00:00:00.000Z",
  });
  assert.equal(line.basePoisha, 20_000); // shipping never in base
  assert.equal(line.commissionPoisha, 500 + 1_500); // per-item snapshots
  assert.equal(line.commissionBps, 1000); // base-weighted effective rate
  assert.equal(line.vendorEarningPoisha, 18_000); // shipping not deducted by default
  assert.equal(line.shippingDeductionPoisha, 0);
  assert.equal(line.status, "PENDING"); // return window still running
  assert.equal(line.payableAt, "2026-12-08T00:00:00.000Z");

  const deducted = computeSubOrderCommission({
    orderId: "o1", subOrderId: "s1", vendorId: "v1",
    items: [{ quantity: 1, unitPricePoisha: 10_000 }],
    vendorCommissionBps: 1000, shippingChargePoisha: 6_000,
    deductShippingFromVendor: true,
    config: { creditBasis: "DELIVERED", returnWindowDays: 7 },
    deliveredAt: "2026-12-01T00:00:00.000Z",
  });
  assert.equal(deducted.vendorEarningPoisha, 9_000 - 6_000);
  assert.equal(deducted.shippingDeductionPoisha, 6_000);
});

test("line computation: coupon proration across vendors sums exactly", () => {
  // Whole-order coupon split across sub-orders first (caller duty):
  // shares must sum to the coupon and never exceed a vendor's base.
  for (const coupon of [0, 1, 999, 10_000, 55_555, 1_000_000]) {
    const shares = prorateCoupon([30_000, 20_000, 5_555], coupon);
    assert.equal(shares.reduce((s, x) => s + x, 0), Math.min(coupon, 55_555));
    shares.forEach((share, i) => assert.ok(share <= [30_000, 20_000, 5_555][i]));
  }
  assert.equal(commissionOnBase(999, 333), 33); // floored, platform invents nothing
  assert.throws(() => commissionOnBase(-1, 500));
  assert.throws(() => commissionOnBase(1000, 10_001));
});

/* ------------------------------------------------------------------ */
/* Override                                                            */
/* ------------------------------------------------------------------ */

test("override: bps and poisha forms, poisha wins, audit before/after", () => {
  const byBps = overrideCommission({
    line: payableLine, newCommissionBps: 2000, actorId: "a1", reason: "promo ended",
    nowIso: "2026-12-10T00:00:00.000Z",
  });
  assert.equal(byBps.ok, true);
  assert.equal(byBps.lineUpdate?.commissionPoisha, 2_000);
  assert.equal(byBps.lineUpdate?.adjustmentPoisha, -1_000); // earning drops by delta
  assert.equal(byBps.lineUpdate?.status, "ADJUSTED");
  assert.equal(byBps.audit?.before.netEarningPoisha, 9_000);
  assert.equal(byBps.audit?.after.netEarningPoisha, 8_000);
  assert.equal(byBps.audit?.deltaNetEarningPoisha, -1_000);
  assert.equal(byBps.audit?.action, "vendor.commission.override");

  const both = overrideCommission({
    line: payableLine, newCommissionBps: 2000, newCommissionPoisha: 300,
    actorId: "a1", reason: "goodwill",
  });
  assert.equal(both.lineUpdate?.commissionPoisha, 300); // poisha form wins
  assert.equal(both.lineUpdate?.commissionBps, 300); // derived: 300/10000
  assert.equal(both.lineUpdate?.adjustmentPoisha, 700);
});

test("override: PENDING stays PENDING; PAID/VOID/reasonless/out-of-range rejected", () => {
  const pending = overrideCommission({
    line: { ...payableLine, status: "PENDING" },
    newCommissionBps: 500, actorId: "a1", reason: "rate fix",
  });
  assert.equal(pending.ok, true);
  assert.equal(pending.lineUpdate?.status, "PENDING"); // never matures early via override
  for (const status of ["PAID", "VOID"] as const) {
    assert.equal(overrideCommission({
      line: { ...payableLine, status }, newCommissionBps: 500, actorId: "a", reason: "x",
    }).ok, false, status);
  }
  assert.equal(overrideCommission({
    line: payableLine, newCommissionBps: 500, actorId: "a", reason: "  ",
  }).ok, false);
  assert.equal(overrideCommission({
    line: payableLine, actorId: "a", reason: "x",
  }).ok, false);
  assert.equal(overrideCommission({
    line: payableLine, newCommissionPoisha: 10_001, actorId: "a", reason: "x",
  }).ok, false); // commission cannot exceed merchandise base
  assert.equal(overrideCommission({
    line: payableLine, newCommissionBps: -1, actorId: "a", reason: "x",
  }).ok, false);
});

test("override: sequential overrides converge to the direct override", () => {
  const step1 = overrideCommission({
    line: payableLine, newCommissionBps: 2000, actorId: "a", reason: "one",
  });
  const mid: CommissionLine = {
    ...payableLine,
    status: step1.lineUpdate?.status,
    commissionBps: step1.lineUpdate?.commissionBps ?? 0,
    commissionPoisha: step1.lineUpdate?.commissionPoisha ?? 0,
    adjustmentPoisha: step1.lineUpdate?.adjustmentPoisha ?? 0,
  };
  const step2 = overrideCommission({
    line: mid, newCommissionBps: 500, actorId: "a", reason: "two",
  });
  const direct = overrideCommission({
    line: payableLine, newCommissionBps: 500, actorId: "a", reason: "direct",
  });
  assert.equal(step2.lineUpdate?.adjustmentPoisha, direct.lineUpdate?.adjustmentPoisha);
  assert.equal(step2.audit?.after.netEarningPoisha, direct.audit?.after.netEarningPoisha);
  // vendorEarningPoisha snapshot is never rewritten by an override.
  assert.equal(mid.vendorEarningPoisha, 9_000);
});

/* ------------------------------------------------------------------ */
/* Clawback / debt                                                     */
/* ------------------------------------------------------------------ */

test("clawback: sequential partials converge to kept earning, capped at credited", () => {
  let line: CommissionLine = { ...payableLine };
  let clawed = 0;
  for (const [returnId, returnedBase] of [["r1", 4_000], ["r2", 4_000]] as const) {
    const r = computeClawback({ line, returnedBasePoisha: returnedBase, returnId, reason: "return" });
    clawed += r.earningClawedPoisha;
    line = {
      ...line,
      status: r.lineUpdate?.status ?? line.status,
      adjustmentPoisha: r.lineUpdate?.adjustmentPoisha ?? line.adjustmentPoisha,
    };
  }
  // Kept base 2,000 at 10% ⇒ kept earning 1,800; clawed 7,200 total.
  assert.equal(clawed, 7_200);
  assert.equal(lineNetEarningPoisha(line), 1_800);
  // A third oversized return can only claw what remains, then VOIDs.
  const last = computeClawback({ line, returnedBasePoisha: 999_999, returnId: "r3", reason: "rest" });
  assert.equal(last.earningClawedPoisha, 1_800);
  assert.equal(last.mode, "LINE_VOID");
  // Replay on the VOID line is a zero no-op (already reversed).
  const replay = computeClawback({
    line: { ...line, status: "VOID", adjustmentPoisha: -9_000 },
    returnedBasePoisha: 4_000, returnId: "r1", reason: "replay",
  });
  assert.equal(replay.earningClawedPoisha, 0);
  assert.equal(replay.lineUpdate, null);
});

test("clawback: partial return on PENDING line must not make it payable early", () => {
  // Regression: reversal-hooks keeps PENDING lines PENDING ("a partial
  // return never makes a line payable early"); computeClawback must
  // agree, else ADJUSTED reads as already-payable and bypasses the
  // return window + COD basis.
  const pending: CommissionLine = { ...payableLine, status: "PENDING", codCollectedPoisha: 0 };
  const r = computeClawback({ line: pending, returnedBasePoisha: 4_000, returnId: "r1", reason: "partial" });
  assert.equal(r.mode, "LINE_ADJUSTMENT");
  assert.deepEqual(r.lineUpdate, { status: "PENDING", adjustmentPoisha: -3_600 });
  const after: CommissionLine = { ...pending, ...r.lineUpdate };
  const release = evaluateCommissionRelease(after, {
    config: { creditBasis: "COLLECTED", returnWindowDays: 7 },
    nowIso: "2026-12-20T00:00:00.000Z", // past payableAt, COD uncollected
  });
  assert.equal(release.releasable, false);
  assert.equal(release.reason, "COD_NOT_COLLECTED");
  // Summary keeps it pending, not withdrawable.
  const s = summarizeVendorMoney({ vendorId: "v1", lines: [after] });
  assert.equal(s.pendingPoisha, 5_400);
  assert.equal(s.availablePoisha, 0);
});

test("clawback: PAID line becomes debt; future earnings cover it before payout", () => {
  const paid = computeClawback({
    line: { ...payableLine, status: "PAID" }, returnedBasePoisha: 4_000,
    returnId: "r1", reason: "partial after payout",
  });
  assert.equal(paid.mode, "DEBT");
  assert.equal(paid.lineUpdate, null); // paid row never rewritten
  assert.equal(paid.refund.amountPoisha, 3_600);
  assert.equal(paid.refund.commissionLineId, "l1");

  const debtSummary = summarizeVendorMoney({
    vendorId: "v1",
    lines: [{ ...payableLine, status: "PAID" }],
    refunds: [{ amountPoisha: 3_600, commissionLineId: "l1" }],
    payoutRequests: [{ status: "PAID", amountPoisha: 9_000 }],
  });
  assert.equal(debtSummary.availablePoisha, -3_600);
  assert.equal(debtSummary.debtPoisha, 3_600);
  assert.equal(debtSummary.withdrawablePoisha, 0);

  // A later PAYABLE line first covers the debt; only the excess is
  // withdrawable — debt is never silently forgiven.
  const covered = summarizeVendorMoney({
    vendorId: "v1",
    lines: [
      { ...payableLine, status: "PAID" },
      { ...payableLine, id: "l2", orderId: "o2", status: "PAYABLE" },
    ],
    refunds: [{ amountPoisha: 3_600, commissionLineId: "l1" }],
    payoutRequests: [{ status: "PAID", amountPoisha: 9_000 }],
  });
  assert.equal(covered.availablePoisha, 9_000 - 3_600);
  assert.equal(covered.debtPoisha, 0);
});

test("clawback: zero return and exhausted line are no-ops; legacy status reads PAYABLE", () => {
  const zero = computeClawback({ line: payableLine, returnedBasePoisha: 0, reason: "none" });
  assert.equal(zero.earningClawedPoisha, 0);
  assert.equal(zero.lineUpdate, null);
  assert.equal(effectiveCommissionStatus({ status: undefined }), "PAYABLE");
  const legacy = computeClawback({
    line: { ...payableLine, status: undefined }, returnedBasePoisha: 4_000, reason: "return",
  });
  assert.equal(legacy.mode, "LINE_ADJUSTMENT");
  // Transition table: PAID/VOID terminal, same-status idempotent.
  assert.equal(commissionTransitionAllowed("PENDING", "PAYABLE"), true);
  assert.equal(commissionTransitionAllowed("PENDING", "PAID"), false);
  assert.equal(commissionTransitionAllowed("PAID", "PAYABLE"), false);
  assert.equal(commissionTransitionAllowed("VOID", "PENDING"), false);
  assert.equal(commissionTransitionAllowed("PAYABLE", "PAYABLE"), true);
});

/* ------------------------------------------------------------------ */
/* COLLECTED vs DELIVERED release basis                                */
/* ------------------------------------------------------------------ */

test("basis: DELIVERED releases at payableAt; COD_COLLECTED also needs full collection", () => {
  const line: CommissionLine = {
    ...payableLine, status: "PENDING", codCollectedPoisha: 9_999,
  };
  const atWindow = "2026-12-08T00:00:00.000Z"; // exactly payableAt
  assert.deepEqual(
    evaluateCommissionRelease(line, {
      config: { creditBasis: "DELIVERED", returnWindowDays: 7 }, nowIso: atWindow,
    }),
    { releasable: true, status: "PAYABLE", reason: "MATURED", releasablePoisha: 9_000 },
  );
  // One poisha short of the merchandise base keeps COD basis pending.
  const short = evaluateCommissionRelease(line, {
    config: { creditBasis: "COLLECTED", returnWindowDays: 7 }, nowIso: atWindow,
  });
  assert.equal(short.releasable, false);
  assert.equal(short.reason, "COD_NOT_COLLECTED");
  assert.equal(evaluateCommissionRelease(
    { ...line, codCollectedPoisha: 10_000 },
    { config: { creditBasis: "COLLECTED", returnWindowDays: 7 }, nowIso: atWindow },
  ).releasable, true);
  // Before payableAt neither basis releases, even fully collected.
  for (const creditBasis of ["DELIVERED", "COLLECTED"]) {
    const early = evaluateCommissionRelease(
      { ...line, codCollectedPoisha: 10_000 },
      { config: { creditBasis, returnWindowDays: 7 }, nowIso: "2026-12-07T23:59:59.000Z" },
    );
    assert.equal(early.reason, "RETURN_WINDOW", creditBasis);
  }
  // Missing payableAt fails closed; terminal lines never release.
  assert.equal(evaluateCommissionRelease(
    { ...line, payableAt: null },
    { config: { creditBasis: "DELIVERED" }, nowIso: atWindow },
  ).reason, "NO_PAYABLE_DATE");
  for (const status of ["PAID", "VOID"] as const) {
    assert.equal(evaluateCommissionRelease(
      { ...line, status }, { config: { creditBasis: "DELIVERED" }, nowIso: atWindow },
    ).reason, "TERMINAL");
  }
});

test("basis: config normalizer fails closed to COD_COLLECTED", () => {
  // Regression: missing/garbage creditBasis used to fall through to
  // DELIVERED, releasing vendor money before COD cash arrived —
  // inconsistent with normalize(null) and the programme default.
  assert.equal(DEFAULT_MARKETPLACE_CONFIG.creditBasis, "COD_COLLECTED");
  assert.equal(normalizeMarketplaceConfig(null).creditBasis, "COD_COLLECTED");
  assert.equal(normalizeMarketplaceConfig({}).creditBasis, "COD_COLLECTED");
  assert.equal(normalizeMarketplaceConfig({ creditBasis: "COLLECTD" }).creditBasis, "COD_COLLECTED");
  assert.equal(normalizeMarketplaceConfig({ marketplace: {} }).creditBasis, "COD_COLLECTED");
  // Explicit choices still honoured, aliases included.
  assert.equal(normalizeMarketplaceConfig({ creditBasis: "DELIVERED" }).creditBasis, "DELIVERED");
  assert.equal(normalizeMarketplaceConfig({ creditBasis: "delivered" }).creditBasis, "DELIVERED");
  assert.equal(normalizeMarketplaceConfig({ creditBasis: "COLLECTED" }).creditBasis, "COD_COLLECTED");
  assert.equal(normalizeMarketplaceConfig({ creditBasis: "COD_COLLECTED" }).creditBasis, "COD_COLLECTED");
});

test("basis: maturation batch flips only releasable PENDING lines", () => {
  const lines: CommissionLine[] = [
    { ...payableLine, id: "a", status: "PENDING", codCollectedPoisha: 10_000 },
    { ...payableLine, id: "b", status: "PENDING", codCollectedPoisha: 5_000 },
    { ...payableLine, id: "c", status: "PAYABLE" },
    { ...payableLine, id: "d", status: "PAID" },
  ];
  const matured = matureCommissionLines(lines, {
    config: { creditBasis: "COLLECTED", returnWindowDays: 7 },
    nowIso: "2026-12-20T00:00:00.000Z",
  });
  assert.deepEqual(matured.map((m) => [m.line.id, m.from, m.to]), [["a", "PENDING", "PAYABLE"]]);
});

/* ------------------------------------------------------------------ */
/* Flag OFF: no new vendor money                                       */
/* ------------------------------------------------------------------ */

test("flag matrix: capabilities for all four flag combinations", () => {
  assert.deepEqual(resolveVendorCapabilities({ multiVendor: false, vendorPortal: false }), {
    marketplaceAdmin: false, money: false, productApproval: false,
    portalAccess: false, portalPayoutRequest: false, portalProductWrite: false,
  });
  // Portal alone: onboarding/read only, can never create a payable.
  assert.deepEqual(resolveVendorCapabilities({ multiVendor: false, vendorPortal: true }), {
    marketplaceAdmin: false, money: false, productApproval: false,
    portalAccess: true, portalPayoutRequest: false, portalProductWrite: false,
  });
  // Marketplace alone: admin money on, portal surfaces off.
  assert.deepEqual(resolveVendorCapabilities({ multiVendor: true, vendorPortal: false }), {
    marketplaceAdmin: true, money: true, productApproval: true,
    portalAccess: false, portalPayoutRequest: false, portalProductWrite: false,
  });
  assert.deepEqual(resolveVendorCapabilities({ multiVendor: true, vendorPortal: true }), {
    marketplaceAdmin: true, money: true, productApproval: true,
    portalAccess: true, portalPayoutRequest: true, portalProductWrite: true,
  });
});

test("flag guards: assert* throw typed FEATURE_LOCKED naming the missing flag", () => {
  const store = (on: VendorFlagKey[]): VendorFlagStore => ({
    isEnabled: (key) => on.includes(key),
    list: () => ({
      "module.multi_vendor": on.includes("module.multi_vendor"),
      "module.vendor_portal": on.includes("module.vendor_portal"),
    }),
  });
  const off = store([]);
  assert.throws(() => assertVendorEnabled(off), (e: unknown) =>
    e instanceof VendorModuleLockedError && e.code === "FEATURE_LOCKED"
    && /module\.multi_vendor/.test(e.message));
  assert.throws(() => assertVendorPortalEnabled(off), /module\.vendor_portal/);
  // Portal-only install: portal opens, money action still locked.
  const portalOnly = store(["module.vendor_portal"]);
  assert.doesNotThrow(() => assertVendorPortalEnabled(portalOnly));
  assert.throws(() => assertVendorPortalMoneyEnabled(portalOnly), /module\.multi_vendor/);
  assert.equal(vendorCapabilities(portalOnly).money, false);
  // Marketplace-only: admin money fine, portal money locked on portal flag.
  const marketOnly = store(["module.multi_vendor"]);
  assert.doesNotThrow(() => assertVendorEnabled(marketOnly));
  assert.throws(() => assertVendorPortalMoneyEnabled(marketOnly), /module\.vendor_portal/);
  assert.doesNotThrow(() =>
    assertVendorPortalMoneyEnabled(store(["module.multi_vendor", "module.vendor_portal"])));
});

/* ------------------------------------------------------------------ */
/* Payout validation / debt                                            */
/* ------------------------------------------------------------------ */

test("payout validation: rejection codes in gate order", () => {
  const cfg = { kycRequiredForPayout: true, minPayoutPoisha: 50_000 };
  const rich = computeVendorPayoutBalances(200_000, []);
  const code = (r: ReturnType<typeof validateVendorPayoutAmount>) => (r.ok ? "OK" : r.code);
  assert.equal(code(validateVendorPayoutAmount(60_000, rich, {
    config: cfg, kycStatus: "VERIFIED", vendorStatus: "SUSPENDED",
  })), "VENDOR_NOT_ACTIVE");
  assert.equal(code(validateVendorPayoutAmount(60_000, rich, {
    config: cfg, kycStatus: "PENDING", vendorStatus: "ACTIVE",
  })), "KYC_REQUIRED");
  assert.equal(code(validateVendorPayoutAmount(0, rich, {
    config: cfg, kycStatus: "VERIFIED",
  })), "INVALID_AMOUNT");
  assert.equal(code(validateVendorPayoutAmount(60_000.5, rich, {
    config: cfg, kycStatus: "VERIFIED",
  })), "INVALID_AMOUNT");
  const inDebt = computeVendorPayoutBalances(-1, []);
  assert.equal(code(validateVendorPayoutAmount(60_000, inDebt, {
    config: cfg, kycStatus: "VERIFIED",
  })), "IN_DEBT");
  assert.equal(code(validateVendorPayoutAmount(49_999, rich, {
    config: cfg, kycStatus: "VERIFIED",
  })), "BELOW_MINIMUM");
  assert.equal(code(validateVendorPayoutAmount(200_001, rich, {
    config: cfg, kycStatus: "VERIFIED",
  })), "EXCEEDS_AVAILABLE");
  // Exactly minimum and exactly available both pass.
  assert.equal(code(validateVendorPayoutAmount(50_000, rich, {
    config: cfg, kycStatus: "VERIFIED",
  })), "OK");
  assert.equal(code(validateVendorPayoutAmount(200_000, rich, {
    config: cfg, kycStatus: "VERIFIED",
  })), "OK");
});

test("payout balances: holds reserve, REJECTED frees, decision machine terminal", () => {
  const balances = computeVendorPayoutBalances(100_000, [
    { status: "PENDING", amountPoisha: 30_000 },
    { status: "APPROVED", amountPoisha: 20_000 },
    { status: "REJECTED", amountPoisha: 40_000 },
    { status: "PAID", amountPoisha: 10_000 },
  ]);
  assert.equal(balances.heldPoisha, 50_000);
  assert.equal(balances.paidOutPoisha, 10_000);
  assert.equal(balances.availablePoisha, 40_000); // rejected 40k freed
  // Double-spend sizing: two requests cannot both draw the same taka —
  // the first hold shrinks what the second may request.
  const afterHold = computeVendorPayoutBalances(100_000, [
    { status: "PENDING", amountPoisha: 80_000 },
  ]);
  assert.equal(validateVendorPayoutAmount(80_000, afterHold, {}).ok, false);

  assert.deepEqual(decideVendorPayout("PENDING", "APPROVED"), { ok: true, status: "APPROVED" });
  assert.deepEqual(decideVendorPayout("APPROVED", "PAID"), { ok: true, status: "PAID" });
  assert.equal(decideVendorPayout("PENDING", "PAID").ok, false); // approve first
  assert.deepEqual(decideVendorPayout("APPROVED", "REJECTED"), { ok: true, status: "REJECTED" });
  for (const terminal of ["PAID", "REJECTED"] as const) {
    for (const action of ["APPROVED", "PAID", "REJECTED"] as const) {
      assert.equal(decideVendorPayout(terminal, action).ok, false, `${terminal}/${action}`);
    }
  }
});

test("summary: other vendors filtered; held + unsettled + debt combine once", () => {
  const s = summarizeVendorMoney({
    vendorId: "v1",
    lines: [
      { ...payableLine, id: "a", status: "PAYABLE" }, // 9,000 payable
      { ...payableLine, id: "b", vendorId: "v2", status: "PAYABLE" }, // ignored
      { ...payableLine, id: "c", orderId: "o3", status: "PENDING" }, // pending
    ],
    refunds: [{ amountPoisha: 2_000, commissionLineId: null }], // legacy debt row
    payoutRequests: [
      { status: "PENDING", amountPoisha: 1_000 },
      { status: "PAID", amountPoisha: 3_000 }, // no PAID line ⇒ unsettled
      { status: "REJECTED", amountPoisha: 5_000 },
    ],
  });
  assert.equal(s.orderCount, 2);
  assert.equal(s.payablePoisha, 9_000);
  assert.equal(s.pendingPoisha, 9_000);
  assert.equal(s.debtRefundsPoisha, 2_000);
  assert.equal(s.heldPoisha, 1_000);
  assert.equal(s.unsettledPaidPoisha, 3_000);
  assert.equal(s.availablePoisha, 9_000 - 2_000 - 1_000 - 3_000);
});
