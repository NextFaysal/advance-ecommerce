/**
 * Admin customer block / unblock — POST /api/v1/admin/customers/[id]/block
 * Wave 2A: persists to the real Customer.blocked + blacklistReason
 * columns. Gate: customers.block (the dedicated permission that
 * already exists in the RBAC catalogue for exactly this action).
 * The reason is mandatory when blocking; both directions are
 * audit-logged with before/after state.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { writeAudit } from "@/lib/audit";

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
    return { error: err("DB_NOT_READY", "Session check needs a working database.", 503) };
  }
}

const bodySchema = z.object({
  blocked: z.boolean(),
  reason: z.string().trim().max(500).optional(),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin("customers.block");
  if ("error" in auth) return auth.error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("VALIDATION_ERROR", "Body must be { blocked: boolean, reason?: string }.", 400);
  const { blocked, reason } = parsed.data;
  if (blocked && !reason) {
    return err("REASON_REQUIRED", "Blocking a customer requires a reason.", 400);
  }

  const current = await prisma.customer.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { blocked: true, blacklistReason: true },
  });
  if (!current) return err("NOT_FOUND", "Customer not found.", 404);

  const updated = await prisma.customer.update({
    where: { id: params.id },
    data: { blocked, blacklistReason: blocked ? reason ?? null : null },
    select: { blocked: true, blacklistReason: true },
  });
  await writeAudit({
    actorId: auth.session.user.id,
    action: blocked ? "customer.block" : "customer.unblock",
    entityType: "Customer",
    entityId: params.id,
    beforeJson: { blocked: current.blocked, blacklistReason: current.blacklistReason },
    afterJson: { blocked: updated.blocked, blacklistReason: updated.blacklistReason },
    ...(reason ? { reason } : {}),
    ip: req.headers.get("x-forwarded-for") ?? undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  }).catch(() => null);

  return NextResponse.json({ data: { blocked: updated.blocked, blacklistReason: updated.blacklistReason } });
}
