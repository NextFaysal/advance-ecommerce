/**
 * /blog — storefront blog index (ADV-17, doc 22). Public posts only:
 * the read path in src/cms/blog.ts shows a post iff the CMS row is
 * PUBLISHED and not soft-deleted. With zero published posts the page
 * renders its honest "coming soon" state — no placeholder posts, ever.
 *
 * Wave 52 (ISR conversion): this index used to render per-request
 * because category filtering + pagination ran through searchParams
 * on the server. The page itself carries no per-visitor state, so it
 * is now an ISR shell: the server fetches every published post
 * summary once (capped at BLOG_INDEX_FETCH_LIMIT, the same 500 cap
 * the PDP uses for generateStaticParams) plus the category counts,
 * and the client BlogBrowser applies the ?category= / ?page= URL
 * contract over that payload — the URLs, the 9-per-page slicing and
 * the page clamping behave exactly as the server version did.
 * Trade-off, stated plainly: a store blog with more than 500
 * published posts would need the cap raised (or a public posts API)
 * for the oldest posts to appear in this index; their /blog/[slug]
 * pages are unaffected.
 */
import type { Metadata } from "next";
import { Suspense } from "react";
import { listBlogCategories, listPublishedPosts } from "@/cms/blog";
import { FALLBACK_LOCALE, normalizeLocale, type Locale } from "@/i18n/locale";
import { localeAlternates } from "@/seo/alternates";
import { BlogBrowser } from "./BlogBrowser";

export const revalidate = 300;
// Speed fix (2026-10-29): pin force-static next to the wave-52
// revalidate. revalidate alone did not keep this route static in
// production (RSC prefetches rendering per request, ~4.5s) — the
// same silent auto-mode opt-out the homepage and PDP suffered,
// fixed there with this exact pin. The shell's content is
// identical; BlogBrowser still applies the URL contract client-side.
export const dynamic = "force-static";

/** How many published summaries the shell ships to the client
 *  browser for in-page filtering/pagination. Mirrors the PDP's
 *  generateStaticParams cap (500). */
const BLOG_INDEX_FETCH_LIMIT = 500;

/** The URL locale of this segment (the [locale] layout already
 *  404s unknown segments; the fallback only guards generateMetadata,
 *  which can run outside the layout's validation). */
function pageLocale(params: { locale: string }): Locale {
  return normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
}

// SEO wave 2: the index metadata follows the URL locale (the static
// export it replaces was Bangla-only with the platform name baked
// in). The root layout's title template adds the store name.
export async function generateMetadata({
  params,
}: {
  params: { locale: string };
}): Promise<Metadata> {
  const locale = pageLocale(params);
  const title = locale === "en" ? "Blog" : "ব্লগ";
  const description =
    locale === "en"
      ? "Shopping tips, product guides and our stories — all in one place."
      : "কেনাকাটার টিপস, পণ্যের গাইড আর আমাদের গল্প — সব এক জায়গায়।";
  return {
    title,
    description,
    alternates: localeAlternates(locale, "/blog"),
    openGraph: {
      title,
      description,
      type: "website",
    },
  };
}

export default async function BlogIndexPage({ params }: { params: { locale: string } }) {
  const locale = pageLocale(params);
  const [{ posts }, categories] = await Promise.all([
    listPublishedPosts({ page: 1, pageSize: BLOG_INDEX_FETCH_LIMIT }),
    listBlogCategories(),
  ]);

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-10">
      <header>
        <h1 className="font-display text-3xl font-extrabold text-text-main">
          {locale === "en" ? "Blog" : "ব্লগ"}
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-7 text-text-muted">
          {locale === "en"
            ? "Shopping tips, product guides, offer news and our stories — all here."
            : "কেনাকাটার টিপস, পণ্যের গাইড, অফারের খবর আর আমাদের গল্প — সব এখানে।"}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-text-muted">
          <a
            href="/blog/feed.xml"
            className="focus-ring inline-flex min-h-[44px] items-center rounded-lg font-medium text-brand-700 underline-offset-2 hover:underline"
          >
            {locale === "en" ? "RSS feed" : "RSS ফিড"}
          </a>
        </div>
      </header>

      <Suspense fallback={null}>
        <BlogBrowser posts={posts} categories={categories} />
      </Suspense>
    </main>
  );
}
