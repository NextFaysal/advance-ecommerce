import { cookies } from "next/headers";
import { PageHeader } from "@/components/ui/page-header";
import { validateSessionToken } from "@/lib/auth";
import { SubscriptionsList } from "@/components/admin/subscriptions-list";
import { pick } from "@/i18n/locale";
import { getRequestLocale } from "@/i18n/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { subscriptionsEnabled, SUBSCRIPTIONS_FLAG_KEY } from "@/subscriptions/flags";
import { LockedModulePanel } from "@/admin-shell/LockedModulePanel";
import { SUBSCRIPTIONS_ADMIN_STRINGS } from "./strings";

// Customer subscriptions (ADV-18 remainder) — staff oversight list.
// The list itself is a self-fetching client component (no props cross
// the server->client boundary); this page gates on a valid staff
// session, mirroring /admin/security. Row data is served by
// GET /api/v1/admin/subscriptions behind orders.view.
// W6 (2026-12-19): while module.subscriptions is OFF the page renders
// the shared locked-module panel instead of the usable list — the
// same hard-lock every other paid add-on page shows (previously the
// list opened fully with only a warning banner).
export const dynamic = "force-dynamic";

export default async function AdminSubscriptionsPage() {
  const locale = await getRequestLocale();
  const s = pick(locale, SUBSCRIPTIONS_ADMIN_STRINGS);
  await ensureDbFeatureFlags().catch(() => {});
  if (!subscriptionsEnabled()) {
    return (
      <main>
        <PageHeader title={s.title} description={s.loginDescription} breadcrumb={s.breadcrumb} />
        <LockedModulePanel locale={locale} flagKey={SUBSCRIPTIONS_FLAG_KEY} moduleLabel={s.title} />
      </main>
    );
  }
  const token = cookies().get("admin_session")?.value;
  const session = token ? await validateSessionToken(token) : null;

  if (!session) {
    return (
      <main>
        <PageHeader title={s.title} description={s.loginDescription} breadcrumb={s.breadcrumb} />
        <p role="status" className="text-sm text-text-muted">
          {s.loginPrompt}
        </p>
      </main>
    );
  }

  return (
    <main>
      <PageHeader title={s.title} description={s.description} breadcrumb={s.breadcrumb} />
      <SubscriptionsList />
    </main>
  );
}
