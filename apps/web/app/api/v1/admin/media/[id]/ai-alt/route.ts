import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { MediaAiError, suggestMediaAltText } from "@/media/ai";
import { writeMediaAudit } from "@/media/service";

// POST /api/v1/admin/media/[id]/ai-alt — AI alt-text SUGGESTION
// (wave M8). Permission: media.manage. Returns { bn, en } from the
// admin-configured vision provider and persists NOTHING: the
// drawer saves only when the admin clicks "use" on a suggestion
// (the ordinary asset PATCH). No provider configured → 409
// AI_NOT_CONFIGURED; a failing provider → 502 with its own status.
// There is NO local/template fallback — unconfigured or failed
// means no suggestion, never invented text. Audited as
// media.ai_alt_text with provider + model only (never the key).

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.manage")) {
    return apiError("FORBIDDEN", "Missing permission: media.manage", 403);
  }
  try {
    const suggestion = await suggestMediaAltText(params.id);
    await writeMediaAudit({
      actorId: session.userId,
      action: "media.ai_alt_text",
      entityId: params.id,
      afterJson: { provider: suggestion.provider, model: suggestion.model },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json(
      { data: { bn: suggestion.bn, en: suggestion.en } },
      { status: 200 },
    );
  } catch (error) {
    if (error instanceof MediaAiError) {
      return apiError(error.code, error.message, error.status);
    }
    console.error("Media AI alt-text suggestion failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
