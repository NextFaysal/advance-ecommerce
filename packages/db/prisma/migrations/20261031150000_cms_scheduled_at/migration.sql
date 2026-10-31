-- CMS scheduled auto-publish (audit doc 36, wave 4E, 2026-10-31):
-- CmsPost / CmsPage gain a real scheduledAt column.
--
-- Until now SCHEDULED was a label only: pageInputSchema in
-- src/reports/cms.ts ACCEPTED a scheduledAt from the admin API, but
-- the schema had no column for it, so CmsStore silently dropped it
-- (reads returned null) and nothing ever auto-published — a
-- "scheduled" post stayed invisible forever unless staff published
-- it by hand.
--
-- The chain now:
--   staff sets status SCHEDULED + scheduledAt (admin API / content
--     page schedule control)
--   -> CmsStore persists scheduledAt while the row is SCHEDULED and
--      clears it when the row leaves SCHEDULED (published manually
--      or moved back to draft — same lifecycle as publishedAt)
--   -> the worker's repeatable cms-scheduled-publish sweep
--      (src/cms/scheduled-publish.ts processDueCmsPublications)
--      flips due rows to PUBLISHED with publishedAt = scheduledAt
--      (the honest public timestamp) and scheduledAt = NULL.
--
-- Existing rows keep NULL — no data migration: a SCHEDULED row
-- without a scheduledAt is simply never due, exactly as before, and
-- staff can give it a time by editing it.
-- Hand-written in the house style (parent integrates/migrates serially).

-- AlterTable
ALTER TABLE "CmsPage" ADD COLUMN "scheduledAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "CmsPost" ADD COLUMN "scheduledAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "CmsPage_status_scheduledAt_idx" ON "CmsPage"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "CmsPost_status_scheduledAt_idx" ON "CmsPost"("status", "scheduledAt");
