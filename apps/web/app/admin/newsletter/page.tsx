import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { DataTable } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { listNewsletterSubscribers } from "@/newsletter/store-db";
import { formatDisplayDateTime } from "@/lib/format-date";
import { getRequestLocale } from "@/i18n/server";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { pick } from "@/i18n/locale";
import { NEWSLETTER_STRINGS } from "./strings";

// Newsletter subscribers — admin list (wave 7). The public subscribe
// form has persisted NewsletterSubscriber rows since wave 3a, but no
// admin surface could see them; this page (and GET
// /api/v1/admin/newsletter/subscribers) closes that gap. Data is REAL
// — the Prisma store via src/newsletter/store-db.ts. The list is
// capped at the newest 200 rows; the stat totals are true DB counts,
// not page counts. A failed read renders an error card, never
// invented rows. Guarded by marketing.coupon in the API/nav layer.
export const dynamic = "force-dynamic";

export default async function AdminNewsletterPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("marketing.coupon");
  if (!gate.allowed) {
    return (
      <main className="min-w-0">
        <NoPermissionPanel permission="marketing.coupon" locale={locale} />
      </main>
    );
  }
  const s = pick(locale, NEWSLETTER_STRINGS);

  let list: Awaited<ReturnType<typeof listNewsletterSubscribers>> | null = null;
  try {
    list = await listNewsletterSubscribers(200);
  } catch {
    list = null;
  }

  return (
    <main>
      <PageHeader title={s.title} description={s.description} breadcrumb={locale === "bn" ? "অ্যাডমিন / মার্কেটিং" : "Admin / Marketing"} />
      {list === null ? (
        <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-small leading-relaxed text-danger">
          {s.errorText}
        </p>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-3">
            <StatCard label={s.statTotal} value={String(list.total)} delta={s.statTotalDelta} icon="✉️" />
            <StatCard label={s.statActive} value={String(list.subscribedTotal)} delta={s.statActiveDelta} icon="✅" />
            <StatCard
              label={s.statUnsubscribed}
              value={String(list.total - list.subscribedTotal)}
              delta={s.statUnsubscribedDelta}
              icon="↩️"
            />
          </div>
          {list.total === 0 ? (
            <p className="text-sm text-text-muted">{s.emptyText}</p>
          ) : (
            <DataTable
              caption={s.caption}
              columns={[
                { key: "email", header: s.colEmail },
                { key: "source", header: s.colSource },
                { key: "status", header: s.colStatus },
                { key: "createdAt", header: s.colCreatedAt },
                { key: "unsubscribedAt", header: s.colUnsubscribedAt },
              ]}
              rows={list.subscribers.map((sub) => ({
                email: <span className="font-medium">{sub.email}</span>,
                source: sub.source,
                status:
                  sub.status === "subscribed" ? (
                    <Badge tone="success">{s.badgeSubscribed}</Badge>
                  ) : (
                    <Badge tone="neutral">{s.badgeUnsubscribed}</Badge>
                  ),
                createdAt: formatDisplayDateTime(sub.createdAt, locale),
                unsubscribedAt: formatDisplayDateTime(sub.unsubscribedAt, locale),
              }))}
            />
          )}
        </>
      )}
    </main>
  );
}
