/**
 * B2B due settlement — W2 of the B2B full-ready programme
 * (2026-12-11, audit §3 Critical #2).
 *
 * GET  /api/v1/admin/b2b/customers/[id]/payments
 *   -> the account's order-derived outstanding + its due orders
 *      (oldest first) + credit limit / available credit.
 *      Guard: module.b2b flag -> session -> b2b.view.
 * POST /api/v1/admin/b2b/customers/[id]/payments
 *   -> record money received against the account's dues. Allocates
 *      oldest-due-first across the customer's B2B orders as real
 *      Payment rows (partial supported); overpayment is rejected,
 *      never capped. Transactional under the B2bCustomer row lock,
 *      audit-logged with a required reason, idempotent when the
 *      caller supplies idempotencyKey (the admin card does).
 *      Guard: module.b2b flag -> session -> b2b.manage.
 *      Body: { amountPoisha, method, reason, note?, reference?,
 *              senderNumber?, idempotencyKey? } — money integer poisha.
 *
 * All money logic lives in src/b2b/balances.ts; this route is the
 * guard + validation + envelope only.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { b2bGuardError, requireB2bAdmin } from "@/b2b/guard";
import {
  B2B_DUE_PAYMENT_METHODS,
  listB2bDueOrders,
  recordB2bDuePayment,
} from "@/b2b/balances";

export const dynamic = "force-dynamic";

async function findCustomer(id: string) {
  return prisma.b2bCustomer.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true, companyName: true, contactName: true, phone: true,
      creditLimitPoisha: true, status: true,
    },
  });
}

function notFound() {
  return NextResponse.json(
    { error: { code: "CUSTOMER_NOT_FOUND", message: "B2B গ্রাহক পাওয়া যায়নি। / B2B customer not found." } },
    { status: 404 },
  );
}

export async function GET(
  _req: Request,
  { params }: { params: { id: string } },
) {
  const guard = await requireB2bAdmin("b2b.view");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const customer = await findCustomer(params.id);
  if (!customer) return notFound();
  const dueOrders = await listB2bDueOrders(customer.phone);
  const outstandingPoisha = dueOrders.reduce((s, o) => s + o.remainingPoisha, 0);
  return NextResponse.json({
    data: {
      customer: {
        id: customer.id,
        businessName: customer.companyName,
        contactName: customer.contactName,
        creditLimitPoisha: customer.creditLimitPoisha,
        outstandingPoisha,
        availableCreditPoisha: Math.max(0, customer.creditLimitPoisha - outstandingPoisha),
      },
      dueOrders,
    },
    meta: {
      persistence: "database",
      outstandingSource: "order-derived (src/b2b/balances.ts)",
    },
  });
}

const recordPaymentSchema = z.object({
  amountPoisha: z.number().int().positive(),
  method: z.enum(B2B_DUE_PAYMENT_METHODS),
  reason: z.string().trim().min(1, "Reason is required to record a B2B due payment."),
  note: z.string().trim().max(500).optional(),
  reference: z.string().trim().max(120).optional(),
  senderNumber: z.string().trim().max(32).optional(),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export async function POST(
  req: Request,
  { params }: { params: { id: string } },
) {
  const guard = await requireB2bAdmin("b2b.manage");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const body = await req.json().catch(() => ({}));
  const parsed = recordPaymentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "পেমেন্টের তথ্য ঠিক নয় — অঙ্ক (পয়সা), মাধ্যম ও কারণ আবশ্যক। / Invalid payment — amount (poisha), method and reason are required.",
          details: parsed.error.issues,
        },
      },
      { status: 400 },
    );
  }
  const result = await recordB2bDuePayment(
    { b2bCustomerId: params.id, ...parsed.data },
    {
      id: guard.userId,
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    },
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: { code: result.code, message: result.message, details: result.details } },
      { status: result.httpStatus },
    );
  }
  return NextResponse.json(
    { data: result, meta: { persistence: "database" } },
    { status: result.replayed ? 200 : 201 },
  );
}
