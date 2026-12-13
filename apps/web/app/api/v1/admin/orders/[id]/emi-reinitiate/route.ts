/**
 * POST /api/v1/admin/orders/[id]/emi-reinitiate — EMI W4.
 *
 * Staff re-initiation of the gateway EMI session for an EMI order
 * whose customer abandoned (or was declined on) the hosted page.
 * This is the ONLY collection path for a pending/failed EMI order:
 * payment links are blocked on EMI orders (they would collect the
 * principal outside the instalment plan), so staff start a fresh
 * SSLCommerz EMI session here and send the returned URL to the
 * customer.
 *
 * Guards: payments.verify_manual (same permission that issues
 * payment links); order must carry an EMI snapshot in pending/failed
 * (chosen/not_applied are already paid — a second session could
 * double-charge); per-order rate limit so sessions cannot be spammed.
 * Each initiation uses a fresh attempt key (the abandoned session's
 * tran_id must not be reused) and is audited + noted on the timeline.
 * The response warns that any earlier gateway link should be treated
 * as superseded — the gateway may still honour it, and paying both
 * would double-collect (the verify funnel would then show two PAID
 * attempts for staff to refund).
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { writeAudit } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { initiatePrepaidPayment } from "@/payments/initiate";
import {
  emiReinitiationBlock,
  isEmiOrderStatus,
} from "@/payments/emi/order";

function err(code: string, message: string, status: number) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const guard = await requireAdmin("payments.verify_manual");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  const order = await prisma.order
    .findFirst({
      where: { deletedAt: null, OR: [{ id: params.id }, { orderNo: params.id }] },
      select: {
        id: true,
        orderNo: true,
        totalPoisha: true,
        customerPhone: true,
        paymentMethod: true,
        status: true,
        emiStatus: true,
        emiMonths: true,
        emiBankName: true,
      },
    })
    .catch(() => null);
  if (!order) return err("ORDER_NOT_FOUND", "Order not found. / অর্ডার পাওয়া যায়নি।", 404);

  const status = isEmiOrderStatus(order.emiStatus) ? order.emiStatus : "none";
  const block = emiReinitiationBlock(status);
  if (block) {
    return err(block.code, `${block.copy.bn} / ${block.copy.en}`, 409);
  }
  if (order.status === "CANCELLED" || order.status === "REFUNDED") {
    return err(
      "ORDER_TERMINAL",
      "বাতিল/রিফান্ড করা অর্ডারে EMI পেমেন্ট শুরু করা যাবে না। / EMI payment cannot be started on a cancelled/refunded order.",
      409,
    );
  }
  if (!order.emiMonths) {
    return err(
      "EMI_NOT_AN_EMI_ORDER",
      "এই অর্ডারে EMI পরিকল্পনা নেই। / This order has no EMI plan.",
      409,
    );
  }

  const limit = await checkRateLimit(`emi-reinitiate:${order.id}`, 5, 60 * 60 * 1000);
  if (!limit.allowed) {
    return err(
      "RATE_LIMITED",
      "এক ঘণ্টায় অনেকবার EMI পেমেন্ট শুরু করা হয়েছে — কিছুক্ষণ পরে আবার চেষ্টা করুন। / Too many EMI payment initiations for this order in the last hour — try again later.",
      429,
    );
  }

  const result = await initiatePrepaidPayment(
    {
      id: order.id,
      orderNo: order.orderNo,
      totalPoisha: order.totalPoisha,
      paymentMethod: "sslcommerz",
      customerPhone: order.customerPhone,
      emi: { months: order.emiMonths },
    },
    // Fresh attempt per staff action: the abandoned session's
    // tran_id is never reused.
    { idempotencyKey: `emi-reinit-${order.id}-${Date.now()}` },
  );

  await writeAudit({
    actorId: guard.userId,
    action: "orders.emi_reinitiate",
    entityType: "Order",
    entityId: order.id,
    beforeJson: { emiStatus: status },
    afterJson: {
      emiStatus: status,
      months: order.emiMonths,
      initiationStatus: result.status,
    },
  }).catch(() => {});
  await prisma.orderNote
    .create({
      data: {
        orderId: order.id,
        authorId: guard.userId,
        text:
          result.status === "initiated"
            ? `EMI গেটওয়ে পেমেন্ট আবার শুরু করা হয়েছে (${order.emiBankName ?? "EMI"}, ${order.emiMonths} মাস) — নতুন লিংক গ্রাহককে পাঠাতে হবে; আগের গেটওয়ে লিংক বাতিল ধরে নিতে বলুন, দুটোতেই পেমেন্ট করলে দ্বিগুণ চার্জ হতে পারে। / EMI gateway payment re-initiated (${order.emiBankName ?? "EMI"}, ${order.emiMonths} months) — send the new link to the customer and tell them to ignore any earlier gateway link; paying both could double-charge.`
            : `EMI গেটওয়ে পেমেন্ট আবার শুরু করার চেষ্টা ব্যর্থ (${result.status}): ${result.message ?? ""} / EMI gateway re-initiation attempt did not produce a session (${result.status}): ${result.message ?? ""}`,
      },
    })
    .catch(() => {});

  if (result.status !== "initiated" || !result.url) {
    return NextResponse.json(
      {
        error: {
          code: result.status === "not_configured" ? "EMI_GATEWAY_NOT_CONFIGURED" : "EMI_INITIATION_FAILED",
          message: result.message ?? "EMI initiation failed.",
        },
      },
      { status: result.status === "not_configured" ? 409 : 502 },
    );
  }
  return NextResponse.json({
    data: {
      url: result.url,
      months: order.emiMonths,
      warningBn:
        "এই নতুন লিংকটি গ্রাহককে পাঠান এবং আগের গেটওয়ে লিংক ব্যবহার না করতে বলুন — দুটোতেই পেমেন্ট করলে দ্বিগুণ চার্জ হতে পারে।",
      warningEn:
        "Send this new link to the customer and tell them not to use any earlier gateway link — paying both could double-charge.",
    },
    meta: { db: "PRISMA", source: "DATABASE" },
  });
}
