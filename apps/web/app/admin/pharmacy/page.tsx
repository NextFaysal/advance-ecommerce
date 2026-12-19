// /admin/pharmacy (ADV-22) — pharmacist verification queue.
// Locked-add-on page: while module.pharmacy is OFF this renders the
// lock panel; the queue mounts only when on. Every API behind it
// re-checks orders.view/orders.edit + the flag.
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { isPackEnabled } from "@/business-modules/packs";
import { RxQueuePanel } from "./rx-queue-panel";
import { pick } from "@/i18n/locale";
import { getRequestLocale } from "@/i18n/server";
import { PHARMACY_STRINGS } from "./strings";
import { LockedModulePanel } from "@/admin-shell/LockedModulePanel";

export const dynamic = "force-dynamic";

export default async function PharmacyQueuePage() {
  const locale = await getRequestLocale();
  const s = pick(locale, PHARMACY_STRINGS);
  await ensureDbFeatureFlags();
  const enabled = isPackEnabled("pharmacy");
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-extrabold text-slate-900">{s.title}</h1>
      <p className="mt-1 text-sm text-slate-500">{s.description}</p>
      {enabled ? (
        <RxQueuePanel />
      ) : (
        <LockedModulePanel locale={locale} flagKey="module.pharmacy" moduleLabel={s.title} />
      )}
    </div>
  );
}
