/**
 * Phase 3 unit proof — sweep selection, notice dedupe keys,
 * bilingual templates, customer-tier unification (pure helpers).
 * Run: npx tsx --test src/jobs/programme-phase3.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  expiryWarningWindow,
  selectExpiryWarnings,
} from "./programme-sweeps";
import {
  formatPoisha,
  programmeNoticeJobId,
  programmeNoticeLedgerRef,
  renderProgrammeNotice,
  PROGRAMME_NOTICE_KINDS,
} from "./programme-notice";
import { remainingPointsLots } from "../loyalty/points";
import {
  CUSTOMER_TIERS,
  customerTierForLifetimePoints,
  customerTierLabel,
  customerTierProgress,
} from "../loyalty/tier";
import {
  DEFAULT_PRICING_GROUPS,
  derivePricingGroup,
  pricingGroupDiscountForBasePoisha,
} from "../marketing/membership-tiers";
import type { PointsLedgerEntry } from "../loyalty/types";

const NOW = new Date("2026-12-10T00:00:00.000Z");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();

test("expiry warning windows: 7 / 30 / none boundaries", () => {
  assert.equal(expiryWarningWindow(day(1), NOW), 7);
  assert.equal(expiryWarningWindow(day(7), NOW), 7);
  assert.equal(expiryWarningWindow(day(8), NOW), 30);
  assert.equal(expiryWarningWindow(day(30), NOW), 30);
  assert.equal(expiryWarningWindow(day(31), NOW), null);
  assert.equal(expiryWarningWindow(day(0), NOW), null);
  assert.equal(expiryWarningWindow(day(-1), NOW), null);
  assert.equal(expiryWarningWindow(null, NOW), null);
});

test("expiry warning selection sums REMAINING lots per window", () => {
  const entries: PointsLedgerEntry[] = [
    { id: "a", customerId: "c1", type: "EARN", points: 100, orderId: null, reason: null, expiresAt: day(5), createdAt: day(-360) },
    { id: "b", customerId: "c1", type: "EARN", points: 50, orderId: null, reason: null, expiresAt: day(20), createdAt: day(-345) },
    { id: "c", customerId: "c1", type: "EARN", points: 999, orderId: null, reason: null, expiresAt: day(90), createdAt: day(-275) },
    // Redeem 60: FIFO consumes lot a first (100 -> 40 remaining).
    { id: "d", customerId: "c1", type: "REDEEM", points: -60, orderId: null, reason: null, expiresAt: null, createdAt: day(-1) },
  ];
  const selections = selectExpiryWarnings(remainingPointsLots(entries), NOW);
  assert.equal(selections.length, 2);
  const w7 = selections.find((s) => s.windowDays === 7);
  const w30 = selections.find((s) => s.windowDays === 30);
  assert.equal(w7?.points, 40);
  assert.equal(w7?.daysLeft, 5);
  assert.equal(w30?.points, 50);
  assert.equal(w30?.daysLeft, 20);
});

test("dedupe keys: stable, channel-separated, BullMQ-safe", () => {
  const sms = programmeNoticeJobId("points_expiring", "customer:c1:w7:2026-12-15", "sms");
  const email = programmeNoticeJobId("points_expiring", "customer:c1:w7:2026-12-15", "email");
  assert.notEqual(sms, email);
  assert.ok(!sms.includes(":"));
  assert.equal(sms, programmeNoticeJobId("points_expiring", "customer:c1:w7:2026-12-15", "sms"));
  assert.equal(
    programmeNoticeLedgerRef("referral_rewarded", "referral:r1:referrer"),
    "programme:referral_rewarded:referral:r1:referrer",
  );
});

test("templates render bn + en with store name for every kind", () => {
  const vars = {
    points: 120,
    amountPoisha: 150_050,
    orderNo: "ORD-1",
    subOrderNo: "SUB-1",
    productName: "Watch",
    decision: "APPROVED",
    reason: "ok",
    date: "2026-12-17",
    daysLeft: 7,
  };
  for (const kind of PROGRAMME_NOTICE_KINDS) {
    const bn = renderProgrammeNotice(kind, "bn", vars, "Watchdokan");
    const en = renderProgrammeNotice(kind, "en", vars, "Watchdokan");
    assert.ok(bn.sms.startsWith("Watchdokan: "), kind);
    assert.ok(en.sms.startsWith("Watchdokan: "), kind);
    assert.ok(bn.subject.includes("Watchdokan"), kind);
    assert.ok(en.subject.includes("Watchdokan"), kind);
    assert.notEqual(bn.sms, en.sms, kind);
    // No placeholder leakage when store name is unset.
    const bare = renderProgrammeNotice(kind, "en", vars, "");
    assert.ok(!bare.sms.startsWith(": "), kind);
  }
  assert.equal(formatPoisha(150_050), "৳1,500.50");
  assert.equal(formatPoisha(100_000), "৳1,000");
});

test("customer tier: one ladder from lifetime points + progress", () => {
  assert.equal(customerTierForLifetimePoints(0).id, "BRONZE");
  assert.equal(customerTierForLifetimePoints(499).id, "BRONZE");
  assert.equal(customerTierForLifetimePoints(500).id, "SILVER");
  assert.equal(customerTierForLifetimePoints(5000).id, "PLATINUM");
  assert.equal(CUSTOMER_TIERS.length, 4);
  const progress = customerTierProgress(750);
  assert.equal(progress.tier.id, "SILVER");
  assert.equal(progress.nextTier?.id, "GOLD");
  assert.equal(progress.pointsToNextTier, 1250);
  assert.equal(customerTierProgress(99999).nextTier, null);
  assert.equal(customerTierLabel(customerTierForLifetimePoints(0), "bn"), "ব্রোঞ্জ");
  assert.equal(customerTierLabel(customerTierForLifetimePoints(0), "en"), "Bronze");
});

test("pricing group rename: same ladder, same discount behaviour", () => {
  const state = derivePricingGroup(20_000_000, DEFAULT_PRICING_GROUPS);
  assert.equal(state.tier.key, "GOLD");
  assert.equal(pricingGroupDiscountForBasePoisha(100_000, state.tier), 5_000);
  assert.equal(state.tier.freeShipping, true);
});
