import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { getSetting } from "@/lib/settings";
import {
  PROGRAMME_DEFAULTS,
  PROGRAMME_SETTING_KEYS,
  parseProgrammeConfig,
  type ProgrammeSettingKey,
} from "@/lib/programme-config";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { SETTINGS_STRINGS } from "../strings";
import { PROGRAMME_STRINGS } from "./strings";
import { ProgrammeForm, type ProgrammeFlagState } from "./programme-form";
import { loadTierThresholds } from "@/loyalty/tier-server";
import { DEFAULT_TIER_THRESHOLDS } from "@/loyalty/tier-config";

// Admin > Settings > Programme — loyalty / referral / affiliate /
// marketplace configuration (Phase 2). Reads the 21 Phase-1 keys
// server-side through the same clamped resolver order creation uses
// (parseProgrammeConfig), so the form always shows the values that
// are actually in effect; the form saves changed keys through the
// standard Settings API (settings.edit + audited settings.update).
// Feature-flag state is display-only here: activation stays on the
// Feature Flags page behind the developer-only
// feature_flags.activate permission — this page never flips a flag.
export const dynamic = "force-dynamic";

const PROGRAMME_FLAGS = ["module.loyalty", "module.multi_vendor", "module.vendor_portal"] as const;

export default async function ProgrammeSettingsPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("settings.view");
  if (!gate.allowed) return (<main className="min-w-0"><NoPermissionPanel permission="settings.view" locale={locale} /></main>);
  const s = pick(locale, PROGRAMME_STRINGS);
  const shared = pick(locale, SETTINGS_STRINGS);

  let config = PROGRAMME_DEFAULTS;
  let tierThresholds = DEFAULT_TIER_THRESHOLDS;
  let notifications = { sms: true, email: true };
  let dbReady = true;
  try {
    const values = await Promise.all(PROGRAMME_SETTING_KEYS.map((key) => getSetting(key)));
    const raw: Partial<Record<ProgrammeSettingKey, string | null>> = {};
    PROGRAMME_SETTING_KEYS.forEach((key, i) => {
      raw[key] = values[i] ?? null;
    });
    config = parseProgrammeConfig(raw);
    const [sms, email] = await Promise.all([
      getSetting("programme.notifications.sms_enabled"),
      getSetting("programme.notifications.email_enabled"),
    ]);
    notifications = { sms: sms !== "false", email: email !== "false" };
    tierThresholds = await loadTierThresholds();
  } catch {
    dbReady = false;
  }

  // Refresh flag state from the DB (same reader the Feature Flags
  // page uses); a DB failure leaves the fail-closed catalogue state.
  await ensureDbFeatureFlags().catch(() => undefined);
  const flags: ProgrammeFlagState[] = PROGRAMME_FLAGS.map((key) => ({
    key,
    enabled: isFeatureEnabled(key),
  }));

  return (
    <main className="min-w-0">
      <PageHeader
        title={s.title}
        description={s.desc}
        breadcrumb={s.breadcrumb}
        actions={
          <Link
            href="/admin/settings"
            className="inline-flex min-h-[44px] items-center rounded-md border border-border bg-card px-4 text-sm font-medium transition motion-fast hover:border-brand-300"
          >
            {shared.allSettings}
          </Link>
        }
      />

      <div className="mt-6">
        <ProgrammeForm initial={config} flags={flags} dbReady={dbReady} notifications={notifications} tierThresholds={tierThresholds} />
      </div>

      <p className="mt-4 text-sm leading-relaxed text-text-muted">
        {s.footerA}<span className="font-mono text-xs">settings.update</span>{s.footerB}
      </p>
    </main>
  );
}
