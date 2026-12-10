import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import {
  AFFILIATE_PAYOUT_METHODS,
  AFF_ERR,
  auditAffiliatePortal,
  requireAffiliate,
} from "../../../../../(store)/affiliate/_portal-lib";

// Affiliate portal profile edit (Phase 6) — own row only (partner
// id from the session). Name / email / payout method + account are
// self-service; phone (login identity) and code/slug (attribution
// identity) are admin-only, so a partner can never hijack another
// identity or break live share links. Audited; the account note
// itself is never written to the audit log (changed-flag only).
// Works while module.loyalty is OFF (existing-liability housekeeping).

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().max(160).nullable().optional(),
  payoutMethod: z.enum(AFFILIATE_PAYOUT_METHODS).nullable().optional(),
  payoutAccountNote: z.string().trim().max(300).nullable().optional(),
});

export async function PATCH(req: Request) {
  const gate = await requireAffiliate();
  if (!gate.ok) return gate.response;
  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return AFF_ERR.invalid(
      parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  const input = parsed.data;
  const fields: {
    name?: string;
    email?: string | null;
    payoutMethod?: string | null;
    payoutAccountNote?: string | null;
  } = {};
  if (input.name !== undefined) fields.name = input.name;
  if (input.email !== undefined) fields.email = input.email?.trim() ? input.email.trim() : null;
  if (input.payoutMethod !== undefined) fields.payoutMethod = input.payoutMethod;
  if (input.payoutAccountNote !== undefined) {
    fields.payoutAccountNote = input.payoutAccountNote?.trim()
      ? input.payoutAccountNote.trim()
      : null;
  }
  if (Object.keys(fields).length === 0) return AFF_ERR.invalid();

  try {
    const before = gate.partner;
    const updated = await prisma.affiliatePartner.update({
      where: { id: before.id },
      data: fields,
      select: { id: true, name: true, email: true, payoutMethod: true, payoutAccountNote: true },
    });
    const auditRecorded = await auditAffiliatePortal({
      action: "loyalty.affiliate.profile.update",
      entityType: "AffiliatePartner",
      entityId: before.id,
      partnerId: before.id,
      before: { name: before.name, payoutMethod: before.payoutMethod },
      after: {
        name: updated.name,
        payoutMethod: updated.payoutMethod,
        emailChanged: fields.email !== undefined && fields.email !== before.email,
        payoutAccountChanged:
          fields.payoutAccountNote !== undefined &&
          fields.payoutAccountNote !== before.payoutAccountNote,
      },
      reason: "Affiliate partner updated their portal profile / payout details.",
      req,
    });
    return NextResponse.json({
      data: { partner: updated, auditRecorded },
      meta: { persistence: "database" },
    });
  } catch {
    return AFF_ERR.dbNotReady();
  }
}
