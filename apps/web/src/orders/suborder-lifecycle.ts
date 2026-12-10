/**
 * Sub-order lifecycle orchestration — Phase 5.
 *
 * Server-side companion to the pure derivation in
 * suborder-derivation.ts:
 *  - read model: per-seller parcels for admin (with commission
 *    state) and customer/track surfaces (commission stripped);
 *  - reconcileParentOrderFromSubOrders: walk the parent order
 *    FORWARD to the status its slices justify, through the existing
 *    applyOrderTransition funnel only (state machine, gates, hooks,
 *    automation, email/push all keep their single authority — this
 *    module never writes Order.status itself);
 *  - interveneSubOrder: staff force-status / reassign-to-house /
 *    cancel-slice, each reason-required + audited + noted on the
 *    order timeline, with stock release and refund recording for a
 *    cancelled/returned slice and commission void/clawback handled
 *    by the reversal hooks' cumulative target.
 *
 * WIRING (callers): admin sub-orders API (intervention), the
 * delivered/collection/reversal hooks (reconcile + convergence).
 * Vendor-fulfilment and shipping paths that move a slice status or
 * stamp parcel COD should call runSubOrderProgrammeHooks(orderId)
 * from delivered-hooks.ts after their write — it reconciles the
 * parent and releases that slice's commission.
 *
 * Orders without slices: every function here is a no-op / empty
 * read, so flags-OFF installs see zero change.
 */
import { prisma } from "@advance-ecommerce/db";
import { writeAudit } from "../lib/audit";
import { lineTotalPoisha, qtyNumber } from "../lib/quantity";
import { allocateCollectedToSubOrders, loadOrderMoneyContext, runSubOrderProgrammeHooks } from "./delivered-hooks";
import { createRefund, type RefundMethod } from "./refunds";
import { applyOrderTransition } from "./repository";
import { runProgrammeReversalHooks, SUBORDER_REFUND_MARKER } from "./reversal-hooks";
import { ORDER_TRANSITIONS } from "./state-machine";
import {
  deriveParentFromSubOrders,
  FORCEABLE_SUB_ORDER_STATUSES,
  type SubOrderDerivation,
} from "./suborder-derivation";
import type { OrderStatus } from "./types";

/* ------------------------------------------------------------------ */
/* Read model                                                          */
/* ------------------------------------------------------------------ */

export interface SubOrderParcelItem {
  orderItemId: string;
  productName: string;
  sku: string;
  quantity: number;
  unitPricePoisha: number;
  lineTotalPoisha: number;
  /** Quantity on completed/closed RMA returns for this line. */
  returnedQuantity: number;
}

export interface SubOrderParcelView {
  id: string;
  subOrderNo: string;
  status: string;
  /** NULL = house / own-stock slice. */
  vendorId: string | null;
  vendorName: string | null;
  items: SubOrderParcelItem[];
  subtotalPoisha: number;
  discountPoisha: number;
  shippingPoisha: number;
  codFeePoisha: number;
  taxPoisha: number;
  totalPoisha: number;
  codCollectedPoisha: number;
  /** Still to collect for this parcel (0 once delivered+collected
   *  or the slice ended cancelled/returned). */
  codDuePoisha: number;
  courier: string | null;
  trackingId: string | null;
  shipment: {
    id: string;
    provider: string;
    trackingId: string | null;
    status: string;
    codAmountPoisha: number;
  } | null;
  packedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  /** Admin only — stripped from the customer projection. */
  commission: {
    status: string;
    basePoisha: number;
    commissionBps: number;
    commissionPoisha: number;
    vendorEarningPoisha: number;
    adjustmentPoisha: number;
    netEarningPoisha: number;
    codCollectedPoisha: number;
    payableAt: string | null;
    releasedAt: string | null;
  } | null;
  /** Customer refund clarity for this parcel: refunds recorded for
   *  the slice (intervention marker refunds in full; RMA refunds by
   *  this slice's share of the returned goods value). */
  refund: {
    recordedPoisha: number;
    pendingPoisha: number;
    sentPoisha: number;
  };
}

export interface SubOrderParcelsResult {
  parcels: SubOrderParcelView[];
  derivation: SubOrderDerivation | null;
}

async function loadParcels(orderIds: string[]): Promise<Map<string, SubOrderParcelsResult>> {
  const result = new Map<string, SubOrderParcelsResult>();
  for (const id of orderIds) result.set(id, { parcels: [], derivation: null });
  if (orderIds.length === 0) return result;
  const slices = await prisma.vendorSubOrder.findMany({
    where: { orderId: { in: orderIds } },
    orderBy: { subOrderNo: "asc" },
    include: {
      vendor: { select: { name: true } },
      items: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true, productName: true, sku: true, quantity: true,
          unitPricePoisha: true,
        },
      },
      shipments: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true, provider: true, trackingId: true, status: true,
          codAmountPoisha: true,
        },
      },
      commissionLine: true,
    },
  });
  if (slices.length === 0) return result;

  // Returned quantity per order item + RMA refund attribution.
  const itemSlice = new Map<string, string>();
  for (const slice of slices) {
    for (const item of slice.items) itemSlice.set(item.id, slice.id);
  }
  const [returnItems, refunds] = await Promise.all([
    prisma.returnItem.findMany({
      where: {
        return: {
          orderId: { in: orderIds },
          deletedAt: null,
          status: { in: ["COMPLETED", "CLOSED", "RETURNED", "REFUNDED"] },
        },
      },
      select: {
        orderItemId: true, quantity: true,
        return: { select: { id: true, refundId: true } },
        orderItem: { select: { unitPricePoisha: true } },
      },
    }),
    prisma.refund.findMany({
      where: { orderId: { in: orderIds }, status: { not: "CANCELLED" } },
      select: { id: true, orderId: true, amountPoisha: true, status: true, reason: true },
    }),
  ]);
  const returnedQtyByItem = new Map<string, number>();
  const goodsByReturnSlice = new Map<string, number>(); // `${returnId}|${sliceId}` -> poisha
  const goodsByReturn = new Map<string, number>();
  const refundIdByReturn = new Map<string, string | null>();
  for (const row of returnItems) {
    returnedQtyByItem.set(
      row.orderItemId,
      (returnedQtyByItem.get(row.orderItemId) ?? 0) + qtyNumber(row.quantity),
    );
    const value = lineTotalPoisha(row.orderItem.unitPricePoisha, row.quantity);
    goodsByReturn.set(row.return.id, (goodsByReturn.get(row.return.id) ?? 0) + value);
    refundIdByReturn.set(row.return.id, row.return.refundId);
    const sliceId = itemSlice.get(row.orderItemId);
    if (sliceId) {
      const key = `${row.return.id}|${sliceId}`;
      goodsByReturnSlice.set(key, (goodsByReturnSlice.get(key) ?? 0) + value);
    }
  }
  const refundBySlice = new Map<string, { recorded: number; pending: number; sent: number }>();
  const addRefund = (sliceId: string, amount: number, status: string) => {
    if (amount <= 0) return;
    const entry = refundBySlice.get(sliceId) ?? { recorded: 0, pending: 0, sent: 0 };
    entry.recorded += amount;
    if (status === "PENDING") entry.pending += amount;
    else entry.sent += amount; // SENT / CONFIRMED / COMPLETED
    refundBySlice.set(sliceId, entry);
  };
  const refundById = new Map(refunds.map((r) => [r.id, r]));
  for (const refund of refunds) {
    const markerAt = refund.reason.indexOf(SUBORDER_REFUND_MARKER);
    if (markerAt === -1) continue;
    const sliceId = refund.reason
      .slice(markerAt + SUBORDER_REFUND_MARKER.length)
      .split("]")[0]
      ?.trim();
    if (sliceId) addRefund(sliceId, refund.amountPoisha, refund.status);
  }
  for (const [key, sliceGoods] of goodsByReturnSlice) {
    const [returnId, sliceId] = key.split("|");
    const refundId = refundIdByReturn.get(returnId);
    const refund = refundId ? refundById.get(refundId) : undefined;
    if (!refund || refund.reason.includes(SUBORDER_REFUND_MARKER)) continue;
    const totalGoods = goodsByReturn.get(returnId) ?? 0;
    if (totalGoods <= 0) continue;
    addRefund(sliceId, Math.floor((refund.amountPoisha * sliceGoods) / totalGoods), refund.status);
  }

  const byOrder = new Map<string, SubOrderParcelView[]>();
  for (const slice of slices) {
    const shipment = slice.shipments[0] ?? null;
    const refund = refundBySlice.get(slice.id) ?? { recorded: 0, pending: 0, sent: 0 };
    const terminal = slice.status === "CANCELLED" || slice.status === "RETURNED";
    const view: SubOrderParcelView = {
      id: slice.id,
      subOrderNo: slice.subOrderNo,
      status: slice.status,
      vendorId: slice.vendorId,
      vendorName: slice.vendor?.name ?? null,
      items: slice.items.map((item) => ({
        orderItemId: item.id,
        productName: item.productName,
        sku: item.sku,
        quantity: qtyNumber(item.quantity),
        unitPricePoisha: item.unitPricePoisha,
        lineTotalPoisha: lineTotalPoisha(item.unitPricePoisha, item.quantity),
        returnedQuantity: returnedQtyByItem.get(item.id) ?? 0,
      })),
      subtotalPoisha: slice.subtotalPoisha,
      discountPoisha: slice.discountPoisha,
      shippingPoisha: slice.shippingPoisha,
      codFeePoisha: slice.codFeePoisha,
      taxPoisha: slice.taxPoisha,
      totalPoisha: slice.totalPoisha,
      codCollectedPoisha: slice.codCollectedPoisha,
      codDuePoisha: terminal
        ? 0
        : Math.max(0, slice.totalPoisha - slice.codCollectedPoisha),
      courier: slice.courier ?? shipment?.provider ?? null,
      trackingId: slice.trackingId ?? shipment?.trackingId ?? null,
      shipment: shipment
        ? { ...shipment, status: String(shipment.status) }
        : null,
      packedAt: slice.packedAt?.toISOString() ?? null,
      shippedAt: slice.shippedAt?.toISOString() ?? null,
      deliveredAt: slice.deliveredAt?.toISOString() ?? null,
      cancelledAt: slice.cancelledAt?.toISOString() ?? null,
      commission: slice.commissionLine
        ? {
            status: slice.commissionLine.status,
            basePoisha: slice.commissionLine.basePoisha,
            commissionBps: slice.commissionLine.commissionBps,
            commissionPoisha: slice.commissionLine.commissionPoisha,
            vendorEarningPoisha: slice.commissionLine.vendorEarningPoisha,
            adjustmentPoisha: slice.commissionLine.adjustmentPoisha,
            netEarningPoisha:
              slice.commissionLine.vendorEarningPoisha +
              slice.commissionLine.adjustmentPoisha,
            codCollectedPoisha: slice.commissionLine.codCollectedPoisha,
            payableAt: slice.commissionLine.payableAt?.toISOString() ?? null,
            releasedAt: slice.commissionLine.releasedAt?.toISOString() ?? null,
          }
        : null,
      refund: {
        recordedPoisha: refund.recorded,
        pendingPoisha: refund.pending,
        sentPoisha: refund.sent,
      },
    };
    const list = byOrder.get(slice.orderId) ?? [];
    list.push(view);
    byOrder.set(slice.orderId, list);
  }
  for (const [orderId, parcels] of byOrder) {
    result.set(orderId, {
      parcels,
      derivation: deriveParentFromSubOrders(parcels.map((p) => p.status)),
    });
  }
  return result;
}

/** Parcels + derivation for one order (empty when no slices). */
export async function getSubOrderParcels(orderId: string): Promise<SubOrderParcelsResult> {
  const map = await loadParcels([orderId]);
  return map.get(orderId) ?? { parcels: [], derivation: null };
}

/** Batch read for account order lists (one slice query). */
export async function getSubOrderParcelsForOrders(
  orderIds: string[],
): Promise<Map<string, SubOrderParcelsResult>> {
  return loadParcels(orderIds);
}

/** Customer/track projection: commission economics never leave the
 *  admin surface. */
export function customerParcelView(
  parcels: SubOrderParcelView[],
): Array<Omit<SubOrderParcelView, "commission">> {
  return parcels.map(({ commission: _commission, ...rest }) => rest);
}

/** True when parcels are worth showing a customer: more than one
 *  parcel, or a vendor parcel (single house slice = ordinary order,
 *  zero-change surface). */
export function parcelsWorthShowing(parcels: SubOrderParcelView[]): boolean {
  return parcels.length > 1 || parcels.some((p) => p.vendorId !== null);
}

/* ------------------------------------------------------------------ */
/* Parent reconcile                                                    */
/* ------------------------------------------------------------------ */

const MAIN_CHAIN: OrderStatus[] = [
  "PENDING", "CONFIRMED", "PROCESSING", "PACKED", "SHIPPED", "DELIVERED",
];
const reconcileInFlight = new Set<string>();

export interface ReconcileResult {
  from: string | null;
  to: string | null;
  derivation: SubOrderDerivation | null;
  /** Why the walk stopped early (gate block / invalid step), if it did. */
  note?: string;
}

/**
 * Walk the parent forward to the derived target through
 * applyOrderTransition, one legal step at a time. Never moves the
 * parent backwards, never out of a terminal status, never through
 * FAILED, and stops at the first gate block (advance/OTP/approval
 * on CONFIRMED) — the slices stay ahead and a later event retries.
 * Never throws.
 */
export async function reconcileParentOrderFromSubOrders(
  orderId: string,
  actorId: string,
): Promise<ReconcileResult> {
  const noop: ReconcileResult = { from: null, to: null, derivation: null };
  if (reconcileInFlight.has(orderId)) return noop;
  reconcileInFlight.add(orderId);
  try {
    const order = await prisma.order.findFirst({
      where: { id: orderId, deletedAt: null },
      select: {
        status: true,
        vendorSubOrders: { select: { status: true }, orderBy: { subOrderNo: "asc" } },
      },
    });
    if (!order || order.vendorSubOrders.length === 0) return noop;
    const derivation = deriveParentFromSubOrders(
      order.vendorSubOrders.map((s) => s.status),
    );
    const from = order.status as OrderStatus;
    const target = derivation?.target ?? null;
    if (!derivation || !target || target === from) {
      return { from, to: from, derivation };
    }
    if (["CANCELLED", "REFUNDED", "EXCHANGED"].includes(from)) {
      return { from, to: from, derivation, note: "parent_terminal" };
    }
    // Forward-only discipline.
    const fromIdx = MAIN_CHAIN.indexOf(from);
    const targetIdx = MAIN_CHAIN.indexOf(target);
    const forward =
      (fromIdx !== -1 && targetIdx > fromIdx) ||
      (target === "CANCELLED" &&
        ["INCOMPLETE", "PENDING", "CONFIRMED", "PROCESSING", "PACKED"].includes(from)) ||
      (target === "RETURNED" &&
        ["DELIVERED", "RETURN_REQUESTED", "RETURNING"].includes(from));
    if (!forward) return { from, to: from, derivation, note: "not_forward" };

    // BFS over the state-machine table; FAILED/REFUNDED/EXCHANGED
    // are never waypoints, RETURN_REQUESTED/RETURNING only on the
    // way to RETURNED.
    const banned = new Set<string>(["FAILED", "REFUNDED", "EXCHANGED"]);
    if (target !== "RETURNED") {
      banned.add("RETURN_REQUESTED");
      banned.add("RETURNING");
      banned.add("RETURNED");
    }
    if (target !== "CANCELLED") banned.add("CANCELLED");
    const prev = new Map<OrderStatus, OrderStatus | null>([[from, null]]);
    const queue: OrderStatus[] = [from];
    while (queue.length > 0) {
      const current = queue.shift() as OrderStatus;
      if (current === target) break;
      for (const next of ORDER_TRANSITIONS[current]) {
        if (banned.has(next) || prev.has(next)) continue;
        prev.set(next, current);
        queue.push(next);
      }
    }
    if (!prev.has(target)) return { from, to: from, derivation, note: "no_path" };
    const path: OrderStatus[] = [];
    let cursor: OrderStatus | null = target;
    while (cursor && cursor !== from) {
      path.unshift(cursor);
      cursor = prev.get(cursor) ?? null;
    }
    const reason =
      `পার্সেলের অবস্থা থেকে অর্ডারের অবস্থা মিলানো হয়েছে (${derivation.delivered}/${derivation.active} ডেলিভারি, ` +
      `${derivation.cancelled} বাতিল, ${derivation.returned} ফেরত) / ` +
      `Parent status derived from parcels (${derivation.delivered}/${derivation.active} delivered, ` +
      `${derivation.cancelled} cancelled, ${derivation.returned} returned)`;
    let current: OrderStatus = from;
    for (const step of path) {
      const result = await applyOrderTransition(orderId, step, actorId, reason);
      if (result.kind !== "ok") {
        return {
          from,
          to: current,
          derivation,
          note: `step_${step}_${result.kind}`,
        };
      }
      current = step;
    }
    return { from, to: current, derivation };
  } catch (err) {
    console.error(`[suborder-lifecycle] reconcile failed for order ${orderId}:`, err);
    return noop;
  } finally {
    reconcileInFlight.delete(orderId);
  }
}

/* ------------------------------------------------------------------ */
/* Staff intervention                                                  */
/* ------------------------------------------------------------------ */

export type SubOrderInterventionAction =
  | "force_status"
  | "reassign_house"
  | "cancel_slice";

export interface InterveneSubOrderInput {
  orderId: string;
  subOrderId: string;
  action: SubOrderInterventionAction;
  /** force_status target (FORCEABLE_SUB_ORDER_STATUSES). */
  toStatus?: string;
  reason: string;
  actorId: string;
}

export type InterveneSubOrderResult =
  | {
      ok: true;
      subOrderId: string;
      subOrderNo: string;
      fromStatus: string;
      toStatus: string;
      /** PENDING workbench refund recorded for the slice, if any. */
      refundId: string | null;
      refundAmountPoisha: number;
      /** Why no refund could be recorded, when one was due. */
      refundError: string | null;
      parentStatus: string | null;
    }
  | { ok: false; code: string; message: string };

/** Slice statuses before the parcel leaves — staff may still cancel
 *  or reassign it (incl. approving a vendor CANCEL_REQUESTED). */
const PRE_SHIPMENT_STATUSES = [
  "PENDING", "CONFIRMED", "PROCESSING", "PACKED", "READY_TO_SHIP", "CANCEL_REQUESTED",
];

const ORDER_METHOD_TO_REFUND_METHOD: Record<string, RefundMethod> = {
  BKASH: "bkash",
  NAGAD: "nagad",
  COD: "cash",
  SSLCOMMERZ: "gateway",
  AAMARPAY: "gateway",
  SHURJOPAY: "gateway",
  STRIPE: "gateway",
  PAYPAL: "gateway",
  MANUAL_MOBILE_BANKING: "bank",
  ROCKET: "other",
  UPAY: "other",
};

function fail(code: string, message: string): InterveneSubOrderResult {
  return { ok: false, code, message };
}

/**
 * Release stock reserves for ONE slice's lines (partial cancel).
 * Mirrors releaseOrderStockReservations' ledger discipline —
 * outstanding = Σ SALE_RESERVE − Σ SALE_RELEASE per
 * (variant, warehouse) — but capped at this slice's line quantities
 * so sibling parcels keep their reserves. Whole-order cancel later
 * releases the rest; the ledger makes both orders converge.
 * Never throws.
 */
async function releaseSliceStockReservations(
  orderId: string,
  sliceItems: { variantId: string; quantity: Parameters<typeof qtyNumber>[0] }[],
): Promise<void> {
  try {
    const capByVariant = new Map<string, number>();
    for (const item of sliceItems) {
      const qty = Math.ceil(qtyNumber(item.quantity));
      if (qty > 0) capByVariant.set(item.variantId, (capByVariant.get(item.variantId) ?? 0) + qty);
    }
    if (capByVariant.size === 0) return;
    const reserves = await prisma.stockMovement.findMany({
      where: {
        referenceType: "ORDER", referenceId: orderId, type: "SALE_RESERVE",
        variantId: { in: [...capByVariant.keys()] },
      },
      select: { variantId: true, warehouseId: true, quantityDelta: true },
    });
    for (const reserve of reserves) {
      const cap = capByVariant.get(reserve.variantId) ?? 0;
      if (cap <= 0) continue;
      await prisma.$transaction(async (tx) => {
        const [reservedAgg, releasedAgg] = await Promise.all([
          tx.stockMovement.aggregate({
            where: {
              referenceType: "ORDER", referenceId: orderId, type: "SALE_RESERVE",
              variantId: reserve.variantId, warehouseId: reserve.warehouseId,
            },
            _sum: { quantityDelta: true },
          }),
          tx.stockMovement.aggregate({
            where: {
              referenceType: "ORDER", referenceId: orderId, type: "SALE_RELEASE",
              variantId: reserve.variantId, warehouseId: reserve.warehouseId,
            },
            _sum: { quantityDelta: true },
          }),
        ]);
        const outstanding =
          -(reservedAgg._sum.quantityDelta ?? 0) - (releasedAgg._sum.quantityDelta ?? 0);
        const toRelease = Math.min(cap, outstanding);
        if (toRelease <= 0) return;
        const restored = await tx.productVariant.updateMany({
          where: { id: reserve.variantId },
          data: { stock: { increment: toRelease } },
        });
        if (restored.count !== 1) return;
        const row = await tx.productVariant.findUnique({
          where: { id: reserve.variantId },
          select: { stock: true },
        });
        if (!row) return;
        await tx.stockMovement.create({
          data: {
            variantId: reserve.variantId,
            warehouseId: reserve.warehouseId,
            type: "SALE_RELEASE",
            quantityDelta: toRelease,
            quantityBefore: row.stock - toRelease,
            quantityAfter: row.stock,
            referenceType: "ORDER",
            referenceId: orderId,
            reason: "Sub-order slice cancelled — stock reservation released for this parcel",
            actorId: null,
          },
        });
        await tx.inventoryItem.upsert({
          where: {
            variantId_warehouseId: {
              variantId: reserve.variantId, warehouseId: reserve.warehouseId,
            },
          },
          create: {
            variantId: reserve.variantId, warehouseId: reserve.warehouseId,
            quantityOnHand: row.stock, quantityReserved: 0,
          },
          update: {
            quantityOnHand: row.stock,
            quantityReserved: { decrement: toRelease },
          },
        });
        capByVariant.set(reserve.variantId, cap - toRelease);
      });
    }
  } catch (err) {
    console.error(`[suborder-lifecycle] slice stock release failed for order ${orderId}:`, err);
  }
}

/** What the customer has effectively paid toward this slice:
 *  parcel COD stamp or its allocation share of net collected,
 *  whichever is higher, capped at the slice total. */
async function slicePaidSharePoisha(
  orderId: string,
  slice: { id: string; totalPoisha: number; codCollectedPoisha: number },
): Promise<number> {
  const ctx = await loadOrderMoneyContext(orderId);
  if (!ctx) return Math.min(slice.codCollectedPoisha, slice.totalPoisha);
  // The slice was just flipped CANCELLED/RETURNED, and the
  // allocation gives terminal slices no share — evaluate this
  // slice as if still active so its paid share is not zeroed.
  const self = ctx.subOrders.find((sub) => sub.id === slice.id);
  if (self && (self.status === "CANCELLED" || self.status === "RETURNED")) {
    self.status = "DELIVERED";
  }
  const allocation = allocateCollectedToSubOrders(ctx);
  return Math.min(
    slice.totalPoisha,
    Math.max(allocation.get(slice.id) ?? 0, Math.min(slice.codCollectedPoisha, slice.totalPoisha)),
  );
}

/**
 * Record the PENDING workbench refund for a cancelled/returned
 * slice (no money moves here — staff send it and mark SENT, the
 * RMA discipline). Amount: cancel = everything paid toward the
 * slice (goods + its shipping share, the parcel never left);
 * return = merchandise net (subtotal − discount; shipping not
 * refunded, RMA policy), capped at what was paid toward the slice.
 * Returns nulls when nothing was paid (unpaid COD cancel — the
 * customer's due simply drops by the slice total).
 */
async function recordSliceRefund(input: {
  orderId: string;
  orderNo: string;
  paymentMethod: string;
  slice: {
    id: string; subOrderNo: string; totalPoisha: number;
    subtotalPoisha: number; discountPoisha: number; codCollectedPoisha: number;
  };
  kind: "cancelled" | "returned";
  reason: string;
  actorId: string;
}): Promise<{ refundId: string | null; refundAmountPoisha: number; error?: string }> {
  const paidShare = await slicePaidSharePoisha(input.orderId, input.slice);
  const amount =
    input.kind === "cancelled"
      ? paidShare
      : Math.min(
          paidShare,
          Math.max(0, input.slice.subtotalPoisha - input.slice.discountPoisha),
        );
  if (amount <= 0) return { refundId: null, refundAmountPoisha: 0 };
  const refund = await createRefund(
    input.orderId,
    {
      amountPoisha: amount,
      method: ORDER_METHOD_TO_REFUND_METHOD[input.paymentMethod] ?? "other",
      reason:
        `${SUBORDER_REFUND_MARKER}${input.slice.id}] Parcel ${input.slice.subOrderNo} ${input.kind} by staff — ` +
        `refund for this parcel only (order ${input.orderNo}). Reason: ${input.reason}`,
    },
    input.actorId,
  );
  if (!refund.ok) {
    return { refundId: null, refundAmountPoisha: 0, error: refund.error };
  }
  return { refundId: refund.value.refund.id, refundAmountPoisha: amount };
}

/**
 * Staff intervention on one slice. Reason is mandatory; every path
 * writes an audit row + an order-timeline note, then runs the money
 * hooks and parent reconcile so commission/refund/parent status
 * converge immediately.
 *
 *  - force_status: set the slice status (PENDING/PACKED/SHIPPED/
 *    DELIVERED/RETURNED) with its stamps. DELIVERED releases the
 *    slice's commission when its basis is met; RETURNED records
 *    the merchandise refund (PENDING) and claws the vendor back
 *    via the reversal cumulative target. No automatic restock on
 *    force-return — goods condition is an RMA decision.
 *  - reassign_house: vendor slice becomes house fulfilment
 *    (vendorId cleared on slice + lines). An existing commission
 *    line is voided (unpaid) or turned into a debt VendorRefund
 *    (PAID) so the vendor never earns on house-fulfilled goods.
 *    Only before SHIPPED.
 *  - cancel_slice: pre-shipment only (incl. vendor CANCEL_REQUESTED). Releases
 *    this slice's stock reserves, records the paid-share refund
 *    (PENDING) when money was taken, claws back via reversal, and
 *    reconciles the parent (all slices cancelled -> parent
 *    CANCELLED through the funnel).
 */
export async function interveneSubOrder(
  input: InterveneSubOrderInput,
): Promise<InterveneSubOrderResult> {
  const reason = input.reason?.trim() ?? "";
  if (!reason) {
    return fail("REASON_REQUIRED", "কারণ আবশ্যক — প্রতিটি পার্সেল হস্তক্ষেপে কারণ লিখতে হবে। / A reason is required for every parcel intervention.");
  }
  const slice = await prisma.vendorSubOrder.findFirst({
    where: { id: input.subOrderId, orderId: input.orderId },
    include: {
      order: { select: { id: true, orderNo: true, status: true, paymentMethod: true, deletedAt: true } },
      items: { select: { id: true, variantId: true, quantity: true } },
      commissionLine: true,
    },
  });
  if (!slice || slice.order.deletedAt) {
    return fail("NOT_FOUND", "পার্সেল পাওয়া যায়নি। / Parcel not found on this order.");
  }
  const fromStatus = slice.status;
  let toStatus = fromStatus;
  let refundId: string | null = null;
  let refundAmountPoisha = 0;
  let refundError: string | null = null;
  const now = new Date();

  if (input.action === "force_status") {
    const to = (input.toStatus ?? "").toUpperCase();
    if (!(FORCEABLE_SUB_ORDER_STATUSES as readonly string[]).includes(to)) {
      return fail("INVALID_STATUS", `অবস্থা হতে হবে: ${FORCEABLE_SUB_ORDER_STATUSES.join(", ")} (বাতিলের জন্য cancel_slice ব্যবহার করুন)। / Status must be one of ${FORCEABLE_SUB_ORDER_STATUSES.join(", ")} (use cancel_slice to cancel).`);
    }
    if (to === fromStatus) {
      return fail("NO_CHANGE", "পার্সেল ইতিমধ্যে এই অবস্থায় আছে। / The parcel is already in that status.");
    }
    if (fromStatus === "CANCELLED" && to !== "PENDING") {
      return fail("INVALID_TRANSITION", "বাতিল পার্সেল শুধু PENDING-এ ফেরানো যায়। / A cancelled parcel can only be restored to PENDING.");
    }
    toStatus = to;
    await prisma.vendorSubOrder.update({
      where: { id: slice.id },
      data: {
        status: to,
        ...(to === "PACKED" ? { packedAt: slice.packedAt ?? now } : {}),
        ...(to === "SHIPPED" ? { shippedAt: slice.shippedAt ?? now } : {}),
        ...(to === "DELIVERED" ? { deliveredAt: slice.deliveredAt ?? now } : {}),
        ...(to === "PENDING" ? { cancelledAt: null } : {}),
      },
    });
    if (to === "RETURNED") {
      const recorded = await recordSliceRefund({
        orderId: input.orderId,
        orderNo: slice.order.orderNo,
        paymentMethod: String(slice.order.paymentMethod),
        slice,
        kind: "returned",
        reason,
        actorId: input.actorId,
      });
      refundId = recorded.refundId;
      refundAmountPoisha = recorded.refundAmountPoisha;
      refundError = recorded.error ?? null;
    }
  } else if (input.action === "reassign_house") {
    if (slice.vendorId === null) {
      return fail("ALREADY_HOUSE", "পার্সেলটি ইতিমধ্যে নিজস্ব স্টক থেকে যাচ্ছে। / This parcel is already house-fulfilled.");
    }
    if (!PRE_SHIPMENT_STATUSES.includes(fromStatus)) {
      return fail("INVALID_TRANSITION", "শিপ হয়ে যাওয়া পার্সেল হাউসে সরানো যায় না। / A shipped parcel cannot be reassigned to house fulfilment.");
    }
    const vendorId = slice.vendorId;
    await prisma.$transaction(async (tx) => {
      await tx.vendorSubOrder.update({
        where: { id: slice.id },
        data: { vendorId: null },
      });
      await tx.orderItem.updateMany({
        where: { subOrderId: slice.id },
        data: { vendorId: null },
      });
      const line = slice.commissionLine;
      if (line && line.status !== "VOIDED") {
        const earning = line.vendorEarningPoisha + line.adjustmentPoisha;
        if (earning > 0) {
          await tx.vendorRefund.create({
            data: {
              vendorId,
              orderId: input.orderId,
              amountPoisha: earning,
              reason:
                `Parcel ${slice.subOrderNo} reassigned to house fulfilment — commission ` +
                `${line.status === "PAID" ? "clawed back as debt" : "voided"}. Reason: ${reason}`,
              commissionLineId: line.id,
              sourceKey: `vendor-refund:reassign-house:${line.id}`,
            },
          }).catch(() => {
            // sourceKey unique: a replay already recorded the clawback.
          });
        }
        if (line.status !== "PAID") {
          await tx.vendorCommissionLine.update({
            where: { id: line.id },
            data: {
              status: "VOIDED",
              adjustmentPoisha: -line.vendorEarningPoisha,
            },
          });
        }
      }
    });
  } else if (input.action === "cancel_slice") {
    if (!PRE_SHIPMENT_STATUSES.includes(fromStatus)) {
      return fail("INVALID_TRANSITION", "শুধু শিপ-পূর্ব অবস্থার পার্সেল বাতিল করা যায় — ডেলিভারি হয়ে গেলে রিটার্ন ব্যবহার করুন। / Only a pre-shipment parcel can be cancelled — use a return after delivery.");
    }
    toStatus = "CANCELLED";
    await prisma.vendorSubOrder.update({
      where: { id: slice.id },
      data: { status: "CANCELLED", cancelledAt: now },
    });
    await releaseSliceStockReservations(input.orderId, slice.items);
    const recorded = await recordSliceRefund({
      orderId: input.orderId,
      orderNo: slice.order.orderNo,
      paymentMethod: String(slice.order.paymentMethod),
      slice,
      kind: "cancelled",
      reason,
      actorId: input.actorId,
    });
    refundId = recorded.refundId;
    refundAmountPoisha = recorded.refundAmountPoisha;
    refundError = recorded.error ?? null;
  } else {
    return fail("INVALID_ACTION", "অজানা হস্তক্ষেপ। / Unknown intervention.");
  }

  // Timeline note + audit (both best-effort mirrors of the write).
  const noteText =
    input.action === "reassign_house"
      ? `পার্সেল ${slice.subOrderNo} বিক্রেতার কাছ থেকে নিজস্ব স্টকে সরানো হয়েছে। কারণ: ${reason} / Parcel ${slice.subOrderNo} reassigned from vendor to house fulfilment. Reason: ${reason}`
      : `পার্সেল ${slice.subOrderNo}: ${fromStatus} → ${toStatus} (কর্মী হস্তক্ষেপ)। কারণ: ${reason}` +
        (refundAmountPoisha > 0
          ? ` রিফান্ড রেকর্ড হয়েছে ${refundAmountPoisha} পয়সা (PENDING)।`
          : "") +
        ` / Parcel ${slice.subOrderNo}: ${fromStatus} -> ${toStatus} (staff intervention). Reason: ${reason}` +
        (refundAmountPoisha > 0
          ? ` Refund of ${refundAmountPoisha} poisha recorded as PENDING.`
          : "");
  await prisma.orderNote
    .create({ data: { orderId: input.orderId, authorId: input.actorId, text: noteText } })
    .catch(() => {});
  await writeAudit({
    actorId: input.actorId,
    action: "orders.suborder_intervention",
    entityType: "VendorSubOrder",
    entityId: slice.id,
    beforeJson: { status: fromStatus, vendorId: slice.vendorId },
    afterJson: {
      action: input.action,
      status: toStatus,
      ...(input.action === "reassign_house" ? { vendorId: null } : {}),
      refundId,
      refundAmountPoisha,
    },
    reason,
  }).catch(() => {});

  // Money + parent convergence.
  if (toStatus === "DELIVERED" || input.action === "reassign_house") {
    await runSubOrderProgrammeHooks(input.orderId);
  } else {
    await runProgrammeReversalHooks(input.orderId, `suborder-${input.action}`);
    await reconcileParentOrderFromSubOrders(input.orderId, input.actorId);
  }
  const parent = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: { status: true },
  });
  return {
    ok: true,
    subOrderId: slice.id,
    subOrderNo: slice.subOrderNo,
    fromStatus,
    toStatus,
    refundId,
    refundAmountPoisha,
    refundError,
    parentStatus: parent?.status ?? null,
  };
}
