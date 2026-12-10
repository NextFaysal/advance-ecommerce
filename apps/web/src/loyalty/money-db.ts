/**
 * Loyalty / referral / affiliate — Phase 1 money core (DB half).
 *
 * Server-only. Every function that creates NEW liability checks
 * module.loyalty first (flag OFF ⇒ typed no-op / refusal, never a
 * write). Reversals, maturation and reads of existing liability run
 * regardless of the flag so money is never stranded.
 *
 * Exactly-once: deterministic row ids (legacyEntryIds) + unique
 * sourceKey (sourceKeys) on every credit/debit. A replay finds the
 * existing row and returns it; a concurrent replay loses on the
 * unique constraint and re-reads the winner.
 *
 * Economics/config come from programme.ts; config resolution order is
 * explicit override → order programmeConfigSnapshot → live settings
 * (loadProgrammeConfig). Bases are merchandise-only.
 */
import { prisma } from "@advance-ecommerce/db";
import { loadProgrammeConfig } from "./config";
import { isLoyaltyEnabled, LoyaltyDisabledError } from "./flag";
import {
  notifyAffiliateCommissionPayable,
  notifyAffiliateSalePending,
  notifyPointsEarned,
  notifyReferralQualified,
  notifyReferralRewarded,
} from "./notifications";
import {
  addDaysIso,
  commissionAdjustmentTarget,
  commissionForBase,
  dhakaMonthRange,
  earnClawbackTarget,
  earnPointsForBase,
  isAffiliateSelfPurchase,
  isClickAttributionValid,
  isCreditBasisSatisfied,
  legacyEntryIds,
  merchandiseBasePoisha,
  normalizeProgrammeConfig,
  quoteRedemption,
  redeemRestoreTarget,
  referralClawbackTarget,
  referralQualificationVerdict,
  resolveAttributionSource,
  sourceKeys,
  type ProgrammeConfig,
  type RedeemQuote,
} from "./programme";
import {
  availableBalance,
  buildExpirySweepEntry,
  heldBalance,
  unexpiredBalance,
} from "./points";
import type { PointsLedgerEntry } from "./types";

type Tx = Parameters<Parameters<(typeof prisma)["$transaction"]>[0]>[0];
type PointsRow = Awaited<ReturnType<typeof prisma.pointsLedgerEntry.findMany>>[number];

export function rowToPointsEntry(row: PointsRow): PointsLedgerEntry {
  return {
    id: row.id,
    customerId: row.customerId,
    type: (["EARN", "REDEEM", "EXPIRE", "ADJUST"].includes(row.kind)
      ? row.kind
      : "ADJUST") as PointsLedgerEntry["type"],
    points: row.points,
    orderId: row.orderId,
    reason: row.reason,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    availableAt: row.availableAt?.toISOString() ?? null,
    sourceKey: row.sourceKey,
    metadata: (row.metadata as Record<string, unknown> | null) ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

export interface CreditContext {
  orderStatus: string;
  paymentStatus?: string | null;
  totalPoisha: number;
  collectedPoisha?: number;
  loyaltyDiscountPoisha?: number;
}

interface OrderMoneyRow {
  id: string;
  customerId: string;
  customerPhone: string;
  status: string;
  paymentStatus: string;
  subtotalPoisha: number;
  discountPoisha: number;
  totalPoisha: number;
  loyaltyRedeemedPoints: number;
  loyaltyRedeemPoisha: number;
  loyaltyEarnBasePoisha: number | null;
  programmeConfigSnapshot: unknown;
  commissionChannel: string | null;
  affiliateCommissionBpsSnapshot: number | null;
  affiliatePartnerId: string | null;
  createdAt: Date;
}

async function loadOrderMoney(orderId: string): Promise<OrderMoneyRow | null> {
  const row = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true, customerId: true, customerPhone: true, status: true,
      paymentStatus: true, subtotalPoisha: true, discountPoisha: true,
      totalPoisha: true, loyaltyRedeemedPoints: true, loyaltyRedeemPoisha: true,
      loyaltyEarnBasePoisha: true, programmeConfigSnapshot: true,
      commissionChannel: true, affiliateCommissionBpsSnapshot: true,
      affiliatePartnerId: true, createdAt: true,
    },
  });
  return row as OrderMoneyRow | null;
}

function orderBase(order: OrderMoneyRow): number {
  if (order.loyaltyEarnBasePoisha !== null) return Math.max(0, order.loyaltyEarnBasePoisha);
  return merchandiseBasePoisha({
    subtotalPoisha: order.subtotalPoisha,
    discountPoisha: order.discountPoisha,
    loyaltyDiscountPoisha: order.loyaltyRedeemPoisha,
  });
}

async function resolveConfig(
  override: unknown,
  order?: OrderMoneyRow | null,
): Promise<ProgrammeConfig> {
  if (override !== undefined) return normalizeProgrammeConfig(override);
  if (order?.programmeConfigSnapshot) {
    return normalizeProgrammeConfig(order.programmeConfigSnapshot);
  }
  return loadProgrammeConfig();
}

function creditFromOrder(order: OrderMoneyRow, collectedPoisha?: number): CreditContext {
  return {
    orderStatus: order.status,
    paymentStatus: order.paymentStatus,
    totalPoisha: order.totalPoisha,
    collectedPoisha,
    loyaltyDiscountPoisha: order.loyaltyRedeemPoisha,
  };
}

/** Create a points entry exactly once (sourceKey/id unique). Returns
 *  the row and whether this call created it. */
async function createPointsEntryOnce(
  db: Tx | typeof prisma,
  data: {
    id: string;
    customerId: string;
    kind: string;
    points: number;
    orderId: string | null;
    reason: string | null;
    expiresAt: Date | null;
    availableAt: Date | null;
    sourceKey: string;
    metadata: Record<string, unknown>;
  },
): Promise<{ row: PointsRow; created: boolean }> {
  const existing = await db.pointsLedgerEntry.findFirst({
    where: { OR: [{ sourceKey: data.sourceKey }, { id: data.id }] },
  });
  if (existing) return { row: existing as PointsRow, created: false };
  try {
    const row = await db.pointsLedgerEntry.create({
      data: { ...data, metadata: data.metadata as never },
    });
    return { row: row as PointsRow, created: true };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const winner = await db.pointsLedgerEntry.findFirst({
      where: { OR: [{ sourceKey: data.sourceKey }, { id: data.id }] },
    });
    if (!winner) throw e;
    return { row: winner as PointsRow, created: false };
  }
}

async function listCustomerEntries(
  db: Tx | typeof prisma,
  customerId: string,
): Promise<PointsLedgerEntry[]> {
  const rows = await db.pointsLedgerEntry.findMany({
    where: { customerId },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => rowToPointsEntry(r as PointsRow));
}

/** Sum of points already clawed/restored under a sourceKey prefix
 *  (absolute value), plus an optional legacy reversal entry id. */
async function alreadyMovedPoints(
  customerId: string,
  sourceKeyPrefix: string,
  legacyEntryId?: string,
): Promise<number> {
  const rows = await prisma.pointsLedgerEntry.findMany({
    where: {
      customerId,
      OR: [
        { sourceKey: { startsWith: sourceKeyPrefix } },
        ...(legacyEntryId ? [{ id: legacyEntryId }] : []),
      ],
    },
    select: { points: true },
  });
  return rows.reduce((s, r) => s + Math.abs(r.points), 0);
}

// ---------------------------------------------------------------------------
// Balance read (flag-independent)
// ---------------------------------------------------------------------------

export async function getPointsBalance(
  customerId: string,
  nowIso: string = new Date().toISOString(),
): Promise<{ available: number; held: number; unexpired: number }> {
  const entries = await listCustomerEntries(prisma, customerId);
  return {
    available: availableBalance(entries, nowIso),
    held: heldBalance(entries, nowIso),
    unexpired: unexpiredBalance(entries, nowIso),
  };
}

// ---------------------------------------------------------------------------
// Earn accrual
// ---------------------------------------------------------------------------

export type AccrueResult =
  | { status: "CREDITED" | "ALREADY_CREDITED"; points: number; entry: PointsLedgerEntry }
  | { status: "DISABLED" | "CREDIT_BASIS_NOT_MET" | "ZERO_POINTS" | "ORDER_NOT_FOUND"; points: 0 };

/**
 * Credit earn points for an order whose credit basis is satisfied.
 * Coordinator hooks call this on delivery AND on collection events
 * (COLLECTED basis); replays are no-ops. Base/config default to the
 * order's frozen loyaltyEarnBasePoisha / programmeConfigSnapshot.
 */
export async function accrueLoyaltyForOrder(input: {
  customerId: string;
  orderId: string;
  merchandiseBasePoisha?: number;
  collectedPoisha?: number;
  credit?: CreditContext;
  nowIso?: string;
  config?: unknown;
}): Promise<AccrueResult> {
  if (!(await isLoyaltyEnabled())) return { status: "DISABLED", points: 0 };
  const nowIso = input.nowIso ?? new Date().toISOString();
  const order = input.merchandiseBasePoisha === undefined || !input.credit
    ? await loadOrderMoney(input.orderId)
    : null;
  if (!order && input.merchandiseBasePoisha === undefined) {
    return { status: "ORDER_NOT_FOUND", points: 0 };
  }
  const config = await resolveConfig(input.config, order);
  const credit = input.credit ??
    (order ? creditFromOrder(order, input.collectedPoisha) : undefined);
  if (!credit || !isCreditBasisSatisfied({ basis: config.creditBasis, ...credit })) {
    return { status: "CREDIT_BASIS_NOT_MET", points: 0 };
  }
  const base = input.merchandiseBasePoisha ?? (order ? orderBase(order) : 0);
  const points = earnPointsForBase(base, config);
  if (points <= 0) return { status: "ZERO_POINTS", points: 0 };
  const availableAt = addDaysIso(nowIso, config.loyalty.holdDays);
  const { row, created } = await createPointsEntryOnce(prisma, {
    id: legacyEntryIds.earn(input.orderId),
    customerId: input.customerId,
    kind: "EARN",
    points,
    orderId: input.orderId,
    reason: null,
    expiresAt: config.loyalty.expiryDays > 0
      ? new Date(addDaysIso(availableAt, config.loyalty.expiryDays))
      : null,
    availableAt: new Date(availableAt),
    sourceKey: sourceKeys.earn(input.orderId),
    metadata: { basePoisha: base, earnBps: config.loyalty.earnBps, creditBasis: config.creditBasis },
  });
  if (created) {
    // Phase 3 notice — producer never throws; replays stay silent.
    await notifyPointsEarned({
      customerId: input.customerId,
      orderId: input.orderId,
      points: row.points,
      availableAtIso: availableAt,
    });
  }
  return {
    status: created ? "CREDITED" : "ALREADY_CREDITED",
    points: row.points,
    entry: rowToPointsEntry(row),
  };
}

// ---------------------------------------------------------------------------
// Redemption (checkout)
// ---------------------------------------------------------------------------

export interface RedeemResult extends RedeemQuote {
  entry?: PointsLedgerEntry;
  alreadyRedeemed?: boolean;
}

async function redeemInDb(
  db: Tx | typeof prisma,
  input: {
    customerId: string;
    orderId: string;
    points: number;
    merchandiseSubtotalPoisha: number;
    couponDiscountPoisha?: number;
    nowIso: string;
    config: ProgrammeConfig;
  },
): Promise<RedeemResult> {
  const existing = await db.pointsLedgerEntry.findFirst({
    where: { OR: [{ sourceKey: sourceKeys.redeem(input.orderId) }, { id: legacyEntryIds.redeem(input.orderId) }] },
  });
  if (existing) {
    const spent = Math.abs(existing.points);
    return {
      ok: true, code: "OK", pointsUsed: spent,
      discountPoisha: spent * input.config.loyalty.redeemPoishaPerPoint,
      maxPoints: spent, cappedBy: null, message: "already redeemed",
      entry: rowToPointsEntry(existing as PointsRow), alreadyRedeemed: true,
    };
  }
  const entries = await listCustomerEntries(db, input.customerId);
  const quote = quoteRedemption({
    requestedPoints: input.points,
    availablePoints: availableBalance(entries, input.nowIso),
    merchandiseSubtotalPoisha: input.merchandiseSubtotalPoisha,
    couponDiscountPoisha: input.couponDiscountPoisha,
    config: input.config,
  });
  if (!quote.ok) return quote;
  const { row, created } = await createPointsEntryOnce(db, {
    id: legacyEntryIds.redeem(input.orderId),
    customerId: input.customerId,
    kind: "REDEEM",
    points: -quote.pointsUsed,
    orderId: input.orderId,
    reason: null,
    expiresAt: null,
    availableAt: null,
    sourceKey: sourceKeys.redeem(input.orderId),
    metadata: {
      discountPoisha: quote.discountPoisha,
      redeemPoishaPerPoint: input.config.loyalty.redeemPoishaPerPoint,
    },
  });
  return { ...quote, entry: rowToPointsEntry(row), alreadyRedeemed: !created };
}

/**
 * Redeem points inside the caller's order-create transaction
 * (preferred checkout integration: order + redemption commit or roll
 * back together). Serializes per customer with an advisory lock so
 * concurrent checkouts cannot double-spend a balance.
 */
export async function redeemPointsInTx(
  tx: Tx,
  input: {
    customerId: string;
    orderId: string;
    points: number;
    merchandiseSubtotalPoisha: number;
    couponDiscountPoisha?: number;
    nowIso?: string;
    config?: unknown;
  },
): Promise<RedeemResult> {
  const config = await resolveConfig(input.config);
  const nowIso = input.nowIso ?? new Date().toISOString();
  if (!(await isLoyaltyEnabled())) {
    return {
      ok: false, code: "PROGRAMME_DISABLED", pointsUsed: 0, discountPoisha: 0,
      maxPoints: 0, cappedBy: null, message: "module.loyalty is OFF.",
    };
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`loyalty:customer:${input.customerId}`}))`;
  return redeemInDb(tx, { ...input, nowIso, config });
}

/** Standalone redemption (own transaction + advisory lock). */
export async function redeemPointsForOrder(input: {
  customerId: string;
  orderId: string;
  points: number;
  merchandiseSubtotalPoisha: number;
  couponDiscountPoisha?: number;
  nowIso?: string;
  config?: unknown;
}): Promise<RedeemResult> {
  return prisma.$transaction((tx) => redeemPointsInTx(tx, input));
}

// ---------------------------------------------------------------------------
// Partial-return clawbacks / restoration (flag-independent: safety)
// ---------------------------------------------------------------------------

export interface ClawbackResult {
  status: "CLAWED" | "RESTORED" | "NO_CHANGE" | "NOT_FOUND";
  /** Points moved by THIS call. */
  pointsMoved: number;
  /** Cumulative target after this call. */
  targetPoints: number;
  /** Target that could not be debited (already spent/expired). */
  shortfallPoints: number;
  entry?: PointsLedgerEntry;
}

async function movePointsTowardTarget(input: {
  customerId: string;
  orderId: string;
  direction: "DEBIT" | "CREDIT";
  targetPoints: number;
  alreadyMoved: number;
  sourceKey: string;
  entryId: string;
  reason: string;
  nowIso: string;
  metadata: Record<string, unknown>;
  creditExpiryDays?: number;
}): Promise<ClawbackResult> {
  const delta = input.targetPoints - input.alreadyMoved;
  if (delta <= 0) {
    return {
      status: "NO_CHANGE", pointsMoved: 0,
      targetPoints: input.targetPoints, shortfallPoints: 0,
    };
  }
  let move = delta;
  let shortfall = 0;
  if (input.direction === "DEBIT") {
    const entries = await listCustomerEntries(prisma, input.customerId);
    const ceiling = unexpiredBalance(entries, input.nowIso);
    move = Math.min(delta, Math.max(0, ceiling));
    shortfall = delta - move;
  }
  const { row, created } = await createPointsEntryOnce(prisma, {
    id: input.entryId,
    customerId: input.customerId,
    kind: "ADJUST",
    points: input.direction === "DEBIT" ? -move : move,
    orderId: input.orderId,
    reason: shortfall > 0
      ? `${input.reason} Shortfall ${shortfall} pts already spent or expired.`
      : input.reason,
    expiresAt: input.direction === "CREDIT" && input.creditExpiryDays
      ? new Date(addDaysIso(input.nowIso, input.creditExpiryDays))
      : null,
    availableAt: null,
    sourceKey: input.sourceKey,
    metadata: { ...input.metadata, targetPoints: input.targetPoints, shortfallPoints: shortfall },
  });
  return {
    status: created ? (input.direction === "DEBIT" ? "CLAWED" : "RESTORED") : "NO_CHANGE",
    pointsMoved: created ? Math.abs(row.points) : 0,
    targetPoints: input.targetPoints,
    shortfallPoints: shortfall,
    entry: rowToPointsEntry(row),
  };
}

/**
 * Claw back earned points for a (partial) return. Caller passes the
 * CUMULATIVE returned merchandise value (net of allocated discount —
 * programme.ts returnedMerchandisePoisha); replays/out-of-order
 * events converge on the cumulative target, never double-claw.
 */
export async function clawbackEarnedPointsForReturn(input: {
  orderId: string;
  customerId?: string;
  originalBasePoisha?: number;
  cumulativeReturnedPoisha: number;
  nowIso?: string;
  config?: unknown;
}): Promise<ClawbackResult> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const order = await loadOrderMoney(input.orderId);
  const customerId = input.customerId ?? order?.customerId;
  if (!customerId) {
    return { status: "NOT_FOUND", pointsMoved: 0, targetPoints: 0, shortfallPoints: 0 };
  }
  const config = await resolveConfig(input.config, order);
  const originalBase = input.originalBasePoisha ?? (order ? orderBase(order) : 0);
  const { clawbackPoints } = earnClawbackTarget({
    originalBasePoisha: originalBase,
    cumulativeReturnedPoisha: input.cumulativeReturnedPoisha,
    config,
  });
  const already = await alreadyMovedPoints(
    customerId,
    `loyalty:earn-clawback:order:${input.orderId}:`,
    `${legacyEntryIds.earn(input.orderId)}_reversal`,
  );
  return movePointsTowardTarget({
    customerId,
    orderId: input.orderId,
    direction: "DEBIT",
    targetPoints: clawbackPoints,
    alreadyMoved: already,
    sourceKey: sourceKeys.earnClawback(input.orderId, input.cumulativeReturnedPoisha),
    entryId: `pts_earn_clawback_${input.orderId}_${Math.floor(input.cumulativeReturnedPoisha)}`,
    reason: `Earn clawback for returned merchandise on order ${input.orderId}.`,
    nowIso,
    metadata: { originalBasePoisha: originalBase, cumulativeReturnedPoisha: input.cumulativeReturnedPoisha },
  });
}

/** Restore redeemed points proportionally (full on full return). */
export async function restoreRedeemedPointsForReturn(input: {
  orderId: string;
  customerId?: string;
  redeemedPoints?: number;
  originalBasePoisha?: number;
  cumulativeReturnedPoisha: number;
  nowIso?: string;
  config?: unknown;
}): Promise<ClawbackResult> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const order = await loadOrderMoney(input.orderId);
  const customerId = input.customerId ?? order?.customerId;
  if (!customerId) {
    return { status: "NOT_FOUND", pointsMoved: 0, targetPoints: 0, shortfallPoints: 0 };
  }
  const config = await resolveConfig(input.config, order);
  const redeemed = input.redeemedPoints ?? order?.loyaltyRedeemedPoints ?? 0;
  const originalBase = input.originalBasePoisha ??
    (order ? merchandiseBasePoisha({
      subtotalPoisha: order.subtotalPoisha, discountPoisha: order.discountPoisha,
    }) : 0);
  const target = redeemRestoreTarget({
    redeemedPoints: redeemed,
    originalBasePoisha: originalBase,
    cumulativeReturnedPoisha: input.cumulativeReturnedPoisha,
  });
  const already = await alreadyMovedPoints(
    customerId,
    `loyalty:redeem-restore:order:${input.orderId}:`,
  );
  return movePointsTowardTarget({
    customerId,
    orderId: input.orderId,
    direction: "CREDIT",
    targetPoints: target,
    alreadyMoved: already,
    sourceKey: sourceKeys.redeemRestore(input.orderId, input.cumulativeReturnedPoisha),
    entryId: `pts_redeem_restore_${input.orderId}_${Math.floor(input.cumulativeReturnedPoisha)}`,
    reason: `Redeemed points restored for returned merchandise on order ${input.orderId}.`,
    nowIso,
    metadata: { redeemedPoints: redeemed, originalBasePoisha: originalBase, cumulativeReturnedPoisha: input.cumulativeReturnedPoisha },
    creditExpiryDays: config.loyalty.expiryDays > 0 ? config.loyalty.expiryDays : undefined,
  });
}

// ---------------------------------------------------------------------------
// Referral reward (atomic) + clawback + maturation
// ---------------------------------------------------------------------------

export type ReferralRewardResult =
  | {
      status: "REWARDED" | "QUALIFIED_HELD" | "ALREADY_REWARDED";
      referralId: string;
      qualifiedOrderId: string;
      referrerRewardPoints: number;
      refereeRewardPoints: number;
      holdUntil: string | null;
    }
  | { status: "DISABLED" | "NO_REFERRAL" | "NOT_QUALIFIED"; code?: string };

/**
 * Qualify + grant the referral reward atomically: referral status
 * claim (PENDING → QUALIFIED/REWARDED) and BOTH ledger entries
 * commit in ONE transaction; a retry after any failure either finds
 * the finished state or re-runs cleanly. The qualifying order is the
 * referee's first QUALIFYING delivered order at/after binding —
 * cancelled/returned/below-minimum earlier orders do not kill the
 * referral, and a delivered order from before binding (old customer)
 * voids it.
 */
export async function qualifyReferralReward(input: {
  refereeCustomerId: string;
  orderId: string;
  collectedPoisha?: number;
  credit?: CreditContext;
  nowIso?: string;
  config?: unknown;
}): Promise<ReferralRewardResult> {
  if (!(await isLoyaltyEnabled())) return { status: "DISABLED" };
  const nowIso = input.nowIso ?? new Date().toISOString();
  const now = new Date(nowIso);
  const referral = await prisma.referral.findUnique({
    where: { refereeId: input.refereeCustomerId },
  });
  if (!referral) return { status: "NO_REFERRAL" };
  if (referral.status === "QUALIFIED" || referral.status === "REWARDED") {
    return {
      status: "ALREADY_REWARDED",
      referralId: referral.id,
      qualifiedOrderId: referral.qualifiedOrderId ?? input.orderId,
      referrerRewardPoints: referral.referrerRewardPoints,
      refereeRewardPoints: referral.refereeRewardPoints,
      holdUntil: referral.holdUntil?.toISOString() ?? null,
    };
  }
  const order = await loadOrderMoney(input.orderId);
  const config = await resolveConfig(input.config, order);
  const credit = input.credit ??
    (order ? creditFromOrder(order, input.collectedPoisha) : undefined);
  const basisMet = credit
    ? isCreditBasisSatisfied({ basis: config.creditBasis, ...credit })
    : false;

  // Referee's delivered orders, oldest first — the qualification
  // history. Base recomputed from frozen order money fields.
  const delivered = await prisma.order.findMany({
    where: { customerId: input.refereeCustomerId, status: "DELIVERED", deletedAt: null },
    orderBy: { createdAt: "asc" },
    select: {
      id: true, createdAt: true, subtotalPoisha: true, discountPoisha: true,
      loyaltyRedeemPoisha: true, loyaltyEarnBasePoisha: true,
    },
  });
  const baseOf = (o: (typeof delivered)[number]) =>
    o.loyaltyEarnBasePoisha ??
    merchandiseBasePoisha({
      subtotalPoisha: o.subtotalPoisha, discountPoisha: o.discountPoisha,
      loyaltyDiscountPoisha: o.loyaltyRedeemPoisha,
    });
  const hadDeliveredBeforeBinding = delivered.some((o) => o.createdAt < referral.createdAt);
  const qualifying = delivered.find(
    (o) => o.createdAt >= referral.createdAt && baseOf(o) >= config.referral.minOrderPoisha,
  );
  const month = dhakaMonthRange(now);
  const rewardsThisMonth = await prisma.referral.count({
    where: {
      referrerId: referral.referrerId,
      status: { in: ["QUALIFIED", "REWARDED"] },
      qualifiedAt: { gte: month.start, lt: month.end },
    },
  });
  const verdict = referralQualificationVerdict({
    referralStatus: referral.status,
    referrerCustomerId: referral.referrerId,
    refereeCustomerId: referral.refereeId,
    refereeHadDeliveredOrderBeforeBinding: hadDeliveredBeforeBinding,
    hasPriorQualifyingDeliveredOrder: false, // qualifying order chosen above
    merchandiseBasePoisha: qualifying ? baseOf(qualifying) : 0,
    referrerRewardsThisMonth: rewardsThisMonth,
    creditBasisSatisfied: basisMet && qualifying !== undefined,
    config,
  });
  if (!verdict.qualifies || !qualifying) {
    if (verdict.code === "OLD_CUSTOMER" || verdict.code === "SELF_REFERRAL") {
      await prisma.referral.updateMany({
        where: { id: referral.id, status: "PENDING" },
        data: { status: "VOID", voidReason: verdict.code },
      });
    }
    return { status: "NOT_QUALIFIED", code: verdict.code };
  }

  const holdUntil = addDaysIso(nowIso, config.referral.holdDays);
  const held = config.referral.holdDays > 0;
  const expiresAt = config.loyalty.expiryDays > 0
    ? new Date(addDaysIso(holdUntil, config.loyalty.expiryDays))
    : null;
  const referrerPoints = config.referral.referrerRewardPoints;
  const refereePoints = config.referral.refereeRewardPoints;

  const outcome = await prisma.$transaction(async (tx) => {
    const claim = await tx.referral.updateMany({
      where: { id: referral.id, status: "PENDING" },
      data: {
        status: held ? "QUALIFIED" : "REWARDED",
        qualifiedOrderId: qualifying.id,
        qualifiedAt: now,
        holdUntil: held ? new Date(holdUntil) : null,
        referrerRewardPoints: referrerPoints,
        refereeRewardPoints: refereePoints,
        rewardPoints: referrerPoints + refereePoints,
      },
    });
    if (claim.count === 0) return "ALREADY" as const;
    const sides = [
      { side: "referrer" as const, customerId: referral.referrerId, points: referrerPoints },
      { side: "referee" as const, customerId: referral.refereeId, points: refereePoints },
    ];
    for (const s of sides) {
      if (s.points <= 0) continue;
      await tx.pointsLedgerEntry.create({
        data: {
          id: legacyEntryIds.referralReward(referral.id, s.side),
          customerId: s.customerId,
          kind: "EARN",
          points: s.points,
          orderId: qualifying.id,
          reason: `Referral reward (${s.side})`,
          expiresAt,
          availableAt: new Date(holdUntil),
          sourceKey: sourceKeys.referralReward(referral.id, s.side),
          metadata: { referralId: referral.id, qualifiedOrderId: qualifying.id },
        },
      });
    }
    return "GRANTED" as const;
  }).catch(async (e: unknown) => {
    // Unique sourceKey/id from a concurrent grant: the other
    // transaction won; this one rolled back whole (status included).
    if (isUniqueViolation(e)) return "ALREADY" as const;
    throw e;
  });

  if (outcome === "ALREADY") {
    const fresh = await prisma.referral.findUnique({ where: { id: referral.id } });
    return {
      status: "ALREADY_REWARDED",
      referralId: referral.id,
      qualifiedOrderId: fresh?.qualifiedOrderId ?? qualifying.id,
      referrerRewardPoints: fresh?.referrerRewardPoints ?? referrerPoints,
      refereeRewardPoints: fresh?.refereeRewardPoints ?? refereePoints,
      holdUntil: fresh?.holdUntil?.toISOString() ?? null,
    };
  }
  // Phase 3 notices — both sides, own amounts; producer never
  // throws and dedupe keys converge with the maturation sweep.
  const referralNotice = {
    referralId: referral.id,
    referrerId: referral.referrerId,
    refereeId: referral.refereeId,
    referrerPoints,
    refereePoints,
    holdUntilIso: held ? holdUntil : null,
    orderId: qualifying.id,
  };
  if (held) {
    await notifyReferralQualified(referralNotice);
  } else {
    await notifyReferralRewarded(referralNotice);
  }
  return {
    status: held ? "QUALIFIED_HELD" : "REWARDED",
    referralId: referral.id,
    qualifiedOrderId: qualifying.id,
    referrerRewardPoints: referrerPoints,
    refereeRewardPoints: refereePoints,
    holdUntil: held ? holdUntil : null,
  };
}

/** QUALIFIED (held) referrals whose hold has passed → REWARDED.
 *  Points spendability is gated by availableAt regardless; this is
 *  the status bookkeeping. Flag-independent (existing liability). */
export async function matureReferralRewards(
  nowIso: string = new Date().toISOString(),
): Promise<{ matured: number }> {
  const res = await prisma.referral.updateMany({
    where: { status: "QUALIFIED", holdUntil: { lte: new Date(nowIso) } },
    data: { status: "REWARDED" },
  });
  return { matured: res.count };
}

/**
 * Referral clawback on return of the qualifying order: if kept
 * merchandise falls below the qualifying minimum the whole reward is
 * clawed from both sides (cumulative-target, never double-claw).
 * A still-held (QUALIFIED) referral is VOIDed; REWARDED stays
 * REWARDED with the clawback in the ledger (never re-payable).
 */
export async function clawbackReferralRewardForReturn(input: {
  orderId: string;
  originalBasePoisha?: number;
  cumulativeReturnedPoisha: number;
  nowIso?: string;
  config?: unknown;
}): Promise<{ status: "CLAWED" | "NO_CHANGE" | "NO_REFERRAL"; referrer: ClawbackResult | null; referee: ClawbackResult | null }> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const referral = await prisma.referral.findFirst({
    where: { qualifiedOrderId: input.orderId, status: { in: ["QUALIFIED", "REWARDED"] } },
  });
  if (!referral) return { status: "NO_REFERRAL", referrer: null, referee: null };
  const order = await loadOrderMoney(input.orderId);
  const config = await resolveConfig(input.config, order);
  const originalBase = input.originalBasePoisha ?? (order ? orderBase(order) : 0);
  const sides = [
    { side: "referrer" as const, customerId: referral.referrerId, reward: referral.referrerRewardPoints },
    { side: "referee" as const, customerId: referral.refereeId, reward: referral.refereeRewardPoints },
  ];
  const results: ClawbackResult[] = [];
  for (const s of sides) {
    const target = referralClawbackTarget({
      rewardPoints: s.reward,
      originalBasePoisha: originalBase,
      cumulativeReturnedPoisha: input.cumulativeReturnedPoisha,
      config,
    });
    const already = await alreadyMovedPoints(
      s.customerId,
      `referral:clawback:${referral.id}:${s.side}:`,
      `${legacyEntryIds.referralReward(referral.id, s.side)}_reversal`,
    );
    results.push(await movePointsTowardTarget({
      customerId: s.customerId,
      orderId: input.orderId,
      direction: "DEBIT",
      targetPoints: target,
      alreadyMoved: already,
      sourceKey: sourceKeys.referralClawback(referral.id, s.side, input.cumulativeReturnedPoisha),
      entryId: `pts_ref_clawback_${referral.id}_${s.side}_${Math.floor(input.cumulativeReturnedPoisha)}`,
      reason: `Referral reward clawback (${s.side}): qualifying order returned below minimum.`,
      nowIso,
      metadata: { referralId: referral.id, originalBasePoisha: originalBase, cumulativeReturnedPoisha: input.cumulativeReturnedPoisha },
    }));
  }
  const moved = results.some((r) => r.pointsMoved > 0 || r.shortfallPoints > 0);
  if (moved && referral.status === "QUALIFIED") {
    await prisma.referral.updateMany({
      where: { id: referral.id, status: "QUALIFIED" },
      data: { status: "VOID", voidReason: "QUALIFYING_ORDER_RETURNED" },
    });
  }
  return {
    status: moved ? "CLAWED" : "NO_CHANGE",
    referrer: results[0] ?? null,
    referee: results[1] ?? null,
  };
}

// ---------------------------------------------------------------------------
// Affiliate commission lifecycle
// ---------------------------------------------------------------------------

export type CommissionResult =
  | { status: "RECORDED" | "ALREADY_RECORDED"; commissionId: string; amountPoisha: number; commissionBps: number; basePoisha: number }
  | { status: "DISABLED" | "PARTNER_INACTIVE" | "SELF_PURCHASE" | "CHANNEL_LOST" | "CREDIT_BASIS_NOT_MET" | "ZERO_COMMISSION" | "ORDER_NOT_FOUND" };

/**
 * Record commission for an attributed order at the ORDER-TIME rate
 * snapshot (Order.affiliateCommissionBpsSnapshot, else partner rate,
 * else programme default) on the merchandise base. PENDING until the
 * return window passes (matureAffiliateCommissions), then PAYABLE.
 */
export async function recordAffiliateCommission(input: {
  partnerId: string;
  orderId: string;
  merchandiseBasePoisha?: number;
  commissionBpsSnapshot?: number;
  buyerPhone?: string | null;
  buyerCustomerId?: string | null;
  collectedPoisha?: number;
  credit?: CreditContext;
  nowIso?: string;
  config?: unknown;
}): Promise<CommissionResult> {
  if (!(await isLoyaltyEnabled())) return { status: "DISABLED" };
  const nowIso = input.nowIso ?? new Date().toISOString();
  const partner = await prisma.affiliatePartner.findUnique({ where: { id: input.partnerId } });
  if (!partner || partner.status !== "ACTIVE" || partner.deletedAt) {
    return { status: "PARTNER_INACTIVE" };
  }
  const order = await loadOrderMoney(input.orderId);
  if (!order && input.merchandiseBasePoisha === undefined) return { status: "ORDER_NOT_FOUND" };
  const config = await resolveConfig(input.config, order);
  if (order?.commissionChannel && order.commissionChannel !== "AFFILIATE" && order.commissionChannel !== "BOTH") {
    return { status: "CHANNEL_LOST" };
  }
  if (isAffiliateSelfPurchase({
    partnerPhone: partner.phone,
    buyerPhone: input.buyerPhone ?? order?.customerPhone,
    buyerCustomerId: input.buyerCustomerId ?? order?.customerId,
  })) {
    return { status: "SELF_PURCHASE" };
  }
  const credit = input.credit ?? (order ? creditFromOrder(order, input.collectedPoisha) : undefined);
  if (!credit || !isCreditBasisSatisfied({ basis: config.creditBasis, ...credit })) {
    return { status: "CREDIT_BASIS_NOT_MET" };
  }
  const base = input.merchandiseBasePoisha ?? (order ? orderBase(order) : 0);
  const bps = input.commissionBpsSnapshot ??
    order?.affiliateCommissionBpsSnapshot ??
    (partner.commissionBps > 0 ? partner.commissionBps : config.affiliate.defaultCommissionBps);
  const amount = commissionForBase(base, bps);
  if (amount <= 0) return { status: "ZERO_COMMISSION" };
  const existing = await prisma.affiliateCommission.findFirst({
    where: { OR: [{ sourceKey: sourceKeys.commission(input.orderId) }, { id: legacyEntryIds.commission(input.orderId, input.partnerId) }] },
  });
  if (existing) {
    return {
      status: "ALREADY_RECORDED", commissionId: existing.id,
      amountPoisha: existing.amountPoisha,
      commissionBps: existing.commissionBpsSnapshot ?? bps,
      basePoisha: existing.basePoisha,
    };
  }
  try {
    const row = await prisma.affiliateCommission.create({
      data: {
        id: legacyEntryIds.commission(input.orderId, input.partnerId),
        partnerId: input.partnerId,
        orderId: input.orderId,
        amountPoisha: amount,
        basePoisha: base,
        commissionBpsSnapshot: bps,
        adjustmentPoisha: 0,
        status: config.affiliate.returnWindowDays > 0 ? "PENDING" : "PAYABLE",
        payableAt: new Date(addDaysIso(nowIso, config.affiliate.returnWindowDays)),
        sourceKey: sourceKeys.commission(input.orderId),
      },
    });
    if (row.status === "PAYABLE") {
      // Return window 0: payable immediately — notify now; the
      // maturation sweep covers the PENDING -> PAYABLE path.
      await notifyAffiliateCommissionPayable({
        partnerId: input.partnerId,
        commissionId: row.id,
        amountPoisha: amount,
        orderId: input.orderId,
      });
    } else {
      // Phase 6: new-sale notice while the commission sits PENDING
      // through the return window (exactly one of sale-pending /
      // payable fires at record time; maturation sends payable).
      // Only on the newly-created row — ALREADY_RECORDED replays
      // above stay silent, and the producer never throws.
      await notifyAffiliateSalePending({
        partnerId: input.partnerId,
        commissionId: row.id,
        amountPoisha: amount,
        orderId: input.orderId,
        payableAtIso: row.payableAt?.toISOString() ?? null,
      });
    }
    return { status: "RECORDED", commissionId: row.id, amountPoisha: amount, commissionBps: bps, basePoisha: base };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const winner = await prisma.affiliateCommission.findFirst({
      where: { sourceKey: sourceKeys.commission(input.orderId) },
    });
    if (!winner) throw e;
    return {
      status: "ALREADY_RECORDED", commissionId: winner.id,
      amountPoisha: winner.amountPoisha,
      commissionBps: winner.commissionBpsSnapshot ?? bps,
      basePoisha: winner.basePoisha,
    };
  }
}

/** PENDING commissions past their return window → PAYABLE.
 *  Flag-independent (existing liability maturation). */
export async function matureAffiliateCommissions(
  nowIso: string = new Date().toISOString(),
): Promise<{ matured: number }> {
  const res = await prisma.affiliateCommission.updateMany({
    where: { status: "PENDING", payableAt: { lte: new Date(nowIso) } },
    data: { status: "PAYABLE" },
  });
  return { matured: res.count };
}

export interface CommissionAdjustmentResult {
  status: "ADJUSTED" | "NO_CHANGE" | "NOT_FOUND";
  /** Signed poisha moved by this call (negative = clawback). */
  deltaPoisha: number;
  keptPoisha: number;
  commissionStatus: string | null;
}

/**
 * Partial-return commission adjustment, cumulative-target:
 *  - PENDING/PAYABLE: adjustmentPoisha is set to the cumulative
 *    clawback (amountPoisha stays the frozen original; payable value
 *    = amount + adjustment). Full clawback ⇒ VOID.
 *  - PAID: the paid row is never rewritten — a negative PAYABLE
 *    adjustment row (deterministic sourceKey per cumulative amount)
 *    offsets future payouts. Replay = no-op; larger return = delta row.
 */
export async function adjustAffiliateCommissionForReturn(input: {
  orderId: string;
  cumulativeReturnedPoisha: number;
  originalBasePoisha?: number;
  nowIso?: string;
  config?: unknown;
}): Promise<CommissionAdjustmentResult> {
  const row = await prisma.affiliateCommission.findFirst({
    where: { orderId: input.orderId, sourceKey: sourceKeys.commission(input.orderId) },
  }) ?? await prisma.affiliateCommission.findFirst({
    where: { orderId: input.orderId },
    orderBy: { createdAt: "asc" },
  });
  if (!row) return { status: "NOT_FOUND", deltaPoisha: 0, keptPoisha: 0, commissionStatus: null };
  const order = await loadOrderMoney(input.orderId);
  const config = await resolveConfig(input.config, order);
  const originalBase = input.originalBasePoisha ?? row.basePoisha;
  const bps = row.commissionBpsSnapshot ?? config.affiliate.defaultCommissionBps;
  const { keptPoisha, clawbackPoisha } = commissionAdjustmentTarget({
    originalBasePoisha: originalBase,
    cumulativeReturnedPoisha: input.cumulativeReturnedPoisha,
    commissionBps: bps,
  });

  if (row.status === "PAID") {
    const adjRows = await prisma.affiliateCommission.findMany({
      where: { partnerId: row.partnerId, sourceKey: { startsWith: `affiliate:commission-adjustment:order:${input.orderId}:` } },
      select: { amountPoisha: true },
    });
    const alreadyClawed = adjRows.reduce((s, r) => s + Math.abs(r.amountPoisha), 0);
    const delta = clawbackPoisha - alreadyClawed;
    if (delta <= 0) {
      return { status: "NO_CHANGE", deltaPoisha: 0, keptPoisha, commissionStatus: row.status };
    }
    try {
      await prisma.affiliateCommission.create({
        data: {
          partnerId: row.partnerId,
          orderId: input.orderId,
          amountPoisha: -delta,
          basePoisha: Math.floor(input.cumulativeReturnedPoisha),
          commissionBpsSnapshot: bps,
          adjustmentPoisha: 0,
          status: "PAYABLE",
          payableAt: new Date(input.nowIso ?? new Date().toISOString()),
          sourceKey: sourceKeys.commissionAdjustment(input.orderId, input.cumulativeReturnedPoisha),
        },
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return { status: "NO_CHANGE", deltaPoisha: 0, keptPoisha, commissionStatus: row.status };
    }
    return { status: "ADJUSTED", deltaPoisha: -delta, keptPoisha, commissionStatus: row.status };
  }

  if (row.status === "VOID") {
    return { status: "NO_CHANGE", deltaPoisha: 0, keptPoisha: 0, commissionStatus: "VOID" };
  }
  const targetAdjustment = -clawbackPoisha;
  const nextStatus = keptPoisha <= 0 ? "VOID" : row.status;
  if (row.adjustmentPoisha === targetAdjustment && row.status === nextStatus) {
    return { status: "NO_CHANGE", deltaPoisha: 0, keptPoisha, commissionStatus: row.status };
  }
  const delta = targetAdjustment - row.adjustmentPoisha;
  await prisma.affiliateCommission.update({
    where: { id: row.id },
    data: { adjustmentPoisha: targetAdjustment, status: nextStatus },
  });
  return { status: "ADJUSTED", deltaPoisha: delta, keptPoisha, commissionStatus: nextStatus };
}

// ---------------------------------------------------------------------------
// Affiliate clicks + attribution validation
// ---------------------------------------------------------------------------

export type ClickResult =
  | { status: "RECORDED" | "DEDUPED"; clickId: string; partnerId: string; expiresAt: string }
  | { status: "DISABLED" | "PARTNER_INACTIVE" };

/**
 * Record an affiliate click (server timestamp = window anchor).
 * Only salted hashes of IP/UA are stored (schema privacy rule).
 * Same partner + hash pair inside the dedupe window returns the
 * existing click instead of minting a fresh window.
 */
export async function recordAffiliateClick(input: {
  code: string;
  landingPath?: string | null;
  referrer?: string | null;
  userAgentHash?: string | null;
  ipHash?: string | null;
  nowIso?: string;
  config?: unknown;
}): Promise<ClickResult> {
  if (!(await isLoyaltyEnabled())) return { status: "DISABLED" };
  const nowIso = input.nowIso ?? new Date().toISOString();
  const config = await resolveConfig(input.config);
  const partner = await prisma.affiliatePartner.findUnique({
    where: { code: input.code.trim().toUpperCase() },
    select: { id: true, status: true, deletedAt: true },
  });
  if (!partner || partner.status !== "ACTIVE" || partner.deletedAt) {
    return { status: "PARTNER_INACTIVE" };
  }
  if (input.ipHash && input.userAgentHash && config.affiliate.clickDedupeMinutes > 0) {
    const since = new Date(new Date(nowIso).getTime() - config.affiliate.clickDedupeMinutes * 60_000);
    const dup = await prisma.affiliateClick.findFirst({
      where: {
        partnerId: partner.id, ipHash: input.ipHash,
        userAgentHash: input.userAgentHash, clickedAt: { gte: since },
      },
      orderBy: { clickedAt: "desc" },
    });
    if (dup) {
      return { status: "DEDUPED", clickId: dup.id, partnerId: partner.id, expiresAt: dup.expiresAt.toISOString() };
    }
  }
  const expiresAt = addDaysIso(nowIso, config.affiliate.windowDays);
  const click = await prisma.affiliateClick.create({
    data: {
      partnerId: partner.id,
      code: input.code.trim().toUpperCase(),
      landingPath: input.landingPath ?? null,
      referrer: input.referrer ?? null,
      userAgentHash: input.userAgentHash ?? null,
      ipHash: input.ipHash ?? null,
      clickedAt: new Date(nowIso),
      expiresAt: new Date(expiresAt),
    },
  });
  return { status: "RECORDED", clickId: click.id, partnerId: partner.id, expiresAt };
}

/**
 * Validate a click for order attribution, server-side: click exists,
 * partner still ACTIVE, order inside the click window, click not
 * already converted to a different order. Returns the partner +
 * rate snapshot to freeze on the order.
 */
export async function validateAffiliateClickAttribution(input: {
  clickId: string;
  orderAtIso?: string;
  orderId?: string;
  config?: unknown;
}): Promise<
  | { ok: true; partnerId: string; commissionBpsSnapshot: number; clickId: string }
  | { ok: false; code: "DISABLED" | "CLICK_NOT_FOUND" | "PARTNER_INACTIVE" | "WINDOW_EXPIRED" | "ALREADY_CONVERTED" }
> {
  if (!(await isLoyaltyEnabled())) return { ok: false, code: "DISABLED" };
  const config = await resolveConfig(input.config);
  const click = await prisma.affiliateClick.findUnique({
    where: { id: input.clickId },
    include: { partner: { select: { id: true, status: true, deletedAt: true, commissionBps: true } } },
  });
  if (!click) return { ok: false, code: "CLICK_NOT_FOUND" };
  if (click.partner.status !== "ACTIVE" || click.partner.deletedAt) {
    return { ok: false, code: "PARTNER_INACTIVE" };
  }
  const orderAt = input.orderAtIso ?? new Date().toISOString();
  if (
    new Date(orderAt).getTime() > click.expiresAt.getTime() ||
    !isClickAttributionValid({ clickRecordedAt: click.clickedAt, orderAt, config })
  ) {
    return { ok: false, code: "WINDOW_EXPIRED" };
  }
  if (click.convertedOrderId && click.convertedOrderId !== input.orderId) {
    return { ok: false, code: "ALREADY_CONVERTED" };
  }
  return {
    ok: true,
    partnerId: click.partner.id,
    commissionBpsSnapshot: click.partner.commissionBps > 0
      ? click.partner.commissionBps
      : config.affiliate.defaultCommissionBps,
    clickId: click.id,
  };
}

/**
 * Coupon attribution: a coupon code equal to an ACTIVE partner's
 * code attributes the order to that partner (subject to stacking
 * policy vs a stored click — resolveAttributionSource decides).
 */
export async function resolveCouponAffiliateAttribution(input: {
  couponCode: string;
  hasValidClick?: boolean;
  config?: unknown;
}): Promise<{ partnerId: string; commissionBpsSnapshot: number; source: "COUPON" } | null> {
  if (!(await isLoyaltyEnabled())) return null;
  const config = await resolveConfig(input.config);
  const source = resolveAttributionSource({
    hasValidClick: input.hasValidClick ?? false,
    hasPartnerCoupon: true,
    config,
  });
  if (source !== "COUPON") return null;
  const partner = await prisma.affiliatePartner.findUnique({
    where: { code: input.couponCode.trim().toUpperCase() },
    select: { id: true, status: true, deletedAt: true, commissionBps: true },
  });
  if (!partner || partner.status !== "ACTIVE" || partner.deletedAt) return null;
  return {
    partnerId: partner.id,
    commissionBpsSnapshot: partner.commissionBps > 0
      ? partner.commissionBps
      : config.affiliate.defaultCommissionBps,
    source: "COUPON",
  };
}

// ---------------------------------------------------------------------------
// Admin adjustment + expiry sweep
// ---------------------------------------------------------------------------

/**
 * Admin manual adjustment. Positive adjustments create liability ⇒
 * flag-gated; negative corrections are always allowed (safety) but
 * capped at the unexpired balance. idempotencyKey is REQUIRED —
 * admin retries must never double-grant.
 */
export async function adminAdjustPoints(input: {
  customerId: string;
  points: number;
  reason: string;
  idempotencyKey: string;
  nowIso?: string;
  config?: unknown;
}): Promise<{ entry: PointsLedgerEntry; created: boolean }> {
  if (!Number.isInteger(input.points) || input.points === 0) {
    throw new Error("points must be a non-zero integer");
  }
  if (!input.reason?.trim() || input.reason.trim().length < 3) {
    throw new Error("reason is required for point adjustments");
  }
  if (!input.idempotencyKey?.trim()) {
    throw new Error("idempotencyKey is required for point adjustments");
  }
  if (input.points > 0 && !(await isLoyaltyEnabled())) {
    throw new LoyaltyDisabledError("admin points grant");
  }
  const nowIso = input.nowIso ?? new Date().toISOString();
  const config = await resolveConfig(input.config);
  if (input.points < 0) {
    const entries = await listCustomerEntries(prisma, input.customerId);
    if (-input.points > unexpiredBalance(entries, nowIso)) {
      throw new Error("Negative adjustment exceeds the customer's unexpired balance.");
    }
  }
  const { row, created } = await createPointsEntryOnce(prisma, {
    id: `pts_admin_${input.idempotencyKey}`,
    customerId: input.customerId,
    kind: "ADJUST",
    points: input.points,
    orderId: null,
    reason: input.reason.trim(),
    expiresAt: input.points > 0 && config.loyalty.expiryDays > 0
      ? new Date(addDaysIso(nowIso, config.loyalty.expiryDays))
      : null,
    availableAt: null,
    sourceKey: sourceKeys.adminAdjust(input.idempotencyKey),
    metadata: { admin: true },
  });
  return { entry: rowToPointsEntry(row), created };
}

/** Expiry sweep for one customer (flag-independent safety write). */
export async function expirePointsForCustomer(input: {
  customerId: string;
  nowIso?: string;
}): Promise<{ expiredPoints: number; entry?: PointsLedgerEntry }> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const entries = await listCustomerEntries(prisma, input.customerId);
  const sweep = buildExpirySweepEntry({
    id: `pts_expiry_${input.customerId}_${nowIso.slice(0, 10)}`,
    customerId: input.customerId,
    entries,
    nowIso,
  });
  if (!sweep) return { expiredPoints: 0 };
  const { row, created } = await createPointsEntryOnce(prisma, {
    id: sweep.id,
    customerId: input.customerId,
    kind: "EXPIRE",
    points: sweep.points,
    orderId: null,
    reason: sweep.reason,
    expiresAt: null,
    availableAt: null,
    sourceKey: sourceKeys.expirySweep(input.customerId, nowIso),
    metadata: {},
  });
  return {
    expiredPoints: created ? Math.abs(row.points) : 0,
    entry: rowToPointsEntry(row),
  };
}
