import { NextResponse } from "next/server";
import { forgetMemoizedSession } from "@/lib/auth";
import { recordDemoAudit } from "../audit-log/store";
import { parseStaffName, renameCeilingViolation } from "./name-rules";
import { findStaffRenameTarget, renameStaffMember } from "./store";

/**
 * Shared staff-rename logic for the two entry points:
 *  - PATCH /api/v1/admin/staff/[id]  (staff.manage; rename anyone
 *    within the caller-ceiling, or yourself)
 *  - PATCH /api/v1/admin/profile     (any signed-in staff; yourself
 *    only — the target id is taken from the session, never the body)
 *
 * Guards (name-only edit must not become a privilege/impersonation
 * path): renaming ANOTHER member requires the target role's
 * permission set to be a subset of the caller's (same ceiling as
 * invite/role-edit) — so a delegated staff.manage holder cannot
 * rename an Owner/Developer account, and an Owner cannot rename a
 * Developer. The change is audit-logged as staff.rename with the
 * old → new name. A no-op rename (same name) writes nothing and
 * records no audit row.
 *
 * Session freshness: validateSessionToken reads the User row, so a
 * new name shows without re-login; successful validations are
 * memoised 30 s per instance (src/lib/auth.ts), so we drop the
 * target's live-session entries from THIS instance's memo — other
 * instances converge within the 30 s TTL.
 */
export async function handleStaffRename(input: {
  req: Request;
  callerId: string;
  callerPermissions: string[];
  targetId: string;
}): Promise<NextResponse> {
  const body = (await input.req.json().catch(() => null)) as { name?: unknown } | null;
  const parsed = parseStaffName(body?.name);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: { code: "INVALID_NAME", message: parsed.message } },
      { status: 400 },
    );
  }

  const target = await findStaffRenameTarget(input.targetId);
  if (target === null) {
    return NextResponse.json(
      { error: { code: "STAFF_NOT_FOUND", message: "No staff member with this id." } },
      { status: 404 },
    );
  }

  const isSelf = input.targetId === input.callerId;
  if (!isSelf) {
    const beyondCeiling = renameCeilingViolation(input.callerPermissions, target.rolePermissions);
    if (beyondCeiling.length > 0) {
      return NextResponse.json(
        {
          error: {
            code: "PERMISSION_CEILING",
            message:
              `You cannot rename a staff member in role "${target.member.role}" — ` +
              `it holds permission(s) you do not hold yourself: ${beyondCeiling.join(", ")}`,
            details: { offending: beyondCeiling },
          },
        },
        { status: 403 },
      );
    }
  }

  const oldName = target.member.name;
  if (oldName === parsed.name) {
    return NextResponse.json({
      data: { member: target.member, changed: false },
      meta: { persistence: "database", note: "Name unchanged; nothing written." },
    });
  }

  const { member, sessionTokenHashes } = await renameStaffMember({
    userId: input.targetId,
    name: parsed.name,
  });
  for (const tokenHash of sessionTokenHashes) forgetMemoizedSession(tokenHash);

  await recordDemoAudit({
    actorId: input.callerId,
    action: "staff.rename",
    entityType: "User",
    entityId: member.id,
    beforeJson: { name: oldName },
    afterJson: { name: member.name, role: member.role, selfService: isSelf },
    reason: isSelf ? "Staff member renamed themselves (profile)." : "Staff member renamed by an admin.",
    ip: input.req.headers.get("x-forwarded-for"),
    userAgent: input.req.headers.get("user-agent"),
  });

  return NextResponse.json({
    data: { member, changed: true },
    meta: {
      persistence: "database",
      note: "Display name updated on the User row; shells/sessions read it live (30 s session memo at most).",
    },
  });
}
