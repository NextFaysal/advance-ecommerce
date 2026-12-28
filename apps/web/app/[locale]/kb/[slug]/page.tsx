/**
 * /bn/kb/[slug] and /en/kb/[slug] — prefixed twins of the KB
 * article page (2026-12-28 language audit). Locale from the URL
 * segment like app/[locale]/faq: ISR + force-static, self-canonical
 * with the hreflang cluster. Unpublished or unknown slugs 404 —
 * drafts never leak in either language.
 *
 * REQUIRES the middleware v1-surface rule to include /kb (and
 * /kb/*) — until then middleware redirects these URLs back to the
 * unprefixed form (which now honours the visitor cookie).
 *
 * Render itself is shared with the unprefixed route:
 * src/support/kb-view.tsx.
 */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FALLBACK_LOCALE, localePath, normalizeLocale, type Locale } from "@/i18n/locale";
import { getPublishedKbArticleSafe } from "@/support/docs";
import { KbArticleView, kbArticleMetadata } from "@/support/kb-view";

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
  params: { locale: string; slug: string };
}): Promise<Metadata> {
  const locale = pageLocale(params);
  const article = await getPublishedKbArticleSafe(params.slug);
  return kbArticleMetadata(locale, article, params.slug, true);
}

export default async function LocaleKbArticlePage({
  params,
}: {
  params: { locale: string; slug: string };
}) {
  const locale = pageLocale(params);
  const article = await getPublishedKbArticleSafe(params.slug);
  if (!article) notFound();
  return (
    <KbArticleView locale={locale} article={article} basePath={localePath(locale, "/kb")} />
  );
}
