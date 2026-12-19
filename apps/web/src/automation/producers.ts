/**
 * Automation lifecycle producers — ADV-7 (doc 22).
 *
 * Until this module existed, the automation engine was evaluated ONLY
 * when an admin POSTed a sample event to the runs route: nothing in
 * the order / checkout / inventory funnels ever told it that real
 * life happened. emitAutomationEvent() is the one producer seam the
 * funnels call (post-commit, ids only):
 *
 *   order.created        <- orders/repository createOrderRecord
 *   order.status_changed <- orders/repository applyOrderTransition
 *                           (DELIVERED / CANCELLED automations match
 *                           on this same event's orderStatus — the
 *                           engine has no separate delivered/cancelled
 *                           triggers, and rules condition on status)
 *   payment.succeeded    <- orders/repository markOrderPayment
 *                           (only on the transition INTO PAID)
 *   checkout.abandoned   <- checkout/abandoned captureAbandonedCheckout
 *                           (NEW captures only — a session's debounced
 *                           refresh posts never re-fire)
 *   stock.low            <- inventory/repository applyMovementDb
 *                           (a movement that DECREASES availability to
 *                           at/below the variant's low-stock threshold)
 *   customer.registered  <- customer-auth/auth registerCustomer
 *                           (schema wave 2: the DB enum gained
 *                           CUSTOMER_REGISTERED and the domain trigger
 *                           list this "customer.registered" value, so
 *                           rules can be created for it and run logs
 *                           persist; fires once per successful
 *                           registration — fresh create OR guest-row
 *                           claim — never on a failed attempt)
 *                           + customer-auth/otp findOrCreateCustomer-
 *                           ForPhone (wave 52: an OTP-first signup is
 *                           a registration too — fires on the CREATE
 *                           branch only, through the same
 *                           fireCustomerRegistered seam; an OTP login
 *                           of an existing row never fires)
 *
 * Contract (mirrors the delivered-hooks / return-notify producers):
 *  - NEVER throws into the caller. A funnel that already committed
 *    must not fail because automation hiccuped; every failure is a
 *    returned outcome + a warn log carrying ids only.
 *  - Flag-gated: the module.automation paid add-on stays dark unless
 *    its flag is ON — a locked module enqueues nothing (the admin
 *    routes' fail-closed rule, applied to producers).
 *  - One automation-run job per ENABLED rule on the trigger, payload
 *    { workflowId: ruleId, triggerEvent, entityId, eventId,
 *    sourceRuleId?, depth? } — the runner re-loads the entity at
 *    execution time, so delayed rules evaluate current state, not
 *    emit-time state. eventId is minted once per emission (F3a);
 *    sourceRuleId/depth carry the loop-breaker provenance when an
 *    effect emitted this event. The BullMQ jobId is deterministic
 *    per (rule, entity, dedupeSuffix) so a retried funnel call
 *    cannot double-dispatch while the job is queued.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { QUEUE_NAMES } from "../jobs/queues";
import type { AutomationJob as AutomationJobPayload } from "../jobs/handlers";
import { bullMqJobOptions } from "../jobs/workers";
import { automationStore, type AutomationStore } from "./store";
import type { AutomationTrigger } from "./types";

/* ------------------------------------------------------------------ */
/* Effect-emission origin (F3a loop breaker)                           */
/* ------------------------------------------------------------------ */

/**
 * While the automation runner executes a matched run's effects, any
 * event those effects emit (confirm_order's order.status_changed is
 * the known case — applyOrderTransition emits it from inside the
 * effect) must carry WHERE it came from: the originating rule and
 * the origin event's depth. The funnel emit sites know neither, so
 * the runner wraps effect execution in this AsyncLocalStorage
 * context and emitAutomationEvent below stamps the provenance onto
 * the new event's queue payloads (sourceRuleId, depth + 1). The
 * engine then refuses to re-run the originating rule for its own
 * event and stops evaluating at MAX_AUTOMATION_EVENT_DEPTH.
 */
export interface AutomationEventOrigin {
  ruleId: string;
  depth: number;
}

const automationOriginStorage = new AsyncLocalStorage<AutomationEventOrigin>();

export function runWithAutomationOrigin<T>(
  origin: AutomationEventOrigin,
  fn: () => Promise<T>,
): Promise<T> {
  return automationOriginStorage.run(origin, fn);
}

/* ------------------------------------------------------------------ */
/* Queue producer — bullmq / ioredis load dynamically (the             */
/* return-notify.ts pattern) so importing this module never hard-      */
/* fails a request path when the queue stack is unavailable.           */
/* ------------------------------------------------------------------ */

interface AutomationQueueLike {
  add(name: string, data: AutomationJobPayload, opts: Record<string, unknown>): Promise<{ id?: string }>;
}

interface BullMqProducerShape {
  Queue: new (name: string, opts: { connection: unknown }) => AutomationQueueLike;
}

interface RedisConstructorLike {
  new (url: string, options: { maxRetriesPerRequest: null; connectTimeout: number }): unknown;
}

interface IoRedisShape {
  default?: RedisConstructorLike;
  Redis?: RedisConstructorLike;
}

async function loadBullMq(): Promise<BullMqProducerShape> {
  return (await import("bullmq")) as unknown as BullMqProducerShape;
}

async function loadIoRedis(): Promise<IoRedisShape> {
  return (await import("ioredis")) as unknown as IoRedisShape;
}

let automationQueuePromise: Promise<AutomationQueueLike> | null = null;

function getAutomationQueue(): Promise<AutomationQueueLike> {
  if (automationQueuePromise === null) {
    automationQueuePromise = (async () => {
      const redisUrl = process.env.REDIS_URL;
      if (redisUrl === undefined || redisUrl === "") {
        throw new Error("REDIS_URL not set");
      }
      const bullmq = await loadBullMq();
      const ioredis = await loadIoRedis();
      const RedisCtor = ioredis.default ?? ioredis.Redis;
      if (typeof RedisCtor !== "function") throw new Error("ioredis constructor missing");
      const connection = new RedisCtor(redisUrl, { maxRetriesPerRequest: null, connectTimeout: 2_000 });
      return new bullmq.Queue(QUEUE_NAMES.automation, { connection });
    })();
    automationQueuePromise.catch(() => {
      automationQueuePromise = null;
    });
  }
  return automationQueuePromise;
}

/**
 * Enqueue ONE automation-run job. Returns false (never throws) when
 * the queue is unavailable — the caller decides how loud to be.
 * `delaySeconds` > 0 rides BullMQ's native delay (the scheduled-rule
 * re-invocation path in the automation runner).
 */
export async function enqueueAutomationJob(
  job: AutomationJobPayload,
  opts: { jobId?: string; delaySeconds?: number } = {},
): Promise<boolean> {
  if (process.env.REDIS_URL === undefined || process.env.REDIS_URL === "") return false;
  try {
    const queue = await getAutomationQueue();
    await queue.add("automation-event", job, {
      ...bullMqJobOptions(QUEUE_NAMES.automation),
      ...(opts.jobId ? { jobId: opts.jobId } : {}),
      ...(opts.delaySeconds && opts.delaySeconds > 0
        ? { delay: opts.delaySeconds * 1000 }
        : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Dispatch                                                            */
/* ------------------------------------------------------------------ */

export interface AutomationProducerDeps {
  store?: AutomationStore;
  enqueue?: (job: AutomationJobPayload, jobId: string) => Promise<boolean>;
  /** module.automation flag read; default = the unified DB flag store. */
  flagEnabled?: () => Promise<boolean>;
}

export interface AutomationDispatchResult {
  /** automation-run jobs actually enqueued. */
  dispatched: number;
  skipped?: "flag_disabled" | "no_rules" | "queue_unavailable" | "error";
}

async function defaultFlagEnabled(): Promise<boolean> {
  try {
    const db = await import("../lib/feature-flags-db");
    await db.ensureDbFeatureFlags();
    const flags = await import("../lib/feature-flags");
    return flags.featureFlags.isFeatureEnabled("module.automation");
  } catch {
    // Fail-closed: a paid add-on never runs because a flag read broke.
    return false;
  }
}

/**
 * The module.automation flag read, exported for the automation
 * runner's execution-time re-check (F3a): a run matched while the
 * module was on must not send after the module is switched off.
 */
export const isAutomationModuleEnabled: () => Promise<boolean> = defaultFlagEnabled;

/**
 * ADV-25 connector gate (F3a): notifyExternal is the outbound
 * CONNECTORS fan-out (Slack / Telegram / Google Sheets) — not
 * automation. Its owning switches are the per-channel
 * `connectors.<channel>.enabled` Settings keys, which notifyExternal
 * itself honours per channel; this pre-check exists so the seam does
 * not invoke the fan-out (dynamic import + entity summary load +
 * three config resolves) at all when every channel is off. Fail-
 * closed like the flag read above: a settings outage silences
 * external notifications, never funnels.
 */
async function anyConnectorChannelEnabled(): Promise<boolean> {
  try {
    const settings = await import("../lib/settings");
    const [slack, telegram, sheets] = await Promise.all([
      settings.getSetting("connectors.slack.enabled"),
      settings.getSetting("connectors.telegram.enabled"),
      settings.getSetting("connectors.sheets.enabled"),
    ]);
    return slack === "true" || telegram === "true" || sheets === "true";
  } catch {
    return false;
  }
}

/**
 * Fan one lifecycle event out to the enabled rules on its trigger.
 * Fire-and-forget by contract: funnel callers `await` this (it is
 * fast: one flag read, one rule list, N queue adds) but it can never
 * throw into them.
 */
export async function emitAutomationEvent(
  trigger: AutomationTrigger,
  entityId: string,
  opts: { dedupeSuffix?: string; deps?: AutomationProducerDeps } = {},
): Promise<AutomationDispatchResult> {
  // ADV-25 outbound connectors (Slack / Telegram / Google Sheets):
  // an additive fan-out hooked here ONCE, because every funnel emit
  // passes through this seam post-commit. It is fire-and-forget and
  // deliberately INDEPENDENT of the module.automation flag below —
  // it is not automation: the connectors carry their own per-channel
  // enabled switches in Settings (connectors.*.enabled), and F3a
  // gates this seam on those switches (anyConnectorChannelEnabled)
  // so the fan-out is not even invoked while every channel is off.
  // notifyExternal never throws by contract; the import + call are
  // guarded anyway, so a connector outage can never reach a funnel.
  if (
    trigger === "order.created" ||
    trigger === "order.status_changed" ||
    trigger === "payment.succeeded" ||
    trigger === "stock.low"
  ) {
    void (async () => {
      if (!(await anyConnectorChannelEnabled())) return;
      const mod = await import("../connectors/notify");
      await mod.notifyExternal(trigger, { entityId });
    })().catch(() => undefined);
  }
  try {
    const deps = opts.deps ?? {};
    const flagEnabled = deps.flagEnabled ?? defaultFlagEnabled;
    if (!(await flagEnabled())) return { dispatched: 0, skipped: "flag_disabled" };

    const store = deps.store ?? automationStore;
    const rules = (await store.listRules()).filter(
      (rule) => rule.enabled && rule.trigger === trigger,
    );
    if (rules.length === 0) return { dispatched: 0, skipped: "no_rules" };

    const enqueue =
      deps.enqueue ??
      ((job: AutomationJobPayload, jobId: string) => enqueueAutomationJob(job, { jobId }));
    // F3a: ONE stable event id per emission, shared by every rule
    // job it fans out to. Effect idempotency keys derive from it
    // (event + rule + action index), and the loop-breaker provenance
    // rides along when this emission came from inside another rule's
    // effect execution (see runWithAutomationOrigin).
    const eventId = randomUUID();
    const origin = automationOriginStorage.getStore();
    let dispatched = 0;
    let anyFailed = false;
    for (const rule of rules) {
      const jobId =
        `automation-${rule.id}-${entityId}` +
        (opts.dedupeSuffix ? `-${opts.dedupeSuffix}` : "");
      const ok = await enqueue(
        {
          workflowId: rule.id,
          triggerEvent: trigger,
          entityId,
          eventId,
          ...(origin
            ? { sourceRuleId: origin.ruleId, depth: origin.depth + 1 }
            : {}),
        },
        jobId,
      );
      if (ok) dispatched += 1;
      else anyFailed = true;
    }
    if (dispatched === 0 && anyFailed) return { dispatched: 0, skipped: "queue_unavailable" };
    return { dispatched };
  } catch (error) {
    // Ids and codes only — never payload data (the phone lives on the
    // entity row, not in this call).
    console.warn("[automation] emit failed", {
      trigger,
      entityId,
      error: error instanceof Error ? error.name : "unknown-error",
    });
    return { dispatched: 0, skipped: "error" };
  }
}
