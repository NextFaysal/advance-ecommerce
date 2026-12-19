// /admin/marketing-mechanics (ADV-18B) — spin wheel + A/B
// experiments + WhatsApp broadcast admin. Locked-add-on page:
// while module.marketing_mechanics is OFF this renders the lock
// panel (the resellers pattern); the manager mounts only when on.
// Every API behind it re-checks marketing.campaign + the flag.
import { PageHeader } from "@/components/ui/page-header";
import { marketingMechanicsEnabled, MARKETING_MECHANICS_FLAG } from "@/marketing/docs";
import { LockedModulePanel } from "@/admin-shell/LockedModulePanel";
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
        <LockedModulePanel locale={locale} flagKey={MARKETING_MECHANICS_FLAG} moduleLabel={s.title} />
      )}
    </main>
  );
}
