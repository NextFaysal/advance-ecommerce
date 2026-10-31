/**
 * Smoke test — CMS scheduled auto-publish (wave 4E, 2026-10-31).
 *
 * Against the LOCAL database only (DATABASE_URL from the env):
 *   1. Creates three rows through the real CmsStore: a SCHEDULED
 *      post whose time is in the past, a SCHEDULED post whose time
 *      is in the future, and a SCHEDULED page whose time is past.
 *      Asserts the store PERSISTS scheduledAt (the pre-4E bug was
 *      that create/update silently dropped it).
 *   2. Runs the real sweep (processDueCmsPublications) once and
 *      asserts: past post + past page -> PUBLISHED with
 *      publishedAt == their scheduledAt and scheduledAt cleared;
 *      future post untouched.
 *   3. Runs the sweep again and asserts it publishes 0 (idempotent).
 *   4. Hard-deletes the smoke rows.
 *
 * Run (from apps/web):
 *   DATABASE_URL=… ./node_modules/.bin/tsx scripts/smoke-cms-scheduled-publish.ts
 * Exits non-zero on any failed assertion.
 */
import { prisma } from "@advance-ecommerce/db";
import { CmsStore } from "../src/reports/cms";
import { processDueCmsPublications } from "../src/cms/scheduled-publish";

const SLUGS = ["smoke-cms-sched-past", "smoke-cms-sched-future", "smoke-cms-sched-page"];

function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}`);
  console.log(`  ✓ ${label}`);
}

async function main(): Promise<void> {
  // Clean any leftovers from a previous aborted run.
  await prisma.cmsPost.deleteMany({ where: { slug: { in: SLUGS } } });
  await prisma.cmsPage.deleteMany({ where: { slug: { in: SLUGS } } });

  const store = new CmsStore();
  const now = new Date();
  const past = new Date(now.getTime() - 60 * 60 * 1000);
  const future = new Date(now.getTime() + 60 * 60 * 1000);
  const base = {
    titleBn: "স্মোক টেস্ট",
    titleEn: "Smoke test",
    bodyBn: "smoke",
    bodyEn: "smoke",
    status: "scheduled" as const,
    category: undefined,
    tags: [] as string[],
    seo: { title: "", description: "" },
  };

  console.log("[smoke] creating rows via CmsStore…");
  const pastPost = await store.create({ ...base, kind: "post", slug: SLUGS[0], scheduledAt: past.toISOString() });
  const futurePost = await store.create({ ...base, kind: "post", slug: SLUGS[1], scheduledAt: future.toISOString() });
  const pastPage = await store.create({ ...base, kind: "page", slug: SLUGS[2], scheduledAt: past.toISOString() });

  console.log("[smoke] store persistence assertions:");
  assert(pastPost.scheduledAt === past.toISOString(), "past post scheduledAt persisted + read back");
  assert(futurePost.scheduledAt === future.toISOString(), "future post scheduledAt persisted + read back");
  assert(pastPage.scheduledAt === past.toISOString(), "past page scheduledAt persisted + read back");

  console.log("[smoke] running sweep #1…");
  const out1 = await processDueCmsPublications(new Date());
  console.log(`  sweep result: posts=${out1.posts} pages=${out1.pages} published=${out1.published}`);
  assert(out1.posts === 1 && out1.pages === 1 && out1.published === 2, "sweep published exactly the 2 due rows");

  const afterPast = await prisma.cmsPost.findUnique({ where: { slug: SLUGS[0] } });
  const afterFuture = await prisma.cmsPost.findUnique({ where: { slug: SLUGS[1] } });
  const afterPage = await prisma.cmsPage.findUnique({ where: { slug: SLUGS[2] } });

  console.log("[smoke] post-sweep assertions:");
  assert(afterPast?.status === "PUBLISHED", "past post is PUBLISHED");
  assert(afterPast?.publishedAt?.getTime() === past.getTime(), "past post publishedAt == its scheduledAt");
  assert(afterPast?.scheduledAt === null, "past post scheduledAt cleared");
  assert(afterPage?.status === "PUBLISHED", "past page is PUBLISHED");
  assert(afterPage?.publishedAt?.getTime() === past.getTime(), "past page publishedAt == its scheduledAt");
  assert(afterFuture?.status === "SCHEDULED", "future post still SCHEDULED");
  assert(afterFuture?.scheduledAt?.getTime() === future.getTime(), "future post scheduledAt intact");
  assert(afterFuture?.publishedAt === null, "future post publishedAt still null");

  console.log("[smoke] running sweep #2 (idempotency)…");
  const out2 = await processDueCmsPublications(new Date());
  console.log(`  sweep result: posts=${out2.posts} pages=${out2.pages} published=${out2.published}`);
  assert(out2.published === 0, "second sweep published 0 rows");

  console.log("[smoke] cleaning up…");
  await prisma.cmsPost.deleteMany({ where: { slug: { in: SLUGS } } });
  await prisma.cmsPage.deleteMany({ where: { slug: { in: SLUGS } } });
  const leftPosts = await prisma.cmsPost.count({ where: { slug: { in: SLUGS } } });
  const leftPages = await prisma.cmsPage.count({ where: { slug: { in: SLUGS } } });
  assert(leftPosts === 0 && leftPages === 0, "smoke rows removed");

  console.log("[smoke] ✅ ALL ASSERTIONS PASSED");
}

main()
  .then(async () => {
    await prisma.$disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error("[smoke] ❌ FAILED:", err instanceof Error ? err.message : err);
    // Best-effort cleanup even on failure.
    try {
      await prisma.cmsPost.deleteMany({ where: { slug: { in: SLUGS } } });
      await prisma.cmsPage.deleteMany({ where: { slug: { in: SLUGS } } });
    } catch { /* ignore */ }
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
