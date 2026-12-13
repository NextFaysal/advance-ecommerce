// Admin > Settings > EMI — Real EMI terms (W1, 2026-12-13).
// ONE home for EMI configuration (the marketing-mechanics info card
// points here; the legacy payments.emi.* display keys are no longer
// the editable surface). Locked-add-on page: while module.emi is OFF
// the nav/rail/index entries are hidden for everyone (dynamic
// sidebar rule) and direct access renders this lock panel; the API
// behind the form re-checks settings.view/edit + the flag.
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { EMI_FLAG, emiModuleEnabled, loadEmiConfigV2 } from "@/payments/emi/config";
import { EMI_STRINGS } from "./strings";
import { EmiForm } from "./emi-form";

export const dynamic = "force-dynamic";

export default async function EmiSettingsPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("settings.view");
  if (!gate.allowed) {
    return (
      <main className="min-w-0">
        <NoPermissionPanel permission="settings.view" locale={locale} />
      </main>
    );
  }
  const s = pick(locale, EMI_STRINGS);
  await ensureDbFeatureFlags().catch(() => {});
  const moduleOn = emiModuleEnabled();

  return (
    <main className="min-w-0">
      <PageHeader title={s.title} description={s.desc} breadcrumb={s.breadcrumb} />
      {moduleOn ? (
        <EmiForm initial={await loadEmiConfigV2()} />
      ) : (
        <Card className="mt-6 text-center">
          <p className="text-4xl" aria-hidden>
            🔒
          </p>
          <h2 className="mt-3 text-lg font-bold text-text-main">{s.lockedTitle}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-text-muted">
            {s.lockedBefore}
            <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[13px] text-text-main">
              {EMI_FLAG}
            </code>
            {s.lockedAfter}
          </p>
        </Card>
      )}
    </main>
  );
}
