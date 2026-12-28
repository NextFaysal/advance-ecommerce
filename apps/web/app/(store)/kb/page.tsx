/**
 * /kb — public knowledge base index (ADV-16 remainder, doc 22).
 *
 * Articles live in the `support.kb_articles` Setting doc (edited
 * from /admin/tickets); only published = true articles are listed.
 * With zero published articles the page renders its honest empty
 * state — no placeholder articles, ever.
 *
 * Language (doc 30, 2026-12-28 audit fix): this unprefixed form
 * resolves the visitor's locale per request (cookie → store
 * default) exactly like /about, /contact and the policy pages, so
 * English mode renders English chrome + the articles' En fields
 * here instead of staying Bangla. Reading cookies() makes the
 * route dynamic (the old ISR pin is gone — a cached shell cannot
 * know the visitor's language); the prefixed twins under
 * app/[locale]/kb keep the static/ISR rendering for crawlers.
 * Render itself is shared: src/support/kb-view.tsx.
 */
import type { Metadata } from "next";
import { getBusinessIdentity } from "@/identity/business-identity";
import { displayStoreName } from "@/identity/types";
import { getRequestLocale } from "@/i18n/server";
import { listPublishedKbArticlesSafe } from "@/support/docs";
import { KbIndexView, kbIndexMetadata } from "@/support/kb-view";

export async function generateMetadata(): Promise<Metadata> {
  const [locale, identity] = await Promise.all([
    getRequestLocale(),
    getBusinessIdentity().catch(() => null),
  ]);
  const store = displayStoreName(identity?.storeName, locale);
  return kbIndexMetadata(locale, store, false);
}

export default async function KbIndexPage() {
  const [locale, articles] = await Promise.all([
    getRequestLocale(),
    listPublishedKbArticlesSafe(),
  ]);
  return <KbIndexView locale={locale} articles={articles} basePath="/kb" />;
}
