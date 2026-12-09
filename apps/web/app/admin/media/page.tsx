import { cookies } from "next/headers";
import { PageHeader } from "@/admin-shell/PageHeader";
import { validateSessionToken } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { ADMIN_STRINGS } from "@/admin/strings";
import { MEDIA_STRINGS } from "./strings";
import { MediaLibrary } from "./media-library";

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

export default async function AdminMediaPage() {
  const [locale, permissions] = await Promise.all([getRequestLocale(), viewerPermissions()]);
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
        <MediaLibrary canManage={canManage} />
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
