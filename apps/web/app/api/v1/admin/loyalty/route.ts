import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { adminAdjustPoints, getPointsBalance } from "@/loyalty/money-db";
import { LoyaltyDisabledError } from "@/loyalty/flag";
import {
  LOYALTY_MANAGE_PERMISSION,
  LOYALTY_READ_PERMISSION,
  loadLoyaltyAdminData,
} from "../../../../admin/loyalty/server-data";
import { auditLoyalty, dbNotReady, featureLocked, jsonError } from "./shared";

// Loyalty admin API (Phase 2).
// GET  (loyalty.view): full admin
//      report — live programme config, flag state, members with
//      available/held/lifetime/tier/redeem value, referral report
//      with fraud indicators, affiliate reports, recent commissions
//      and payout requests. Same loader as the admin page.
// POST (loyalty.manage): manual points adjustment via the domain
//      adminAdjustPoints — idempotency key REQUIRED, reason
//      REQUIRED, positive grants flag-gated, negative corrections
//      capped at the unexpired balance (never negative), audited.
export async function GET() {
  const guard = await requireAdmin(LOYALTY_READ_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  try {
    const data = await loadLoyaltyAdminData(guard.permissions);
    return NextResponse.json({
      data,
      meta: {
        persistence: "database",
        module: "module.loyalty",
        readPermission: LOYALTY_READ_PERMISSION,
        managePermission: LOYALTY_MANAGE_PERMISSION,
      },
    });
  } catch {
    return dbNotReady();
  }
}

const adjustSchema = z.object({
  customerId: z.string().min(1),
  points: z
    .number()
    .int()
    .refine((v) => v !== 0, "points must be non-zero")
    .refine((v) => Math.abs(v) <= 1_000_000, "points adjustment too large"),
  reason: z.string().trim().min(3).max(500),
  idempotencyKey: z.string().trim().min(8).max(128),
});

export async function POST(req: Request) {
  const guard = await requireAdmin(LOYALTY_MANAGE_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const parsed = adjustSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonError(
      400,
      "INVALID_INPUT",
      "customerId, non-zero integer points, a reason (3+ chars) and an idempotencyKey (8+ chars) are required.",
      parsed.error.issues,
    );
  }
  const { customerId, points, reason, idempotencyKey } = parsed.data;
  try {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, deletedAt: true },
    });
    if (!customer || customer.deletedAt) {
      return jsonError(404, "NOT_FOUND", "Customer not found.");
    }
    const before = await getPointsBalance(customerId);
    const { entry, created } = await adminAdjustPoints({
      customerId,
      points,
      reason,
      idempotencyKey,
    });
    const after = await getPointsBalance(customerId);
    // Idempotent replay: no new entry, no duplicate audit row.
    const auditRecorded = created
      ? await auditLoyalty({
          actorId: guard.userId,
          action: "loyalty.points.adjust",
          entityType: "PointsLedgerEntry",
          entityId: entry.id,
          before: { customerId, available: before.available, held: before.held },
          after: {
            customerId,
            points,
            available: after.available,
            held: after.held,
            idempotencyKey,
          },
          reason,
          req,
        })
      : true;
    return NextResponse.json(
      {
        data: { entry, created, balance: after, auditRecorded },
        meta: { persistence: "database" },
      },
      { status: created ? 201 : 200 },
    );
  } catch (e) {
    if (e instanceof LoyaltyDisabledError) return featureLocked("a positive points grant");
    if (e instanceof Error && /exceeds the customer's unexpired balance/.test(e.message)) {
      return jsonError(
        422,
        "INSUFFICIENT_POINTS",
        "Negative adjustment exceeds the customer's unexpired balance — the balance can never go negative.",
      );
    }
    return dbNotReady();
  }
}
