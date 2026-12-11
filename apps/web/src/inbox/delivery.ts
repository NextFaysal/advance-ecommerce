/**
 * Inbox delivery lifecycle — W7 (2026-12-11 inbox programme):
 * delivery/read receipts, bounded send retry, channel health cache.
 *
 * RECEIPTS: Meta sends delivery/read events on the same webhook as
 * messages (Messenger/Instagram `delivery`/`read` messaging events,
 * WhatsApp `value.statuses[]`). Before W7 they were parsed away and
 * ignored, so an outbound row's deliveryStatus never moved past SENT
 * (or null). parseDeliveryReceipts() is pure; applyDeliveryReceipts()
 * writes through an injectable store (default: Prisma, lazy-imported
 * so this module stays DB-free for tests — same pattern as
 * automation.ts / comments.ts). Status precedence is monotonic:
 * QUEUED < SENT < DELIVERED < READ; a stale DELIVERED never
 * downgrades READ, and FAILED never overwrites DELIVERED/READ (a
 * later DELIVERED/READ may still supersede FAILED — Meta can emit a
 * spurious failure before the real receipt). Watermark receipts
 * (Messenger read/delivery without mids) mark every outbound message
 * in the thread sent at-or-before the watermark.
 *
 * RETRY: there is NO BullMQ queue/worker in the web app (grep: no
 * Queue/Worker construction; the bice install is Vercel-only with no
 * worker process), so a queued retry would be a job nobody consumes —
 * a fake "will retry". Instead the reply route retries IN-PROCESS,
 * bounded: up to 2 retries (3 attempts) with backoff, ONLY for
 * transient failures (network error / HTTP 5xx / Meta internal-error
 * codes 1+2, which are Meta's 500-class "unknown"/"temporarily
 * unavailable"). 4xx provider rejects (24h window, bad recipient,
 * template errors, rate limits) are NEVER retried — Meta already
 * gave a definitive answer. At-least-once caveat: a network failure
 * can occur after Meta accepted the message, so a retry can in
 * principle duplicate a customer-visible message; that is the honest
 * trade-off of retrying at all, bounded to 2 retries. A persist
 * failure after provider success is NOT a MetaSendError and is never
 * retried (the message DID leave; retrying would double-send).
 *
 * FAILED ROWS: persistFailedSend() below is ready and tested but the
 * reply route deliberately does NOT call it yet: the inbox UI does
 * not render deliveryStatus (store.rowToMessage does not expose it),
 * so a persisted FAILED row would render as an ordinary sent bubble —
 * exactly the fake-sent appearance this codebase forbids. The route
 * returns 502 + attempts and logs instead. When the UI wave exposes
 * deliveryStatus/sendAttempts and renders FAILED distinctly, the
 * route flips one call to persistFailedSend().
 *
 * HEALTH: getChannelHealth() reuses channel-health.ts
 * testMetaChannel() per channel + diagnoseMetaChannels() for the
 * configured bit, cached 5 minutes in-process (concurrent callers
 * share one in-flight check). No token material is ever returned:
 * detail is channel-health's scrubbed bilingual text, configured/ok
 * are booleans.
 */
import { randomUUID } from "node:crypto";
import type { Conversation, InboxChannel } from "./types";

/* ------------------------------------------------------------------ */
/* Delivery status model                                               */
/* ------------------------------------------------------------------ */

export type DeliveryStatus = "QUEUED" | "SENT" | "DELIVERED" | "READ" | "FAILED";

const STATUS_RANK: Record<DeliveryStatus, number> = {
  QUEUED: 0,
  SENT: 1,
  // FAILED ranks with SENT: DELIVERED/READ receipts may supersede it,
  // a stale SENT may not, and FAILED itself never overwrites a
  // confirmed DELIVERED/READ (handled explicitly below).
  FAILED: 1,
  DELIVERED: 2,
  READ: 3,
};

function asDeliveryStatus(value: string | null | undefined): DeliveryStatus | null {
  return value === "QUEUED" || value === "SENT" || value === "DELIVERED" ||
    value === "READ" || value === "FAILED"
    ? value
    : null;
}

/** Monotonic precedence: may `next` replace `current`? Pure. */
export function shouldApplyDeliveryStatus(
  current: string | null | undefined,
  next: DeliveryStatus,
): boolean {
  const cur = asDeliveryStatus(current);
  if (cur === null) return true; // legacy rows carry null until first receipt
  if (cur === next) return false;
  if (next === "FAILED") return cur === "QUEUED" || cur === "SENT";
  if (cur === "FAILED") return next === "DELIVERED" || next === "READ";
  return STATUS_RANK[next] > STATUS_RANK[cur];
}

/** Statuses a watermark update may move FROM, per target status. */
function watermarkFromStatuses(next: DeliveryStatus): (string | null)[] {
  if (next === "READ") return [null, "QUEUED", "SENT", "DELIVERED"];
  if (next === "DELIVERED") return [null, "QUEUED", "SENT"];
  return [null, "QUEUED"];
}

/* ------------------------------------------------------------------ */
/* Receipt parsing (pure)                                              */
/* ------------------------------------------------------------------ */

export interface DeliveryReceiptEvent {
  channel: InboxChannel;
  status: DeliveryStatus;
  /** Platform message id (per-message receipt). */
  externalMessageId?: string;
  /** Customer thread id — set on watermark receipts. */
  externalThreadId?: string;
  /** Watermark receipts: outbound messages sent at-or-before this. */
  watermark?: Date;
  /** WhatsApp failed receipts: provider error code/title, when sent. */
  errorCode?: string;
  errorTitle?: string;
  occurredAt?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function dateFromMs(value: unknown): Date | undefined {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? new Date(n) : undefined;
}

function dateFromSeconds(value: unknown): Date | undefined {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : undefined;
}

const WHATSAPP_STATUS_MAP: Record<string, DeliveryStatus> = {
  sent: "SENT",
  delivered: "DELIVERED",
  read: "READ",
  // Voice-note "played" is the read equivalent.
  played: "READ",
  failed: "FAILED",
};

/**
 * Any Meta webhook payload -> the delivery/read receipts it carries.
 * Message/comment events yield nothing here (meta-channels.ts /
 * comments.ts own those); unknown families/statuses are ignored.
 */
export function parseDeliveryReceipts(payload: unknown): DeliveryReceiptEvent[] {
  const root = asRecord(payload);
  if (!root) return [];
  const object = str(root.object);
  const out: DeliveryReceiptEvent[] = [];

  if (object === "whatsapp_business_account") {
    for (const entry of asArray(root.entry)) {
      for (const changeRaw of asArray(asRecord(entry)?.changes)) {
        const value = asRecord(asRecord(changeRaw)?.value);
        for (const statusRaw of asArray(value?.statuses)) {
          const s = asRecord(statusRaw);
          if (!s) continue;
          const id = str(s.id);
          const status = WHATSAPP_STATUS_MAP[str(s.status).toLowerCase()];
          if (!id || !status) continue;
          const firstError = asRecord(asArray(s.errors)[0]);
          const occurredAt = dateFromSeconds(s.timestamp);
          out.push({
            channel: "WHATSAPP",
            status,
            externalMessageId: id,
            externalThreadId: str(s.recipient_id) || undefined,
            ...(firstError
              ? {
                  errorCode:
                    typeof firstError.code === "number" || typeof firstError.code === "string"
                      ? String(firstError.code)
                      : undefined,
                  errorTitle: str(firstError.title) || str(firstError.message) || undefined,
                }
              : {}),
            ...(occurredAt ? { occurredAt: occurredAt.toISOString() } : {}),
          });
        }
      }
    }
    return out;
  }

  if (object === "page" || object === "instagram") {
    const channel: InboxChannel = object === "page" ? "MESSENGER" : "INSTAGRAM";
    for (const entry of asArray(root.entry)) {
      for (const eventRaw of asArray(asRecord(entry)?.messaging)) {
        const event = asRecord(eventRaw);
        if (!event) continue;
        const senderId = str(asRecord(event.sender)?.id);
        const occurredAt = dateFromMs(event.timestamp);
        const base = {
          channel,
          externalThreadId: senderId || undefined,
          ...(occurredAt ? { occurredAt: occurredAt.toISOString() } : {}),
        };
        const delivery = asRecord(event.delivery);
        if (delivery) {
          const mids = asArray(delivery.mids).filter(
            (m): m is string => typeof m === "string" && m.length > 0,
          );
          if (mids.length > 0) {
            for (const mid of mids) {
              out.push({ ...base, status: "DELIVERED", externalMessageId: mid });
            }
          } else {
            const watermark = dateFromMs(delivery.watermark);
            if (watermark && senderId) {
              out.push({ ...base, status: "DELIVERED", watermark });
            }
          }
        }
        const read = asRecord(event.read);
        if (read) {
          const mid = str(read.mid);
          if (mid) {
            out.push({ ...base, status: "READ", externalMessageId: mid });
          } else {
            const watermark = dateFromMs(read.watermark);
            if (watermark && senderId) {
              out.push({ ...base, status: "READ", watermark });
            }
          }
        }
      }
    }
    return out;
  }

  return [];
}

/* ------------------------------------------------------------------ */
/* Receipt application (injectable store)                              */
/* ------------------------------------------------------------------ */

export interface DeliveryMessageRow {
  id: string;
  deliveryStatus: string | null;
  metaJson: unknown;
}

export interface DeliveryStore {
  /** OUTBOUND row by (channel, externalMessageId), or null. */
  findOutboundByExternalId(
    channel: InboxChannel,
    externalMessageId: string,
  ): Promise<DeliveryMessageRow | null>;
  updateMessage(
    id: string,
    data: { deliveryStatus: DeliveryStatus; metaJson?: unknown },
  ): Promise<void>;
  /** Bulk watermark update; returns rows changed. */
  updateByWatermark(input: {
    channel: InboxChannel;
    externalThreadId: string;
    watermark: Date;
    status: DeliveryStatus;
    fromStatuses: (string | null)[];
  }): Promise<number>;
}

export interface DeliveryApplySummary {
  received: number;
  updated: number;
  /** Receipt understood but precedence said no (stale/duplicate). */
  ignored: number;
  /** No outbound row carries that platform id (e.g. sent elsewhere). */
  notFound: number;
  /** Store threw for that event — logged, webhook still answers 200. */
  failed: number;
}

export async function applyDeliveryReceipts(
  events: readonly DeliveryReceiptEvent[],
  store: DeliveryStore,
  opts?: { log?: (message: string) => void },
): Promise<DeliveryApplySummary> {
  const log = opts?.log ?? ((m: string) => console.error(m));
  const summary: DeliveryApplySummary = {
    received: events.length,
    updated: 0,
    ignored: 0,
    notFound: 0,
    failed: 0,
  };
  for (const event of events) {
    try {
      if (event.externalMessageId) {
        const row = await store.findOutboundByExternalId(
          event.channel,
          event.externalMessageId,
        );
        if (!row) {
          summary.notFound += 1;
          continue;
        }
        if (!shouldApplyDeliveryStatus(row.deliveryStatus, event.status)) {
          summary.ignored += 1;
          continue;
        }
        const metaJson =
          event.status === "FAILED" && (event.errorCode || event.errorTitle)
            ? {
                ...(asRecord(row.metaJson) ?? {}),
                deliveryError: {
                  ...(event.errorCode ? { code: event.errorCode } : {}),
                  ...(event.errorTitle ? { title: event.errorTitle } : {}),
                  at: event.occurredAt ?? new Date().toISOString(),
                },
              }
            : undefined;
        await store.updateMessage(row.id, {
          deliveryStatus: event.status,
          ...(metaJson !== undefined ? { metaJson } : {}),
        });
        summary.updated += 1;
      } else if (event.watermark && event.externalThreadId) {
        const changed = await store.updateByWatermark({
          channel: event.channel,
          externalThreadId: event.externalThreadId,
          watermark: event.watermark,
          status: event.status,
          fromStatuses: watermarkFromStatuses(event.status),
        });
        if (changed > 0) summary.updated += changed;
        else summary.ignored += 1;
      } else {
        summary.ignored += 1;
      }
    } catch (err) {
      summary.failed += 1;
      log(
        `[inbox-delivery] receipt apply failed channel=${event.channel} status=${event.status}: ${
          err instanceof Error ? err.message : "unknown error"
        }`,
      );
    }
  }
  return summary;
}

async function db() {
  const { prisma } = await import("@advance-ecommerce/db");
  return prisma;
}

/** Default Prisma-backed store (lazy DB import, test-injectable). */
export function createPrismaDeliveryStore(): DeliveryStore {
  return {
    async findOutboundByExternalId(channel, externalMessageId) {
      const prisma = await db();
      const row = await prisma.inboxMessage.findUnique({
        where: { channel_externalMessageId: { channel, externalMessageId } },
        select: { id: true, direction: true, deliveryStatus: true, metaJson: true },
      });
      if (!row || row.direction !== "OUTBOUND") return null;
      return { id: row.id, deliveryStatus: row.deliveryStatus, metaJson: row.metaJson };
    },
    async updateMessage(id, data) {
      const prisma = await db();
      await prisma.inboxMessage.update({
        where: { id },
        data: {
          deliveryStatus: data.deliveryStatus,
          ...(data.metaJson !== undefined
            ? { metaJson: data.metaJson as never }
            : {}),
        },
      });
    },
    async updateByWatermark(input) {
      const prisma = await db();
      const conversation = await prisma.inboxConversation.findUnique({
        where: {
          channel_externalThreadId: {
            channel: input.channel,
            externalThreadId: input.externalThreadId,
          },
        },
        select: { id: true },
      });
      if (!conversation) return 0;
      const from = input.fromStatuses;
      const result = await prisma.inboxMessage.updateMany({
        where: {
          conversationId: conversation.id,
          direction: "OUTBOUND",
          createdAt: { lte: input.watermark },
          OR: [
            ...(from.includes(null) ? [{ deliveryStatus: null }] : []),
            {
              deliveryStatus: {
                in: from.filter((s): s is string => s !== null),
              },
            },
          ],
        },
        data: { deliveryStatus: input.status },
      });
      return result.count;
    },
  };
}

/** Inbound-message count for a conversation (isFirstMessage check). */
export async function countInboundMessages(conversationId: string): Promise<number> {
  const prisma = await db();
  return prisma.inboxMessage.count({
    where: { conversationId, direction: "INBOUND" },
  });
}

/* ------------------------------------------------------------------ */
/* Send retry classification + bounded in-process retry                */
/* ------------------------------------------------------------------ */

export interface SendErrorClassification {
  retryable: boolean;
  /** Machine-stable reason for logs/response details. */
  reason:
    | "NETWORK"
    | "HTTP_5XX"
    | "META_TRANSIENT"
    | "PROVIDER_REJECT"
    | "NOT_CONFIGURED"
    | "FEATURE_LOCKED"
    | "EMPTY_MESSAGE"
    | "UNRECOGNIZED_RESPONSE"
    | "UNKNOWN";
  code: string;
}

/**
 * Classify a send failure by its MetaSendError code (duck-typed so
 * this module never imports send.ts — meta-channels.ts imports this
 * module and send.ts imports meta-channels.ts; a static cycle would
 * result). Retryable ONLY: NETWORK, HTTP_5xx, META_1 / META_2
 * (Meta's internal-error codes — send.ts collapses a 5xx with an
 * error payload into META_<code>, so excluding them would exclude
 * most real Meta 5xx). UNRECOGNIZED_RESPONSE is NOT retryable: Meta
 * accepted the request, retrying could duplicate the message.
 * Non-MetaSendError throwables (e.g. persist failure after provider
 * success) classify UNKNOWN and are never retried.
 */
export function classifySendError(err: unknown): SendErrorClassification {
  const code =
    err !== null && typeof err === "object" && "code" in err &&
    typeof (err as { code: unknown }).code === "string"
      ? (err as { code: string }).code
      : "";
  if (code === "NETWORK") return { retryable: true, reason: "NETWORK", code };
  const http = /^HTTP_(\d{3})$/.exec(code);
  if (http) {
    const status = Number(http[1]);
    return status >= 500
      ? { retryable: true, reason: "HTTP_5XX", code }
      : { retryable: false, reason: "PROVIDER_REJECT", code };
  }
  if (code === "META_1" || code === "META_2") {
    return { retryable: true, reason: "META_TRANSIENT", code };
  }
  if (code.startsWith("META_")) {
    return { retryable: false, reason: "PROVIDER_REJECT", code };
  }
  if (code === "NOT_CONFIGURED") return { retryable: false, reason: "NOT_CONFIGURED", code };
  if (code === "FEATURE_LOCKED") return { retryable: false, reason: "FEATURE_LOCKED", code };
  if (code === "EMPTY_MESSAGE") return { retryable: false, reason: "EMPTY_MESSAGE", code };
  if (code === "UNRECOGNIZED_RESPONSE") {
    return { retryable: false, reason: "UNRECOGNIZED_RESPONSE", code };
  }
  return { retryable: false, reason: "UNKNOWN", code };
}

export type SendWithRetryResult<T> =
  | { ok: true; value: T; attempts: number }
  | {
      ok: false;
      error: unknown;
      attempts: number;
      classification: SendErrorClassification;
    };

export interface SendWithRetryOptions {
  /** Retries AFTER the first attempt. Default 2 (3 attempts total). */
  maxRetries?: number;
  /** Backoff base: delay before retry n = base * 3^(n-1) + jitter. */
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Jitter source in [0,1). Injectable for deterministic tests. */
  random?: () => number;
  onRetry?: (info: {
    attempt: number;
    delayMs: number;
    classification: SendErrorClassification;
  }) => void;
}

/**
 * Run `send` with bounded retry on transient failure only. The send
 * function itself must be persist-once-safe: in the reply route it is
 * sendStaffReply, which persists ONLY after provider success, so a
 * success-after-retry persists exactly one row.
 */
export async function sendWithRetry<T>(
  send: () => Promise<T>,
  opts: SendWithRetryOptions = {},
): Promise<SendWithRetryResult<T>> {
  const maxRetries = opts.maxRetries ?? 2;
  const baseDelayMs = opts.baseDelayMs ?? 400;
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = opts.random ?? Math.random;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    try {
      const value = await send();
      return { ok: true, value, attempts };
    } catch (error) {
      const classification = classifySendError(error);
      if (!classification.retryable || attempts > maxRetries) {
        return { ok: false, error, attempts, classification };
      }
      const delayMs =
        baseDelayMs * 3 ** (attempts - 1) + Math.floor(random() * 100);
      opts.onRetry?.({ attempt: attempts, delayMs, classification });
      await sleep(delayMs);
    }
  }
}

/**
 * Record how many attempts a successful send took, and stamp
 * deliveryStatus SENT when the row does not carry one yet (the staff
 * reply persist path predates the column). Best-effort by contract:
 * callers log-and-continue on failure — the message is already sent
 * and persisted, bookkeeping must not turn that into an error.
 */
export async function recordSendAttempts(
  messageId: string,
  attempts: number,
  deps?: {
    load?: (id: string) => Promise<{ deliveryStatus: string | null } | null>;
    save?: (
      id: string,
      data: { sendAttempts: number; deliveryStatus?: DeliveryStatus },
    ) => Promise<void>;
  },
): Promise<void> {
  const load =
    deps?.load ??
    (async (id: string) => {
      const prisma = await db();
      return prisma.inboxMessage.findUnique({
        where: { id },
        select: { deliveryStatus: true },
      });
    });
  const save =
    deps?.save ??
    (async (id: string, data: { sendAttempts: number; deliveryStatus?: DeliveryStatus }) => {
      const prisma = await db();
      await prisma.inboxMessage.update({ where: { id }, data });
    });
  const row = await load(messageId);
  if (!row) return;
  await save(messageId, {
    sendAttempts: attempts,
    ...(row.deliveryStatus === null ? { deliveryStatus: "SENT" as const } : {}),
  });
}

/**
 * Persist an honest FAILED outbound row for a send that never reached
 * the provider. READY BUT NOT WIRED into the reply route yet — see
 * the file header (UI does not render deliveryStatus, so the row
 * would look sent). externalMessageId is a local `failed-<uuid>`:
 * no platform id exists and none is invented.
 */
export async function persistFailedSend(
  input: {
    conversation: Pick<Conversation, "id" | "channel">;
    text: string;
    attempts: number;
    errorCode: string;
    errorMessage: string;
  },
  deps?: {
    create?: (data: Record<string, unknown>) => Promise<{ id: string }>;
  },
): Promise<{ messageId: string }> {
  const data = {
    conversationId: input.conversation.id,
    channel: input.conversation.channel,
    externalMessageId: `failed-${randomUUID()}`,
    direction: "OUTBOUND",
    kind: "TEXT",
    body: input.text,
    deliveryStatus: "FAILED",
    sendAttempts: input.attempts,
    metaJson: {
      sendError: {
        code: input.errorCode,
        message: input.errorMessage.slice(0, 400),
        at: new Date().toISOString(),
      },
    },
  };
  const create =
    deps?.create ??
    (async (d: Record<string, unknown>) => {
      const prisma = await db();
      return prisma.inboxMessage.create({ data: d as never, select: { id: true } });
    });
  const row = await create(data);
  return { messageId: row.id };
}

/* ------------------------------------------------------------------ */
/* Channel health (cached, secret-free)                                */
/* ------------------------------------------------------------------ */

export interface ChannelHealthEntry {
  channel: InboxChannel;
  /** Core + channel fields all saved in Settings. */
  configured: boolean;
  /** Configured AND Meta accepted the credential on the last check. */
  ok: boolean;
  /** Scrubbed bilingual detail from channel-health (no secrets). */
  detail: { bn: string; en: string };
  checkedAt: string;
}

export interface ChannelHealthDeps {
  /** Injectable for tests; default = channel-health testMetaChannel. */
  testChannel?: (
    channel: "messenger" | "instagram" | "whatsapp",
  ) => Promise<{ ok: boolean; detail: { bn: string; en: string }; checkedAt: string }>;
  /** Injectable for tests; default = meta-channels diagnose. */
  diagnose?: () => Promise<{
    endpointConfigured: boolean;
    missingCoreFields: string[];
    // Partial: health reports the three messaging channels only;
    // FACEBOOK_COMMENT has no token of its own to check.
    channels: Partial<
      Record<InboxChannel, { live: boolean; missingFields: string[] }>
    >;
  }>;
  now?: () => number;
  ttlMs?: number;
}

export const CHANNEL_HEALTH_TTL_MS = 5 * 60_000;

const HEALTH_CHANNELS: { channel: InboxChannel; test: "messenger" | "instagram" | "whatsapp" }[] = [
  { channel: "MESSENGER", test: "messenger" },
  { channel: "INSTAGRAM", test: "instagram" },
  { channel: "WHATSAPP", test: "whatsapp" },
];

let healthCache: { at: number; entries: ChannelHealthEntry[] } | null = null;
let healthInFlight: Promise<ChannelHealthEntry[]> | null = null;

/** Test seam: drop the cached health snapshot. */
export function resetChannelHealthCache(): void {
  healthCache = null;
  healthInFlight = null;
}

/**
 * Per-channel status for staff surfaces. Cached 5 minutes in-process;
 * concurrent callers share one in-flight check, so a dashboard full
 * of staff cannot stampede the Graph API. A channel whose core
 * webhook fields are missing reports configured:false / ok:false
 * with the missing field NAMES, without a Graph call (the token may
 * be fine, but nothing can arrive — staff must fix setup first).
 */
export async function getChannelHealth(
  deps: ChannelHealthDeps = {},
): Promise<ChannelHealthEntry[]> {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? CHANNEL_HEALTH_TTL_MS;
  if (healthCache && now() - healthCache.at < ttlMs) return healthCache.entries;
  if (healthInFlight) return healthInFlight;

  const run = (async (): Promise<ChannelHealthEntry[]> => {
    const diagnose =
      deps.diagnose ??
      (async () => {
        const [{ diagnoseMetaChannels }, { getSetting }] = await Promise.all([
          import("./meta-channels"),
          import("../lib/settings"),
        ]);
        return diagnoseMetaChannels({ getSetting });
      });
    const testChannel =
      deps.testChannel ??
      (async (channel: "messenger" | "instagram" | "whatsapp") => {
        const { testMetaChannel } = await import("./channel-health");
        return testMetaChannel(channel);
      });

    const diagnosis = await diagnose();
    const checkedAt = new Date(now()).toISOString();
    const entries: ChannelHealthEntry[] = [];
    for (const { channel, test } of HEALTH_CHANNELS) {
      const configured = diagnosis.channels[channel]?.live ?? false;
      if (!diagnosis.endpointConfigured) {
        const missing = diagnosis.missingCoreFields.join(", ");
        entries.push({
          channel,
          configured: false,
          ok: false,
          checkedAt,
          detail: {
            bn: `Webhook-এর মূল সেটিংস নেই: ${missing}। এগুলো সেভ না হলে কোনো চ্যানেলেই মেসেজ আসবে না।`,
            en: `Core webhook settings are missing: ${missing}. No channel can receive messages until these are saved.`,
          },
        });
        continue;
      }
      if (!configured) {
        const missing = (diagnosis.channels[channel]?.missingFields ?? []).join(", ");
        entries.push({
          channel,
          configured: false,
          ok: false,
          checkedAt,
          detail: {
            bn: `এই চ্যানেলের সেটিংস অসম্পূর্ণ — নেই: ${missing}।`,
            en: `This channel is not fully configured — missing: ${missing}.`,
          },
        });
        continue;
      }
      const result = await testChannel(test);
      entries.push({
        channel,
        configured: true,
        ok: result.ok,
        detail: result.detail,
        checkedAt: result.checkedAt,
      });
    }
    healthCache = { at: now(), entries };
    return entries;
  })();

  healthInFlight = run;
  try {
    return await run;
  } finally {
    if (healthInFlight === run) healthInFlight = null;
  }
}
