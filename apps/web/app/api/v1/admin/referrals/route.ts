import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { rowToPointsEntry } from "@/loyalty/money-db";
import { unexpiredBalance } from "@/loyalty/points";
import {
  LOYALTY_MANAGE_PERMISSION,
  LOYALTY_READ_PERMISSION,
  loadLoyaltyAdminData,
} from "../../../../admin/loyalty/server-data";
import { auditLoyalty, dbNotReady, jsonError } from "../loyalty/shared";

// Referral admin API (Phase 2).
// GET  (loyalty.view): referral report — referrer, referee, code,
//      status, qualifying order, ACTUAL frozen reward split, hold,
//      void reason, clawed points, fraud indicators (velocity vs
//      programme config, monthly cap usage, same-phone,
//      referee-delivered-before-binding).
// POST (loyalty.manage): void a referral with clawback. Works
//      while module.loyalty is OFF (reversal of existing
//      liability). Clawback debits each side's reward minus what
//      return-clawbacks already took, capped at the customer's
//      unexpired balance (never negative); any shortfall (points
//      already spent/expired) is recorded in entry metadata +
//      audit, never silently dropped. Exactly-once: the status
//      claim and both ledger entries commit in one transaction and
//      the entries carry deterministic ids/sourceKeys.
export async function GET() {
  const guard = await requireAdmin(LOYALTY_READ_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  try {
    const data = await loadLoyaltyAdminData(guard.permissions);
    return NextResponse.json({
      data: {
        referrals: data.referrals,
        totalReferrals: data.totalReferrals,
        config: data.config.referral,
        flagOn: data.flagOn,
      },
      meta: { persistence: "database", module: "module.loyalty" },
    });
  } catch {
    return dbNotReady();
  }
}

const voidSchema = z.object({
  referralId: z.string().min(1),
  reason: z.string().trim().min(3).max(500),
});

export async function POST(req: Request) {
  const guard = await requireAdmin(LOYALTY_MANAGE_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const parsed = voidSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonError(400, "INVALID_INPUT", "referralId and a reason (3+ chars) are required.", parsed.error.issues);
  }
  const { referralId, reason } = parsed.data;
  const nowIso = new Date().toISOString();
  try {
    const result = await prisma.$transaction(async (tx) => {
      const referral = await tx.referral.findUnique({ where: { id: referralId } });
      if (!referral) return { kind: "NOT_FOUND" as const };
      if (referral.status === "VOID" || referral.status === "REJECTED") {
        return { kind: "TERMINAL" as const, status: referral.status };
      }
      const claim = await tx.referral.updateMany({
        where: { id: referralId, status: { in: ["PENDING", "QUALIFIED", "REWARDED"] } },
        data: { status: "VOID", voidReason: `ADMIN_VOID: ${reason}` },
      });
      if (claim.count === 0) return { kind: "CONFLICT" as const };

      const sides = [
        { side: "referrer" as const, customerId: referral.referrerId, reward: referral.referrerRewardPoints },
        { side: "referee" as const, customerId: referral.refereeId, reward: referral.refereeRewardPoints },
      ];
      const clawbacks: { side: string; customerId: string; reward: number; alreadyClawed: number; debited: number; shortfall: number }[] = [];
      for (const s of sides) {
        const prior = await tx.pointsLedgerEntry.findMany({
          where: {
            customerId: s.customerId,
            OR: [
              { sourceKey: { startsWith: `referral:clawback:${referralId}:${s.side}:` } },
              { sourceKey: `referral:void:${referralId}:${s.side}` },
              { id: `pts_ref_${referralId}_${s.side}_reversal` },
            ],
          },
          select: { points: true },
        });
        const alreadyClawed = prior.reduce((sum, e) => sum + Math.abs(e.points), 0);
        const target = Math.max(0, s.reward - alreadyClawed);
        let debited = 0;
        if (target > 0) {
          const entries = await tx.pointsLedgerEntry.findMany({
            where: { customerId: s.customerId },
            orderBy: { createdAt: "asc" },
          });
          const ceiling = unexpiredBalance(entries.map(rowToPointsEntry), nowIso);
          debited = Math.min(target, ceiling);
          if (debited > 0) {
            await tx.pointsLedgerEntry.create({
              data: {
                id: `pts_ref_void_${referralId}_${s.side}`,
                customerId: s.customerId,
                kind: "ADJUST",
                points: -debited,
                orderId: referral.qualifiedOrderId,
                reason: `Referral void clawback (${s.side}): ${reason}`,
                sourceKey: `referral:void:${referralId}:${s.side}`,
                metadata: {
                  referralId,
                  side: s.side,
                  adminVoid: true,
                  rewardPoints: s.reward,
                  alreadyClawed,
                  shortfallPoints: target - debited,
                } as never,
              },
            });
          }
        }
        clawbacks.push({
          side: s.side,
          customerId: s.customerId,
          reward: s.reward,
          alreadyClawed,
          debited,
          shortfall: target - debited,
        });
      }
      return {
        kind: "VOIDED" as const,
        beforeStatus: referral.status,
        referrerId: referral.referrerId,
        refereeId: referral.refereeId,
        clawbacks,
      };
    });

    if (result.kind === "NOT_FOUND") return jsonError(404, "NOT_FOUND", "Referral not found.");
    if (result.kind === "TERMINAL") {
      return jsonError(422, "ALREADY_TERMINAL", `Referral is already ${result.status} and cannot be voided again.`);
    }
    if (result.kind === "CONFLICT") {
      return jsonError(409, "CONFLICT", "Referral changed concurrently — reload and retry.");
    }
    const auditRecorded = await auditLoyalty({
      actorId: guard.userId,
      action: "loyalty.referral.void",
      entityType: "Referral",
      entityId: referralId,
      before: { status: result.beforeStatus, referrerId: result.referrerId, refereeId: result.refereeId },
      after: { status: "VOID", clawbacks: result.clawbacks },
      reason,
      req,
    });
    return NextResponse.json({
      data: { referralId, status: "VOID", clawbacks: result.clawbacks, auditRecorded },
      meta: { persistence: "database" },
    });
  } catch {
    return dbNotReady();
  }
}
