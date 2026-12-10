/**
 * Admin order sub-orders (per-seller parcels) — Phase 5.
 * /api/v1/admin/orders/[id]/suborders
 *
 * GET (orders.view): the order's VendorSubOrder parcels with items,
 * money, COD collected/due, commission state, shipment, per-parcel
 * refund clarity, plus the parent-status derivation. Orders without
 * slices return an empty list + null derivation (the panel renders
 * nothing — flags-OFF zero change).
 *
 * POST (orders.update_status): staff intervention on ONE parcel —
 * { subOrderId, action: "force_status" | "reassign_house" |
 *   "cancel_slice", toStatus?, reason } — reason is mandatory; the
 * service (src/orders/suborder-lifecycle.ts) audits, notes the
 * timeline, releases slice stock / records the slice refund
 * (PENDING workbench), claws back commission via the reversal
 * cumulative target, and reconciles the parent status.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { getOrderByIdOrNo } from "@/orders/repository";
import { getSubOrderParcels, interveneSubOrder } from "@/orders/suborder-lifecycle";

function err(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

async function requireAdmin(permission: PermissionKey) {
  const token = cookies().get("admin_session")?.value;
  if (!token) return { error: err("UNAUTHENTICATED", "Admin login required.", 401) };
  try {
    const session = await validateSessionToken(token);
    if (!session) return { error: err("UNAUTHENTICATED", "Session expired or revoked.", 401) };
    requirePermission(session.user.permissions, permission);
    return { session };
  } catch (e) {
    if (e instanceof RbacError) return { error: err("FORBIDDEN", e.message, 403) };
    return { error: err("DB_NOT_READY", "Session check needs a working database (Prisma generate + DB connection).", 503) };
  }
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin("orders.view");
  if ("error" in auth) return auth.error;
  const order = await getOrderByIdOrNo(params.id);
  if (!order) return err("NOT_FOUND", "Order not found.", 404);
  const { parcels, derivation } = await getSubOrderParcels(order.id);
  return NextResponse.json({
    data: { orderId: order.id, orderStatus: order.status, parcels, derivation },
    meta: { db: "PRISMA", source: "DATABASE" },
  });
}

const postSchema = z.object({
  subOrderId: z.string().min(1).max(64),
  action: z.enum(["force_status", "reassign_house", "cancel_slice"]),
  toStatus: z
    .enum(["PENDING", "PACKED", "SHIPPED", "DELIVERED", "RETURNED"])
    .optional(),
  reason: z.string().trim().min(1).max(500),
});

const ERROR_HTTP: Record<string, number> = {
  NOT_FOUND: 404,
  REASON_REQUIRED: 400,
  INVALID_STATUS: 400,
  INVALID_ACTION: 400,
  NO_CHANGE: 409,
  ALREADY_HOUSE: 409,
  INVALID_TRANSITION: 409,
};

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin("orders.update_status");
  if ("error" in auth) return auth.error;
  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return err(
      "VALIDATION_ERROR",
      "কারণসহ পার্সেল হস্তক্ষেপের তথ্য দিন। / Parcel intervention input invalid (reason is required).",
      400,
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    );
  }
  const order = await getOrderByIdOrNo(params.id);
  if (!order) return err("NOT_FOUND", "Order not found.", 404);
  const result = await interveneSubOrder({
    orderId: order.id,
    subOrderId: parsed.data.subOrderId,
    action: parsed.data.action,
    toStatus: parsed.data.toStatus,
    reason: parsed.data.reason,
    actorId: auth.session.user.id,
  });
  if (!result.ok) {
    return err(result.code, result.message, ERROR_HTTP[result.code] ?? 400);
  }
  const { parcels, derivation } = await getSubOrderParcels(order.id);
  return NextResponse.json({
    data: { intervention: result, parcels, derivation },
    meta: { db: "PRISMA", persisted: true },
  });
}
