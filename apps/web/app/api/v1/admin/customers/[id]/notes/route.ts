/**
 * Admin customer CRM notes — POST /api/v1/admin/customers/[id]/notes
 * Wave 2A: appends a staff note. There is no CustomerNote table (no
 * schema change this wave), so notes persist as a per-customer JSON
 * document in the Setting table via src/customers/crm — the
 * established doc-store pattern (orders.workflow_stages etc.).
 * Gate: customers.edit (a write must not ride on a view permission).
 * Every add is audit-logged.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { writeAudit } from "@/lib/audit";
import { appendCustomerNote, loadCustomerNotes } from "@/customers/crm";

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

const bodySchema = z.object({ text: z.string().trim().min(1).max(2000) });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin("customers.edit");
  if ("error" in auth) return auth.error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return err("VALIDATION_ERROR", "Note text is required (max 2000 chars).", 400);
  }
  const customer = await prisma.customer.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true },
  });
  if (!customer) return err("NOT_FOUND", "Customer not found.", 404);

  try {
    const note = await appendCustomerNote({
      customerId: params.id,
      authorId: auth.session.user.id,
      authorName: auth.session.user.name ?? "",
      text: parsed.data.text,
    });
    await writeAudit({
      actorId: auth.session.user.id,
      action: "customer.note_add",
      entityType: "Customer",
      entityId: params.id,
      afterJson: { noteId: note.id },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    }).catch(() => null);
    const notes = await loadCustomerNotes(params.id);
    return NextResponse.json({ data: { note, notes: [...notes].reverse() } }, { status: 201 });
  } catch {
    return err("DB_NOT_READY", "Note could not be saved — database unavailable.", 503);
  }
}
