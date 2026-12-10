import { PageHeader } from "@/components/ui/page-header";
import { DataTable } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { getRequestLocale } from "@/i18n/server";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { interpolate, pick } from "@/i18n/locale";
import { formatDisplayDateTime } from "@/lib/format-date";
import { QUEUES_STRINGS } from "./strings";
import {
  buildQueueCatalogue,
  getWorkerStatus,
  type WorkerStatusReason,
} from "../../api/v1/admin/queues/catalogue";

// Queue Monitor admin — Agent 55; live status in the doc-36 A3 wave.
// The catalogue (names, retry policies, concurrency, handlers) is
// derived live from src/jobs/queues.ts + src/jobs/workers.ts via the
// same builder the GET /api/v1/admin/queues route uses. The worker
// card + the per-queue count columns + the recent-jobs table come
// from the SAME live BullMQ probe the route uses (getWorkerStatus —
// memoized ~12s): real counts read from Redis, and an honest
// unknown/not-running verdict when Redis or the worker is absent.
// No number is shown that was not just read from Redis.

export default async function QueuesPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("settings.view");
  if (!gate.allowed) {
    return (
      <main className="min-w-0">
        <NoPermissionPanel permission="settings.view" locale={locale} />
      </main>
    );
  }
  const s = pick(locale, QUEUES_STRINGS);
  const worker = await getWorkerStatus();
  const queues = buildQueueCatalogue();

  const countsByQueue = new Map((worker.liveCounts ?? []).map((c) => [c.queue, c]));
  const hasLiveCounts = worker.liveCounts !== null;

  const daemonBadge =
    worker.daemon === "running"
      ? { tone: "success" as const, label: s.badgeRunning }
      : worker.daemon === "not_running"
        ? { tone: "danger" as const, label: s.badgeNotRunning }
        : { tone: "warning" as const, label: s.badgeUnknown };

  const bodyByReason: Record<WorkerStatusReason, string> = {
    workers_connected: s.bodyRunning,
    no_worker_connected: s.bodyNotRunning,
    redis_not_configured: s.bodyUnknownNotConfigured,
    redis_unreachable: s.bodyUnknownUnreachable,
    worker_presence_unavailable: s.bodyUnknownPresence,
    live_counts_unavailable: s.bodyUnknownCounts,
    active_jobs_without_visible_worker: s.bodyActiveNoWorker,
  };

  const queueRows = queues.map((q) => {
    const live = countsByQueue.get(q.queue);
    return {
      queue: <span className="font-mono text-[13px]">{q.queue}</span>,
      purpose: <span>{locale === "bn" ? q.purposeBn : q.purposeEn}</span>,
      retry: interpolate(s.retryTemplate, { attempts: q.attempts, backoff: q.backoffSeconds }),
      concurrency: String(q.concurrency),
      handler: <span className="font-mono text-[13px]">{q.handlerName}</span>,
      ...(hasLiveCounts
        ? {
            waiting: String(live?.waiting ?? 0),
            active: String(live?.active ?? 0),
            delayed: String(live?.delayed ?? 0),
            failed: String(live?.failed ?? 0),
            completed: String(live?.completed ?? 0),
            workers: String(live?.workers ?? 0),
          }
        : {}),
    };
  });

  const queueColumns = [
    { key: "queue", header: s.colQueue },
    { key: "purpose", header: s.colPurpose },
    { key: "retry", header: s.colRetry },
    { key: "concurrency", header: s.colConcurrency, align: "numeric" as const },
    { key: "handler", header: s.colHandler },
    ...(hasLiveCounts
      ? [
          { key: "waiting", header: s.colWaiting, align: "numeric" as const },
          { key: "active", header: s.colActive, align: "numeric" as const },
          { key: "delayed", header: s.colDelayed, align: "numeric" as const },
          { key: "failed", header: s.colFailed, align: "numeric" as const },
          { key: "completed", header: s.colCompleted, align: "numeric" as const },
          { key: "workers", header: s.colWorkers, align: "numeric" as const },
        ]
      : []),
  ];

  const recentRows = (worker.recentJobs ?? []).map((job) => ({
    queue: <span className="font-mono text-[13px]">{job.queue}</span>,
    job: (
      <span className="font-mono text-[13px]">
        {job.id}
        <span className="text-text-muted"> · {job.name}</span>
      </span>
    ),
    status: (
      <Badge tone={job.status === "completed" ? "success" : "danger"}>
        {job.status === "completed" ? s.statusCompleted : s.statusFailed}
      </Badge>
    ),
    finished: job.finishedAt ? formatDisplayDateTime(job.finishedAt, locale, { variant: "medium-medium" }) : "—",
  }));

  return (
    <main>
      <PageHeader title={s.title} description={s.description} breadcrumb={s.breadcrumb} />

      {/* Worker status — the daemon verdict from the live probe. */}
      <Card className="mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-base font-semibold">{s.workerStatus}</h2>
          <Badge tone={daemonBadge.tone}>{daemonBadge.label}</Badge>
          <Badge tone="neutral">{`reason: ${worker.reason}`}</Badge>
        </div>
        <p className="mt-3 text-sm text-text-muted">{bodyByReason[worker.reason]}</p>
        <p className="mt-2 text-sm text-text-muted">
          {worker.redisConnected ? s.metaRedisConnected : s.metaRedisDown}
          {" · "}
          {worker.workerCount !== null
            ? interpolate(s.metaWorkers, { count: worker.workerCount })
            : s.metaWorkersUnknown}
          {" · "}
          {interpolate(s.metaCheckedAt, { time: formatDisplayDateTime(worker.checkedAt, locale, { variant: "medium-medium" }) })}
        </p>
      </Card>

      {/* Queue catalogue + live counts (counts only when really read). */}
      <DataTable
        caption={interpolate(hasLiveCounts ? s.captionLive : s.caption, { count: queues.length })}
        columns={queueColumns}
        rows={queueRows}
      />
      {!hasLiveCounts ? (
        <p className="mt-2 text-sm text-text-muted">{s.countsUnavailableNote}</p>
      ) : null}

      {/* Payload safety — the rule written in queues.ts itself. */}
      <Card className="mt-6">
        <h2 className="text-base font-semibold">{s.payloadTitle}</h2>
        <p className="mt-2 text-sm text-text-muted">
          {s.payloadBody1}
          <span className="font-mono text-[13px]"> src/jobs/queues.ts</span>
          {s.payloadBody2}
          <span className="font-mono text-[13px]">src/jobs/handlers.ts</span>
          {s.payloadBody3}
        </p>
      </Card>

      {/* Recent jobs — live when readable, honest empty states else. */}
      <div className="mt-6">
        {worker.recentJobs === null ? (
          <EmptyState title={s.recentTitle} description={s.recentDescUnavailable} />
        ) : worker.recentJobs.length === 0 ? (
          <EmptyState title={s.recentTitle} description={s.recentDescEmpty} />
        ) : (
          <DataTable
            caption={s.recentTitle}
            columns={[
              { key: "queue", header: s.colQueue },
              { key: "job", header: s.colJobId },
              { key: "status", header: s.colJobStatus },
              { key: "finished", header: s.colFinished },
            ]}
            rows={recentRows}
          />
        )}
      </div>
    </main>
  );
}
