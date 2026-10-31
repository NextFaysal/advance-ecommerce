/**
 * CMS scheduled auto-publish sweep (audit doc 36, wave 4E) — the
 * worker-side half of CMS scheduling. `processDueCmsPublications(now)`
 * flips every due SCHEDULED CmsPost / CmsPage row to PUBLISHED.
 *
 * A row is due iff status = SCHEDULED, scheduledAt <= now and
 * deletedAt IS NULL. The publish writes:
 *   status      = PUBLISHED
 *   publishedAt = scheduledAt  (the honest public timestamp — the
 *                              moment the post was scheduled to go
 *                              live, which is what the blog displays)
 *   scheduledAt = NULL         (schedule consumed)
 *
 * IDEMPOTENCY: the flip is a conditional updateMany whose where
 * clause re-checks the full due predicate per row (id + SCHEDULED +
 * scheduledAt <= now + not deleted), so a delayed, repeated or
 * overlapping sweep can never publish a row twice or resurrect a
 * row staff unpublished / rescheduled / deleted in the meantime —
 * the second run simply finds nothing due. Rows staff moved out of
 * SCHEDULED have scheduledAt cleared by CmsStore, so they are never
 * due either.
 *
 * HONEST STATE: this function runs ONLY in the worker process (the
 * worker entrypoint enqueues a repeatable sweep every 5 minutes on
 * the cms-scheduled-publish queue; handlers + worker-deps wire it
 * to this function). Nothing in the web process calls it — with no
 * worker running, scheduled rows wait, they are not lost.
 *
 * The result reports the REAL published counts (the updateMany
 * counts), split posts / pages, so the worker log never claims a
 * publish that did not happen.
 */
import { prisma } from "@advance-ecommerce/db";

export interface CmsPublishSweepResult {
  /** CmsPost rows flipped to PUBLISHED by this sweep. */
  posts: number;
  /** CmsPage rows flipped to PUBLISHED by this sweep. */
  pages: number;
  /** posts + pages. */
  published: number;
}

interface DueRow {
  id: string;
  scheduledAt: Date | null;
}

/**
 * Flip every due row of one model. The find and the per-row
 * conditional update are deliberately separate: publishedAt must
 * copy each row's OWN scheduledAt, which updateMany cannot express
 * (it writes one literal value for all rows), and the conditional
 * where keeps each flip race-safe.
 */
async function publishDueRows(
  findDue: (now: Date) => Promise<DueRow[]>,
  flipOne: (row: DueRow, now: Date) => Promise<{ count: number }>,
  now: Date,
): Promise<number> {
  const due = await findDue(now);
  let published = 0;
  for (const row of due) {
    const res = await flipOne(row, now);
    published += res.count;
  }
  return published;
}

export async function processDueCmsPublications(
  now: Date = new Date(),
): Promise<CmsPublishSweepResult> {
  const posts = await publishDueRows(
    (at) =>
      prisma.cmsPost.findMany({
        where: { status: "SCHEDULED", scheduledAt: { lte: at }, deletedAt: null },
        select: { id: true, scheduledAt: true },
      }),
    (row, at) =>
      prisma.cmsPost.updateMany({
        where: {
          id: row.id,
          status: "SCHEDULED",
          scheduledAt: { lte: at },
          deletedAt: null,
        },
        data: {
          status: "PUBLISHED",
          publishedAt: row.scheduledAt ?? at,
          scheduledAt: null,
        },
      }),
    now,
  );
  const pages = await publishDueRows(
    (at) =>
      prisma.cmsPage.findMany({
        where: { status: "SCHEDULED", scheduledAt: { lte: at }, deletedAt: null },
        select: { id: true, scheduledAt: true },
      }),
    (row, at) =>
      prisma.cmsPage.updateMany({
        where: {
          id: row.id,
          status: "SCHEDULED",
          scheduledAt: { lte: at },
          deletedAt: null,
        },
        data: {
          status: "PUBLISHED",
          publishedAt: row.scheduledAt ?? at,
          scheduledAt: null,
        },
      }),
    now,
  );
  return { posts, pages, published: posts + pages };
}
