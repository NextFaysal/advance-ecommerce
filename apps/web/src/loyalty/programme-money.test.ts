/**
 * Phase 7 money-path tests — loyalty / referral / affiliate (pure).
 *
 * Covers the gaps programme.test.ts / attribution.test.ts leave:
 * exactly-once source keys, double-spend sizing, referral atomic
 * split + cap/hold verdicts, affiliate proration/void/paid
 * adjustment, stacking XOR matrix, COLLECTED vs DELIVERED basis,
 * partial-return cumulative convergence (replay + out-of-order),
 * flag-OFF no-accrual decisions.
 *
 * DB-only halves (advisory-lock serialization, unique-sourceKey
 * insert, atomic referral claim, DISABLED returns in money-db.ts)
 * are exercised against a real database by the pilot; here we pin
 * the pure cores those paths delegate to, including the delta
 * arithmetic the DB layer applies (target − alreadyMoved).
 *
 * Run: npx tsx --test src/loyalty/programme-money.test.ts (apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDaysIso,
  allocateDiscountAcrossLines,
  canTransitionCommission,
  commissionAdjustmentTarget,
  commissionChannelWinner,
  commissionForBase,
  creditBasisRequiredPoisha,
  dhakaMonthRange,
  earnClawbackTarget,
  isCreditBasisSatisfied,
  legacyEntryIds,
  maxRedeemablePoints,
  normalizeProgrammeConfig,
  payoutEligibility,
  quoteRedemption,
  redeemRestoreTarget,
  referralBindingVelocityVerdict,
  referralClawbackTarget,
  referralQualificationVerdict,
  resolveAttributionSource,
  returnedMerchandisePoisha,
  sourceKeys,
  type ProgrammeConfig,
  type StackingPolicy,
} from "./programme";
import { decideAffiliateAttribution } from "./attribution";
import {
  availableBalance,
  availableBalanceWithShield,
  buildRedeemEntry,
  heldBalance,
  pointsToDiscountPoisha,
  remainingPointsLots,
} from "./points";
import { isLoyaltyEnabledCached, LOYALTY_FLAG_KEY, LoyaltyDisabledError } from "./flag";
import { featureFlags } from "../lib/feature-flags";
import type { PointsLedgerEntry } from "./types";

const cfg = normalizeProgrammeConfig(undefined);
const withStacking = (stackingPolicy: StackingPolicy): ProgrammeConfig => ({
  ...cfg,
  stackingPolicy,
});
const entry = (p: Partial<PointsLedgerEntry> & { id: string }): PointsLedgerEntry => ({
  customerId: "c1",
  type: "EARN",
  points: 0,
  orderId: null,
  reason: null,
  expiresAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  ...p,
});

/* ------------------------------------------------------------------ */
/* Exactly-once source keys                                            */
/* ------------------------------------------------------------------ */

test("source keys: exact spellings for every money write", () => {
  assert.equal(sourceKeys.earn("o1"), "loyalty:earn:order:o1");
  assert.equal(sourceKeys.redeem("o1"), "loyalty:redeem:order:o1");
  assert.equal(sourceKeys.earnClawback("o1", 4000), "loyalty:earn-clawback:order:o1:cum:4000");
  assert.equal(sourceKeys.redeemRestore("o1", 4000), "loyalty:redeem-restore:order:o1:cum:4000");
  assert.equal(sourceKeys.referralReward("r1", "referrer"), "referral:reward:r1:referrer");
  assert.equal(sourceKeys.referralReward("r1", "referee"), "referral:reward:r1:referee");
  assert.equal(
    sourceKeys.referralClawback("r1", "referee", 4000),
    "referral:clawback:r1:referee:cum:4000",
  );
  assert.equal(sourceKeys.commission("o1"), "affiliate:commission:order:o1");
  assert.equal(
    sourceKeys.commissionAdjustment("o1", 4000),
    "affiliate:commission-adjustment:order:o1:cum:4000",
  );
  assert.equal(sourceKeys.adminAdjust("k-1"), "loyalty:admin-adjust:k-1");
  assert.equal(
    sourceKeys.expirySweep("c1", "2026-12-10T23:59:59.000Z"),
    "loyalty:expiry-sweep:c1:2026-12-10",
  );
  assert.equal(legacyEntryIds.earn("o1"), "pts_earn_o1");
  assert.equal(legacyEntryIds.redeem("o1"), "pts_redeem_o1");
  assert.equal(legacyEntryIds.referralReward("r1", "referrer"), "pts_ref_r1_referrer");
  assert.equal(legacyEntryIds.commission("o1", "p1"), "com_o1_p1");
});

test("source keys: namespaces never collide across kind/order/side/cumulative", () => {
  const keys = [
    sourceKeys.earn("o1"), sourceKeys.redeem("o1"), sourceKeys.commission("o1"),
    sourceKeys.earn("o2"), sourceKeys.earnClawback("o1", 100),
    sourceKeys.earnClawback("o1", 200), sourceKeys.redeemRestore("o1", 100),
    sourceKeys.referralReward("o1", "referrer"), sourceKeys.referralReward("o1", "referee"),
    sourceKeys.referralClawback("o1", "referrer", 100),
    sourceKeys.commissionAdjustment("o1", 100),
    sourceKeys.adminAdjust("o1"), sourceKeys.expirySweep("o1", "2026-12-10"),
    legacyEntryIds.earn("o1"), legacyEntryIds.redeem("o1"),
  ];
  assert.equal(new Set(keys).size, keys.length);
  // Earn and redeem for the same order are distinct writes; a replay
  // of either must hit its own key, never the other's.
  assert.notEqual(sourceKeys.earn("o1"), sourceKeys.redeem("o1"));
});

test("source keys: cumulative amount is floored and clamped, replay-stable", () => {
  // Same cumulative return reported with float noise / negative junk
  // must produce the same key as the clean replay (DB unique = no-op).
  assert.equal(sourceKeys.earnClawback("o1", 4000.9), sourceKeys.earnClawback("o1", 4000));
  assert.equal(sourceKeys.earnClawback("o1", -50), sourceKeys.earnClawback("o1", 0));
  assert.equal(
    sourceKeys.commissionAdjustment("o1", 1e9),
    "affiliate:commission-adjustment:order:o1:cum:1000000000",
  );
  // Expiry sweep is per customer per DAY: two sweeps same day collide
  // (exactly-once), next day is a new write.
  assert.equal(
    sourceKeys.expirySweep("c1", "2026-12-10T00:00:01.000Z"),
    sourceKeys.expirySweep("c1", "2026-12-10T23:59:59.000Z"),
  );
  assert.notEqual(
    sourceKeys.expirySweep("c1", "2026-12-10T23:59:59.000Z"),
    sourceKeys.expirySweep("c1", "2026-12-11T00:00:00.000Z"),
  );
});

/* ------------------------------------------------------------------ */
/* Double-spend sizing                                                 */
/* ------------------------------------------------------------------ */

test("double-spend sizing: maxPoints is min(balance, subtotal cap) with cappedBy", () => {
  // Cap binds: 20% of ৳1,000 = ৳200 = 400 pts < 1000 balance.
  const capBound = quoteRedemption({
    requestedPoints: 401, availablePoints: 1000, merchandiseSubtotalPoisha: 100_000, config: cfg,
  });
  assert.equal(capBound.maxPoints, 400);
  assert.equal(capBound.cappedBy, "SUBTOTAL_CAP");
  // Balance binds: cap allows 400, balance only 100.
  const balBound = quoteRedemption({
    requestedPoints: 101, availablePoints: 100, merchandiseSubtotalPoisha: 100_000, config: cfg,
  });
  assert.equal(balBound.code, "INSUFFICIENT_BALANCE");
  assert.equal(balBound.maxPoints, 100);
  assert.equal(balBound.cappedBy, "BALANCE");
  // Exactly at the max is allowed, one over is not — both directions.
  assert.equal(quoteRedemption({
    requestedPoints: 400, availablePoints: 1000, merchandiseSubtotalPoisha: 100_000, config: cfg,
  }).ok, true);
  assert.equal(quoteRedemption({
    requestedPoints: 100, availablePoints: 100, merchandiseSubtotalPoisha: 100_000, config: cfg,
  }).ok, true);
  // Zero/negative/fractional requests never size a spend.
  for (const bad of [0, -20, 20.5, Number.NaN]) {
    const q = quoteRedemption({
      requestedPoints: bad, availablePoints: 1000, merchandiseSubtotalPoisha: 100_000, config: cfg,
    });
    assert.equal(q.ok, false);
    assert.equal(q.pointsUsed, 0);
    assert.equal(q.discountPoisha, 0);
  }
});

test("double-spend sizing: sequential redemptions against the folded ledger", () => {
  // The DB layer serializes per customer (advisory lock) and re-quotes
  // inside the tx; the pure invariant it relies on: once a REDEEM
  // entry lands, the same balance cannot be sized twice.
  const now = "2026-12-10T00:00:00.000Z";
  const ledger: PointsLedgerEntry[] = [entry({ id: "e1", points: 300 })];
  const first = buildRedeemEntry({
    id: "r1", customerId: "c1", orderId: "o1", points: 300, entries: ledger, nowIso: now,
  });
  assert.equal(first.ok, true);
  if (first.ok) ledger.push(first.entry);
  assert.equal(availableBalance(ledger, now), 0);
  const second = buildRedeemEntry({
    id: "r2", customerId: "c1", orderId: "o2", points: 1, entries: ledger, nowIso: now,
  });
  assert.deepEqual(
    { ok: second.ok, code: second.ok ? null : second.code },
    { ok: false, code: "INSUFFICIENT_POINTS" },
  );
  // Partial first spend leaves exactly the remainder sizeable.
  const ledger2: PointsLedgerEntry[] = [entry({ id: "e1", points: 300 })];
  const a = buildRedeemEntry({
    id: "r1", customerId: "c1", orderId: "o1", points: 120, entries: ledger2, nowIso: now,
  });
  if (a.ok) ledger2.push(a.entry);
  assert.equal(availableBalance(ledger2, now), 180);
  assert.equal(buildRedeemEntry({
    id: "r2", customerId: "c1", orderId: "o2", points: 181, entries: ledger2, nowIso: now,
  }).ok, false);
  assert.equal(buildRedeemEntry({
    id: "r2", customerId: "c1", orderId: "o2", points: 180, entries: ledger2, nowIso: now,
  }).ok, true);
});

test("double-spend sizing: held and expired lots are not spendable balance", () => {
  const now = "2026-12-10T00:00:00.000Z";
  const ledger = [
    entry({ id: "held", points: 500, availableAt: "2026-12-17T00:00:00.000Z" }),
    entry({ id: "expired", points: 500, expiresAt: "2026-12-09T00:00:00.000Z" }),
    entry({ id: "live", points: 60, expiresAt: "2027-06-01T00:00:00.000Z" }),
  ];
  assert.equal(availableBalance(ledger, now), 60);
  assert.equal(heldBalance(ledger, now), 500);
  // Quote sized on available (60) — held/expired cannot inflate it.
  const q = quoteRedemption({
    requestedPoints: 61, availablePoints: availableBalance(ledger, now),
    merchandiseSubtotalPoisha: 1_000_000, config: cfg,
  });
  assert.equal(q.code, "INSUFFICIENT_BALANCE");
  assert.equal(q.maxPoints, 60);
  // Expiry boundary: a lot expiring exactly at `now` is already dead;
  // a hold lifting exactly at `now` is spendable.
  const edge = [
    entry({ id: "x", points: 10, expiresAt: now }),
    entry({ id: "y", points: 10, availableAt: now }),
  ];
  assert.equal(availableBalance(edge, now), 10);
});

test("double-spend sizing: maxRedeemablePoints respects the minimum", () => {
  // Cap allows 400 but balance 15 < min 20 ⇒ "use max" offers nothing
  // rather than a below-minimum redemption checkout would reject.
  assert.equal(maxRedeemablePoints({
    availablePoints: 15, merchandiseSubtotalPoisha: 100_000, config: cfg,
  }), 0);
  assert.equal(maxRedeemablePoints({
    availablePoints: 1000, merchandiseSubtotalPoisha: 100_000, config: cfg,
  }), 400);
  // Tiny subtotal: 20% of ৳40 = ৳8 = 16 pts < min ⇒ 0.
  assert.equal(maxRedeemablePoints({
    availablePoints: 1000, merchandiseSubtotalPoisha: 4_000, config: cfg,
  }), 0);
});

test("checkout shrink: cap/balance failures shrink to max, hard failures discount 0", () => {
  const base = { availablePoints: 1000, subtotalPoisha: 100_000, programmeConfig: cfg };
  // Over cap ⇒ shrink to 400 pts / ৳200, flagged SUBTOTAL_CAP.
  assert.deepEqual(pointsToDiscountPoisha({ ...base, requestedPoints: 900 }), {
    pointsUsed: 400, discountPoisha: 20_000, cappedBy: "SUBTOTAL_CAP",
  });
  // Over balance ⇒ shrink to balance.
  assert.deepEqual(
    pointsToDiscountPoisha({ ...base, availablePoints: 100, requestedPoints: 900 }),
    { pointsUsed: 100, discountPoisha: 5_000, cappedBy: "BALANCE" },
  );
  // Below minimum is a hard failure: no silent shrink-up, no discount.
  assert.deepEqual(pointsToDiscountPoisha({ ...base, requestedPoints: 10 }), {
    pointsUsed: 0, discountPoisha: 0, cappedBy: null,
  });
  // Shrink landing below the minimum also discounts nothing.
  assert.deepEqual(
    pointsToDiscountPoisha({ ...base, availablePoints: 15, requestedPoints: 900 }),
    { pointsUsed: 0, discountPoisha: 0, cappedBy: "BALANCE" },
  );
});

test("FIFO lots: oldest spendable lot consumed first; shield fold equals full fold", () => {
  const now = "2026-12-10T00:00:00.000Z";
  const ledger = [
    entry({ id: "old", points: 100, createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-06-01T00:00:00.000Z" }),
    entry({ id: "mid", points: 100, createdAt: "2026-02-01T00:00:00.000Z", expiresAt: "2027-02-01T00:00:00.000Z" }),
    entry({ id: "new", points: 100, createdAt: "2026-03-01T00:00:00.000Z", expiresAt: "2027-03-01T00:00:00.000Z" }),
    entry({ id: "spend", type: "REDEEM", points: -150, createdAt: "2026-04-01T00:00:00.000Z" }),
  ];
  // Spend ate old (100) + half of mid; remaining lots keep expiries.
  assert.deepEqual(
    remainingPointsLots(ledger).map((l) => [l.remaining, l.expiresAt]),
    [[50, "2027-02-01T00:00:00.000Z"], [100, "2027-03-01T00:00:00.000Z"]],
  );
  assert.equal(availableBalance(ledger, now), 150);
  // Shield equivalence: shield = pre-window pool remaining at the
  // window start (old lot's 100, created before the earliest
  // unexpired lot) + window fold must equal the full fold: the
  // spend is absorbed by the shield first, exactly as FIFO would.
  const window = ledger.slice(1);
  assert.equal(availableBalanceWithShield(100, window, now), 150);
  const shielded = [
    entry({ id: "pre", points: 80, createdAt: "2025-01-01T00:00:00.000Z", expiresAt: "2025-06-01T00:00:00.000Z" }),
    entry({ id: "live", points: 100, createdAt: "2026-03-01T00:00:00.000Z", expiresAt: "2027-03-01T00:00:00.000Z" }),
    entry({ id: "spend", type: "REDEEM", points: -100, createdAt: "2026-04-01T00:00:00.000Z" }),
  ];
  // Full fold: spend eats expired-at-now pre lot first (FIFO), so 80
  // of the spend is shielded and only 20 hits the live lot.
  assert.equal(availableBalance(shielded, now), 80);
  assert.equal(availableBalanceWithShield(80, shielded.slice(1), now), 80);
});

/* ------------------------------------------------------------------ */
/* Referral: atomic split, cap/hold verdicts                           */
/* ------------------------------------------------------------------ */

test("referral split: two sides, distinct keys/ids, sum is the stored total", () => {
  const { referrerRewardPoints: referrer, refereeRewardPoints: referee } = cfg.referral;
  assert.equal(referrer, 100);
  assert.equal(referee, 50);
  assert.equal(referrer + referee, 150); // rewardPoints column = sum
  assert.notEqual(
    sourceKeys.referralReward("r1", "referrer"),
    sourceKeys.referralReward("r1", "referee"),
  );
  assert.notEqual(
    legacyEntryIds.referralReward("r1", "referrer"),
    legacyEntryIds.referralReward("r1", "referee"),
  );
  // A zero side writes no entry in money-db (points <= 0 skipped) and
  // must not block the other side: split stays independent per side.
  const zeroReferee = normalizeProgrammeConfig({ referral: { refereePoints: 0 } });
  assert.equal(zeroReferee.referral.refereeRewardPoints, 0);
  assert.equal(zeroReferee.referral.referrerRewardPoints, 100);
});

test("referral hold: rewards unspendable until holdUntil, spendable at it", () => {
  const qualifiedAt = "2026-12-10T00:00:00.000Z";
  const holdUntil = addDaysIso(qualifiedAt, cfg.referral.holdDays); // 7d
  assert.equal(holdUntil, "2026-12-17T00:00:00.000Z");
  // Expiry runs from hold end, so the hold never eats shelf life.
  const expiresAt = addDaysIso(holdUntil, cfg.loyalty.expiryDays);
  const reward = entry({
    id: "ref", points: 100, availableAt: holdUntil, expiresAt, createdAt: qualifiedAt,
  });
  assert.equal(availableBalance([reward], qualifiedAt), 0);
  assert.equal(heldBalance([reward], qualifiedAt), 100);
  assert.equal(availableBalance([reward], "2026-12-16T23:59:59.000Z"), 0);
  assert.equal(availableBalance([reward], holdUntil), 100);
  // holdDays 0 ⇒ QUALIFIED_HELD never happens; availableAt = qualify
  // instant, immediately spendable.
  const noHold = normalizeProgrammeConfig({ referral: { holdDays: 0 } });
  assert.equal(noHold.referral.holdDays, 0);
  const instant = entry({
    id: "ref0", points: 50,
    availableAt: addDaysIso(qualifiedAt, noHold.referral.holdDays),
    createdAt: qualifiedAt,
  });
  assert.equal(availableBalance([instant], qualifiedAt), 50);
});

test("referral cap: boundary, unlimited at 0, Dhaka month window", () => {
  const ok = {
    referralStatus: "PENDING", referrerCustomerId: "a", refereeCustomerId: "b",
    refereeHadDeliveredOrderBeforeBinding: false,
    hasPriorQualifyingDeliveredOrder: false,
    merchandiseBasePoisha: 60_000, creditBasisSatisfied: true, config: cfg,
  };
  // Cap 20: the 20th reward (19 already) qualifies, 21st is capped.
  assert.equal(referralQualificationVerdict({ ...ok, referrerRewardsThisMonth: 19 }).qualifies, true);
  assert.equal(
    referralQualificationVerdict({ ...ok, referrerRewardsThisMonth: 20 }).code, "MONTHLY_CAP",
  );
  const unlimited = normalizeProgrammeConfig({ referral: { monthlyCap: 0 } });
  assert.equal(referralQualificationVerdict({
    ...ok, config: unlimited, referrerRewardsThisMonth: 10_000,
  }).qualifies, true);
  // Dhaka month: 2026-12-01 00:00 +06 = 2026-11-30T18:00Z; an instant
  // just before belongs to November's cap window.
  const dec = dhakaMonthRange(new Date("2026-11-30T18:00:00.000Z"));
  assert.equal(dec.start.toISOString(), "2026-11-30T18:00:00.000Z");
  assert.equal(dec.end.toISOString(), "2026-12-31T18:00:00.000Z");
  const nov = dhakaMonthRange(new Date("2026-11-30T17:59:59.000Z"));
  assert.equal(nov.end.toISOString(), dec.start.toISOString());
});

test("referral verdict precedence: identity > status > old > basis > minimum > first > cap", () => {
  const bad = {
    referralStatus: "VOID", referrerCustomerId: "a", refereeCustomerId: "a",
    refereeHadDeliveredOrderBeforeBinding: true,
    hasPriorQualifyingDeliveredOrder: true,
    merchandiseBasePoisha: 1, referrerRewardsThisMonth: 999,
    creditBasisSatisfied: false, config: cfg,
  };
  assert.equal(referralQualificationVerdict(bad).code, "SELF_REFERRAL");
  assert.equal(referralQualificationVerdict({ ...bad, refereeCustomerId: "b" }).code, "NOT_PENDING");
  const pending = { ...bad, refereeCustomerId: "b", referralStatus: "PENDING" };
  assert.equal(referralQualificationVerdict(pending).code, "OLD_CUSTOMER");
  const fresh = { ...pending, refereeHadDeliveredOrderBeforeBinding: false };
  assert.equal(referralQualificationVerdict(fresh).code, "CREDIT_BASIS_NOT_MET");
  const basis = { ...fresh, creditBasisSatisfied: true };
  assert.equal(referralQualificationVerdict(basis).code, "BELOW_MINIMUM");
  const sized = { ...basis, merchandiseBasePoisha: 50_000 }; // exactly minimum qualifies on size
  assert.equal(referralQualificationVerdict(sized).code, "NOT_FIRST_QUALIFYING");
  const first = { ...sized, hasPriorQualifyingDeliveredOrder: false };
  assert.equal(referralQualificationVerdict(first).code, "MONTHLY_CAP");
  assert.equal(
    referralQualificationVerdict({ ...first, referrerRewardsThisMonth: 0 }).code, "QUALIFIES",
  );
});

test("referral velocity: day guard before month guard, 0 = unlimited", () => {
  assert.deepEqual(
    referralBindingVelocityVerdict({ bindingsLast24h: 19, bindingsLast30d: 99, config: cfg }),
    { ok: true, code: "OK" },
  );
  assert.equal(
    referralBindingVelocityVerdict({ bindingsLast24h: 20, bindingsLast30d: 100, config: cfg }).code,
    "VELOCITY_DAY",
  );
  assert.equal(
    referralBindingVelocityVerdict({ bindingsLast24h: 0, bindingsLast30d: 100, config: cfg }).code,
    "VELOCITY_MONTH",
  );
  const unlimited = normalizeProgrammeConfig({
    referral: { maxBindingsPerDay: 0, maxBindingsPerMonth: 0 },
  });
  assert.equal(referralBindingVelocityVerdict({
    bindingsLast24h: 9999, bindingsLast30d: 9999, config: unlimited,
  }).ok, true);
});

test("referral clawback: both sides flip together at the qualifying minimum", () => {
  // Original base ৳600, minimum ৳500: kept exactly ৳500 ⇒ no claw;
  // one poisha below ⇒ whole reward both sides (fixed bounty).
  const atMin = { originalBasePoisha: 60_000, cumulativeReturnedPoisha: 10_000, config: cfg };
  assert.equal(referralClawbackTarget({ rewardPoints: 100, ...atMin }), 0);
  assert.equal(referralClawbackTarget({ rewardPoints: 50, ...atMin }), 0);
  const below = { ...atMin, cumulativeReturnedPoisha: 10_001 };
  assert.equal(referralClawbackTarget({ rewardPoints: 100, ...below }), 100);
  assert.equal(referralClawbackTarget({ rewardPoints: 50, ...below }), 50);
  // Over-return clamps; zero reward claws zero.
  assert.equal(referralClawbackTarget({
    rewardPoints: 100, originalBasePoisha: 60_000, cumulativeReturnedPoisha: 999_999, config: cfg,
  }), 100);
  assert.equal(referralClawbackTarget({ rewardPoints: 0, ...below }), 0);
});

/* ------------------------------------------------------------------ */
/* Affiliate commission: proration / void / paid adjustment            */
/* ------------------------------------------------------------------ */

test("affiliate proration: kept commission floors at snapshot rate, never negative", () => {
  assert.equal(commissionForBase(100_000, 500), 5_000);
  assert.equal(commissionForBase(999, 333), 33); // floor(33.2667)
  assert.equal(commissionForBase(0, 500), 0);
  assert.equal(commissionForBase(100_000, 0), 0);
  assert.equal(commissionForBase(-5, 500), 0);
  const t = commissionAdjustmentTarget({
    originalBasePoisha: 33_333, cumulativeReturnedPoisha: 11_111, commissionBps: 700,
  });
  assert.equal(t.originalPoisha, 2_333); // floor(2333.31)
  assert.equal(t.keptPoisha, 1_555); // floor(22222*7%)
  assert.equal(t.clawbackPoisha, t.originalPoisha - t.keptPoisha);
});

test("affiliate void: full return claws everything; lifecycle is terminal at PAID/VOID", () => {
  const full = commissionAdjustmentTarget({
    originalBasePoisha: 100_000, cumulativeReturnedPoisha: 100_000, commissionBps: 500,
  });
  assert.deepEqual(full, { originalPoisha: 5_000, keptPoisha: 0, clawbackPoisha: 5_000 });
  // keptPoisha 0 is the money-db VOID trigger for unpaid rows.
  const matrix: Array<[string, string, boolean]> = [
    ["PENDING", "PAYABLE", true], ["PENDING", "VOID", true], ["PENDING", "PAID", false],
    ["PAYABLE", "PAID", true], ["PAYABLE", "VOID", true], ["PAYABLE", "PENDING", false],
    ["PAID", "VOID", false], ["PAID", "PAYABLE", false], ["PAID", "PAID", false],
    ["VOID", "PAYABLE", false], ["VOID", "VOID", false],
    ["WHATEVER", "PAYABLE", false],
  ];
  for (const [from, to, allowed] of matrix) {
    assert.equal(canTransitionCommission(from, to), allowed, `${from}->${to}`);
  }
});

test("affiliate paid adjustment: negative delta rows converge, replay is a no-op", () => {
  // money-db PAID path: each return writes -(target - alreadyClawed)
  // under commissionAdjustment(order, cum); replays/out-of-order
  // events must sum to the final cumulative clawback exactly.
  const applyPaid = (events: number[]) => {
    const written = new Set<string>();
    let alreadyClawed = 0;
    const rows: number[] = [];
    for (const cum of events) {
      const { clawbackPoisha } = commissionAdjustmentTarget({
        originalBasePoisha: 100_000, cumulativeReturnedPoisha: cum, commissionBps: 500,
      });
      const delta = clawbackPoisha - alreadyClawed;
      if (delta <= 0) continue;
      const key = sourceKeys.commissionAdjustment("o1", cum);
      if (written.has(key)) continue;
      written.add(key);
      rows.push(-delta);
      alreadyClawed += delta;
    }
    return rows;
  };
  assert.deepEqual(applyPaid([25_000, 25_000, 60_000, 100_000]), [-1_250, -1_750, -2_000]);
  // Out of order: big return first, smaller later events add nothing.
  assert.deepEqual(applyPaid([100_000, 25_000, 60_000]), [-5_000]);
  assert.deepEqual(applyPaid([60_000, 25_000, 100_000]), [-3_000, -2_000]);
  for (const events of [[25_000, 60_000, 100_000], [100_000], [60_000, 100_000, 25_000]]) {
    assert.equal(applyPaid(events).reduce((s, r) => s + r, 0), -5_000);
  }
  // Negative adjustment rows net against payable balance for payout.
  assert.deepEqual(payoutEligibility({ payablePoisha: 50_000, config: cfg }), {
    eligible: true, shortfallPoisha: 0,
  });
  assert.deepEqual(payoutEligibility({ payablePoisha: 49_999, config: cfg }), {
    eligible: false, shortfallPoisha: 1,
  });
  assert.equal(payoutEligibility({ payablePoisha: -5_000, config: cfg }).eligible, false);
  assert.equal(payoutEligibility({ payablePoisha: 0, config: cfg }).eligible, false);
});

/* ------------------------------------------------------------------ */
/* Stacking XOR matrix                                                 */
/* ------------------------------------------------------------------ */

test("stacking matrix: points vs coupon per policy", () => {
  const quote = (policy: StackingPolicy, couponDiscountPoisha: number) => quoteRedemption({
    requestedPoints: 100, availablePoints: 1000, merchandiseSubtotalPoisha: 100_000,
    couponDiscountPoisha, config: withStacking(policy),
  });
  const expected: Record<StackingPolicy, [boolean, boolean]> = {
    // [no coupon, with coupon]
    STACK_ALL: [true, true],
    POINTS_OR_COUPON: [true, false],
    AFFILIATE_OR_COUPON: [true, true], // restricts affiliate, not points
    NO_STACK: [true, false],
  };
  for (const policy of Object.keys(expected) as StackingPolicy[]) {
    assert.equal(quote(policy, 0).ok, expected[policy][0], `${policy} no coupon`);
    const withCoupon = quote(policy, 5_000);
    assert.equal(withCoupon.ok, expected[policy][1], `${policy} with coupon`);
    if (!withCoupon.ok) assert.equal(withCoupon.code, "STACKING_BLOCKED");
  }
});

test("stacking matrix: affiliate attribution per policy (route decision is strict)", () => {
  const decide = (policy: StackingPolicy, over: object = {}) => decideAffiliateAttribution({
    hasReseller: false, codePartnerId: "click-partner", hasClickId: true,
    couponPartnerId: null, couponApplied: false, stackingPolicy: policy, ...over,
  });
  for (const policy of ["STACK_ALL", "POINTS_OR_COUPON"] as StackingPolicy[]) {
    // Coupon applied (anyone's) does not drop the click partner.
    assert.equal(decide(policy, { couponApplied: true })?.partnerId, "click-partner", policy);
    // Partner coupon beats stored click (last touch).
    assert.deepEqual(
      decide(policy, { couponApplied: true, couponPartnerId: "coupon-partner" }),
      { partnerId: "coupon-partner", source: "COUPON" },
    );
  }
  for (const policy of ["AFFILIATE_OR_COUPON", "NO_STACK"] as StackingPolicy[]) {
    // Applied coupon ⇒ NO affiliate at all, even partner coupon/click.
    assert.equal(decide(policy, { couponApplied: true }), null, policy);
    assert.equal(
      decide(policy, { couponApplied: true, couponPartnerId: "coupon-partner" }), null, policy,
    );
    // No coupon ⇒ click attribution unaffected.
    assert.equal(decide(policy)?.source, "CLICK", policy);
    // Phase-1 pure helper is deliberately laxer (falls back to click);
    // pin the divergence so nobody "unifies" them by accident.
    assert.equal(resolveAttributionSource({
      hasValidClick: true, hasPartnerCoupon: true, config: withStacking(policy),
    }), "CLICK");
  }
  // Reseller XOR affiliate under EVERY policy, even explicit code.
  for (const policy of ["STACK_ALL", "POINTS_OR_COUPON", "AFFILIATE_OR_COUPON", "NO_STACK"]) {
    assert.equal(decideAffiliateAttribution({
      hasReseller: true, codePartnerId: "p", codeIsExplicit: true,
      couponPartnerId: "q", couponApplied: false, stackingPolicy: policy,
    }), null, policy);
  }
});

test("stacking matrix: reseller/affiliate channel winner per channel policy", () => {
  const winner = (channelStackingPolicy: ProgrammeConfig["channelStackingPolicy"],
    hasReseller: boolean, hasAffiliate: boolean) =>
    commissionChannelWinner({ hasReseller, hasAffiliate, config: { ...cfg, channelStackingPolicy } });
  assert.equal(winner("RESELLER_WINS", true, true), "RESELLER");
  assert.equal(winner("AFFILIATE_WINS", true, true), "AFFILIATE");
  assert.equal(winner("STACK", true, true), "BOTH");
  for (const policy of ["RESELLER_WINS", "AFFILIATE_WINS", "STACK"] as const) {
    assert.equal(winner(policy, true, false), "RESELLER");
    assert.equal(winner(policy, false, true), "AFFILIATE");
    assert.equal(winner(policy, false, false), null);
  }
});

/* ------------------------------------------------------------------ */
/* COLLECTED vs DELIVERED basis                                        */
/* ------------------------------------------------------------------ */

test("credit basis matrix: DELIVERED ignores cash, COLLECTED requires it", () => {
  const order = { totalPoisha: 110_000, loyaltyDiscountPoisha: 10_000 };
  // DELIVERED basis: delivered/completed only, payment irrelevant.
  for (const status of ["DELIVERED", "COMPLETED"]) {
    assert.equal(isCreditBasisSatisfied({
      basis: "DELIVERED", orderStatus: status, ...order, collectedPoisha: 0,
    }), true, status);
  }
  for (const status of ["PENDING", "CONFIRMED", "SHIPPED", "CANCELLED", "RETURNED", "REFUNDED"]) {
    assert.equal(isCreditBasisSatisfied({
      basis: "DELIVERED", orderStatus: status, ...order, collectedPoisha: 999_999,
      paymentStatus: "PAID",
    }), false, status);
    assert.equal(isCreditBasisSatisfied({
      basis: "COLLECTED", orderStatus: status, ...order, collectedPoisha: 999_999,
      paymentStatus: "PAID",
    }), false, `COLLECTED ${status}`);
  }
  // COLLECTED: cash >= total - points discount (points are not cash).
  assert.equal(creditBasisRequiredPoisha(order), 100_000);
  assert.equal(isCreditBasisSatisfied({
    basis: "COLLECTED", orderStatus: "DELIVERED", ...order, collectedPoisha: 99_999,
  }), false);
  assert.equal(isCreditBasisSatisfied({
    basis: "COLLECTED", orderStatus: "DELIVERED", ...order, collectedPoisha: 100_000,
  }), true);
  // Over-collection (courier remittance rounding) still satisfies.
  assert.equal(isCreditBasisSatisfied({
    basis: "COLLECTED", orderStatus: "DELIVERED", ...order, collectedPoisha: 100_500,
  }), true);
  // PAID payment status is the same fact via the payment funnel;
  // partial payment status is not.
  assert.equal(isCreditBasisSatisfied({
    basis: "COLLECTED", orderStatus: "DELIVERED", ...order, paymentStatus: "PAID",
  }), true);
  assert.equal(isCreditBasisSatisfied({
    basis: "COLLECTED", orderStatus: "DELIVERED", ...order,
    paymentStatus: "PARTIALLY_PAID", collectedPoisha: 50_000,
  }), false);
  // Fully points-paid order: required cash 0, but delivery still gates.
  const pointsPaid = { totalPoisha: 10_000, loyaltyDiscountPoisha: 10_000 };
  assert.equal(creditBasisRequiredPoisha(pointsPaid), 0);
  assert.equal(isCreditBasisSatisfied({
    basis: "COLLECTED", orderStatus: "DELIVERED", ...pointsPaid, collectedPoisha: 0,
  }), true);
  assert.equal(isCreditBasisSatisfied({
    basis: "COLLECTED", orderStatus: "SHIPPED", ...pointsPaid, collectedPoisha: 0,
  }), false);
  // Discount larger than total clamps at 0, never negative-required.
  assert.equal(creditBasisRequiredPoisha({ totalPoisha: 100, loyaltyDiscountPoisha: 500 }), 0);
});

/* ------------------------------------------------------------------ */
/* Partial-return cumulative convergence                               */
/* ------------------------------------------------------------------ */

test("convergence: earn clawback deltas sum to final target in any event order", () => {
  const target = (cum: number) => earnClawbackTarget({
    originalBasePoisha: 123_456, cumulativeReturnedPoisha: cum, config: cfg,
  }).clawbackPoints;
  const apply = (events: number[]) => {
    let already = 0;
    let moved = 0;
    for (const cum of events) {
      const delta = target(cum) - already; // money-db movePointsTowardTarget
      if (delta > 0) { moved += delta; already += delta; }
    }
    return moved;
  };
  const final = target(123_456);
  assert.equal(final, earnClawbackTarget({
    originalBasePoisha: 123_456, cumulativeReturnedPoisha: 0, config: cfg,
  }).originalPoints);
  for (const events of [
    [10_000, 50_000, 123_456],
    [123_456, 50_000, 10_000],
    [50_000, 50_000, 10_000, 123_456, 123_456],
    [1, 2, 3, 123_456],
  ]) {
    assert.equal(apply(events), final, events.join(","));
  }
  // Monotonic non-decreasing in cumulative returned; never over-claws.
  let prev = 0;
  for (let cum = 0; cum <= 130_000; cum += 3_333) {
    const t = target(cum);
    assert.ok(t >= prev && t <= final, `cum=${cum}`);
    prev = t;
  }
});

test("convergence: redeem restore is proportional, exact on full return, order-free", () => {
  const target = (cum: number) => redeemRestoreTarget({
    redeemedPoints: 333, originalBasePoisha: 100_000, cumulativeReturnedPoisha: cum,
  });
  assert.equal(target(0), 0);
  assert.equal(target(50_000), 166); // floor(166.5) — store kept whole
  assert.equal(target(99_999), 332);
  assert.equal(target(100_000), 333); // final return restores remainder exactly
  assert.equal(target(500_000), 333); // clamped
  const apply = (events: number[]) => {
    let already = 0;
    for (const cum of events) already = Math.max(already, target(cum));
    return already;
  };
  assert.equal(apply([100_000, 10_000]), 333);
  assert.equal(apply([10_000, 10_000, 100_000]), 333);
  assert.equal(redeemRestoreTarget({
    redeemedPoints: 0, originalBasePoisha: 100_000, cumulativeReturnedPoisha: 100_000,
  }), 0);
  assert.equal(redeemRestoreTarget({
    redeemedPoints: 100, originalBasePoisha: 0, cumulativeReturnedPoisha: 100,
  }), 0);
});

test("convergence: returned merchandise is subset-order independent, discount-netted", () => {
  const lines = [
    { id: "a", amountPoisha: 33_333 },
    { id: "b", amountPoisha: 33_333 },
    { id: "c", amountPoisha: 33_334 },
  ];
  const all = returnedMerchandisePoisha({
    lines, returnedLineIds: ["a", "b", "c"], discountPoisha: 10_000,
  });
  assert.equal(all, 90_000); // base after coupon, exactly
  const ab = returnedMerchandisePoisha({ lines, returnedLineIds: ["a", "b"], discountPoisha: 10_000 });
  const ba = returnedMerchandisePoisha({ lines, returnedLineIds: ["b", "a"], discountPoisha: 10_000 });
  assert.equal(ab, ba);
  // Duplicate ids in the return event count once.
  assert.equal(
    returnedMerchandisePoisha({ lines, returnedLineIds: ["a", "a"], discountPoisha: 10_000 }),
    returnedMerchandisePoisha({ lines, returnedLineIds: ["a"], discountPoisha: 10_000 }),
  );
  // Allocation exactness sweep: sums to min(discount,total), per-line cap.
  for (const discount of [0, 1, 99, 10_000, 99_999, 100_000, 200_000]) {
    const alloc = allocateDiscountAcrossLines(lines, discount);
    const sum = [...alloc.values()].reduce((s, v) => s + v, 0);
    assert.equal(sum, Math.min(discount, 100_000), `discount=${discount}`);
    for (const l of lines) assert.ok((alloc.get(l.id) ?? 0) <= l.amountPoisha);
  }
});

/* ------------------------------------------------------------------ */
/* Flag OFF: no new liability                                          */
/* ------------------------------------------------------------------ */

test("flag OFF: module.loyalty defaults OFF and the guard error is typed", () => {
  // Fresh process, no DB source installed: fail-closed OFF. money-db
  // turns this into DISABLED / PROGRAMME_DISABLED returns before any
  // write (pilot-covered); balances/clawbacks stay flag-independent.
  assert.equal(LOYALTY_FLAG_KEY, "module.loyalty");
  assert.equal(isLoyaltyEnabledCached(), false);
  const err = new LoyaltyDisabledError("earn accrual");
  assert.equal(err.code, "LOYALTY_DISABLED");
  assert.match(err.message, /module\.loyalty is OFF/);
  assert.match(err.message, /earn accrual/);
});

test("flag flip: cached read follows the unified reader, restored after", () => {
  try {
    featureFlags.setFeatureEnabled(LOYALTY_FLAG_KEY, true);
    assert.equal(isLoyaltyEnabledCached(), true);
  } finally {
    featureFlags.setFeatureEnabled(LOYALTY_FLAG_KEY, false);
  }
  assert.equal(isLoyaltyEnabledCached(), false);
});
