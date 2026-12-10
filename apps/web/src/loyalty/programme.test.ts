/**
 * Phase-1 money-core unit tests (pure helpers only — DB paths need a
 * database and are covered by coordinator integration tests).
 * Run: npx tsx --test src/loyalty/programme.test.ts  (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allocateDiscountAcrossLines,
  commissionAdjustmentTarget,
  commissionChannelWinner,
  earnClawbackTarget,
  earnPointsForBase,
  isAffiliateSelfPurchase,
  isClickAttributionValid,
  isCreditBasisSatisfied,
  merchandiseBasePoisha,
  normalizeProgrammeConfig,
  quoteRedemption,
  redeemRestoreTarget,
  referralClawbackTarget,
  referralQualificationVerdict,
  returnedMerchandisePoisha,
  sourceKeys,
} from "./programme";
import { availableBalance, heldBalance, unexpiredBalance } from "./points";
import type { PointsLedgerEntry } from "./types";

const cfg = normalizeProgrammeConfig(undefined);

test("defaults match foundation: 1% earn value, COLLECTED basis", () => {
  assert.equal(cfg.loyalty.earnBps, 100);
  assert.equal(cfg.loyalty.redeemPoishaPerPoint, 50);
  assert.equal(cfg.creditBasis, "COLLECTED");
  // ৳1,000 merchandise -> 20 pts worth ৳10 = 1%
  assert.equal(earnPointsForBase(100_000, cfg), 20);
});

test("normalize accepts foundation resolver shape", () => {
  const c = normalizeProgrammeConfig({
    loyalty: { earnBps: 200, redeemPoishaPerPoint: 50, maxRedeemBps: 3000, minRedeemPoints: 10, expiryDays: 0, creditBasis: "DELIVERED" },
    referral: { referrerPoints: 200, refereePoints: 100, minOrderPoisha: 1000, monthlyCap: 5, holdDays: 3 },
    affiliate: { defaultBps: 700, windowDays: 14, returnWindowDays: 10, minPayoutPoisha: 10000 },
    stackingPolicy: "AFFILIATE_WINS",
  });
  assert.equal(c.loyalty.earnBps, 200);
  assert.equal(c.loyalty.expiryDays, 0);
  assert.equal(c.creditBasis, "DELIVERED");
  assert.equal(c.referral.referrerRewardPoints, 200);
  assert.equal(c.affiliate.defaultCommissionBps, 700);
  assert.equal(c.channelStackingPolicy, "AFFILIATE_WINS");
  assert.equal(commissionChannelWinner({ hasReseller: true, hasAffiliate: true, config: c }), "AFFILIATE");
});

test("merchandise base excludes shipping/tax via explicit fields", () => {
  assert.equal(
    merchandiseBasePoisha({ subtotalPoisha: 100_000, discountPoisha: 10_000, loyaltyDiscountPoisha: 5_000 }),
    85_000,
  );
  assert.equal(merchandiseBasePoisha({ subtotalPoisha: 100, discountPoisha: 500 }), 0);
});

test("coupon allocation sums exactly, largest remainder", () => {
  const lines = [
    { id: "a", amountPoisha: 333 },
    { id: "b", amountPoisha: 333 },
    { id: "c", amountPoisha: 334 },
  ];
  const alloc = allocateDiscountAcrossLines(lines, 100);
  assert.equal([...alloc.values()].reduce((s, v) => s + v, 0), 100);
  for (const l of lines) assert.ok((alloc.get(l.id) ?? 0) <= l.amountPoisha);
  assert.equal(
    returnedMerchandisePoisha({ lines, returnedLineIds: ["a", "b", "c"], discountPoisha: 100 }),
    900,
  );
});

test("redemption quote: min, balance, cap", () => {
  const base = { availablePoints: 1000, merchandiseSubtotalPoisha: 100_000, config: cfg };
  assert.equal(quoteRedemption({ ...base, requestedPoints: 10 }).code, "BELOW_MINIMUM");
  assert.equal(quoteRedemption({ ...base, requestedPoints: 2000 }).code, "INSUFFICIENT_BALANCE");
  // cap = 20% of ৳1000 = ৳200 = 400 pts at 50 poisha
  assert.equal(quoteRedemption({ ...base, requestedPoints: 401 }).code, "EXCEEDS_CAP");
  const ok = quoteRedemption({ ...base, requestedPoints: 400 });
  assert.equal(ok.ok, true);
  assert.equal(ok.discountPoisha, 20_000);
});

test("credit basis COLLECTED needs cash >= total - points discount", () => {
  const input = {
    basis: "COLLECTED" as const, orderStatus: "DELIVERED",
    totalPoisha: 110_000, loyaltyDiscountPoisha: 10_000,
  };
  assert.equal(isCreditBasisSatisfied({ ...input, collectedPoisha: 99_999 }), false);
  assert.equal(isCreditBasisSatisfied({ ...input, collectedPoisha: 100_000 }), true);
  assert.equal(isCreditBasisSatisfied({ ...input, paymentStatus: "PAID" }), true);
  assert.equal(isCreditBasisSatisfied({ ...input, orderStatus: "RETURNED", collectedPoisha: 999_999 }), false);
  assert.equal(isCreditBasisSatisfied({ basis: "DELIVERED", orderStatus: "DELIVERED", totalPoisha: 1 }), true);
});

test("clawback targets converge and never exceed original", () => {
  const earn = earnClawbackTarget({ originalBasePoisha: 100_000, cumulativeReturnedPoisha: 40_000, config: cfg });
  assert.equal(earn.originalPoints, 20);
  assert.equal(earn.keptPoints, 12);
  assert.equal(earn.clawbackPoints, 8);
  assert.equal(
    earnClawbackTarget({ originalBasePoisha: 100_000, cumulativeReturnedPoisha: 999_999, config: cfg }).clawbackPoints,
    20,
  );
  assert.equal(redeemRestoreTarget({ redeemedPoints: 101, originalBasePoisha: 100_000, cumulativeReturnedPoisha: 50_000 }), 50);
  assert.equal(redeemRestoreTarget({ redeemedPoints: 101, originalBasePoisha: 100_000, cumulativeReturnedPoisha: 100_000 }), 101);
  // referral: kept below ৳500 minimum -> whole reward clawed
  assert.equal(referralClawbackTarget({ rewardPoints: 100, originalBasePoisha: 60_000, cumulativeReturnedPoisha: 20_000, config: cfg }), 100);
  assert.equal(referralClawbackTarget({ rewardPoints: 100, originalBasePoisha: 60_000, cumulativeReturnedPoisha: 5_000, config: cfg }), 0);
  const comm = commissionAdjustmentTarget({ originalBasePoisha: 100_000, cumulativeReturnedPoisha: 25_000, commissionBps: 500 });
  assert.deepEqual(comm, { originalPoisha: 5_000, keptPoisha: 3_750, clawbackPoisha: 1_250 });
});

test("referral verdict guards", () => {
  const ok = {
    referralStatus: "PENDING", referrerCustomerId: "a", refereeCustomerId: "b",
    refereeHadDeliveredOrderBeforeBinding: false,
    hasPriorQualifyingDeliveredOrder: false,
    merchandiseBasePoisha: 60_000, referrerRewardsThisMonth: 0,
    creditBasisSatisfied: true, config: cfg,
  };
  assert.equal(referralQualificationVerdict(ok).qualifies, true);
  assert.equal(referralQualificationVerdict({ ...ok, refereeHadDeliveredOrderBeforeBinding: true }).code, "OLD_CUSTOMER");
  assert.equal(referralQualificationVerdict({ ...ok, merchandiseBasePoisha: 100 }).code, "BELOW_MINIMUM");
  assert.equal(referralQualificationVerdict({ ...ok, referrerRewardsThisMonth: 20 }).code, "MONTHLY_CAP");
  assert.equal(referralQualificationVerdict({ ...ok, referrerCustomerId: "b" }).code, "SELF_REFERRAL");
});

test("click window + self-purchase", () => {
  assert.equal(isClickAttributionValid({
    clickRecordedAt: "2026-12-01T00:00:00Z", orderAt: "2026-12-31T00:00:00Z", config: cfg,
  }), true);
  assert.equal(isClickAttributionValid({
    clickRecordedAt: "2026-12-01T00:00:00Z", orderAt: "2027-01-15T00:00:00Z", config: cfg,
  }), false);
  assert.equal(isAffiliateSelfPurchase({ partnerPhone: "+8801712345678", buyerPhone: "01712345678" }), true);
  assert.equal(isAffiliateSelfPurchase({ partnerPhone: "+8801712345678", buyerPhone: "01812345678" }), false);
});

test("held lots: not spendable, clawback ceiling includes them", () => {
  const entries: PointsLedgerEntry[] = [
    {
      id: "1", customerId: "c", type: "EARN", points: 100, orderId: "o1",
      reason: null, expiresAt: "2027-12-01T00:00:00Z",
      availableAt: "2026-12-20T00:00:00Z", createdAt: "2026-12-13T00:00:00Z",
    },
    {
      id: "2", customerId: "c", type: "EARN", points: 50, orderId: "o2",
      reason: null, expiresAt: "2027-12-01T00:00:00Z",
      availableAt: null, createdAt: "2026-12-13T01:00:00Z",
    },
    {
      id: "3", customerId: "c", type: "REDEEM", points: -50, orderId: "o3",
      reason: null, expiresAt: null, createdAt: "2026-12-14T00:00:00Z",
    },
  ];
  const now = "2026-12-15T00:00:00Z";
  // Redeem ate the available lot, not the held one.
  assert.equal(availableBalance(entries, now), 0);
  assert.equal(heldBalance(entries, now), 100);
  assert.equal(unexpiredBalance(entries, now), 100);
  assert.equal(availableBalance(entries, "2026-12-21T00:00:00Z"), 100);
});

test("source keys are deterministic", () => {
  assert.equal(sourceKeys.earn("o1"), sourceKeys.earn("o1"));
  assert.notEqual(sourceKeys.earnClawback("o1", 100), sourceKeys.earnClawback("o1", 200));
});
