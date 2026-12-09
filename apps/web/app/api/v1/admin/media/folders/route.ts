import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { listFolders } from "@/media/service";

// GET /api/v1/admin/media/folders — distinct library folders with
// live-asset counts (wave W1). Permission: media.view.
// Success 200: { "data": { "folders": [ { "folder": string|null, "count": number } ] } }

export async function GET() {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.view")) {
    return apiError("FORBIDDEN", "Missing permission: media.view", 403);
  }
  try {
    const folders = await listFolders();
    return NextResponse.json({ data: { folders } }, { status: 200 });
  } catch (error) {
    console.error("Media folders failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
