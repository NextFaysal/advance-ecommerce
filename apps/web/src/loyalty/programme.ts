/**
 * Loyalty / referral / affiliate — Phase 1 money core (pure).
 *
 * Everything in this module is PURE and client-safe: no Prisma, no
 * feature-flag reads, no settings reads. The DB half (flag checks,
 * exactly-once writes, transactions) lives in ./money-db.ts and
 * ./db-store.ts; the settings half is the foundation resolver
 * (src/lib/programme-config.ts, getProgrammeConfig) whose result the
 * coordinator passes in — normalizeProgrammeConfig() below accepts
 * that resolver's shape, a flat shape, an order-time config snapshot,
 * or nothing (sane defaults), so callers never depend on exact
 * property nesting.
 *
 * MONEY RULES (the economics this module enforces):
 *  - Money is integer poisha, rates are basis points, points integer.
 *  - Earn / commission / referral-minimum bases are MERCHANDISE ONLY:
 *    subtotal − merchandise discounts (item/coupon/points). Shipping,
 *    COD fee and tax never earn and never pay commission.
 *  - Earn: points = floor(base × earnBps/10000 / redeemPoishaPerPoint).
 *    Defaults (foundation): earnBps=100, redeemPoishaPerPoint=50 ⇒
 *    a ৳1,000 merchandise base earns 20 pts worth ৳10 = 1% back.
 *    (The pre-Phase-1 legacy earn — 1 pt per ৳1 — was a 50% rebate
 *    at that redeem value; it is gone from the earn path.)
 *  - Redemption is capped by balance, by maxRedeemBps of the
 *    merchandise subtotal, and floored by minRedeemPoints.
 *  - Partial returns claw back by CUMULATIVE TARGET, never by
 *    incremental fraction: target = value(kept merchandise), delta =
 *    already-clawed → target. Replays and out-of-order return events
 *    therefore converge and can never double-claw.
 *  - Every money write carries a deterministic sourceKey (below);
 *    the DB layer treats sourceKey (unique) + deterministic row id as
 *    the exactly-once backstop.
 */

// ---------------------------------------------------------------------------
// Programme configuration (local contract for the foundation resolver)
// ---------------------------------------------------------------------------

export type CreditBasis = "DELIVERED" | "COLLECTED";

/**
 * How loyalty points, coupons and affiliate attribution may combine
 * on one order. Economics are safe under STACK_ALL because every
 * base is computed AFTER merchandise discounts; the stricter policies
 * exist for merchants who do not want the liabilities to compound.
 */
export type StackingPolicy =
  | "STACK_ALL"
  | "POINTS_OR_COUPON"
  | "AFFILIATE_OR_COUPON"
  | "NO_STACK";

/** Foundation channel stacking (programme.stacking_policy): which
 *  commission channel wins when reseller + affiliate both attribute. */
export type ChannelStackingPolicy = "RESELLER_WINS" | "AFFILIATE_WINS" | "STACK";

export interface ProgrammeConfig {
  loyalty: {
    /** Earn rate: bps of merchandise base returned as point value. */
    earnBps: number;
    /** Redemption value of 1 point, poisha. */
    redeemPoishaPerPoint: number;
    /** Max share of merchandise subtotal payable with points (bps). */
    maxRedeemBps: number;
    /** Smallest redemption allowed, points (0 = no minimum). */
    minRedeemPoints: number;
    /** Days from availability until earned/reward points expire. */
    expiryDays: number;
    /** Days earned points are held before they can be spent. */
    holdDays: number;
  };
  referral: {
    referrerRewardPoints: number;
    refereeRewardPoints: number;
    /** Minimum merchandise base (poisha) of the qualifying order. */
    minOrderPoisha: number;
    /** Max rewarded referrals per referrer per Dhaka calendar month
     *  (0 = unlimited). */
    monthlyCap: number;
    /** Days rewards are held (availableAt / holdUntil) after qualify. */
    holdDays: number;
    /** Attribution window for a captured referral code, days. */
    windowDays: number;
    /** Velocity guard: max new bindings per referrer per rolling
     *  24h / 30d (0 = unlimited). */
    maxBindingsPerDay: number;
    maxBindingsPerMonth: number;
  };
  affiliate: {
    /** Fallback commission when a partner has no own rate (bps). */
    defaultCommissionBps: number;
    /** Click attribution window, days (server-validated). */
    windowDays: number;
    /** Days after credit-basis satisfaction before PAYABLE. */
    returnWindowDays: number;
    /** Minimum payable balance for a payout request, poisha. */
    minPayoutPoisha: number;
    /** Same partner+visitor clicks inside this window dedupe. */
    clickDedupeMinutes: number;
  };
  creditBasis: CreditBasis;
  stackingPolicy: StackingPolicy;
  channelStackingPolicy: ChannelStackingPolicy;
}

export const DEFAULT_PROGRAMME_CONFIG: ProgrammeConfig = {
  loyalty: {
    earnBps: 100, // 1% of merchandise base earned back (foundation default)
    redeemPoishaPerPoint: 50, // 1 pt = 50 poisha (foundation default)
    maxRedeemBps: 2000, // points pay at most 20% of merchandise
    minRedeemPoints: 20,
    expiryDays: 365,
    holdDays: 0,
  },
  referral: {
    referrerRewardPoints: 100, // ৳100 at default redeem value
    refereeRewardPoints: 50,
    minOrderPoisha: 50_000, // ৳500 merchandise
    monthlyCap: 20,
    holdDays: 7,
    windowDays: 30,
    maxBindingsPerDay: 20,
    maxBindingsPerMonth: 100,
  },
  affiliate: {
    defaultCommissionBps: 500, // 5%
    windowDays: 30,
    returnWindowDays: 7,
    minPayoutPoisha: 50_000, // ৳500
    clickDedupeMinutes: 30,
  },
  creditBasis: "COLLECTED", // foundation default: credit on collected money
  stackingPolicy: "STACK_ALL",
  channelStackingPolicy: "RESELLER_WINS", // foundation default
};

function num(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function pick(obj: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const k of keys) if (obj[k] !== undefined) return obj[k];
  return undefined;
}

/**
 * Normalize ANY plausible config shape into ProgrammeConfig:
 *  - the nested shape above (foundation resolver / order snapshot),
 *  - a flat shape ({ earnBps, redeemPoishaPerPoint, … }),
 *  - legacy LoyaltyConfig field names where they map unambiguously,
 *  - null/undefined/garbage ⇒ defaults.
 * Every number is clamped to a sane range so a misconfigured setting
 * can never create unbounded liability (earn ≤ 50%, commission
 * ≤ 50%, redeem cap ≤ 100%, …).
 */
export function normalizeProgrammeConfig(raw: unknown): ProgrammeConfig {
  const d = DEFAULT_PROGRAMME_CONFIG;
  if (!raw || typeof raw !== "object") return structuredCloneConfig(d);
  const root = raw as Record<string, unknown>;
  const section = (name: string): Record<string, unknown> => {
    const v = root[name];
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  };
  const loyalty = { ...root, ...section("loyalty") };
  const referral = { ...root, ...section("referral") };
  const affiliate = { ...root, ...section("affiliate") };

  const creditRaw = String(
    pick(root, ["creditBasis", "credit_basis"]) ?? loyalty["creditBasis"] ?? "",
  ).toUpperCase();
  const stackRaw = String(pick(root, ["stackingPolicy", "stacking_policy"]) ?? "").toUpperCase();
  const stacking: StackingPolicy =
    stackRaw === "POINTS_OR_COUPON" || stackRaw === "AFFILIATE_OR_COUPON" || stackRaw === "NO_STACK"
      ? stackRaw
      : "STACK_ALL";
  const channelRaw = String(
    pick(root, ["channelStackingPolicy"]) ??
      (["RESELLER_WINS", "AFFILIATE_WINS", "STACK"].includes(stackRaw) ? stackRaw : ""),
  ).toUpperCase();
  const channelStacking: ChannelStackingPolicy =
    channelRaw === "AFFILIATE_WINS" || channelRaw === "STACK" ? channelRaw : "RESELLER_WINS";

  return {
    loyalty: {
      earnBps: num(pick(loyalty, ["earnBps", "earn_bps"]), d.loyalty.earnBps, 0, 5000),
      redeemPoishaPerPoint: num(
        pick(loyalty, ["redeemPoishaPerPoint", "redeem_poisha_per_point"]),
        d.loyalty.redeemPoishaPerPoint, 1, 100_000,
      ),
      maxRedeemBps: num(
        pick(loyalty, ["maxRedeemBps", "maxRedeemBpsOfSubtotal", "max_redeem_bps"]),
        d.loyalty.maxRedeemBps, 0, 10_000,
      ),
      minRedeemPoints: num(pick(loyalty, ["minRedeemPoints", "min_redeem_points"]), d.loyalty.minRedeemPoints, 0, 1_000_000),
      expiryDays: num(pick(loyalty, ["expiryDays", "pointsExpiryDays", "expiry_days"]), d.loyalty.expiryDays, 0, 3650),
      holdDays: num(pick(loyalty, ["holdDays", "earnHoldDays"]), d.loyalty.holdDays, 0, 365),
    },
    referral: {
      referrerRewardPoints: num(
        pick(referral, ["referrerRewardPoints", "referrerPoints", "referralReferrerRewardPoints"]),
        d.referral.referrerRewardPoints, 0, 1_000_000,
      ),
      refereeRewardPoints: num(
        pick(referral, ["refereeRewardPoints", "refereePoints", "referralRefereeRewardPoints"]),
        d.referral.refereeRewardPoints, 0, 1_000_000,
      ),
      minOrderPoisha: num(
        pick(referral, ["minOrderPoisha", "referralMinOrderPoisha", "min_order_poisha"]),
        d.referral.minOrderPoisha, 0, 100_000_000,
      ),
      monthlyCap: num(
        pick(referral, ["monthlyCap", "referralMonthlyCap", "monthly_cap"]),
        d.referral.monthlyCap, 0, 100_000,
      ),
      holdDays: num(pick(referral, ["holdDays", "referralHoldDays"]), d.referral.holdDays, 0, 365),
      windowDays: num(
        pick(referral, ["windowDays", "referralWindowDays", "referralCookieWindowDays"]),
        d.referral.windowDays, 0, 365,
      ),
      maxBindingsPerDay: num(pick(referral, ["maxBindingsPerDay"]), d.referral.maxBindingsPerDay, 0, 100_000),
      maxBindingsPerMonth: num(pick(referral, ["maxBindingsPerMonth"]), d.referral.maxBindingsPerMonth, 0, 100_000),
    },
    affiliate: {
      defaultCommissionBps: num(
        pick(affiliate, ["defaultBps", "defaultCommissionBps", "affiliateDefaultCommissionBps", "commissionBps"]),
        d.affiliate.defaultCommissionBps, 0, 5000,
      ),
      windowDays: num(
        pick(affiliate, ["windowDays", "affiliateWindowDays", "affiliateCookieWindowDays"]),
        d.affiliate.windowDays, 0, 365,
      ),
      returnWindowDays: num(
        pick(affiliate, ["returnWindowDays", "affiliateReturnWindowDays"]),
        d.affiliate.returnWindowDays, 0, 365,
      ),
      minPayoutPoisha: num(
        pick(affiliate, ["minPayoutPoisha", "affiliateMinPayoutPoisha"]),
        d.affiliate.minPayoutPoisha, 0, 100_000_000,
      ),
      clickDedupeMinutes: num(pick(affiliate, ["clickDedupeMinutes"]), d.affiliate.clickDedupeMinutes, 0, 10_080),
    },
    creditBasis: creditRaw === "DELIVERED" ? "DELIVERED" : "COLLECTED",
    stackingPolicy: stacking,
    channelStackingPolicy: channelStacking,
  };
}

function structuredCloneConfig(c: ProgrammeConfig): ProgrammeConfig {
  return JSON.parse(JSON.stringify(c)) as ProgrammeConfig;
}

/** Order-time snapshot: the exact config an order was priced under,
 *  stored on the order so later setting changes never reprice it. */
export function programmeConfigSnapshot(config: ProgrammeConfig): Record<string, unknown> {
  return { ...(structuredCloneConfig(config) as unknown as Record<string, unknown>), v: 1 };
}

// ---------------------------------------------------------------------------
// Deterministic source keys (exactly-once)
// ---------------------------------------------------------------------------

export const sourceKeys = {
  earn: (orderId: string) => `loyalty:earn:order:${orderId}`,
  redeem: (orderId: string) => `loyalty:redeem:order:${orderId}`,
  earnClawback: (orderId: string, cumulativeReturnedPoisha: number) =>
    `loyalty:earn-clawback:order:${orderId}:cum:${Math.max(0, Math.floor(cumulativeReturnedPoisha))}`,
  redeemRestore: (orderId: string, cumulativeReturnedPoisha: number) =>
    `loyalty:redeem-restore:order:${orderId}:cum:${Math.max(0, Math.floor(cumulativeReturnedPoisha))}`,
  referralReward: (referralId: string, side: "referrer" | "referee") =>
    `referral:reward:${referralId}:${side}`,
  referralClawback: (referralId: string, side: "referrer" | "referee", cumulativeReturnedPoisha: number) =>
    `referral:clawback:${referralId}:${side}:cum:${Math.max(0, Math.floor(cumulativeReturnedPoisha))}`,
  commission: (orderId: string) => `affiliate:commission:order:${orderId}`,
  commissionAdjustment: (orderId: string, cumulativeReturnedPoisha: number) =>
    `affiliate:commission-adjustment:order:${orderId}:cum:${Math.max(0, Math.floor(cumulativeReturnedPoisha))}`,
  adminAdjust: (idempotencyKey: string) => `loyalty:admin-adjust:${idempotencyKey}`,
  expirySweep: (customerId: string, dayIso: string) =>
    `loyalty:expiry-sweep:${customerId}:${dayIso.slice(0, 10)}`,
} as const;

/** Legacy deterministic row ids — kept so existing reversal hooks
 *  (which address entries by these ids / by orderId) keep working. */
export const legacyEntryIds = {
  earn: (orderId: string) => `pts_earn_${orderId}`,
  redeem: (orderId: string) => `pts_redeem_${orderId}`,
  referralReward: (referralId: string, side: "referrer" | "referee") =>
    `pts_ref_${referralId}_${side}`,
  commission: (orderId: string, partnerId: string) => `com_${orderId}_${partnerId}`,
} as const;

// ---------------------------------------------------------------------------
// Merchandise base + coupon allocation
// ---------------------------------------------------------------------------

export interface MerchandiseBaseInput {
  subtotalPoisha: number;
  /** All merchandise discounts already aggregated on the order
   *  (item discounts + coupon). Pass the split fields below INSTEAD
   *  when they are not included in discountPoisha — never both for
   *  the same discount (double-subtraction shrinks the base). */
  discountPoisha?: number;
  couponDiscountPoisha?: number;
  /** Points discount: merchandise paid with points earns nothing and
   *  pays no commission (no cash revenue behind it). */
  loyaltyDiscountPoisha?: number;
  // Deliberately NOT inputs: shippingPoisha, codFeePoisha, taxPoisha
  // (never merchandise), giftCardPoisha (a payment method — the
  // merchant holds the cash, so gift-card-paid merchandise earns).
}

/** Merchandise-only base for earn / commission / referral minimum. */
export function merchandiseBasePoisha(input: MerchandiseBaseInput): number {
  const base =
    Math.floor(input.subtotalPoisha) -
    Math.floor(input.discountPoisha ?? 0) -
    Math.floor(input.couponDiscountPoisha ?? 0) -
    Math.floor(input.loyaltyDiscountPoisha ?? 0);
  return Math.max(0, base);
}

export interface DiscountLine {
  id: string;
  amountPoisha: number;
}

/**
 * Allocate a merchandise discount (coupon / points) across lines
 * pro-rata by line amount, largest-remainder rounding: allocations
 * sum EXACTLY to min(discount, Σ lines) and never exceed a line.
 * Used for per-line earn/commission bases and partial-return
 * proration (a returned line only claws back its net-of-discount
 * value).
 */
export function allocateDiscountAcrossLines(
  lines: readonly DiscountLine[],
  discountPoisha: number,
): Map<string, number> {
  const result = new Map<string, number>();
  const total = lines.reduce((s, l) => s + Math.max(0, Math.floor(l.amountPoisha)), 0);
  const discount = Math.min(Math.max(0, Math.floor(discountPoisha)), total);
  if (total <= 0 || discount <= 0) {
    for (const l of lines) result.set(l.id, 0);
    return result;
  }
  const shares = lines.map((l) => {
    const amount = Math.max(0, Math.floor(l.amountPoisha));
    const exact = (discount * amount) / total;
    return { id: l.id, amount, floor: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  let allocated = shares.reduce((s, x) => s + x.floor, 0);
  // Largest remainder first; ties broken by larger line, then id —
  // fully deterministic for identical inputs.
  const order = [...shares].sort(
    (a, b) => b.remainder - a.remainder || b.amount - a.amount || a.id.localeCompare(b.id),
  );
  for (const share of order) {
    if (allocated >= discount) break;
    if (share.floor < share.amount) {
      share.floor += 1;
      allocated += 1;
    }
  }
  for (const share of shares) result.set(share.id, share.floor);
  return result;
}

/** Net (post-discount) merchandise value of returned lines — the
 *  cumulativeReturnedPoisha input every clawback function expects. */
export function returnedMerchandisePoisha(input: {
  lines: readonly DiscountLine[];
  returnedLineIds: readonly string[];
  discountPoisha: number;
}): number {
  const allocation = allocateDiscountAcrossLines(input.lines, input.discountPoisha);
  const returned = new Set(input.returnedLineIds);
  let sum = 0;
  for (const line of input.lines) {
    if (!returned.has(line.id)) continue;
    sum += Math.max(0, Math.floor(line.amountPoisha) - (allocation.get(line.id) ?? 0));
  }
  return sum;
}

// ---------------------------------------------------------------------------
// Earn + redeem economics
// ---------------------------------------------------------------------------

/** Points earned on a merchandise base. ~1% back at defaults. */
export function earnPointsForBase(basePoisha: number, config: ProgrammeConfig): number {
  if (basePoisha <= 0 || config.loyalty.earnBps <= 0) return 0;
  return Math.floor(
    (Math.floor(basePoisha) * config.loyalty.earnBps) /
      10_000 /
      config.loyalty.redeemPoishaPerPoint,
  );
}

export type RedeemQuoteCode =
  | "OK"
  | "INVALID_POINTS"
  | "BELOW_MINIMUM"
  | "INSUFFICIENT_BALANCE"
  | "EXCEEDS_CAP"
  | "STACKING_BLOCKED"
  | "PROGRAMME_DISABLED";

export interface RedeemQuote {
  ok: boolean;
  code: RedeemQuoteCode;
  /** Points that would actually be spent (0 when not ok). */
  pointsUsed: number;
  discountPoisha: number;
  /** Largest redemption this order+balance allows, points. */
  maxPoints: number;
  cappedBy: "BALANCE" | "SUBTOTAL_CAP" | null;
  message: string;
}

/**
 * Quote/validate a redemption against balance, merchandise subtotal,
 * min/max rules and the stacking policy. Pure — the DB layer
 * re-checks balance inside the write transaction (this quote is for
 * checkout display + pre-validation, never the money guard alone).
 */
export function quoteRedemption(input: {
  requestedPoints: number;
  availablePoints: number;
  merchandiseSubtotalPoisha: number;
  couponDiscountPoisha?: number;
  config: ProgrammeConfig;
}): RedeemQuote {
  const cfg = input.config.loyalty;
  const capPoisha = Math.floor((Math.max(0, input.merchandiseSubtotalPoisha) * cfg.maxRedeemBps) / 10_000);
  const maxByCap = Math.floor(capPoisha / cfg.redeemPoishaPerPoint);
  const maxPoints = Math.max(0, Math.min(Math.floor(input.availablePoints), maxByCap));
  const fail = (code: RedeemQuoteCode, message: string): RedeemQuote => ({
    ok: false, code, pointsUsed: 0, discountPoisha: 0, maxPoints,
    cappedBy: maxByCap < input.availablePoints ? "SUBTOTAL_CAP" : "BALANCE",
    message,
  });
  if (!Number.isInteger(input.requestedPoints) || input.requestedPoints <= 0) {
    return fail("INVALID_POINTS", "Points to redeem must be a positive integer.");
  }
  if (
    (input.config.stackingPolicy === "POINTS_OR_COUPON" || input.config.stackingPolicy === "NO_STACK") &&
    (input.couponDiscountPoisha ?? 0) > 0
  ) {
    return fail("STACKING_BLOCKED", "Points cannot be combined with a coupon on this store.");
  }
  if (input.requestedPoints < cfg.minRedeemPoints) {
    return fail("BELOW_MINIMUM", `Minimum redemption is ${cfg.minRedeemPoints} points.`);
  }
  if (input.requestedPoints > input.availablePoints) {
    return fail("INSUFFICIENT_BALANCE", "Requested points exceed the available balance.");
  }
  if (input.requestedPoints > maxByCap) {
    return fail("EXCEEDS_CAP", "Requested points exceed the per-order redemption cap.");
  }
  return {
    ok: true,
    code: "OK",
    pointsUsed: input.requestedPoints,
    discountPoisha: input.requestedPoints * cfg.redeemPoishaPerPoint,
    maxPoints,
    cappedBy: null,
    message: "ok",
  };
}

/** Largest usable redemption (for "use max" UI), respecting minimum. */
export function maxRedeemablePoints(input: {
  availablePoints: number;
  merchandiseSubtotalPoisha: number;
  config: ProgrammeConfig;
}): number {
  const quote = quoteRedemption({
    requestedPoints: Number.MAX_SAFE_INTEGER,
    availablePoints: input.availablePoints,
    merchandiseSubtotalPoisha: input.merchandiseSubtotalPoisha,
    config: input.config,
  });
  return quote.maxPoints >= input.config.loyalty.minRedeemPoints ? quote.maxPoints : 0;
}

// ---------------------------------------------------------------------------
// Credit basis (when liability is recognised)
// ---------------------------------------------------------------------------

export interface CreditBasisInput {
  basis: CreditBasis;
  orderStatus: string;
  paymentStatus?: string | null;
  totalPoisha: number;
  /** Cash actually collected (payments + COD remittance), poisha. */
  collectedPoisha?: number;
  /** Portion of the total paid with points — never collected as cash,
   *  so it is excluded from the COLLECTED requirement. */
  loyaltyDiscountPoisha?: number;
}

const DELIVERED_STATUSES = new Set(["DELIVERED", "COMPLETED"]);

/** Cash that must be in hand before COLLECTED-basis credit fires. */
export function creditBasisRequiredPoisha(input: {
  totalPoisha: number;
  loyaltyDiscountPoisha?: number;
}): number {
  return Math.max(0, Math.floor(input.totalPoisha) - Math.floor(input.loyaltyDiscountPoisha ?? 0));
}

/**
 * Is this order eligible for earn/referral/commission credit?
 *  - DELIVERED: order reached DELIVERED (payment state irrelevant —
 *    COD cash may still be with the courier).
 *  - COLLECTED: order DELIVERED *and* collected cash ≥ total −
 *    points discount (or paymentStatus PAID, which is the same fact
 *    recorded by the payment funnel). A partially-collected COD order
 *    earns nothing until the balance lands; hooks re-run this on
 *    payment/remittance events.
 * Cancelled/returned/refunded orders never satisfy either basis.
 */
export function isCreditBasisSatisfied(input: CreditBasisInput): boolean {
  if (!DELIVERED_STATUSES.has(input.orderStatus)) return false;
  if (input.basis === "DELIVERED") return true;
  if (input.paymentStatus === "PAID") return true;
  return (input.collectedPoisha ?? 0) >= creditBasisRequiredPoisha(input);
}

// ---------------------------------------------------------------------------
// Clawback / restoration targets (partial returns)
// ---------------------------------------------------------------------------

function clampCumulative(cumulativeReturnedPoisha: number, originalBasePoisha: number): number {
  return Math.min(
    Math.max(0, Math.floor(cumulativeReturnedPoisha)),
    Math.max(0, Math.floor(originalBasePoisha)),
  );
}

/**
 * Earned-points clawback target for a cumulative returned
 * merchandise amount: the customer keeps exactly the points the KEPT
 * merchandise would have earned. Delta vs already-clawed is what a
 * new return event debits; replaying the same cumulative amount
 * yields delta 0.
 */
export function earnClawbackTarget(input: {
  originalBasePoisha: number;
  cumulativeReturnedPoisha: number;
  config: ProgrammeConfig;
}): { originalPoints: number; keptPoints: number; clawbackPoints: number } {
  const returned = clampCumulative(input.cumulativeReturnedPoisha, input.originalBasePoisha);
  const originalPoints = earnPointsForBase(input.originalBasePoisha, input.config);
  const keptPoints = earnPointsForBase(input.originalBasePoisha - returned, input.config);
  return { originalPoints, keptPoints, clawbackPoints: Math.max(0, originalPoints - keptPoints) };
}

/**
 * Redeemed-points restoration target: proportional to the returned
 * merchandise fraction, full restoration on a full return. Floor
 * rounding keeps the store whole on partials; the final (full)
 * return always restores the remainder exactly.
 */
export function redeemRestoreTarget(input: {
  redeemedPoints: number;
  originalBasePoisha: number;
  cumulativeReturnedPoisha: number;
}): number {
  const redeemed = Math.max(0, Math.floor(input.redeemedPoints));
  if (redeemed === 0 || input.originalBasePoisha <= 0) return 0;
  const returned = clampCumulative(input.cumulativeReturnedPoisha, input.originalBasePoisha);
  if (returned >= input.originalBasePoisha) return redeemed;
  return Math.floor((redeemed * returned) / input.originalBasePoisha);
}

/**
 * Referral reward clawback target. The reward was for a qualifying
 * order; if returns drag the kept merchandise below the qualifying
 * minimum, the WHOLE reward is clawed back (the order no longer
 * qualifies). Above the minimum, no partial clawback — the reward is
 * a fixed acquisition bounty, not a percentage.
 */
export function referralClawbackTarget(input: {
  rewardPoints: number;
  originalBasePoisha: number;
  cumulativeReturnedPoisha: number;
  config: ProgrammeConfig;
}): number {
  const returned = clampCumulative(input.cumulativeReturnedPoisha, input.originalBasePoisha);
  const kept = input.originalBasePoisha - returned;
  return kept < input.config.referral.minOrderPoisha
    ? Math.max(0, Math.floor(input.rewardPoints))
    : 0;
}

/** Affiliate commission on a merchandise base at a snapshot rate. */
export function commissionForBase(basePoisha: number, commissionBps: number): number {
  if (basePoisha <= 0 || commissionBps <= 0) return 0;
  return Math.floor((Math.floor(basePoisha) * Math.floor(commissionBps)) / 10_000);
}

/** Commission clawback/adjustment target for cumulative returns:
 *  partner keeps commission on kept merchandise at the ORDER-TIME
 *  snapshot rate. */
export function commissionAdjustmentTarget(input: {
  originalBasePoisha: number;
  cumulativeReturnedPoisha: number;
  commissionBps: number;
}): { originalPoisha: number; keptPoisha: number; clawbackPoisha: number } {
  const returned = clampCumulative(input.cumulativeReturnedPoisha, input.originalBasePoisha);
  const originalPoisha = commissionForBase(input.originalBasePoisha, input.commissionBps);
  const keptPoisha = commissionForBase(input.originalBasePoisha - returned, input.commissionBps);
  return { originalPoisha, keptPoisha, clawbackPoisha: Math.max(0, originalPoisha - keptPoisha) };
}

// ---------------------------------------------------------------------------
// Referral qualification verdict (pure)
// ---------------------------------------------------------------------------

export type ReferralQualificationCode =
  | "QUALIFIES"
  | "NOT_PENDING"
  | "SELF_REFERRAL"
  | "OLD_CUSTOMER"
  | "NOT_FIRST_QUALIFYING"
  | "BELOW_MINIMUM"
  | "MONTHLY_CAP"
  | "CREDIT_BASIS_NOT_MET";

export interface ReferralQualificationInput {
  referralStatus: string;
  referrerCustomerId: string;
  refereeCustomerId: string;
  /** Referee already had a delivered order BEFORE the referral was
   *  bound — an existing customer cannot be "acquired". */
  refereeHadDeliveredOrderBeforeBinding: boolean;
  /** A previous order already qualified (delivered, ≥ minimum, after
   *  binding) — reward belongs to that order, not this one. Prior
   *  CANCELLED/RETURNED/below-minimum orders do NOT set this: the
   *  first QUALIFYING delivered order wins, so a cancelled first
   *  order no longer kills the referral. */
  hasPriorQualifyingDeliveredOrder: boolean;
  merchandiseBasePoisha: number;
  /** Rewards already granted to this referrer in the current Dhaka
   *  calendar month. */
  referrerRewardsThisMonth: number;
  creditBasisSatisfied: boolean;
  config: ProgrammeConfig;
}

export function referralQualificationVerdict(
  input: ReferralQualificationInput,
): { qualifies: boolean; code: ReferralQualificationCode } {
  const cfg = input.config.referral;
  if (input.referrerCustomerId === input.refereeCustomerId) {
    return { qualifies: false, code: "SELF_REFERRAL" };
  }
  if (input.referralStatus !== "PENDING") return { qualifies: false, code: "NOT_PENDING" };
  if (input.refereeHadDeliveredOrderBeforeBinding) {
    return { qualifies: false, code: "OLD_CUSTOMER" };
  }
  if (!input.creditBasisSatisfied) return { qualifies: false, code: "CREDIT_BASIS_NOT_MET" };
  if (input.merchandiseBasePoisha < cfg.minOrderPoisha) {
    return { qualifies: false, code: "BELOW_MINIMUM" };
  }
  if (input.hasPriorQualifyingDeliveredOrder) {
    return { qualifies: false, code: "NOT_FIRST_QUALIFYING" };
  }
  if (cfg.monthlyCap > 0 && input.referrerRewardsThisMonth >= cfg.monthlyCap) {
    return { qualifies: false, code: "MONTHLY_CAP" };
  }
  return { qualifies: true, code: "QUALIFIES" };
}

/** Velocity guard for new bindings (pure; DB layer supplies counts). */
export function referralBindingVelocityVerdict(input: {
  bindingsLast24h: number;
  bindingsLast30d: number;
  config: ProgrammeConfig;
}): { ok: boolean; code: "OK" | "VELOCITY_DAY" | "VELOCITY_MONTH" } {
  const cfg = input.config.referral;
  if (cfg.maxBindingsPerDay > 0 && input.bindingsLast24h >= cfg.maxBindingsPerDay) {
    return { ok: false, code: "VELOCITY_DAY" };
  }
  if (cfg.maxBindingsPerMonth > 0 && input.bindingsLast30d >= cfg.maxBindingsPerMonth) {
    return { ok: false, code: "VELOCITY_MONTH" };
  }
  return { ok: true, code: "OK" };
}

/** Start/end instants of the Asia/Dhaka calendar month containing
 *  `now` (Dhaka is UTC+6 year-round, no DST). */
export function dhakaMonthRange(now: Date): { start: Date; end: Date } {
  const shifted = new Date(now.getTime() + 6 * 3_600_000);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  return {
    start: new Date(Date.UTC(y, m, 1) - 6 * 3_600_000),
    end: new Date(Date.UTC(y, m + 1, 1) - 6 * 3_600_000),
  };
}

// ---------------------------------------------------------------------------
// Affiliate attribution / self-purchase / coupon attribution (pure)
// ---------------------------------------------------------------------------

/** Server-side click-window validation: a click attributes an order
 *  only inside the configured window, judged on SERVER timestamps
 *  (click recordedAt vs order createdAt), never client clocks. */
export function isClickAttributionValid(input: {
  clickRecordedAt: Date | string;
  orderAt: Date | string;
  config: ProgrammeConfig;
}): boolean {
  const click = new Date(input.clickRecordedAt).getTime();
  const order = new Date(input.orderAt).getTime();
  if (!Number.isFinite(click) || !Number.isFinite(order)) return false;
  if (order < click) return false;
  return order - click <= input.config.affiliate.windowDays * 86_400_000;
}

/** A partner never earns on their own purchase: same customer id, or
 *  same normalized phone, is a self-purchase. */
export function isAffiliateSelfPurchase(input: {
  partnerCustomerId?: string | null;
  partnerPhone?: string | null;
  buyerCustomerId?: string | null;
  buyerPhone?: string | null;
}): boolean {
  if (input.partnerCustomerId && input.buyerCustomerId &&
      input.partnerCustomerId === input.buyerCustomerId) return true;
  const norm = (p?: string | null) => (p ?? "").replace(/\D/g, "").replace(/^880/, "0");
  const partnerPhone = norm(input.partnerPhone);
  const buyerPhone = norm(input.buyerPhone);
  return partnerPhone.length >= 11 && partnerPhone === buyerPhone;
}

export type AttributionSource = "CLICK" | "COUPON" | "CODE";

/**
 * Coupon-code attribution: a partner-owned coupon attributes the
 * order to that partner (last-touch: an explicit coupon beats a
 * stored click) unless the stacking policy forbids affiliate+coupon.
 * Returns the winning source or null.
 */
export function resolveAttributionSource(input: {
  hasValidClick: boolean;
  hasPartnerCoupon: boolean;
  config: ProgrammeConfig;
}): AttributionSource | null {
  const policy = input.config.stackingPolicy;
  if (input.hasPartnerCoupon && policy !== "AFFILIATE_OR_COUPON" && policy !== "NO_STACK") {
    return "COUPON";
  }
  if (input.hasValidClick) return "CLICK";
  return null;
}

/** Commission lifecycle guard: PENDING → PAYABLE → PAID, any unpaid
 *  state → VOID. PAID/VOID are terminal (paid money is corrected by
 *  a negative adjustment row, never by rewriting the paid row). */
export function canTransitionCommission(from: string, to: string): boolean {
  const allowed: Record<string, readonly string[]> = {
    PENDING: ["PAYABLE", "VOID"],
    PAYABLE: ["PAID", "VOID"],
    PAID: [],
    VOID: [],
  };
  return (allowed[from] ?? []).includes(to);
}

/** Payout eligibility: payable balance must reach the configured
 *  minimum (negative adjustment rows reduce the payable balance). */
export function payoutEligibility(input: {
  payablePoisha: number;
  config: ProgrammeConfig;
}): { eligible: boolean; shortfallPoisha: number } {
  const min = input.config.affiliate.minPayoutPoisha;
  return {
    eligible: input.payablePoisha >= min && input.payablePoisha > 0,
    shortfallPoisha: Math.max(0, min - input.payablePoisha),
  };
}

export function addDaysIso(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * 86_400_000).toISOString();
}

/** Which commission channel may be paid for an order attributed to
 *  both reseller and affiliate (foundation stacking policy). The
 *  order-create seam records the winner in Order.commissionChannel;
 *  commission functions refuse the losing channel. */
export function commissionChannelWinner(input: {
  hasReseller: boolean;
  hasAffiliate: boolean;
  config: ProgrammeConfig;
}): "RESELLER" | "AFFILIATE" | "BOTH" | null {
  if (input.hasReseller && input.hasAffiliate) {
    switch (input.config.channelStackingPolicy) {
      case "RESELLER_WINS": return "RESELLER";
      case "AFFILIATE_WINS": return "AFFILIATE";
      case "STACK": return "BOTH";
    }
  }
  if (input.hasReseller) return "RESELLER";
  if (input.hasAffiliate) return "AFFILIATE";
  return null;
}
