/**
 * Job handlers — Agent 12 (Steps 17/22/26/31, workers base).
 *
 * One handler per queue in src/jobs/queues.ts. Rules for every handler:
 *  - Idempotent: the envelope's idempotencyKey is CLAIMED before any
 *    work runs (F3a claim-first — see IdempotencyStore) and completed
 *    only on a non-skipped result. A replay of a completed key returns
 *    { status: "duplicate" } and performs NO provider call and NO
 *    state change; a replay while the first execution is in flight
 *    returns "skipped".
 *  - Logging: only ids, template keys, provider names and masked refs.
 *    Never log a phone number, email address, message body, address, or
 *    any credential. Payloads already carry refs (recipientRef, payloadRef)
 *    instead of raw contact data — keep it that way.
 *  - No real provider APIs: handlers call the adapter interfaces in
 *    src/integrations (SmsProvider / EmailProvider / CourierProvider /
 *    PaymentGateway webhook) injected via HandlerDeps. When no real
 *    adapter is injected, sandbox fallbacks are used: SMS/email return a
 *    simulated queued result, courier uses Agent 9's sandbox providers
 *    (steadfast/pathao/redx). Nothing here makes a network call.
 *    (ADV-3 exception by design: email jobs delegate to
 *    HandlerDeps.emailSend when wired — that send path DOES call the
 *    real transport, resolved from Settings by the worker assembly.)
 *  - Failures throw: workers.ts lets BullMQ retry per the queue's policy
 *    (DEFAULT_RETRY / COURIER_RETRY) and records a dead-letter entry
 *    after the final attempt. Handlers must never swallow an error and
 *    report success. ADV-10 addition: a DIRECT notification send
 *    (generic SMS/email paths, the emailSend delegation) that fails on
 *    its final attempt also records a FAILED NotificationLog row and
 *    schedules a notification-retry job (notification-failures.ts) —
 *    that recording is the retry queue's only input, and it never
 *    replaces the throw.
 */
import {
  DEFAULT_RETRY,
  QUEUE_NAMES,
  type EmailJob,
  type PushJob,
  type QueueName,
  type SmsJob,
  type SubscriptionJob,
  type OrderAutoCancelJob,
  type ReportScheduleJob,
  type WebhookJob,
  type WebhookSweepJob,
  type CmsScheduledPublishJob,
  type InventoryAutoReorderJob,
  type ProgrammeSweepJob,
} from "./queues";
import type { NotificationFailureInput } from "./notification-failures";
import type { EmailProvider, EmailSendInput } from "../integrations/email";
import type { SmsProvider, SmsSendInput } from "../integrations/sms";
import type {
  CourierProvider,
  CourierProviderName,
} from "../integrations/courier";
import { createSandboxCourierProvider } from "../integrations/sandbox/courier-provider";

/* ------------------------------------------------------------------ */
/* Payloads for queues whose shape lives beyond queues.ts              */
/* ------------------------------------------------------------------ */

export interface CourierSyncJob {
  shipmentId: string;
  trackingId: string;
  provider: CourierProviderName;
}

export interface ReportJob {
  reportType: "sales" | "product" | "customer" | "courier" | "district" | "pnl";
  requestedByRef: string;
  rangeStart: string;
  rangeEnd: string;
}

export interface AbandonedCartJob {
  cartId: string;
  /** Masked customer reference only — never a raw phone/email. */
  customerRef: string;
  /** Follow-up step 1..3 (SMS/email automation outline, Step 26). */
  step: 1 | 2 | 3;
}

export interface AutomationJob {
  /** The AutomationRule id (rules are this module's workflows). */
  workflowId: string;
  triggerEvent: string;
  entityId: string;
  /** F3a: stable id of the emitted event (minted once in
   *  producers.emitAutomationEvent). Effect idempotency keys derive
   *  from it, and a scheduled rule's re-invocation carries the SAME
   *  id, so a delayed execution can never re-send what the first
   *  pass already sent. Absent on jobs enqueued before F3a. */
  eventId?: string;
  /** F3a loop breaker: the rule whose effect emitted this event, if
   *  any. The engine never re-runs the originating rule for its own
   *  emitted event. */
  sourceRuleId?: string;
  /** F3a loop breaker: emission depth (0 = a funnel emitted it
   *  directly; +1 per effect-emitted hop). The engine refuses to
   *  evaluate events at depth >= MAX_AUTOMATION_EVENT_DEPTH. */
  depth?: number;
  /** When true the runner evaluates but never persists a run log
   *  (the automation engine's dry-run contract). */
  dryRun?: boolean;
  /** ADV-7: marks the delayed re-invocation a scheduled rule made of
   *  itself — the runner evaluates it as an immediate run
   *  (conditions re-checked against current state, effects execute). */
  executeScheduled?: boolean;
}

export interface ImportExportJob {
  kind: "import" | "export";
  entity: "products" | "orders" | "customers";
  /** Storage object reference, never a signed URL or credential. */
  fileRef: string;
  requestedByRef: string;
}

export interface NotificationRetryJob {
  notificationLogId: string;
  channel: "sms" | "email" | "in_app";
}

export interface BulkActionsJob {
  /** Id of the BulkJob in the bulk-actions registry (src/jobs/bulk-actions.ts). */
  bulkJobId: string;
}

/* ------------------------------------------------------------------ */
/* Envelope, result, logging, idempotency, dead letter                 */
/* ------------------------------------------------------------------ */

export interface JobEnvelope<TPayload> {
  jobId: string;
  /** Stable across replays of the same logical job. */
  idempotencyKey: string;
  attemptsMade: number;
  payload: TPayload;
}

export interface HandlerResult {
  status: "succeeded" | "duplicate" | "skipped";
  /** Id / masked ref only — safe to log and store on the job record. */
  ref: string;
  detail: string;
}

/** Log meta values are primitives only, and callers must pass ids/refs. */
export type JobLogMeta = Record<string, string | number | boolean>;

export interface JobLogger {
  info(message: string, meta: JobLogMeta): void;
  warn(message: string, meta: JobLogMeta): void;
  error(message: string, meta: JobLogMeta): void;
}

export const consoleJobLogger: JobLogger = {
  info(message, meta) {
    console.log(`[jobs] ${message}`, meta);
  },
  warn(message, meta) {
    console.warn(`[jobs] ${message}`, meta);
  },
  error(message, meta) {
    console.error(`[jobs] ${message}`, meta);
  },
};

/**
 * Claim-first idempotency (F3a, audit 2026-12-07). The old has()/mark()
 * pair was check-then-act: two concurrent deliveries of one job could
 * both pass has() and both do the work, and a crash between the work
 * and mark() re-ran the work on retry. The store contract is now:
 *
 *  - claim(key) atomically takes the key in a PROCESSING state and
 *    returns "claimed"; a key already completed returns "done"; a key
 *    claimed by a live execution returns "busy"; a claim whose TTL
 *    has expired (its owner crashed) may be reclaimed ("claimed").
 *  - complete(key) marks a claimed key done (terminal dedupe record).
 *  - release(key) drops a PROCESSING claim without completing it —
 *    used when the work threw (BullMQ will retry) or returned
 *    "skipped" (a skipped result must NOT mark the key complete: a
 *    later replay after the missing dep is wired must still run).
 */
export type IdempotencyClaim = "claimed" | "done" | "busy";

export interface IdempotencyStore {
  claim(key: string): Promise<IdempotencyClaim>;
  complete(key: string): Promise<void>;
  release(key: string): Promise<void>;
}

/**
 * How long a claim may sit in PROCESSING before another delivery may
 * reclaim it. Sized to the longest BullMQ lock duration in workers.ts
 * (30 min for bulk / import-export / report), so a still-running job
 * is never reclaimed underneath itself.
 */
export const IDEMPOTENCY_CLAIM_TTL_MS = 30 * 60 * 1000;

/**
 * Local-dev default. The production worker assembly (worker-deps.ts)
 * wires the DB-backed PrismaIdempotencyStore from
 * src/jobs/idempotency-store.ts — an in-memory Map cannot dedupe
 * across processes and loses every record on restart.
 */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<
    string,
    { state: "processing" | "done"; claimedAt: number }
  >();

  async claim(key: string): Promise<IdempotencyClaim> {
    const now = Date.now();
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      if (existing.state === "done") return "done";
      if (now - existing.claimedAt < IDEMPOTENCY_CLAIM_TTL_MS) return "busy";
    }
    this.entries.set(key, { state: "processing", claimedAt: now });
    return "claimed";
  }

  async complete(key: string): Promise<void> {
    this.entries.set(key, { state: "done", claimedAt: Date.now() });
  }

  async release(key: string): Promise<void> {
    const existing = this.entries.get(key);
    if (existing?.state === "processing") this.entries.delete(key);
  }
}

export interface DeadLetterEntry {
  queue: QueueName;
  jobId: string;
  idempotencyKey: string;
  /** Error class/code only — never an error message containing payload data. */
  errorCode: string;
  attempts: number;
  failedAt: string;
  payloadRef: string;
}

export interface DeadLetterSink {
  record(entry: DeadLetterEntry): Promise<void>;
}

/** Local-dev default; production sink writes the dead-letter table + admin alert. */
export class InMemoryDeadLetterSink implements DeadLetterSink {
  readonly entries: DeadLetterEntry[] = [];

  async record(entry: DeadLetterEntry): Promise<void> {
    this.entries.push(entry);
  }
}

/* ------------------------------------------------------------------ */
/* Dependencies: real adapters are injected, sandbox is the fallback   */
/* ------------------------------------------------------------------ */

export interface HandlerDeps {
  /** Resolve an SMS adapter by (admin-configured) provider name. */
  smsProvider?: (providerName: string | null) => Promise<SmsProvider>;
  emailProvider?: (providerName: string | null) => Promise<EmailProvider>;
  courierProvider?: (provider: CourierProviderName) => Promise<CourierProvider>;
  /** Webhook delivery processor (ADV-26): performs ONE attempt of
   *  the WebhookDelivery row named by job.payloadId and advances its
   *  DB retry state machine (src/webhooks/deliver.ts), wired in
   *  worker-deps. Unwired deployments skip honestly. */
  webhookFanout?: (job: WebhookJob) => Promise<{ deliveredToRef: string }>;
  reportRunner?: (job: ReportJob) => Promise<{ fileRef: string }>;
  automationRunner?: (job: AutomationJob) => Promise<{ ruleRef: string }>;
  importExportRunner?: (
    job: ImportExportJob,
  ) => Promise<{ processedRef: string }>;
  notificationRetryRunner?: (
    job: NotificationRetryJob,
  ) => Promise<{ ref: string }>;
  /** Bulk-actions runner: looks the BulkJob up by id and runs
   *  processBulkJob (src/jobs/bulk-actions.ts) — wired by the worker
   *  entrypoint; the in-process demo route triggers the same function. */
  bulkActionsRunner?: (
    job: BulkActionsJob,
  ) => Promise<{ ref: string; status: string }>;
  /** ADV-18 remainder: subscription generation sweep — wired by the
   *  worker deps assembly to src/subscriptions/generate.ts
   *  (processDueSubscriptions). Unwired deployments skip honestly;
   *  subscriptions then simply never generate (the admin list says so). */
  subscriptionRunner?: (
    job: SubscriptionJob,
  ) => Promise<{ processedRef: string; detail?: string }>;
  /** ADV-1 remainder (wave 52): stale-unpaid auto-cancel sweep — wired
   *  by the worker deps assembly to src/orders/auto-cancel.ts
   *  (processStaleUnpaidOrders). Unwired deployments skip honestly. */
  orderAutoCancelRunner?: (
    job: OrderAutoCancelJob,
  ) => Promise<{ processedRef: string; detail?: string }>;
  /** ADV-8 remainder (wave 52): scheduled report delivery sweep —
   *  wired by the worker deps assembly to src/reports/schedules.ts
   *  (processDueReportSchedules). Unwired deployments skip honestly. */
  reportScheduleRunner?: (
    job: ReportScheduleJob,
  ) => Promise<{ processedRef: string; detail?: string }>;
  /** Doc 23 wave 54-4: webhook delivery recovery sweep — wired by
   *  the worker deps assembly to src/webhooks/sweep.ts
   *  (sweepStaleWebhookDeliveries). Unwired deployments skip honestly. */
  webhookSweepRunner?: (
    job: WebhookSweepJob,
  ) => Promise<{ processedRef: string; detail?: string }>;
  /** Wave 4E: CMS scheduled-publish sweep — wired by the worker
   *  deps assembly to src/cms/scheduled-publish.ts
   *  (processDueCmsPublications). Unwired deployments skip honestly;
   *  scheduled CMS rows then simply never auto-publish. */
  cmsScheduledPublishRunner?: (
    job: CmsScheduledPublishJob,
  ) => Promise<{ processedRef: string; detail?: string }>;
  /** Wave D: scheduled auto-reorder sweep — wired by the worker deps
   *  assembly to src/inventory/auto-reorder-sweep.ts
   *  (processScheduledAutoReorder). Unwired deployments skip honestly;
   *  the opt-in Setting gate lives inside the sweep itself. */
  inventoryAutoReorderRunner?: (
    job: InventoryAutoReorderJob,
  ) => Promise<{ processedRef: string; detail?: string }>;
  /** Phase 3: programme sweep (points expiry + warnings, referral /
   *  affiliate / vendor maturation) — wired by the worker deps
   *  assembly to src/jobs/programme-sweeps.ts. Unwired deployments
   *  skip honestly; maturation then waits for a wired worker. */
  programmeSweepRunner?: (
    job: ProgrammeSweepJob,
  ) => Promise<{ processedRef: string; detail?: string }>;
  /** Phase 3: send path for programme-notice SMS jobs (jobKind
   *  "programme-notice"), wired to src/jobs/programme-notice.ts.
   *  Recipient + locale + store name resolve at send time; the
   *  generic SMS path must never process these payloads (empty
   *  message to an entity id = phantom success). */
  programmeSmsSend?: (job: SmsJob) => Promise<HandlerResult>;
  /** Phase 3: send path for programme_notice email jobs, wired to
   *  src/jobs/programme-notice.ts. Delegated BEFORE the emailSend
   *  lifecycle path (processEmailJob skips unknown template keys)
   *  and, like the delegated SMS flavours, its failures are not
   *  recorded for notification-retry (recipientRef is an entity id,
   *  not a sendable address — BullMQ retry/dead-letter owns it). */
  programmeEmailSend?: (job: EmailJob) => Promise<HandlerResult>;
  /** C4: send path for call-center automation SMS jobs (payloads with
   *  jobKind === "callcenter-automation" on the SMS queue), wired by
   *  the worker deps assembly to src/callcenter/automation.ts. The
   *  automation send re-checks its kill switch + task state and
   *  resolves the recipient from the DB — the generic SMS path below
   *  must never process these payloads (it would send an empty
   *  message to a ref). */
  callCenterSmsSend?: (job: SmsJob) => Promise<HandlerResult>;
  /** O3: send path for order-OTP SMS jobs (payloads with
   *  jobKind === "order-otp" on the SMS queue), wired by the worker
   *  deps assembly to src/orders/otp.ts. The send re-validates the
   *  code against the Order row and resolves the recipient from the
   *  DB — the generic SMS path below must never process these
   *  payloads (it would send an empty message to a ref and report a
   *  phantom success for a code nobody received). */
  orderOtpSmsSend?: (job: SmsJob) => Promise<HandlerResult>;
  /** ADV-19 remainder: send path for pickup-OTP SMS jobs (payloads
   *  with jobKind === "pickup-otp" on the SMS queue), wired by the
   *  worker deps assembly to src/orders/pickup-otp.ts. Same discipline
   *  as order OTP: the send re-validates the code against the Order
   *  row's pickupOtp* columns and resolves the recipient from the DB —
   *  the generic SMS path below must never process these payloads. */
  pickupOtpSmsSend?: (job: SmsJob) => Promise<HandlerResult>;
  /** ADV-15: send path for customer-login OTP SMS jobs (payloads with
   *  jobKind === "auth-otp" on the SMS queue), wired by the worker
   *  deps assembly to src/customer-auth/otp.ts. Same discipline as
   *  order OTP: re-validates the code against the OtpCode row and
   *  resolves the recipient from the DB — the generic path must never
   *  process these payloads. */
  authOtpSmsSend?: (job: SmsJob) => Promise<HandlerResult>;
  /** ADV-13: send path for vendor-login OTP SMS jobs (payloads with
   *  jobKind === "vendor-login-otp" on the SMS queue), wired by the
   *  worker deps assembly to src/vendors/portal-otp.ts. Same
   *  discipline: re-validates the challenge and resolves the phone
   *  from the Vendor row. */
  vendorLoginOtpSmsSend?: (job: SmsJob) => Promise<HandlerResult>;
  /** Doc 21 G3-1: send path for return-update SMS jobs (payloads with
   *  jobKind === "return-update" on the SMS queue), wired by the
   *  worker deps assembly to src/orders/return-notify.ts. The send
   *  re-validates the return's current status and composes the real
   *  Bangla status message — the generic SMS path below must never
   *  process these payloads (it would send an empty message to the
   *  return id in recipientRef and report a phantom success). */
  returnUpdateSmsSend?: (job: SmsJob) => Promise<HandlerResult>;
  /** Doc 21 G3-9: send path for back-in-stock SMS jobs (payloads with
   *  jobKind === "back-in-stock" on the SMS queue), wired by the
   *  worker deps assembly to src/storefront-ux/back-in-stock-notify.ts.
   *  The send re-reads the signup row, composes the real message and
   *  stamps notifiedAt — the generic SMS path below must never
   *  process these payloads (it would send an empty message to a
   *  signup id and the signup would never be marked notified). */
  backInStockSmsSend?: (job: SmsJob) => Promise<HandlerResult>;
  /** ADV-3: send path for lifecycle email jobs (the email-send
   *  queue's real producer is src/email/send.ts), wired by the worker
   *  deps assembly to processEmailJob there. It renders the template
   *  at send time and calls the REAL transport resolved from Settings
   *  (src/email/config.ts); unconfigured transport / missing
   *  recipient / vanished entity SKIP honestly. When this dep is
   *  wired the generic email path below never runs — it would "send"
   *  an empty subject/body and report a phantom success. Deployments
   *  without the dep keep the legacy sandbox fallback. */
  emailSend?: (job: EmailJob) => Promise<HandlerResult>;
  /** Wave 3A: send path for lifecycle Web Push jobs (the web-push
   *  queue's producer is src/platform/push-lifecycle.ts), wired by
   *  the worker deps assembly to processPushJob there. It builds the
   *  payload at send time and calls the REAL VAPID sender
   *  (src/platform/push-server.ts); unconfigured VAPID / vanished
   *  order / customer without subscriptions SKIP honestly. When this
   *  dep is NOT wired the handler below only SKIPs — there is no
   *  sandbox push fallback in the worker path, because a sandbox
   *  "sent" here would be a phantom success. */
  pushSend?: (job: PushJob) => Promise<HandlerResult>;
  /** ADV-10 (doc 22 / doc 21 G3-12): notification failure recorder.
   *  Called ONLY when a direct notification send (generic SMS path,
   *  generic email path, or the emailSend delegation above) fails on
   *  its FINAL attempt — it writes the FAILED NotificationLog row and
   *  schedules the notification-retry re-drive
   *  (src/jobs/notification-failures.ts). Default: the real recorder,
   *  lazy-imported so this module stays free of Prisma/BullMQ at load
   *  time. Tests inject a spy. A recorder failure is swallowed by the
   *  handler — bookkeeping never masks the send failure itself. */
  notificationFailureRecorder?: (failure: NotificationFailureInput) => Promise<void>;
  logger?: JobLogger;
}

function stableSuffix(parts: readonly string[]): string {
  let hash = 0;
  const joined = parts.join(":");
  for (let i = 0; i < joined.length; i += 1) {
    hash = (hash * 31 + (joined.charCodeAt(i) | 0)) | 0;
  }
  return Math.abs(hash).toString(36);
}

const sandboxConfig = {
  enabled: true,
  mode: "sandbox" as const,
  status: "configured" as const,
  credentialRef: null,
  lastTestedAt: null,
  lastError: null,
};

/** Sandbox SMS fallback: no network, deterministic simulated message id. */
export function createSandboxSmsProvider(): SmsProvider {
  return {
    name: "bulksmsbd",
    config: { provider: "sandbox", ...sandboxConfig },
    async send(input: SmsSendInput) {
      return {
        messageId: `sandbox-sms-${stableSuffix([input.templateKey ?? "msg", input.orderId ?? ""])}`,
        status: "queued" as const,
        segments: 1,
      };
    },
  };
}

/** Sandbox email fallback: no network, deterministic simulated message id. */
export function createSandboxEmailProvider(): EmailProvider {
  return {
    name: "resend",
    config: { provider: "sandbox", ...sandboxConfig },
    async send(input: EmailSendInput) {
      return {
        messageId: `sandbox-email-${stableSuffix([input.templateKey ?? "msg", input.orderId ?? ""])}`,
        status: "queued" as const,
      };
    },
  };
}

async function defaultCourierProvider(
  provider: CourierProviderName,
): Promise<CourierProvider> {
  if (provider === "steadfast" || provider === "pathao" || provider === "redx") {
    return createSandboxCourierProvider(provider);
  }
  throw new Error(`NO_ADAPTER:${provider}`);
}

/* ------------------------------------------------------------------ */
/* Shared idempotency wrapper                                          */
/* ------------------------------------------------------------------ */

async function runIdempotent<TPayload>(
  store: IdempotencyStore,
  envelope: JobEnvelope<TPayload>,
  ref: string,
  work: () => Promise<HandlerResult>,
): Promise<HandlerResult> {
  // F3a claim-first: the key is claimed BEFORE any work runs, so a
  // concurrent duplicate delivery sees "busy" (or "done") instead of
  // racing through the same provider call.
  const claim = await store.claim(envelope.idempotencyKey);
  if (claim === "done") {
    return { status: "duplicate", ref, detail: "idempotency-key already processed" };
  }
  if (claim === "busy") {
    return {
      status: "skipped",
      ref,
      detail: "idempotency-key claimed by an in-flight execution",
    };
  }
  try {
    const result = await work();
    if (result.status === "skipped") {
      // A skip means the work did NOT happen (dep unwired, legacy
      // queue): the key must stay unprocessed so a later replay —
      // after the dep is wired — still executes. Bookkeeping errors
      // here never mask the handler's own result.
      await store.release(envelope.idempotencyKey).catch(() => undefined);
    } else {
      await store.complete(envelope.idempotencyKey).catch(() => undefined);
    }
    return result;
  } catch (error) {
    // The job failed and BullMQ will retry it: release the claim so
    // the retry can re-claim and actually run the work.
    await store.release(envelope.idempotencyKey).catch(() => undefined);
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

export function createHandlers(
  deps: HandlerDeps,
  store: IdempotencyStore = new InMemoryIdempotencyStore(),
): Record<QueueName, (envelope: JobEnvelope<never>) => Promise<HandlerResult>> {
  const logger = deps.logger ?? consoleJobLogger;

  /** Error CODE only (first token) — same convention as workers.ts. */
  const errorCodeOf = (error: unknown): string => {
    if (error instanceof Error) {
      const firstToken = error.message.split(":")[0]?.trim();
      return firstToken !== undefined && firstToken !== "" ? firstToken : error.name;
    }
    return "UNKNOWN_ERROR";
  };

  /**
   * ADV-10: record a notification send failure for the retry queue —
   * ONLY on the final attempt (earlier attempts are BullMQ's own
   * retry story; recording each would flood NotificationLog with one
   * row per attempt for a single notification). Never throws.
   */
  const maybeRecordNotificationFailure = async (
    failure: NotificationFailureInput,
    attemptsMade: number,
  ): Promise<void> => {
    if (attemptsMade + 1 < DEFAULT_RETRY.attempts) return;
    try {
      if (deps.notificationFailureRecorder) {
        await deps.notificationFailureRecorder(failure);
      } else {
        const mod = await import("./notification-failures");
        const outcome = await mod.recordFailureAndScheduleRetry(failure);
        logger.warn("notification.failure.recorded", {
          channel: failure.channel,
          templateKey: failure.templateKey ?? "none",
          recipientRef: failure.recipientRef,
          errorCode: failure.errorCode,
          recorded: outcome.recorded,
          notificationLogId: outcome.notificationLogId ?? "none",
          retryEnqueued: outcome.retryEnqueued,
        });
      }
    } catch {
      // Bookkeeping must never mask the send failure being reported.
    }
  };

  const sms: (e: JobEnvelope<SmsJob>) => Promise<HandlerResult> = (envelope) => {
    // C4: call-center automation jobs delegate to their own send path
    // (kill-switch + task-state re-checks, DB phone resolution,
    // timeline logging). Without the dep wired they are SKIPPED —
    // never fall through to the generic send below.
    if (envelope.payload.jobKind === "callcenter-automation") {
      if (!deps.callCenterSmsSend) {
        return Promise.resolve({
          status: "skipped" as const,
          ref: envelope.payload.taskId ?? envelope.payload.recipientRef,
          detail: "call-center automation send not wired in this deployment",
        });
      }
      const send = deps.callCenterSmsSend;
      return runIdempotent(store, envelope, envelope.payload.taskId ?? envelope.payload.recipientRef, () =>
        send(envelope.payload),
      );
    }
    // O3: order-OTP jobs delegate to their own send path (code
    // re-validation against the Order row, DB phone resolution).
    // Without the dep wired they are SKIPPED — never fall through to
    // the generic send below.
    if (envelope.payload.jobKind === "order-otp") {
      if (!deps.orderOtpSmsSend) {
        return Promise.resolve({
          status: "skipped" as const,
          ref: envelope.payload.orderId ?? envelope.payload.recipientRef,
          detail: "order OTP send not wired in this deployment",
        });
      }
      const sendOtp = deps.orderOtpSmsSend;
      return runIdempotent(store, envelope, envelope.payload.orderId ?? envelope.payload.recipientRef, () =>
        sendOtp(envelope.payload),
      );
    }
    // ADV-19 remainder: pickup-OTP jobs delegate to their own send
    // path (code re-validation against the Order row's pickupOtp*
    // columns, DB phone resolution). Without the dep wired they are
    // SKIPPED — never fall through to the generic send below.
    if (envelope.payload.jobKind === "pickup-otp") {
      if (!deps.pickupOtpSmsSend) {
        return Promise.resolve({
          status: "skipped" as const,
          ref: envelope.payload.orderId ?? envelope.payload.recipientRef,
          detail: "pickup OTP send not wired in this deployment",
        });
      }
      const sendPickupOtp = deps.pickupOtpSmsSend;
      return runIdempotent(store, envelope, envelope.payload.orderId ?? envelope.payload.recipientRef, () =>
        sendPickupOtp(envelope.payload),
      );
    }
    // ADV-15: customer-login OTP jobs delegate to their own send path
    // (code re-validation against the OtpCode row, DB phone
    // resolution). Without the dep wired they are SKIPPED — never
    // fall through to the generic send below.
    if (envelope.payload.jobKind === "auth-otp") {
      if (!deps.authOtpSmsSend) {
        return Promise.resolve({
          status: "skipped" as const,
          ref: envelope.payload.recipientRef,
          detail: "auth OTP send not wired in this deployment",
        });
      }
      const sendAuthOtp = deps.authOtpSmsSend;
      return runIdempotent(store, envelope, envelope.payload.recipientRef, () =>
        sendAuthOtp(envelope.payload),
      );
    }
    // ADV-13: vendor-login OTP jobs delegate to their own send path
    // (challenge re-validation, phone resolved from the Vendor row).
    // Without the dep wired they are SKIPPED — never fall through.
    if (envelope.payload.jobKind === "vendor-login-otp") {
      if (!deps.vendorLoginOtpSmsSend) {
        return Promise.resolve({
          status: "skipped" as const,
          ref: envelope.payload.vendorId ?? envelope.payload.recipientRef,
          detail: "vendor login OTP send not wired in this deployment",
        });
      }
      const sendVendorOtp = deps.vendorLoginOtpSmsSend;
      return runIdempotent(store, envelope, envelope.payload.vendorId ?? envelope.payload.recipientRef, () =>
        sendVendorOtp(envelope.payload),
      );
    }
    // Doc 21 G3-1: return-update jobs delegate to their own send path
    // (return-status re-validation, real Bangla status message,
    // phone carried on the payload from the Order row). Without the
    // dep wired they are SKIPPED — never fall through to the generic
    // send below.
    if (envelope.payload.jobKind === "return-update") {
      if (!deps.returnUpdateSmsSend) {
        return Promise.resolve({
          status: "skipped" as const,
          ref: envelope.payload.returnId ?? envelope.payload.recipientRef,
          detail: "return update send not wired in this deployment",
        });
      }
      const sendReturn = deps.returnUpdateSmsSend;
      return runIdempotent(store, envelope, envelope.payload.returnId ?? envelope.payload.recipientRef, () =>
        sendReturn(envelope.payload),
      );
    }
    // Doc 21 G3-9: back-in-stock jobs delegate to their own send path
    // (signup re-read + notifiedAt stamp). Without the dep wired they
    // are SKIPPED — never fall through to the generic send below.
    if (envelope.payload.jobKind === "back-in-stock") {
      if (!deps.backInStockSmsSend) {
        return Promise.resolve({
          status: "skipped" as const,
          ref: envelope.payload.signupId ?? envelope.payload.recipientRef,
          detail: "back-in-stock send not wired in this deployment",
        });
      }
      const sendBackInStock = deps.backInStockSmsSend;
      return runIdempotent(store, envelope, envelope.payload.signupId ?? envelope.payload.recipientRef, () =>
        sendBackInStock(envelope.payload),
      );
    }
    // Phase 3: programme-notice jobs delegate to their own send
    // path (recipient/locale/store-name resolution + template
    // render at send time). Without the dep wired they are SKIPPED
    // — never fall through to the generic send below.
    if (envelope.payload.jobKind === "programme-notice") {
      if (!deps.programmeSmsSend) {
        return Promise.resolve({
          status: "skipped" as const,
          ref: envelope.payload.recipientRef,
          detail: "programme notice send not wired in this deployment",
        });
      }
      const sendProgramme = deps.programmeSmsSend;
      return runIdempotent(store, envelope, envelope.payload.recipientRef, () =>
        sendProgramme(envelope.payload),
      );
    }
    return runIdempotent(store, envelope, envelope.payload.recipientRef, async () => {
      const provider = deps.smsProvider
        ? await deps.smsProvider(null)
        : createSandboxSmsProvider();
      // recipientRef is resolved to a real phone inside the provider /
      // settings layer in the worker deployment; it is never logged here.
      let result: Awaited<ReturnType<SmsProvider["send"]>>;
      try {
        result = await provider.send({
          toPhone: envelope.payload.recipientRef,
          message: "",
          templateKey: envelope.payload.templateKey,
          orderId: envelope.payload.orderId ?? null,
        });
      } catch (error) {
        await maybeRecordNotificationFailure(
          {
            channel: "SMS",
            templateKey: envelope.payload.templateKey,
            recipientRef: envelope.payload.recipientRef,
            orderId: envelope.payload.orderId ?? null,
            provider: provider.name,
            errorCode: errorCodeOf(error),
          },
          envelope.attemptsMade,
        );
        throw error;
      }
      if (result.status === "failed") {
        // A provider that ANSWERS "failed" is a failed send — before
        // ADV-10 this path reported success on any resolved result,
        // which was a phantom success.
        await maybeRecordNotificationFailure(
          {
            channel: "SMS",
            templateKey: envelope.payload.templateKey,
            recipientRef: envelope.payload.recipientRef,
            orderId: envelope.payload.orderId ?? null,
            provider: provider.name,
            errorCode: "PROVIDER_FAILED",
          },
          envelope.attemptsMade,
        );
        throw new Error("PROVIDER_FAILED:sms");
      }
      logger.info("sms.queued", {
        jobId: envelope.jobId,
        templateKey: envelope.payload.templateKey,
        recipientRef: envelope.payload.recipientRef,
        messageId: result.messageId,
      });
      // Durable DLR (schema wave 2): a REAL provider's accepted send
      // leaves a NotificationLog row carrying the message id, so the
      // provider's delivery callback can be matched later. Sandbox
      // sends are skipped — their ids are simulated and no DLR will
      // ever arrive. Bookkeeping only: never fails the send.
      if (provider.config.mode !== "sandbox") {
        try {
          const failures = await import("./notification-failures");
          await failures.recordSmsSendAccepted({
            templateKey: envelope.payload.templateKey,
            recipientRef: envelope.payload.recipientRef,
            orderId: envelope.payload.orderId ?? null,
            provider: provider.name,
            providerMessageId: result.messageId,
            segments: result.segments,
          });
        } catch {
          // The send already happened; a lost row loses only the
          // future DLR match, never the message.
        }
      }
      return { status: "succeeded", ref: result.messageId, detail: "sms via adapter" };
    });
  };

  const email: (e: JobEnvelope<EmailJob>) => Promise<HandlerResult> = (envelope) => {
    // Phase 3: programme_notice jobs delegate to their own send
    // path BEFORE the lifecycle emailSend delegation —
    // processEmailJob would skip the unknown template key and the
    // notice would silently never send.
    if (envelope.payload.templateKey === "programme_notice") {
      if (!deps.programmeEmailSend) {
        return Promise.resolve({
          status: "skipped" as const,
          ref: envelope.payload.recipientRef,
          detail: "programme notice email send not wired in this deployment",
        });
      }
      const sendProgrammeEmail = deps.programmeEmailSend;
      return runIdempotent(store, envelope, envelope.payload.recipientRef, () =>
        sendProgrammeEmail(envelope.payload),
      );
    }
    // ADV-3: lifecycle email jobs delegate to their own send path
    // (template rendered at send time, real transport from Settings,
    // honest SKIP when unconfigured). The generic path below is the
    // legacy sandbox fallback for deployments without the dep wired
    // — with the dep wired it must never run (empty subject/body =
    // phantom success).
    if (deps.emailSend) {
      const sendEmail = deps.emailSend;
      return runIdempotent(store, envelope, envelope.payload.recipientRef, async () => {
        try {
          return await sendEmail(envelope.payload);
        } catch (error) {
          // ADV-10: a provider failure in the real lifecycle send
          // path (processEmailJob throws on failure; honest SKIPs
          // return a result and never reach this catch) is recorded
          // for the notification-retry queue on the final attempt.
          await maybeRecordNotificationFailure(
            {
              channel: "EMAIL",
              templateKey: envelope.payload.templateKey,
              recipientRef: envelope.payload.recipientRef,
              orderId: envelope.payload.orderId ?? null,
              errorCode: errorCodeOf(error),
            },
            envelope.attemptsMade,
          );
          throw error;
        }
      });
    }
    return runIdempotent(store, envelope, envelope.payload.recipientRef, async () => {
      const provider = deps.emailProvider
        ? await deps.emailProvider(null)
        : createSandboxEmailProvider();
      let result: Awaited<ReturnType<EmailProvider["send"]>>;
      try {
        result = await provider.send({
          to: envelope.payload.recipientRef,
          subject: "",
          body: "",
          templateKey: envelope.payload.templateKey,
          orderId: envelope.payload.orderId ?? null,
        });
      } catch (error) {
        await maybeRecordNotificationFailure(
          {
            channel: "EMAIL",
            templateKey: envelope.payload.templateKey,
            recipientRef: envelope.payload.recipientRef,
            orderId: envelope.payload.orderId ?? null,
            provider: provider.name,
            errorCode: errorCodeOf(error),
          },
          envelope.attemptsMade,
        );
        throw error;
      }
      if (result.status === "failed") {
        // Same phantom-success fix as the SMS path (ADV-10).
        await maybeRecordNotificationFailure(
          {
            channel: "EMAIL",
            templateKey: envelope.payload.templateKey,
            recipientRef: envelope.payload.recipientRef,
            orderId: envelope.payload.orderId ?? null,
            provider: provider.name,
            errorCode: "PROVIDER_FAILED",
          },
          envelope.attemptsMade,
        );
        throw new Error("PROVIDER_FAILED:email");
      }
      logger.info("email.queued", {
        jobId: envelope.jobId,
        templateKey: envelope.payload.templateKey,
        recipientRef: envelope.payload.recipientRef,
        messageId: result.messageId,
      });
      return { status: "succeeded", ref: result.messageId, detail: "email via adapter" };
    });
  };

  const webPush: (e: JobEnvelope<PushJob>) => Promise<HandlerResult> = (envelope) => {
    // Wave 3A: lifecycle push jobs delegate to their own send path
    // (payload built at send time, real VAPID sender, honest SKIP
    // when unconfigured / no subscriptions). Without the dep wired
    // the handler SKIPs — never a sandbox claim of delivery.
    if (!deps.pushSend) {
      return Promise.resolve({
        status: "skipped" as const,
        ref: envelope.payload.recipientRef,
        detail: "push send path not configured in this deployment",
      });
    }
    const sendPush = deps.pushSend;
    return runIdempotent(store, envelope, envelope.payload.recipientRef, async () =>
      sendPush(envelope.payload),
    );
  };

  const courierSync: (e: JobEnvelope<CourierSyncJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.trackingId, async () => {
      const provider = deps.courierProvider
        ? await deps.courierProvider(envelope.payload.provider)
        : await defaultCourierProvider(envelope.payload.provider);
      const status = await provider.getStatus(envelope.payload.trackingId);
      logger.info("courier.sync", {
        jobId: envelope.jobId,
        shipmentId: envelope.payload.shipmentId,
        trackingId: envelope.payload.trackingId,
        status: status.status,
      });
      return { status: "succeeded", ref: envelope.payload.trackingId, detail: status.status };
    });

  const webhook: (e: JobEnvelope<WebhookJob>) => Promise<HandlerResult> = (envelope) =>
    runIdempotent(store, envelope, envelope.payload.payloadId, async () => {
      if (!deps.webhookFanout) {
        return {
          status: "skipped",
          ref: envelope.payload.payloadId,
          detail: "no webhook fanout configured in this deployment",
        };
      }
      const out = await deps.webhookFanout(envelope.payload);
      logger.info("webhook.fanout", {
        jobId: envelope.jobId,
        event: envelope.payload.event,
        payloadId: envelope.payload.payloadId,
        deliveredToRef: out.deliveredToRef,
      });
      return { status: "succeeded", ref: out.deliveredToRef, detail: envelope.payload.event };
    });

  const report: (e: JobEnvelope<ReportJob>) => Promise<HandlerResult> = (envelope) =>
    runIdempotent(store, envelope, envelope.payload.requestedByRef, async () => {
      if (!deps.reportRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.requestedByRef,
          detail: "report runner not configured in this deployment",
        };
      }
      const out = await deps.reportRunner(envelope.payload);
      logger.info("report.generated", {
        jobId: envelope.jobId,
        reportType: envelope.payload.reportType,
        fileRef: out.fileRef,
      });
      return { status: "succeeded", ref: out.fileRef, detail: envelope.payload.reportType };
    });

  const abandonedCart: (e: JobEnvelope<AbandonedCartJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.cartId, async () => {
      // ADV-10 honesty fix: this legacy queue has NO producer and
      // this handler enqueues NOTHING — abandoned-cart follow-ups
      // run for real through the automation-run queue (ADV-7:
      // captureAbandonedCheckout fires checkout.abandoned, rules
      // execute send_sms / send_email effects there). Before ADV-10
      // the handler logged and returned "succeeded — follow-up step
      // queued" without queueing anything: a phantom success. It now
      // reports skipped, so if a job ever lands here (a stale
      // enqueue, a manual replay) the result tells the truth.
      logger.warn("abandoned-cart.legacy-queue", {
        jobId: envelope.jobId,
        cartId: envelope.payload.cartId,
        step: envelope.payload.step,
      });
      return {
        status: "skipped",
        ref: envelope.payload.cartId,
        detail:
          "legacy queue with no producer — abandoned-cart follow-ups run through automation-run (checkout.abandoned rules); nothing was queued by this handler",
      };
    });

  const automation: (e: JobEnvelope<AutomationJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.entityId, async () => {
      if (!deps.automationRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.entityId,
          detail: "automation runner not configured in this deployment",
        };
      }
      const out = await deps.automationRunner(envelope.payload);
      logger.info("automation.run", {
        jobId: envelope.jobId,
        workflowId: envelope.payload.workflowId,
        triggerEvent: envelope.payload.triggerEvent,
        entityId: envelope.payload.entityId,
        ruleRef: out.ruleRef,
      });
      return { status: "succeeded", ref: out.ruleRef, detail: envelope.payload.triggerEvent };
    });

  const importExport: (e: JobEnvelope<ImportExportJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.fileRef, async () => {
      if (!deps.importExportRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.fileRef,
          detail: "import/export runner not configured in this deployment",
        };
      }
      const out = await deps.importExportRunner(envelope.payload);
      logger.info("import-export.done", {
        jobId: envelope.jobId,
        kind: envelope.payload.kind,
        entity: envelope.payload.entity,
        fileRef: envelope.payload.fileRef,
        processedRef: out.processedRef,
      });
      return { status: "succeeded", ref: out.processedRef, detail: envelope.payload.kind };
    });

  const notificationRetry: (e: JobEnvelope<NotificationRetryJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.notificationLogId, async () => {
      if (!deps.notificationRetryRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.notificationLogId,
          detail: "notification retry runner not configured in this deployment",
        };
      }
      const out = await deps.notificationRetryRunner(envelope.payload);
      logger.info("notification.retry", {
        jobId: envelope.jobId,
        notificationLogId: envelope.payload.notificationLogId,
        channel: envelope.payload.channel,
      });
      return { status: "succeeded", ref: out.ref, detail: envelope.payload.channel };
    });

  const bulkActions: (e: JobEnvelope<BulkActionsJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.bulkJobId, async () => {
      if (!deps.bulkActionsRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.bulkJobId,
          detail: "bulk actions runner not configured in this deployment",
        };
      }
      const out = await deps.bulkActionsRunner(envelope.payload);
      logger.info("bulk-actions.done", {
        jobId: envelope.jobId,
        bulkJobId: envelope.payload.bulkJobId,
        bulkStatus: out.status,
      });
      // F3a: the bulk job's REAL terminal status propagates. Before
      // this, a bulk job that ended FAILED or COMPLETED_WITH_FAILURES
      // was reported to BullMQ as "succeeded" — the failure existed
      // only on the job record, invisible to retries / dead-letter.
      // Throwing fails this queue job (the per-order outcomes stay
      // recorded on the BulkJob itself; processBulkJob is re-entry
      // safe, so BullMQ retries re-read the terminal status and fail
      // again until the policy exhausts into the dead-letter sink).
      if (out.status === "FAILED") {
        throw new Error(`BULK_JOB_FAILED:${envelope.payload.bulkJobId}`);
      }
      if (out.status === "COMPLETED_WITH_FAILURES") {
        throw new Error(`BULK_JOB_COMPLETED_WITH_FAILURES:${envelope.payload.bulkJobId}`);
      }
      if (out.status === "QUEUED" || out.status === "RUNNING") {
        // Not terminal: another processor holds the claim and is
        // running (or will run) the job — this delivery has nothing
        // to report yet, and "succeeded" would be a lie.
        return {
          status: "skipped",
          ref: out.ref,
          detail: `bulk job ${out.status.toLowerCase()} — another processor holds the claim`,
        };
      }
      return { status: "succeeded", ref: out.ref, detail: out.status };
    });

  const subscriptions: (e: JobEnvelope<SubscriptionJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.sweepKey, async () => {
      if (!deps.subscriptionRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.sweepKey,
          detail: "subscription runner not configured in this deployment",
        };
      }
      const out = await deps.subscriptionRunner(envelope.payload);
      logger.info("subscriptions.sweep", {
        jobId: envelope.jobId,
        sweepKey: envelope.payload.sweepKey,
        processedRef: out.processedRef,
      });
      return { status: "succeeded", ref: out.processedRef, detail: out.detail ?? "sweep complete" };
    });

  const orderAutoCancel: (e: JobEnvelope<OrderAutoCancelJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.sweepKey, async () => {
      if (!deps.orderAutoCancelRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.sweepKey,
          detail: "order auto-cancel runner not configured in this deployment",
        };
      }
      const out = await deps.orderAutoCancelRunner(envelope.payload);
      logger.info("orders.auto_cancel_sweep", {
        jobId: envelope.jobId,
        sweepKey: envelope.payload.sweepKey,
        processedRef: out.processedRef,
      });
      return { status: "succeeded", ref: out.processedRef, detail: out.detail ?? "sweep complete" };
    });

  const reportSchedules: (e: JobEnvelope<ReportScheduleJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.sweepKey, async () => {
      if (!deps.reportScheduleRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.sweepKey,
          detail: "report schedule runner not configured in this deployment",
        };
      }
      const out = await deps.reportScheduleRunner(envelope.payload);
      logger.info("reports.schedule_sweep", {
        jobId: envelope.jobId,
        sweepKey: envelope.payload.sweepKey,
        processedRef: out.processedRef,
      });
      return { status: "succeeded", ref: out.processedRef, detail: out.detail ?? "sweep complete" };
    });

  const webhookSweep: (e: JobEnvelope<WebhookSweepJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.sweepKey, async () => {
      if (!deps.webhookSweepRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.sweepKey,
          detail: "webhook sweep runner not configured in this deployment",
        };
      }
      const out = await deps.webhookSweepRunner(envelope.payload);
      logger.info("webhooks.delivery_sweep", {
        jobId: envelope.jobId,
        sweepKey: envelope.payload.sweepKey,
        processedRef: out.processedRef,
      });
      return { status: "succeeded", ref: out.processedRef, detail: out.detail ?? "sweep complete" };
    });

  const cmsScheduledPublish: (e: JobEnvelope<CmsScheduledPublishJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.sweepKey, async () => {
      if (!deps.cmsScheduledPublishRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.sweepKey,
          detail: "cms scheduled-publish runner not configured in this deployment",
        };
      }
      const out = await deps.cmsScheduledPublishRunner(envelope.payload);
      logger.info("cms.scheduled_publish_sweep", {
        jobId: envelope.jobId,
        sweepKey: envelope.payload.sweepKey,
        processedRef: out.processedRef,
      });
      return { status: "succeeded", ref: out.processedRef, detail: out.detail ?? "sweep complete" };
    });

  const inventoryAutoReorder: (e: JobEnvelope<InventoryAutoReorderJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.sweepKey, async () => {
      if (!deps.inventoryAutoReorderRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.sweepKey,
          detail: "inventory auto-reorder runner not configured in this deployment",
        };
      }
      const out = await deps.inventoryAutoReorderRunner(envelope.payload);
      logger.info("inventory.auto_reorder_sweep", {
        jobId: envelope.jobId,
        sweepKey: envelope.payload.sweepKey,
        processedRef: out.processedRef,
      });
      return { status: "succeeded", ref: out.processedRef, detail: out.detail ?? "sweep complete" };
    });

  const programmeSweep: (e: JobEnvelope<ProgrammeSweepJob>) => Promise<HandlerResult> = (
    envelope,
  ) =>
    runIdempotent(store, envelope, envelope.payload.sweepKey, async () => {
      if (!deps.programmeSweepRunner) {
        return {
          status: "skipped",
          ref: envelope.payload.sweepKey,
          detail: "programme sweep runner not configured in this deployment",
        };
      }
      const out = await deps.programmeSweepRunner(envelope.payload);
      logger.info("programme.sweep", {
        jobId: envelope.jobId,
        sweepKey: envelope.payload.sweepKey,
        processedRef: out.processedRef,
      });
      return { status: "succeeded", ref: out.processedRef, detail: out.detail ?? "sweep complete" };
    });

  return {
    [QUEUE_NAMES.bulkActions]: bulkActions as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.cmsScheduledPublish]: cmsScheduledPublish as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.inventoryAutoReorder]: inventoryAutoReorder as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.programmeSweep]: programmeSweep as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.subscriptions]: subscriptions as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.orderAutoCancel]: orderAutoCancel as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.reportSchedules]: reportSchedules as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.webhookSweep]: webhookSweep as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.sms]: sms as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.email]: email as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.webPush]: webPush as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.courierSync]: courierSync as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.webhook]: webhook as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.report]: report as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.abandonedCart]: abandonedCart as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.automation]: automation as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.importExport]: importExport as (e: JobEnvelope<never>) => Promise<HandlerResult>,
    [QUEUE_NAMES.notificationRetry]: notificationRetry as (e: JobEnvelope<never>) => Promise<HandlerResult>,
  };
}
