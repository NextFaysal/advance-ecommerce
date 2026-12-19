/**
 * Admin customer segments — /admin/customers/segments (CRM W4).
 * Static "segments" segment beside app/admin/customers/page.tsx (no
 * [id] sibling exists, so no dynamic-segment conflict). Page gated on
 * customers.view server-side; writes re-check customers.edit in API.
 */
import { PageHeader } from "@/components/ui/page-header";
import { getRequestLocale } from "@/i18n/server";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { pick } from "@/i18n/locale";
import { SEGMENT_STRINGS } from "./strings";
import SegmentManager from "./segment-manager";

export const dynamic = "force-dynamic";

export default async function AdminCustomerSegmentsPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("customers.view");
  if (!gate.allowed) {
    return (
      <main className="min-w-0">
        <NoPermissionPanel permission="customers.view" locale={locale} />
      </main>
    );
  }
  const s = pick(locale, SEGMENT_STRINGS);
  return (
    <main className="min-w-0">
      <PageHeader
        title={s.title}
        description={s.description}
        breadcrumb={locale === "bn" ? "অ্যাডমিন / কাস্টমার" : "Admin / Customers"}
      />
      <SegmentManager s={s} />
    </main>
  );
}
