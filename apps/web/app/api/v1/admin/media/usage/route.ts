import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { getMediaUsageCounts } from "@/media/usage";

// GET /api/v1/admin/media/usage?ids=a,b,c — batch usage counts for
// list views (wave M4): one scan over the union of the assets'
// URLs, grouped back per asset id. Permission: media.view.

export async function GET(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.view")) {
    return apiError("FORBIDDEN", "Missing permission: media.view", 403);
  }
  const ids = (new URL(req.url).searchParams.get("ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .slice(0, 100);
  try {
    const counts = await getMediaUsageCounts(ids);
    return NextResponse.json({ data: { counts } }, { status: 200 });
  } catch (error) {
    console.error("Media usage counts failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
