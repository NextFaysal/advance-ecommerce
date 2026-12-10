import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { MediaAiError, removeMediaBackground } from "@/media/ai";
import { MediaValidationError, writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/[id]/ai-bg — AI background removal
// (wave M8). Permission: media.manage. Sends the asset's original
// bytes to the admin-configured provider (generic multipart POST,
// image in the "image_file" field, key in the configured header)
// and stores the returned cut-out as a NEW MediaAsset through the
// fail-closed confirm — the original asset is untouched. No
// provider configured → 409 BG_NOT_CONFIGURED; a failing provider
// → 502 with its own status. Nothing is ever produced locally.
// Audited as media.ai_bg_remove against the NEW asset, recording
// the source asset id + the provider endpoint's HOST only (never
// the key, never the full endpoint URL).

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  try {
    const result = await removeMediaBackground(params.id, session.userId);
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.ai_bg_remove",
      entityId: result.asset.id,
      afterJson: { sourceAssetId: result.sourceAssetId, endpointHost: result.endpointHost },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json({ data: { asset: result.asset } }, { status: 201 });
  } catch (error) {
    if (error instanceof MediaAiError) {
      return apiError(error.code, error.message, error.status);
    }
    if (error instanceof MediaValidationError) {
      return apiError(error.code, error.message, 400);
    }
    console.error("Media AI background removal failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
