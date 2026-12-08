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

export async function getOrderKpis(fromYmd: string, toYmd: string): Promise<OrderKpis> {
  const { startUtc, endUtc } = dhakaRangeUtc(fromYmd, toYmd);
  const inRange = { gte: startUtc, lte: endUtc };

  // Perf S2: every figure is now a SQL count / groupBy-length / _sum
  // aggregate issued in ONE parallel round — no id lists cross the
  // wire and no query waits on another. Semantics preserved EXACTLY:
  //  - The created cohort is a COUNT over the same predicate the old
  //    ids-only findMany used (created in range, deletedAt null).
  //  - "Ever reached" confirmed/cancelled counts group history rows
  //    by orderId under an ORDER-relation filter (created in range,
  //    not deleted) — the same set the old code built from its
  //    created-id list with `orderId: { in: createdIds }`, still
  //    with NO date filter on the history rows themselves, and an
  //    order may still count in both sets.
  //  - Delivered/shipped counts group history by orderId over the
  //    event's own date window, exactly the old eventGroups sets.
  //  - The delivered money sums use `history: { some: <DELIVERED
  //    event in range> }` — the old delivered-id set — and keep the
  //    old quirk of NOT excluding soft-deleted orders (the old read
  //    fetched them by id unfiltered); the COD payment aggregate
  //    keeps its deletedAt filter and adds the order-side COD +
  //    delivered filters in place of the id list.
  const createdFilter = { createdAt: inRange, deletedAt: null };
  const deliveredEvent = { to: "DELIVERED" as OrderStatus, createdAt: inRange };

  const [
    ordersCreated,
    advanceRequiredCount,
    advanceSatisfiedCount,
    confirmedGroups,
    cancelledGroups,
    deliveredGroups,
    shippedGroups,
    returnedGroups,
    deliveredAgg,
    codDueAgg,
    codPaidAgg,
  ] = await Promise.all([
    prisma.order.count({ where: createdFilter }),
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
    prisma.orderStatusHistory.groupBy({
      by: ["orderId"],
      where: { to: { in: [...CONFIRMED_OR_BEYOND] }, order: createdFilter },
    }),
    prisma.orderStatusHistory.groupBy({
      by: ["orderId"],
      where: { to: "CANCELLED", order: createdFilter },
    }),
    prisma.orderStatusHistory.groupBy({ by: ["orderId"], where: deliveredEvent }),
    prisma.orderStatusHistory.groupBy({
      by: ["orderId"],
      where: { to: "SHIPPED", createdAt: inRange },
    }),
    prisma.return.groupBy({
      by: ["orderId"],
      where: { status: "COMPLETED", updatedAt: inRange, deletedAt: null },
    }),
    prisma.order.aggregate({
      _sum: { totalPoisha: true },
      where: { history: { some: deliveredEvent } },
    }),
    prisma.order.aggregate({
      _sum: { totalPoisha: true },
      where: { paymentMethod: "COD", history: { some: deliveredEvent } },
    }),
    prisma.payment.aggregate({
      _sum: { paidPoisha: true },
      where: {
        method: "COD",
        paidPoisha: { gt: 0 },
        status: { not: "FAILED" },
        deletedAt: null,
        order: { paymentMethod: "COD", history: { some: deliveredEvent } },
      },
    }),
  ]);

  const confirmedCount = confirmedGroups.length;
  const cancelledCount = cancelledGroups.length;
  const deliveredCount = deliveredGroups.length;
  const shippedCount = shippedGroups.length;
  const deliveredTotalPoisha = deliveredAgg._sum.totalPoisha ?? 0;
  const codDuePoisha = codDueAgg._sum.totalPoisha ?? 0;
  const codCollectedPoisha = codPaidAgg._sum.paidPoisha ?? 0;

  return {
    range: { from: fromYmd, to: toYmd },
    ordersCreated,
    ordersDelivered: deliveredCount,
    confirmationRate: rate(confirmedCount, ordersCreated),
    deliverySuccessRate: rate(deliveredCount, shippedCount),
    averageOrderValue: {
      totalPoisha: deliveredTotalPoisha,
      orders: deliveredCount,
      averagePoisha:
        deliveredCount > 0 ? Math.round(deliveredTotalPoisha / deliveredCount) : null,
    },
    returnRate: rate(returnedGroups.length, deliveredCount),
    advanceCollectionRate: rate(advanceSatisfiedCount, advanceRequiredCount),
    codCollectionRate: {
      ...rate(codCollectedPoisha, codDuePoisha),
      collectedPoisha: codCollectedPoisha,
      duePoisha: codDuePoisha,
    },
    cancelRate: rate(cancelledCount, ordersCreated),
  };
}
