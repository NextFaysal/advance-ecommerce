/**
 * Admin customer block / unblock — POST /api/v1/admin/customers/[id]/block
 * Wave 2A: persists to the real Customer.blocked + blacklistReason
 * columns. Gate: customers.block (the dedicated permission that
 * already exists in the RBAC catalogue for exactly this action).
 * The reason is mandatory when blocking; both directions are
 * audit-logged with before/after state.
 *
 * W1 unified blacklist semantics:
 *  - Blocking ALSO mirrors a FraudListEntry (blacklist/phone,
 *    source "customer_block", reason = block reason) so every fraud
 *    consumer sees one blacklist. Order scoring additionally reads
 *    Customer.blocked directly, so pre-mirror blocks are enforced too.
 *  - If a MANUALLY added entry already exists for the phone it is left
 *    untouched (never re-sourced): it is an independent hard block.
 *  - Unblocking deletes ONLY source="customer_block" mirror rows;
 *    manual entries survive unblock. Conversely, adding a manual
 *    FraudListEntry does not flip Customer.blocked (login/marketing
 *    stay governed by the flag; ordering is blocked either way).
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { writeAudit } from "@/lib/audit";
import { normalizeBdPhone } from "@/checkout/validation";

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
    select: { blocked: true, blacklistReason: true, phone: true },
  });
  if (!current) return err("NOT_FOUND", "Customer not found.", 404);

  // Mirror sync (W1) in the same transaction as the flag flip, so the
  // two blacklists can never disagree after this action. Social-only
  // placeholder phones (g:<sub> / fb:<id>) have no dialable number to
  // mirror — the flag alone governs them until a real phone is linked.
  const mirrorPhone = normalizeBdPhone(current.phone);
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.customer.update({
      where: { id: params.id },
      data: { blocked, blacklistReason: blocked ? reason ?? null : null },
      select: { blocked: true, blacklistReason: true },
    });
    if (mirrorPhone) {
      if (blocked) {
        const existing = await tx.fraudListEntry.findUnique({
          where: {
            listType_entryType_value: {
              listType: "blacklist",
              entryType: "phone",
              value: mirrorPhone,
            },
          },
          select: { id: true, source: true },
        });
        if (!existing) {
          await tx.fraudListEntry.create({
            data: {
              listType: "blacklist",
              entryType: "phone",
              value: mirrorPhone,
              reason: reason ?? null,
              source: "customer_block",
            },
          });
        } else if (existing.source === "customer_block") {
          await tx.fraudListEntry.update({
            where: { id: existing.id },
            data: { reason: reason ?? null },
          });
        }
        // Manual entry already present: leave it (and its source) alone.
      } else {
        await tx.fraudListEntry.deleteMany({
          where: {
            listType: "blacklist",
            entryType: "phone",
            value: mirrorPhone,
            source: "customer_block",
          },
        });
      }
    }
    return row;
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
