import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { loadProgrammeConfig } from "@/loyalty/config";
import { payoutEligibility } from "@/loyalty/programme";
import {
  AFFILIATE_PAYOUT_METHODS,
  AFF_ERR,
  affiliateError,
  auditAffiliatePortal,
  requireAffiliate,
} from "../../../../../(store)/affiliate/_portal-lib";

// Affiliate portal payout requests (Phase 6).
// GET  — the signed-in partner's own requests.
// POST — request payout of the partner's WHOLE unallocated PAYABLE
//        balance (net of adjustments, incl. negative correction
//        rows), allocated atomically into one AffiliatePayoutRequest
//        — the exact allocation the admin CREATE performs, so a
//        commission can never be paid twice and admin APPROVE /
//        REJECT / MARK_PAID work on portal requests unchanged.
//        Minimum from live programme config; NO below-minimum
//        override for partners (that is an admin judgement with a
//        reason). Creating a request moves NO money: PAID still
//        means staff recorded an external payment.
//        Flag OFF still allows this: it is existing liability, the
//        same rule admin payout decisions follow.

export const dynamic = "force-dynamic";

const postSchema = z.object({
  method: z.enum(AFFILIATE_PAYOUT_METHODS).optional(),
  accountNote: z.string().trim().min(1).max(300).optional(),
});

export async function GET() {
  const gate = await requireAffiliate();
  if (!gate.ok) return gate.response;
  try {
    const requests = await prisma.affiliatePayoutRequest.findMany({
      where: { partnerId: gate.partnerId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        amountPoisha: true,
        method: true,
        status: true,
        createdAt: true,
        paidAt: true,
      },
    });
    return NextResponse.json({
      data: {
        requests: requests.map((r) => ({
          ...r,
          createdAt: r.createdAt.toISOString(),
          paidAt: r.paidAt?.toISOString() ?? null,
        })),
      },
      meta: { persistence: "database" },
    });
  } catch {
    return AFF_ERR.dbNotReady();
  }
}

export async function POST(req: Request) {
  const gate = await requireAffiliate();
  if (!gate.ok) return gate.response;
  const parsed = postSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return AFF_ERR.invalid(
      parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  const partner = gate.partner;
  const method = parsed.data.method ?? partner.payoutMethod;
  const accountNote = parsed.data.accountNote ?? partner.payoutAccountNote;
  if (!method || !accountNote) {
    return affiliateError(
      "PAYOUT_DETAILS_MISSING",
      "পে-আউট মাধ্যম ও অ্যাকাউন্ট তথ্য দিন।",
      "Payout method and account details are required (set them in your profile or pass them here).",
      422,
    );
  }

  try {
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
      if (!eligibility.eligible) {
        return {
          kind: "BELOW_MINIMUM" as const,
          amountPoisha,
          minPayoutPoisha: config.affiliate.minPayoutPoisha,
          shortfallPoisha: eligibility.shortfallPoisha,
        };
      }
      const request = await tx.affiliatePayoutRequest.create({
        data: { partnerId: partner.id, amountPoisha, method, accountNote, status: "PENDING" },
      });
      const claim = await tx.affiliateCommission.updateMany({
        where: { id: { in: payable.map((c) => c.id) }, status: "PAYABLE", payoutRequestId: null },
        data: { payoutRequestId: request.id },
      });
      if (claim.count !== payable.length) throw new Error("PAYOUT_ALLOCATION_CONFLICT");
      return {
        kind: "CREATED" as const,
        requestId: request.id,
        amountPoisha,
        commissionCount: payable.length,
      };
    });

    if (result.kind === "NOTHING_PAYABLE") {
      return affiliateError(
        "NOTHING_PAYABLE",
        "উত্তোলনযোগ্য ব্যালেন্স নেই।",
        "You have no unallocated PAYABLE commission balance.",
        422,
        { amountPoisha: result.amountPoisha },
      );
    }
    if (result.kind === "BELOW_MINIMUM") {
      return affiliateError(
        "BELOW_MINIMUM",
        "ব্যালেন্স সর্বনিম্ন পে-আউটের চেয়ে কম।",
        "Payable balance is below the programme minimum payout.",
        422,
        result,
      );
    }

    const auditRecorded = await auditAffiliatePortal({
      action: "loyalty.affiliate.payout.request",
      entityType: "AffiliatePayoutRequest",
      entityId: result.requestId,
      partnerId: partner.id,
      after: {
        amountPoisha: result.amountPoisha,
        commissionCount: result.commissionCount,
        method,
      },
      reason: "Payout requested by the affiliate partner from the portal (allocated PAYABLE commissions).",
      req,
    });

    return NextResponse.json(
      {
        data: {
          payout: {
            id: result.requestId,
            amountPoisha: result.amountPoisha,
            method,
            status: "PENDING",
            commissionCount: result.commissionCount,
          },
          auditRecorded,
        },
        meta: { persistence: "database" },
      },
      { status: 201 },
    );
  } catch (e) {
    if (e instanceof Error && e.message === "PAYOUT_ALLOCATION_CONFLICT") {
      return affiliateError(
        "CONFLICT",
        "ব্যালেন্স এরই মধ্যে বদলে গেছে — পেজ রিফ্রেশ করে আবার চেষ্টা করুন।",
        "Payable commissions changed concurrently — reload and retry.",
        409,
      );
    }
    return AFF_ERR.dbNotReady();
  }
}
