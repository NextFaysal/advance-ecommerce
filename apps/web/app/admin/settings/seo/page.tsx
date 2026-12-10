import { PageHeader } from "@/components/ui/page-header";
import { Icon } from "@/components/ui/icon";
import { getSetting } from "@/lib/settings";
import { siteBaseUrl } from "@/seo/json-ld";
import { FEED_SUMMARIES } from "@/importers/feeds";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { SETTINGS_STRINGS } from "../strings";
import { SeoForm } from "./seo-form";
import { RedirectsManager } from "./redirects-manager";

// Admin > Settings > SEO (SEO wave, 2026-12-06) — the seo.* defaults
// the root layout / home / PDP fall back to, plus a read-only health
// block (sitemap, robots summary, product feed URLs). Values are read
// server-side through getSetting (fail-safe ""); the form saves via
// the standard settings API (settings.edit + audited reason).
export const dynamic = "force-dynamic";

export default async function SeoSettingsPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("settings.view");
  if (!gate.allowed) return (<main className="min-w-0"><NoPermissionPanel permission="settings.view" locale={locale} /></main>);
  const s = pick(locale, SETTINGS_STRINGS);
  const base = siteBaseUrl();

  let dbReady = true;
  const read = async (key: string): Promise<string> => {
    try {
      return (await getSetting(key)) ?? "";
    } catch {
      dbReady = false;
      return "";
    }
  };
  const [descBn, descEn, ogImage, gsc] = await Promise.all([
    read("seo.default_description_bn"),
    read("seo.default_description_en"),
    read("seo.default_og_image"),
    read("seo.gsc_verification"),
  ]);

  const abs = (path: string) => (base ? `${base}${path}` : path);

  return (
    <div>
      <PageHeader
        title={s.cardSeoTitle}
        description={s.seoPageDesc}
        actions={
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
            <Icon name="search" size={18} />
          </span>
        }
      />
      <div className="mt-5 space-y-5">
        <SeoForm initialDescBn={descBn} initialDescEn={descEn} initialOgImage={ogImage} initialGsc={gsc} dbReady={dbReady} />
        <RedirectsManager />
        <section className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-card">
          <div className="p-5 sm:p-6">
            <h2 className="font-display text-base font-semibold text-text-main">{s.seoHealthTitle}</h2>
            <dl className="mt-3 space-y-2.5 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <dt className="w-28 shrink-0 font-medium text-text-main">{s.seoHealthSitemap}</dt>
                <dd>
                  <a className="font-mono text-[13px] text-brand-700 dark:text-brand-300 underline" href={abs("/sitemap.xml")} target="_blank" rel="noreferrer">
                    {abs("/sitemap.xml")}
                  </a>
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-3">
                <dt className="w-28 shrink-0 font-medium text-text-main">{s.seoHealthRobots}</dt>
                <dd className="text-text-muted">{s.seoHealthRobotsValue}</dd>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-3">
                <dt className="w-28 shrink-0 font-medium text-text-main">{s.seoHealthFeeds}</dt>
                <dd className="space-y-1">
                  {FEED_SUMMARIES.map((f) => (
                    <div key={f.id}>
                      <a className="font-mono text-[13px] text-brand-700 dark:text-brand-300 underline" href={abs(f.path)} target="_blank" rel="noreferrer">
                        {abs(f.path)}
                      </a>{" "}
                      <span className="text-text-subtle">({f.label})</span>
                    </div>
                  ))}
                </dd>
              </div>
            </dl>
            <p className="mt-3 text-xs leading-relaxed text-text-subtle">{s.seoHealthNote}</p>
          </div>
        </section>
      </div>
    </div>
  );
}
