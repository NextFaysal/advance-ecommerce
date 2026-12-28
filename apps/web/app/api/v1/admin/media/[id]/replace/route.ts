import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { writeMediaAudit } from "@/media/service";
import { MediaReplaceError, replaceMediaAsset } from "@/media/usage";
import { revalidateStorefront } from "@/lib/revalidate-storefront";

// POST /api/v1/admin/media/[id]/replace { newAssetId } — replace
// this file everywhere it is used (wave M4). The replacement must
// already exist as a library asset (the client uploads it through
// the normal ticket/confirm flow first). Every known usage is
// re-pointed at the new asset inside one transaction, then the old
// asset is soft-deleted; usages that could not be re-pointed are
// reported honestly in `skipped`. Permission: media.manage.
// Audited as media.replace.

const replaceSchema = z.object({
  newAssetId: z.string().min(1).max(64),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  revalidateStorefront();
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = replaceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Replace request is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  try {
    const result = await replaceMediaAsset({
      oldAssetId: params.id,
      newAssetId: parsed.data.newAssetId,
    });
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.replace",
      entityId: result.oldAssetId,
      beforeJson: { replacedAssetId: result.oldAssetId },
      afterJson: {
        newAssetId: result.newAssetId,
        updated: result.updated.map((u) => ({ kind: u.kind, id: u.id, field: u.field, url: u.url })),
        skipped: result.skipped.map((s) => ({
          kind: s.usage.kind,
          id: s.usage.id,
          field: s.usage.field,
          url: s.usage.url,
          reason: s.reason,
        })),
      },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: result }, { status: 200 });
  } catch (error) {
    if (error instanceof MediaReplaceError) {
      return apiError("VALIDATION_ERROR", error.message, 400);
    }
    console.error("Media replace failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
