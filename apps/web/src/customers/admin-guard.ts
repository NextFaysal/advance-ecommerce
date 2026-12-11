/**
 * CRM programme W2 (2026-12-11) — session + permission guard shared
 * by every admin customer route (list/create/edit/export/import/
 * merge/anonymize), so the gate can never drift between surfaces.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";

export function adminErr(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

export type AdminSession = NonNullable<Awaited<ReturnType<typeof validateSessionToken>>>;

/** Session + permission gate shared by every admin customer route. */
export async function requireCustomerAdmin(
  permission: PermissionKey,
): Promise<{ session: AdminSession } | { error: NextResponse }> {
  const token = cookies().get("admin_session")?.value;
  if (!token) return { error: adminErr("UNAUTHENTICATED", "Admin login required.", 401) };
  try {
    const session = await validateSessionToken(token);
    if (!session) return { error: adminErr("UNAUTHENTICATED", "Session expired or revoked.", 401) };
    requirePermission(session.user.permissions, permission);
    return { session };
  } catch (e) {
    if (e instanceof RbacError) return { error: adminErr("FORBIDDEN", e.message, 403) };
    return { error: adminErr("DB_NOT_READY", "Session check needs a working database.", 503) };
  }
}

