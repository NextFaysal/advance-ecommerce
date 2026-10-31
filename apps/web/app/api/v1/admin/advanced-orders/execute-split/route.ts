/**
 * Execute a split plan — POST /api/v1/admin/advanced-orders/execute-split
 * (wave 3D, doc 36 item A12).
 *
 * Body: { orderId, groups: [{ key, warehouseId, warehouseName?,
 * provider?, lines: [{ variantId, quantity }] }] } — exactly the
 * planner's allocation groups. Each group becomes ONE persisted
 * split Shipment through src/shipments/split-shipments (the same
 * booking seam as POST /api/v1/admin/orders/[id]/shipments), so the
 * guard is that seam's permission: shipments.book.
 *
 * Flag: module.advanced_orders (403 FEATURE_LOCKED while OFF), the
 * same gate the panel page renders behind.
 *
 * Idempotent per order+group: a group whose lines are already fully
 * allocated reports "already_booked" and creates nothing (see
 * src/advanced-orders/execute-split.ts). The whole execution is
 * audited once (advanced_orders.split_execute) with per-group
 * outcomes; bookings also leave their own order-timeline notes.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { guardError, requireAdmin } from "@/reports/guard";
import { writeAudit } from "@/lib/audit";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { isValidQtyNumber } from "@/lib/quantity";
import { executeSplitPlan } from "@/advanced-orders/execute-split";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  orderId: z.string().min(1),
  groups: z
    .array(
      z.object({
        key: z.string().min(1).max(120),
        warehouseId: z.string().min(1),
        warehouseName: z.string().min(1).max(200).optional(),
        provider: z.string().min(1).max(60).optional(),
        lines: z
          .array(
            z.object({
              variantId: z.string().min(1),
              quantity: z
                .number()
                .refine((n) => isValidQtyNumber(n), "quantity must be positive, max 3 decimals"),
            }),
          )
          .min(1),
      }),
    )
    .min(1)
    .max(20),
});

export async function POST(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("shipments.book");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isFeatureEnabled("module.advanced_orders")) {
    return NextResponse.json(
      {
        error: {
          code: "FEATURE_LOCKED",
          message: "Advanced orders module is locked for this install (module.advanced_orders is OFF).",
        },
      },
      { status: 403 },
    );
  }
  const body = await req.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid split execution input.",
          details: parsed.error.issues,
        },
      },
      { status: 400 },
    );
  }
  const result = await executeSplitPlan(parsed.data.orderId, parsed.data.groups);
  if (!result) {
    return NextResponse.json(
      { error: { code: "ORDER_NOT_FOUND", message: "Order not found. / অর্ডার পাওয়া যায়নি।" } },
      { status: 404 },
    );
  }
  await writeAudit({
    actorId: guard.userId,
    action: "advanced_orders.split_execute",
    entityType: "Order",
    entityId: result.orderId,
    afterJson: {
      groups: result.results.map((r) => ({
        key: r.key,
        warehouseId: r.warehouseId,
        status: r.status,
        ...(r.status === "created" ? { shipmentId: r.shipmentId, trackingId: r.trackingId } : {}),
      })),
    },
    ip: req.headers.get("x-forwarded-for") ?? undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  });
  return NextResponse.json({
    data: result,
    meta: { persistence: "database", persisted: true },
  });
}
