import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { validateSessionToken } from "@/lib/auth";
import { handleStaffRename } from "../staff/rename";

// Self-service staff profile — any signed-in staff member, no
// permission beyond a valid session (same stance as
// GET /api/v1/admin/auth/session). The target is ALWAYS the session
// user: an id in the body is ignored, so this endpoint can never
// rename anyone else. Editing others requires staff.manage via
// PATCH /api/v1/admin/staff/[id].
async function requireSession() {
  const token = cookies().get("admin_session")?.value;
  if (!token) return null;
  try {
    return await validateSessionToken(token);
  } catch {
    return null;
  }
}

function unauthenticated() {
  return NextResponse.json(
    { error: { code: "UNAUTHENTICATED", message: "Admin login required." } },
    { status: 401 },
  );
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthenticated();
  const u = session.user;
  return NextResponse.json({
    data: {
      profile: { id: u.id, name: u.name ?? "", email: u.email ?? "", phone: u.phone ?? "", role: u.roleName ?? "" },
    },
    meta: { persistence: "database", source: "Session/User tables via Prisma" },
  });
}

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthenticated();
  return handleStaffRename({
    req,
    callerId: session.user.id,
    callerPermissions: session.user.permissions,
    targetId: session.user.id,
  });
}
