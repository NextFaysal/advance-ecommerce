import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { findLiveMediaAssetsByHash } from "@/media/service";

// GET /api/v1/admin/media/by-hash?hash=<sha256 hex> — live assets
// whose stored content hash matches (wave M5). Permission:
// media.view. This powers the upload flow's "already in library"
// prompt: the hash is client-supplied and unverifiable (upload
// bytes never pass through the server), so a match is a HINT the UI
// shows the admin — never a silent dedupe or a block. A malformed
// or missing hash simply matches nothing.

export async function GET(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.view")) {
    return apiError("FORBIDDEN", "Missing permission: media.view", 403);
  }
  const hash = new URL(req.url).searchParams.get("hash") ?? "";
  try {
    const assets = await findLiveMediaAssetsByHash(hash);
    return NextResponse.json({ data: { assets } }, { status: 200 });
  } catch (error) {
    console.error("Media by-hash lookup failed");
    void error;
    return apiError("INTERNAL", "Something went wrong.", 500);
  }
}
