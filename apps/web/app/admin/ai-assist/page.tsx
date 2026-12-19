import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { listActiveProducts } from "@/catalog/server-read";
import { maxVariantPricePoisha, minVariantPricePoisha, type Product } from "@/catalog/types";
import { AI_FEATURE_FLAG } from "@/ai/types";
import { demoAiAssistFlags, isAiAssistEnabled } from "./demo-flag";
import { AiAssistTools, type SampleProductOption } from "./tools";
import { getRequestLocale } from "@/i18n/server";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { pick, type Locale } from "@/i18n/locale";
import { AI_ASSIST_STRINGS } from "./strings";

// Admin > AI Assist — Agent 45, UI over Agent 15's src/ai services.
// Locked state: while module.ai_assist is OFF (seeded default — paid
// add-on), the page renders the lock panel, matching the AI API routes'
// fail-closed requireFeature() check and the fraud / automation / POS
// page pattern. The flag read here goes through ./demo-flag.ts, which
// delegates to the ONE unified demo flag store in
// src/lib/feature-flags.ts (defaults OFF) until a DB-backed flag reader
// is wired — the same store the feature-flags API toggles.
//
// HONESTY: there is NO real AI model behind this page. The tools call
// the template/keyword fallbacks in src/ai directly (client-side, no
// network), and every output is stamped "template-fallback — মানুষের
// রিভিউ লাগবে" from the result's own meta. Sample products come from
// the REAL catalog DB (ACTIVE products via src/catalog/server-read).
// Real wiring: a provider implementing the
// AiProvider seam (src/ai/types.ts) with its key ENCRYPTED in Admin >
// Settings; the API routes /api/v1/admin/ai/* swap the engine and the
// response types do not change.

function attributesOf(product: Product): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const variant of product.variants) {
    for (const [key, value] of Object.entries(variant.attributes)) {
      const list = out[key] ?? [];
      if (!list.includes(value)) list.push(value);
      out[key] = list;
    }
  }
  return out;
}

async function sampleOptions(locale: Locale): Promise<SampleProductOption[]> {
  const s = pick(locale, AI_ASSIST_STRINGS);
  const products = await listActiveProducts(100);
  return products.filter((p) => p.status === "ACTIVE").map((p) => ({
    id: p.id,
    label: `${p.title.bn} (${p.title.en})${s.sampleSuffix}`,
    input: {
      product: {
        title: p.title,
        categoryName: p.categoryName,
        brandName: p.brandName,
        tags: p.tags,
        ratingAverage: p.ratingAverage,
        reviewCount: p.reviewCount,
        attributes: attributesOf(p),
        minPricePoisha: minVariantPricePoisha(p),
        maxPricePoisha: maxVariantPricePoisha(p),
      },
    },
  }));
}

export const dynamic = "force-dynamic";

export default async function AdminAiAssistPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("reports.view");
  if (!gate.allowed) {
    return (
      <main className="min-w-0">
        <NoPermissionPanel permission="reports.view" locale={locale} />
      </main>
    );
  }
  const s = pick(locale, AI_ASSIST_STRINGS);
  await ensureDbFeatureFlags().catch(() => {});
  if (!isAiAssistEnabled(demoAiAssistFlags)) {
    return (
      <main className="space-y-6">
        <PageHeader title={s.title} description={s.description} />
        <Card>
          <p role="status" className="text-sm leading-relaxed text-text-muted">
            {s.lockedText1}
            <code>{AI_FEATURE_FLAG}</code>
            {s.lockedText2}
          </p>
        </Card>
      </main>
    );
  }

  return (
    <main className="space-y-6">
      <PageHeader title={s.title} description={s.description} />

      <p role="note" className="rounded-2xl border border-border/60 bg-surface-2/60 p-4 text-sm leading-relaxed shadow-xs">
        {s.demoNote1}
        <strong>{s.demoNoteStrong1}</strong>
        {s.demoNote2}
        {locale === "bn" ? "নমুনা নিয়ম" : "sample rules"}
        {s.demoNote3}
        <strong>{s.demoNoteStrong2}</strong>
        {s.demoNote4}
      </p>

      <AiAssistTools samples={await sampleOptions(locale)} />

      <Card>
        <h3 className="font-display text-base font-semibold text-text-main">{s.providerTitle}</h3>
        <p className="mt-1 text-sm leading-relaxed text-text-muted">
          {s.providerText1}
          {locale === "bn" ? "AI সেবা" : "an AI service"}
          {s.providerText2}
          {locale === "bn" ? "সংযোগ" : "the connection"}
          {s.providerText3}
          <strong>{s.providerStrong}</strong>
          {s.providerText4}
          {locale === "bn" ? "এই টুলগুলো" : "these tools"}
          {s.providerText5}
          {locale === "bn" ? "আসল AI" : "real AI"}
          {s.providerText6}
        </p>
        <p className="mt-3 text-sm">
          <Link href="/admin/settings/integrations" className="font-medium text-brand-700 dark:text-brand-300 underline">
            {s.providerLink}
          </Link>
        </p>
      </Card>
    </main>
  );
}
