/**
 * /kb/[slug] — one published knowledge-base article (ADV-16
 * remainder, doc 22). Unpublished or unknown slugs answer 404:
 * drafts never leak. Content is the plain-text body from the
 * `support.kb_articles` Setting doc, rendered as written (line
 * breaks preserved) — no markup is interpreted.
 *
 * Language (doc 30, 2026-12-28 audit fix): the unprefixed form
 * resolves the visitor's locale per request (cookie → store
 * default), the about/contact/policy pattern, so English mode
 * renders English chrome + the article's En fields. Reading
 * cookies() makes the route dynamic; the prefixed twins under
 * app/[locale]/kb/[slug] keep static/ISR rendering. Render itself
 * is shared: src/support/kb-view.tsx.
 */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getRequestLocale } from "@/i18n/server";
import { getPublishedKbArticleSafe } from "@/support/docs";
import { KbArticleView, kbArticleMetadata } from "@/support/kb-view";

export async function generateMetadata({
  params,
}: {
  params: { slug: string };
}): Promise<Metadata> {
  const [locale, article] = await Promise.all([
    getRequestLocale(),
    getPublishedKbArticleSafe(params.slug),
  ]);
  return kbArticleMetadata(locale, article, params.slug, false);
}

export default async function KbArticlePage({ params }: { params: { slug: string } }) {
  const [locale, article] = await Promise.all([
    getRequestLocale(),
    getPublishedKbArticleSafe(params.slug),
  ]);
  if (!article) notFound();
  return <KbArticleView locale={locale} article={article} basePath="/kb" />;
}
