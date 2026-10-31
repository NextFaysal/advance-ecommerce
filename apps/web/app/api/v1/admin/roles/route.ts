import { NextResponse } from "next/server";
import { guardError, requireAdmin } from "@/reports/guard";
import { PERMISSIONS } from "@/lib/rbac";
import { listRolesWithPermissions } from "./store";

// Roles API — Wave 2B (doc 36 item A5b).
// GET: staff.view (same guard as the staff list). Returns every role
// with its CURRENT permission keys read from the RolePermission table
// — the DB truth that src/lib/auth.ts resolves into each session —
// plus the full PERMISSIONS catalogue so the admin UI can render the
// editor matrix without trusting code-constant role defaults.
// Edits live in ./[id]/route.ts (PUT, staff.manage).

export async function GET() {
  const guard = await requireAdmin("staff.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  const roles = await listRolesWithPermissions();
  return NextResponse.json({
    data: { roles, catalogue: [...PERMISSIONS] },
    meta: {
      persistence: "database",
      source: "Role/Permission/RolePermission tables via Prisma",
      note: "permissionKeys are the live DB rows enforced at request time by session validation (src/lib/auth.ts). DEFAULT_ROLE_PERMISSIONS in src/lib/rbac.ts is only the seed default. Edits can take up to 30s to reach already-validated sessions (accepted session memo, SESSION_MEMO_TTL_MS).",
    },
  });
}
