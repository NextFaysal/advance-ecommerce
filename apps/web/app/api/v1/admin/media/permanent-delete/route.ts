import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { permanentlyDeleteMediaAssets, writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/permanent-delete — permanently delete
// TRASHED assets (wave M3). Permission: media.manage. For each asset
// the storage objects (original + variants) are deleted first and
// the DB row is hard-deleted only when every object delete
// succeeded; the response carries the per-asset outcome, including
// exactly which keys failed (those rows are kept in the trash).

const permanentDeleteSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(100),
});

export async function POST(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = permanentDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Permanent delete request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  try {
    const results = await permanentlyDeleteMediaAssets(parsed.data.ids);
    const deleted = results.filter((r) => r.ok).length;
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.permanent_delete",
      afterJson: {
        ids: parsed.data.ids,
        deleted,
        failed: results
          .filter((r) => !r.ok)
          .map((r) => ({ id: r.id, error: r.error, failedKeys: r.failedKeys.map((f) => f.key) })),
      },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { results, deleted } }, { status: 200 });
  } catch (error) {
    console.error("Media permanent delete failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
