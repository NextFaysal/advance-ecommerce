import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { restoreMediaAssets, writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/restore — restore soft-deleted assets
// from the trash (wave M3). Permission: media.manage. Only rows
// actually in the trash are touched; the response reports how many
// were restored.

const restoreSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(100),
});

export async function POST(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = restoreSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Restore request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  try {
    const restored = await restoreMediaAssets(parsed.data.ids);
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.restore",
      afterJson: { ids: parsed.data.ids, restored },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { restored } }, { status: 200 });
  } catch (error) {
    console.error("Media restore failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
