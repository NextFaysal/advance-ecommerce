import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { sweepMediaOrphans, writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/orphan-sweep — compare the bucket's
// `media/` objects against the keys the library DB tracks and
// report orphaned objects (in the bucket, untracked) + missing
// objects (tracked, absent) (wave M3). Permission: media.manage.
// REPORT ONLY — nothing is deleted here. Fail-closed: storage
// unconfigured -> 503 STORAGE_NOT_CONFIGURED, a failed bucket list
// -> 502 STORAGE_ERROR; never an empty "all clean" report.

export async function POST(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  try {
    const result = await sweepMediaOrphans();
    if (!result.ok) {
      return apiError(
        result.code,
        result.message,
        result.code === "STORAGE_NOT_CONFIGURED" ? 503 : 502,
      );
    }
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.orphan_sweep",
      afterJson: { counts: result.report.counts },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { report: result.report } }, { status: 200 });
  } catch (error) {
    console.error("Media orphan sweep failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
