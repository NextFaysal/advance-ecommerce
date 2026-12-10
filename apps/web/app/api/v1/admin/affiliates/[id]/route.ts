import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import { normalizeBdPhone } from "@/checkout/validation";
import { hashPortalPin, isValidPortalPin } from "@/reseller/portal-auth";
import { notifyAffiliateApplicationDecision } from "@/loyalty/notifications";
import { LOYALTY_MANAGE_PERMISSION } from "../../../../../admin/loyalty/server-data";
import {
  affiliateCodeSchema,
  affiliateSlugSchema,
  auditLoyalty,
  dbNotReady,
  featureLocked,
  isUniqueViolation,
  jsonError,
} from "../../loyalty/shared";

// Affiliate partner mutations (Phase 2) — loyalty.manage for all.
// PATCH actions:
//   APPROVE   PENDING -> ACTIVE   (flag-gated: opens a liability channel)
//   REJECT    PENDING -> REJECTED (reason stored as rejectionReason)
//   SUSPEND   ACTIVE  -> SUSPENDED
//   ACTIVATE  SUSPENDED/REJECTED/DISABLED -> ACTIVE (flag-gated)
//   DISABLE   any live status -> DISABLED
//   DELETE    soft-delete (deletedAt + DISABLED; history kept)
//   RESTORE   clear deletedAt -> SUSPENDED (never straight to ACTIVE)
//   UPDATE_PROFILE  name/email/phone/code/slug/payout method+account
//   SET_RATE  commissionBps (0 = programme default; prices FUTURE
//             orders only — order-time snapshots never reprice)
//   SET_PIN   portal PIN set/reset: only the scrypt hash is stored
//             (same format as Reseller.portalPinHash), plaintext is
//             never returned/logged/audited, and sessionVersion is
//             bumped so existing portal sessions die immediately.
// Non-activation edits/reversals work while module.loyalty is OFF.
const patchSchema = z.object({
  action: z.enum([
    "APPROVE",
    "REJECT",
    "SUSPEND",
    "ACTIVATE",
    "DISABLE",
    "DELETE",
    "RESTORE",
    "UPDATE_PROFILE",
    "SET_RATE",
    "SET_PIN",
  ]),
  reason: z.string().trim().max(500).optional(),
  commissionBps: z.number().int().min(0).max(5000).optional(),
  pin: z.string().optional(),
  name: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().max(160).nullable().optional(),
  phone: z.string().trim().min(6).max(20).optional(),
  code: affiliateCodeSchema.optional(),
  slug: affiliateSlugSchema.nullable().optional(),
  payoutMethod: z.string().trim().max(40).nullable().optional(),
  payoutAccountNote: z.string().trim().max(300).nullable().optional(),
  applicationNote: z.string().trim().max(1000).nullable().optional(),
});

const TRANSITIONS: Record<string, { from: string[]; to: string }> = {
  APPROVE: { from: ["PENDING"], to: "ACTIVE" },
  REJECT: { from: ["PENDING"], to: "REJECTED" },
  SUSPEND: { from: ["ACTIVE"], to: "SUSPENDED" },
  ACTIVATE: { from: ["SUSPENDED", "REJECTED", "DISABLED"], to: "ACTIVE" },
  DISABLE: { from: ["ACTIVE", "PENDING", "SUSPENDED"], to: "DISABLED" },
};

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireAdmin(LOYALTY_MANAGE_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonError(400, "INVALID_INPUT", "Invalid affiliate action.", parsed.error.issues);
  }
  const input = parsed.data;
  const reasonRequired = ["REJECT", "SUSPEND", "DISABLE", "DELETE", "SET_RATE"].includes(input.action);
  if (reasonRequired && (!input.reason || input.reason.length < 3)) {
    return jsonError(400, "REASON_REQUIRED", `A reason (3+ chars) is required for ${input.action}.`);
  }
  if ((input.action === "APPROVE" || input.action === "ACTIVATE") && !(await isLoyaltyEnabled())) {
    return featureLocked("affiliate activation");
  }

  try {
    const partner = await prisma.affiliatePartner.findUnique({ where: { id: params.id } });
    if (!partner) return jsonError(404, "NOT_FOUND", "Affiliate partner not found.");
    const now = new Date();
    let data: Record<string, unknown> = {};
    let auditAction = `loyalty.affiliate.${input.action.toLowerCase()}`;
    let before: Record<string, unknown> = { status: partner.status };
    let after: Record<string, unknown> = {};

    const transition = TRANSITIONS[input.action];
    if (transition) {
      if (partner.deletedAt) {
        return jsonError(422, "DELETED", "Partner is deleted — restore before changing status.");
      }
      if (!transition.from.includes(partner.status)) {
        return jsonError(
          422,
          "INVALID_TRANSITION",
          `Cannot ${input.action} a partner in status ${partner.status}.`,
        );
      }
      data = { status: transition.to };
      if (transition.to === "ACTIVE") data.approvedAt = now;
      if (input.action === "SUSPEND") data.suspendedAt = now;
      if (input.action === "REJECT") data.rejectionReason = input.reason;
      if (input.action === "APPROVE" || input.action === "ACTIVATE") data.rejectionReason = null;
      after = { status: transition.to };
    } else if (input.action === "DELETE") {
      if (partner.deletedAt) return jsonError(422, "ALREADY_DELETED", "Partner is already deleted.");
      data = { deletedAt: now, status: "DISABLED", sessionVersion: { increment: 1 } };
      after = { status: "DISABLED", deleted: true };
    } else if (input.action === "RESTORE") {
      if (!partner.deletedAt) return jsonError(422, "NOT_DELETED", "Partner is not deleted.");
      data = { deletedAt: null, status: "SUSPENDED" };
      after = { status: "SUSPENDED", deleted: false };
    } else if (input.action === "SET_RATE") {
      if (input.commissionBps === undefined) {
        return jsonError(400, "INVALID_INPUT", "commissionBps is required for SET_RATE.");
      }
      before = { commissionBps: partner.commissionBps };
      data = { commissionBps: input.commissionBps };
      after = { commissionBps: input.commissionBps };
    } else if (input.action === "SET_PIN") {
      if (!input.pin || !isValidPortalPin(input.pin)) {
        return jsonError(400, "INVALID_PIN", "PIN must be 4–8 digits.");
      }
      before = { portalPinSet: !!partner.portalPinHash };
      data = {
        portalPinHash: hashPortalPin(input.pin),
        sessionVersion: { increment: 1 },
      };
      after = { portalPinSet: true, sessionsRevoked: true };
      auditAction = "loyalty.affiliate.portal_pin.set";
    } else {
      // UPDATE_PROFILE — only fields actually sent change.
      const fields: Record<string, unknown> = {};
      if (input.name !== undefined) fields.name = input.name;
      if (input.email !== undefined) fields.email = input.email;
      if (input.code !== undefined) fields.code = input.code;
      if (input.slug !== undefined) fields.slug = input.slug;
      if (input.payoutMethod !== undefined) fields.payoutMethod = input.payoutMethod;
      if (input.payoutAccountNote !== undefined) fields.payoutAccountNote = input.payoutAccountNote;
      if (input.applicationNote !== undefined) fields.applicationNote = input.applicationNote;
      if (input.phone !== undefined) {
        const phone = normalizeBdPhone(input.phone);
        if (!phone) return jsonError(400, "INVALID_PHONE", "Phone must be a valid Bangladesh mobile number.");
        fields.phone = phone;
      }
      if (Object.keys(fields).length === 0) {
        return jsonError(400, "INVALID_INPUT", "No profile fields to update.");
      }
      const clashWhere = [
        ...(typeof fields.code === "string" ? [{ code: fields.code }] : []),
        ...(typeof fields.phone === "string" ? [{ phone: fields.phone }] : []),
        ...(typeof fields.slug === "string" ? [{ slug: fields.slug }] : []),
      ];
      if (clashWhere.length) {
        const clash = await prisma.affiliatePartner.findFirst({
          where: { OR: clashWhere, NOT: { id: partner.id } },
          select: { code: true, phone: true, slug: true },
        });
        if (clash) {
          const field =
            clash.code === fields.code ? "code" : clash.phone === fields.phone ? "phone" : "slug";
          return jsonError(409, "DUPLICATE", `Another affiliate partner already uses this ${field}.`);
        }
      }
      before = {
        name: partner.name,
        partnerRef: partner.code,
        slug: partner.slug,
        payoutMethod: partner.payoutMethod,
      };
      data = fields;
      after = {
        name: fields.name ?? partner.name,
        partnerRef: fields.code ?? partner.code,
        slug: fields.slug !== undefined ? fields.slug : partner.slug,
        payoutMethod:
          fields.payoutMethod !== undefined ? fields.payoutMethod : partner.payoutMethod,
        payoutAccountChanged: fields.payoutAccountNote !== undefined,
        phoneChanged: fields.phone !== undefined && fields.phone !== partner.phone,
        emailChanged: fields.email !== undefined && fields.email !== partner.email,
      };
    }

    const updated = await prisma.affiliatePartner.update({
      where: { id: partner.id },
      data: data as never,
    });
    const auditRecorded = await auditLoyalty({
      actorId: guard.userId,
      action: auditAction,
      entityType: "AffiliatePartner",
      entityId: partner.id,
      before,
      after,
      reason:
        input.reason ??
        (input.action === "SET_PIN"
          ? partner.portalPinHash
            ? "Affiliate portal PIN reset from the admin panel; existing portal sessions revoked."
            : "Affiliate portal PIN set from the admin panel (first set)."
          : `Affiliate ${input.action.toLowerCase().replace("_", " ")} from the admin panel.`),
      req,
    });
    // Phase 6: application decision notice (bilingual SMS+email via
    // programme-notice; toggles + dedupe honoured, never throws into
    // the decision). APPROVE, REJECT, and ACTIVATE-from-REJECTED (a
    // reversed rejection is an approval the partner must hear about);
    // SUSPEND/ACTIVATE-from-SUSPENDED are not application decisions.
    if (
      input.action === "APPROVE" ||
      input.action === "REJECT" ||
      (input.action === "ACTIVATE" && partner.status === "REJECTED")
    ) {
      await notifyAffiliateApplicationDecision({
        partnerId: partner.id,
        decision: input.action === "REJECT" ? "REJECTED" : "APPROVED",
        reason: input.action === "REJECT" ? input.reason : null,
        code: updated.code,
        decidedAtIso: now.toISOString(),
      });
    }
    return NextResponse.json({
      data: {
        partner: {
          id: updated.id,
          name: updated.name,
          code: updated.code,
          slug: updated.slug,
          commissionBps: updated.commissionBps,
          status: updated.status,
          portalPinSet: !!updated.portalPinHash,
          deletedAt: updated.deletedAt?.toISOString() ?? null,
        },
        auditRecorded,
      },
      meta: { persistence: "database" },
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      return jsonError(409, "DUPLICATE", "Code, slug or phone already belongs to another affiliate partner.");
    }
    return dbNotReady();
  }
}
