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
 *    F3a: a settings/DB ERROR during resolution is no longer folded
 *    into "nothing is configured" — it throws SMS_RESOLVER_ERROR so
 *    the job fails and retries (see trackedSettingsReader).
 *  - emailSend (ADV-3) — the email-send queue's send path is REAL:
 *    processEmailJob in src/email/send.ts renders the lifecycle
 *    templates (order confirmation, staff invite) and calls the
 *    Resend transport resolved from encrypted Settings by
 *    src/email/config.ts (null = not configured → the job SKIPs,
 *    never a simulated send). The legacy emailProvider resolver
 *    below still returns the sandbox adapter ON PURPOSE: its only
 *    consumer is the notification-retry runner, whose contract
 *    expects a simulated "queued" result (see runners.ts).
 *  - courierProvider — resolver (ADV-5). All five providers first
 *    try their REAL adapter behind their Settings-driven resolver
 *    (steadfast / pathao / redx / paperfly / ecourier): when the
 *    provider is enabled AND carries its credentials in encrypted
 *    Settings, bookings/status go to the live API. Unconfigured
 *    steadfast/pathao/redx degrade to the labelled sandbox factory
 *    below; unconfigured paperfly/ecourier throw NO_ADAPTER:<name>
 *    (no sandbox adapter exists for them by design). F3a: a
 *    settings/DB ERROR during resolution throws
 *    COURIER_RESOLVER_ERROR instead of degrading (see
 *    trackedSettingsReader).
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
 * Idempotency / dead-letter stores ARE provided (F3a): the
 * DB-backed PrismaIdempotencyStore / PrismaDeadLetterSink from
 * src/jobs/idempotency-store.ts (JobIdempotency / JobDeadLetter
 * tables), so claims and dead letters survive restarts and are
 * shared across worker processes. The in-memory implementations in
 * handlers.ts remain only as createWorkers' default for tests and
 * local one-process runs.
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
import { PrismaDeadLetterSink, PrismaIdempotencyStore } from "./idempotency-store";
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

/** Error CODE only (first token) — the jobs modules' convention. */
function errorCodeOf(error: unknown): string {
  if (error instanceof Error) {
    const firstToken = error.message.split(":")[0]?.trim();
    return firstToken !== undefined && firstToken !== "" ? firstToken : error.name;
  }
  return "UNKNOWN_ERROR";
}

/**
 * F3a (audit 2026-12-07): UNCONFIGURED vs ERROR are different facts
 * and the resolvers below must not conflate them. The integration
 * resolvers (sms-resolver, steadfast-resolver, …) deliberately
 * fail-soft INTERNALLY — a settings read that throws is swallowed
 * and reads as "not configured" — because their other callers
 * (admin probes) want a diagnosis, not an exception. For the worker
 * that conflation was dangerous: a DB/decrypt failure degraded a
 * real send to the sandbox adapter, whose simulated "queued" result
 * was then recorded as a successful send.
 *
 * The tracked reader restores the distinction WITHOUT changing the
 * resolvers: it behaves exactly like the fail-soft reader (env
 * fallback included), except every underlying throw is first
 * recorded in the tracker and rethrown into the resolver's own
 * swallow. After resolution:
 *  - a provider resolved → return it (the config that built it was
 *    read successfully; a partial failure elsewhere changed nothing
 *    the old code would not also have produced);
 *  - nothing resolved AND the tracker saw an error → the "not
 *    configured" answer cannot be trusted: THROW, so the job fails
 *    and BullMQ retries / dead-letters it — never a sandbox send
 *    dressed as a real one;
 *  - nothing resolved and no error → genuinely unconfigured: the
 *    documented sandbox fallback applies.
 */
interface ResolverErrorTracker {
  error: unknown;
}

function trackedSettingsReader(
  tracker: ResolverErrorTracker,
  category: "sms" | "courier",
): {
  getSetting: (key: string) => Promise<string | null>;
  getProviderSecrets: (provider: string) => Promise<Record<string, string>>;
} {
  return {
    getSetting: async (key) => {
      try {
        const settings = await import("../lib/settings");
        const value = await settings.getSetting(key);
        if (value !== null && value !== "") return value;
      } catch (error) {
        tracker.error ??= error;
        throw error;
      }
      const envName = ENV_FALLBACK[key];
      if (envName !== undefined) {
        const envValue = process.env[envName];
        if (envValue !== undefined && envValue !== "") return envValue;
      }
      return null;
    },
    getProviderSecrets: async (provider) => {
      try {
        const settings = await import("../lib/settings");
        return await settings.getIntegrationConfigWithSecrets(category, provider);
      } catch (error) {
        tracker.error ??= error;
        throw error;
      }
    },
  };
}

async function resolveSmsProvider(providerName: string | null): Promise<SmsProvider> {
  // ADV-2: a configured real gateway wins. The resolver + settings
  // service load lazily (the Prisma landmine note above applies to
  // both). F3a: only a genuinely UNCONFIGURED resolution degrades
  // to the sandbox adapter below — a resolver/settings ERROR throws
  // (see trackedSettingsReader), failing the job for retry instead
  // of recording a simulated send as a real one.
  const tracker: ResolverErrorTracker = { error: null };
  let resolved: Awaited<
    ReturnType<typeof import("../integrations/sms-resolver").resolveConfiguredSmsProvider>
  > = null;
  try {
    const resolver = await import("../integrations/sms-resolver");
    resolved = await resolver.resolveConfiguredSmsProvider(
      trackedSettingsReader(tracker, "sms"),
      providerName,
    );
  } catch (error) {
    tracker.error ??= error;
  }
  if (resolved !== null) return resolved.provider;
  if (tracker.error !== null) {
    throw new Error(`SMS_RESOLVER_ERROR:${errorCodeOf(tracker.error)}`);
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

const LIVE_COURIER_PROVIDERS: readonly CourierProviderName[] = [
  "steadfast",
  "pathao",
  "redx",
  "paperfly",
  "ecourier",
];

/**
 * Resolve the LIVE adapter for one courier provider through its
 * Settings-driven resolver, using the F3a tracked reader. Returns
 * null only for a genuinely unconfigured provider; a settings/DB
 * error recorded by the tracker is the caller's to act on.
 */
async function resolveLiveCourier(
  provider: CourierProviderName,
  tracker: ResolverErrorTracker,
): Promise<CourierProvider | null> {
  const reader = trackedSettingsReader(tracker, "courier");
  switch (provider) {
    case "steadfast": {
      const resolver = await import("../integrations/steadfast-resolver");
      const resolved = await resolver.resolveSteadfastCourier(reader);
      return resolved?.provider ?? null;
    }
    case "pathao": {
      const resolver = await import("../integrations/pathao-resolver");
      const resolved = await resolver.resolvePathaoCourier(reader);
      return resolved?.provider ?? null;
    }
    case "redx": {
      const resolver = await import("../integrations/redx-resolver");
      const resolved = await resolver.resolveRedxCourier(reader);
      return resolved?.provider ?? null;
    }
    case "paperfly": {
      const resolver = await import("../integrations/paperfly-resolver");
      const resolved = await resolver.resolvePaperflyCourier(reader);
      return resolved?.provider ?? null;
    }
    case "ecourier": {
      const resolver = await import("../integrations/ecourier-resolver");
      const resolved = await resolver.resolveEcourierCourier(reader);
      return resolved?.provider ?? null;
    }
    default:
      return null;
  }
}

async function resolveCourierProvider(provider: CourierProviderName): Promise<CourierProvider> {
  if ((LIVE_COURIER_PROVIDERS as readonly string[]).includes(provider)) {
    // ADV-5: a configured live adapter wins for all five providers.
    // F3a: only a genuinely UNCONFIGURED resolution degrades — to
    // the labelled sandbox adapter for steadfast/pathao/redx, and
    // to the NO_ADAPTER throw for paperfly/ecourier, which have no
    // sandbox adapter by design. A resolver/settings ERROR throws
    // COURIER_RESOLVER_ERROR (see trackedSettingsReader): the job
    // fails and retries instead of recording a simulated booking.
    const tracker: ResolverErrorTracker = { error: null };
    let resolved: CourierProvider | null = null;
    try {
      resolved = await resolveLiveCourier(provider, tracker);
    } catch (error) {
      tracker.error ??= error;
    }
    if (resolved !== null) return resolved;
    if (tracker.error !== null) {
      throw new Error(
        `COURIER_RESOLVER_ERROR:${provider}:${errorCodeOf(tracker.error)}`,
      );
    }
    if (provider === "paperfly" || provider === "ecourier") {
      throw new Error(`NO_ADAPTER:${provider}`);
    }
    return createSandboxCourierProvider(provider as SandboxCourierProvider);
  }
  if ((SANDBOX_COURIER_PROVIDERS as readonly string[]).includes(provider)) {
    return createSandboxCourierProvider(provider as SandboxCourierProvider);
  }
  // No adapter of any kind exists for this provider. Throwing fails
  // the job honestly so BullMQ retries and dead-letters it — never
  // fake a booking.
  throw new Error(`NO_ADAPTER:${provider}`);
}

/* ------------------------------------------------------------------ */
/* Assembled deps for the worker entrypoint                            */
/* ------------------------------------------------------------------ */

export const workerDeps: WorkerRuntimeDeps = {
  logger: consoleJobLogger,
  // F3a: durable idempotency + dead-letter stores (JobIdempotency /
  // JobDeadLetter tables, src/jobs/idempotency-store.ts). Before
  // this, createWorkers defaulted both to the in-memory
  // implementations — records vanished on restart and were never
  // shared between worker processes.
  idempotencyStore: new PrismaIdempotencyStore(),
  deadLetterSink: new PrismaDeadLetterSink(),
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
  // Phase 3: programme sweep — points expiry + 30/7-day warnings,
  // referral / affiliate / vendor commission maturation, bounded
  // claim-per-row batches with deduped notices
  // (src/jobs/programme-sweeps.ts). Lazy import as above.
  programmeSweepRunner: async () => {
    const { processProgrammeSweeps } = await import("./programme-sweeps");
    const out = await processProgrammeSweeps(new Date());
    return {
      processedRef:
        `expired:${out.pointsExpiry.expiredPoints} warnings:${out.expiryWarnings.notices} ` +
        `referrals:${out.referralMaturation.matured} affiliates:${out.affiliateMaturation.matured} ` +
        `vendorLines:${out.vendorMaturation.matured}`,
      detail: "programme sweep complete",
    };
  },
  // Phase 3: programme-notice SMS send path (jobKind
  // "programme-notice") — recipient/locale/store name resolved at
  // send time in src/jobs/programme-notice.ts. Lazy import as above.
  programmeSmsSend: async (job) => {
    const programmeNotice = await import("./programme-notice");
    return programmeNotice.processProgrammeSmsJob(job, {
      smsProvider: resolveSmsProvider,
    });
  },
  // Phase 3: programme_notice email send path — same module, real
  // transport from Settings exactly like emailSend below.
  programmeEmailSend: async (job) => {
    const programmeNotice = await import("./programme-notice");
    const emailConfig = await import("../email/config");
    return programmeNotice.processProgrammeEmailJob(job, {
      emailTransport: async () => {
        const loaded = await emailConfig.loadEmailTransport();
        return loaded.configured ? loaded.provider : null;
      },
    });
  },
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
