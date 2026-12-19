import { PageHeader } from "@/components/ui/page-header";
import { GiftCardsPanel } from "./gift-cards-panel";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { marketingMechanicsEnabled, MARKETING_MECHANICS_FLAG } from "@/marketing/docs";
import { LockedModulePanel } from "@/admin-shell/LockedModulePanel";
import { GIFT_CARDS_STRINGS } from "./strings";

// Gift cards admin (ADV-18A) — issue / list / disable. The page is a
// thin shell; the panel is a self-fetching client component over
// /api/v1/admin/gift-cards (reads marketing.coupon, writes
// marketing.campaign, module.marketing_mechanics gate — all enforced
// server-side).
// W6 (2026-12-19): while module.marketing_mechanics is OFF the page
// renders the shared locked-module panel and never mounts the panel
// — previously the create/issue form rendered above the gated list.
// The panel's own FEATURE_LOCKED state stays as a race fallback.
export const dynamic = "force-dynamic";

export default async function AdminGiftCardsPage() {
  const locale = await getRequestLocale();
  const s = pick(locale, GIFT_CARDS_STRINGS);
  await ensureDbFeatureFlags().catch(() => {});
  if (!marketingMechanicsEnabled()) {
    return (
      <main>
        <PageHeader title={s.title} description={s.description} />
        <LockedModulePanel locale={locale} flagKey={MARKETING_MECHANICS_FLAG} moduleLabel={s.title} />
      </main>
    );
  }
  return (
    <main>
      <PageHeader title={s.title} description={s.description} />
      <GiftCardsPanel />
    </main>
  );
}
