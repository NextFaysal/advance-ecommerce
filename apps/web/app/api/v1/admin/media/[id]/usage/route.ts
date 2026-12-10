import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { getMediaUsage } from "@/media/usage";

// GET /api/v1/admin/media/[id]/usage — where this asset's URL is
// referenced across the system's known image fields (wave M4).
// Permission: media.view. Detection covers the original URL and
// the rendition URLs; URLs pasted by hand into raw HTML are not
// detectable and are not claimed to be.

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.view")) {
    return apiError("FORBIDDEN", "Missing permission: media.view", 403);
  }
  try {
    const usage = await getMediaUsage(params.id);
    if (!usage) return apiError("NOT_FOUND", "Media asset not found", 404);
    return NextResponse.json({ data: usage }, { status: 200 });
  } catch (error) {
    console.error("Media usage lookup failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
