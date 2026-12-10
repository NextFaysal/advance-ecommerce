import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { MediaInUseError, softDeleteMediaAssets, writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/bulk-delete — SOFT-delete many assets at
// once (wave W1). Permission: media.manage. Rows land in the trash;
// storage objects are removed only by the permanent-delete route
// (wave M3).

const bulkDeleteSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(100),
});

export async function POST(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = bulkDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Bulk delete request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  try {
    const deleted = await softDeleteMediaAssets(parsed.data.ids);
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.delete",
      afterJson: { ids: parsed.data.ids, deleted },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { deleted } }, { status: 200 });
  } catch (error) {
    if (error instanceof MediaInUseError) {
      // Wave M4: at least one selected asset is still referenced —
      // the whole batch is refused (nothing was deleted) with the
      // per-asset usage counts.
      return NextResponse.json(
        {
          error: {
            code: error.code,
            message: error.message,
            details: { blocked: error.blocked },
          },
        },
        { status: 409 },
      );
    }
    console.error("Media bulk delete failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
