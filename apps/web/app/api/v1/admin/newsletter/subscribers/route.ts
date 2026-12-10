import { NextResponse } from "next/server";
import { guardError, requireAdmin } from "@/reports/guard";
import { listNewsletterSubscribers } from "@/newsletter/store-db";
import { NewsletterStoreUnavailableError } from "@/newsletter/store";

// Newsletter subscribers — admin read (wave 7). RBAC (Wave B fix):
// marketing.campaign — the marketing LIST permission family the
// sibling marketing list endpoints use (campaigns GET, broadcasts
// GET; the broadcast audience IS this subscriber list). The previous
// gate, marketing.coupon, was the wrong family: a coupon-only staffer
// could read every subscriber email while a campaign staffer could
// not. No marketing.view / marketing.newsletter key exists in
// src/lib/rbac.ts, so marketing.campaign is the correct view-level
// gate; Owner/Developer hold it via the full catalogue.
// Persistence: Prisma DB via src/newsletter/store-db.ts
// (NewsletterSubscriber table). Until this endpoint existed the
// subscribers persisted by the public form were invisible to staff.
// Read-only: no unsubscribe/delete action here — the public
// unsubscribe flow owns status changes.
export async function GET(req: Request) {
  const guard = await requireAdmin("marketing.campaign");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  const url = new URL(req.url);
  const rawTake = Number(url.searchParams.get("take") ?? "50");
  const take = Number.isFinite(rawTake) ? Math.min(200, Math.max(1, Math.trunc(rawTake))) : 50;

  try {
    const { subscribers, total, subscribedTotal } = await listNewsletterSubscribers(take);
    return NextResponse.json({
      data: {
        subscribers: subscribers.map((s) => ({
          email: s.email,
          source: s.source,
          status: s.status,
          createdAt: s.createdAt,
        })),
        total,
        subscribedTotal,
      },
      meta: { persistence: "database" },
    });
  } catch (e) {
    if (e instanceof NewsletterStoreUnavailableError) {
      return NextResponse.json(
        {
          error: { code: "NEWSLETTER_NOT_READY", message: "Newsletter store is not available yet." },
          meta: { persistence: "unavailable", reason: "model-pending" },
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Newsletter database is not available." } },
      { status: 503 },
    );
  }
}
