/**
 * Knowledge-base views (doc 22 content, doc 30 language) — shared by
 * the unprefixed routes (app/(store)/kb/**, locale from the visitor
 * cookie via getRequestLocale, the about/contact/policy pattern)
 * and the prefixed twins (app/[locale]/kb/**, locale from the URL
 * segment, the faq/blog pattern). One render path, so the two URL
 * forms can never drift apart in copy or layout.
 *
 * Chrome comes from KB_STRINGS in the active locale only. Article
 * title/body are merchant data with {Bn, En} fields: the active
 * locale's field renders as the primary text, the other language
 * (when the merchant entered it) stays visible as the small
 * subtitle / labelled section it always was, and an empty field in
 * the active locale falls back to the entered language instead of
 * rendering blank.
 *
 * `basePath` is the index URL in the form the visitor is on
 * ("/kb" or "/en/kb") so article/back links keep the visitor in
 * the same URL form — and therefore the same language.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { localeAlternates } from "@/seo/alternates";
import type { KbArticle } from "./docs";
import { KB_STRINGS } from "./kb-strings";

/** Primary (active-locale) text with graceful fallback, plus the
 *  other language's text when it exists and differs. */
function localizedPair(
  locale: Locale,
  bnText: string,
  enText: string,
): { primary: string; secondary: string | null } {
  const primary = (locale === "bn" ? bnText : enText).trim();
  const other = (locale === "bn" ? enText : bnText).trim();
  if (primary !== "") {
    return { primary, secondary: other !== "" && other !== primary ? other : null };
  }
  return { primary: other, secondary: null };
}

/** Metadata in the active locale. `prefixed` (the /bn|/en twins)
 *  adds the self-canonical + hreflang cluster like faq/blog; the
 *  unprefixed form's language follows the visitor cookie, so its
 *  canonical must not flip with it and no alternates are declared. */
export function kbIndexMetadata(
  locale: Locale,
  store: string,
  prefixed: boolean,
): Metadata {
  const s = pick(locale, KB_STRINGS);
  return {
    title: s.metaTitle,
    description: interpolate(s.metaDescription, { store }),
    ...(prefixed ? { alternates: localeAlternates(locale, "/kb") } : {}),
  };
}

export function kbArticleMetadata(
  locale: Locale,
  article: KbArticle | null,
  slug: string,
  prefixed: boolean,
): Metadata {
  const s = pick(locale, KB_STRINGS);
  if (!article) return { title: s.metaTitle };
  const title = localizedPair(locale, article.titleBn, article.titleEn).primary;
  const body = localizedPair(locale, article.bodyBn, article.bodyEn).primary;
  return {
    title: interpolate(s.articleMetaTitle, { title }),
    description: body.slice(0, 160),
    ...(prefixed ? { alternates: localeAlternates(locale, `/kb/${slug}`) } : {}),
  };
}

export function KbIndexView({
  locale,
  articles,
  basePath,
}: {
  locale: Locale;
  articles: KbArticle[];
  basePath: string;
}) {
  const s = pick(locale, KB_STRINGS);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-10">
      <h1 className="font-display text-2xl font-bold text-text-main">{s.heading}</h1>
      <p className="mt-1.5 text-sm leading-6 text-text-muted">
        {s.introBefore}{" "}
        <Link href="/account/tickets" className="font-semibold text-brand-700 hover:underline">
          {s.ticketLink}
        </Link>{" "}
        {s.introAfter}
      </p>

      {articles.length === 0 ? (
        <p className="mt-8 rounded-2xl border border-border bg-card p-6 text-sm leading-6 text-text-muted shadow-card">
          {s.emptyBefore}{" "}
          <Link href="/account/tickets" className="font-semibold text-brand-700 hover:underline">
            {s.ticketLink}
          </Link>{" "}
          {s.emptyAfter}
        </p>
      ) : (
        <ul className="mt-8 space-y-3">
          {articles.map((a) => {
            const title = localizedPair(locale, a.titleBn, a.titleEn);
            const body = localizedPair(locale, a.bodyBn, a.bodyEn);
            return (
              <li key={a.id}>
                <Link
                  href={`${basePath}/${a.slug}`}
                  className="focus-ring block rounded-2xl border border-border bg-card p-5 shadow-card transition duration-200 hover:border-brand-300 hover:shadow-lift"
                >
                  <span className="text-base font-bold text-text-main">{title.primary}</span>
                  {title.secondary ? (
                    <span className="mt-0.5 block text-xs text-text-subtle">
                      {title.secondary}
                    </span>
                  ) : null}
                  <span className="mt-2 line-clamp-2 block text-sm leading-6 text-text-muted">
                    {body.primary}
                  </span>
                  <span className="mt-2 block text-sm font-semibold text-brand-700">
                    {s.readMore}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

export function KbArticleView({
  locale,
  article,
  basePath,
}: {
  locale: Locale;
  article: KbArticle;
  basePath: string;
}) {
  const s = pick(locale, KB_STRINGS);
  const title = localizedPair(locale, article.titleBn, article.titleEn);
  const body = localizedPair(locale, article.bodyBn, article.bodyEn);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-10">
      <p className="text-sm">
        <Link
          href={basePath}
          className="focus-ring inline-flex min-h-[44px] items-center rounded-lg font-semibold text-brand-700 hover:underline"
        >
          {s.backToIndex}
        </Link>
      </p>
      <h1 className="mt-3 font-display text-2xl font-bold leading-snug text-text-main">
        {title.primary}
      </h1>
      {title.secondary ? (
        <p className="mt-1 text-sm text-text-subtle">{title.secondary}</p>
      ) : null}

      <article className="mt-6 rounded-2xl border border-border bg-card p-6 shadow-card">
        <p className="whitespace-pre-wrap break-words text-sm leading-7 text-text-main [overflow-wrap:anywhere]">
          {body.primary}
        </p>
        {body.secondary ? (
          <>
            <h2 className="mt-8 border-t border-border pt-5 text-sm font-bold text-text-main">
              {s.otherLanguageHeading}
            </h2>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-7 text-text-main [overflow-wrap:anywhere]">
              {body.secondary}
            </p>
          </>
        ) : null}
      </article>

      <p className="mt-6 text-sm leading-6 text-text-muted">
        {s.stillStuckBefore}{" "}
        <Link href="/account/tickets" className="font-semibold text-brand-700 hover:underline">
          {s.ticketLink}
        </Link>
        {locale === "bn" ? " " : ""}
        {s.stillStuckAfter}
      </p>
    </main>
  );
}
