/**
 * Admin customer profile extras — GET /api/v1/admin/customers/[id]/profile
 * CRM W3 360° profile: addresses, wallet (points gated on
 * module.loyalty, store credit always), notes (CustomerNote table),
 * risk (stored fraudReasons + real counts), inbox, call history,
 * tickets, reviews, B2B/reseller/vendor/affiliate cross-links,
 * referral, consent, POS history, activity — all real rows via
 * src/customers/crm. Gate: customers.view; the viewer's permissions
 * ride in so write affordances (notes edit, points adjust) are
 * server-computed, and the adjust itself stays on the
 * loyalty.manage-gated loyalty API. No full phone is returned here.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { getCustomerProfileExtras } from "@/customers/crm";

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

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin("customers.view");
  if ("error" in auth) return auth.error;

  const customer = await prisma.customer.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true },
  });
  if (!customer) return err("NOT_FOUND", "Customer not found.", 404);

  try {
    const extras = await getCustomerProfileExtras(params.id, auth.session.user.permissions);
    return NextResponse.json({ data: extras, meta: { db: "PRISMA", source: "DATABASE" } });
  } catch {
    return err("DB_NOT_READY", "Customer profile data needs a working database.", 503);
  }
}
