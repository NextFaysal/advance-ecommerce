/**
 * Worker deps assembly — Agent 66 (worker entrypoint slice).
 *
 * Builds the HandlerDeps / WorkerRuntimeDeps that the BullMQ worker
 * entrypoint (apps/web/scripts/worker.ts) hands to createWorkers().
 * This is the ONE place where job handlers meet the real modules of
 * this codebase; handlers.ts itself stays free of deployment wiring.
 *
 * WIRED (real modules behind the dep):
 *  - smsProvider — resolver. It reads the admin-configured provider
 *    name from the settings service (Admin > Settings: `sms.provider`,
 *    env fallback SMS_PROVIDER) and returns an adapter for it.
 *    ADV-2 (doc 22): REAL gateway adapters exist —
 *    src/integrations/sms-providers.ts (BulkSMSBD / SSL Wireless /
 *    GreenWeb) behind the Settings-driven resolver in
 *    src/integrations/sms-resolver.ts. When the active provider (or
 *    the configured fallback) is enabled AND carries its credentials
 *    in encrypted Settings, sends go through the real gateway and
 *    provider failures throw (BullMQ retry / dead-letter). When
 *    nothing is configured, the resolver returns the sandbox adapter
 *    below (mirrored from handlers.ts, carrying the configured
 *    provider's name so logs and refs never claim a different provider
 *    than the one selected) and sends stay simulated + labelled.
 *  - emailSend (ADV-3) — the email-send queue's send path is REAL:
 *    processEmailJob in src/email/send.ts renders the lifecycle
 *    templates (order confirmation, staff invite) and calls the
 *    Resend transport resolved from encrypted Settings by
 *    src/email/config.ts (null = not configured → the job SKIPs,
 *    never a simulated send). The legacy emailProvider resolver
 *    below still returns the sandbox adapter ON PURPOSE: its only
 *    consumer is the notification-retry runner, whose contract
 *    expects a simulated "queued" result (see runners.ts).
 *  - courierProvider — resolver (ADV-5 part 1). For steadfast it
 *    first tries the REAL adapter (src/integrations/steadfast.ts)
 *    behind the Settings-driven resolver in
 *    src/integrations/steadfast-resolver.ts: when
 *    courier.steadfast is enabled AND carries api_key + secret_key in
 *    encrypted Settings, bookings/status go to the live Steadfast API;
 *    otherwise the sandbox factory below stays in use and stays
 *    labelled sandbox. Pathao / RedX remain sandbox-only for now.
 *    Paperfly / eCourier have no adapter at all yet and throw
 *    NO_ADAPTER:<name>, exactly like the handlers' own default.
 *  - bulkActionsRunner — real: getBulkJobAsync(id) -> processBulkJob(job)
 *    from src/jobs/bulk-actions.ts. ADV-10: the lookup reads through
 *    the Redis-backed registry, so jobs registered by the web process
 *    are executable here; processBulkJob's claim keeps the route's
 *    in-process trigger from double-executing the same job.
 *  - The five queue runners from src/jobs/runners.ts — all real
 *    executors over the existing service layer, so no handler reports
 *    "skipped" for them anymore:
 *      webhookFanout — ADV-26: processes ONE productised webhook
 *        delivery (src/webhooks/deliver.ts): the job's payloadId is a
 *        WebhookDelivery row id; the processor signs with the
 *        endpoint's decrypted secret, POSTs, and advances the row's
 *        retry state machine. (The legacy runners.ts fanout over
 *        WebhookSubscription rows is no longer wired here — nothing
 *        produced its jobs; subscriptions created in /admin/webhooks
 *        are the live surface.)
 *      reportRunner — fetchSalesRows + aggregateSales over real DB
 *        rows; returns a computed-summary ref (the reports module
 *        has no result/file store, so no fileRef is ever faked).
 *      automationRunner — the (workflowId, triggerEvent, entityId)
 *        dispatch: rule from the DB automation store, event built
 *        from the entity, engine evaluation, run log persisted
 *        through the store (dry-run jobs are never persisted). ADV-7:
 *        matched runs execute send_sms / send_email for real, and
 *        this assembly injects resolveSmsProvider below — the same
 *        resolver the sms-send queue uses.
 *      importExportRunner — catalog CSV import/export through
 *        src/catalog/import.ts + the Prisma CatalogRepository;
 *        fileRef is a file name inside the local job-files directory
 *        (env AE_JOB_FILES_DIR) — no object storage exists yet.
 *      notificationRetryRunner — re-drives FAILED NotificationLog
 *        rows through the sms/email resolvers above; a successful
 *        re-drive returns the row to QUEUED (simulated send), never
 *        SENT.
 *  - callCenterSmsSend — C4: the send path for call-center automation
 *    SMS jobs, delegated from the SMS handler to
 *    src/callcenter/automation.ts (lazy import — see the dep below).
 *  - returnUpdateSmsSend — doc 21 G3-1: the send path for
 *    return-update SMS jobs, delegated to
 *    src/orders/return-notify.ts (lazy import — see the dep below).
 *  - backInStockSmsSend — doc 21 G3-9: the send path for
 *    back-in-stock SMS jobs, delegated to
 *    src/storefront-ux/back-in-stock-notify.ts (lazy import — see the
 *    dep below).
 *  - callCenterDeadLetter — doc 18 F1: the timeline hook the
 *    processor fires when a call-center automation job exhausts its
 *    retries, delegated to src/callcenter/dead-letter.ts (lazy import
 *    — same pattern as callCenterSmsSend).
 *
 * PRISMA LANDMINE — read before touching the settings import:
 * src/lib/settings.ts imports the Prisma client at module top level,
 * and packages/db instantiates it on import. Until `prisma generate`
 * has run, importing it throws. So the settings service is loaded
 * LAZILY (dynamic import inside the resolver, try/catch) — a missing
 * or broken settings service can never stop the worker from starting
 * or a job from being handled; the resolver falls back to the env
 * fallback names, then to the built-in defaults, and still returns
 * the sandbox adapter. Nothing here imports lib/settings statically.
 *
 * Idempotency / dead-letter stores are intentionally NOT provided:
 * createWorkers() defaults them to the in-memory implementations.
 * A multi-process deployment must replace them with a Redis SETNX /
 * DB-backed store — see docs/RUNBOOK-LOCAL.md, "Worker daemon".
 */
import { consoleJobLogger, type HandlerDeps } from "./handlers";
import type { WorkerRuntimeDeps } from "./workers";
import {
  EMAIL_PROVIDERS,
  type EmailProvider,
  type EmailProviderName,
} from "../integrations/email";
import {
  SMS_PROVIDERS,
  type SmsProvider,
  type SmsProviderName,
} from "../integrations/sms";
import type {
  CourierProvider,
  CourierProviderName,
} from "../integrations/courier";
import type { ProviderConfig } from "../integrations/types";
import {
  createSandboxCourierProvider,
  SANDBOX_COURIER_PROVIDERS,
  type SandboxCourierProvider,
} from "../integrations/sandbox/courier-provider";
import { getBulkJobAsync, processBulkJob } from "./bulk-actions";
import {
  createAutomationRunner,
  createImportExportRunner,
  createNotificationRetryRunner,
  createReportRunner,
} from "./runners";
import { processWebhookDelivery } from "../webhooks/deliver";

/* ------------------------------------------------------------------ */
/* Settings lookup — lazy, fail-soft (see the landmine note above)     */
/* ------------------------------------------------------------------ */

/** Env fallback names, mirroring SETTING_ENV_FALLBACK in lib/settings.ts. */
const ENV_FALLBACK: Record<string, string> = {
  "sms.provider": "SMS_PROVIDER",
  "email.provider": "EMAIL_PROVIDER",
};

/** Settings lookup shared by the provider resolvers below. */
export async function readSetting(key: string): Promise<string | null> {
  try {
    const settings = await import("../lib/settings");
    const value = await settings.getSetting(key);
    if (value !== null && value !== "") return value;
  } catch {
    // Settings service unavailable (Prisma client not generated yet, or
    // DB unreachable): fall through to the env fallback below. This is
    // a provider-NAME lookup only — never a credential — so degrading
    // to env/default is safe and is the documented resolution order.
  }
  const envName = ENV_FALLBACK[key];
  if (envName !== undefined) {
    const envValue = process.env[envName];
    if (envValue !== undefined && envValue !== "") return envValue;
  }
  return null;
}

function pickProviderName<TName extends string>(
  configured: string | null,
  allowed: readonly TName[],
  fallback: TName,
): TName {
  if (configured !== null && (allowed as readonly string[]).includes(configured)) {
    return configured as TName;
  }
  return fallback;
}

/* ------------------------------------------------------------------ */
/* Sandbox adapters carrying the configured provider's name.           */
/* Mirrors handlers.ts createSandboxSmsProvider/createSandboxEmail-    */
/* Provider (same simulated result shape); the deterministic suffix    */
/* helper is duplicated because handlers.ts does not export it.        */
/* ------------------------------------------------------------------ */

const sandboxProviderConfig: ProviderConfig = {
  provider: "sandbox",
  enabled: true,
  mode: "sandbox",
  status: "configured",
  credentialRef: null,
  lastTestedAt: null,
  lastError: null,
};

function stableSuffix(parts: readonly string[]): string {
  let hash = 0;
  const joined = parts.join(":");
  for (let i = 0; i < joined.length; i += 1) {
    hash = (hash * 31 + (joined.charCodeAt(i) | 0)) | 0;
  }
  return Math.abs(hash).toString(36);
}

function sandboxSmsProvider(name: SmsProviderName): SmsProvider {
  return {
    name,
    config: sandboxProviderConfig,
    async send(input) {
      return {
        messageId: `sandbox-sms-${stableSuffix([input.templateKey ?? "msg", input.orderId ?? ""])}`,
        status: "queued" as const,
        segments: 1,
      };
    },
  };
}

function sandboxEmailProvider(name: EmailProviderName): EmailProvider {
  return {
    name,
    config: sandboxProviderConfig,
    async send(input) {
      return {
        messageId: `sandbox-email-${stableSuffix([input.templateKey ?? "msg", input.orderId ?? ""])}`,
        status: "queued" as const,
      };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Resolvers                                                           */
/* ------------------------------------------------------------------ */

/** Built-in default in lib/settings.ts SETTING_DEFAULTS ("" = unset). */
const DEFAULT_SMS_PROVIDER: SmsProviderName = "bulksmsbd";
/** Built-in default in lib/settings.ts SETTING_DEFAULTS. */
const DEFAULT_EMAIL_PROVIDER: EmailProviderName = "resend";

async function resolveSmsProvider(providerName: string | null): Promise<SmsProvider> {
  // ADV-2: a configured real gateway wins. The resolver + settings
  // service load lazily (the Prisma landmine note above applies to
  // both), and ANY failure in the real path degrades to the sandbox
  // adapter below — a send is then simulated and labelled simulated,
  // never silently "real".
  try {
    const resolver = await import("../integrations/sms-resolver");
    const resolved = await resolver.resolveConfiguredSmsProvider(
      {
        getSetting: (key) => readSetting(key),
        getProviderSecrets: async (provider) => {
          const settings = await import("../lib/settings");
          return settings.getIntegrationConfigWithSecrets("sms", provider);
        },
      },
      providerName,
    );
    if (resolved !== null) return resolved.provider;
  } catch {
    // fall through to the sandbox adapter
  }
  if (providerName !== null && (SMS_PROVIDERS as readonly string[]).includes(providerName)) {
    return sandboxSmsProvider(providerName as SmsProviderName);
  }
  const configured = await readSetting("sms.provider");
  return sandboxSmsProvider(pickProviderName(configured, SMS_PROVIDERS, DEFAULT_SMS_PROVIDER));
}

async function resolveEmailProvider(providerName: string | null): Promise<EmailProvider> {
  if (providerName !== null && (EMAIL_PROVIDERS as readonly string[]).includes(providerName)) {
    return sandboxEmailProvider(providerName as EmailProviderName);
  }
  const configured = await readSetting("email.provider");
  return sandboxEmailProvider(pickProviderName(configured, EMAIL_PROVIDERS, DEFAULT_EMAIL_PROVIDER));
}

async function resolveCourierProvider(provider: CourierProviderName): Promise<CourierProvider> {
  if (provider === "steadfast") {
    // ADV-5 part 1: a configured live Steadfast wins. The resolver +
    // settings service load lazily (the Prisma landmine note above),
    // and ANY failure in the real path degrades to the sandbox adapter
    // — a booking is then simulated and labelled simulated, never
    // silently "real".
    try {
      const resolver = await import("../integrations/steadfast-resolver");
      const resolved = await resolver.resolveSteadfastCourier({
        getSetting: (key) => readSetting(key),
        getProviderSecrets: async () => {
          const settings = await import("../lib/settings");
          return settings.getIntegrationConfigWithSecrets("courier", "steadfast");
        },
      });
      if (resolved !== null) return resolved.provider;
    } catch {
      // fall through to the sandbox adapter
    }
    return createSandboxCourierProvider("steadfast");
  }
  if (provider === "pathao" || provider === "redx") {
    // ADV-5 remainder (wave 49): live Pathao/RedX adapters, same
    // contract as steadfast — configured live adapter wins, any
    // failure degrades to the labelled sandbox adapter.
    try {
      const resolver =
        provider === "pathao"
          ? await import("../integrations/pathao-resolver")
          : await import("../integrations/redx-resolver");
      const resolveFn =
        provider === "pathao"
          ? (resolver as typeof import("../integrations/pathao-resolver")).resolvePathaoCourier
          : (resolver as typeof import("../integrations/redx-resolver")).resolveRedxCourier;
      const resolved = await resolveFn({
        getSetting: (key) => readSetting(key),
        getProviderSecrets: async () => {
          const settings = await import("../lib/settings");
          return settings.getIntegrationConfigWithSecrets("courier", provider);
        },
      });
      if (resolved !== null) return resolved.provider;
    } catch {
      // fall through to the sandbox adapter
    }
    return createSandboxCourierProvider(provider);
  }
  if (provider === "paperfly" || provider === "ecourier") {
    // ADV-5 completion (wave 51): live Paperfly/eCourier adapters,
    // same contract as pathao/redx — a configured live adapter wins.
    // Unlike pathao/redx there is NO sandbox adapter for these two,
    // so an unconfigured resolution falls through to the NO_ADAPTER
    // throw below (honest job failure) — never a simulated booking.
    try {
      const resolver =
        provider === "paperfly"
          ? await import("../integrations/paperfly-resolver")
          : await import("../integrations/ecourier-resolver");
      const resolveFn =
        provider === "paperfly"
          ? (resolver as typeof import("../integrations/paperfly-resolver")).resolvePaperflyCourier
          : (resolver as typeof import("../integrations/ecourier-resolver")).resolveEcourierCourier;
      const resolved = await resolveFn({
        getSetting: (key) => readSetting(key),
        getProviderSecrets: async () => {
          const settings = await import("../lib/settings");
          return settings.getIntegrationConfigWithSecrets("courier", provider);
        },
      });
      if (resolved !== null) return resolved.provider;
    } catch {
      // fall through to the NO_ADAPTER throw below
    }
  }
  if ((SANDBOX_COURIER_PROVIDERS as readonly string[]).includes(provider)) {
    return createSandboxCourierProvider(provider as SandboxCourierProvider);
  }
  // No adapter of any kind exists for this provider (or its live
  // adapter is unconfigured — paperfly/ecourier have no sandbox
  // fallback by design). Throwing fails the job honestly so BullMQ
  // retries and dead-letters it — never fake a booking.
  throw new Error(`NO_ADAPTER:${provider}`);
}

/* ------------------------------------------------------------------ */
/* Assembled deps for the worker entrypoint                            */
/* ------------------------------------------------------------------ */

export const workerDeps: WorkerRuntimeDeps = {
  logger: consoleJobLogger,
  smsProvider: resolveSmsProvider,
  emailProvider: resolveEmailProvider,
  // C4: call-center automation SMS jobs (sms queue, jobKind
  // "callcenter-automation") delegate here. Lazy import for the same
  // reason as the settings lookups above: the automation module pulls
  // in Prisma + the settings service at module top level, and a load
  // failure there must never stop a job from being handled — the
  // import sits inside the dep, so it resolves per job, in a process
  // where the DB is expected to be reachable.
  callCenterSmsSend: async (job) => {
    const automation = await import("../callcenter/automation");
    return automation.processCallCenterSmsJob(job, { smsProvider: resolveSmsProvider });
  },
  // Doc 18 F1: an exhausted call-center automation job leaves an
  // AUTO_SMS_DEAD_LETTER row on the task timeline (or an OrderNote on
  // the order) via src/callcenter/dead-letter.ts. Lazy import for the
  // same reason as callCenterSmsSend above: the module pulls in
  // Prisma at module top level, and a load failure there must never
  // stop the worker from starting (the processor also treats the
  // hook as best-effort — the DeadLetterEntry is the system record).
  callCenterDeadLetter: async (info) => {
    const deadLetter = await import("../callcenter/dead-letter");
    await deadLetter.recordCallCenterDeadLetter(info);
  },
  // O3: order-OTP SMS jobs (sms queue, jobKind "order-otp") delegate
  // here. Lazy import for the same reason as callCenterSmsSend above:
  // the OTP module pulls in Prisma at module top level, and a load
  // failure there must never stop a job from being handled.
  orderOtpSmsSend: async (job) => {
    const otp = await import("../orders/otp");
    return otp.processOrderOtpSmsJob(job, { smsProvider: resolveSmsProvider });
  },
  // ADV-19 remainder (wave 51): pickup-OTP SMS jobs (sms queue,
  // jobKind "pickup-otp") delegate here. Lazy import for the same
  // reason as orderOtpSmsSend above.
  pickupOtpSmsSend: async (job) => {
    const pickupOtp = await import("../orders/pickup-otp");
    return pickupOtp.processPickupOtpSmsJob(job, { smsProvider: resolveSmsProvider });
  },
  // ADV-18 remainder (wave 51): the subscription-generation queue's
  // sweep delegate — creates real orders for due subscriptions via
  // processDueSubscriptions (idempotent per scheduled run). Lazy
  // import for the same reason as the SMS send paths above.
  subscriptionRunner: async () => {
    const { processDueSubscriptions } = await import("../subscriptions/generate");
    const out = await processDueSubscriptions(new Date());
    return {
      processedRef: `due:${out.due} created:${out.created} failed:${out.failed}`,
      detail: out.ran ? "sweep complete" : out.reason,
    };
  },
  // ADV-1 remainder (wave 52): stale-unpaid auto-cancel sweep —
  // cancels PENDING + unpaid orders past orders.auto_cancel.hours,
  // only when orders.auto_cancel.enabled is on (opt-in). Lazy import
  // for the same reason as the SMS send paths above.
  orderAutoCancelRunner: async () => {
    const { processStaleUnpaidOrders } = await import("../orders/auto-cancel");
    const out = await processStaleUnpaidOrders(new Date());
    return {
      processedRef: `scanned:${out.scanned} cancelled:${out.cancelled} skipped:${out.skipped} failed:${out.failed}`,
      detail: out.ran ? "sweep complete" : out.reason,
    };
  },
  // ADV-8 remainder (wave 52): scheduled report delivery sweep —
  // delivers every due schedule in the reports.schedules doc by
  // enqueueing report_delivery email jobs. Lazy import as above.
  reportScheduleRunner: async () => {
    const { processDueReportSchedules } = await import("../reports/schedules");
    const out = await processDueReportSchedules(new Date());
    return {
      processedRef: `queued:${out.summary.queued} notQueued:${out.summary.notQueued} skipped:${out.summary.skipped}`,
      detail: "report schedule sweep complete",
    };
  },
  // Doc 23 wave 54-4: webhook delivery recovery sweep — re-enqueues
  // FAILED deliveries whose stored retry time has passed (the retry
  // schedule lives on the delivery row; DEAD is never resurrected).
  // Lazy import as above.
  webhookSweepRunner: async () => {
    const { sweepStaleWebhookDeliveries } = await import("../webhooks/sweep");
    const out = await sweepStaleWebhookDeliveries(new Date());
    return {
      processedRef: `scanned:${out.scanned} requeued:${out.requeued} skipped:${out.skipped}`,
      detail: "webhook sweep complete",
    };
  },
  // Wave 4E: CMS scheduled-publish sweep — flips due SCHEDULED
  // CmsPost/CmsPage rows to PUBLISHED (publishedAt = scheduledAt).
  // Lazy import as above.
  cmsScheduledPublishRunner: async () => {
    const { processDueCmsPublications } = await import("../cms/scheduled-publish");
    const out = await processDueCmsPublications(new Date());
    return {
      processedRef: `posts:${out.posts} pages:${out.pages} published:${out.published}`,
      detail: "cms scheduled-publish sweep complete",
    };
  },
  // Wave D: scheduled auto-reorder sweep — runs the ADV-20 reorder
  // engine daily when the merchant opted in (Setting
  // inventory.auto_reorder_enabled + module.inventory_depth gate
  // inside the sweep). Lazy import as above.
  inventoryAutoReorderRunner: async () => {
    const { processScheduledAutoReorder } = await import("../inventory/auto-reorder-sweep");
    const out = await processScheduledAutoReorder();
    return {
      processedRef: `considered:${out.consideredCount} pos:${out.createdPoCount} lines:${out.createdLineCount} skipped:${out.skippedCount}`,
      detail: out.ran ? "auto-reorder sweep complete" : out.reason,
    };
  },
  // ADV-15: customer-login OTP SMS jobs (sms queue, jobKind
  // "auth-otp") delegate here. Lazy import for the same reason as
  // orderOtpSmsSend above.
  authOtpSmsSend: async (job) => {
    const authOtp = await import("../customer-auth/otp");
    return authOtp.processAuthOtpSmsJob(job, { smsProvider: resolveSmsProvider });
  },
  // ADV-13: vendor-login OTP SMS jobs (sms queue, jobKind
  // "vendor-login-otp") delegate here. Lazy import for the same
  // reason as orderOtpSmsSend above.
  vendorLoginOtpSmsSend: async (job) => {
    const vendorOtp = await import("../vendors/portal-otp");
    return vendorOtp.processVendorLoginOtpSmsJob(
      {
        templateKey: job.templateKey,
        recipientRef: job.recipientRef,
        jobKind: "vendor-login-otp",
        vendorId: job.vendorId ?? "",
        otpCode: job.otpCode ?? "",
        idempotencyKey: job.idempotencyKey ?? `vendor-login-otp-${job.vendorId ?? "unknown"}`,
      },
      { smsProvider: resolveSmsProvider },
    );
  },
  // Doc 21 G3-1: return-update SMS jobs (sms queue, jobKind
  // "return-update") delegate here. Lazy import for the same reason
  // as callCenterSmsSend above: the module pulls in Prisma at module
  // top level, and a load failure there must never stop a job from
  // being handled.
  returnUpdateSmsSend: async (job) => {
    const returnNotify = await import("../orders/return-notify");
    return returnNotify.processReturnUpdateSmsJob(job, { smsProvider: resolveSmsProvider });
  },
  // Doc 21 G3-9: back-in-stock SMS jobs (sms queue, jobKind
  // "back-in-stock") delegate here. Lazy import for the same reason
  // as returnUpdateSmsSend above.
  backInStockSmsSend: async (job) => {
    const backInStock = await import("../storefront-ux/back-in-stock-notify");
    return backInStock.processBackInStockSmsJob(job, { smsProvider: resolveSmsProvider });
  },
  // ADV-3: lifecycle email jobs (email-send queue) delegate here.
  // The transport is resolved per job from encrypted Settings via
  // src/email/config.ts — configured → the real Resend adapter,
  // otherwise null and processEmailJob SKIPs honestly. Lazy imports
  // for the same reason as the SMS send paths above: src/email/send
  // pulls in Prisma at module top level.
  emailSend: async (job) => {
    const emailSend = await import("../email/send");
    const emailConfig = await import("../email/config");
    return emailSend.processEmailJob(job, {
      emailTransport: async () => {
        const loaded = await emailConfig.loadEmailTransport();
        return loaded.configured ? loaded.provider : null;
      },
    });
  },
  // Wave 3A: lifecycle Web Push jobs (web-push queue) delegate here.
  // The send path builds the payload at send time and calls the real
  // VAPID sender (Settings notification.web_push.* / env fallback);
  // unconfigured VAPID / no subscriptions SKIP honestly. Lazy import
  // for the same reason as emailSend above: src/platform/push-server
  // pulls in Prisma at module top level.
  pushSend: async (job) => {
    const pushLifecycle = await import("../platform/push-lifecycle");
    return pushLifecycle.processPushJob(job);
  },
  courierProvider: resolveCourierProvider,
  bulkActionsRunner: async (job) => {
    // ADV-10: the registry is Redis-backed — getBulkJobAsync reads
    // through to Redis, so a job registered by the WEB process is
    // findable here in the worker process (before ADV-10 this lookup
    // hit only this process's memory and every cross-process job
    // threw BULK_JOB_NOT_FOUND). The claim inside processBulkJob
    // arbitrates against the route's in-process trigger.
    const bulkJob = await getBulkJobAsync(job.bulkJobId);
    if (bulkJob === undefined) {
      // A job id no store has ever seen cannot be executed here.
      // Throw so the failure is visible (retry / dead-letter), never
      // report a phantom success.
      throw new Error(`BULK_JOB_NOT_FOUND:${job.bulkJobId}`);
    }
    const processed = await processBulkJob(bulkJob, { processor: "bullmq-worker" });
    return { ref: processed.id, status: processed.status };
  },
  // The five runners (src/jobs/runners.ts) — see the header.
  webhookFanout: async (job) => processWebhookDelivery(job.payloadId),
  reportRunner: createReportRunner({ logger: consoleJobLogger }),
  automationRunner: createAutomationRunner({
    smsProvider: resolveSmsProvider,
    logger: consoleJobLogger,
  }),
  importExportRunner: createImportExportRunner(),
  notificationRetryRunner: createNotificationRetryRunner({
    smsProvider: resolveSmsProvider,
    emailProvider: resolveEmailProvider,
    logger: consoleJobLogger,
  }),
};

export type { HandlerDeps };
