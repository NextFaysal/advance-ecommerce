import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { PERMISSIONS } from "@/lib/rbac";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { STAFF_STRINGS } from "./strings";
import { InviteForm } from "./invite-form";
import { RolesEditor } from "./roles-editor";
import { StaffList } from "./staff-list";
import { adminPageMetadata } from "@/admin/page-title";
export const generateMetadata = () => adminPageMetadata("/admin/staff");

// Staff & Roles admin.
// Permissions behind this page: staff.view (read) / staff.manage
// (invite writes AND role-permission edits). The member list is REAL —
// <StaffList> reads GET /api/v1/admin/staff (User/Role tables via
// Prisma, the same store the invite flow writes to). Role cards +
// editor are REAL since Wave 2B — <RolesEditor> reads
// GET /api/v1/admin/roles (RolePermission table, the DB truth that
// session validation enforces) and saves via PUT
// /api/v1/admin/roles/[id]. DEFAULT_ROLE_PERMISSIONS in
// src/lib/rbac.ts is now ONLY the seed default; nothing on this page
// presents code constants as current role truth.

export default async function AdminStaffPage() {
  const locale = await getRequestLocale();
  const t = pick(locale, STAFF_STRINGS);
  return (
    <main>
      <PageHeader title={t.title} description={t.description} breadcrumb={t.breadcrumb} />

      <StaffList permissionCount={PERMISSIONS.length} />

      <h2 className="mb-3 mt-8 text-lg font-semibold">{t.rolesTitle}</h2>
      <p className="mb-3 text-sm text-text-muted">{t.rolesDbNote}</p>
      <RolesEditor />

      <h2 className="mb-3 mt-8 text-lg font-semibold">{t.inviteTitle}</h2>
      <Card>
        <InviteForm />
      </Card>

      <Card className="mt-6 border-amber-200 bg-amber-50">
        <p className="text-sm font-medium text-amber-900">{t.ownerRuleTitle}</p>
        <p className="mt-1 text-sm text-amber-800">
          {t.ownerRuleA}
          <code className="font-mono text-xs">pnpm --filter @advance-ecommerce/db exec tsx scripts/create-first-owner.ts</code>
          {t.ownerRuleB}
        </p>
      </Card>
    </main>
  );
}
