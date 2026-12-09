import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { MAX_ORPHAN_DELETE_KEYS, deleteOrphanedObjects, writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/orphan-delete — delete bucket objects
// the admin confirmed from a sweep report (wave M3). Permission:
// media.manage. The service RE-COMPUTES the orphan set at delete
// time: a key is deleted only if it is still untracked, so a stale
// report can never authorise deleting a tracked object. The
// response carries the per-key outcome.

const orphanDeleteSchema = z.object({
  keys: z.array(z.string().min(1).max(512)).min(1).max(MAX_ORPHAN_DELETE_KEYS),
});

export async function POST(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = orphanDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Orphan delete request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  try {
    const result = await deleteOrphanedObjects(parsed.data.keys);
    if (!result.ok) {
      return apiError(
        result.code,
        result.message,
        result.code === "STORAGE_NOT_CONFIGURED" ? 503 : 502,
      );
    }
    const deleted = result.outcomes.filter((o) => o.ok).length;
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.orphan_delete",
      afterJson: {
        keys: parsed.data.keys,
        deleted,
        failed: result.outcomes.filter((o) => !o.ok).map((o) => ({ key: o.key, message: o.message })),
      },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { results: result.outcomes, deleted } }, { status: 200 });
  } catch (error) {
    console.error("Media orphan delete failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
