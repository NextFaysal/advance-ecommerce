/**
 * /pages/[slug] — one public CMS page (SEO wave, 2026-12-06).
 * Mirrors the blog post route: only a PUBLISHED, non-deleted CmsPage
 * resolves; drafts/scheduled/deleted slugs 404 exactly like missing
 * ones. A renamed slug follows the SeoRedirect row the CMS writes on
 * rename → redirect to the new slug when the target page is itself
 * public. Metadata comes from the page's seoTitle/seoDescription,
 * and a merchant-set seo.canonical (canonicalUrl) wins over the
 * self-referencing canonical. Bodies render bn/en exactly like the
 * blog (server-rendered HTML + the same language toggle component).
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cmsStore } from "@/reports/cms";
import { renderDescriptionHtml } from "@/catalog/description";
import { FALLBACK_LOCALE, localePath, normalizeLocale, type Locale } from "@/i18n/locale";
import { localeAlternates } from "@/seo/alternates";
import { BlogBody } from "../../blog/[slug]/BlogBody";
import { legalPageByCmsSlug } from "@/legal/pages";

/** The URL locale of this segment (the [locale] layout already
 *  404s unknown segments; the fallback only guards generateMetadata,
 *  which can run outside the layout's validation). */
function pageLocale(params: { locale: string }): Locale {
  return normalizeLocale(params.locale) ?? FALLBACK_LOCALE;
}

export const revalidate = 300;
export const dynamic = "force-static";

export async function generateStaticParams(): Promise<Array<{ slug: string }>> {
  try {
    const { prisma } = await import("@advance-ecommerce/db");
    const rows = await prisma.cmsPage.findMany({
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
  const page = await cmsStore.getPublishedPageBySlug(params.slug).catch(() => undefined);
  if (!page) return { title: "পেজটি পাওয়া যায়নি" };
  const locale = pageLocale(params);
  const title = page.seo.title || (locale === "en" ? page.titleEn || page.titleBn : page.titleBn);
  const description = page.seo.description || undefined;
  return {
    title,
    ...(description ? { description } : {}),
    // A merchant-set canonical wins and suppresses the hreflang
    // cluster; otherwise the page self-canonicals to its prefixed
    // URL with the full cluster (SEO wave 2).
    alternates: page.seo.canonical
      ? { canonical: page.seo.canonical }
      : localeAlternates(locale, `/pages/${params.slug}`),
    openGraph: {
      title,
      ...(description ? { description } : {}),
      type: "website",
    },
    twitter: { card: "summary", title, ...(description ? { description } : {}) },
  };
}

export default async function CmsPagePublicPage({
  params,
}: {
  params: { locale: string; slug: string };
}) {
  const locale = pageLocale(params);
  // Reserved legal slugs render on their own routes (/privacy, …),
  // never as a duplicate generic CMS page.
  const legal = legalPageByCmsSlug(params.slug);
  if (legal) redirect(localePath(locale, legal.route));
  const page = await cmsStore.getPublishedPageBySlug(params.slug).catch(() => undefined);
  if (!page) {
    // Renamed in the CMS? Follow the recorded SEO redirect, but only
    // when the target is a live public page (blog pattern). SEO
    // wave 2: the redirect keeps this page's locale prefix.
    const target = await cmsStore.resolveRedirect(params.slug).catch(() => null);
    if (target && target !== params.slug) {
      const targetPage = await cmsStore.getPublishedPageBySlug(target).catch(() => undefined);
      if (targetPage) redirect(localePath(locale, `/pages/${target}`));
    }
    notFound();
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10">
      <Link
        href={localePath(locale, "/")}
        className="focus-ring inline-flex min-h-[44px] items-center rounded-lg text-sm font-semibold text-brand-700 underline-offset-2 transition hover:underline"
      >
        ← {locale === "en" ? "Home" : "হোম"}
      </Link>

      <article className="mt-5 rounded-3xl border border-border bg-card p-6 shadow-card sm:p-8">
        <h1 className="font-display text-2xl font-extrabold leading-snug text-text-main sm:text-3xl">
          {locale === "en" ? page.titleEn || page.titleBn : page.titleBn}
        </h1>
        <div className="mt-6 border-t border-border pt-6">
          <BlogBody
            bnHtml={renderDescriptionHtml(page.bodyBn ?? "")}
            enHtml={page.bodyEn ? renderDescriptionHtml(page.bodyEn) : null}
          />
        </div>
      </article>
    </main>
  );
}
