import { QUEUE_NAMES, type QueueName } from "@/jobs/queues";
import { workerManifest } from "@/jobs/workers";

// Queue monitor catalogue — Agent 55; live status added in the
// doc-36 A3 wave (the hardcoded "not installed / not running"
// status this file used to return was removed entirely —
// bullmq/ioredis ARE installed and the worker entrypoint exists).
//
// TRUTHFUL BY CONSTRUCTION: every policy number here (attempts,
// backoff, concurrency) is read live from workerManifest() in
// src/jobs/workers.ts, which derives it from RETRY_POLICY_BY_QUEUE /
// CONCURRENCY_BY_QUEUE over QUEUE_NAMES in src/jobs/queues.ts.
// Nothing is hardcoded twice. LIVE job counts + worker presence come
// from getWorkerStatus() below: a real BullMQ probe over a dedicated
// Redis connection (REDIS_URL, server env only). When Redis cannot
// be reached, liveCounts is null and the reason says why — counts
// are never invented, and a real 0 is only ever reported after a
// successful read.
//
// The only hand-written part is QUEUE_PRESENTATION (handler names +
// bilingual purposes). KEEP IN SYNC with src/jobs/handlers.ts: the
// handler names are the const names inside createHandlers(), keyed there
// by the same QUEUE_NAMES values. The Record<QueueName, ...> type makes
// a missing queue a compile error, so drift fails the typecheck.

export interface QueuePresentation {
  /** Const name of the handler inside createHandlers() in handlers.ts. */
  handlerName: string;
  purposeBn: string;
  purposeEn: string;
}

const QUEUE_PRESENTATION: Record<QueueName, QueuePresentation> = {
  [QUEUE_NAMES.sms]: {
    handlerName: "sms",
    purposeBn: "SMS পাঠানো — অর্ডার আপডেট ও নোটিফিকেশন",
    purposeEn: "Send SMS via the admin-configured provider (sandbox fallback locally)",
  },
  [QUEUE_NAMES.email]: {
    handlerName: "email",
    purposeBn: "ইমেইল পাঠানো",
    purposeEn: "Send email via the admin-configured provider (sandbox fallback locally)",
  },
  [QUEUE_NAMES.courierSync]: {
    handlerName: "courierSync",
    purposeBn: "কুরিয়ার স্ট্যাটাস সিঙ্ক",
    purposeEn: "Sync shipment status from the courier provider",
  },
  [QUEUE_NAMES.webhook]: {
    handlerName: "webhook",
    purposeBn: "ওয়েবহুক ডেলিভারি",
    purposeEn: "Fan out domain events to webhook subscribers",
  },
  [QUEUE_NAMES.importExport]: {
    handlerName: "importExport",
    purposeBn: "CSV ইমপোর্ট / এক্সপোর্ট",
    purposeEn: "Run product / order / customer CSV imports and exports",
  },
  [QUEUE_NAMES.report]: {
    handlerName: "report",
    purposeBn: "রিপোর্ট তৈরি",
    purposeEn: "Generate report files (sales / product / customer / courier / district / P&L)",
  },
  [QUEUE_NAMES.notificationRetry]: {
    handlerName: "notificationRetry",
    purposeBn: "ব্যর্থ নোটিফিকেশন আবার পাঠানো",
    purposeEn: "Retry a failed notification log entry",
  },
  [QUEUE_NAMES.abandonedCart]: {
    // Honest state (ADV-10): dormant duplicate — this handler returns
    // "skipped" and queues nothing. Real abandoned-cart follow-ups run
    // through the automation-run queue (checkout.abandoned producers +
    // rules execute the SMS/email effects there).
    handlerName: "abandonedCart",
    purposeBn: "ঝুলে থাকা কার্টের ফলো-আপ (নিষ্ক্রিয় — আসল ফলো-আপ অটোমেশন queue দিয়ে চলে)",
    purposeEn: "Abandoned-cart follow-up — dormant; real follow-ups run through the automation queue",
  },
  [QUEUE_NAMES.automation]: {
    handlerName: "automation",
    purposeBn: "অটোমেশন রুল চালানো",
    purposeEn: "Run automation rules for a trigger event",
  },
  [QUEUE_NAMES.subscriptions]: {
    handlerName: "subscriptions",
    purposeBn: "সাবস্ক্রিপশনের নির্ধারিত অর্ডার তৈরি",
    purposeEn: "Generate due subscription orders (sweep; orders are created through the shared order pipeline)",
  },
  [QUEUE_NAMES.orderAutoCancel]: {
    handlerName: "orderAutoCancel",
    purposeBn: "মেয়াদোত্তীর্ণ অবৈতনিক অর্ডার স্বয়ংক্রিয় বাতিল",
    purposeEn: "Auto-cancel stale PENDING + unpaid orders (sweep; opt-in via orders.auto_cancel settings; awaits the worker scheduler)",
  },
  [QUEUE_NAMES.reportSchedules]: {
    handlerName: "reportSchedules",
    purposeBn: "নির্ধারিত রিপোর্ট ডেলিভারি",
    purposeEn: "Deliver due scheduled reports by email (sweep; awaits the worker scheduler; admin run-due route is the manual trigger)",
  },
  [QUEUE_NAMES.webhookSweep]: {
    handlerName: "webhookSweep",
    purposeBn: "আটকে থাকা ওয়েবহুক ডেলিভারি পুনরায় পাঠানো",
    purposeEn: "Re-enqueue stale FAILED webhook deliveries whose retry time has passed (sweep; DEAD rows are never resurrected; awaits the worker scheduler)",
  },
  [QUEUE_NAMES.cmsScheduledPublish]: {
    handlerName: "cmsScheduledPublish",
    purposeBn: "নির্ধারিত CMS পেজ/পোস্ট স্বয়ংক্রিয় প্রকাশ",
    purposeEn: "Auto-publish due scheduled CMS pages/posts (sweep every 5 minutes; publishedAt = the scheduled time)",
  },
  [QUEUE_NAMES.inventoryAutoReorder]: {
    handlerName: "inventoryAutoReorder",
    purposeBn: "নির্ধারিত অটো-রিঅর্ডার — কম স্টকে খসড়া পারচেজ অর্ডার",
    purposeEn: "Scheduled auto-reorder sweep (daily; creates DRAFT purchase orders for variants at/below their reorder point — only when inventory.auto_reorder_enabled is ON and module.inventory_depth is enabled)",
  },
  [QUEUE_NAMES.programmeSweep]: {
    handlerName: "programmeSweep",
    purposeBn: "প্রোগ্রাম সুইপ — পয়েন্ট মেয়াদ শেষ ও সতর্কতা, রেফারেল/অ্যাফিলিয়েট/ভেন্ডর কমিশন পরিপক্বতা (প্রতি ৬ ঘণ্টা)",
    purposeEn: "Programme sweep every 6h: points expiry + 30/7-day expiry warnings, referral / affiliate / vendor commission maturation (bounded, claim-per-row, deduped notices)",
  },
  [QUEUE_NAMES.webPush]: {
    handlerName: "webPush (src/platform/push-lifecycle.ts)",
    purposeBn: "ওয়েব পুশ নোটিফিকেশন — অর্ডার পাঠানো / ডেলিভারি / বাতিল হলে গ্রাহকের ব্রাউজারে পুশ",
    purposeEn: "Web Push order-lifecycle notifications (shipped / delivered / cancelled) via the real VAPID sender; skips honestly when VAPID is unconfigured or the customer has no subscriptions",
  },
  [QUEUE_NAMES.bulkActions]: {
    // createHandlers() in src/jobs/handlers.ts DOES have a bulkActions
    // entry: it runs the job through the injected bulkActionsRunner,
    // which the worker deps wire to processBulkJob in
    // src/jobs/bulk-actions.ts (the admin orders route also runs
    // processBulkJob in-process).
    handlerName: "processBulkJob (src/jobs/bulk-actions.ts)",
    purposeBn: "একসাথে অনেক অর্ডারের কাজ — কনফার্ম / লেবেল / কুরিয়ার বুকিং",
    purposeEn: "Bulk order actions (confirm / print label / book courier / status / tag) with per-order results",
  },
};

export interface QueueCatalogueEntry {
  queue: QueueName;
  handlerName: string;
  purposeBn: string;
  purposeEn: string;
  attempts: number;
  backoffSeconds: number;
  concurrency: number;
}

/** The configured queue catalogue — policies from workers.ts, live. */
export function buildQueueCatalogue(): QueueCatalogueEntry[] {
  return workerManifest().map((row) => {
    const presentation = QUEUE_PRESENTATION[row.queue];
    return {
      queue: row.queue,
      handlerName: presentation.handlerName,
      purposeBn: presentation.purposeBn,
      purposeEn: presentation.purposeEn,
      attempts: row.attempts,
      backoffSeconds: row.backoffSeconds,
      concurrency: row.concurrency,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Worker status — LIVE BullMQ probe (doc 36, item A3)                 */
/*                                                                     */
/* The probe connects to Redis (REDIS_URL, the same env convention   */
/* as src/jobs/bulk-actions.ts and scripts/worker.ts) over ONE       */
/* dedicated ioredis client shared by one BullMQ Queue per queue     */
/* name, and reads:                                                  */
/*   - per-queue job counts via Queue.getJobCounts()                 */
/*     (waiting folds in paused + prioritized, BullMQ's backlog      */
/*     states — see probeQueueCounts),                               */
/*   - worker presence via Queue.getWorkers(): BullMQ v6 names a    */
/*     running Worker's blocking connection                         */
/*     "bull:<base64(queue)>" (or "...:w:<workerName>") in CLIENT    */
/*     LIST, and getWorkers() matches exactly those names. Our own   */
/*     monitor connection is unnamed, so it never counts itself.     */
/*                                                                     */
/* Daemon verdicts are never guessed:                                */
/*   - Redis unreachable / unconfigured -> daemon "unknown"          */
/*     (this process cannot see the queues at all),                  */
/*   - Redis up + >=1 worker connection on any queue -> "running",   */
/*   - Redis up + 0 worker connections + 0 active jobs ->            */
/*     "not_running" (a real observation, not a default),            */
/*   - Redis up + 0 visible workers but active jobs exist ->         */
/*     "unknown" (a worker ran recently or is connected under a      */
/*     name this BullMQ version cannot discover).                    */
/*                                                                     */
/* Results are memoized for STATUS_CACHE_TTL_MS (the session-memo    */
/* pattern in src/lib/auth.ts) and concurrent callers share one      */
/* in-flight probe, so an admin page render never stampedes Redis.   */
/* The probe NEVER throws: every failure lands in the returned       */
/* status with redisConnected:false / liveCounts:null + a reason.    */
/* ------------------------------------------------------------------ */

export interface QueueLiveCounts {
  queue: QueueName;
  /** BullMQ waiting + paused + prioritized (the full backlog that
   *  is not yet delayed or active). */
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
  /** Connected BullMQ worker connections for this queue right now. */
  workers: number;
}

export interface RecentJob {
  queue: QueueName;
  id: string;
  name: string;
  status: "completed" | "failed";
  /** ISO finish time from the job's finishedOn, when BullMQ has one. */
  finishedAt: string | null;
}

export type WorkerDaemonState = "running" | "not_running" | "unknown";

export type WorkerStatusReason =
  | "workers_connected"
  | "no_worker_connected"
  | "active_jobs_without_visible_worker"
  | "worker_presence_unavailable"
  | "live_counts_unavailable"
  | "redis_unreachable"
  | "redis_not_configured";

export interface WorkerStatus {
  daemon: WorkerDaemonState;
  reason: WorkerStatusReason;
  /** True only after a real PING/PONG round-trip in this probe. */
  redisConnected: boolean;
  /** Total connected worker connections across all queues.
   *  Null when presence could not be determined. */
  workerCount: number | null;
  /** Per-queue live counts, or null when they could not be read —
   *  null means UNKNOWN, never zero. */
  liveCounts: QueueLiveCounts[] | null;
  /** Latest finished (completed/failed) jobs across queues, ids +
   *  names only. Null when unreadable; [] when readable but none. */
  recentJobs: RecentJob[] | null;
  /** ISO instant this snapshot was probed (cache hits keep the
   *  original probe time, so the page shows the data's real age). */
  checkedAt: string;
  detail: string;
}

/* ------------------------- structural shapes ---------------------- */
/* bullmq / ioredis are loaded dynamically (the src/jobs/bulk-       */
/* actions.ts pattern) so this catalogue module — also imported by   */
/* the admin page — never pulls worker-only packages into a static   */
/* import graph. The interfaces match exactly the BullMQ v6 surface  */
/* used here. No `any`.                                              */

interface MonitorJobLike {
  id?: string;
  name: string;
  finishedOn?: number;
}

interface MonitorQueueLike {
  getJobCounts(...types: string[]): Promise<Record<string, number>>;
  getWorkers(): Promise<Array<Record<string, string>>>;
  getJobs(
    types: string[],
    start: number,
    end: number,
    asc?: boolean,
  ): Promise<MonitorJobLike[]>;
  close(): Promise<void>;
}

interface MonitorRedisLike {
  ping(): Promise<string>;
  disconnect(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface MonitorBullMqShape {
  Queue: new (name: string, opts: { connection: unknown }) => MonitorQueueLike;
}

interface MonitorRedisConstructorLike {
  new (url: string, options?: Record<string, unknown>): MonitorRedisLike;
}

interface MonitorIoRedisShape {
  default?: MonitorRedisConstructorLike;
  Redis?: MonitorRedisConstructorLike;
}

/* ------------------------- lazy clients --------------------------- */

interface MonitorClients {
  redis: MonitorRedisLike;
  queues: Map<QueueName, MonitorQueueLike>;
  queueFor(name: QueueName): MonitorQueueLike;
}

let monitorPromise: Promise<MonitorClients | null> | null = null;

function getMonitorClients(): Promise<MonitorClients | null> {
  if (monitorPromise === null) {
    monitorPromise = (async () => {
      const url = process.env.REDIS_URL;
      if (url === undefined || url === "") return null;
      const bullmq = (await import("bullmq")) as unknown as MonitorBullMqShape;
      const ioredis = (await import("ioredis")) as unknown as MonitorIoRedisShape;
      const Ctor = ioredis.default ?? ioredis.Redis;
      if (typeof Ctor !== "function") return null;
      const redis = new Ctor(url, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
        // Bounded failure: a dead Redis must fail the probe in
        // seconds, never hang the admin page on offline queueing.
        connectTimeout: 1_500,
        commandTimeout: 2_500,
        retryStrategy: (times: number) =>
          times > 2 ? null : Math.min(times * 200, 800),
      });
      redis.on("error", () => {});
      const queues = new Map<QueueName, MonitorQueueLike>();
      const clients: MonitorClients = {
        redis,
        queues,
        queueFor(name) {
          let queue = queues.get(name);
          if (queue === undefined) {
            // The shared ioredis instance is the connection: BullMQ
            // treats a caller-supplied client as shared (it will not
            // close it), and the client carries no CLIENT SETNAME,
            // so getWorkers() never mistakes this monitor for a
            // worker.
            queue = new bullmq.Queue(name, { connection: redis });
            queues.set(name, queue);
          }
          return queue;
        },
      };
      return clients;
    })();
    monitorPromise.catch(() => {
      monitorPromise = null;
    });
  }
  return monitorPromise;
}

/** Drop the cached clients (after a failed probe) so the next probe
 *  reconnects from scratch instead of reusing a dead connection. */
function resetMonitorClients(): void {
  const pending = monitorPromise;
  monitorPromise = null;
  if (pending !== null) {
    void pending
      .then((clients) => {
        if (clients === null) return;
        for (const queue of clients.queues.values()) {
          void queue.close().catch(() => {});
        }
        clients.redis.disconnect();
      })
      .catch(() => {});
  }
}

/* ------------------------- probe ---------------------------------- */

class ProbeTimeoutError extends Error {
  constructor() {
    super("queue status probe timed out");
    this.name = "ProbeTimeoutError";
  }
}

function withTimeout<T>(probe: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProbeTimeoutError()), timeoutMs);
    probe.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error("UnknownError"));
      },
    );
  });
}

const COUNT_TYPES = [
  "waiting",
  "paused",
  "prioritized",
  "active",
  "delayed",
  "failed",
  "completed",
] as const;

function countOf(raw: Record<string, number>, type: string): number {
  const value = raw[type];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

interface QueueProbe {
  counts: QueueLiveCounts;
  /** False when BullMQ could not enumerate worker connections
   *  (e.g. CLIENT LIST unsupported on some managed Redis). */
  presenceKnown: boolean;
}

async function probeQueue(
  clients: MonitorClients,
  name: QueueName,
): Promise<QueueProbe> {
  const queue = clients.queueFor(name);
  const raw = await queue.getJobCounts(...COUNT_TYPES);
  let workers = 0;
  let presenceKnown = true;
  try {
    const list = await queue.getWorkers();
    // BullMQ's own fallback for stores without CLIENT LIST support
    // is a sentinel row whose name says so — that is NOT a worker.
    if (list.some((entry) => (entry.name ?? "").includes("does not support"))) {
      presenceKnown = false;
    } else {
      workers = list.length;
    }
  } catch {
    presenceKnown = false;
  }
  return {
    presenceKnown,
    counts: {
      queue: name,
      waiting:
        countOf(raw, "waiting") + countOf(raw, "paused") + countOf(raw, "prioritized"),
      active: countOf(raw, "active"),
      delayed: countOf(raw, "delayed"),
      failed: countOf(raw, "failed"),
      completed: countOf(raw, "completed"),
      workers,
    },
  };
}

async function probeRecentJobs(clients: MonitorClients): Promise<RecentJob[] | null> {
  const names = Object.values(QUEUE_NAMES) as QueueName[];
  const collected: RecentJob[] = [];
  let readableQueues = 0;
  await Promise.all(
    names.map(async (name) => {
      const queue = clients.queueFor(name);
      let queueReadable = false;
      for (const status of ["completed", "failed"] as const) {
        try {
          const jobs = await queue.getJobs([status], 0, 2, false);
          queueReadable = true;
          for (const job of jobs) {
            collected.push({
              queue: name,
              id: job.id ?? "",
              name: job.name,
              status,
              finishedAt:
                typeof job.finishedOn === "number"
                  ? new Date(job.finishedOn).toISOString()
                  : null,
            });
          }
        } catch {
          // Best-effort supplement: one unreadable queue must not
          // sink the counts snapshot it rides along with.
        }
      }
      if (queueReadable) readableQueues += 1;
    }),
  );
  if (readableQueues === 0) return null;
  collected.sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));
  return collected.slice(0, 8);
}

function baseStatus(checkedAt: string): WorkerStatus {
  return {
    daemon: "unknown",
    reason: "redis_unreachable",
    redisConnected: false,
    workerCount: null,
    liveCounts: null,
    recentJobs: null,
    checkedAt,
    detail: "",
  };
}

async function probeWorkerStatus(): Promise<WorkerStatus> {
  const checkedAt = new Date().toISOString();
  const status = baseStatus(checkedAt);
  try {
    if (process.env.REDIS_URL === undefined || process.env.REDIS_URL === "") {
      status.reason = "redis_not_configured";
      status.detail =
        "REDIS_URL is not set in this process's server env, so no queue state can be read. The app runs without shared Redis here (in-process fallbacks); on the VPS the web + worker services both receive REDIS_URL.";
      return status;
    }

    const clients = await withTimeout(getMonitorClients(), 4_000).catch(() => null);
    if (clients === null) {
      status.detail =
        "The BullMQ/Redis client could not be constructed (packages or connection setup failed) — queue state is unknown, not zero.";
      return status;
    }

    try {
      const pong = await withTimeout(clients.redis.ping(), 2_500);
      if (pong !== "PONG") throw new Error("UnexpectedPingReply");
    } catch {
      resetMonitorClients();
      status.detail =
        "Redis did not answer PING within the probe timeout — queue state is unknown, not zero. Live counts resume automatically once Redis answers again.";
      return status;
    }
    status.redisConnected = true;

    const names = Object.values(QUEUE_NAMES) as QueueName[];
    let probes: QueueProbe[];
    try {
      probes = await withTimeout(
        Promise.all(names.map((name) => probeQueue(clients, name))),
        5_000,
      );
    } catch {
      // Counts are all-or-nothing: a partial snapshot would dress a
      // guess up as a measurement. Presence verdicts need counts
      // (the active-jobs cross-check), so the daemon stays unknown.
      status.reason = "live_counts_unavailable";
      status.detail =
        "Redis is connected, but reading the BullMQ job counts failed or timed out — no counts are shown rather than partial or invented ones.";
      return status;
    }

    status.liveCounts = probes.map((probe) => probe.counts);
    const presenceKnown = probes.every((probe) => probe.presenceKnown);
    const totalWorkers = probes.reduce((sum, probe) => sum + probe.counts.workers, 0);
    const totalActive = probes.reduce((sum, probe) => sum + probe.counts.active, 0);

    if (!presenceKnown) {
      status.reason = "worker_presence_unavailable";
      status.detail =
        "Job counts are live, but this Redis does not expose worker connections (CLIENT LIST), so whether a worker daemon is attached cannot be determined from here.";
    } else if (totalWorkers > 0) {
      status.daemon = "running";
      status.reason = "workers_connected";
      status.workerCount = totalWorkers;
      status.detail = `${totalWorkers} BullMQ worker connection(s) are attached across the queues — a worker daemon is consuming jobs.`;
    } else if (totalActive > 0) {
      status.reason = "active_jobs_without_visible_worker";
      status.workerCount = 0;
      status.detail =
        "No worker connection is visible, yet some jobs are in the active state — a worker processed jobs recently and dropped off, or is attached under a name this check cannot discover. Reported as unknown rather than guessing.";
    } else {
      status.daemon = "not_running";
      status.reason = "no_worker_connected";
      status.workerCount = 0;
      status.detail =
        "Redis is reachable and the counts above are live, but no BullMQ worker connection is attached to any queue — queued jobs will wait until the worker process (apps/web/scripts/worker.ts) runs against this Redis.";
    }

    status.recentJobs = await probeRecentJobs(clients);
    return status;
  } catch {
    // Last-resort guard (this function must never throw into the
    // route/page): report honest ignorance, never a fabricated state.
    const fallback = baseStatus(checkedAt);
    fallback.detail =
      "The queue status probe failed unexpectedly — queue state is unknown, not zero.";
    return fallback;
  }
}

/* ------------------------- cached entry --------------------------- */

export const STATUS_CACHE_TTL_MS = 12_000;

let statusCache: { expiresAt: number; status: WorkerStatus } | null = null;
let statusInFlight: Promise<WorkerStatus> | null = null;

/**
 * Live worker/queue status, memoized for STATUS_CACHE_TTL_MS with
 * in-flight dedupe (concurrent renders share one probe). Never
 * throws.
 */
export function getWorkerStatus(): Promise<WorkerStatus> {
  const now = Date.now();
  if (statusCache !== null && statusCache.expiresAt > now) {
    return Promise.resolve(statusCache.status);
  }
  if (statusInFlight === null) {
    statusInFlight = probeWorkerStatus()
      .then((status) => {
        statusCache = { expiresAt: Date.now() + STATUS_CACHE_TTL_MS, status };
        return status;
      })
      .finally(() => {
        statusInFlight = null;
      });
  }
  return statusInFlight;
}
