/**
 * Programme scheduled sweeps — Phase 3.
 *
 * ONE sweep entry (processProgrammeSweeps) run repeatably by the
 * worker entrypoint (scripts/worker.ts, every 6h) through the
 * programme-sweeps queue; also directly callable by a future admin
 * manual-trigger route (the reports run-due pattern) — no route is
 * added here because admin routes are coordinator-owned.
 *
 * Sweeps, each bounded + idempotent + claim-per-row:
 *  1. Points expiry — customers with lots past expiry get the
 *     domain EXPIRE entry (money-db expirePointsForCustomer,
 *     exactly-once per customer/day via sourceKey). Flag-independent:
 *     existing liability housekeeping, like the domain functions.
 *  2. Expiry warnings — remaining (post-FIFO) points expiring within
 *     30 days, split into the 30-day and 7-day windows; one notice
 *     per customer+window+earliest-expiry (programme-notice dedupe
 *     ledger makes daily re-selection silent).
 *  3. Referral maturation — QUALIFIED referrals past holdUntil flip
 *     to REWARDED (per-row status claim); both sides notified.
 *  4. Affiliate maturation — PENDING commissions past payableAt flip
 *     to PAYABLE; partner notified of the net payable amount.
 *  5. Vendor commission maturation — PENDING lines past payableAt
 *     whose credit basis is satisfied (vendors/money-core
 *     evaluateCommissionRelease with the live marketplace config)
 *     flip to PAYABLE. No notice (payout notices cover vendor money
 *     movement; a per-line text would be noise).
 *  6. B2B overdue notices (W6) — buyers whose order-derived due is
 *     past its due date get one SMS+email per overdue episode
 *     (src/b2b/notify.ts sweepB2bOverdueNotices; dedupe ledger keys
 *     on the oldest overdue order). Flag-gated on module.b2b.
 *
 * Bounded batches: each sweep processes at most `batchSize` rows per
 * batch and `maxBatches` batches per run (defaults 200 × 5); a
 * backlog drains over subsequent ticks instead of one unbounded
 * scan. The pre-Phase-3 domain maturation helpers
 * (matureReferralRewards / matureAffiliateCommissions /
 * vendorStore.releaseMaturedCommissionLines) flipped whole tables
 * with updateMany and returned only a count — they remain for lazy
 * callers (delivered-hooks) but this sweep deliberately claims row
 * by row so notices fire exactly once per matured entity and a
 * concurrent flip (lazy path) wins silently without a duplicate
 * notice... except the lazy path itself sends no notice: a referral
 * matured by delivered-hooks' matureReferralRewards() before the
 * sweep sees it will NOT get the rewarded notice. Coordinator note:
 * drop that lazy call (or accept the gap) — the sweep is the
 * notifying path.
 *
 * Failure isolation: each sweep section is isolated; failures are
 * counted and rethrown at the end so BullMQ retries/dead-letters
 * visibly instead of reporting a clean sweep that half-ran. Every
 * step is replay-safe, so the retry converges.
 */
import { prisma } from "@advance-ecommerce/db";
import { expirePointsForCustomer, rowToPointsEntry } from "../loyalty/money-db";
import { remainingPointsLots, type RemainingPointsLot } from "../loyalty/points";
import {
  notifyAffiliateCommissionPayable,
  notifyPointsExpiring,
  notifyReferralRewarded,
} from "../loyalty/notifications";
import { sweepB2bOverdueNotices } from "../b2b/notify";
import { rowToCommissionLine, storedCommissionStatus } from "../vendors/db-store";
import { evaluateCommissionRelease } from "../vendors/money-core";
import type { MarketplaceConfigInput } from "../vendors/policy";

export const PROGRAMME_SWEEP_BATCH_SIZE = 200;
export const PROGRAMME_SWEEP_MAX_BATCHES = 5;
export const EXPIRY_WARNING_WINDOWS = [30, 7] as const;
export type ExpiryWarningWindow = (typeof EXPIRY_WARNING_WINDOWS)[number];

const DAY_MS = 86_400_000;

/* ------------------------------------------------------------------ */
/* Pure selection helpers (unit-tested)                                */
/* ------------------------------------------------------------------ */

/** Which warning window a lot expiry falls in at `now`, if any:
 *  (now, now+7d] ⇒ 7, (now+7d, now+30d] ⇒ 30, else null. */
export function expiryWarningWindow(
  expiresAtIso: string | null,
  now: Date,
): ExpiryWarningWindow | null {
  if (!expiresAtIso) return null;
  const t = new Date(expiresAtIso).getTime();
  if (!Number.isFinite(t)) return null;
  const delta = t - now.getTime();
  if (delta <= 0) return null;
  if (delta <= 7 * DAY_MS) return 7;
  if (delta <= 30 * DAY_MS) return 30;
  return null;
}

export interface ExpiryWarningSelection {
  windowDays: ExpiryWarningWindow;
  /** Remaining points expiring inside this window. */
  points: number;
  /** Earliest expiry inside the window (ISO). */
  earliestExpiryIso: string;
  daysLeft: number;
}

/** Group one customer's remaining lots into warning selections
 *  (at most one per window), summing REMAINING points only. */
export function selectExpiryWarnings(
  lots: readonly RemainingPointsLot[],
  now: Date,
): ExpiryWarningSelection[] {
  const byWindow = new Map<ExpiryWarningWindow, ExpiryWarningSelection>();
  for (const lot of lots) {
    if (lot.remaining <= 0) continue;
    const window = expiryWarningWindow(lot.expiresAt, now);
    if (window === null || !lot.expiresAt) continue;
    const existing = byWindow.get(window);
    if (existing) {
      existing.points += lot.remaining;
      if (lot.expiresAt < existing.earliestExpiryIso) {
        existing.earliestExpiryIso = lot.expiresAt;
      }
    } else {
      byWindow.set(window, {
        windowDays: window,
        points: lot.remaining,
        earliestExpiryIso: lot.expiresAt,
        daysLeft: 0,
      });
    }
  }
  for (const sel of byWindow.values()) {
    sel.daysLeft = Math.max(
      1,
      Math.ceil((new Date(sel.earliestExpiryIso).getTime() - now.getTime()) / DAY_MS),
    );
  }
  return [...byWindow.values()].sort((a, b) => a.windowDays - b.windowDays);
}

/* ------------------------------------------------------------------ */
/* Sweep sections                                                      */
/* ------------------------------------------------------------------ */

export interface ProgrammeSweepSummary {
  pointsExpiry: { customers: number; expiredPoints: number };
  expiryWarnings: { customers: number; notices: number };
  referralMaturation: { matured: number; notices: number };
  affiliateMaturation: { matured: number; notices: number; held: number };
  vendorMaturation: { matured: number; scanned: number };
  b2bOverdueNotices: { candidates: number; overdue: number; notices: number; deduped: number };
  failures: number;
}

interface SweepOpts {
  batchSize: number;
  maxBatches: number;
}

async function sweepPointsExpiry(now: Date, opts: SweepOpts) {
  let customers = 0;
  let expiredPoints = 0;
  const seen = new Set<string>();
  for (let batch = 0; batch < opts.maxBatches; batch++) {
    // Distinct customers holding a lot already past expiry. A
    // customer whose expired lots were fully consumed reappears on
    // later runs (no EXPIRE entry is written for a zero sweep) —
    // bounded batch + earliest-expiry ordering keeps that a small
    // constant cost, and expirePointsForCustomer stays the truth.
    const rows = await prisma.pointsLedgerEntry.groupBy({
      by: ["customerId"],
      where: { points: { gt: 0 }, expiresAt: { lte: now } },
      orderBy: { _min: { expiresAt: "asc" } },
      take: opts.batchSize,
    });
    const fresh = rows.map((r) => r.customerId).filter((id) => !seen.has(id));
    if (fresh.length === 0) break;
    for (const customerId of fresh) {
      seen.add(customerId);
      const out = await expirePointsForCustomer({
        customerId,
        nowIso: now.toISOString(),
      });
      customers += 1;
      expiredPoints += out.expiredPoints;
    }
    if (rows.length < opts.batchSize) break;
  }
  return { customers, expiredPoints };
}

async function sweepExpiryWarnings(now: Date, opts: SweepOpts) {
  let customers = 0;
  let notices = 0;
  const horizon = new Date(now.getTime() + 30 * DAY_MS);
  const rows = await prisma.pointsLedgerEntry.groupBy({
    by: ["customerId"],
    where: { points: { gt: 0 }, expiresAt: { gt: now, lte: horizon } },
    orderBy: { _min: { expiresAt: "asc" } },
    take: opts.batchSize * opts.maxBatches,
  });
  for (const { customerId } of rows) {
    const entries = await prisma.pointsLedgerEntry.findMany({
      where: { customerId },
      orderBy: { createdAt: "asc" },
    });
    const selections = selectExpiryWarnings(
      remainingPointsLots(entries.map(rowToPointsEntry)),
      now,
    );
    if (selections.length === 0) continue;
    customers += 1;
    for (const sel of selections) {
      const out = await notifyPointsExpiring({
        customerId,
        points: sel.points,
        expiryDateIso: sel.earliestExpiryIso,
        daysLeft: sel.daysLeft,
        windowDays: sel.windowDays,
      });
      if (out.sms === "queued" || out.email === "queued") notices += 1;
    }
  }
  return { customers, notices };
}

async function sweepReferralMaturation(now: Date, opts: SweepOpts) {
  let matured = 0;
  let notices = 0;
  for (let batch = 0; batch < opts.maxBatches; batch++) {
    const rows = await prisma.referral.findMany({
      where: { status: "QUALIFIED", holdUntil: { lte: now } },
      orderBy: { holdUntil: "asc" },
      take: opts.batchSize,
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      const claim = await prisma.referral.updateMany({
        where: { id: row.id, status: "QUALIFIED" },
        data: { status: "REWARDED" },
      });
      if (claim.count === 0) continue; // a concurrent flip won
      matured += 1;
      const out = await notifyReferralRewarded({
        referralId: row.id,
        referrerId: row.referrerId,
        refereeId: row.refereeId,
        referrerPoints: row.referrerRewardPoints,
        refereePoints: row.refereeRewardPoints,
        orderId: row.qualifiedOrderId ?? undefined,
      });
      if (out.referrer.sms === "queued" || out.referrer.email === "queued") notices += 1;
      if (out.referee.sms === "queued" || out.referee.email === "queued") notices += 1;
    }
    if (rows.length < opts.batchSize) break;
  }
  return { matured, notices };
}

/* Phase 6 maturation guards. Return window: payableAt was stamped
 * at record time (recordedAt + affiliate.returnWindowDays) and the
 * sweep only selects PENDING rows past it. COLLECTED basis: a
 * commission row exists only after isCreditBasisSatisfied passed at
 * record time (money-db recordAffiliateCommission), and returns
 * claw back via adjustAffiliateCommissionForReturn (VOID/reduce).
 * Two holes remained and are closed here:
 *  - suspended/disabled/rejected/deleted partners matured (and were
 *    texted "payable") exactly like ACTIVE ones;
 *  - an order that ended CANCELLED/RETURNED/REFUNDED without the
 *    clawback path running could still mature into payable money.
 * Held rows stay PENDING (liability preserved, not voided): partner
 * reactivation lets a later sweep mature them; a closed order needs
 * staff to void/adjust. Pure — unit-tested. */
export type AffiliateMaturationDecision = "MATURE" | "HOLD_PARTNER" | "HOLD_ORDER_CLOSED";

const AFFILIATE_ORDER_CLOSED_STATUSES = new Set(["CANCELLED", "RETURNED", "REFUNDED"]);

export function affiliateMaturationDecision(input: {
  partnerStatus: string | null;
  partnerDeleted: boolean;
  orderStatus: string | null;
}): AffiliateMaturationDecision {
  if (input.partnerDeleted || input.partnerStatus !== "ACTIVE") return "HOLD_PARTNER";
  if (input.orderStatus !== null && AFFILIATE_ORDER_CLOSED_STATUSES.has(input.orderStatus)) {
    return "HOLD_ORDER_CLOSED";
  }
  return "MATURE";
}

async function sweepAffiliateMaturation(now: Date, opts: SweepOpts) {
  let matured = 0;
  let notices = 0;
  let held = 0;
  const seen = new Set<string>();
  for (let batch = 0; batch < opts.maxBatches; batch++) {
    const rows = await prisma.affiliateCommission.findMany({
      where: { status: "PENDING", payableAt: { lte: now } },
      orderBy: { payableAt: "asc" },
      take: opts.batchSize,
      include: {
        partner: { select: { status: true, deletedAt: true } },
      },
    });
    // Held rows stay PENDING and would re-fill every batch of this
    // run; `seen` keeps one run from spinning on them (next tick
    // re-evaluates — reactivation/void changes the answer).
    const fresh = rows.filter((r) => !seen.has(r.id));
    if (fresh.length === 0) break;
    for (const row of fresh) {
      seen.add(row.id);
      const order = await prisma.order
        .findFirst({ where: { id: row.orderId }, select: { orderNo: true, status: true } })
        .catch(() => null);
      const decision = affiliateMaturationDecision({
        partnerStatus: row.partner?.status ?? null,
        partnerDeleted: row.partner?.deletedAt != null,
        orderStatus: order?.status ?? null,
      });
      if (decision !== "MATURE") {
        held += 1;
        continue;
      }
      const claim = await prisma.affiliateCommission.updateMany({
        where: { id: row.id, status: "PENDING" },
        data: { status: "PAYABLE" },
      });
      if (claim.count === 0) continue;
      matured += 1;
      const netPoisha = row.amountPoisha + row.adjustmentPoisha;
      if (netPoisha > 0) {
        const out = await notifyAffiliateCommissionPayable({
          partnerId: row.partnerId,
          commissionId: row.id,
          amountPoisha: netPoisha,
          orderId: row.orderId,
          orderNo: order?.orderNo,
        });
        if (out.sms === "queued" || out.email === "queued") notices += 1;
      }
    }
    if (rows.length < opts.batchSize) break;
  }
  return { matured, notices, held };
}

async function sweepVendorMaturation(now: Date, opts: SweepOpts) {
  let matured = 0;
  let scanned = 0;
  // Live marketplace config (credit basis) — fail-soft to the domain
  // defaults inside evaluateCommissionRelease when unreadable.
  let config: MarketplaceConfigInput | null = null;
  try {
    const { getProgrammeConfig } = await import("../lib/programme-config");
    config = (await getProgrammeConfig()).marketplace;
  } catch {
    config = null;
  }
  const seen = new Set<string>();
  for (let batch = 0; batch < opts.maxBatches; batch++) {
    const rows = await prisma.vendorCommissionLine.findMany({
      where: { status: "PENDING", payableAt: { lte: now } },
      orderBy: { payableAt: "asc" },
      take: opts.batchSize,
    });
    const fresh = rows.filter((r) => !seen.has(r.id));
    if (fresh.length === 0) break;
    for (const row of fresh) {
      seen.add(row.id);
      scanned += 1;
      const line = rowToCommissionLine(row as unknown as Record<string, unknown>);
      const ev = evaluateCommissionRelease(line, {
        config,
        nowIso: now.toISOString(),
      });
      if (!ev.releasable || ev.status !== "PAYABLE") continue;
      const claim = await prisma.vendorCommissionLine.updateMany({
        where: { id: row.id, status: "PENDING" },
        data: { status: storedCommissionStatus("PAYABLE") },
      });
      if (claim.count > 0) matured += 1;
    }
    if (rows.length < opts.batchSize) break;
  }
  return { matured, scanned };
}

/* ------------------------------------------------------------------ */
/* Entry                                                               */
/* ------------------------------------------------------------------ */

export async function processProgrammeSweeps(
  now: Date = new Date(),
  opts: Partial<SweepOpts> = {},
): Promise<ProgrammeSweepSummary> {
  const sweepOpts: SweepOpts = {
    batchSize: Math.max(1, Math.min(opts.batchSize ?? PROGRAMME_SWEEP_BATCH_SIZE, 1000)),
    maxBatches: Math.max(1, Math.min(opts.maxBatches ?? PROGRAMME_SWEEP_MAX_BATCHES, 20)),
  };
  const summary: ProgrammeSweepSummary = {
    pointsExpiry: { customers: 0, expiredPoints: 0 },
    expiryWarnings: { customers: 0, notices: 0 },
    referralMaturation: { matured: 0, notices: 0 },
    affiliateMaturation: { matured: 0, notices: 0, held: 0 },
    vendorMaturation: { matured: 0, scanned: 0 },
    b2bOverdueNotices: { candidates: 0, overdue: 0, notices: 0, deduped: 0 },
    failures: 0,
  };
  const sections: Array<[keyof ProgrammeSweepSummary, () => Promise<unknown>]> = [
    ["pointsExpiry", () => sweepPointsExpiry(now, sweepOpts)],
    ["expiryWarnings", () => sweepExpiryWarnings(now, sweepOpts)],
    ["referralMaturation", () => sweepReferralMaturation(now, sweepOpts)],
    ["affiliateMaturation", () => sweepAffiliateMaturation(now, sweepOpts)],
    ["vendorMaturation", () => sweepVendorMaturation(now, sweepOpts)],
    [
      "b2bOverdueNotices",
      async () => {
        const out = await sweepB2bOverdueNotices(now);
        return {
          candidates: out.candidates,
          overdue: out.overdue,
          notices: out.notices,
          deduped: out.deduped,
        };
      },
    ],
  ];
  for (const [key, run] of sections) {
    try {
      const out = await run();
      (summary[key] as unknown) = out;
    } catch (error) {
      summary.failures += 1;
      console.error(
        `[programme-sweeps] ${key} failed:`,
        error instanceof Error ? error.name : "unknown-error",
      );
    }
  }
  if (summary.failures > 0) {
    throw new Error(
      `PROGRAMME_SWEEP_PARTIAL_FAILURE:${summary.failures} section(s) failed; summary=${JSON.stringify(summary)}`,
    );
  }
  return summary;
}
