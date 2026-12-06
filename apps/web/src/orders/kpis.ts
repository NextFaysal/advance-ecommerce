/**
 * Order KPI pack (doc 17, batch O8-2) — compact operational rates
 * computed from real rows, served by GET /api/v1/admin/orders/kpis.
 *
 * Every rate returns its numerator AND denominator next to the
 * percentage: a rate without its counts is a claim nobody can check.
 * ratePercent is null when the denominator is 0 (never NaN, never a
 * fabricated 0%).
 *
 * Definitions (range = Asia/Dhaka days [from, to], inclusive):
 *  - ordersCreated — Order rows created in range (deletedAt null).
 *  - confirmationRate — of the created cohort, the share that EVER
 *    reached CONFIRMED-or-beyond (an OrderStatusHistory row into any
 *    of CONFIRMED, PROCESSING, PACKED, SHIPPED, DELIVERED, FAILED,
 *    RETURN_REQUESTED, RETURNING, RETURNED, REFUNDED, EXCHANGED).
 *    "Ever" is deliberate: an order confirmed then cancelled was
 *    still confirmed work; cancelRate below counts it separately.
 *  - ordersDelivered — distinct orders with a DELIVERED history event
 *    in range (an event count, not a cohort).
 *  - deliverySuccessRate — ordersDelivered / distinct orders with a
 *    SHIPPED history event in range ("shipped-out").
 *  - averageOrderValuePoisha — Σ totalPoisha of the delivered-event
 *    orders / ordersDelivered.
 *  - returnRate — distinct orders with a Return in status COMPLETED
 *    whose updatedAt falls in range (COMPLETED is terminal, so
 *    updatedAt is the completion moment) / ordersDelivered.
 *  - advanceCollectionRate — of orders created in range with
 *    advanceRequiredPoisha > 0, the share with advanceSatisfiedAt set.
 *  - codCollectionRate — over COD orders delivered in range:
 *    Σ paidPoisha of their COD Payment rows (paidPoisha > 0, status
 *    not FAILED, deletedAt null — gross collected, before any refund)
 *    / Σ totalPoisha of those orders.
 *  - cancelRate — of the created cohort, the share with a CANCELLED
 *    history event (ever).
 */
import { prisma } from "@advance-ecommerce/db";
import { dhakaRangeUtc } from "@/lib/dhaka-date";
import type { OrderStatus } from "./types";

const CONFIRMED_OR_BEYOND: OrderStatus[] = [
  "CONFIRMED",
  "PROCESSING",
  "PACKED",
  "SHIPPED",
  "DELIVERED",
  "FAILED",
  "RETURN_REQUESTED",
  "RETURNING",
  "RETURNED",
  "REFUNDED",
  "EXCHANGED",
];

export interface KpiRate {
  numerator: number;
  denominator: number;
  /** Percentage with one decimal, or null when denominator is 0. */
  ratePercent: number | null;
}

function rate(numerator: number, denominator: number): KpiRate {
  return {
    numerator,
    denominator,
    ratePercent:
      denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null,
  };
}

export interface OrderKpis {
  range: { from: string; to: string };
  ordersCreated: number;
  ordersDelivered: number;
  confirmationRate: KpiRate;
  deliverySuccessRate: KpiRate;
  averageOrderValue: { totalPoisha: number; orders: number; averagePoisha: number | null };
  returnRate: KpiRate;
  advanceCollectionRate: KpiRate;
  codCollectionRate: KpiRate & { collectedPoisha: number; duePoisha: number };
  cancelRate: KpiRate;
}

async function distinctOrderIds(
  rows: Promise<Array<{ orderId: string }>>,
): Promise<string[]> {
  const list = await rows;
  return [...new Set(list.map((r) => r.orderId))];
}

export async function getOrderKpis(fromYmd: string, toYmd: string): Promise<OrderKpis> {
  const { startUtc, endUtc } = dhakaRangeUtc(fromYmd, toYmd);
  const inRange = { gte: startUtc, lte: endUtc };

  // Perf (2026-12-06): KPI semantics preserved EXACTLY — only the
  // data transfer shrank. The created cohort is fetched ids-only;
  // the advance rate is two COUNT queries over the same cohort
  // predicate (created in range, advanceRequiredPoisha > 0, and of
  // those the ones with advanceSatisfiedAt set) instead of filtering
  // full rows in JS; and the event-based distinct-order counts come
  // from groupBy [to, orderId] — one row per (order, status) pair,
  // counted in JS — instead of streaming every matching history row.
  // The delivered-cohort money read and the payment aggregate below
  // are unchanged.
  const created = await prisma.order.findMany({
    where: { createdAt: inRange, deletedAt: null },
    select: { id: true },
  });
  const createdIds = created.map((o) => o.id);

  const [
    advanceRequiredCount,
    advanceSatisfiedCount,
    cohortGroups,
    eventGroups,
    returnedOrderIds,
  ] = await Promise.all([
    prisma.order.count({
      where: { createdAt: inRange, deletedAt: null, advanceRequiredPoisha: { gt: 0 } },
    }),
    prisma.order.count({
      where: {
        createdAt: inRange,
        deletedAt: null,
        advanceRequiredPoisha: { gt: 0 },
        advanceSatisfiedAt: { not: null },
      },
    }),
    createdIds.length
      ? prisma.orderStatusHistory.groupBy({
          by: ["to", "orderId"],
          where: {
            orderId: { in: createdIds },
            to: { in: [...CONFIRMED_OR_BEYOND, "CANCELLED"] as OrderStatus[] },
          },
        })
      : Promise.resolve([] as Array<{ to: OrderStatus; orderId: string }>),
    prisma.orderStatusHistory.groupBy({
      by: ["to", "orderId"],
      where: { to: { in: ["DELIVERED", "SHIPPED"] as OrderStatus[] }, createdAt: inRange },
    }),
    distinctOrderIds(
      prisma.return.findMany({
        where: { status: "COMPLETED", updatedAt: inRange, deletedAt: null },
        select: { orderId: true },
        distinct: ["orderId"],
      }),
    ),
  ]);

  const confirmedIdSet = new Set<string>();
  const cancelledIdSet = new Set<string>();
  for (const g of cohortGroups) {
    if (g.to === "CANCELLED") cancelledIdSet.add(g.orderId);
    else confirmedIdSet.add(g.orderId);
  }
  const confirmedIds = [...confirmedIdSet];
  const cancelledIds = [...cancelledIdSet];
  const deliveredIdSet = new Set<string>();
  const shippedIdSet = new Set<string>();
  for (const g of eventGroups) {
    if (g.to === "DELIVERED") deliveredIdSet.add(g.orderId);
    else shippedIdSet.add(g.orderId);
  }
  const deliveredIds = [...deliveredIdSet];
  const shippedIds = [...shippedIdSet];

  const deliveredOrders = deliveredIds.length
    ? await prisma.order.findMany({
        where: { id: { in: deliveredIds } },
        select: { id: true, totalPoisha: true, paymentMethod: true },
      })
    : [];
  const deliveredTotalPoisha = deliveredOrders.reduce((s, o) => s + o.totalPoisha, 0);

  const codDelivered = deliveredOrders.filter((o) => o.paymentMethod === "COD");
  const codDuePoisha = codDelivered.reduce((s, o) => s + o.totalPoisha, 0);
  let codCollectedPoisha = 0;
  if (codDelivered.length > 0) {
    const agg = await prisma.payment.aggregate({
      where: {
        orderId: { in: codDelivered.map((o) => o.id) },
        method: "COD",
        paidPoisha: { gt: 0 },
        status: { not: "FAILED" },
        deletedAt: null,
      },
      _sum: { paidPoisha: true },
    });
    codCollectedPoisha = agg._sum.paidPoisha ?? 0;
  }

  return {
    range: { from: fromYmd, to: toYmd },
    ordersCreated: created.length,
    ordersDelivered: deliveredIds.length,
    confirmationRate: rate(confirmedIds.length, created.length),
    deliverySuccessRate: rate(deliveredIds.length, shippedIds.length),
    averageOrderValue: {
      totalPoisha: deliveredTotalPoisha,
      orders: deliveredIds.length,
      averagePoisha:
        deliveredIds.length > 0
          ? Math.round(deliveredTotalPoisha / deliveredIds.length)
          : null,
    },
    returnRate: rate(returnedOrderIds.length, deliveredIds.length),
    advanceCollectionRate: rate(advanceSatisfiedCount, advanceRequiredCount),
    codCollectionRate: {
      ...rate(codCollectedPoisha, codDuePoisha),
      collectedPoisha: codCollectedPoisha,
      duePoisha: codDuePoisha,
    },
    cancelRate: rate(cancelledIds.length, created.length),
  };
}
