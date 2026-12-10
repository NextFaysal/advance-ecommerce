import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { formatPoisha } from "@/components/ui/money";
import { checkPagePermission } from "@/lib/page-auth";
import { hasPermission } from "@/lib/rbac";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { LOYALTY_STRINGS } from "./strings";
import {
  LOYALTY_MANAGE_PERMISSION,
  LOYALTY_READ_PERMISSION,
  loadLoyaltyAdminData,
  type LoyaltyAdminData,
} from "./server-data";
import LoyaltyAdminClient from "./loyalty-admin-client";

export const dynamic = "force-dynamic";

// Loyalty + Referral + Affiliate admin (Phase 2).
// Page-auth: loyalty.view (server-side, before any data load);
// mutations additionally require loyalty.manage in the APIs and
// render only for holders. Data: loadLoyaltyAdminData — live
// programme config, ledger-folded member balances (available /
// held / lifetime / tier / redeem value), referral report with
// actual frozen rewards + fraud indicators, affiliate reports,
// payout requests and recent commissions. Config EDITING lives in
// Admin > Settings > Programme (linked from the client); this page
// only displays the live values. A failed DB read renders an error
// state, never demo numbers.
export default async function LoyaltyPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission(LOYALTY_READ_PERMISSION);
  if (!gate.allowed) {
    return (
      <main className="min-w-0">
        <NoPermissionPanel permission={LOYALTY_READ_PERMISSION} locale={locale} />
      </main>
    );
  }
  const s = pick(locale, LOYALTY_STRINGS);
  const canManage = hasPermission(gate.user.permissions, LOYALTY_MANAGE_PERMISSION);

  let data: LoyaltyAdminData | null = null;
  try {
    data = await loadLoyaltyAdminData(gate.user.permissions);
  } catch {
    data = null;
  }

  if (data === null) {
    return (
      <div className="space-y-6">
        <PageHeader title={s.title} description={s.description} />
        <Card className="border-rose-300 bg-rose-50 text-sm text-rose-900 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-100">
          {s.errorCard}
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title={s.title} description={s.description} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
        {[
          [s.statMembers, String(data.totalMembers)],
          [s.statPoints, String(data.totals.availablePoints)],
          [s.statHeld, String(data.totals.heldPoints)],
          [s.statLiability, formatPoisha(data.totals.pointsLiabilityPoisha)],
          [s.statPayable, formatPoisha(data.totals.payablePoisha)],
          [s.statPendingPayouts, String(data.totals.pendingPayoutRequests)],
        ].map(([label, value]) => (
          <Card key={label}>
            <p className="text-xs font-semibold text-text-muted">{label}</p>
            <p className="mt-1 text-xl font-bold tabular-nums text-text-main">{value}</p>
          </Card>
        ))}
      </div>
      <LoyaltyAdminClient data={data} canManage={canManage} />
    </div>
  );
}
