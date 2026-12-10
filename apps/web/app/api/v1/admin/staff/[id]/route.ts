import { NextResponse } from "next/server";
import { guardError, requireAdmin } from "@/reports/guard";
import { handleStaffRename } from "../rename";

// Rename a staff member — PATCH { name }: staff.manage.
// Display name only; role/credentials/status have their own guarded
// paths and are never touched here. Renaming another member is
// caller-ceiling checked inside handleStaffRename (target role's
// permissions must be a subset of the caller's — an Owner/Developer
// account cannot be renamed by a delegated staff.manage holder, and
// a Developer cannot be renamed by an Owner). Self-service rename
// without staff.manage lives at PATCH /api/v1/admin/profile.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin("staff.manage");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const { id } = await params;
  return handleStaffRename({
    req,
    callerId: guard.userId,
    callerPermissions: guard.permissions,
    targetId: id,
  });
}
