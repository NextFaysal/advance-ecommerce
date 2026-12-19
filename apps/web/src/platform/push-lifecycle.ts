/**
 * Web Push — order-lifecycle producer + worker send path (Wave 3A).
 *
 * Before this wave the real VAPID sender (src/platform/push-server.ts)
 * had NO callers: order status changes emailed the customer but never
 * pushed. This module is the push twin of src/email/send.ts:
 *
 * PRODUCER (top half): enqueueOrderStatusPush() is called from the
 * lifecycle seam in src/orders/repository.ts (applyOrderTransition,
 * next to the lifecycle-email enqueue) for transitions INTO SHIPPED /
 * DELIVERED / CANCELLED — exactly the lifecycle email template set.
 * The job carries ids only (orderId, customerId, templateKey); its
 * idempotencyKey doubles as the BullMQ jobId, so repeat transitions
 * and producer retries re-enqueue the SAME job — a customer can
 * never be pushed twice for one transition into a status.
 *
 * HONESTY — delivery: enqueueing is NOT delivery, and a queued job
 * is NOT a sent push. Delivery needs the worker process (VPS) AND
 * VAPID keys (Settings notification.web_push.* or env
 * WEB_PUSH_VAPID_*). Every outcome is reported exactly:
 * { push: "queued" } only when the job really landed in Redis,
 * { push: "not_queued", reason } otherwise; the send path SKIPs
 * (never fakes) when VAPID is unconfigured or the customer has no
 * stored subscriptions.
 *
 * SEND PATH (bottom half): processPushJob, wired via
 * HandlerDeps.pushSend (src/jobs/worker-deps.ts). The payload is
 * built HERE, at send time, from current DB state (order number +
 * tracking id) through the shared Bangla-first templates in
 * src/platform/push.ts, and sent via sendPushToCustomer() — the real
 * RFC 8291/8292 sender, which also prunes subscriptions the push
 * service reports as gone (404/410).
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeLocale, type Locale } from "../i18n/locale";
import { QUEUE_NAMES, type PushJob } from "../jobs/queues";
import { bullMqJobOptions } from "../jobs/workers";
import type { HandlerResult } from "../jobs/handlers";
import type { OrderStatus } from "../orders/types";
import {
  buildPushPayload,
  pushTemplateForOrderStatus,
  type PushTemplateKey,
} from "./push";
import { sendPushToCustomer } from "./push-server";

/* ------------------------------------------------------------------ */
/* Producer: push jobs on the web-push queue. bullmq / ioredis load    */
/* dynamically (the src/email/send.ts pattern) so this module never    */
/* hard-fails a request path when the queue stack is unavailable —     */
/* enqueue failure is a returned outcome, never thrown out of the      */
/* lifecycle producer.                                                 */
/* ------------------------------------------------------------------ */

export interface PushQueueLike {
  add(
    name: string,
    data: PushJob,
    opts: Record<string, unknown>,
  ): Promise<{ id?: string }>;
}

interface BullMqProducerShape {
  Queue: new (name: string, opts: { connection: unknown }) => PushQueueLike;
}

interface RedisConstructorLike {
  new (url: string, options: { maxRetriesPerRequest: null; connectTimeout: number }): unknown;
}

interface IoRedisShape {
  default?: RedisConstructorLike;
  Redis?: RedisConstructorLike;
}

/** Literal dynamic imports — never a variable specifier (Next.js
 *  server bundler cannot resolve those at runtime). bullmq/ioredis
 *  are in next.config serverExternalPackages. */
async function loadBullMq(): Promise<BullMqProducerShape> {
  return (await import("bullmq")) as unknown as BullMqProducerShape;
}

async function loadIoRedis(): Promise<IoRedisShape> {
  return (await import("ioredis")) as unknown as IoRedisShape;
}

let pushQueuePromise: Promise<PushQueueLike> | null = null;

function getPushQueue(): Promise<PushQueueLike> {
  if (pushQueuePromise === null) {
    pushQueuePromise = (async () => {
      const redisUrl = process.env.REDIS_URL;
      if (redisUrl === undefined || redisUrl === "") {
        throw new Error("REDIS_URL not set");
      }
      const bullmq = await loadBullMq();
      const ioredis = await loadIoRedis();
      const RedisCtor = ioredis.default ?? ioredis.Redis;
      if (typeof RedisCtor !== "function") throw new Error("ioredis constructor missing");
      const connection = new RedisCtor(redisUrl, { maxRetriesPerRequest: null, connectTimeout: 2_000 });
      return new bullmq.Queue(QUEUE_NAMES.webPush, { connection });
    })();
    // A failed construction must not poison the process — the next
    // enqueue retries (e.g. after REDIS_URL appears).
    pushQueuePromise.catch(() => {
      pushQueuePromise = null;
    });
  }
  return pushQueuePromise;
}

export type EnqueuePushResult =
  | { push: "queued"; jobId: string }
  | { push: "not_queued"; reason: string };

/**
 * The generic enqueue seam. `job.idempotencyKey` becomes the BullMQ
 * jobId, so a retried producer call for the same logical push
 * returns the existing job instead of a duplicate. `injectedQueue`
 * exists for tests; production passes nothing.
 */
export async function enqueuePushJob(
  job: PushJob,
  injectedQueue?: PushQueueLike,
): Promise<EnqueuePushResult> {
  if (injectedQueue === undefined && (process.env.REDIS_URL === undefined || process.env.REDIS_URL === "")) {
    return { push: "not_queued", reason: "queue-unavailable: REDIS_URL not set" };
  }
  const jobId = job.idempotencyKey ?? `push-${job.templateKey}-${job.orderId}`;
  try {
    const queue = injectedQueue ?? (await getPushQueue());
    const added = await queue.add("order-lifecycle-push", job, {
      ...bullMqJobOptions(QUEUE_NAMES.webPush),
      jobId,
    });
    return { push: "queued", jobId: added.id ?? jobId };
  } catch (error) {
    return {
      push: "not_queued",
      reason: `queue-unavailable: ${error instanceof Error ? error.name : "unknown-error"}`,
    };
  }
}

/**
 * Lifecycle push for one committed order transition. The template
 * comes from the shared status→template map in push.ts
 * (CONFIRMED/SHIPPED/DELIVERED/CANCELLED/…); statuses mapping to
 * null (PENDING, PROCESSING, …) enqueue nothing and say so. The
 * repository seam calls this only for SHIPPED / DELIVERED /
 * CANCELLED — the lifecycle email set.
 */
export async function enqueueOrderStatusPush(input: {
  orderId: string;
  customerId: string;
  status: OrderStatus;
}): Promise<EnqueuePushResult> {
  const templateKey = pushTemplateForOrderStatus(input.status);
  if (templateKey === null) {
    return { push: "not_queued", reason: `no push template for status ${input.status}` };
  }
  const job: PushJob = {
    orderId: input.orderId,
    customerId: input.customerId,
    templateKey,
    recipientRef: input.orderId,
    idempotencyKey: `push-${templateKey}-${input.orderId}`,
  };
  return enqueuePushJob(job);
}

/* ------------------------------------------------------------------ */
/* Send path (worker process — HandlerDeps.pushSend)                   */
/* ------------------------------------------------------------------ */

const LIFECYCLE_PUSH_TEMPLATES: ReadonlySet<string> = new Set([
  "order_confirmed",
  "order_shipped",
  "order_delivered",
  "order_cancelled",
]);

/**
 * Fire one queued lifecycle push. Honesty contract: unconfigured
 * VAPID / vanished order / customer with no subscriptions →
 * "skipped" with the reason; at least one accepted delivery →
 * "succeeded"; subscriptions existed, VAPID configured, but every
 * send was rejected (and gone ones pruned) → "skipped" saying so —
 * a push is never reported delivered when none was.
 */
export async function processPushJob(job: PushJob): Promise<HandlerResult> {
  const ref = job.orderId;
  if (!LIFECYCLE_PUSH_TEMPLATES.has(job.templateKey)) {
    return { status: "skipped", ref, detail: `unknown push template: ${job.templateKey}` };
  }
  const templateKey = job.templateKey as PushTemplateKey;
  const order = await prisma.order.findFirst({
    where: { id: job.orderId, deletedAt: null },
    select: { id: true, orderNo: true, trackingId: true, customerId: true, locale: true },
  });
  if (order === null) {
    return { status: "skipped", ref, detail: "order not found at send time" };
  }
  // The job's customerId is the transition-time snapshot; the order
  // row is the authority if they ever disagreed.
  const customerId = order.customerId || job.customerId;
  // Language wave L2 (audit 03 F2): the push language follows the
  // recipient — order locale first, then the customer's stored
  // preference, then Bangla (the pre-L2 behaviour).
  let locale: Locale = normalizeLocale(order.locale) ?? "bn";
  if (normalizeLocale(order.locale) === null && customerId !== "") {
    const customer = await prisma.customer.findFirst({
      where: { id: customerId, deletedAt: null },
      select: { locale: true },
    });
    locale = normalizeLocale(customer?.locale) ?? locale;
  }
  const payload = buildPushPayload(
    templateKey,
    {
      orderNo: order.orderNo,
      trackingId: order.trackingId ?? "",
    },
    {},
    locale,
  );
  const outcome = await sendPushToCustomer(customerId, payload);
  if (outcome.notConfigured) {
    return {
      status: "skipped",
      ref,
      detail: "web push NOT_CONFIGURED (no VAPID keys in Settings notification.web_push.* or env)",
    };
  }
  if (outcome.attempted === 0) {
    return { status: "skipped", ref, detail: "customer has no push subscriptions" };
  }
  if (outcome.delivered > 0) {
    return {
      status: "succeeded",
      ref,
      detail: `push delivered to ${outcome.delivered}/${outcome.attempted} subscription(s)${outcome.removed > 0 ? `; ${outcome.removed} gone subscription(s) pruned` : ""}`,
    };
  }
  return {
    status: "skipped",
    ref,
    detail: `push service accepted 0/${outcome.attempted} sends${outcome.removed > 0 ? `; ${outcome.removed} gone subscription(s) pruned` : ""}`,
  };
}
