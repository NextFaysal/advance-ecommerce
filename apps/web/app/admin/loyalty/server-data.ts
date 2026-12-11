/**
 * Loyalty / referral / affiliate admin — shared server data loader.
 *
 * Used by the admin page (RSC) and the admin API routes so both read
 * the SAME numbers. Everything is derived from the real tables:
 *  - member balances fold the append-only PointsLedgerEntry ledger
 *    (available / held / lifetime via src/loyalty/points.ts) and the
 *    redeem value prices at the LIVE programme config
 *    (loadProgrammeConfig — settings-backed), never a hardcoded
 *    DEFAULT;
 *  - referral rewards shown are the ACTUAL frozen split on the row
 *    (referrerRewardPoints / refereeRewardPoints), with hold-until,
 *    void reason and clawed-back points from the ledger;
 *  - affiliate payable value is amountPoisha + adjustmentPoisha
 *    (partial returns / PAID corrections), never amount alone.
 *
 * PERMISSIONS (Phase 2): dedicated pair added by the coordinator
 * to the RBAC catalogue/seed/backfill — `loyalty.view` for the
 * page and GET reports, `loyalty.manage` for every mutation
 * (points adjust, referral void, affiliate CRUD/rate/PIN,
 * commission override/void, payout decisions). Money actions no
 * longer ride on `marketing.coupon`.
 *
 * FLAG RULE (Phase 1): module.loyalty OFF ⇒ no NEW liability —
 * positive points grants, affiliate creation/activation and
 * commission increases are blocked in the routes. Reads,
 * corrections, voids, profile/rate edits (future orders only),
 * PIN resets and payout decisions on existing liability always
 * work.
 */
import { prisma } from "@advance-ecommerce/db";
import { loadProgrammeConfig, type ProgrammeConfig } from "@/loyalty/config";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import { rowToPointsEntry } from "@/loyalty/money-db";
import {
  availableBalance,
  heldBalance,
  lifetimeEarnedPoints,
} from "@/loyalty/points";
import { customerTierForLifetimePoints } from "@/loyalty/tier";
import { loadCustomerTierLadder } from "@/loyalty/tier-server";
import { dhakaMonthRange } from "@/loyalty/programme";
import { maskPhone } from "@/checkout/validation";
import type { PermissionKey } from "@/lib/rbac";

export const LOYALTY_READ_PERMISSION: PermissionKey = "loyalty.view";
export const LOYALTY_MANAGE_PERMISSION: PermissionKey = "loyalty.manage";

export interface LoyaltyMemberRow {
  customerId: string;
  name: string;
  phone: string;
  available: number;
  held: number;
  lifetime: number;
  tierId: string;
  tierLabelBn: string;
  tierLabelEn: string;
  redeemValuePoisha: number;
  lastEntryAt: string | null;
}

export interface ReferralRow {
  id: string;
  code: string;
  status: string;
  referrerId: string;
  referrerName: string;
  referrerPhone: string;
  refereeId: string;
  refereeName: string;
  refereePhone: string;
  qualifyingOrderId: string | null;
  qualifyingOrderNo: string | null;
  qualifyingOrderStatus: string | null;
  referrerRewardPoints: number;
  refereeRewardPoints: number;
  clawedPoints: number;
  holdUntil: string | null;
  voidReason: string | null;
  createdAt: string;
  qualifiedAt: string | null;
  /** Fraud indicators (only what the data actually supports). */
  fraud: {
    samePhone: boolean;
    refereeDeliveredBeforeBinding: boolean;
    referrerBindings24h: number;
    referrerBindings30d: number;
    velocityDayExceeded: boolean;
    velocityMonthExceeded: boolean;
    referrerRewardedThisMonth: number;
    monthlyCapReached: boolean;
  };
}

export interface AffiliateRow {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  code: string;
  slug: string | null;
  commissionBps: number;
  status: string;
  payoutMethod: string | null;
  /** Only exposed to manage-permission holders. */
  payoutAccountNote: string | null;
  applicationNote: string | null;
  rejectionReason: string | null;
  portalPinSet: boolean;
  approvedAt: string | null;
  suspendedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  clicks: number;
  convertedClicks: number;
  commissionOrders: number;
  basePoisha: number;
  pendingPoisha: number;
  payablePoisha: number;
  paidPoisha: number;
  voidPoisha: number;
  adjustmentsPoisha: number;
}

export interface CommissionRow {
  id: string;
  partnerId: string;
  partnerName: string;
  orderId: string;
  orderNo: string | null;
  basePoisha: number;
  commissionBps: number | null;
  amountPoisha: number;
  adjustmentPoisha: number;
  netPoisha: number;
  status: string;
  payableAt: string | null;
  paidAt: string | null;
  payoutRequestId: string | null;
  createdAt: string;
}

export interface PayoutRow {
  id: string;
  partnerId: string;
  partnerName: string;
  amountPoisha: number;
  method: string;
  accountNote: string | null;
  status: string;
  note: string | null;
  decidedAt: string | null;
  paidAt: string | null;
  createdAt: string;
  commissionCount: number;
}

export interface LoyaltyAdminData {
  config: ProgrammeConfig;
  flagOn: boolean;
  members: LoyaltyMemberRow[];
  totalMembers: number;
  referrals: ReferralRow[];
  totalReferrals: number;
  affiliates: AffiliateRow[];
  commissions: CommissionRow[];
  payouts: PayoutRow[];
  totals: {
    availablePoints: number;
    heldPoints: number;
    pointsLiabilityPoisha: number;
    pendingPoisha: number;
    payablePoisha: number;
    paidPoisha: number;
    pendingPayoutRequests: number;
  };
}

const MEMBER_LIMIT = 200;
const REFERRAL_LIMIT = 200;
const COMMISSION_LIMIT = 100;
const PAYOUT_LIMIT = 100;

export async function loadLoyaltyAdminData(
  viewerPermissions: readonly string[],
): Promise<LoyaltyAdminData> {
  const canManage = viewerPermissions.includes(LOYALTY_MANAGE_PERMISSION);
  const canSeeFullPhone = viewerPermissions.includes("customers.view_full_phone");
  const phone = (p: string | null | undefined) =>
    !p ? "" : canSeeFullPhone ? p : maskPhone(p);
  const now = new Date();
  const nowIso = now.toISOString();

  const [config, flagOn] = await Promise.all([loadProgrammeConfig(), isLoyaltyEnabled()]);

  /* ---------------- Members (ledger fold) ---------------- */
  const memberGroups = await prisma.pointsLedgerEntry.groupBy({
    by: ["customerId"],
    _max: { createdAt: true },
  });
  const totalMembers = memberGroups.length;
  const memberIds = memberGroups
    .sort((a, b) => (b._max.createdAt?.getTime() ?? 0) - (a._max.createdAt?.getTime() ?? 0))
    .slice(0, MEMBER_LIMIT)
    .map((g) => g.customerId);

  const [memberCustomers, memberEntries] = await Promise.all([
    memberIds.length
      ? prisma.customer.findMany({
          where: { id: { in: memberIds } },
          select: { id: true, name: true, phone: true },
        })
      : Promise.resolve([]),
    memberIds.length
      ? prisma.pointsLedgerEntry.findMany({
          where: { customerId: { in: memberIds } },
          orderBy: { createdAt: "asc" },
        })
      : Promise.resolve([]),
  ]);
  const customerById = new Map(memberCustomers.map((c) => [c.id, c]));
  const entriesByCustomer = new Map<string, ReturnType<typeof rowToPointsEntry>[]>();
  for (const row of memberEntries) {
    const list = entriesByCustomer.get(row.customerId) ?? [];
    list.push(rowToPointsEntry(row));
    entriesByCustomer.set(row.customerId, list);
  }
  const tierLadder = await loadCustomerTierLadder();
  const members: LoyaltyMemberRow[] = memberIds.map((customerId) => {
    const entries = entriesByCustomer.get(customerId) ?? [];
    const available = availableBalance(entries, nowIso);
    const lifetime = lifetimeEarnedPoints(entries);
    const tier = customerTierForLifetimePoints(lifetime, tierLadder);
    const customer = customerById.get(customerId);
    return {
      customerId,
      name: customer?.name ?? customerId,
      phone: phone(customer?.phone),
      available,
      held: heldBalance(entries, nowIso),
      lifetime,
      tierId: tier.id,
      tierLabelBn: tier.labelBn,
      tierLabelEn: tier.labelEn,
      redeemValuePoisha: available * config.loyalty.redeemPoishaPerPoint,
      lastEntryAt: entries.length ? entries[entries.length - 1].createdAt : null,
    };
  });
  members.sort((a, b) => b.available - a.available || b.lifetime - a.lifetime);

  /* ---------------- Referrals + fraud indicators ---------------- */
  const [referralRows, totalReferrals] = await Promise.all([
    prisma.referral.findMany({ orderBy: { createdAt: "desc" }, take: REFERRAL_LIMIT }),
    prisma.referral.count(),
  ]);
  const referralCustomerIds = [
    ...new Set(referralRows.flatMap((r) => [r.referrerId, r.refereeId])),
  ];
  const qualifyingOrderIds = [
    ...new Set(referralRows.map((r) => r.qualifiedOrderId).filter((v): v is string => !!v)),
  ];
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000);
  const dhakaMonth = dhakaMonthRange(now);
  const [
    referralCustomers,
    qualifyingOrders,
    bindings24h,
    bindings30d,
    rewardedThisMonth,
    clawbackEntries,
    refereeDelivered,
  ] = await Promise.all([
    referralCustomerIds.length
      ? prisma.customer.findMany({
          where: { id: { in: referralCustomerIds } },
          select: { id: true, name: true, phone: true },
        })
      : Promise.resolve([]),
    qualifyingOrderIds.length
      ? prisma.order.findMany({
          where: { id: { in: qualifyingOrderIds } },
          select: { id: true, orderNo: true, status: true },
        })
      : Promise.resolve([]),
    prisma.referral.groupBy({
      by: ["referrerId"],
      where: { createdAt: { gte: dayAgo } },
      _count: { _all: true },
    }),
    prisma.referral.groupBy({
      by: ["referrerId"],
      where: { createdAt: { gte: monthAgo } },
      _count: { _all: true },
    }),
    prisma.referral.groupBy({
      by: ["referrerId"],
      where: {
        status: { in: ["QUALIFIED", "REWARDED"] },
        qualifiedAt: { gte: dhakaMonth.start, lt: dhakaMonth.end },
      },
      _count: { _all: true },
    }),
    referralRows.length
      ? prisma.pointsLedgerEntry.findMany({
          where: {
            OR: referralRows.flatMap((r) => [
              { sourceKey: { startsWith: `referral:clawback:${r.id}:` } },
              { sourceKey: { startsWith: `referral:void:${r.id}:` } },
            ]),
          },
          select: { points: true, sourceKey: true },
        })
      : Promise.resolve([]),
    referralRows.length
      ? prisma.order.findMany({
          where: {
            customerId: { in: [...new Set(referralRows.map((r) => r.refereeId))] },
            status: "DELIVERED",
            deletedAt: null,
          },
          select: { customerId: true, createdAt: true },
        })
      : Promise.resolve([]),
  ]);
  const referralCustomerById = new Map(referralCustomers.map((c) => [c.id, c]));
  const orderById = new Map(qualifyingOrders.map((o) => [o.id, o]));
  const countByReferrer = (rows: { referrerId: string; _count: { _all: number } }[]) =>
    new Map(rows.map((r) => [r.referrerId, r._count._all]));
  const bindings24hBy = countByReferrer(bindings24h);
  const bindings30dBy = countByReferrer(bindings30d);
  const rewardedMonthBy = countByReferrer(rewardedThisMonth);
  const clawedByReferral = new Map<string, number>();
  for (const e of clawbackEntries) {
    const m = e.sourceKey?.match(/^referral:(?:clawback|void):([^:]+):/);
    if (m) clawedByReferral.set(m[1], (clawedByReferral.get(m[1]) ?? 0) + Math.abs(e.points));
  }
  const earliestDeliveredByReferee = new Map<string, Date>();
  for (const o of refereeDelivered) {
    const prev = earliestDeliveredByReferee.get(o.customerId);
    if (!prev || o.createdAt < prev) earliestDeliveredByReferee.set(o.customerId, o.createdAt);
  }

  const referrals: ReferralRow[] = referralRows.map((r) => {
    const referrer = referralCustomerById.get(r.referrerId);
    const referee = referralCustomerById.get(r.refereeId);
    const order = r.qualifiedOrderId ? orderById.get(r.qualifiedOrderId) : undefined;
    const b24 = bindings24hBy.get(r.referrerId) ?? 0;
    const b30 = bindings30dBy.get(r.referrerId) ?? 0;
    const rewarded = rewardedMonthBy.get(r.referrerId) ?? 0;
    const earliest = earliestDeliveredByReferee.get(r.refereeId);
    return {
      id: r.id,
      code: r.code,
      status: r.status,
      referrerId: r.referrerId,
      referrerName: referrer?.name ?? r.referrerId,
      referrerPhone: phone(referrer?.phone),
      refereeId: r.refereeId,
      refereeName: referee?.name ?? r.refereeId,
      refereePhone: phone(referee?.phone),
      qualifyingOrderId: r.qualifiedOrderId,
      qualifyingOrderNo: order?.orderNo ?? null,
      qualifyingOrderStatus: order?.status ?? null,
      referrerRewardPoints: r.referrerRewardPoints,
      refereeRewardPoints: r.refereeRewardPoints,
      clawedPoints: clawedByReferral.get(r.id) ?? 0,
      holdUntil: r.holdUntil?.toISOString() ?? null,
      voidReason: r.voidReason,
      createdAt: r.createdAt.toISOString(),
      qualifiedAt: r.qualifiedAt?.toISOString() ?? null,
      fraud: {
        samePhone: !!referrer?.phone && referrer.phone === referee?.phone,
        refereeDeliveredBeforeBinding: !!earliest && earliest < r.createdAt,
        referrerBindings24h: b24,
        referrerBindings30d: b30,
        velocityDayExceeded:
          config.referral.maxBindingsPerDay > 0 && b24 > config.referral.maxBindingsPerDay,
        velocityMonthExceeded:
          config.referral.maxBindingsPerMonth > 0 && b30 > config.referral.maxBindingsPerMonth,
        referrerRewardedThisMonth: rewarded,
        monthlyCapReached:
          config.referral.monthlyCap > 0 && rewarded >= config.referral.monthlyCap,
      },
    };
  });

  /* ---------------- Affiliates + commissions + payouts ---------------- */
  const [partnerRows, clickGroups, convertedGroups, commissionAgg, commissionRows, payoutRows] =
    await Promise.all([
      prisma.affiliatePartner.findMany({ orderBy: { createdAt: "desc" } }),
      prisma.affiliateClick.groupBy({ by: ["partnerId"], _count: { _all: true } }),
      prisma.affiliateClick.groupBy({
        by: ["partnerId"],
        where: { convertedOrderId: { not: null } },
        _count: { _all: true },
      }),
      prisma.affiliateCommission.groupBy({
        by: ["partnerId", "status"],
        _count: { _all: true },
        _sum: { amountPoisha: true, adjustmentPoisha: true, basePoisha: true },
      }),
      prisma.affiliateCommission.findMany({
        orderBy: { createdAt: "desc" },
        take: COMMISSION_LIMIT,
      }),
      prisma.affiliatePayoutRequest.findMany({
        orderBy: { createdAt: "desc" },
        take: PAYOUT_LIMIT,
        include: { _count: { select: { commissions: true } } },
      }),
    ]);

  const clicksBy = new Map(clickGroups.map((g) => [g.partnerId, g._count._all]));
  const convertedBy = new Map(convertedGroups.map((g) => [g.partnerId, g._count._all]));
  interface Agg {
    orders: number;
    base: number;
    adjustments: number;
    byStatus: Record<string, number>;
  }
  const aggByPartner = new Map<string, Agg>();
  for (const g of commissionAgg) {
    const agg = aggByPartner.get(g.partnerId) ?? {
      orders: 0,
      base: 0,
      adjustments: 0,
      byStatus: {},
    };
    agg.orders += g._count._all;
    agg.base += g._sum.basePoisha ?? 0;
    agg.adjustments += g._sum.adjustmentPoisha ?? 0;
    agg.byStatus[g.status] =
      (agg.byStatus[g.status] ?? 0) +
      (g._sum.amountPoisha ?? 0) +
      (g._sum.adjustmentPoisha ?? 0);
    aggByPartner.set(g.partnerId, agg);
  }
  const partnerNameById = new Map(partnerRows.map((p) => [p.id, p.name]));

  const affiliates: AffiliateRow[] = partnerRows.map((p) => {
    const agg = aggByPartner.get(p.id);
    return {
      id: p.id,
      name: p.name,
      phone: phone(p.phone),
      email: p.email,
      code: p.code,
      slug: p.slug,
      commissionBps: p.commissionBps,
      status: p.status,
      payoutMethod: p.payoutMethod,
      payoutAccountNote: canManage ? p.payoutAccountNote : null,
      applicationNote: p.applicationNote,
      rejectionReason: p.rejectionReason,
      portalPinSet: !!p.portalPinHash,
      approvedAt: p.approvedAt?.toISOString() ?? null,
      suspendedAt: p.suspendedAt?.toISOString() ?? null,
      deletedAt: p.deletedAt?.toISOString() ?? null,
      createdAt: p.createdAt.toISOString(),
      clicks: clicksBy.get(p.id) ?? 0,
      convertedClicks: convertedBy.get(p.id) ?? 0,
      commissionOrders: agg?.orders ?? 0,
      basePoisha: agg?.base ?? 0,
      pendingPoisha: agg?.byStatus["PENDING"] ?? 0,
      payablePoisha: agg?.byStatus["PAYABLE"] ?? 0,
      paidPoisha: agg?.byStatus["PAID"] ?? 0,
      voidPoisha: agg?.byStatus["VOID"] ?? 0,
      adjustmentsPoisha: agg?.adjustments ?? 0,
    };
  });

  const commissionOrderIds = [...new Set(commissionRows.map((c) => c.orderId))];
  const commissionOrders = commissionOrderIds.length
    ? await prisma.order.findMany({
        where: { id: { in: commissionOrderIds } },
        select: { id: true, orderNo: true },
      })
    : [];
  const commissionOrderNoById = new Map(commissionOrders.map((o) => [o.id, o.orderNo]));
  const commissions: CommissionRow[] = commissionRows.map((c) => ({
    id: c.id,
    partnerId: c.partnerId,
    partnerName: partnerNameById.get(c.partnerId) ?? c.partnerId,
    orderId: c.orderId,
    orderNo: commissionOrderNoById.get(c.orderId) ?? null,
    basePoisha: c.basePoisha,
    commissionBps: c.commissionBpsSnapshot,
    amountPoisha: c.amountPoisha,
    adjustmentPoisha: c.adjustmentPoisha,
    netPoisha: c.amountPoisha + c.adjustmentPoisha,
    status: c.status,
    payableAt: c.payableAt?.toISOString() ?? null,
    paidAt: c.paidAt?.toISOString() ?? null,
    payoutRequestId: c.payoutRequestId,
    createdAt: c.createdAt.toISOString(),
  }));

  const payouts: PayoutRow[] = payoutRows.map((p) => ({
    id: p.id,
    partnerId: p.partnerId,
    partnerName: partnerNameById.get(p.partnerId) ?? p.partnerId,
    amountPoisha: p.amountPoisha,
    method: p.method,
    accountNote: canManage ? p.accountNote : null,
    status: p.status,
    note: p.note,
    decidedAt: p.decidedAt?.toISOString() ?? null,
    paidAt: p.paidAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
    commissionCount: p._count.commissions,
  }));

  const availablePoints = members.reduce((s, m) => s + m.available, 0);
  const heldPoints = members.reduce((s, m) => s + m.held, 0);
  return {
    config,
    flagOn,
    members,
    totalMembers,
    referrals,
    totalReferrals,
    affiliates,
    commissions,
    payouts,
    totals: {
      availablePoints,
      heldPoints,
      pointsLiabilityPoisha:
        (availablePoints + heldPoints) * config.loyalty.redeemPoishaPerPoint,
      pendingPoisha: affiliates.reduce((s, a) => s + a.pendingPoisha, 0),
      payablePoisha: affiliates.reduce((s, a) => s + a.payablePoisha, 0),
      paidPoisha: affiliates.reduce((s, a) => s + a.paidPoisha, 0),
      pendingPayoutRequests: payouts.filter((p) => p.status === "PENDING").length,
    },
  };
}
