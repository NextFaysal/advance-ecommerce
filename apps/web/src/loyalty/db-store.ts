/**
 * Prisma-backed loyalty / referral / affiliate store + delivered-order
 * hooks — DB-backed since 2026-10-24.
 *
 * Server-only (imports the Prisma client): API routes and order-flow
 * callers import this file directly; src/loyalty/store.ts keeps the
 * demo arrays the admin page playground renders.
 *
 * INVARIANTS PRESERVED (verified at build time, kept here):
 *  - The points ledger is APPEND-ONLY and balances are DERIVED by
 *    folding entries (points.ts) — this store never writes a balance.
 *    The schema's balanceAfter column is deliberately left NULL so no
 *    stored number can ever be mistaken for the balance.
 *  - Referral rewards fire ONLY from qualifyReferral()'s verdict
 *    (referee's FIRST order, DELIVERED, referral still PENDING) and the
 *    reward ledger entries use referral-derived ids, so a replay hits
 *    the primary key instead of paying twice.
 *  - Affiliate commission is floored to poisha by the pure builder;
 *    PENDING on delivery, PAYABLE only after the return window, VOID
 *    when the order is returned / refunded / cancelled (refresh pass).
 *
 * Phase 1 (2026-12-11): flag-gated (module.loyalty OFF = no new
 * liability/binding/commission; reads/reversals still work), hooks
 * delegate to the money core in ./money-db.ts (merchandise-only
 * bases, programme config/snapshots, sourceKey exactly-once, atomic
 * referral reward). Foundation schema columns (sourceKey,
 * availableAt, qualifiedOrderId, reward split, commission
 * base/bps/adjustment) are now read/written for real.
 *
 * SCHEMA DRIFT (historical, resolved by the foundation schema):
 *  - Referral.qualifyingOrderId and Referral.rewardedAt have no exact
 *    columns: reward time persists in qualifiedAt; the qualifying
 *    order id does NOT persist (the reward EARN entries carry it as
 *    their orderId, so it is recoverable from the ledger). rewardPoints
 *    stores the TOTAL points granted (referrer + referee) at reward.
 *  - AffiliatePartner.phone is required + unique in the schema but
 *    absent from the TS type: createAffiliate takes it as a separate
 *    argument; reads drop it (the TS shape never had it).
 *  - AffiliateCommission keeps only amountPoisha (= commissionPoisha),
 *    status and payableAt: orderTotalPoisha / commissionBps do NOT
 *    persist (read back 0), and deliveredAt reads back as the row's
 *    createdAt — commissions are recorded at delivery, so they agree.
 *  - PointsLedgerEntry.kind stores the TS type verbatim (EARN /
 *    REDEEM / EXPIRE / ADJUST).
 */
import { prisma } from "@advance-ecommerce/db";
import { getOrderByIdOrNo } from "../orders/repository";
import {
  DEFAULT_LOYALTY_CONFIG,
  type AffiliateCommissionEntry,
  type AffiliatePartner,
  type LoyaltyConfig,
  type PointsLedgerEntry,
  type Referral,
} from "./types";
import { availableBalanceWithShield } from "./points";
import { affiliateCommissionStatus } from "./affiliate";
import { assertLoyaltyEnabled, isLoyaltyEnabled, LoyaltyDisabledError } from "./flag";
import {
  accrueLoyaltyForOrder,
  qualifyReferralReward,
  recordAffiliateCommission,
  rowToPointsEntry,
} from "./money-db";
import { canTransitionCommission } from "./programme";

type PointsRow = Awaited<ReturnType<typeof prisma.pointsLedgerEntry.findMany>>[number];
type ReferralRow = Awaited<ReturnType<typeof prisma.referral.findMany>>[number];
type PartnerRow = Awaited<ReturnType<typeof prisma.affiliatePartner.findMany>>[number];
type CommissionRow = Awaited<ReturnType<typeof prisma.affiliateCommission.findMany>>[number];

function rowToEntry(row: PointsRow): PointsLedgerEntry {
  return rowToPointsEntry(row);
}

function rowToReferral(row: ReferralRow): Referral {
  return {
    id: row.id,
    referrerCustomerId: row.referrerId,
    refereeCustomerId: row.refereeId,
    code: row.code,
    status: (["PENDING", "QUALIFIED", "REWARDED", "REJECTED", "VOID"].includes(row.status)
      ? row.status
      : "PENDING") as Referral["status"],
    qualifyingOrderId: row.qualifiedOrderId,
    createdAt: row.createdAt.toISOString(),
    rewardedAt: row.qualifiedAt?.toISOString() ?? null,
    holdUntil: row.holdUntil?.toISOString() ?? null,
    voidReason: row.voidReason,
    referrerRewardPoints: row.referrerRewardPoints,
    refereeRewardPoints: row.refereeRewardPoints,
  };
}

function rowToPartner(row: PartnerRow): AffiliatePartner {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    commissionBps: row.commissionBps,
    status: (["ACTIVE", "SUSPENDED", "PENDING", "REJECTED", "DISABLED"].includes(row.status)
      ? row.status
      : "PENDING") as AffiliatePartner["status"],
    createdAt: row.createdAt.toISOString(),
    phone: row.phone,
  };
}

function rowToCommission(row: CommissionRow): AffiliateCommissionEntry {
  return {
    id: row.id,
    partnerId: row.partnerId,
    orderId: row.orderId,
    orderTotalPoisha: row.basePoisha,
    commissionBps: row.commissionBpsSnapshot ?? 0,
    commissionPoisha: row.amountPoisha,
    basePoisha: row.basePoisha,
    adjustmentPoisha: row.adjustmentPoisha,
    sourceKey: row.sourceKey,
    payableAt: row.payableAt?.toISOString() ?? null,
    paidAt: row.paidAt?.toISOString() ?? null,
    status: (["PENDING", "PAYABLE", "PAID", "VOID"].includes(row.status)
      ? row.status
      : "PENDING") as AffiliateCommissionEntry["status"],
    deliveredAt: row.createdAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export interface LoyaltyMember {
  customerId: string;
  name: string;
  phone: string;
}

export class PrismaLoyaltyStore {
  /* ---------------- Points ledger (append-only) ---------------- */

  async listEntries(customerId: string): Promise<PointsLedgerEntry[]> {
    const rows = await prisma.pointsLedgerEntry.findMany({
      where: { customerId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(rowToEntry);
  }

  /** The most recent `take` entries, returned oldest-first (perf
   *  S2) — the tail of listEntries without loading the whole ledger.
   *  For a ledger shorter than `take` this is exactly listEntries. */
  async listRecentEntries(customerId: string, take: number): Promise<PointsLedgerEntry[]> {
    const rows = await prisma.pointsLedgerEntry.findMany({
      where: { customerId },
      orderBy: { createdAt: "desc" },
      take,
    });
    return rows.map(rowToEntry).reverse();
  }

  /** lifetimeEarnedPoints (points.ts) as one SQL aggregate (perf
   *  S2): Σ points over EARN / positive-ADJUST entries. Identical —
   *  the pure function is a filter + sum over the same predicate. */
  async getLifetimeEarnedPoints(customerId: string): Promise<number> {
    const agg = await prisma.pointsLedgerEntry.aggregate({
      where: { customerId, kind: { in: ["EARN", "ADJUST"] }, points: { gt: 0 } },
      _sum: { points: true },
    });
    return agg._sum.points ?? 0;
  }

  /**
   * availableBalance (points.ts) without loading the whole ledger
   * (perf S2): find U, the earliest lot-forming entry still
   * unexpired at `nowIso`. Everything before U folds into the FIFO
   * shield — the expired pool's remaining total, computed by a
   * clamped scalar fold over a SLIM head read (kind + points only:
   * lot-forming entries add; a negative entry removes at most what
   * the pool holds, because FIFO discards excess consumption — a
   * plain net sum would diverge there, as the S2 fuzz test proved).
   * Only the window from U on loads full rows. The window is
   * bounded by the points-expiry horizon in practice (plus any
   * never-expiring ADJUST lots) and never larger than the full
   * ledger. No unexpired lot ⇒ the balance is 0, exactly as the
   * full fold's expiry filter yields.
   */
  async getAvailableBalance(customerId: string, nowIso: string): Promise<number> {
    const now = new Date(nowIso);
    // Lot-forming mirrors foldLots' branch order: EARN always forms
    // a lot; ADJUST only when positive.
    const lotForming: {
      OR: Array<{ kind: "EARN" } | { kind: "ADJUST"; points: { gt: number } }>;
    } = {
      OR: [{ kind: "EARN" }, { kind: "ADJUST", points: { gt: 0 } }],
    };
    const earliest = await prisma.pointsLedgerEntry.findFirst({
      where: {
        customerId,
        AND: [
          lotForming,
          { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        ],
      },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    });
    if (earliest === null) return 0;
    const u = earliest.createdAt;
    const [headRows, windowRows] = await Promise.all([
      prisma.pointsLedgerEntry.findMany({
        where: { customerId, createdAt: { lt: u } },
        orderBy: { createdAt: "asc" },
        select: { kind: true, points: true },
      }),
      prisma.pointsLedgerEntry.findMany({
        where: { customerId, createdAt: { gte: u } },
        orderBy: { createdAt: "asc" },
      }),
    ]);
    let shield = 0;
    for (const e of headRows) {
      if (e.kind === "EARN" || (e.kind === "ADJUST" && e.points > 0)) {
        shield += e.points;
      } else if (e.points < 0) {
        shield = Math.max(0, shield + e.points);
      }
    }
    return availableBalanceWithShield(shield, windowRows.map(rowToEntry), nowIso);
  }

  /**
   * Append a ledger entry. Positive entries create liability and are
   * flag-gated (module.loyalty OFF ⇒ LoyaltyDisabledError); negative
   * entries (reversals, expiry, corrections) always land so existing
   * balances stay reversible while the module is off.
   */
  async appendEntry(entry: PointsLedgerEntry): Promise<PointsLedgerEntry> {
    if (entry.points > 0 && !(await isLoyaltyEnabled())) {
      throw new LoyaltyDisabledError("points credit");
    }
    const row = await prisma.pointsLedgerEntry.create({
      data: {
        ...(entry.id ? { id: entry.id } : {}),
        customerId: entry.customerId,
        kind: entry.type,
        points: entry.points,
        // balanceAfter deliberately NULL: balances are derived, never stored.
        reason: entry.reason,
        orderId: entry.orderId,
        expiresAt: entry.expiresAt ? new Date(entry.expiresAt) : null,
        availableAt: entry.availableAt ? new Date(entry.availableAt) : null,
        sourceKey: entry.sourceKey ?? null,
        metadata: (entry.metadata ?? undefined) as never,
      },
    });
    return rowToEntry(row);
  }

  /** Members = customers holding at least one ledger entry. */
  async listMembers(): Promise<LoyaltyMember[]> {
    const distinct = await prisma.pointsLedgerEntry.findMany({
      distinct: ["customerId"],
      select: { customerId: true },
      orderBy: { customerId: "asc" },
    });
    const ids = distinct.map((d) => d.customerId);
    if (ids.length === 0) return [];
    const customers = await prisma.customer.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, phone: true },
    });
    const byId = new Map(customers.map((c) => [c.id, c]));
    return ids.map((customerId) => ({
      customerId,
      name: byId.get(customerId)?.name ?? customerId,
      phone: byId.get(customerId)?.phone ?? "",
    }));
  }

  /* ---------------- Referrals ---------------- */

  async listReferrals(): Promise<Referral[]> {
    const rows = await prisma.referral.findMany({ orderBy: { createdAt: "asc" } });
    return rows.map(rowToReferral);
  }

  async getReferralByReferee(refereeCustomerId: string): Promise<Referral | undefined> {
    const row = await prisma.referral.findUnique({ where: { refereeId: refereeCustomerId } });
    return row ? rowToReferral(row) : undefined;
  }

  async createReferral(r: Referral): Promise<Referral> {
    await assertLoyaltyEnabled("referral binding");
    const row = await prisma.referral.create({
      data: {
        ...(r.id ? { id: r.id } : {}),
        referrerId: r.referrerCustomerId,
        refereeId: r.refereeCustomerId,
        code: r.code,
        status: r.status,
        rewardPoints: 0,
        qualifiedAt: r.rewardedAt ? new Date(r.rewardedAt) : null,
      },
    });
    return { ...rowToReferral(row), qualifyingOrderId: r.qualifyingOrderId };
  }

  async replaceReferral(r: Referral, rewardPoints: number): Promise<void> {
    // Granting a reward (QUALIFIED/REWARDED) creates liability;
    // voiding/rejecting is a safety write and always allowed.
    if (r.status === "QUALIFIED" || r.status === "REWARDED") {
      await assertLoyaltyEnabled("referral reward");
    }
    await prisma.referral.update({
      where: { id: r.id },
      data: {
        status: r.status,
        rewardPoints,
        qualifiedAt: r.rewardedAt ? new Date(r.rewardedAt) : null,
        qualifiedOrderId: r.qualifyingOrderId,
        holdUntil: r.holdUntil ? new Date(r.holdUntil) : null,
        voidReason: r.voidReason ?? null,
      },
    });
  }

  /* ---------------- Affiliate ---------------- */

  async listAffiliates(): Promise<AffiliatePartner[]> {
    const rows = await prisma.affiliatePartner.findMany({ orderBy: { createdAt: "asc" } });
    return rows.map(rowToPartner);
  }

  async createAffiliate(partner: AffiliatePartner, phone: string): Promise<AffiliatePartner> {
    await assertLoyaltyEnabled("affiliate partner creation");
    const row = await prisma.affiliatePartner.create({
      data: {
        ...(partner.id ? { id: partner.id } : {}),
        name: partner.name,
        phone,
        code: partner.code,
        commissionBps: partner.commissionBps,
        status: partner.status,
      },
    });
    return rowToPartner(row);
  }

  async listCommissions(partnerId?: string): Promise<AffiliateCommissionEntry[]> {
    const rows = await prisma.affiliateCommission.findMany({
      where: partnerId ? { partnerId } : {},
      orderBy: { createdAt: "asc" },
    });
    return rows.map(rowToCommission);
  }

  async appendCommission(
    entry: AffiliateCommissionEntry,
    payableAtIso: string | null,
  ): Promise<AffiliateCommissionEntry> {
    await assertLoyaltyEnabled("affiliate commission");
    const row = await prisma.affiliateCommission.create({
      data: {
        ...(entry.id ? { id: entry.id } : {}),
        partnerId: entry.partnerId,
        orderId: entry.orderId,
        amountPoisha: entry.commissionPoisha,
        basePoisha: entry.basePoisha ?? entry.orderTotalPoisha,
        commissionBpsSnapshot: entry.commissionBps || null,
        adjustmentPoisha: entry.adjustmentPoisha ?? 0,
        sourceKey: entry.sourceKey ?? null,
        status: entry.status,
        payableAt: payableAtIso ? new Date(payableAtIso) : null,
      },
    });
    return { ...rowToCommission(row), deliveredAt: entry.deliveredAt };
  }

  /**
   * Lifecycle transition on EXISTING commission liability — allowed
   * while the flag is OFF (VOID/maturation/payout of money already
   * earned), but illegal transitions (e.g. PAID → VOID) are refused:
   * paid money is corrected by adjustment rows, never rewritten.
   */
  async setCommissionStatus(id: string, status: AffiliateCommissionEntry["status"]): Promise<void> {
    const row = await prisma.affiliateCommission.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!row) throw new Error(`Affiliate commission ${id} not found`);
    if (row.status !== status && !canTransitionCommission(row.status, status)) {
      throw new Error(`Commission cannot move ${row.status} -> ${status}`);
    }
    await prisma.affiliateCommission.update({
      where: { id },
      data: { status, ...(status === "PAID" ? { paidAt: new Date() } : {}) },
    });
  }
}

/** Shared Prisma instance used by the loyalty API route. */
export const loyaltyStore = new PrismaLoyaltyStore();

/* ------------------------------------------------------------------ */
/* Delivered-order hooks (the order-paid/delivered funnel calls these; */
/* checkout itself does not consume them yet — same contract status    */
/* as pointsToDiscountPoisha).                                         */
/* ------------------------------------------------------------------ */

/**
 * EARN points for a delivered/collected order. Phase 1: delegates to
 * accrueLoyaltyForOrder — flag-gated, merchandise-only base (order's
 * frozen loyaltyEarnBasePoisha, else subtotal − discounts), programme
 * config/snapshot pricing, credit-basis checked, sourceKey
 * exactly-once. `orderTotalPoisha` is kept for signature compatibility
 * and is NO LONGER the earn base (shipping/tax never earn).
 * Coordinator: also call on collection events with collectedPoisha
 * when creditBasis is COLLECTED.
 */
export async function creditLoyaltyForDeliveredOrder(input: {
  customerId: string;
  orderId: string;
  orderTotalPoisha: number;
  nowIso: string;
  config?: LoyaltyConfig | unknown;
  merchandiseBasePoisha?: number;
  collectedPoisha?: number;
}): Promise<PointsLedgerEntry | null> {
  const result = await accrueLoyaltyForOrder({
    customerId: input.customerId,
    orderId: input.orderId,
    merchandiseBasePoisha: input.merchandiseBasePoisha,
    collectedPoisha: input.collectedPoisha,
    nowIso: input.nowIso,
    config: input.config,
  });
  return result.status === "CREDITED" || result.status === "ALREADY_CREDITED"
    ? result.entry
    : null;
}

/**
 * Fire the referral reward for the referee's first QUALIFYING
 * delivered order (atomic status + both ledger entries, hold period,
 * monthly cap, min-order and old-customer guards in money-db).
 * `isRefereeFirstOrder` is kept for signature compatibility; the
 * first-qualifying computation now happens inside the domain core,
 * so a cancelled first order no longer kills the referral.
 */
export async function qualifyReferralForDeliveredOrder(input: {
  refereeCustomerId: string;
  orderId: string;
  isRefereeFirstOrder: boolean;
  nowIso: string;
  config?: LoyaltyConfig | unknown;
  collectedPoisha?: number;
}): Promise<{ referral: Referral; referrerRewardPoints: number; refereeRewardPoints: number } | null> {
  const result = await qualifyReferralReward({
    refereeCustomerId: input.refereeCustomerId,
    orderId: input.orderId,
    collectedPoisha: input.collectedPoisha,
    nowIso: input.nowIso,
    config: input.config,
  });
  if (
    result.status !== "REWARDED" &&
    result.status !== "QUALIFIED_HELD" &&
    result.status !== "ALREADY_REWARDED"
  ) {
    return null;
  }
  const referral = await loyaltyStore.getReferralByReferee(input.refereeCustomerId);
  if (!referral) return null;
  return {
    referral,
    referrerRewardPoints: result.referrerRewardPoints,
    refereeRewardPoints: result.refereeRewardPoints,
  };
}

/**
 * Record the affiliate commission for a delivered/collected order.
 * Phase 1: merchandise-only base, order-time rate snapshot, partner
 * ACTIVE + self-purchase + channel-stacking guards, flag-gated.
 * Returns null when nothing was recorded (flag OFF, inactive partner,
 * self-purchase, basis not met, zero commission). `orderTotalPoisha`
 * is signature-compat only — never the commission base.
 */
export async function recordAffiliateCommissionForDelivery(input: {
  partnerId: string;
  orderId: string;
  orderTotalPoisha: number;
  commissionBps: number;
  deliveredAt: string;
  nowIso: string;
  config?: LoyaltyConfig | unknown;
  merchandiseBasePoisha?: number;
  collectedPoisha?: number;
}): Promise<AffiliateCommissionEntry | null> {
  const result = await recordAffiliateCommission({
    partnerId: input.partnerId,
    orderId: input.orderId,
    merchandiseBasePoisha: input.merchandiseBasePoisha,
    commissionBpsSnapshot: input.commissionBps > 0 ? input.commissionBps : undefined,
    collectedPoisha: input.collectedPoisha,
    nowIso: input.nowIso,
    config: input.config,
  });
  if (result.status !== "RECORDED" && result.status !== "ALREADY_RECORDED") return null;
  const rows = await loyaltyStore.listCommissions(input.partnerId);
  return rows.find((r) => r.id === result.commissionId) ?? {
    id: result.commissionId,
    partnerId: input.partnerId,
    orderId: input.orderId,
    orderTotalPoisha: result.basePoisha,
    commissionBps: result.commissionBps,
    commissionPoisha: result.amountPoisha,
    basePoisha: result.basePoisha,
    adjustmentPoisha: 0,
    status: "PENDING",
    deliveredAt: input.deliveredAt,
    createdAt: input.nowIso,
  };
}

/** Re-evaluate PENDING / PAYABLE commissions against live order state:
 *  VOID when the order was returned / refunded / cancelled, PAYABLE
 *  once the return window has passed with the order still DELIVERED.
 *  PAID rows are never touched. Existing-liability maturation, so it
 *  runs while the flag is OFF. Returns how many rows changed. */
export async function refreshAffiliateCommissionStatuses(input: {
  nowIso: string;
  config?: LoyaltyConfig;
}): Promise<{ updated: number }> {
  const config = input.config ?? DEFAULT_LOYALTY_CONFIG;
  const rows = await prisma.affiliateCommission.findMany({
    where: { status: { in: ["PENDING", "PAYABLE"] } },
  });
  let updated = 0;
  for (const row of rows) {
    const order = await getOrderByIdOrNo(row.orderId);
    if (!order) continue; // cannot judge — leave as recorded
    const target = affiliateCommissionStatus({
      orderStatus: order.status,
      deliveredAt: row.createdAt.toISOString(),
      nowIso: input.nowIso,
      config,
    });
    // A partially-adjusted commission whose kept value hit zero is
    // already VOID via adjustAffiliateCommissionForReturn; never
    // resurrect a VOID row here (status filter above excludes it).
    if (target !== row.status) {
      await loyaltyStore.setCommissionStatus(row.id, target);
      updated += 1;
    }
  }
  return { updated };
}
