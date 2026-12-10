import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { loadBgRemoveConfig, loadMediaAiConfig } from "@/media/ai";

// GET /api/v1/admin/media/ai — AI media tools status (wave M8).
// Permission: media.view. The detail drawer fetches this to decide
// whether to render the alt-text / background-removal actions AT
// ALL: unconfigured features are hidden, never shown-then-failed.
// The payload carries configured-ness booleans plus the NON-secret
// provider/model labels — an API key value never leaves the server.

export async function GET() {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.view")) {
    return apiError("FORBIDDEN", "Missing permission: media.view", 403);
  }
  const [ai, bg] = await Promise.all([loadMediaAiConfig(), loadBgRemoveConfig()]);
  return NextResponse.json(
    {
      data: {
        altText: {
          configured: ai.configured,
          provider: ai.provider,
          model: ai.configured ? ai.model : null,
        },
        bgRemove: { configured: bg.configured },
      },
    },
    { status: 200 },
  );
}
