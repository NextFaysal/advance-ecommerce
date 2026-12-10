/**
 * /blog/[slug] — one public blog post (ADV-17, doc 22).
 * Visibility: only a PUBLISHED, non-deleted CmsPost resolves here;
 * drafts/scheduled/deleted slugs 404 exactly like missing ones
 * (same privacy parity as the PDP). A renamed slug follows the
 * SeoRedirect row the CMS writes on rename → permanent redirect to
 * the new slug when the target post is itself public.
 * CmsPost has no author/cover-image columns — no byline or hero
 * image is shown rather than inventing one.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getPublishedPostBySlug, getRelatedPosts } from "@/cms/blog";
import { cmsStore } from "@/reports/cms";
import {
  FALLBACK_LOCALE,
  interpolate,
  intlLocale,
  localePath,
  normalizeLocale,
  pick,
  type Locale,
} from "@/i18n/locale";
import { BLOG_STRINGS } from "../strings";
import { localeAlternates } from "@/seo/alternates";
import { getStoreSeoDefaults } from "@/seo/store";
import { buildBlogPostingJsonLd, serializeJsonLd, siteBaseUrl } from "@/seo/json-ld";
import { BlogBody } from "./BlogBody";

/** The URL locale of this segment (the [locale] layout already
 *  404s unknown segments; the fallback only guards generateMetadata,
 *  which can run outside the layout's validation). */
function pageLocale(params: { locale: string }): Locale {
  return normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
}

/** Display title in the URL locale: titleEn wins on /en when the
 *  merchant wrote one, else the Bangla title (the pre-prefix
 *  behaviour — posts are not required to have an English title). */
function postTitle(locale: Locale, post: { titleBn: string; titleEn: string | null }): string {
  return locale === "en" ? post.titleEn || post.titleBn : post.titleBn;
}

// Wave 52 (ISR conversion): a post page reads only the CMS row for
// its slug — no cookies, no searchParams, no per-visitor state — so
// it renders statically like the PDP: published slugs are pre-built
// by generateStaticParams below, new slugs render on demand
// (dynamicParams) and are then cached, and everything revalidates
// on a 300s window. A renamed slug still follows its SeoRedirect row
// and a missing/draft slug still 404s — both now resolve at render /
// revalidation time instead of on every request, so a rename or a
// fresh publish can take up to one window to show up here.
export const revalidate = 300;
// Speed fix (2026-10-29): pin force-static next to the wave-52
// revalidate, same as the blog index, homepage and PDP — under
// auto mode this route silently opted out of static generation in
// production despite revalidate + generateStaticParams. Renamed
// slugs still follow their SeoRedirect and missing slugs still
// 404; both resolve at generation/revalidation time, inside the
// same 300s trade-off wave 52 already stated.
export const dynamic = "force-static";

export async function generateStaticParams(): Promise<Array<{ slug: string }>> {
  try {
    const { prisma } = await import("@advance-ecommerce/db");
    const rows = await prisma.cmsPost.findMany({
      // The visibility contract from src/cms/blog.ts, mirrored:
      // public iff PUBLISHED and not soft-deleted.
      where: { status: "PUBLISHED", deletedAt: null },
      select: { slug: true },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      take: 500,
    });
    return rows.map((r) => ({ slug: r.slug }));
  } catch {
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: { locale: string; slug: string };
}): Promise<Metadata> {
  const locale = pageLocale(params);
  const s = pick(locale, BLOG_STRINGS);
  const post = await getPublishedPostBySlug(params.slug);
  if (!post) return { title: s.notFoundTitle };
  const title = post.seoTitle ?? postTitle(locale, post);
  const description = post.seoDescription ?? post.excerpt;
  return {
    // SEO wave (2026-12-06): the root layout's title template adds
    // the store name — no platform name is baked in here any more.
    // Canonical: the merchant-set seo.canonical wins (and suppresses
    // the hreflang cluster — the merchant pointed the canonical
    // elsewhere on purpose); otherwise the post self-canonicals to
    // its prefixed URL with the full cluster (SEO wave 2).
    title: `${title} — ${s.metaTitle}`,
    description,
    alternates: post.canonicalUrl
      ? { canonical: post.canonicalUrl }
      : localeAlternates(locale, `/blog/${params.slug}`),
    openGraph: {
      title,
      description,
      type: "article",
      publishedTime: post.publishedDate,
      ...(post.category ? { section: post.category } : {}),
      tags: post.tags,
    },
    twitter: { card: "summary", title, description },
  };
}

function formatBlogDate(iso: string, locale: Locale): string {
  return new Date(iso).toLocaleDateString(intlLocale(locale), {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export default async function BlogPostPage({
  params,
}: {
  params: { locale: string; slug: string };
}) {
  const locale = pageLocale(params);
  const s = pick(locale, BLOG_STRINGS);
  const post = await getPublishedPostBySlug(params.slug);
  if (!post) {
    // Renamed in the CMS? Follow the recorded SEO redirect, but only
    // when the target is a live public post. SEO wave 2: the redirect
    // keeps this page's locale prefix.
    const target = await cmsStore.resolveRedirect(params.slug).catch(() => null);
    if (target && target !== params.slug) {
      const targetPost = await getPublishedPostBySlug(target);
      if (targetPost) redirect(localePath(locale, `/blog/${target}`));
    }
    notFound();
  }

  const related = await getRelatedPosts(post);

  // SEO wave (2026-12-06): BlogPosting structured data — author is
  // the STORE (posts carry no byline), datePublished is the post's
  // display date. CmsPost has no cover image, so none is emitted.
  // SEO wave 2: headline + URL follow the URL locale (prefixed
  // canonical) and the builder marks inLanguage.
  const seo = await getStoreSeoDefaults(locale);
  const blogPostingJsonLd = {
    "@context": "https://schema.org",
    ...buildBlogPostingJsonLd({
      headline: post.seoTitle ?? postTitle(locale, post),
      description: post.seoDescription ?? post.excerpt,
      datePublished: post.publishedDate,
      authorName: seo.storeName || "Store",
      url: `${siteBaseUrl()}${localePath(locale, `/blog/${post.slug}`)}`,
      locale,
    }),
  };

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(blogPostingJsonLd) }}
      />
      <Link
        href={localePath(locale, "/blog")}
        className="focus-ring inline-flex min-h-[44px] items-center rounded-lg text-sm font-semibold text-brand-700 underline-offset-2 transition hover:underline"
      >
        ← {s.backToAll}
      </Link>

      <article className="mt-5 rounded-3xl border border-border bg-card p-6 shadow-card sm:p-8">
        {post.category ? (
          <Link
            href={localePath(locale, `/blog?category=${encodeURIComponent(post.category)}`)}
            className="w-fit rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700 transition hover:bg-brand-100"
          >
            {post.category}
          </Link>
        ) : null}
        <h1 className="mt-3 font-display text-2xl font-extrabold leading-snug text-text-main sm:text-3xl">
          {postTitle(locale, post)}
        </h1>
        <p className="mt-2 text-xs text-text-muted">
          {s.publishedLabel}
          {formatBlogDate(post.publishedDate, locale)}
          {post.readingTimeMinutes > 0 ? (
            <>
              {" "}
              ·{" "}
              {interpolate(s.readMinutes, {
                n: post.readingTimeMinutes.toLocaleString(intlLocale(locale)),
              })}
            </>
          ) : null}
        </p>
        <div className="mt-6 border-t border-border pt-6">
          <BlogBody bnHtml={post.bodyBnHtml} enHtml={post.bodyEnHtml} />
        </div>
        {post.tags.length > 0 ? (
          <div className="mt-8 flex flex-wrap gap-2 border-t border-border pt-5">
            {post.tags.map((tag) => (
              <span key={tag} className="rounded-full bg-surface-2 px-3 py-1 text-xs font-medium text-text-muted">
                #{tag}
              </span>
            ))}
          </div>
        ) : null}
      </article>

      {related.length > 0 ? (
        <section className="mt-10">
          <h2 className="font-display text-xl font-bold text-text-main">
            {s.readMoreHeading}
          </h2>
          <div className="mt-4 grid gap-5 sm:grid-cols-3">
            {related.map((rel) => (
              <article
                key={rel.slug}
                className="flex flex-col rounded-3xl border border-border bg-card p-5 shadow-card transition duration-200 hover:border-brand-300 hover:shadow-lift"
              >
                {rel.category ? (
                  <span className="w-fit rounded-full bg-brand-50 px-2.5 py-0.5 text-[11px] font-semibold text-brand-700">
                    {rel.category}
                  </span>
                ) : null}
                <h3 className="mt-2 font-display text-base font-bold leading-snug text-text-main">
                  <Link
                    href={localePath(locale, `/blog/${rel.slug}`)}
                    className="transition hover:text-brand-700"
                  >
                    {postTitle(locale, rel)}
                  </Link>
                </h3>
                <p className="mt-1 text-xs text-text-muted">
                  {formatBlogDate(rel.publishedDate, locale)}
                </p>
                <p className="mt-2 line-clamp-3 text-sm leading-6 text-text-muted">{rel.excerpt}</p>
              </article>
            ))}
          </div>
        </section>
      ) : null}
    </main>
  );
}
