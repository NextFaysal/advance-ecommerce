/**
 * Reversal hooks — Phase 1 programme money lifecycle, mirror image of
 * delivered-hooks.ts. Every credit the delivered/collection hooks can
 * write (loyalty earn, referral reward, affiliate commission, reseller
 * wallet, vendor commission, redeemed points) is clawed back /
 * restored here, proportionally for partial returns and in full for a
 * full return / refund / cancel.
 *
 * ENTRY POINTS (all never-throw, sections isolated + logged):
 *  - runReversalHooks(orderId): order transitioned INTO CANCELLED /
 *    RETURNED / REFUNDED (repository funnels). Full reversal.
 *  - runProgrammeReversalHooks(orderId, trigger): a partial-return
 *    completion/close (src/orders/returns.ts), a refund-workbench
 *    SENT/CONFIRMED transition (src/orders/refunds.ts), or any
 *    money-moved refund observed by markOrderPayment. The order may
 *    still be DELIVERED; the cumulative target below decides how much
 *    reverses.
 *
 * CUMULATIVE TARGET — THE CONVERGENCE RULE: reversal amounts are
 * never computed from the triggering event alone. Each run recomputes
 * the CUMULATIVE returned merchandise base from persisted rows:
 *   Σ net base of lines on COMPLETED returns (qty-prorated against
 *     the item merchandise-base snapshot)
 *   + net-base equivalent of money-moved refunds NOT linked to a
 *     return (sent × earnBase/total; return-linked refunds are
 *     already counted by their return, so return-completion and the
 *     later refund SENT converge on the same target instead of
 *     double-counting)
 * capped at the earn base. Order RETURNED/REFUNDED/CANCELLED, a
 * money-moved refund covering the order total, or returned base
 * covering the earn base all force the full target. Domain clawback
 * functions take this cumulative figure and move only the delta to
 * their cumulative target under deterministic sourceKeys
 * (loyalty:earn-clawback:…:cum:<n>, referral:clawback:…,
 * affiliate:commission-adjustment:…), so replays and double-fires
 * (return completion + refund SENT + RETURNED transition) are no-ops.
 * Reseller and vendor sections implement the same cumulative-target
 * discipline locally (aggregate wallet target; per-line adjustment
 * target with a cum-keyed VendorRefund audit row).
 *
 * DAMAGED-only closed returns do not claw back partial amounts: no
 * refund is sent and the shop keeps the revenue. A close that leaves
 * the order fully returned still walks the order to RETURNED, which
 * forces the full reversal through runReversalHooks.
 *
 * FLAGS: reversals of existing liability run regardless of module
 * flags — turning a programme off must never strand a live credit.
 * Nothing here creates new liability; redeemed-points restoration is
 * the return of the customer's own points.
 *
 * PAID money is never rewritten: a PAID affiliate commission gets a
 * negative adjustment row, a PAID vendor line gets a debt VendorRefund,
 * reseller debits may take the wallet negative (recorded debt).
 *
 * PHASE 5 (per-slice partial cancel/return): merchandise on a
 * CANCELLED or RETURNED VendorSubOrder slice counts toward the
 * cumulative returned base in full (per item, max with any RMA
 * return-line attribution — never double-counted), so cancelling or
 * force-returning ONE parcel claws back exactly that parcel's
 * vendor/loyalty/reseller/affiliate share while sibling parcels keep
 * theirs. Refunds the slice intervention created carry a
 * `[suborder:<id>]` reason marker and are excluded from the
 * unlinked-refund merchandise conversion (their merchandise is
 * already counted via the slice), so refund SENT converges instead
 * of double-clawing. After syncing slice statuses the parent status
 * is reconciled from the slices (all cancelled -> CANCELLED walk).
 */
import { prisma } from "@advance-ecommerce/db";
import { refreshCouponSnapshot } from "../marketing/repository";
import {
  adjustAffiliateCommissionForReturn,
  clawbackEarnedPointsForReturn,
  clawbackReferralRewardForReturn,
  restoreRedeemedPointsForReturn,
} from "../loyalty/money-db";
import { qtyToMilli } from "../lib/quantity";
import { restoreStoreCreditForOrder } from "../customers/store-credit";
import {
  allocateCollectedToSubOrders,
  loadOrderMoneyContext,
  type OrderMoneyContext,
} from "./delivered-hooks";

/** Wallet kind for reversal debits (free String column; a dedicated
 *  kind keeps the already-clawed probe precise). */
const RESELLER_REVERSAL_KIND = "REVERSAL";

/** Marker prefix on pre-Phase-1 full vendor chargebacks. A line with
 *  such a row was already reversed in full under the old engine and
 *  must never be clawed again. */
const VENDOR_LEGACY_REVERSAL_PREFIX = "Commission reversal (order returned/refunded):";

/** Reason marker on refunds created by the sub-order intervention
 *  (cancel/return one slice). Their merchandise is counted via the
 *  terminal slice itself, so the unlinked-refund conversion below
 *  must skip them. Exported for suborder-lifecycle.ts. */
export const SUBORDER_REFUND_MARKER = "[suborder:";

function logReversalError(section: string, orderId: string, err: unknown): void {
  console.error(`[reversal-hooks] ${section} failed for order ${orderId}:`, err);
}

/* ------------------------------------------------------------------ */
/* Cumulative returned merchandise                                     */
/* ------------------------------------------------------------------ */

export interface CumulativeReturn {
  /** Cumulative returned merchandise base, poisha (≤ earn base). */
  cumulativeReturnedPoisha: number;
  /** Full reversal target reached. */
  full: boolean;
  /** Net returned base per order item id. */
  perItemReturnedPoisha: Map<string, number>;
  /** Net returned base per vendor id (item snapshot attribution). */
  perVendorReturnedPoisha: Map<string, number>;
  /** Money-moved refunds (SENT/CONFIRMED/COMPLETED), poisha. */
  sentRefundPoisha: number;
  /** Net base attributed to completed-return lines (all items). */
  returnNetPoisha: number;
  /** Item ids whose full ordered quantity is on completed returns. */
  fullyReturnedItemIds: Set<string>;
}

async function computeCumulativeReturn(
  ctx: OrderMoneyContext,
): Promise<CumulativeReturn> {
  const order = ctx.order;
  const [returnItems, sentRefundRows, linkedRefunds] = await Promise.all([
    prisma.returnItem.findMany({
      where: {
        return: {
          orderId: order.id,
          deletedAt: null,
          status: { in: ["COMPLETED", "RETURNED", "REFUNDED"] },
        },
      },
      select: { orderItemId: true, quantity: true },
    }),
    prisma.refund.findMany({
      where: { orderId: order.id, status: { in: ["SENT", "CONFIRMED", "COMPLETED"] } },
      select: { id: true, amountPoisha: true, reason: true },
    }),
    // Refunds a return completion created: their merchandise is
    // counted via the return lines, never again via the refund sum.
    prisma.return.findMany({
      where: { orderId: order.id, deletedAt: null, refundId: { not: null } },
      select: { refundId: true },
    }),
  ]);
  const sentRefundPoisha = sentRefundRows.reduce((sum, r) => sum + r.amountPoisha, 0);
  const linkedRefundIds = new Set(
    linkedRefunds.map((r) => r.refundId).filter((id): id is string => id !== null),
  );
  // Unlinked = not RMA-linked and not a slice-intervention refund
  // (Phase 5 marker): both are counted via their merchandise rows.
  const unlinkedSentPoisha = sentRefundRows
    .filter((r) => !linkedRefundIds.has(r.id) && !r.reason.includes(SUBORDER_REFUND_MARKER))
    .reduce((sum, r) => sum + r.amountPoisha, 0);

  // Returned quantity per item (milli-exact), then net base prorated
  // by returned fraction of the item's merchandise-base snapshot.
  const returnedMilliByItem = new Map<string, number>();
  for (const row of returnItems) {
    returnedMilliByItem.set(
      row.orderItemId,
      (returnedMilliByItem.get(row.orderItemId) ?? 0) + qtyToMilli(row.quantity),
    );
  }
  const perItemReturnedPoisha = new Map<string, number>();
  const perVendorReturnedPoisha = new Map<string, number>();
  const fullyReturnedItemIds = new Set<string>();
  let returnNetPoisha = 0;
  // Vendor attribution per item: snapshot first, APPROVED-listing
  // match second (legacy orders — same rule as delivered-hooks).
  const vendorByItem = new Map<string, string>();
  for (const item of ctx.items) {
    if (item.vendorId) vendorByItem.set(item.id, item.vendorId);
  }
  const terminalSliceIdsForVendor = new Set(
    ctx.subOrders
      .filter((sub) => sub.status === "CANCELLED" || sub.status === "RETURNED")
      .map((sub) => sub.id),
  );
  const unresolvedReturned = ctx.items.filter(
    (item) =>
      !vendorByItem.has(item.id) &&
      ((returnedMilliByItem.get(item.id) ?? 0) > 0 ||
        (item.subOrderId !== null && terminalSliceIdsForVendor.has(item.subOrderId))),
  );
  if (unresolvedReturned.length > 0) {
    const listings = await prisma.vendorProduct.findMany({
      where: {
        variantId: { in: [...new Set(unresolvedReturned.map((i) => i.variantId))] },
        approval: "APPROVED",
        deletedAt: null,
      },
      orderBy: { createdAt: "asc" },
      select: { variantId: true, vendorId: true },
    });
    const vendorByVariant = new Map<string, string>();
    for (const listing of listings) {
      if (listing.variantId && !vendorByVariant.has(listing.variantId)) {
        vendorByVariant.set(listing.variantId, listing.vendorId);
      }
    }
    for (const item of unresolvedReturned) {
      const vendorId = vendorByVariant.get(item.variantId);
      if (vendorId) vendorByItem.set(item.id, vendorId);
    }
  }
  // Phase 5: items on a CANCELLED/RETURNED slice are fully
  // un-kept merchandise even without RMA lines (slice cancel /
  // force-return). Max with the RMA attribution below per item.
  const terminalSliceIds = new Set(
    ctx.subOrders
      .filter((sub) => sub.status === "CANCELLED" || sub.status === "RETURNED")
      .map((sub) => sub.id),
  );
  for (const item of ctx.items) {
    const returnedMilli = returnedMilliByItem.get(item.id) ?? 0;
    const onTerminalSlice = item.subOrderId !== null && terminalSliceIds.has(item.subOrderId);
    if (returnedMilli <= 0 && !onTerminalSlice) continue;
    const orderedMilli = qtyToMilli(item.quantity);
    const rmaNet =
      returnedMilli <= 0
        ? 0
        : orderedMilli > 0 && returnedMilli >= orderedMilli
          ? item.basePoisha
          : Math.floor((item.basePoisha * returnedMilli) / Math.max(1, orderedMilli));
    const net = onTerminalSlice ? item.basePoisha : rmaNet;
    perItemReturnedPoisha.set(item.id, net);
    returnNetPoisha += net;
    if (onTerminalSlice || (orderedMilli > 0 && returnedMilli >= orderedMilli)) {
      fullyReturnedItemIds.add(item.id);
    }
    const vendorId = vendorByItem.get(item.id);
    if (vendorId) {
      perVendorReturnedPoisha.set(
        vendorId,
        (perVendorReturnedPoisha.get(vendorId) ?? 0) + net,
      );
    }
  }

  // Unlinked money-moved refunds (goodwill / shipping / manual):
  // convert cash refunded to its merchandise-base equivalent.
  const unlinkedNetPoisha =
    order.totalPoisha > 0
      ? Math.floor((unlinkedSentPoisha * ctx.earnBasePoisha) / order.totalPoisha)
      : 0;

  const statusFull = ["RETURNED", "REFUNDED", "CANCELLED"].includes(order.status);
  const refundFull = order.totalPoisha > 0 && sentRefundPoisha >= order.totalPoisha;
  const cumulative = Math.min(
    ctx.earnBasePoisha,
    returnNetPoisha + unlinkedNetPoisha,
  );
  const full =
    statusFull || refundFull || (ctx.earnBasePoisha > 0 && cumulative >= ctx.earnBasePoisha);
  return {
    cumulativeReturnedPoisha: full ? ctx.earnBasePoisha : cumulative,
    full,
    perItemReturnedPoisha,
    perVendorReturnedPoisha,
    sentRefundPoisha,
    returnNetPoisha,
    fullyReturnedItemIds,
  };
}

/* ------------------------------------------------------------------ */
/* Coupon / gift card                                                  */
/* ------------------------------------------------------------------ */

async function restoreCouponUsage(orderId: string): Promise<void> {
  const deleted = await prisma.couponUsage.deleteMany({ where: { orderId } });
  if (deleted.count > 0) {
    await refreshCouponSnapshot();
  }
}

/** Gift-card redemption restore on cancel (ADV-18, unchanged). */
async function restoreGiftCard(orderId: string): Promise<void> {
  const giftCards = await import("../marketing/gift-cards");
  await giftCards.restoreGiftCardForCancelledOrder(orderId);
}

/**
 * Store-credit restore (CRM W7): proportional to the cumulative
 * returned base, in full on a full cancel/refund/return — the
 * redeemed-points discipline. Runs on BOTH entry points via
 * runProgrammeReversalHooks (cancel funnels through it too), so a
 * pre-delivery cancel returns the credit in full and a partial
 * refund returns its share. Exactly-once via the cumulative
 * target in restoreStoreCreditForOrder. No flag: existing money
 * is always restorable.
 */
async function restoreStoreCredit(
  ctx: OrderMoneyContext,
  cum: CumulativeReturn,
): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: ctx.order.id },
    select: { storeCreditAppliedPoisha: true },
  });
  const applied = order?.storeCreditAppliedPoisha ?? 0;
  if (applied <= 0) return;
  await restoreStoreCreditForOrder({
    orderId: ctx.order.id,
    customerId: ctx.order.customerId,
    appliedPoisha: applied,
    full: cum.full,
    cumulativeReturnedPoisha: cum.cumulativeReturnedPoisha,
    earnBasePoisha: ctx.earnBasePoisha,
  });
}

/* ------------------------------------------------------------------ */
/* Loyalty earn / redeem / referral / affiliate (domain cumulative)    */
/* ------------------------------------------------------------------ */

async function reverseLoyaltyFamily(
  ctx: OrderMoneyContext,
  cum: CumulativeReturn,
): Promise<void> {
  const orderId = ctx.order.id;
  const cumulative = cum.cumulativeReturnedPoisha;
  if (cumulative <= 0 && !cum.full) return;

  // Earn clawback only when an earn entry actually exists — the
  // domain target math would otherwise debit points never earned
  // (e.g. cancel before delivery, or COLLECTED basis never met).
  const earnEntry = await prisma.pointsLedgerEntry.findFirst({
    where: {
      OR: [
        { id: `pts_earn_${orderId}` },
        { sourceKey: `loyalty:earn:order:${orderId}` },
      ],
    },
    select: { id: true },
  });
  if (earnEntry) {
    await clawbackEarnedPointsForReturn({
      orderId,
      customerId: ctx.order.customerId,
      originalBasePoisha: ctx.earnBasePoisha,
      cumulativeReturnedPoisha: cumulative,
      config: ctx.loyaltyConfig,
    });
  }

  // Redeemed points restore proportionally, in full on a full
  // return/refund/cancel. Guarded on an actual redemption.
  const redeemEntry = await prisma.pointsLedgerEntry.findFirst({
    where: {
      OR: [
        { id: `pts_redeem_${orderId}` },
        { sourceKey: `loyalty:redeem:order:${orderId}` },
      ],
    },
    select: { points: true },
  });
  const redeemedPoints =
    ctx.order.loyaltyRedeemedPoints > 0
      ? ctx.order.loyaltyRedeemedPoints
      : Math.abs(redeemEntry?.points ?? 0);
  if (redeemedPoints > 0) {
    await restoreRedeemedPointsForReturn({
      orderId,
      customerId: ctx.order.customerId,
      redeemedPoints,
      originalBasePoisha: ctx.earnBasePoisha,
      cumulativeReturnedPoisha: cumulative,
      config: ctx.loyaltyConfig,
    });
  }

  // Referral: whole reward clawed once kept merchandise falls below
  // the qualifying minimum (domain decides; no-op without a
  // qualified referral on this order).
  await clawbackReferralRewardForReturn({
    orderId,
    originalBasePoisha: ctx.earnBasePoisha,
    cumulativeReturnedPoisha: cumulative,
    config: ctx.loyaltyConfig,
  });

  // Affiliate: cumulative adjustment; VOID at zero kept, negative
  // adjustment row when already PAID (domain decides).
  await adjustAffiliateCommissionForReturn({
    orderId,
    cumulativeReturnedPoisha: cumulative,
    config: ctx.loyaltyConfig,
  });
}

/* ------------------------------------------------------------------ */
/* Reseller wallet (aggregate cumulative target)                       */
/* ------------------------------------------------------------------ */

/**
 * Debit the reseller wallet toward the cumulative clawback target:
 * total credits × cumulativeReturned/earnBase (full credits on a full
 * reversal), minus REVERSAL rows already written for the order. The
 * debit always lands, even past a withdrawn balance — the negative
 * balance is the recorded debt. Serialised per reseller row.
 */
async function reverseReseller(
  ctx: OrderMoneyContext,
  cum: CumulativeReturn,
): Promise<void> {
  const orderId = ctx.order.id;
  const credits = await prisma.resellerWalletEntry.findMany({
    where: { refId: orderId, kind: { in: ["COMMISSION_CREDIT", "MARGIN_CREDIT"] } },
    select: { resellerId: true, amountPoisha: true },
  });
  if (credits.length === 0) return;
  const byReseller = new Map<string, number>();
  for (const credit of credits) {
    byReseller.set(
      credit.resellerId,
      (byReseller.get(credit.resellerId) ?? 0) + credit.amountPoisha,
    );
  }
  for (const [resellerId, totalCredits] of byReseller) {
    const target =
      cum.full || ctx.earnBasePoisha <= 0
        ? totalCredits
        : Math.floor((totalCredits * cum.cumulativeReturnedPoisha) / ctx.earnBasePoisha);
    if (target <= 0) continue;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Reseller" WHERE "id" = ${resellerId} FOR UPDATE`;
      const alreadyAgg = await tx.resellerWalletEntry.aggregate({
        where: { refId: orderId, resellerId, kind: RESELLER_REVERSAL_KIND },
        _sum: { amountPoisha: true },
      });
      const alreadyClawed = Math.abs(alreadyAgg._sum.amountPoisha ?? 0);
      const delta = target - alreadyClawed;
      if (delta <= 0) return;
      const balanceAgg = await tx.resellerWalletEntry.aggregate({
        where: { resellerId },
        _sum: { amountPoisha: true },
      });
      await tx.resellerWalletEntry.create({
        data: {
          resellerId,
          kind: RESELLER_REVERSAL_KIND,
          amountPoisha: -delta,
          balanceAfterPoisha: (balanceAgg._sum.amountPoisha ?? 0) - delta,
          refId: orderId,
        },
      });
    });
  }
}

/* ------------------------------------------------------------------ */
/* Vendor commission (per-line cumulative target)                      */
/* ------------------------------------------------------------------ */

/**
 * Adjust each commission line toward its cumulative target:
 * kept earning = keptBase − commission(keptBase at the line's frozen
 * effective rate), where keptBase = line base − cumulative returned
 * base for that vendor slice. Unpaid lines move via adjustmentPoisha
 * (VOID when nothing is kept, PENDING stays PENDING so a partial
 * return never makes a line payable early); PAID lines are never
 * rewritten — the delta lands as a debt VendorRefund. Every delta
 * writes a cum-keyed VendorRefund audit row (commissionLineId set, so
 * summarizeVendorMoney counts adjustment-mode rows once via the line
 * and debt rows once via the refund). Serialised per line row; the
 * absolute adjustment target makes replays converge even if a prior
 * run crashed between the refund row and the line update.
 */
async function reverseVendors(
  ctx: OrderMoneyContext,
  cum: CumulativeReturn,
): Promise<void> {
  const orderId = ctx.order.id;
  const lines = await prisma.vendorCommissionLine.findMany({
    where: { orderId },
    orderBy: { createdAt: "asc" },
  });
  for (const line of lines) {
    if (line.status === "VOIDED") continue;
    const basePoisha = line.basePoisha > 0 ? line.basePoisha : line.grossPoisha;
    // Returned base for this slice: per-vendor return attribution,
    // plus this slice's share of any unlinked-refund merchandise
    // (cumulative minus return-attributed), pro-rata by line base.
    const unlinkedNet = Math.max(
      0,
      cum.cumulativeReturnedPoisha - Math.min(cum.returnNetPoisha, cum.cumulativeReturnedPoisha),
    );
    const totalLineBase = lines.reduce(
      (s, l) => s + (l.basePoisha > 0 ? l.basePoisha : l.grossPoisha),
      0,
    );
    const sliceUnlinked =
      totalLineBase > 0 ? Math.floor((unlinkedNet * basePoisha) / totalLineBase) : 0;
    const returnedBase = cum.full
      ? basePoisha
      : Math.min(
          basePoisha,
          (cum.perVendorReturnedPoisha.get(line.vendorId) ?? 0) + sliceUnlinked,
        );
    if (returnedBase <= 0) continue;

    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "VendorCommissionLine" WHERE "id" = ${line.id} FOR UPDATE`;
      const fresh = await tx.vendorCommissionLine.findUnique({ where: { id: line.id } });
      if (!fresh || fresh.status === "VOIDED") return;
      // Pre-Phase-1 full chargeback already reversed this line.
      const legacy = await tx.vendorRefund.findFirst({
        where: {
          vendorId: fresh.vendorId,
          orderId,
          commissionLineId: null,
          reason: { startsWith: VENDOR_LEGACY_REVERSAL_PREFIX },
        },
        select: { id: true },
      });
      if (legacy) return;

      const keptBase = Math.max(0, basePoisha - returnedBase);
      const keptCommission = Math.floor((keptBase * fresh.commissionBps) / 10_000);
      const keptEarning = Math.max(0, keptBase - keptCommission);
      const targetClawed = Math.max(0, fresh.vendorEarningPoisha - keptEarning);
      const refundRows = await tx.vendorRefund.findMany({
        where: { commissionLineId: fresh.id },
        select: { amountPoisha: true },
      });
      const refundSum = refundRows.reduce((s, r) => s + r.amountPoisha, 0);
      // Adjustment-mode rows are already inside adjustmentPoisha;
      // debt rows (after PAID) push the refund sum past it. The max
      // is the true already-clawed figure in both regimes.
      const alreadyClawed = Math.max(-Math.min(0, fresh.adjustmentPoisha), refundSum);
      const delta = targetClawed - alreadyClawed;

      if (delta > 0) {
        const sourceKey =
          `vendor-refund:cum:order:${orderId}:line:${fresh.id}:cum:${returnedBase}`;
        const existingRow = await tx.vendorRefund.findUnique({
          where: { sourceKey },
          select: { id: true },
        });
        if (!existingRow) {
          await tx.vendorRefund.create({
            data: {
              vendorId: fresh.vendorId,
              orderId,
              amountPoisha: delta,
              reason:
                `Commission clawback (cumulative returned base ${returnedBase} of ${basePoisha} poisha; ` +
                `kept earning ${keptEarning} poisha) — order ${orderId}.`,
              commissionLineId: fresh.id,
              sourceKey,
            },
          });
        }
      }

      if (fresh.status === "PAID") return; // debt row above is the clawback
      const targetAdjustment = keptEarning - fresh.vendorEarningPoisha;
      const nextStatus =
        keptEarning <= 0
          ? "VOIDED"
          : fresh.status === "PENDING"
            ? "PENDING"
            : "PAYABLE";
      if (
        fresh.adjustmentPoisha !== targetAdjustment ||
        fresh.status !== nextStatus
      ) {
        await tx.vendorCommissionLine.update({
          where: { id: fresh.id },
          data: { adjustmentPoisha: targetAdjustment, status: nextStatus },
        });
      }
    });
  }
}

/* ------------------------------------------------------------------ */
/* Sub-order status sync                                               */
/* ------------------------------------------------------------------ */

/**
 * Keep VendorSubOrder rows truthful on parent cancel/return and
 * restamp codCollectedPoisha. Phase 5 collected discipline: a slice
 * ending CANCELLED/RETURNED restamps to its allocation share (net
 * of refunds); a surviving slice never drops below its parcel COD
 * stamp just because a sibling was refunded (the pro-rata
 * allocation would spread the sibling's refund across every parcel).
 * A slice whose items are all on completed returns moves to
 * RETURNED even when the parent order stays DELIVERED (partial
 * return); terminal slices are never moved backwards. The in-memory
 * ctx rows are mutated to match the writes.
 */
async function syncSubOrdersOnReversal(
  ctx: OrderMoneyContext,
  cum: CumulativeReturn,
): Promise<void> {
  if (ctx.subOrders.length === 0) return;
  const allocation = allocateCollectedToSubOrders(ctx);
  const parentStatus = ctx.order.status;
  for (const sub of ctx.subOrders) {
    let nextStatus: string | null = null;
    if (parentStatus === "CANCELLED" && sub.status !== "CANCELLED" && sub.status !== "RETURNED") {
      nextStatus = "CANCELLED";
    } else if (
      (parentStatus === "RETURNED" || parentStatus === "REFUNDED") &&
      sub.status !== "RETURNED" &&
      sub.status !== "CANCELLED"
    ) {
      nextStatus = "RETURNED";
    } else if (sub.status === "DELIVERED" || sub.status === "SHIPPED") {
      const sliceItems = ctx.items.filter(
        (item) =>
          item.subOrderId === sub.id ||
          (item.subOrderId === null && sub.vendorId !== null && item.vendorId === sub.vendorId),
      );
      const allReturned =
        sliceItems.length > 0 &&
        sliceItems.every((item) => cum.fullyReturnedItemIds.has(item.id));
      if (allReturned) nextStatus = "RETURNED";
    }
    const endingStatus = nextStatus ?? sub.status;
    const collected =
      endingStatus === "CANCELLED" || endingStatus === "RETURNED"
        ? (allocation.get(sub.id) ?? 0)
        : Math.max(
            allocation.get(sub.id) ?? 0,
            Math.min(sub.codCollectedPoisha, sub.totalPoisha),
          );
    if (!nextStatus && collected === sub.codCollectedPoisha) continue;
    await prisma.vendorSubOrder.update({
      where: { id: sub.id },
      data: {
        codCollectedPoisha: collected,
        ...(nextStatus
          ? {
              status: nextStatus,
              ...(nextStatus === "CANCELLED" ? { cancelledAt: new Date() } : {}),
            }
          : {}),
      },
    });
    sub.codCollectedPoisha = collected;
    if (nextStatus) sub.status = nextStatus;
  }
}

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */

/**
 * Programme reversal for a return/refund event on an order in ANY
 * status (partial return completion, refund SENT/CONFIRMED, gateway
 * refund observed by markOrderPayment). Cumulative-target, exactly
 * once, never throws.
 */
export async function runProgrammeReversalHooks(
  orderId: string,
  trigger: string,
): Promise<void> {
  try {
    const ctx = await loadOrderMoneyContext(orderId);
    if (!ctx) return;
    const cum = await computeCumulativeReturn(ctx);
    const sections: Array<[string, () => Promise<void>]> = [
      ["loyalty-family", () => reverseLoyaltyFamily(ctx, cum)],
      ["store-credit", () => restoreStoreCredit(ctx, cum)],
      ["reseller", () => reverseReseller(ctx, cum)],
      ["vendors", () => reverseVendors(ctx, cum)],
      ["sub-order-sync", () => syncSubOrdersOnReversal(ctx, cum)],
    ];
    // Coupon usage restores only on a genuinely full money reversal:
    // parent RETURNED/REFUNDED/CANCELLED, or money-moved refunds
    // covering the order total. A partial return keeps the coupon
    // consumed (the customer kept part of its value).
    const couponRestore =
      ["RETURNED", "REFUNDED", "CANCELLED"].includes(ctx.order.status) ||
      (ctx.order.totalPoisha > 0 && cum.sentRefundPoisha >= ctx.order.totalPoisha);
    if (couponRestore) {
      sections.push(["coupon", () => restoreCouponUsage(orderId)]);
    }
    // Phase 5: slices may now justify a parent move the triggering
    // event did not make itself (last slice cancelled -> parent
    // CANCELLED; all returned -> RETURNED walk). The reconcile only
    // walks forward through the funnel and no-ops when the parent
    // already matches, so parent-cancel/return replays converge.
    if (ctx.subOrders.length > 0) {
      sections.push([
        "parent-reconcile",
        async () => {
          const lifecycle = await import("./suborder-lifecycle");
          await lifecycle.reconcileParentOrderFromSubOrders(orderId, "system");
        },
      ]);
    }
    for (const [section, run] of sections) {
      try {
        await run();
      } catch (err) {
        logReversalError(`${section} (${trigger})`, orderId, err);
      }
    }
  } catch (err) {
    logReversalError(`load (${trigger})`, orderId, err);
  }
}

/**
 * Full reversal for an order that has JUST been persisted as
 * CANCELLED, RETURNED or REFUNDED. Never throws.
 */
export async function runReversalHooks(orderId: string): Promise<void> {
  try {
    const row = await prisma.order.findFirst({
      where: { id: orderId, deletedAt: null },
      select: { id: true, status: true },
    });
    if (!row) return;
    if (row.status === "CANCELLED") {
      // Coupon + gift card restore (pre-delivery cancel semantics),
      // then the programme reversal: redeemed points come back in
      // full; earn/referral/affiliate/reseller/vendor sections no-op
      // unless a credit somehow exists.
      try {
        await restoreCouponUsage(row.id);
      } catch (err) {
        logReversalError("coupon", row.id, err);
      }
      try {
        await restoreGiftCard(row.id);
      } catch (err) {
        logReversalError("gift-card", row.id, err);
      }
      await runProgrammeReversalHooks(row.id, "order-cancelled");
      return;
    }
    if (row.status !== "RETURNED" && row.status !== "REFUNDED") return;
    await runProgrammeReversalHooks(row.id, `order-${row.status.toLowerCase()}`);
  } catch (err) {
    logReversalError("load", orderId, err);
  }
}
