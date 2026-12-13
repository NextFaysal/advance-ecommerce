/**
 * Record a partial payment against an order — wave 3D (doc 36,
 * item A12). Server-only.
 *
 * This is the staff-side money fact the Advanced Orders payment
 * panel was missing. It follows the codebase's one money rule:
 * persist the payment fact FIRST, then let the order-paid funnel
 * (markOrderPayment in src/orders/repository.ts) recompute the
 * order's payment status from persisted rows — the same sequence
 * the gateway stores, the COD collection recorder and the manual
 * TrxID review all use. The persisted fact here is a Payment row
 * (amountPoisha = paidPoisha = the recorded amount, status PAID)
 * stamped with the recording staff member (approvedById/approvedAt —
 * the columns exist for exactly this) plus a bilingual timeline
 * note on the order.
 *
 * Validation mirrors the panel's own figures (src/orders/refunds.ts
 * money facts): due = total − (grossPaid − money-moved refunds),
 * where grossPaid = Σ Payment.paidPoisha + Σ APPROVED manual TrxID
 * submissions (paymentId null). The amount must be a positive
 * integer poisha and may NEVER exceed the due — an overpayment is
 * rejected, not clamped (the ./partial.ts invariant).
 *
 * The (method, gatewayTransactionId) UNIQUE index on Payment is the
 * duplicate backstop: re-recording the same method + reference is
 * refused as DUPLICATE_REFERENCE instead of double-counting money.
 */
import { prisma } from "@advance-ecommerce/db";
import { markOrderPayment } from "@/orders/repository";
import { duePoisha } from "./partial";
import type { PartialPaymentState } from "./types";
import { emiCollectionBlock, isEmiOrderStatus } from "@/payments/emi/order";

/** Channels staff can record money through from this panel. */
export const RECORDABLE_PAYMENT_METHODS = [
  "BKASH",
  "NAGAD",
  "ROCKET",
  "UPAY",
  "MANUAL_MOBILE_BANKING",
  "COD",
] as const;
export type RecordablePaymentMethod = (typeof RECORDABLE_PAYMENT_METHODS)[number];

export interface RecordPartialPaymentInput {
  amountPoisha: number;
  method: RecordablePaymentMethod;
  /** TrxID / receipt reference (optional). Stored on the Payment row;
   *  never written to the audit log (manual-TrxID rule). */
  reference?: string | null;
  /** Sender phone for mobile-banking receipts (optional). */
  senderNumber?: string | null;
}

export type RecordPartialPaymentResult =
  | {
      ok: true;
      paymentId: string;
      amountPoisha: number;
      method: RecordablePaymentMethod;
      /** The funnel's recomputed order payment status. */
      paymentStatus: string;
      /** Net paid after this recording (gross − money-moved refunds). */
      paidPoisha: number;
      totalPoisha: number;
      dueAfterPoisha: number;
    }
  | {
      ok: false;
      code: "ORDER_NOT_FOUND" | "ORDER_CLOSED" | "INVALID_AMOUNT" | "OVERPAYMENT" | "NOTHING_DUE" | "DUPLICATE_REFERENCE" | "EMI_COLLECTION_BLOCKED";
      error: string;
    };

const CLOSED_STATUSES = ["CANCELLED", "REFUNDED", "RETURNED"] as const;
const MONEY_MOVED_REFUND_STATUSES = ["SENT", "CONFIRMED", "COMPLETED"] as const;

export async function recordPartialPayment(
  orderId: string,
  input: RecordPartialPaymentInput,
  actorId: string,
): Promise<RecordPartialPaymentResult> {
  if (!Number.isInteger(input.amountPoisha) || input.amountPoisha <= 0) {
    return {
      ok: false,
      code: "INVALID_AMOUNT",
      error: "Payment amount must be a positive integer poisha. / পেমেন্টের অঙ্ক ধনাত্মক পূর্ণ পয়সা হতে হবে।",
    };
  }
  const order = await prisma.order.findFirst({
    where: { deletedAt: null, OR: [{ id: orderId }, { orderNo: orderId }] },
    select: { id: true, orderNo: true, status: true, totalPoisha: true, emiStatus: true },
  });
  if (!order) {
    return { ok: false, code: "ORDER_NOT_FOUND", error: "Order not found. / অর্ডার পাওয়া যায়নি।" };
  }
  if ((CLOSED_STATUSES as readonly string[]).includes(order.status)) {
    return {
      ok: false,
      code: "ORDER_CLOSED",
      error: `Order is ${order.status}; no payment can be recorded against it. / অর্ডারটি ${order.status} — এর বিপরীতে পেমেন্ট রেকর্ড করা যাবে না।`,
    };
  }

  // EMI W4: recording a partial/manual payment against a pending or
  // chosen EMI order would half-collect (or double-collect) the
  // principal outside the bank plan. Staff re-initiate the EMI
  // gateway session from the order's EMI panel instead.
  const emiBlock = emiCollectionBlock(
    isEmiOrderStatus(order.emiStatus) ? order.emiStatus : "none",
  );
  if (emiBlock) {
    return {
      ok: false,
      code: emiBlock.code,
      error: `${emiBlock.copy.bn} / ${emiBlock.copy.en}`,
    };
  }

  const [paymentAgg, manualAgg, refundAgg] = await Promise.all([
    prisma.payment.aggregate({
      where: { orderId: order.id, deletedAt: null },
      _sum: { paidPoisha: true },
    }),
    prisma.manualTrxSubmission.aggregate({
      // paymentId: null — payment-linked submissions (Rocket) carry
      // their money on the Payment; counting both would double-count.
      where: { orderId: order.id, status: "APPROVED", paymentId: null },
      _sum: { amountPoisha: true },
    }),
    prisma.refund.aggregate({
      where: { orderId: order.id, status: { in: [...MONEY_MOVED_REFUND_STATUSES] } },
      _sum: { amountPoisha: true },
    }),
  ]);
  const state: PartialPaymentState = {
    totalPoisha: order.totalPoisha,
    paidPoisha: (paymentAgg._sum.paidPoisha ?? 0) + (manualAgg._sum.amountPoisha ?? 0),
    refundedPoisha: refundAgg._sum.amountPoisha ?? 0,
  };
  const due = duePoisha(state);
  if (due <= 0) {
    return {
      ok: false,
      code: "NOTHING_DUE",
      error: "This order has no outstanding due — nothing to record. / এই অর্ডারে কোনো বাকি নেই — রেকর্ড করার কিছু নেই।",
    };
  }
  if (input.amountPoisha > due) {
    return {
      ok: false,
      code: "OVERPAYMENT",
      error: `Payment of ${input.amountPoisha} poisha exceeds the outstanding due of ${due} poisha. / পেমেন্টের অঙ্ক (${input.amountPoisha} পয়সা) বাকির (${due} পয়সা) বেশি।`,
    };
  }

  const reference = input.reference?.trim() ? input.reference.trim() : null;
  const senderNumber = input.senderNumber?.trim() ? input.senderNumber.trim() : null;
  let paymentId: string;
  try {
    paymentId = await prisma.$transaction(async (tx) => {
      const payment = await tx.payment.create({
        data: {
          orderId: order.id,
          method: input.method,
          amountPoisha: input.amountPoisha,
          paidPoisha: input.amountPoisha,
          status: "PAID",
          gatewayTransactionId: reference,
          senderNumber,
          approvedById: actorId,
          approvedAt: new Date(),
        },
        select: { id: true },
      });
      await tx.orderNote.create({
        data: {
          orderId: order.id,
          authorId: actorId,
          text: `আংশিক পেমেন্ট রেকর্ড করা হয়েছে: ${input.amountPoisha} পয়সা (${input.method})${reference ? ` — রেফারেন্স ${reference}` : ""}। / Partial payment recorded: ${input.amountPoisha} poisha via ${input.method}${reference ? ` — reference ${reference}` : ""}. [advanced-orders:partial-payment:${payment.id}]`,
        },
      });
      return payment.id;
    });
  } catch (err) {
    if (typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002") {
      return {
        ok: false,
        code: "DUPLICATE_REFERENCE",
        error: "A payment with this method + reference is already recorded — refusing to count the same money twice. / এই মাধ্যম + রেফারেন্সে পেমেন্ট আগেই রেকর্ড আছে — একই টাকা দুবার গোনা হবে না।",
      };
    }
    throw err;
  }

  const marked = await markOrderPayment(order.id, {
    source: "staff_recorded",
    reference: paymentId,
  });
  const paidPoisha = marked?.paidPoisha ?? state.paidPoisha - state.refundedPoisha + input.amountPoisha;
  return {
    ok: true,
    paymentId,
    amountPoisha: input.amountPoisha,
    method: input.method,
    paymentStatus: marked?.paymentStatus ?? "PARTIAL",
    paidPoisha,
    totalPoisha: order.totalPoisha,
    dueAfterPoisha: Math.max(0, order.totalPoisha - paidPoisha),
  };
}
