/**
 * Loyalty points — pure logic (Agent 36).
 *
 * The ledger is append-only. Balances are DERIVED, never stored:
 * EARN/positive-ADJUST entries form lots (FIFO); REDEEM/EXPIRE/negative-
 * ADJUST entries consume the oldest lots first. A lot whose expiry has
 * passed contributes nothing to the available balance even before the
 * EXPIRE sweep entry is written.
 */
import {
  DEFAULT_LOYALTY_CONFIG,
  LOYALTY_TIERS,
  type LoyaltyConfig,
  type LoyaltyTier,
  type PointsLedgerEntry,
} from "./types";
import {
  addDaysIso,
  earnPointsForBase,
  quoteRedemption,
  type ProgrammeConfig,
} from "./programme";

// ---------------------------------------------------------------------------
// Earning
// ---------------------------------------------------------------------------

/** Points earned for a delivered order total (integer poisha). */
export function computeEarnedPoints(orderTotalPoisha: number, config: LoyaltyConfig = DEFAULT_LOYALTY_CONFIG): number {
  if (orderTotalPoisha <= 0) return 0;
  return Math.floor(orderTotalPoisha / 100) * config.earnPointsPer100Poisha;
}

export function buildEarnEntry(input: {
  id: string;
  customerId: string;
  orderId: string;
  orderTotalPoisha: number;
  nowIso: string;
  config?: LoyaltyConfig;
  /** Phase 1: merchandise-only base + programme config. When given,
   *  earn is priced from earnBps on the merchandise base (the sane
   *  ~1% economics) with hold/expiry from the programme config, and
   *  orderTotalPoisha is ignored for pricing. */
  merchandiseBasePoisha?: number;
  programmeConfig?: ProgrammeConfig;
  sourceKey?: string;
}): PointsLedgerEntry | null {
  if (input.programmeConfig) {
    const cfg = input.programmeConfig;
    const base = input.merchandiseBasePoisha ?? input.orderTotalPoisha;
    const points = earnPointsForBase(base, cfg);
    if (points <= 0) return null;
    const availableAt = addDaysIso(input.nowIso, cfg.loyalty.holdDays);
    return {
      id: input.id,
      customerId: input.customerId,
      type: "EARN",
      points,
      orderId: input.orderId,
      reason: null,
      // Expiry runs from availability so a hold never eats shelf
      // life; expiryDays 0 = never expires (foundation semantics).
      expiresAt: cfg.loyalty.expiryDays > 0 ? addDaysIso(availableAt, cfg.loyalty.expiryDays) : null,
      availableAt,
      sourceKey: input.sourceKey ?? null,
      metadata: { basePoisha: base, earnBps: cfg.loyalty.earnBps },
      createdAt: input.nowIso,
    };
  }
  const config = input.config ?? DEFAULT_LOYALTY_CONFIG;
  const points = computeEarnedPoints(input.orderTotalPoisha, config);
  if (points <= 0) return null;
  const expiresAt = new Date(new Date(input.nowIso).getTime() + config.pointsExpiryDays * 86_400_000).toISOString();
  return {
    id: input.id,
    customerId: input.customerId,
    type: "EARN",
    points,
    orderId: input.orderId,
    reason: null,
    expiresAt,
    createdAt: input.nowIso,
  };
}

// ---------------------------------------------------------------------------
// Balance derivation (FIFO lots)
// ---------------------------------------------------------------------------

interface Lot {
  remaining: number;
  expiresAt: string | null;
  availableAt: string | null;
}

/** Fold entries (oldest first) into lots, consuming FIFO. Internal. */
function foldLots(entries: readonly PointsLedgerEntry[]): Lot[] {
  const ordered = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const lots: Lot[] = [];
  // Consumption (REDEEM/EXPIRE/negative ADJUST) eats lots that were
  // AVAILABLE at the consuming entry's time first (FIFO among them):
  // a redemption can only have spent available points, so it must
  // not silently eat a held lot and leave spendable points behind.
  // Only when available lots are exhausted (clawback of held points,
  // expiry sweep) does consumption reach held lots.
  const consume = (amount: number, atIso: string) => {
    let left = amount;
    const at = new Date(atIso).getTime();
    for (const pass of [0, 1]) {
      for (const lot of lots) {
        if (left <= 0) break;
        const held = lot.availableAt !== null && new Date(lot.availableAt).getTime() > at;
        if ((pass === 0 && held) || (pass === 1 && !held)) continue;
        const take = Math.min(lot.remaining, left);
        lot.remaining -= take;
        left -= take;
      }
      if (left <= 0) break;
    }
  };
  for (const entry of ordered) {
    if (entry.type === "EARN" || (entry.type === "ADJUST" && entry.points > 0)) {
      lots.push({ remaining: entry.points, expiresAt: entry.expiresAt, availableAt: entry.availableAt ?? null });
    } else if (entry.points < 0) {
      consume(-entry.points, entry.createdAt);
    }
  }
  return lots;
}

/**
 * availableBalance over a WINDOW of the ledger plus a "shield" (perf
 * S2) — provably the same number as folding the whole ledger.
 *
 * Let U be the creation time of the earliest lot that is unexpired
 * at `nowIso`. Every lot created before U is expired at `nowIso`, so
 * none of them can contribute to the balance; their only effect on
 * the unexpired lots is as a FIFO shield: negative entries consume
 * the oldest lots first, so the pre-U lots absorb consumption before
 * any unexpired lot is touched. For that purpose only the pool's
 * REMAINING TOTAL at time U matters, not its composition — and that
 * total is a clamped scalar fold over the pre-U entries (add
 * lot-forming points; a negative entry removes at most what the
 * pool currently holds — FIFO discards any excess, so a plain net
 * sum of the head would be WRONG). `shieldPoints` is exactly that
 * remaining total, computed by the caller. Folding
 * [shield, ...windowEntries] with the shield consumed first and
 * excluded from the final sum then reproduces foldLots over the
 * full history entry for entry: window entries are every entry
 * with createdAt >= U (the unexpired lots and every negative that
 * could touch them), in the same order.
 */
export function availableBalanceWithShield(
  shieldPoints: number,
  windowEntries: readonly PointsLedgerEntry[],
  nowIso: string,
): number {
  const now = new Date(nowIso).getTime();
  const ordered = [...windowEntries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let shield = Math.max(0, shieldPoints);
  const lots: Lot[] = [];
  const consume = (amount: number, atIso: string) => {
    let left = amount;
    const fromShield = Math.min(shield, left);
    shield -= fromShield;
    left -= fromShield;
    const at = new Date(atIso).getTime();
    for (const pass of [0, 1]) {
      for (const lot of lots) {
        if (left <= 0) break;
        const held = lot.availableAt !== null && new Date(lot.availableAt).getTime() > at;
        if ((pass === 0 && held) || (pass === 1 && !held)) continue;
        const take = Math.min(lot.remaining, left);
        lot.remaining -= take;
        left -= take;
      }
      if (left <= 0) break;
    }
  };
  for (const entry of ordered) {
    if (entry.type === "EARN" || (entry.type === "ADJUST" && entry.points > 0)) {
      lots.push({ remaining: entry.points, expiresAt: entry.expiresAt, availableAt: entry.availableAt ?? null });
    } else if (entry.points < 0) {
      consume(-entry.points, entry.createdAt);
    }
  }
  return lots
    .filter((lot) => lot.remaining > 0
      && (lot.expiresAt === null || new Date(lot.expiresAt).getTime() > now)
      && (lot.availableAt === null || new Date(lot.availableAt).getTime() <= now))
    .reduce((sum, lot) => sum + lot.remaining, 0);
}

/** Points the customer can actually spend at `nowIso`
 *  (expired and still-held lots excluded). */
export function availableBalance(entries: readonly PointsLedgerEntry[], nowIso: string): number {
  const now = new Date(nowIso).getTime();
  return foldLots(entries)
    .filter((lot) => lot.remaining > 0
      && (lot.expiresAt === null || new Date(lot.expiresAt).getTime() > now)
      && (lot.availableAt === null || new Date(lot.availableAt).getTime() <= now))
    .reduce((sum, lot) => sum + lot.remaining, 0);
}

/** Unexpired points including held lots — the clawback ceiling
 *  (a return can claw back points still inside their hold). */
export function unexpiredBalance(entries: readonly PointsLedgerEntry[], nowIso: string): number {
  const now = new Date(nowIso).getTime();
  return foldLots(entries)
    .filter((lot) => lot.remaining > 0 && (lot.expiresAt === null || new Date(lot.expiresAt).getTime() > now))
    .reduce((sum, lot) => sum + lot.remaining, 0);
}

/** Remaining FIFO lots (Phase 3 expiry warnings): each lot's
 *  unspent remainder with its expiry — the sweep warns on the
 *  REMAINING amount, never the gross credited amount. */
export interface RemainingPointsLot {
  remaining: number;
  expiresAt: string | null;
  availableAt: string | null;
}

export function remainingPointsLots(
  entries: readonly PointsLedgerEntry[],
): RemainingPointsLot[] {
  return foldLots(entries)
    .filter((lot) => lot.remaining > 0)
    .map((lot) => ({
      remaining: lot.remaining,
      expiresAt: lot.expiresAt,
      availableAt: lot.availableAt,
    }));
}

/** Held (earned but not yet spendable) unexpired points. */
export function heldBalance(entries: readonly PointsLedgerEntry[], nowIso: string): number {
  return Math.max(0, unexpiredBalance(entries, nowIso) - availableBalance(entries, nowIso));
}

/** All-time earned points (EARN + positive ADJUST), for tier calculation. */
export function lifetimeEarnedPoints(entries: readonly PointsLedgerEntry[]): number {
  return entries
    .filter((e) => (e.type === "EARN" || e.type === "ADJUST") && e.points > 0)
    .reduce((sum, e) => sum + e.points, 0);
}

/** @deprecated Default-ladder only. CRM W7: thresholds are
 *  admin-editable — server surfaces use loadCustomerTierLadder()
 *  (src/loyalty/tier-server.ts) + tierForLifetimePointsInLadder
 *  (src/loyalty/tier-config.ts). Kept for pure/test callers. */
export function tierForLifetimePoints(lifetimePoints: number): LoyaltyTier {
  let current: LoyaltyTier = LOYALTY_TIERS[0];
  for (const tier of LOYALTY_TIERS) {
    if (lifetimePoints >= tier.minLifetimePoints) current = tier;
  }
  return current;
}

// ---------------------------------------------------------------------------
// Redeem / expire / adjust — each returns a NEW entry to append, never edits
// ---------------------------------------------------------------------------

export type RedeemResult =
  | { ok: true; entry: PointsLedgerEntry }
  | { ok: false; code: "INSUFFICIENT_POINTS" | "INVALID_POINTS"; message: string };

export function buildRedeemEntry(input: {
  id: string;
  customerId: string;
  orderId: string;
  points: number;
  entries: readonly PointsLedgerEntry[];
  nowIso: string;
}): RedeemResult {
  if (!Number.isInteger(input.points) || input.points <= 0) {
    return { ok: false, code: "INVALID_POINTS", message: "Points to redeem must be a positive integer." };
  }
  const balance = availableBalance(input.entries, input.nowIso);
  if (input.points > balance) {
    return { ok: false, code: "INSUFFICIENT_POINTS", message: `Redeem ${input.points} exceeds available balance ${balance}.` };
  }
  return {
    ok: true,
    entry: {
      id: input.id,
      customerId: input.customerId,
      type: "REDEEM",
      points: -input.points,
      orderId: input.orderId,
      reason: null,
      expiresAt: null,
      createdAt: input.nowIso,
    },
  };
}

/** EXPIRE entry for every lot already past expiry (or null if none). */
export function buildExpirySweepEntry(input: {
  id: string;
  customerId: string;
  entries: readonly PointsLedgerEntry[];
  nowIso: string;
}): PointsLedgerEntry | null {
  const now = new Date(input.nowIso).getTime();
  const expired = foldLots(input.entries)
    .filter((lot) => lot.remaining > 0 && lot.expiresAt !== null && new Date(lot.expiresAt).getTime() <= now)
    .reduce((sum, lot) => sum + lot.remaining, 0);
  if (expired <= 0) return null;
  return {
    id: input.id,
    customerId: input.customerId,
    type: "EXPIRE",
    points: -expired,
    orderId: null,
    reason: "Points expiry sweep",
    expiresAt: null,
    createdAt: input.nowIso,
  };
}

/** Manual adjustment (admin). Reason is mandatory — enforced by the schema. */
export function buildAdjustEntry(input: {
  id: string;
  customerId: string;
  points: number;
  reason: string;
  entries: readonly PointsLedgerEntry[];
  nowIso: string;
}): RedeemResult {
  if (input.points < 0) {
    const balance = availableBalance(input.entries, input.nowIso);
    if (-input.points > balance) {
      return { ok: false, code: "INSUFFICIENT_POINTS", message: `Negative adjustment exceeds available balance ${balance}.` };
    }
  }
  return {
    ok: true,
    entry: {
      id: input.id,
      customerId: input.customerId,
      type: "ADJUST",
      points: input.points,
      orderId: null,
      reason: input.reason,
      expiresAt: null,
      createdAt: input.nowIso,
    },
  };
}

// ---------------------------------------------------------------------------
// Checkout redemption — an INPUT SHAPE for the pricing pipeline.
// The pipeline order is: subtotal -> item discounts -> coupon/campaign ->
// shipping -> COD fee -> tax -> total. A loyalty redemption is an item-
// discount-stage input: checkout converts chosen points through this
// function and passes `discountPoisha` in as a discount line. This module
// does NOT edit checkout; it only defines the contract.
// ---------------------------------------------------------------------------

export interface LoyaltyDiscountInput {
  pointsUsed: number;
  discountPoisha: number;
  cappedBy: "BALANCE" | "SUBTOTAL_CAP" | null;
}

export function pointsToDiscountPoisha(input: {
  requestedPoints: number;
  availablePoints: number;
  subtotalPoisha: number;
  config?: LoyaltyConfig;
  /** Phase 1: programme config (min/max/stacking-aware quote). A
   *  below-minimum or stacking-blocked request discounts 0 rather
   *  than silently shrinking — checkout surfaces the quote code via
   *  quoteRedemption() when it needs the reason. */
  programmeConfig?: ProgrammeConfig;
  couponDiscountPoisha?: number;
}): LoyaltyDiscountInput {
  if (input.programmeConfig) {
    const requested = Math.max(0, Math.floor(input.requestedPoints));
    if (requested === 0) return { pointsUsed: 0, discountPoisha: 0, cappedBy: null };
    const quote = quoteRedemption({
      requestedPoints: requested,
      availablePoints: input.availablePoints,
      merchandiseSubtotalPoisha: input.subtotalPoisha,
      couponDiscountPoisha: input.couponDiscountPoisha,
      config: input.programmeConfig,
    });
    if (quote.ok) return { pointsUsed: quote.pointsUsed, discountPoisha: quote.discountPoisha, cappedBy: null };
    // Cap-style failures shrink to the max (legacy UX); hard failures
    // (below minimum, stacking) discount nothing.
    if (quote.code === "EXCEEDS_CAP" || quote.code === "INSUFFICIENT_BALANCE") {
      const pointsUsed = quote.maxPoints >= input.programmeConfig.loyalty.minRedeemPoints
        ? quote.maxPoints : 0;
      return {
        pointsUsed,
        discountPoisha: pointsUsed * input.programmeConfig.loyalty.redeemPoishaPerPoint,
        cappedBy: quote.cappedBy,
      };
    }
    return { pointsUsed: 0, discountPoisha: 0, cappedBy: null };
  }
  const config = input.config ?? DEFAULT_LOYALTY_CONFIG;
  const requested = Math.max(0, Math.floor(input.requestedPoints));
  let pointsUsed = Math.min(requested, Math.max(0, input.availablePoints));
  let cappedBy: LoyaltyDiscountInput["cappedBy"] = pointsUsed < requested ? "BALANCE" : null;
  const capPoisha = Math.floor((input.subtotalPoisha * config.maxRedeemBpsOfSubtotal) / 10_000);
  const maxPointsByCap = Math.floor(capPoisha / config.redeemPoishaPerPoint);
  if (pointsUsed > maxPointsByCap) {
    pointsUsed = maxPointsByCap;
    cappedBy = "SUBTOTAL_CAP";
  }
  return { pointsUsed, discountPoisha: pointsUsed * config.redeemPoishaPerPoint, cappedBy };
}
