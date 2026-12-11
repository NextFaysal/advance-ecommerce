/**
 * Account loyalty + referral read model (programme Phase 3) — the ONE
 * server-side derivation behind both the /account sections and the
 * /api/v1/public/account/loyalty + /referral routes, so the page and
 * the API can never disagree about a balance.
 *
 * FLAG-OFF DECISION (Phase 3, deliberate): existing balances, held
 * points, tier, expiry and history stay READABLE when module.loyalty
 * is OFF — the points are a liability the customer already earned,
 * and hiding them would strand that money invisibly (the Phase 1
 * flag.ts rule: OFF blocks NEW liability, never reads/reversals).
 * What OFF hides is every ACTION that creates new liability: the
 * share link/code, WhatsApp share, manual code entry (the bind
 * endpoint also refuses), and the earn/redeem "how it works" rules
 * are replaced by a paused notice. Callers gate rendering on
 * `enabled` + whether any history/stats exist (a never-enrolled
 * customer on an OFF install sees no loyalty surface at all).
 *
 * Balances come from the domain fold (src/loyalty/points.ts
 * availableBalance / heldBalance / lifetimeEarnedPoints /
 * tierForLifetimePoints) over the customer's full ledger — the same
 * derivation checkout redemption uses, never a stored number. Rules
 * and reward figures come from the LIVE programme config
 * (loadProgrammeConfig), never DEFAULT_* constants.
 *
 * Store origin for the referral link: the domain the customer is
 * actually visiting (request host) wins over NEXT_PUBLIC_APP_URL.
 * That env value is known to point at a different install's domain
 * on at least one deployment (bice → qosprey), which would send
 * every shared invite to the wrong store; the request host is by
 * construction this install's own domain. Env is only the fallback
 * when no usable host header exists.
 */
import { headers } from "next/headers";
import { prisma } from "@advance-ecommerce/db";
import { loadProgrammeConfig } from "@/loyalty/config";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import {
  availableBalance,
  heldBalance,
  lifetimeEarnedPoints,
  remainingPointsLots,
} from "@/loyalty/points";
import { customerTierProgress } from "@/loyalty/tier";
import { loadCustomerTierLadder } from "@/loyalty/tier-server";
import type { PointsLedgerEntry } from "@/loyalty/types";
import { buildReferralLink, validateReferralSignup } from "@/loyalty/referral";
import { ensureCustomerReferralCode } from "@/loyalty/referral-code";
import { normalizeReferralCode } from "@/loyalty/referral-capture";
import { bindReferralInTx } from "@/loyalty/referral-binding";
import { referralBindingVelocityVerdict } from "@/loyalty/programme";
import { loyaltyStore } from "@/loyalty/db-store";

// ---------------------------------------------------------------------------
// Store origin
// ---------------------------------------------------------------------------

/** This install's public origin for share links (see header note). */
export async function resolveStoreOrigin(): Promise<string> {
  try {
    const h = await headers();
    const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    // Hostname[:port] only — anything else is not a host we will
    // put in a customer-facing link.
    if (/^[a-z0-9.-]+(:\d{1,5})?$/.test(host)) {
      const protoHeader = (h.get("x-forwarded-proto") ?? "").split(",")[0].trim();
      const proto =
        protoHeader === "http" || protoHeader === "https"
          ? protoHeader
          : host.startsWith("localhost") || host.startsWith("127.")
            ? "http"
            : "https";
      return `${proto}://${host}`;
    }
  } catch {
    // Outside a request scope — fall through to env.
  }
  return (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
}

// ---------------------------------------------------------------------------
// Loyalty read model
// ---------------------------------------------------------------------------

export type LoyaltyHistoryCategory =
  | "earn"
  | "redeem"
  | "adjust"
  | "expire"
  | "referral"
  | "referral_clawback"
  | "clawback"
  | "restore";

export interface LoyaltyHistoryItem {
  id: string;
  category: LoyaltyHistoryCategory;
  /** Signed point delta. */
  points: number;
  orderId: string | null;
  orderNo: string | null;
  /** Admin/audit reason when present (ADJUST / EXPIRE / clawbacks). */
  reason: string | null;
  /** Held-until instant when the entry's points were/are held. */
  heldUntil: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface AccountLoyalty {
  enabled: boolean;
  availablePoints: number;
  heldPoints: number;
  /** Taka value at the LIVE redeem rate, poisha. */
  availableValuePoisha: number;
  heldValuePoisha: number;
  lifetimePoints: number;
  tier: { id: string; labelBn: string; labelEn: string; minLifetimePoints: number };
  nextTier: { id: string; labelBn: string; labelEn: string; minLifetimePoints: number } | null;
  pointsToNextTier: number;
  /** 0–100 progress through the current tier band. */
  tierProgressPct: number;
  /** Soonest-expiring remaining lot (available or held), if any. */
  soonestExpiry: { points: number; expiresAt: string } | null;
  history: LoyaltyHistoryItem[];
  historyTotal: number;
  rules: {
    earnBps: number;
    redeemPoishaPerPoint: number;
    maxRedeemBps: number;
    minRedeemPoints: number;
    expiryDays: number;
    holdDays: number;
    creditBasis: string;
  };
}

function historyCategory(entry: PointsLedgerEntry): LoyaltyHistoryCategory {
  const key = entry.sourceKey ?? "";
  if (key.startsWith("referral:reward:")) return "referral";
  if (key.startsWith("referral:clawback:")) return "referral_clawback";
  if (key.startsWith("loyalty:earn-clawback:")) return "clawback";
  if (key.startsWith("loyalty:redeem-restore:")) return "restore";
  // Legacy referral rewards predate sourceKeys; their deterministic
  // row id is pts_ref_<referralId>_<side> (programme.ts legacyEntryIds).
  if (entry.id.startsWith("pts_ref_")) return "referral";
  switch (entry.type) {
    case "EARN":
      return "earn";
    case "REDEEM":
      return "redeem";
    case "EXPIRE":
      return "expire";
    default:
      return "adjust";
  }
}

/**
 * Soonest-expiring lot with points REMAINING, from the domain FIFO
 * fold (remainingPointsLots) — the warning amount is the unspent
 * remainder, never the gross credited amount.
 */
function soonestExpiringLot(
  entries: readonly PointsLedgerEntry[],
  nowIso: string,
): { points: number; expiresAt: string } | null {
  const now = new Date(nowIso).getTime();
  let best: { points: number; expiresAt: string } | null = null;
  for (const lot of remainingPointsLots(entries)) {
    if (lot.expiresAt === null) continue;
    if (new Date(lot.expiresAt).getTime() <= now) continue;
    if (best === null || lot.expiresAt < best.expiresAt) {
      best = { points: lot.remaining, expiresAt: lot.expiresAt };
    }
  }
  return best;
}

export async function getAccountLoyalty(customerId: string): Promise<AccountLoyalty> {
  const nowIso = new Date().toISOString();
  const [enabled, config, entries, tierLadder] = await Promise.all([
    isLoyaltyEnabled(),
    loadProgrammeConfig(),
    loyaltyStore.listEntries(customerId),
    // CRM W7: admin-editable thresholds — same loaded ladder the
    // segment engine + admin wallet read.
    loadCustomerTierLadder(),
  ]);
  const available = availableBalance(entries, nowIso);
  const held = heldBalance(entries, nowIso);
  // THE one customer tier (src/loyalty/tier.ts canonical surface).
  const progress = customerTierProgress(lifetimeEarnedPoints(entries), tierLadder);
  const lifetime = progress.lifetimePoints;
  const tier = progress.tier;
  const nextTier = progress.nextTier;
  const tierProgressPct = Math.round(progress.progressBps / 100);

  // Latest 50 history rows, newest first, with order numbers resolved
  // in one batch (orderId is a plain reference, no FK relation).
  const recent = [...entries].reverse().slice(0, 50);
  const orderIds = [...new Set(recent.map((e) => e.orderId).filter((v): v is string => !!v))];
  const orderNos = new Map<string, string>();
  if (orderIds.length > 0) {
    const orders = await prisma.order.findMany({
      where: { id: { in: orderIds } },
      select: { id: true, orderNo: true },
    });
    for (const o of orders) orderNos.set(o.id, o.orderNo);
  }

  return {
    enabled,
    availablePoints: available,
    heldPoints: held,
    availableValuePoisha: available * config.loyalty.redeemPoishaPerPoint,
    heldValuePoisha: held * config.loyalty.redeemPoishaPerPoint,
    lifetimePoints: lifetime,
    tier: {
      id: tier.id,
      labelBn: tier.labelBn,
      labelEn: tier.labelEn,
      minLifetimePoints: tier.minLifetimePoints,
    },
    nextTier: nextTier
      ? {
          id: nextTier.id,
          labelBn: nextTier.labelBn,
          labelEn: nextTier.labelEn,
          minLifetimePoints: nextTier.minLifetimePoints,
        }
      : null,
    pointsToNextTier: progress.pointsToNextTier,
    tierProgressPct,
    soonestExpiry: soonestExpiringLot(entries, nowIso),
    history: recent.map((entry) => ({
      id: entry.id,
      category: historyCategory(entry),
      points: entry.points,
      orderId: entry.orderId,
      orderNo: entry.orderId ? (orderNos.get(entry.orderId) ?? null) : null,
      reason: entry.reason,
      heldUntil:
        entry.availableAt && new Date(entry.availableAt).getTime() > Date.now()
          ? entry.availableAt
          : null,
      expiresAt: entry.expiresAt,
      createdAt: entry.createdAt,
    })),
    historyTotal: entries.length,
    rules: {
      earnBps: config.loyalty.earnBps,
      redeemPoishaPerPoint: config.loyalty.redeemPoishaPerPoint,
      maxRedeemBps: config.loyalty.maxRedeemBps,
      minRedeemPoints: config.loyalty.minRedeemPoints,
      expiryDays: config.loyalty.expiryDays,
      holdDays: config.loyalty.holdDays,
      creditBasis: config.creditBasis,
    },
  };
}

// ---------------------------------------------------------------------------
// Referral read model
// ---------------------------------------------------------------------------

export interface AccountReferral {
  enabled: boolean;
  /** Own code — null when unavailable or programme OFF (no new invites). */
  code: string | null;
  link: string | null;
  stats: {
    invited: number;
    pending: number;
    qualified: number;
    rewarded: number;
    /** Net referral points actually credited to this customer
     *  (rewards minus clawbacks, from the ledger). */
    earnedPoints: number;
  };
  /** This customer was themselves referred: binding status only —
   *  never the referrer's identity. */
  boundAsReferee: { status: string } | null;
  rules: {
    referrerRewardPoints: number;
    refereeRewardPoints: number;
    minOrderPoisha: number;
    holdDays: number;
    windowDays: number;
    monthlyCap: number;
    creditBasis: string;
  };
}

export async function getAccountReferral(customerId: string): Promise<AccountReferral> {
  const [enabled, config, referrals, bound, rewardRows] = await Promise.all([
    isLoyaltyEnabled(),
    loadProgrammeConfig(),
    prisma.referral.findMany({
      where: { referrerId: customerId },
      select: { status: true },
    }),
    prisma.referral.findUnique({
      where: { refereeId: customerId },
      select: { status: true },
    }),
    prisma.pointsLedgerEntry.findMany({
      where: { customerId, sourceKey: { startsWith: "referral:" } },
      select: { points: true, sourceKey: true },
    }),
  ]);
  // Net credited referral points: reward credits for the referrer
  // side minus their clawbacks. (Referee-side rewards this customer
  // received for being referred are not "earned by inviting".)
  let earnedPoints = 0;
  for (const row of rewardRows) {
    const key = row.sourceKey ?? "";
    if (key.startsWith("referral:reward:") && key.endsWith(":referrer")) {
      earnedPoints += row.points;
    } else if (key.startsWith("referral:clawback:") && key.includes(":referrer:")) {
      earnedPoints += row.points; // clawback rows carry negative points
    }
  }

  // Code/link only while the programme is ON: OFF means no new
  // bindings, so handing out a share link would promise a reward
  // the store will not pay. ensureCustomerReferralCode is also the
  // lazy backfill for pre-wave-4B rows.
  let code: string | null = null;
  let link: string | null = null;
  if (enabled) {
    try {
      code = await ensureCustomerReferralCode(customerId);
    } catch {
      code = null;
    }
    if (code) {
      const origin = await resolveStoreOrigin();
      link = origin ? buildReferralLink(origin, code) : null;
    }
  }

  return {
    enabled,
    code,
    link,
    stats: {
      invited: referrals.length,
      pending: referrals.filter((r) => r.status === "PENDING").length,
      qualified: referrals.filter((r) => r.status === "QUALIFIED").length,
      rewarded: referrals.filter((r) => r.status === "REWARDED").length,
      earnedPoints,
    },
    boundAsReferee: bound ? { status: bound.status } : null,
    rules: {
      referrerRewardPoints: config.referral.referrerRewardPoints,
      refereeRewardPoints: config.referral.refereeRewardPoints,
      minOrderPoisha: config.referral.minOrderPoisha,
      holdDays: config.referral.holdDays,
      windowDays: config.referral.windowDays,
      monthlyCap: config.referral.monthlyCap,
      creditBasis: config.creditBasis,
    },
  };
}

// ---------------------------------------------------------------------------
// Manual referral-code binding (account entry)
// ---------------------------------------------------------------------------

export type ManualBindResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | "LOYALTY_DISABLED"
        | "INVALID_CODE"
        | "CODE_NOT_FOUND"
        | "SELF_REFERRAL"
        | "ALREADY_BOUND"
        | "OLD_CUSTOMER"
        | "VELOCITY_LIMIT"
        | "BIND_FAILED";
    };

/**
 * Bind the signed-in customer as referee of a manually entered code.
 * The pre-checks exist ONLY to return a specific, honest error; the
 * authority is bindReferralInTx (src/loyalty/referral-binding.ts),
 * which re-validates flag, self/same-phone, once-only, old-customer
 * and velocity inside the write transaction — a race between the
 * pre-checks and the bind therefore still binds at most once and
 * never binds ineligibly.
 */
export async function bindManualReferralCode(
  customer: { id: string; phone: string },
  rawCode: unknown,
): Promise<ManualBindResult> {
  if (!(await isLoyaltyEnabled())) return { ok: false, code: "LOYALTY_DISABLED" };
  const code = normalizeReferralCode(rawCode);
  if (!code) return { ok: false, code: "INVALID_CODE" };

  const referrer = await prisma.customer.findUnique({
    where: { referralCode: code },
    select: { id: true, phone: true },
  });
  if (!referrer) return { ok: false, code: "CODE_NOT_FOUND" };

  const validation = validateReferralSignup({
    referrerCustomerId: referrer.id,
    referrerPhone: referrer.phone,
    refereeCustomerId: customer.id,
    refereePhone: customer.phone,
    existingForReferee: [],
  });
  if (!validation.ok) return { ok: false, code: "SELF_REFERRAL" };

  const existing = await prisma.referral.findUnique({
    where: { refereeId: customer.id },
    select: { id: true },
  });
  if (existing) return { ok: false, code: "ALREADY_BOUND" };

  const priorDelivered = await prisma.order.count({
    where: { customerId: customer.id, status: "DELIVERED", deletedAt: null },
  });
  if (priorDelivered > 0) return { ok: false, code: "OLD_CUSTOMER" };

  const config = await loadProgrammeConfig();
  const now = Date.now();
  const [last24h, last30d] = await Promise.all([
    prisma.referral.count({
      where: { referrerId: referrer.id, createdAt: { gte: new Date(now - 86_400_000) } },
    }),
    prisma.referral.count({
      where: { referrerId: referrer.id, createdAt: { gte: new Date(now - 30 * 86_400_000) } },
    }),
  ]);
  if (
    !referralBindingVelocityVerdict({ bindingsLast24h: last24h, bindingsLast30d: last30d, config })
      .ok
  ) {
    return { ok: false, code: "VELOCITY_LIMIT" };
  }

  const boundId = await prisma.$transaction((tx) =>
    bindReferralInTx(tx, { rawCode: code, referee: customer }),
  );
  if (!boundId) {
    // Lost a race (concurrent bind/order) or the flag flipped —
    // report the most specific state we can still prove.
    const raced = await prisma.referral.findUnique({
      where: { refereeId: customer.id },
      select: { id: true },
    });
    return { ok: false, code: raced ? "ALREADY_BOUND" : "BIND_FAILED" };
  }
  return { ok: true };
}
