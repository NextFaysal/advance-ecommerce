/**
 * POST /api/v1/admin/customers/[id]/anonymize — admin-side account
 * deletion (CRM W2, customers.edit). Reuses the SAME anonymisation
 * service as customer self-service (src/privacy/anonymise.ts):
 * orders/ledger retained, identity tombstoned, sessions revoked,
 * facebookId/referralCode cleared so the person can re-register.
 * Destructive, so the body must carry { confirm: "ANONYMIZE",
 * reason } — the reason lands in the audit log with the staff actor.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { anonymiseCustomerAccount } from "@/privacy/anonymise";
import { requestMeta } from "@/customers/admin-core";
import { adminErr, requireCustomerAdmin } from "@/customers/admin-guard";

const bodySchema = z.object({
  confirm: z.literal("ANONYMIZE"),
  reason: z.string().trim().min(3).max(500),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireCustomerAdmin("customers.edit");
  if ("error" in auth) return auth.error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return adminErr(
      "CONFIRM_REQUIRED",
      'Send { confirm: "ANONYMIZE", reason: "..." } to anonymise this customer.',
      400,
    );
  }
  const result = await anonymiseCustomerAccount(params.id, {
    proof: "admin",
    actorId: auth.session.user.id,
    reason: parsed.data.reason,
    ...requestMeta(req),
  });
  if (result === null) {
    return adminErr("NOT_FOUND", "Customer not found (or already anonymised).", 404);
  }
  return NextResponse.json({ data: { anonymised: true, ...result } });
}
