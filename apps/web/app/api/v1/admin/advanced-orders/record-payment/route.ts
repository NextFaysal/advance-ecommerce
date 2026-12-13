/**
 * Record a partial payment — POST
 * /api/v1/admin/advanced-orders/record-payment (wave 3D, doc 36 A12).
 *
 * Body: { orderId, amountPoisha, method, reference?, senderNumber? }.
 * src/advanced-orders/record-payment.ts owns the money rules
 * (positive integer poisha, never above the outstanding due,
 * duplicate method+reference refused); this route authenticates,
 * validates the body shape and audits.
 *
 * Guard: payments.verify_manual — the same permission that approves
 * manual TrxID money claims, since recording a payment is the same
 * act (confirming money received against an order).
 * Flag: module.advanced_orders (403 FEATURE_LOCKED while OFF).
 *
 * The audit row deliberately omits the reference/TrxID and sender
 * number — the manual-TrxID rule: references live on the Payment row
 * and the order timeline, never in the audit log.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { guardError, requireAdmin } from "@/reports/guard";
import { writeAudit } from "@/lib/audit";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { isFeatureEnabled } from "@/lib/feature-flags";
import {
  recordPartialPayment,
  RECORDABLE_PAYMENT_METHODS,
} from "@/advanced-orders/record-payment";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  orderId: z.string().min(1),
  amountPoisha: z.number().int().positive(),
  method: z.enum(RECORDABLE_PAYMENT_METHODS),
  reference: z.string().trim().max(120).optional().nullable(),
  senderNumber: z.string().trim().max(20).optional().nullable(),
});

const ERROR_HTTP: Record<string, number> = {
  ORDER_NOT_FOUND: 404,
  ORDER_CLOSED: 409,
  INVALID_AMOUNT: 400,
  OVERPAYMENT: 422,
  NOTHING_DUE: 409,
  DUPLICATE_REFERENCE: 409,
  EMI_COLLECTION_BLOCKED: 409,
};

export async function POST(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("payments.verify_manual");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isFeatureEnabled("module.advanced_orders")) {
    return NextResponse.json(
      {
        error: {
          code: "FEATURE_LOCKED",
          message: "Advanced orders module is locked for this install (module.advanced_orders is OFF).",
        },
      },
      { status: 403 },
    );
  }
  const body = await req.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid payment input.",
          details: parsed.error.issues,
        },
      },
      { status: 400 },
    );
  }
  const result = await recordPartialPayment(
    parsed.data.orderId,
    {
      amountPoisha: parsed.data.amountPoisha,
      method: parsed.data.method,
      reference: parsed.data.reference ?? null,
      senderNumber: parsed.data.senderNumber ?? null,
    },
    guard.userId,
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: { code: result.code, message: result.error } },
      { status: ERROR_HTTP[result.code] ?? 400 },
    );
  }
  await writeAudit({
    actorId: guard.userId,
    action: "advanced_orders.record_partial_payment",
    entityType: "Order",
    entityId: parsed.data.orderId,
    afterJson: {
      paymentId: result.paymentId,
      amountPoisha: result.amountPoisha,
      method: result.method,
      paymentStatus: result.paymentStatus,
      dueAfterPoisha: result.dueAfterPoisha,
    },
    ip: req.headers.get("x-forwarded-for") ?? undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  });
  return NextResponse.json(
    { data: result, meta: { persistence: "database", persisted: true } },
    { status: 201 },
  );
}
