/**
 * Admin customer tags — POST (add) / DELETE (remove)
 * /api/v1/admin/customers/[id]/tags
 * Wave 2A: tags are the real `Customer.tags` String[] column — this
 * route is the missing write path for it. Gate: customers.edit.
 * Both directions are audit-logged.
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

const MAX_TAGS = 20;
const bodySchema = z.object({ tag: z.string().trim().min(1).max(40) });

async function loadTags(customerId: string) {
  const row = await prisma.customer.findFirst({
    where: { id: customerId, deletedAt: null },
    select: { tags: true },
  });
  return row ? row.tags : null;
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin("customers.edit");
  if ("error" in auth) return auth.error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("VALIDATION_ERROR", "Tag is required (max 40 chars).", 400);
  const tag = parsed.data.tag;

  const current = await loadTags(params.id);
  if (current === null) return err("NOT_FOUND", "Customer not found.", 404);
  if (current.some((t) => t.toLowerCase() === tag.toLowerCase())) {
    return NextResponse.json({ data: { tags: current, added: false } });
  }
  if (current.length >= MAX_TAGS) {
    return err("TOO_MANY_TAGS", `A customer can hold at most ${MAX_TAGS} tags.`, 422);
  }
  const tags = [...current, tag];
  await prisma.customer.update({ where: { id: params.id }, data: { tags } });
  await writeAudit({
    actorId: auth.session.user.id,
    action: "customer.tag_add",
    entityType: "Customer",
    entityId: params.id,
    afterJson: { tag },
    ip: req.headers.get("x-forwarded-for") ?? undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  }).catch(() => null);
  return NextResponse.json({ data: { tags, added: true } }, { status: 201 });
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin("customers.edit");
  if ("error" in auth) return auth.error;

  const tag = new URL(req.url).searchParams.get("tag")?.trim();
  if (!tag) return err("VALIDATION_ERROR", "Query param ?tag= is required.", 400);

  const current = await loadTags(params.id);
  if (current === null) return err("NOT_FOUND", "Customer not found.", 404);
  const tags = current.filter((t) => t.toLowerCase() !== tag.toLowerCase());
  if (tags.length !== current.length) {
    await prisma.customer.update({ where: { id: params.id }, data: { tags } });
    await writeAudit({
      actorId: auth.session.user.id,
      action: "customer.tag_remove",
      entityType: "Customer",
      entityId: params.id,
      afterJson: { tag },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    }).catch(() => null);
  }
  return NextResponse.json({ data: { tags } });
}
