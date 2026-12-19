import { PageHeader } from "@/components/ui/page-header";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { LockedModulePanel } from "@/admin-shell/LockedModulePanel";
import { REMITTANCE_STRINGS } from "./strings";
import RemittanceClient from "./remittance-client";

// COD remittance ledger — server shell (W6 gating consistency,
// 2026-12-19). While module.remittance is OFF this renders the
// shared locked-module panel instead of the ledger (previously a
// module-off banner sat above a fully enabled create-batch form).
// The ledger itself is unchanged in remittance-client.tsx; its APIs
// keep their own FEATURE_LOCKED guards.
export const dynamic = "force-dynamic";

const FLAG_KEY = "module.remittance";

export default async function RemittancePage() {
  const locale = await getRequestLocale();
  const s = pick(locale, REMITTANCE_STRINGS);
  await ensureDbFeatureFlags().catch(() => {});
  if (!isFeatureEnabled(FLAG_KEY)) {
    return (
      <main>
        <PageHeader title={s.title} description={s.description} />
        <LockedModulePanel locale={locale} flagKey={FLAG_KEY} moduleLabel={s.title} />
      </main>
    );
  }
  return <RemittanceClient />;
}
