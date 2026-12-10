import { NextResponse } from "next/server";
import { apiError, requireAdminSession } from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { getSetting } from "@/lib/settings";
import { MEDIA_WATERMARK_DISABLED, resolveWatermarkConfig } from "@/media/watermark";

// GET /api/v1/admin/media/watermark — the resolved media watermark
// config for the browser rendition pipeline (wave M6). Permission:
// media.view. Success 200:
//   { "data": { "config": { enabled, opacity, position,
//     scalePercent, logoUrl, storeName } } }
// Values resolve from the settings catalogue (media.watermark_* +
// branding.logo_url + general.store_name) through the shared
// fail-safe resolver: any unparsable stored value falls back to its
// built-in default, and a settings read failure answers with the
// DISABLED config — a hiccup must never mark (or block) an upload.

export async function GET() {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "media.view")) {
    return apiError("FORBIDDEN", "Missing permission: media.view", 403);
  }
  try {
    const [enabled, opacity, position, scalePercent, logoUrl, storeName] = await Promise.all([
      getSetting("media.watermark_enabled"),
      getSetting("media.watermark_opacity"),
      getSetting("media.watermark_position"),
      getSetting("media.watermark_scale"),
      getSetting("branding.logo_url"),
      getSetting("general.store_name"),
    ]);
    const config = resolveWatermarkConfig({
      enabled: enabled === "true",
      opacity,
      position,
      scalePercent,
      logoUrl,
      storeName,
    });
    return NextResponse.json(
      {
        data: {
          config: {
            enabled: config.enabled,
            opacity: config.opacity,
            position: config.position,
            scalePercent: Math.round(config.scale * 100),
            logoUrl: config.logoUrl,
            storeName: config.storeName,
          },
        },
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("Media watermark config failed");
    void error;
    return NextResponse.json(
      {
        data: {
          config: {
            enabled: false,
            opacity: MEDIA_WATERMARK_DISABLED.opacity,
            position: MEDIA_WATERMARK_DISABLED.position,
            scalePercent: Math.round(MEDIA_WATERMARK_DISABLED.scale * 100),
            logoUrl: "",
            storeName: "",
          },
        },
      },
      { status: 200 },
    );
  }
}
