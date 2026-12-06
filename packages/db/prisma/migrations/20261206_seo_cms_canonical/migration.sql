-- SEO wave (2026-12-06): persist the CMS seo.canonical input.
-- src/reports/cms.ts has accepted seo.canonical for pages + posts
-- since the CMS shipped, but the schema had no column for it, so the
-- value was dropped on write. canonicalUrl (nullable) on CmsPage +
-- CmsPost closes that gap; the blog post page and the public CMS
-- pages route render it as alternates.canonical when set.
-- Generated with `prisma migrate diff` between the pre-edit and
-- edited schemas (same method as the 2026-12-06 perf migrations;
-- no live DB on this VM to run `migrate dev` against).

-- AlterTable
ALTER TABLE "CmsPage" ADD COLUMN     "canonicalUrl" TEXT;

-- AlterTable
ALTER TABLE "CmsPost" ADD COLUMN     "canonicalUrl" TEXT;
