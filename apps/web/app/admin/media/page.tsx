import { cookies } from "next/headers";
import { PageHeader } from "@/admin-shell/PageHeader";
import { validateSessionToken } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { getSetting } from "@/lib/settings";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { ADMIN_STRINGS } from "@/admin/strings";
import { resolveWatermarkConfig } from "@/media/watermark";
import { MEDIA_STRINGS } from "./strings";
import { MediaLibrary } from "./media-library";
import { MediaWatermarkCard, type MediaWatermarkInitial } from "./media-watermark-card";
import { MediaAiCard, type MediaAiInitial } from "./media-ai-card";
import { adminPageMetadata } from "@/admin/page-title";
export const generateMetadata = () => adminPageMetadata("/admin/media");

// Media Library admin (wave W2) — WordPress-style browser over the
// W1 media API. The page only resolves the viewer's permissions
// (products-page pattern): media.view gates the page itself,
// media.manage is passed down to enable upload/edit/delete controls.
// Every API route enforces the same permissions server-side. The
// library list itself is fetched client-side so search / filters /
// pagination stay interactive without full page reloads.
export const dynamic = "force-dynamic";

async function viewerPermissions(): Promise<string[]> {
  try {
    const token = cookies().get("admin_session")?.value;
    if (!token) return [];
    const session = await validateSessionToken(token);
    return session ? session.user.permissions : [];
  } catch {
    return [];
  }
}

/** Wave M6: the watermark card's initial values, resolved from the
 *  settings catalogue through the shared fail-safe resolver. A
 *  settings read failure yields the built-in defaults (watermark
 *  OFF) — the card must never break the library page. */
async function watermarkInitial(): Promise<MediaWatermarkInitial> {
  try {
    const [enabled, opacity, position, scalePercent] = await Promise.all([
      getSetting("media.watermark_enabled"),
      getSetting("media.watermark_opacity"),
      getSetting("media.watermark_position"),
      getSetting("media.watermark_scale"),
    ]);
    const config = resolveWatermarkConfig({ enabled: enabled === "true", opacity, position, scalePercent });
    return {
      enabled: config.enabled,
      opacityPercent: Math.round(config.opacity * 100),
      position: config.position,
      scalePercent: Math.round(config.scale * 100),
    };
  } catch {
    return { enabled: false, opacityPercent: 35, position: "bottom-right", scalePercent: 22 };
  }
}

/** Wave M8: the AI tools card's initial values. Non-secret fields
 *  resolve to their stored values; the two API keys contribute only
 *  a SET / NOT-SET boolean — a key value never reaches the page. A
 *  settings read failure yields the unconfigured defaults (both AI
 *  features off), never a broken page. */
async function mediaAiInitial(): Promise<MediaAiInitial> {
  const empty: MediaAiInitial = {
    provider: "",
    model: "gpt-4o-mini",
    baseUrl: "",
    aiKeySet: false,
    bgEndpoint: "",
    bgKeyHeader: "X-Api-Key",
    bgKeySet: false,
  };
  try {
    const [provider, model, baseUrl, aiKey, bgEndpoint, bgKeyHeader, bgKey] = await Promise.all([
      getSetting("media.ai_provider"),
      getSetting("media.ai_model"),
      getSetting("media.ai_base_url"),
      getSetting("media.ai_api_key"),
      getSetting("media.bgremove_endpoint"),
      getSetting("media.bgremove_api_key"),
      getSetting("media.bgremove_api_key_header"),
    ]);
    const choice = (provider ?? "").trim().toLowerCase();
    return {
      provider: choice === "openai" ? "openai" : choice === "custom" ? "custom" : "",
      model: (model ?? "").trim() || "gpt-4o-mini",
      baseUrl: (baseUrl ?? "").trim(),
      aiKeySet: (aiKey ?? "").trim() !== "",
      bgEndpoint: (bgEndpoint ?? "").trim(),
      bgKeyHeader: (bgKeyHeader ?? "").trim() || "X-Api-Key",
      bgKeySet: (bgKey ?? "").trim() !== "",
    };
  } catch {
    return empty;
  }
}

export default async function AdminMediaPage() {
  const [locale, permissions, watermark, mediaAi] = await Promise.all([
    getRequestLocale(),
    viewerPermissions(),
    watermarkInitial(),
    mediaAiInitial(),
  ]);
  const s = pick(locale, MEDIA_STRINGS);
  const common = pick(locale, ADMIN_STRINGS);
  const canView = hasPermission(permissions, "media.view");
  const canManage = hasPermission(permissions, "media.manage");

  return (
    <main className="min-w-0 space-y-6">
      <PageHeader
        title={s.pageTitle}
        subtitle={s.pageDescription}
        breadcrumbs={s.pageBreadcrumb.split(" / ").map((label) => ({ label }))}
        breadcrumbLabel={common.breadcrumb}
      />
      {canView ? (
        <>
          <MediaLibrary canManage={canManage} />
          <MediaWatermarkCard initial={watermark} canManage={canManage} />
          <MediaAiCard initial={mediaAi} canManage={canManage} />
        </>
      ) : (
        <div role="alert" className="rounded-2xl border border-border/60 bg-card p-8 text-center shadow-xs">
          <p className="text-4xl" aria-hidden="true">
            🔒
          </p>
          <h2 className="mt-3 text-lg font-bold text-text-main">{s.noPermissionTitle}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-text-muted">{s.noPermissionBody}</p>
        </div>
      )}
    </main>
  );
}
