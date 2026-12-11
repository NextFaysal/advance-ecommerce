/**
 * Admin store-credit adjust — POST /api/v1/admin/customers/[id]/store-credit
 * CRM W7. Gate: customers.edit (store credit is a core customer
 * money action, not a loyalty-programme action — loyalty.manage
 * stays points-only). Body { deltaPoisha, reason }: signed integer
 * poisha, reason mandatory. The service
 * (src/customers/store-credit.adjustStoreCredit) moves balance +
 * ledger atomically, never negative, and writes the audit row.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { adminErr, requireCustomerAdmin } from "@/customers/admin-guard";
import { adjustStoreCredit } from "@/customers/store-credit";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  deltaPoisha: z.number().int(),
  reason: z.string().trim().min(3).max(500),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireCustomerAdmin("customers.edit");
  if ("error" in auth) return auth.error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return adminErr(
      "VALIDATION_ERROR",
      "Body must be { deltaPoisha: signed integer poisha, reason: string (3-500 chars) }.",
      400,
    );
  }
  const result = await adjustStoreCredit({
    customerId: params.id,
    deltaPoisha: parsed.data.deltaPoisha,
    reason: parsed.data.reason,
    actorId: auth.session.user.id,
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  });
  if (!result.ok) return adminErr(result.code, result.message, result.status);
  return NextResponse.json({
    data: { balanceAfterPoisha: result.balanceAfterPoisha, entryId: result.entryId },
    meta: { db: "PRISMA" },
  });
}
