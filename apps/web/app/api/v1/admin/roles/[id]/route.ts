import { NextResponse } from "next/server";
import { z } from "zod";
import { guardError, requireAdmin } from "@/reports/guard";
import { isDeveloperOnlyPermission, isPermissionKey } from "@/lib/rbac";
import { recordDemoAudit } from "../../audit-log/store";
import {
  RolePermissionStoreError,
  getRoleWithPermissions,
  getStaffRoleName,
  replaceRolePermissions,
} from "../store";

// Role permission edit — Wave 2B (doc 36 item A5b).
// PUT: staff.manage — the same permission that guards staff writes
// today (the invite POST in ../staff/route.ts). A dedicated
// roles.manage key existed in the catalogue but no route was ever
// gated on it; wave C (permission alignment) removed it from the
// catalogue as a dead key. staff.manage is the staff-write guard in
// force, so it gates this write too (documented here rather than
// silently switching).
//
// Safety rails:
// - The Owner role is NOT editable (422 OWNER_ROLE_LOCKED): Owner
//   always holds the full catalogue EXCEPT the developer-only
//   permissions (feature_flags.activate — see rbac.ts). This
//   guarantees at least one role can never lose staff.manage,
//   so the shop can never be locked out of role
//   administration through this API. The first Owner is also outside
//   this API entirely (created only by
//   packages/db/scripts/create-first-owner.ts).
// - Developer-only permissions (feature_flags.activate) can only be
//   GRANTED by an editor who already holds them (403
//   DEVELOPER_PERMISSION_RESERVED) — otherwise a client Owner could
//   hand module activation to a role they control and bypass the
//   activation gate entirely.
// - The Developer role itself is locked to holders of
//   feature_flags.activate (403 DEVELOPER_ROLE_LOCKED): without this,
//   any staff.manage holder could PUT the Developer role with an
//   empty permission set and strip module activation from the only
//   role that holds it. Independently, REMOVING a developer-only
//   permission from ANY role also requires holding it (same 403
//   DEVELOPER_PERMISSION_RESERVED) — the grant guard alone would not
//   stop a non-holder emptying a custom role that legitimately holds
//   the permission.
// - Caller-ceiling (RBAC audit H-1, 2026-12-10): an editor can only
//   GRANT permissions they themselves hold. Any requested key the
//   role does not already hold AND the caller does not hold is
//   rejected with 403 PERMISSION_CEILING (naming the offending keys).
//   Interpretation: the ceiling applies to GRANTS only. Removals and
//   pre-existing grants the caller lacks stay editable — the
//   escalation vector is granting yourself (via your own role) or a
//   confederate role a power you were never given; letting a
//   delegated editor still trim or maintain a role they partially
//   lack keeps delegated HR administration workable. The Owner role
//   lock above means an Owner caller is unaffected in practice (they
//   hold all-but-activate; activate itself stays behind the
//   DEVELOPER_PERMISSION_RESERVED rail).
// - Self-lockout: a non-Owner editor cannot remove staff.manage from
//   their OWN role (422 SELF_LOCKOUT) — that is the very permission
//   this route requires; removing it from a different role, or from
//   your own role via another manager/Owner, stays possible and is
//   audited. Everything else (including emptying a non-Owner role) is
//   allowed and recorded in the audit log with before/after keys.
// - Every key is validated against the PERMISSIONS catalogue in
//   src/lib/rbac.ts; an unknown key fails the whole edit with 400.
//
// Effect: enforcement reads RolePermission from the DB on every
// session validation (src/lib/auth.ts), so edits are live — subject
// only to the accepted 30s session memo on already-validated tokens.

const updateSchema = z.object({
  permissionKeys: z.array(z.string().trim().min(1)).max(200),
  reason: z.string().trim().min(1).optional(),
});

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireAdmin("staff.manage");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  const body = await req.json().catch(() => null);
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid role update payload.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const { permissionKeys, reason } = parsed.data;

  const unknown = permissionKeys.filter((k) => !isPermissionKey(k));
  if (unknown.length > 0) {
    return NextResponse.json(
      {
        error: {
          code: "UNKNOWN_PERMISSION",
          message: `Unknown permission key(s): ${unknown.join(", ")}`,
          details: { unknown },
        },
      },
      { status: 400 },
    );
  }

  const role = await getRoleWithPermissions(params.id);
  if (role === null) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Role not found." } }, { status: 404 });
  }

  if (role.name === "Owner") {
    return NextResponse.json(
      {
        error: {
          code: "OWNER_ROLE_LOCKED",
          message:
            "The Owner role always holds every permission except the developer-only feature_flags.activate, and cannot be edited. This guarantees role administration can never be locked out.",
        },
      },
      { status: 422 },
    );
  }

  const uniqueKeys = [...new Set(permissionKeys)];

  const callerCanActivate = guard.permissions.includes("feature_flags.activate");

  // The Developer role is editable ONLY by a holder of the
  // developer-only permission it exists to carry (see header rails).
  if (role.name === "Developer" && !callerCanActivate) {
    return NextResponse.json(
      {
        error: {
          code: "DEVELOPER_ROLE_LOCKED",
          message:
            "The Developer role can only be edited by the platform Developer account (holder of feature_flags.activate).",
        },
      },
      { status: 403 },
    );
  }

  const grantsDeveloperOnly = uniqueKeys.some((k) => isDeveloperOnlyPermission(k));
  // Removing a developer-only permission the role currently holds is
  // guarded exactly like granting one: both change who can activate
  // modules, so both belong to the platform Developer alone.
  const removesDeveloperOnly = role.permissionKeys.some(
    (k) => isDeveloperOnlyPermission(k) && !uniqueKeys.includes(k),
  );
  if ((grantsDeveloperOnly || removesDeveloperOnly) && !callerCanActivate) {
    return NextResponse.json(
      {
        error: {
          code: "DEVELOPER_PERMISSION_RESERVED",
          message:
            "Developer-only permissions (feature_flags.activate) can only be granted or removed by the platform Developer account.",
        },
      },
      { status: 403 },
    );
  }

  // Caller-ceiling (audit H-1): reject any GRANT of a permission the
  // caller does not themselves hold. Keys the role already holds are
  // not grants (they can stay, and can still be removed below), so
  // only requested-minus-current-minus-caller keys offend.
  const ceilingViolations = uniqueKeys.filter(
    (k) => !role.permissionKeys.includes(k) && !guard.permissions.includes(k),
  );
  if (ceilingViolations.length > 0) {
    return NextResponse.json(
      {
        error: {
          code: "PERMISSION_CEILING",
          message: `You cannot grant permission(s) you do not hold yourself: ${ceilingViolations.join(", ")}`,
          details: { offending: ceilingViolations },
        },
      },
      { status: 403 },
    );
  }

  const editorRoleName = await getStaffRoleName(guard.userId);
  if (
    editorRoleName !== null &&
    editorRoleName === role.name &&
    role.permissionKeys.includes("staff.manage") &&
    !uniqueKeys.includes("staff.manage")
  ) {
    return NextResponse.json(
      {
        error: {
          code: "SELF_LOCKOUT",
          message:
            "You cannot remove staff.manage from your own role — it is the permission this edit requires. Ask another manager or the Owner to make this change.",
        },
      },
      { status: 422 },
    );
  }

  try {
    const { before, after } = await replaceRolePermissions(role.id, uniqueKeys);
    const added = after.filter((k) => !before.includes(k));
    const removed = before.filter((k) => !after.includes(k));

    await recordDemoAudit({
      actorId: guard.userId,
      action: "roles.permissions.update",
      entityType: "Role",
      entityId: role.id,
      beforeJson: { roleName: role.name, permissionCount: before.length, permissions: before },
      afterJson: {
        roleName: role.name,
        permissionCount: after.length,
        permissions: after,
        added,
        removed,
      },
      reason: reason ?? "Role permissions updated.",
      ip: req.headers.get("x-forwarded-for"),
      userAgent: req.headers.get("user-agent"),
    });

    return NextResponse.json({
      data: {
        role: { ...role, permissionKeys: after },
        change: { beforeCount: before.length, afterCount: after.length, added, removed },
      },
      meta: {
        persistence: "database",
        note: "RolePermission rows replaced transactionally. Enforcement reads these rows at session validation; already-validated sessions converge within 30s (session memo).",
      },
    });
  } catch (e) {
    if (e instanceof RolePermissionStoreError) {
      return NextResponse.json({ error: { code: e.code, message: e.message } }, { status: e.status });
    }
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Role update needs a working database." } },
      { status: 503 },
    );
  }
}
