import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { loadProgrammeConfig } from "@/loyalty/config";
import { payoutEligibility } from "@/loyalty/programme";
import {
  notifyAffiliatePayoutDecision,
  notifyAffiliatePayoutPaid,
} from "@/loyalty/notifications";
import {
  LOYALTY_MANAGE_PERMISSION,
  LOYALTY_READ_PERMISSION,
  loadLoyaltyAdminData,
} from "../../../../../admin/loyalty/server-data";
import { auditLoyalty, dbNotReady, jsonError } from "../../loyalty/shared";

// Affiliate payout requests — admin side (Phase 2).
// GET  (loyalty.view): payout requests with partner + allocated
//      commission count (account note only for loyalty.manage).
// POST (loyalty.manage): CREATE / APPROVE / REJECT / MARK_PAID.
//      CREATE allocates the partner's unallocated PAYABLE
//      commissions (net of adjustments, incl. negative correction
//      rows) into one AffiliatePayoutRequest — the allocation and
//      the request commit atomically, so a commission can never be
//      paid twice. Minimum payout comes from live programme
//      config; below-minimum needs allowBelowMinimum + reason.
//      REJECT releases the allocation back to PAYABLE-unallocated.
//      MARK_PAID (from APPROVED only) flips allocated commissions
//      to PAID — it records an EXTERNAL payment (bKash/Nagad/bank);
//      no money moves automatically. All of this is existing
//      liability, so it works while module.loyalty is OFF.
export async function GET() {
  const guard = await requireAdmin(LOYALTY_READ_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  try {
    const data = await loadLoyaltyAdminData(guard.permissions);
    return NextResponse.json({
      data: { payouts: data.payouts, config: data.config.affiliate, flagOn: data.flagOn },
      meta: {
        persistence: "database",
        note: "PAID = staff recorded an external payment; no money moves automatically.",
      },
    });
  } catch {
    return dbNotReady();
  }
}

const postSchema = z.object({
  action: z.enum(["CREATE", "APPROVE", "REJECT", "MARK_PAID"]),
  partnerId: z.string().min(1).optional(),
  payoutId: z.string().min(1).optional(),
  method: z.string().trim().min(1).max(40).optional(),
  accountNote: z.string().trim().min(1).max(300).optional(),
  note: z.string().trim().max(500).optional(),
  allowBelowMinimum: z.boolean().optional(),
});

export async function POST(req: Request) {
  const guard = await requireAdmin(LOYALTY_MANAGE_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const parsed = postSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonError(400, "INVALID_INPUT", "Invalid payout action.", parsed.error.issues);
  }
  const input = parsed.data;
  const now = new Date();

  try {
    if (input.action === "CREATE") {
      if (!input.partnerId) return jsonError(400, "INVALID_INPUT", "partnerId is required for CREATE.");
      const partner = await prisma.affiliatePartner.findUnique({ where: { id: input.partnerId } });
      if (!partner || partner.deletedAt) return jsonError(404, "NOT_FOUND", "Affiliate partner not found.");
      const method = input.method ?? partner.payoutMethod;
      const accountNote = input.accountNote ?? partner.payoutAccountNote;
      if (!method || !accountNote) {
        return jsonError(
          422,
          "PAYOUT_DETAILS_MISSING",
          "Payout method and account note are required (set them on the partner profile or pass them here).",
        );
      }
      const config = await loadProgrammeConfig();
      const result = await prisma.$transaction(async (tx) => {
        const payable = await tx.affiliateCommission.findMany({
          where: { partnerId: partner.id, status: "PAYABLE", payoutRequestId: null },
          select: { id: true, amountPoisha: true, adjustmentPoisha: true },
        });
        const amountPoisha = payable.reduce((s, c) => s + c.amountPoisha + c.adjustmentPoisha, 0);
        if (payable.length === 0 || amountPoisha <= 0) {
          return { kind: "NOTHING_PAYABLE" as const, amountPoisha };
        }
        const eligibility = payoutEligibility({ payablePoisha: amountPoisha, config });
        if (!eligibility.eligible && !(input.allowBelowMinimum && input.note && input.note.length >= 3)) {
          return {
            kind: "BELOW_MINIMUM" as const,
            amountPoisha,
            minPayoutPoisha: config.affiliate.minPayoutPoisha,
            shortfallPoisha: eligibility.shortfallPoisha,
          };
        }
        const request = await tx.affiliatePayoutRequest.create({
          data: {
            partnerId: partner.id,
            amountPoisha,
            method,
            accountNote,
            status: "PENDING",
            note: input.note ?? null,
          },
        });
        const claim = await tx.affiliateCommission.updateMany({
          where: {
            id: { in: payable.map((c) => c.id) },
            status: "PAYABLE",
            payoutRequestId: null,
          },
          data: { payoutRequestId: request.id },
        });
        if (claim.count !== payable.length) {
          throw new Error("PAYOUT_ALLOCATION_CONFLICT");
        }
        return {
          kind: "CREATED" as const,
          requestId: request.id,
          amountPoisha,
          commissionCount: payable.length,
          belowMinimum: !eligibility.eligible,
        };
      });
      if (result.kind === "NOTHING_PAYABLE") {
        return jsonError(422, "NOTHING_PAYABLE", "Partner has no unallocated PAYABLE commission balance.");
      }
      if (result.kind === "BELOW_MINIMUM") {
        return jsonError(
          422,
          "BELOW_MINIMUM",
          `Payable balance is below the programme minimum payout (shortfall ${result.shortfallPoisha} poisha). Pass allowBelowMinimum with a note to override.`,
          result,
        );
      }
      const auditRecorded = await auditLoyalty({
        actorId: guard.userId,
        action: "loyalty.affiliate.payout.create",
        entityType: "AffiliatePayoutRequest",
        entityId: result.requestId,
        after: {
          partnerId: partner.id,
          amountPoisha: result.amountPoisha,
          commissionCount: result.commissionCount,
          method,
          belowMinimumOverride: result.belowMinimum,
        },
        reason: input.note ?? "Payout request created from the admin panel (allocated PAYABLE commissions).",
        req,
      });
      return NextResponse.json(
        {
          data: {
            payout: { id: result.requestId, partnerId: partner.id, amountPoisha: result.amountPoisha, status: "PENDING", commissionCount: result.commissionCount },
            auditRecorded,
          },
          meta: { persistence: "database" },
        },
        { status: 201 },
      );
    }

    // APPROVE / REJECT / MARK_PAID
    if (!input.payoutId) return jsonError(400, "INVALID_INPUT", "payoutId is required.");
    const result = await prisma.$transaction(async (tx) => {
      const request = await tx.affiliatePayoutRequest.findUnique({ where: { id: input.payoutId } });
      if (!request) return { kind: "NOT_FOUND" as const };
      const allowedFrom: Record<string, string[]> = {
        APPROVE: ["PENDING"],
        REJECT: ["PENDING", "APPROVED"],
        MARK_PAID: ["APPROVED"],
      };
      if (!allowedFrom[input.action].includes(request.status)) {
        return { kind: "INVALID_TRANSITION" as const, status: request.status };
      }
      const to = input.action === "APPROVE" ? "APPROVED" : input.action === "REJECT" ? "REJECTED" : "PAID";
      const claim = await tx.affiliatePayoutRequest.updateMany({
        where: { id: request.id, status: request.status },
        data: {
          status: to,
          decidedById: guard.userId,
          decidedAt: now,
          ...(to === "PAID" ? { paidAt: now } : {}),
          ...(input.note ? { note: input.note } : {}),
        },
      });
      if (claim.count === 0) return { kind: "CONFLICT" as const };
      let commissionsTouched = 0;
      if (to === "REJECTED") {
        const released = await tx.affiliateCommission.updateMany({
          where: { payoutRequestId: request.id, status: "PAYABLE" },
          data: { payoutRequestId: null },
        });
        commissionsTouched = released.count;
      }
      if (to === "PAID") {
        const paid = await tx.affiliateCommission.updateMany({
          where: { payoutRequestId: request.id, status: "PAYABLE" },
          data: { status: "PAID", paidAt: now },
        });
        commissionsTouched = paid.count;
      }
      return {
        kind: "DONE" as const,
        from: request.status,
        to,
        partnerId: request.partnerId,
        amountPoisha: request.amountPoisha,
        method: request.method,
        commissionsTouched,
      };
    });
    if (result.kind === "NOT_FOUND") return jsonError(404, "NOT_FOUND", "Payout request not found.");
    if (result.kind === "INVALID_TRANSITION") {
      return jsonError(422, "INVALID_TRANSITION", `Cannot ${input.action} a payout request in status ${result.status}.`);
    }
    if (result.kind === "CONFLICT") return jsonError(409, "CONFLICT", "Payout request changed concurrently — reload and retry.");
    const auditRecorded = await auditLoyalty({
      actorId: guard.userId,
      action: `loyalty.affiliate.payout.${input.action.toLowerCase()}`,
      entityType: "AffiliatePayoutRequest",
      entityId: input.payoutId,
      before: { status: result.from },
      after: {
        status: result.to,
        partnerId: result.partnerId,
        amountPoisha: result.amountPoisha,
        method: result.method,
        commissionsTouched: result.commissionsTouched,
      },
      reason:
        input.note ??
        (result.to === "PAID"
          ? "Marked PAID — staff recorded an external payment to the affiliate."
          : `Payout request ${result.to.toLowerCase()} from the admin panel.`),
      req,
    });
    // Phase 6: payout decision / paid notice to the partner
    // (bilingual SMS+email via programme-notice; toggles + dedupe
    // honoured, never throws into the money operation). Fires only
    // after the claim transaction committed — CONFLICT / invalid
    // transitions returned above stay silent.
    if (result.to === "PAID") {
      await notifyAffiliatePayoutPaid({
        partnerId: result.partnerId,
        payoutRequestId: input.payoutId,
        amountPoisha: result.amountPoisha,
      });
    } else {
      await notifyAffiliatePayoutDecision({
        partnerId: result.partnerId,
        payoutRequestId: input.payoutId,
        amountPoisha: result.amountPoisha,
        decision: result.to === "APPROVED" ? "APPROVED" : "REJECTED",
        reason: input.note ?? null,
      });
    }
    return NextResponse.json({
      data: {
        payout: { id: input.payoutId, partnerId: result.partnerId, amountPoisha: result.amountPoisha, status: result.to, commissionsTouched: result.commissionsTouched },
        auditRecorded,
      },
      meta: { persistence: "database" },
    });
  } catch (e) {
    if (e instanceof Error && e.message === "PAYOUT_ALLOCATION_CONFLICT") {
      return jsonError(409, "CONFLICT", "Payable commissions changed concurrently — reload and retry.");
    }
    return dbNotReady();
  }
}
