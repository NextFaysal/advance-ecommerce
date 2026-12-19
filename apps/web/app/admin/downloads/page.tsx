import { PageHeader } from "@/components/ui/page-header";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { LockedModulePanel } from "@/admin-shell/LockedModulePanel";
import { DOWNLOADS_STRINGS } from "./strings";
import AdminDownloadsClient from "./downloads-client";

// Download re-issue desk — server shell (W6 gating consistency,
// 2026-12-19). While module.digital_goods is OFF this renders the
// shared locked-module panel instead of the usable desk (previously
// the page opened fully with an empty state). The desk itself is
// unchanged in downloads-client.tsx; its APIs keep their own guards.
export const dynamic = "force-dynamic";

const FLAG_KEY = "module.digital_goods";

export default async function AdminDownloadsPage() {
  const locale = await getRequestLocale();
  const s = pick(locale, DOWNLOADS_STRINGS);
  await ensureDbFeatureFlags().catch(() => {});
  if (!isFeatureEnabled(FLAG_KEY)) {
    return (
      <main>
        <PageHeader title={s.title} description={s.description} />
        <LockedModulePanel locale={locale} flagKey={FLAG_KEY} moduleLabel={s.title} />
      </main>
    );
  }
  return <AdminDownloadsClient />;
}
