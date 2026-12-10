import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import { LOYALTY_MANAGE_PERMISSION } from "../../../../../admin/loyalty/server-data";
import {
  auditLoyalty,
  dbNotReady,
  featureLocked,
  isUniqueViolation,
  jsonError,
} from "../../loyalty/shared";

// Affiliate commission override / void (Phase 2) — loyalty.manage.
// POST { commissionId, action, overrideNetPoisha?, reason,
//        idempotencyKey? }
//  VOID:     PENDING/PAYABLE (unallocated) -> VOID. A commission
//            allocated to a payout request must be released by
//            rejecting that request first. PAID rows can never be
//            voided/rewritten — override them instead.
//  OVERRIDE: set the commission's NET value (amount + adjustment).
//            Unpaid: adjustmentPoisha is rewritten so net = target
//            (target 0 -> VOID, mirroring the return-adjust domain
//            rule). PAID: a signed correction row (PAYABLE) carries
//            the delta, exactly like the domain's PAID return
//            clawback — idempotencyKey required, and a positive
//            delta (new liability) is flag-gated while a negative
//            correction works with module.loyalty OFF.
const postSchema = z.object({
  commissionId: z.string().min(1),
  action: z.enum(["VOID", "OVERRIDE"]),
  overrideNetPoisha: z.number().int().min(0).max(100_000_000).optional(),
  reason: z.string().trim().min(3).max(500),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export async function POST(req: Request) {
  const guard = await requireAdmin(LOYALTY_MANAGE_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const parsed = postSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonError(400, "INVALID_INPUT", "commissionId, action and a reason (3+ chars) are required.", parsed.error.issues);
  }
  const input = parsed.data;
  try {
    const commission = await prisma.affiliateCommission.findUnique({
      where: { id: input.commissionId },
    });
    if (!commission) return jsonError(404, "NOT_FOUND", "Commission not found.");
    const net = commission.amountPoisha + commission.adjustmentPoisha;
    const before = {
      status: commission.status,
      amountPoisha: commission.amountPoisha,
      adjustmentPoisha: commission.adjustmentPoisha,
      netPoisha: net,
      partnerId: commission.partnerId,
      orderId: commission.orderId,
    };

    if (input.action === "VOID") {
      if (commission.status === "PAID") {
        return jsonError(422, "PAID_IMMUTABLE", "A PAID commission cannot be voided — use OVERRIDE to 0, which writes a correction row.");
      }
      if (commission.status === "VOID") {
        return jsonError(422, "ALREADY_VOID", "Commission is already VOID.");
      }
      if (commission.payoutRequestId) {
        return jsonError(422, "ALLOCATED", "Commission is allocated to a payout request — reject that request first to release it.");
      }
      const claim = await prisma.affiliateCommission.updateMany({
        where: { id: commission.id, status: commission.status, payoutRequestId: null },
        data: { status: "VOID" },
      });
      if (claim.count === 0) return jsonError(409, "CONFLICT", "Commission changed concurrently — reload and retry.");
      const auditRecorded = await auditLoyalty({
        actorId: guard.userId,
        action: "loyalty.affiliate.commission.void",
        entityType: "AffiliateCommission",
        entityId: commission.id,
        before,
        after: { status: "VOID", netPoisha: 0 },
        reason: input.reason,
        req,
      });
      return NextResponse.json({
        data: { commissionId: commission.id, status: "VOID", auditRecorded },
        meta: { persistence: "database" },
      });
    }

    // OVERRIDE
    if (input.overrideNetPoisha === undefined) {
      return jsonError(400, "INVALID_INPUT", "overrideNetPoisha is required for OVERRIDE.");
    }
    const target = input.overrideNetPoisha;
    if (target === net && commission.status !== "VOID") {
      return jsonError(422, "NO_CHANGE", "Override target equals the current net value.");
    }
    if (commission.status === "VOID") {
      return jsonError(422, "ALREADY_VOID", "A VOID commission cannot be overridden back to life.");
    }
    if (commission.payoutRequestId && commission.status === "PAYABLE") {
      return jsonError(422, "ALLOCATED", "Commission is allocated to a payout request — reject that request first to release it.");
    }

    if (commission.status === "PAID") {
      if (!input.idempotencyKey) {
        return jsonError(400, "IDEMPOTENCY_REQUIRED", "Overriding a PAID commission writes a correction row and requires an idempotencyKey.");
      }
      const delta = target - net;
      if (delta > 0 && !(await isLoyaltyEnabled())) {
        return featureLocked("a positive commission correction");
      }
      const sourceKey = `affiliate:commission-override:${commission.id}:${input.idempotencyKey}`;
      const existing = await prisma.affiliateCommission.findUnique({ where: { sourceKey } });
      if (existing) {
        return NextResponse.json({
          data: { commissionId: commission.id, correctionId: existing.id, deltaPoisha: existing.amountPoisha, created: false, auditRecorded: true },
          meta: { persistence: "database" },
        });
      }
      const correction = await prisma.affiliateCommission.create({
        data: {
          partnerId: commission.partnerId,
          orderId: commission.orderId,
          amountPoisha: delta,
          basePoisha: 0,
          commissionBpsSnapshot: commission.commissionBpsSnapshot,
          adjustmentPoisha: 0,
          status: "PAYABLE",
          payableAt: new Date(),
          sourceKey,
        },
      });
      const auditRecorded = await auditLoyalty({
        actorId: guard.userId,
        action: "loyalty.affiliate.commission.override",
        entityType: "AffiliateCommission",
        entityId: commission.id,
        before,
        after: { status: "PAID", netPoisha: target, correctionId: correction.id, deltaPoisha: delta },
        reason: input.reason,
        req,
      });
      return NextResponse.json({
        data: { commissionId: commission.id, correctionId: correction.id, deltaPoisha: delta, created: true, auditRecorded },
        meta: { persistence: "database" },
      });
    }

    // PENDING / PAYABLE unallocated: rewrite the adjustment so
    // amount + adjustment = target; target 0 voids (domain rule).
    if (target > net && !(await isLoyaltyEnabled())) {
      return featureLocked("increasing a commission");
    }
    const nextStatus = target === 0 ? "VOID" : commission.status;
    const claim = await prisma.affiliateCommission.updateMany({
      where: { id: commission.id, status: commission.status, payoutRequestId: null },
      data: { adjustmentPoisha: target - commission.amountPoisha, status: nextStatus },
    });
    if (claim.count === 0) return jsonError(409, "CONFLICT", "Commission changed concurrently — reload and retry.");
    const auditRecorded = await auditLoyalty({
      actorId: guard.userId,
      action: "loyalty.affiliate.commission.override",
      entityType: "AffiliateCommission",
      entityId: commission.id,
      before,
      after: {
        status: nextStatus,
        adjustmentPoisha: target - commission.amountPoisha,
        netPoisha: target,
      },
      reason: input.reason,
      req,
    });
    return NextResponse.json({
      data: { commissionId: commission.id, status: nextStatus, netPoisha: target, auditRecorded },
      meta: { persistence: "database" },
    });
  } catch (e) {
    if (isUniqueViolation(e)) {
      return jsonError(409, "CONFLICT", "This override was already applied (idempotency key replay).");
    }
    return dbNotReady();
  }
}
