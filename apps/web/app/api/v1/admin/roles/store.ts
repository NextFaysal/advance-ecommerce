/**
 * Role-permission data access — DB-backed (Prisma Role / Permission /
 * RolePermission tables), Wave 2B (doc 36 item A5b).
 *
 * This is the write path behind GET /api/v1/admin/roles and
 * PUT /api/v1/admin/roles/[id]. Enforcement already reads these exact
 * rows at request time: src/lib/auth.ts validateSessionTokenFromDb()
 * includes `role: { include: { permissions: { include: { permission:
 * true } } } }` and returns `role.permissions[].permission.key` as the
 * session's permission list, which src/reports/guard.ts checks via
 * requirePermission(). So an edit here changes real enforcement — the
 * only lag is the accepted 30 s session-validation memo in auth.ts
 * (SESSION_MEMO_TTL_MS): an already-validated token on an instance can
 * keep its old permission set for up to 30 s.
 *
 * The PERMISSIONS catalogue in src/lib/rbac.ts remains the validation
 * truth for KEYS (a key not in the catalogue is rejected by the route);
 * DEFAULT_ROLE_PERMISSIONS in rbac.ts + the mirror in
 * packages/db/prisma/seed.ts are now ONLY the seed defaults — the seed
 * re-applies them on every seed run, so a reseed resets role edits.
 */
import { prisma } from "@advance-ecommerce/db";

export interface RoleWithPermissions {
  id: string;
  name: string;
  description: string | null;
  userCount: number;
  permissionKeys: string[];
}

/** All roles with their current DB permission keys (sorted). */
export async function listRolesWithPermissions(): Promise<RoleWithPermissions[]> {
  const roles = await prisma.role.findMany({
    include: {
      permissions: { include: { permission: { select: { key: true } } } },
      _count: { select: { users: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  return roles.map((role) => ({
    id: role.id,
    name: role.name,
    description: role.description,
    userCount: role._count.users,
    permissionKeys: role.permissions.map((rp) => rp.permission.key).sort(),
  }));
}

export async function getRoleWithPermissions(roleId: string): Promise<RoleWithPermissions | null> {
  const role = await prisma.role.findUnique({
    where: { id: roleId },
    include: {
      permissions: { include: { permission: { select: { key: true } } } },
      _count: { select: { users: true } },
    },
  });
  if (role === null) return null;
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    userCount: role._count.users,
    permissionKeys: role.permissions.map((rp) => rp.permission.key).sort(),
  };
}

/** The role name of a staff user (for the self-lockout guard). */
export async function getStaffRoleName(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: { select: { name: true } } },
  });
  return user?.role?.name ?? null;
}

export class RolePermissionStoreError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "RolePermissionStoreError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Replace a role's RolePermission rows with exactly `permissionKeys`,
 * transactionally (delete-all + createMany inside one $transaction —
 * the same replace pattern the seed uses). Every key must already have
 * a Permission row: catalogue keys are seeded, so a missing row means
 * the DB was never seeded with the current catalogue and we fail
 * honestly instead of silently dropping the key.
 */
export async function replaceRolePermissions(
  roleId: string,
  permissionKeys: string[],
): Promise<{ before: string[]; after: string[] }> {
  const uniqueKeys = [...new Set(permissionKeys)];
  const permissionRows = await prisma.permission.findMany({
    where: { key: { in: uniqueKeys } },
    select: { id: true, key: true },
  });
  const foundKeys = new Set(permissionRows.map((p) => p.key));
  const missing = uniqueKeys.filter((k) => !foundKeys.has(k));
  if (missing.length > 0) {
    throw new RolePermissionStoreError(
      "PERMISSION_NOT_SEEDED",
      422,
      `These catalogue permissions have no Permission row in the database (seed is out of date): ${missing.join(", ")}`,
    );
  }
  const beforeRows = await prisma.rolePermission.findMany({
    where: { roleId },
    include: { permission: { select: { key: true } } },
  });
  const before = beforeRows.map((rp) => rp.permission.key).sort();
  await prisma.$transaction([
    prisma.rolePermission.deleteMany({ where: { roleId } }),
    prisma.rolePermission.createMany({
      data: permissionRows.map((p) => ({ roleId, permissionId: p.id })),
    }),
  ]);
  return { before, after: [...uniqueKeys].sort() };
}
