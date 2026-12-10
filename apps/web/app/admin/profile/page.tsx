import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { checkPagePermission } from "@/lib/page-auth";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { PROFILE_STRINGS } from "./strings";
import { ProfileForm } from "./profile-form";

// My profile — self-service display-name edit for ANY signed-in
// staff member (page-auth gate: valid session, no permission).
// Reached from the topbar avatar / sidebar footer identity, not
// the sidebar nav. The save goes through
// PATCH /api/v1/admin/profile, which always targets the session
// user; renaming others stays behind staff.manage on the Staff page.
export const dynamic = "force-dynamic";

export default async function AdminProfilePage() {
  const locale = await getRequestLocale();
  const t = pick(locale, PROFILE_STRINGS);
  const gate = await checkPagePermission(null);
  if (!gate.allowed) {
    // The admin layout already redirects invalid sessions to login;
    // this is the fail-closed fallback if that ever changes.
    return (
      <main>
        <PageHeader title={t.title} description={t.description} breadcrumb={t.breadcrumb} />
        <p role="status" className="text-sm text-text-muted">
          {t.loginRequired}
        </p>
      </main>
    );
  }
  const user = gate.user;
  return (
    <main>
      <PageHeader title={t.title} description={t.description} breadcrumb={t.breadcrumb} />
      <Card>
        <h2 className="mb-4 text-lg font-semibold">{t.cardTitle}</h2>
        <ProfileForm
          initialName={user.name ?? ""}
          identifier={user.email ?? user.phone ?? ""}
          role={user.roleName ?? ""}
        />
      </Card>
    </main>
  );
}
