// BullMQ queue contracts — Step 17/22/26/31 jobs.
// Slow/external work must go through these queues, never block a request.
// This file defines queue names, job payload types, and retry policy only.
// Workers that call real SMS/email/courier/payment APIs are implemented in
// the jobs worker process ( separate deployment ), using the adapters in
// src/integrations. Payloads must never contain a secret or a full phone
// number in plain text in logs — use masked refs / ids only.
//
// =====================================================================
// QUEUE INVENTORY — ADV-10 audit (doc 22 §ADV-10, doc 21 G3-12)
// Status of every queue as of the ADV-10 wave. "Producer" = code that
// enqueues real jobs today; "consumer" = the handler/runner wired in
// src/jobs/worker-deps.ts. A queue can be fully wired and still wait
// unconsumed in production: no worker host runs yet (doc 21 G2 — the
// VPS lands after development completes), so "live" below means the
// code path is real end to end, not that a daemon is running.
//
//  queue                  producer(s)                              consumer                                   status
//  ---------------------  ---------------------------------------  -----------------------------------------  ------------------
//  sms-send               src/orders/otp.ts (order-otp),           handlers.ts sms + worker-deps delegated    LIVE
//                         src/orders/return-notify.ts              send paths (otp / callcenter / return /
//                         (return-update), src/callcenter/         back-in-stock); generic jobKind-less
//                         automation.ts (callcenter-automation),   branch = handlers.ts generic path
//                         src/storefront-ux/back-in-stock-
//                         notify.ts (back-in-stock)
//  email-send             src/email/send.ts enqueueEmailJob        handlers.ts email -> worker-deps           LIVE
//                         (checkout confirmation, staff invite,    emailSend -> src/email/send.ts
//                         scheduled report delivery; automation    processEmailJob (real Resend transport
//                         send_email effects reuse it)             from Settings, honest skip unconfigured)
//  web-push               src/platform/push-lifecycle.ts           handlers.ts webPush -> worker-deps         LIVE (wave 3A)
//                         enqueueOrderStatusPush (order lifecycle  pushSend -> push-lifecycle.ts
//                         seam in src/orders/repository.ts,        processPushJob (real VAPID sender
//                         SHIPPED / DELIVERED / CANCELLED)           from src/platform/push-server.ts,
//                                                                      honest skip unconfigured / no subs)
//  courier-booking        RETIRED (doc 23 wave 54-6): the queue     —                                        RETIRED
//                         never had a producer in its entire life —
//                         booking is synchronous in the admin
//                         shipments route via the same adapters and
//                         the stub handler only resolved a provider
//                         and logged. Queue name, handler, worker
//                         records and catalogue entry removed;
//                         booking itself is unchanged.
//  courier-status-sync    NONE — statuses arrive via provider      handlers.ts courierSync (real              CONSUMER-ONLY
//                         webhooks (Steadfast webhook ->           provider.getStatus call)
//                         src/courier/order-sync.ts) directly;
//                         a future worker-host poller/cron is
//                         the producer that will feed this queue
//  webhook-delivery       ADV-26 — src/webhooks/dispatch.ts       worker-deps webhookFanout ->           LIVE
//                         fans the lifecycle emit seam out to      src/webhooks/deliver.ts
//                         WebhookEndpoint rows, writes a durable   processWebhookDelivery (real: signed
//                         WebhookDelivery per endpoint and         POST, DB retry state machine
//                         enqueues { event, payloadId: deliveryId } 1m/10m/1h/6h -> DEAD, admin log)
//  import-export          NONE — admin catalog import/export       runners.ts createImportExportRunner        CONSUMER-ONLY
//                         routes run the same catalog services     (real for products; orders/customers
//                         synchronously (preview -> confirm,       throw UNSUPPORTED_ENTITY)
//                         streamed CSV export); this queue is
//                         the async path for future large files
//  report-generation      NONE — the report builder + exports      runners.ts createReportRunner (real:       CONSUMER-ONLY
//                         run synchronously in the admin routes;   computed-summary ref over DB rows;
//                         scheduled reports ride email-send        no result/file store exists)
//                         (src/reports/schedule-delivery.ts
//                         builds the CSV at send time)
//  notification-retry     src/jobs/notification-failures.ts        runners.ts createNotificationRetryRunner   LIVE (ADV-10)
//                         (ADV-10: the worker handlers record a    (re-drives FAILED rows; "sent" ->
//                         FAILED NotificationLog row + enqueue     SENT, sandbox "queued" -> QUEUED)
//                         this job when a direct notification
//                         send exhausts its origin queue)
//  abandoned-cart-        NONE — follow-ups run through            handlers.ts abandonedCart — since          DORMANT-DUPLICATE
//  followup               automation-run (ADV-7 checkout.          ADV-10 returns "skipped" and queues        (no producer;
//                         abandoned producers + rules execute      nothing (it previously claimed a           handler honest)
//                         the real SMS/email effects there)        follow-up was queued — phantom success)
//  automation-run         src/automation/producers.ts              runners.ts createAutomationRunner          LIVE
//                         emitAutomationEvent from the order /     (rule eval + ADV-7 real send_sms /
//                         checkout / inventory funnels             send_email effects + run logs)
//  bulk-actions           app/api/v1/admin/orders bulk POST via    handlers.ts bulkActions -> worker-deps     LIVE (ADV-10:
//                         src/jobs/bulk-actions.ts                 bulkActionsRunner -> processBulkJob        dual trigger +
//                         triggerBulkJobProcessing (BullMQ         (registry read via getBulkJobAsync)        Redis registry)
//                         dispatch + in-process trigger; the
//                         claim in processBulkJob runs it once)
//  subscription-          NONE yet — the worker entrypoint is to     handlers.ts subscriptions -> worker-deps  WIRED, AWAITS
//  generation             enqueue a repeatable sweep job (see       subscriptionRunner -> src/subscriptions/  SCHEDULER
//                         src/subscriptions/generate.ts header)      generate.ts processDueSubscriptions
//                         Pickup OTP SMS rides sms-send with jobKind "pickup-otp"
//                         (producer + send path: src/orders/pickup-otp.ts,
//                         delegated in handlers.ts like order-otp).
//  order-auto-cancel      NONE yet — same entrypoint-scheduler     handlers.ts orderAutoCancel -> worker-deps  WIRED, AWAITS
//                         gap as subscription-generation          orderAutoCancelRunner -> src/orders/       SCHEDULER
//                                                                   auto-cancel.ts processStaleUnpaidOrders
//  report-schedules       NONE yet — same entrypoint-scheduler     handlers.ts reportSchedules -> worker-deps  WIRED, AWAITS
//                         gap; admin run-due route is the manual   reportScheduleRunner -> src/reports/        SCHEDULER
//                         trigger until the scheduler lands        schedules.ts processDueReportSchedules
//  cms-scheduled-publish  worker entrypoint repeatable job         handlers.ts cmsScheduledPublish ->         LIVE
//                         (scripts/worker.ts, every 5 minutes)     worker-deps cmsScheduledPublishRunner ->
//                                                                    src/cms/scheduled-publish.ts
//                                                                    processDueCmsPublications (flips due
//                                                                    SCHEDULED CmsPost/CmsPage rows to
//                                                                    PUBLISHED, publishedAt = scheduledAt)
//  inventory-auto-        worker entrypoint repeatable job         handlers.ts inventoryAutoReorder ->      LIVE
//  reorder                (scripts/worker.ts, daily)               worker-deps inventoryAutoReorderRunner
//                                                                    -> src/inventory/auto-reorder-sweep.ts
//                                                                    processScheduledAutoReorder (opt-in
//                                                                    Setting inventory.auto_reorder_enabled;
//                                                                    runs runAutoReorder -> DRAFT POs only)
//
//  programme-sweeps       worker entrypoint repeatable job         handlers.ts programmeSweep ->          LIVE
//                         (scripts/worker.ts, every 6 hours)       worker-deps programmeSweepRunner ->
//                                                                    src/jobs/programme-sweeps.ts
//                                                                    processProgrammeSweeps (points
//                                                                    expiry + 30/7-day warnings,
//                                                                    referral / affiliate / vendor
//                                                                    commission maturation; bounded,
//                                                                    claim-per-row, notices deduped)
//  sms-send / email-send  programme notices (Phase 3): producers   handlers.ts programme-notice branches  LIVE
//  (programme-notice      src/loyalty/notifications.ts +           -> src/jobs/programme-notice.ts
//   flavour)              src/vendors/notifications.ts via         send paths (recipient + locale +
//                         src/jobs/programme-notice.ts             store name resolved at send time)
//
// Cross-cutting honesty notes:
//  - Notification failure recording (notification-retry's input)
//    covers the DIRECT send seams in handlers.ts only. The delegated
//    SMS flavours keep their own failure records (call-center
//    dead-letter timeline rows, BullMQ dead-letter entries) and are
//    not re-driven by the generic retry runner — their recipientRef
//    is an entity id, not a sendable ref.
//  - Idempotency + dead-letter stores are DB-backed in the worker
//    assembly since F3a (worker-deps.ts wires PrismaIdempotencyStore
//    / PrismaDeadLetterSink over the JobIdempotency / JobDeadLetter
//    tables); the in-memory implementations in handlers.ts remain
//    only as createWorkers' default for tests / local runs.
// =====================================================================

export const QUEUE_NAMES = {
  sms: "sms-send",
  email: "email-send",
  courierSync: "courier-status-sync",
  webhook: "webhook-delivery",
  importExport: "import-export",
  report: "report-generation",
  notificationRetry: "notification-retry",
  abandonedCart: "abandoned-cart-followup",
  automation: "automation-run",
  bulkActions: "bulk-actions",
  subscriptions: "subscription-generation",
  orderAutoCancel: "order-auto-cancel",
  reportSchedules: "report-schedules",
  webhookSweep: "webhook-delivery-sweep",
  webPush: "web-push",
  cmsScheduledPublish: "cms-scheduled-publish",
  inventoryAutoReorder: "inventory-auto-reorder",
  programmeSweep: "programme-sweeps",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export interface JobRetryPolicy {
  attempts: number;
  backoffSeconds: number;
}

export const DEFAULT_RETRY: JobRetryPolicy = { attempts: 3, backoffSeconds: 30 };
export const COURIER_RETRY: JobRetryPolicy = { attempts: 5, backoffSeconds: 60 };

export interface SmsJob {
  orderId?: string;
  templateKey: string;
  recipientRef: string;
  /**
   * C4 call-center automation jobs ride this same queue + payload
   * (jobKind === "callcenter-automation"); the SMS handler delegates
   * them to the automation send path (HandlerDeps.callCenterSmsSend).
   * The payload carries ids only — the recipient phone is resolved
   * from the DB at send time, never stored on the job.
   *
   * O3 order-OTP jobs (jobKind === "order-otp") delegate the same way
   * to HandlerDeps.orderOtpSmsSend (src/orders/otp.ts). Their payload
   * is ids-only EXCEPT otpCode below — see its comment.
   */
  jobKind?: "callcenter-automation" | "order-otp" | "return-update" | "back-in-stock" | "auth-otp" | "vendor-login-otp" | "pickup-otp" | "programme-notice";
  /** Programme-notice flavour (jobKind === "programme-notice",
   *  Phase 3): loyalty / affiliate / vendor notices produced by
   *  src/jobs/programme-notice.ts. Ids + display vars only — the
   *  recipient phone/email and locale are resolved from the DB at
   *  send time, never carried on the job. `noticeVars` holds only
   *  customer-facing display values (points, poisha amounts, dates,
   *  order/sub-order numbers, product name, decision + reason);
   *  never log it. */
  noticeKind?: string;
  recipientType?: "customer" | "affiliate" | "vendor" | "admin" | "b2b";
  noticeVars?: Record<string, string | number>;
  /** Vendor-login OTP flavour marker (jobKind === "vendor-login-otp",
   *  ADV-13): the Vendor row id; the phone is resolved from the DB at
   *  send time (src/vendors/portal-otp.ts). */
  vendorId?: string;
  /** Order-OTP flavour marker (jobKind === "order-otp"). */
  purpose?: "order_otp" | "pickup_otp";
  /**
   * Return-update flavour (jobKind === "return-update", doc 17 O7-2):
   * produced by src/orders/return-notify.ts whenever a return changes
   * status. `returnId` + `status` say what changed; `phone` is the
   * recipient number RESOLVED SERVER-SIDE from the Order row at
   * enqueue time — it is never accepted from client input. (This is a
   * deliberate, documented exception to the ids-only habit above: a
   * return can belong to a guest order whose phone exists only on the
   * Order row, and the worker's send path needs the number on the job
   * until a return-specific send handler resolves it from the DB the
   * way the OTP path does. The file-header rule still holds: the
   * number is never written to logs.)
   */
  returnId?: string;
  /** The return's new status (REQUESTED / APPROVED / RECEIVED / EXCHANGED / …). */
  status?: string;
  /** Human order number (ORD-YYYYMMDD-NNNN) for the return-update
   *  message text — resolved server-side by the producer from the
   *  Order row, like `phone`. Jobs enqueued before this field existed
   *  omit it; the send path falls back to the DB. */
  orderNo?: string;
  /**
   * Back-in-stock flavour (jobKind === "back-in-stock", doc 21 G3-9):
   * produced by src/storefront-ux/back-in-stock-notify.ts when a
   * variant's availability crosses 0 -> positive and a signup is
   * waiting. `signupId` is the BackInStockSignup row (also the
   * recipientRef); `phone` is the signup's number, copied from the DB
   * row by the producer — the send path re-reads the row and stamps
   * notifiedAt after a successful send.
   */
  signupId?: string;
  productId?: string;
  /** Recipient phone for a return-update job — see returnId above. */
  phone?: string;
  /**
   * The 6-digit code for an order-OTP job. This is the ONE payload
   * field that carries a secret-shaped value, by necessity: the DB
   * stores only the code's SHA-256 hash, so the job is the only
   * channel that can deliver the plaintext to the worker's send path.
   * It is single-use and dies 10 minutes after issue. It must NEVER
   * be logged — handlers log templateKey / recipientRef / messageId
   * only, and the OTP send path re-validates the code against the
   * stored hash at send time (a re-issue supersedes older jobs,
   * which then skip instead of sending a dead code).
   */
  otpCode?: string;
  /**
   * Language wave L2 (audit 03 F1): the request/visitor locale
   * captured by the producer when no stored recipient locale exists
   * yet (customer-login OTP for a phone with no account). Send paths
   * prefer the recipient's STORED locale (Order.locale /
   * Customer.locale) and use this only as the next fallback, then
   * "bn". Jobs enqueued before this field existed omit it.
   */
  locale?: string;
  /** Automation flavour: NO_ANSWER_SMS / CALLBACK_REMINDER_SMS / RESCUE_SMS. */
  automationKind?: string;
  /** CallTask id the automation belongs to. */
  taskId?: string;
  /** The AUTO_SMS_SCHEDULED CallLogEntry id — the send's idempotency anchor. */
  decisionLogId?: string;
  /** ISO time the send was scheduled for. */
  runAt?: string;
  /** Stable dedupe key (also used as the BullMQ jobId by the producer). */
  idempotencyKey?: string;
}
export interface EmailJob {
  orderId?: string;
  templateKey: string;
  recipientRef: string;
  /** Stable dedupe key (also used as the BullMQ jobId by the producer). */
  idempotencyKey?: string;
  /**
   * Staff-invite flavour (templateKey === "staff_invite", ADV-3):
   * produced by src/email/send.ts from the staff invite routes. The
   * recipient address, the invitee's name/role and the RAW invite
   * link ride on the payload — the link because only the token's
   * SHA-256 hash is ever stored, so the job is the only channel that
   * can carry it to the worker (the otpCode precedent above). None of
   * these fields is ever logged. Order-confirmation jobs carry ids
   * only; their recipient is resolved from the Customer row at send
   * time.
   */
  toEmail?: string;
  inviteLink?: string;
  inviteeName?: string;
  roleName?: string;
  /** Invite expiry (ISO) — rendered into the invite email. */
  expiresAt?: string;
  /**
   * Scheduled-report flavour (templateKey === "report_delivery",
   * ADV-8): produced by src/reports/schedule-delivery.ts. Ids + the
   * covered period only — the send path rebuilds the CSV from the
   * saved definition at send time and attaches it. `toEmail` carries
   * the recipient (one job per recipient).
   */
  reportId?: string;
  scheduleId?: string;
  /** Covered period, Dhaka YYYY-MM-DD bounds. */
  reportPeriodFrom?: string;
  reportPeriodTo?: string;
  /**
   * Automation-notice flavour (templateKey === "automation_notice"):
   * produced by the automation send_email action when a rule fires
   * against an order. The subject + body are MERCHANT-AUTHORED in the
   * rule's action config — no template renders them, so they ride on
   * the payload (the staff-invite precedent above: payload-only
   * content the send path cannot rebuild from stored state). The
   * recipient is still resolved from the order's Customer row at send
   * time, never stored on the job; `orderId` (mirrored in
   * `recipientRef`) names the order. Neither field is ever logged.
   */
  noticeSubject?: string;
  noticeText?: string;
  /**
   * automation_notice only: the optional English pair from the rule
   * action (language wave L6, audit 03 F10). The send path picks the
   * pair whole when the recipient's resolved locale is English and
   * both fields are non-blank; otherwise the primary pair above is
   * sent, as before. Never logged, like the primary pair.
   */
  noticeSubjectEn?: string;
  noticeTextEn?: string;
  /** Programme-notice flavour (templateKey === "programme_notice",
   *  Phase 3): same contract as SmsJob.noticeKind above — rendered
   *  at send time by src/jobs/programme-notice.ts, recipient
   *  resolved from the DB. Never logged. */
  noticeKind?: string;
  recipientType?: "customer" | "affiliate" | "vendor" | "admin" | "b2b";
  noticeVars?: Record<string, string | number>;
}
export interface WebhookJob { event: string; payloadId: string; }

/**
 * Web Push lifecycle job (wave 3A): produced by
 * src/platform/push-lifecycle.ts from the order-transition seam in
 * src/orders/repository.ts (SHIPPED / DELIVERED / CANCELLED — the
 * lifecycle email set). Ids only: the send path
 * (processPushJob) re-reads the order for its number / tracking id
 * and the customer's stored PushSubscription rows at send time —
 * subscription keys never ride on a job. `templateKey` is a
 * PushTemplateKey from src/platform/push.ts (order_shipped /
 * order_delivered / order_cancelled). `idempotencyKey` doubles as
 * the BullMQ jobId (the EmailJob precedent), so one (order, status)
 * transition can never enqueue two pushes.
 */
export interface PushJob {
  orderId: string;
  customerId: string;
  templateKey: string;
  recipientRef: string;
  /** Stable dedupe key (also used as the BullMQ jobId by the producer). */
  idempotencyKey?: string;
}

/**
 * Subscription generation sweep (ADV-18 remainder): ONE job asks the
 * worker to generate orders for every subscription whose nextRunAt is
 * due (src/subscriptions/generate.ts processDueSubscriptions). The
 * payload carries no subscription ids — the sweep reads the due set
 * from the DB, so a delayed or repeated sweep can never double-create
 * (each cycle's order carries a deterministic idempotency key derived
 * from the subscription + the scheduled run instant).
 * `sweepKey` is the idempotency ref for the job itself (e.g. the
 * scheduled tick's ISO timestamp or a repeatable-job id).
 */
export interface SubscriptionJob { sweepKey: string; }

/**
 * Stale-unpaid auto-cancel sweep (ADV-1 remainder, wave 52): ONE job
 * asks the worker to cancel PENDING + unpaid orders older than
 * orders.auto_cancel.hours (src/orders/auto-cancel.ts
 * processStaleUnpaidOrders). Opt-in via orders.auto_cancel.enabled —
 * the sweep is a no-op unless staff turned it on. `sweepKey` is the
 * job idempotency ref, same convention as SubscriptionJob.
 */
export interface OrderAutoCancelJob { sweepKey: string; }

/**
 * Scheduled report delivery sweep (ADV-8 remainder, wave 52): ONE job
 * asks the worker to deliver every due report schedule
 * (src/reports/schedules.ts processDueReportSchedules — schedules live
 * in the reports.schedules Setting doc and point at saved report
 * definitions; delivery enqueues report_delivery email jobs).
 * `sweepKey` is the job idempotency ref, same convention as above.
 */
export interface ReportScheduleJob { sweepKey: string; }

/**
 * Webhook delivery recovery sweep (doc 23 wave 54-4): ONE job asks
 * the worker to re-enqueue FAILED webhook deliveries whose stored
 * nextRetryAt has passed (src/webhooks/sweep.ts
 * sweepStaleWebhookDeliveries). DEAD deliveries are never swept —
 * they need a staff redeliver. `sweepKey` is the job idempotency
 * ref, same convention as the other sweeps.
 */
export interface WebhookSweepJob { sweepKey: string; }

/**
 * CMS scheduled-publish sweep (audit doc 36, wave 4E): ONE job asks
 * the worker to publish every CMS row whose scheduled time has come
 * (src/cms/scheduled-publish.ts processDueCmsPublications — CmsPost
 * + CmsPage rows with status SCHEDULED and scheduledAt <= now flip
 * to PUBLISHED with publishedAt = scheduledAt). `sweepKey` is the
 * job idempotency ref, same convention as the other sweeps.
 */
export interface CmsScheduledPublishJob { sweepKey: string; }

/**
 * Scheduled auto-reorder sweep (Wave D): ONE job asks the worker to
 * run the ADV-20 reorder engine once (src/inventory/auto-reorder-
 * sweep.ts processScheduledAutoReorder — the same runAutoReorder()
 * the admin manual trigger calls, gated by the
 * inventory.auto_reorder_enabled Setting + module.inventory_depth).
 * DRAFT purchase orders only; the engine dedupes against open POs,
 * so a repeated sweep never double-creates. `sweepKey` is the job
 * idempotency ref, same convention as the other sweeps.
 */
export interface InventoryAutoReorderJob { sweepKey: string; }

/**
 * Programme sweep (Phase 3): ONE job asks the worker to run the
 * loyalty/affiliate/vendor scheduled sweeps — points expiry,
 * expiry warnings (30/7 days), referral maturation, affiliate
 * commission maturation, vendor commission maturation
 * (src/jobs/programme-sweeps.ts processProgrammeSweeps). Bounded
 * batches + per-row status claims make a repeated sweep a no-op
 * for work already done. `sweepKey` is the job idempotency ref,
 * same convention as the other sweeps. Scheduled repeatable
 * (every 6h) by the worker entrypoint.
 */
export interface ProgrammeSweepJob { sweepKey: string; }
