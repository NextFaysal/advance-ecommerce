/**
 * /bn/kb and /en/kb — prefixed twins of the knowledge-base index
 * (2026-12-28 language audit: /en/kb used to 308-redirect to the
 * Bangla-only /kb, so no English KB was reachable at all).
 *
 * Locale comes from the URL segment, exactly like app/[locale]/faq:
 * ISR + force-static, self-canonical with the hreflang cluster, and
 * the [locale] layout pins the client LocaleProvider to the URL
 * language so shell and body agree on first paint. Content is the
 * `support.kb_articles` Setting doc; only published articles list.
 *
 * REQUIRES the middleware v1-surface rule to include /kb (and
 * /kb/*) — until then middleware redirects these URLs back to the
 * unprefixed form (which now honours the visitor cookie, so the
 * language still survives the redirect).
 *
 * Render itself is shared with the unprefixed route:
 * src/support/kb-view.tsx.
 */
import type { Metadata } from "next";
import { getBusinessIdentity } from "@/identity/business-identity";
import { displayStoreName } from "@/identity/types";
import { FALLBACK_LOCALE, localePath, normalizeLocale, type Locale } from "@/i18n/locale";
import { listPublishedKbArticlesSafe } from "@/support/docs";
import { KbIndexView, kbIndexMetadata } from "@/support/kb-view";

/** The URL locale of this segment (the [locale] layout already
 *  404s unknown segments; the fallback only guards generateMetadata,
 *  which can run outside the layout's validation). */
function pageLocale(params: { locale: string }): Locale {
  return normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
}

export const revalidate = 300;
export const dynamic = "force-static";

export async function generateMetadata({
  params,
}: {
  params: { locale: string };
}): Promise<Metadata> {
  const locale = pageLocale(params);
  const identity = await getBusinessIdentity().catch(() => null);
  const store = displayStoreName(identity?.storeName, locale);
  return kbIndexMetadata(locale, store, true);
}

export default async function LocaleKbIndexPage({
  params,
}: {
  params: { locale: string };
}) {
  const locale = pageLocale(params);
  const articles = await listPublishedKbArticlesSafe();
  return (
    <KbIndexView locale={locale} articles={articles} basePath={localePath(locale, "/kb")} />
  );
}
