/**
 * Real EMI — order persistence seam (W3, 2026-12-13).
 *
 * The DB half of ./order.ts: read the EMI view for admin/invoice,
 * and apply gateway evidence idempotently. Evidence application is
 * a guarded read-modify-write: the pure nextEmiStatus() decides, and
 * the update is conditioned on the status we read, so concurrent
 * callback + IPN replays converge instead of clobbering — the loser
 * re-reads and re-decides (bounded retries), and applying the same
 * outcome twice writes the same values (a true no-op when nothing
 * changed, including the evidence columns).
 */
import { prisma } from "@advance-ecommerce/db";
import {
  emiCancelNoteText,
  emiCollectionBlock,
  emiOrderView,
  isEmiOrderStatus,
  nextEmiStatus,
  type EmiGatewayEvidence,
  type EmiOrderStatus,
  type EmiOrderView,
  type EmiCollectionBlockCode,
  type EmiPaymentOutcome,
} from "./order";

const EMI_SELECT = {
  emiBankId: true,
  emiBankName: true,
  emiMonths: true,
  emiRateBps: true,
  emiMonthlyPoisha: true,
  emiInterestPoisha: true,
  emiBearer: true,
  emiTotalPayablePoisha: true,
  emiMerchantCostPoisha: true,
  emiSchedulePoisha: true,
  emiStatus: true,
  emiGatewayInstalment: true,
  emiGatewayChargePoisha: true,
  emiCardIssuer: true,
} as const;

/** EMI view for one order; null for non-EMI / unknown orders. */
export async function getOrderEmiView(orderId: string): Promise<EmiOrderView | null> {
  const row = await prisma.order
    .findUnique({ where: { id: orderId }, select: EMI_SELECT })
    .catch(() => null);
  return row ? emiOrderView(row) : null;
}

export interface ApplyEmiEvidenceResult {
  /** Status after application ("none" when the order has no EMI). */
  status: EmiOrderStatus;
  /** True when this call changed the stored row. */
  changed: boolean;
}

/**
 * Record a gateway outcome + validation evidence on the order.
 * Safe on non-EMI orders (no-op), safe under replay (idempotent),
 * and never downgrades "chosen". Evidence columns only ever fill
 * forward: a later record without emi fields does not erase earlier
 * evidence.
 */
export async function applyEmiGatewayEvidence(
  orderId: string,
  outcome: EmiPaymentOutcome,
  evidence: EmiGatewayEvidence,
): Promise<ApplyEmiEvidenceResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await prisma.order.findUnique({
      where: { id: orderId },
      select: EMI_SELECT,
    });
    if (!row || !row.emiBankId || row.emiStatus === "none") {
      return { status: "none", changed: false };
    }
    const current: EmiOrderStatus = isEmiOrderStatus(row.emiStatus)
      ? row.emiStatus
      : "pending";
    const next = nextEmiStatus(current, outcome, evidence);
    const data = {
      emiStatus: next,
      emiGatewayInstalment: evidence.instalment ?? row.emiGatewayInstalment,
      emiGatewayChargePoisha: evidence.chargePoisha ?? row.emiGatewayChargePoisha,
      emiCardIssuer: evidence.cardIssuer ?? row.emiCardIssuer,
    };
    const unchanged =
      data.emiStatus === row.emiStatus &&
      data.emiGatewayInstalment === row.emiGatewayInstalment &&
      data.emiGatewayChargePoisha === row.emiGatewayChargePoisha &&
      data.emiCardIssuer === row.emiCardIssuer;
    if (unchanged) return { status: next, changed: false };
    const updated = await prisma.order.updateMany({
      // Guard on the status we decided from: a concurrent writer
      // (callback vs IPN) makes this match 0 rows and we re-decide.
      where: { id: orderId, emiStatus: row.emiStatus },
      data,
    });
    if (updated.count === 1) {
      if (next === "not_applied" && current !== "not_applied") {
        // Admin attention trail on the order timeline — the customer
        // chose EMI but paid in full; staff may need to explain why
        // no instalments will appear on the card statement.
        await prisma.orderNote
          .create({
            data: {
              orderId,
              authorId: null,
              text: "EMI প্রযোজ্য হয়নি: গ্রাহক EMI বেছে নিয়েছিলেন কিন্তু গেটওয়েতে পুরো টাকা পরিশোধ হয়েছে (কার্ড EMI-যোগ্য না হতে পারে, অথবা মার্চেন্ট অ্যাকাউন্টে EMI চালু নেই)। অর্ডারটি বৈধ। / EMI not applied: the customer chose EMI but paid in full at the gateway (card may be EMI-ineligible, or EMI is not activated on the merchant account). The order stands.",
            },
          })
          .catch(() => {});
      }
      return { status: next, changed: true };
    }
  }
  // Contended three times: report the freshest state, write nothing.
  const row = await prisma.order
    .findUnique({ where: { id: orderId }, select: { emiStatus: true } })
    .catch(() => null);
  return {
    status: row && isEmiOrderStatus(row.emiStatus) ? row.emiStatus : "pending",
    changed: false,
  };
}

/* ------------------------------------------------------------------ */
/* W4 hardening seams                                                  */
/* ------------------------------------------------------------------ */


/** EMI status for an order reference (id or orderNo); "none" when the
 *  order is unknown or carries no EMI. Never throws — callers on
 *  money paths treat a lookup failure as "none" only where their own
 *  order resolution will fail anyway (link creation resolves the
 *  order in the store and errors there). */
export async function getOrderEmiStatusByRef(
  orderRef: string,
): Promise<EmiOrderStatus> {
  const row = await prisma.order
    .findFirst({
      where: { deletedAt: null, OR: [{ id: orderRef }, { orderNo: orderRef }] },
      select: { emiStatus: true },
    })
    .catch(() => null);
  return row && isEmiOrderStatus(row.emiStatus) ? row.emiStatus : "none";
}

/**
 * The payment-link / advance / partial-collection guard (W4): every
 * link-issuing and link-paying path consults this before collecting
 * outside the EMI gateway session. Returns the bilingual block, or
 * null when collection may proceed.
 */
export async function emiCollectionBlockForOrderRef(
  orderRef: string,
): Promise<{ code: EmiCollectionBlockCode; copy: { bn: string; en: string } } | null> {
  return emiCollectionBlock(await getOrderEmiStatusByRef(orderRef));
}

/**
 * Cancel seam (W4): cancelling an order never cancels a bank EMI
 * plan. When a "chosen" (or pending/failed) EMI order is cancelled,
 * leave the honest warning on the timeline so staff refund through
 * the gateway instead of assuming the plan died with the order.
 * Never throws; a no-op on non-EMI orders.
 */
export async function noteEmiOrderCancelled(orderId: string): Promise<void> {
  try {
    const row = await prisma.order.findUnique({
      where: { id: orderId },
      select: { emiStatus: true },
    });
    if (!row || !isEmiOrderStatus(row.emiStatus)) return;
    const text = emiCancelNoteText(row.emiStatus);
    if (!text) return;
    await prisma.orderNote.create({ data: { orderId, authorId: null, text } });
  } catch {
    // Timeline honesty is best-effort; the cancel itself already landed.
  }
}
