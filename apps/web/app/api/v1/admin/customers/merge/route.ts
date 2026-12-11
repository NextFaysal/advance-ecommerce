/**
 * POST /api/v1/admin/customers/merge — merge a duplicate customer
 * into a survivor (CRM W2, customers.merge).
 * Body: { sourceId, targetId }. Everything the source owns moves
 * to the target; the source is tombstoned (mergedIntoId). See
 * src/customers/merge.ts for the full move list + identity rules.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requestMeta } from "@/customers/admin-core";
import { adminErr, requireCustomerAdmin } from "@/customers/admin-guard";
import { mergeCustomers } from "@/customers/merge";

const bodySchema = z.object({
  sourceId: z.string().min(1),
  targetId: z.string().min(1),
});

export async function POST(req: Request) {
  const auth = await requireCustomerAdmin("customers.merge");
  if ("error" in auth) return auth.error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return adminErr("VALIDATION_ERROR", "Body must be { sourceId, targetId }.", 400);
  }
  const result = await mergeCustomers({
    sourceId: parsed.data.sourceId,
    targetId: parsed.data.targetId,
    actorId: auth.session.user.id,
    ...requestMeta(req),
  });
  if (!result.ok) return adminErr(result.code, result.message, result.status);
  return NextResponse.json({
    data: { merged: true, sourceId: result.sourceId, targetId: result.targetId, moved: result.moved },
  });
}
