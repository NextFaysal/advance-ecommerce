// /admin/marketing-mechanics (ADV-18B) — spin wheel + A/B
// experiments + WhatsApp broadcast admin. Locked-add-on page:
// while module.marketing_mechanics is OFF this renders the lock
// panel (the resellers pattern); the manager mounts only when on.
// Every API behind it re-checks marketing.campaign + the flag.
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { marketingMechanicsEnabled } from "@/marketing/docs";
import { getRequestLocale } from "@/i18n/server";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { pick } from "@/i18n/locale";
import { MECHANICS_STRINGS } from "./strings";
import { MechanicsManager } from "./mechanics-manager";
import { CampaignsCard } from "./campaigns-card";

export const dynamic = "force-dynamic";

export default async function MarketingMechanicsPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("marketing.campaign");
  if (!gate.allowed) {
    return (
      <main className="min-w-0">
        <NoPermissionPanel permission="marketing.campaign" locale={locale} />
      </main>
    );
  }
  const s = pick(locale, MECHANICS_STRINGS);
  const enabled = marketingMechanicsEnabled();
  return (
    <main>
      <PageHeader title={s.title} description={s.subtitle} />
      {enabled ? (
        <>
          <MechanicsManager />
          <CampaignsCard />
        </>
      ) : (
        <Card className="mt-6 text-center">
          <p className="text-4xl" aria-hidden>
            🔒
          </p>
          <h2 className="mt-3 text-lg font-bold text-text-main">{s.lockedTitle}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-text-muted">
            {s.lockedBefore}
            <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[13px] text-text-main">module.marketing_mechanics</code>
            {s.lockedAfter}
          </p>
        </Card>
      )}
    </main>
  );
}
