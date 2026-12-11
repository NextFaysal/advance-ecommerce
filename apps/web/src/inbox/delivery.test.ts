/**
 * Inbox delivery lifecycle tests (W7, 2026-12-11 inbox programme).
 *
 * Covers src/inbox/delivery.ts: receipt parsing for Messenger /
 * Instagram / WhatsApp (per-message + watermark), monotonic status
 * precedence, receipt application through a fake store, send-retry
 * classification (transient only — 4xx provider rejects and
 * persist-after-success failures never retry), bounded retry
 * behaviour, sendAttempts stamping, the (not-yet-wired) FAILED row
 * shape, and the 5-minute channel-health cache.
 *
 * Run: npx tsx --test src/inbox/delivery.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { handleMetaWebhookPost, type MetaSettingsReader } from "./meta-channels";
import type { Conversation } from "./types";
import {
  applyDeliveryReceipts,
  classifySendError,
  getChannelHealth,
  parseDeliveryReceipts,
  persistFailedSend,
  recordSendAttempts,
  resetChannelHealthCache,
  sendWithRetry,
  shouldApplyDeliveryStatus,
  type DeliveryMessageRow,
  type DeliveryStore,
} from "./delivery";
import type { InboxChannel } from "./types";

/* ------------------------------------------------------------------ */
/* Receipt parsing                                                     */
/* ------------------------------------------------------------------ */

test("Messenger delivery mids + read watermark parse per-message/watermark", () => {
  const events = parseDeliveryReceipts({
    object: "page",
    entry: [
      {
        id: "page-1",
        messaging: [
          {
            sender: { id: "psid-1" },
            recipient: { id: "page-1" },
            timestamp: 1_700_000_100_000,
            delivery: { mids: ["mid.1", "mid.2"], watermark: 1_700_000_000_000 },
          },
          {
            sender: { id: "psid-1" },
            recipient: { id: "page-1" },
            timestamp: 1_700_000_200_000,
            read: { watermark: 1_700_000_150_000 },
          },
          // A normal inbound message carries no receipt.
          {
            sender: { id: "psid-1" },
            timestamp: 1_700_000_300_000,
            message: { mid: "mid.in", text: "hi" },
          },
        ],
      },
    ],
  });
  assert.equal(events.length, 3);
  assert.deepEqual(
    events.map((e) => [e.channel, e.status, e.externalMessageId ?? null]),
    [
      ["MESSENGER", "DELIVERED", "mid.1"],
      ["MESSENGER", "DELIVERED", "mid.2"],
      ["MESSENGER", "READ", null],
    ],
  );
  assert.equal(events[2]?.externalThreadId, "psid-1");
  assert.equal(events[2]?.watermark?.getTime(), 1_700_000_150_000);
});

test("Messenger delivery watermark without mids; Instagram read with mid", () => {
  const delivery = parseDeliveryReceipts({
    object: "page",
    entry: [
      {
        messaging: [
          {
            sender: { id: "psid-9" },
            timestamp: 1_700_000_100_000,
            delivery: { watermark: 1_700_000_090_000 },
          },
        ],
      },
    ],
  });
  assert.equal(delivery.length, 1);
  assert.equal(delivery[0]?.status, "DELIVERED");
  assert.equal(delivery[0]?.externalMessageId, undefined);
  assert.equal(delivery[0]?.watermark?.getTime(), 1_700_000_090_000);

  const ig = parseDeliveryReceipts({
    object: "instagram",
    entry: [
      {
        messaging: [
          {
            sender: { id: "igsid-1" },
            timestamp: 1_700_000_100_000,
            read: { mid: "ig.mid.1" },
          },
        ],
      },
    ],
  });
  assert.equal(ig.length, 1);
  assert.equal(ig[0]?.channel, "INSTAGRAM");
  assert.equal(ig[0]?.status, "READ");
  assert.equal(ig[0]?.externalMessageId, "ig.mid.1");
});

test("WhatsApp statuses: sent/delivered/read/failed + error detail", () => {
  const events = parseDeliveryReceipts({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              statuses: [
                { id: "wamid.1", status: "sent", timestamp: "1700000000", recipient_id: "8801700000000" },
                { id: "wamid.1", status: "delivered", timestamp: "1700000010", recipient_id: "8801700000000" },
                { id: "wamid.1", status: "read", timestamp: "1700000020", recipient_id: "8801700000000" },
                {
                  id: "wamid.2",
                  status: "failed",
                  timestamp: "1700000030",
                  recipient_id: "8801700000000",
                  errors: [{ code: 131047, title: "Re-engagement message" }],
                },
                { id: "wamid.3", status: "played", timestamp: "1700000040" },
                { id: "wamid.4", status: "something_new", timestamp: "1700000050" },
                { status: "read", timestamp: "1700000060" },
              ],
              messages: [{ from: "8801700000000", id: "wamid.in", type: "text", text: { body: "hi" } }],
            },
          },
        ],
      },
    ],
  });
  assert.deepEqual(
    events.map((e) => [e.status, e.externalMessageId]),
    [
      ["SENT", "wamid.1"],
      ["DELIVERED", "wamid.1"],
      ["READ", "wamid.1"],
      ["FAILED", "wamid.2"],
      ["READ", "wamid.3"],
    ],
  );
  assert.equal(events[3]?.errorCode, "131047");
  assert.equal(events[3]?.errorTitle, "Re-engagement message");
  assert.equal(events[0]?.occurredAt, new Date(1_700_000_000_000).toISOString());
});

test("unknown payload families and junk yield no receipts", () => {
  assert.deepEqual(parseDeliveryReceipts(null), []);
  assert.deepEqual(parseDeliveryReceipts("nope"), []);
  assert.deepEqual(parseDeliveryReceipts({ object: "user", entry: [] }), []);
  assert.deepEqual(parseDeliveryReceipts({ object: "page", entry: [{ messaging: [null, 42] }] }), []);
});

/* ------------------------------------------------------------------ */
/* Precedence + application                                            */
/* ------------------------------------------------------------------ */

test("status precedence is monotonic; FAILED never overwrites confirmed", () => {
  assert.equal(shouldApplyDeliveryStatus(null, "DELIVERED"), true);
  assert.equal(shouldApplyDeliveryStatus("SENT", "DELIVERED"), true);
  assert.equal(shouldApplyDeliveryStatus("DELIVERED", "READ"), true);
  assert.equal(shouldApplyDeliveryStatus("READ", "DELIVERED"), false);
  assert.equal(shouldApplyDeliveryStatus("READ", "READ"), false);
  assert.equal(shouldApplyDeliveryStatus("DELIVERED", "FAILED"), false);
  assert.equal(shouldApplyDeliveryStatus("READ", "FAILED"), false);
  assert.equal(shouldApplyDeliveryStatus("SENT", "FAILED"), true);
  assert.equal(shouldApplyDeliveryStatus("QUEUED", "FAILED"), true);
  assert.equal(shouldApplyDeliveryStatus("FAILED", "DELIVERED"), true);
  assert.equal(shouldApplyDeliveryStatus("FAILED", "SENT"), false);
});

function fakeStore(rows: Map<string, DeliveryMessageRow & { channel: InboxChannel }>) {
  const watermarkCalls: unknown[] = [];
  const store: DeliveryStore = {
    async findOutboundByExternalId(channel, externalMessageId) {
      const row = rows.get(`${channel}:${externalMessageId}`);
      return row ? { id: row.id, deliveryStatus: row.deliveryStatus, metaJson: row.metaJson } : null;
    },
    async updateMessage(id, data) {
      for (const row of rows.values()) {
        if (row.id === id) {
          row.deliveryStatus = data.deliveryStatus;
          if (data.metaJson !== undefined) row.metaJson = data.metaJson;
        }
      }
    },
    async updateByWatermark(input) {
      watermarkCalls.push(input);
      return 2;
    },
  };
  return { store, watermarkCalls };
}

test("applyDeliveryReceipts updates, ignores stale, counts not-found, merges FAILED meta", async () => {
  const rows = new Map<string, DeliveryMessageRow & { channel: InboxChannel }>([
    ["WHATSAPP:wamid.1", { id: "m1", channel: "WHATSAPP", deliveryStatus: "READ", metaJson: null }],
    ["WHATSAPP:wamid.2", { id: "m2", channel: "WHATSAPP", deliveryStatus: "SENT", metaJson: { keep: true } }],
  ]);
  const { store, watermarkCalls } = fakeStore(rows);
  const summary = await applyDeliveryReceipts(
    [
      // Stale: already READ.
      { channel: "WHATSAPP", status: "DELIVERED", externalMessageId: "wamid.1" },
      // Failure with provider detail; existing metaJson preserved.
      {
        channel: "WHATSAPP",
        status: "FAILED",
        externalMessageId: "wamid.2",
        errorCode: "131047",
        errorTitle: "Re-engagement message",
        occurredAt: "2026-12-11T00:00:00.000Z",
      },
      // Unknown platform id (sent from another tool).
      { channel: "WHATSAPP", status: "READ", externalMessageId: "wamid.ghost" },
      // Watermark read.
      {
        channel: "MESSENGER",
        status: "READ",
        externalThreadId: "psid-1",
        watermark: new Date(1_700_000_000_000),
      },
    ],
    store,
    { log: () => {} },
  );
  assert.deepEqual(summary, { received: 4, updated: 3, ignored: 1, notFound: 1, failed: 0 });
  assert.equal(rows.get("WHATSAPP:wamid.1")?.deliveryStatus, "READ");
  const failed = rows.get("WHATSAPP:wamid.2");
  assert.equal(failed?.deliveryStatus, "FAILED");
  assert.deepEqual(failed?.metaJson, {
    keep: true,
    deliveryError: { code: "131047", title: "Re-engagement message", at: "2026-12-11T00:00:00.000Z" },
  });
  assert.equal(watermarkCalls.length, 1);
  const wm = watermarkCalls[0] as { fromStatuses: (string | null)[] };
  assert.deepEqual(wm.fromStatuses, [null, "QUEUED", "SENT", "DELIVERED"]);
});

test("applyDeliveryReceipts survives a throwing store per-event", async () => {
  const store: DeliveryStore = {
    async findOutboundByExternalId() {
      throw new Error("db down");
    },
    async updateMessage() {},
    async updateByWatermark() {
      return 0;
    },
  };
  const summary = await applyDeliveryReceipts(
    [{ channel: "MESSENGER", status: "DELIVERED", externalMessageId: "mid.1" }],
    store,
    { log: () => {} },
  );
  assert.deepEqual(summary, { received: 1, updated: 0, ignored: 0, notFound: 0, failed: 1 });
});

/* ------------------------------------------------------------------ */
/* Retry classification + behaviour                                    */
/* ------------------------------------------------------------------ */

function sendError(code: string): Error & { code: string } {
  return Object.assign(new Error(`send failed: ${code}`), { code });
}

test("classifySendError: only network/5xx/Meta-internal retry", () => {
  for (const code of ["NETWORK", "HTTP_500", "HTTP_502", "HTTP_503", "META_1", "META_2"]) {
    assert.equal(classifySendError(sendError(code)).retryable, true, code);
  }
  for (const code of [
    "HTTP_400",
    "HTTP_401",
    "HTTP_403",
    "HTTP_404",
    "HTTP_429",
    "META_131047", // WhatsApp 24h window — definitive reject
    "META_190", // bad token
    "META_613", // rate limit — provider answered; not retried per W7 rule
    "NOT_CONFIGURED",
    "FEATURE_LOCKED",
    "EMPTY_MESSAGE",
    "UNRECOGNIZED_RESPONSE", // Meta accepted; retry could duplicate
  ]) {
    assert.equal(classifySendError(sendError(code)).retryable, false, code);
  }
  // Persist-after-success and other non-send throwables never retry.
  assert.equal(classifySendError(new Error("prisma exploded")).retryable, false);
  assert.equal(classifySendError(null).retryable, false);
  assert.equal(classifySendError("NETWORK").retryable, false);
});

test("sendWithRetry succeeds after transient failures, attempts counted", async () => {
  let calls = 0;
  const delays: number[] = [];
  const result = await sendWithRetry(
    async () => {
      calls += 1;
      if (calls < 3) throw sendError("NETWORK");
      return "sent";
    },
    { sleep: async (ms) => void delays.push(ms), random: () => 0 },
  );
  assert.deepEqual(result, { ok: true, value: "sent", attempts: 3 });
  assert.deepEqual(delays, [400, 1200]);
});

test("sendWithRetry never retries a 4xx provider reject", async () => {
  let calls = 0;
  const result = await sendWithRetry(
    async () => {
      calls += 1;
      throw sendError("META_131047");
    },
    { sleep: async () => assert.fail("must not sleep/retry") },
  );
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.attempts, 1);
    assert.equal(result.classification.reason, "PROVIDER_REJECT");
  }
});

test("sendWithRetry stops after 2 retries on persistent transient failure", async () => {
  let calls = 0;
  const result = await sendWithRetry(
    async () => {
      calls += 1;
      throw sendError("HTTP_503");
    },
    { sleep: async () => {}, random: () => 0 },
  );
  assert.equal(calls, 3);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.attempts, 3);
});

/* ------------------------------------------------------------------ */
/* Bookkeeping helpers                                                 */
/* ------------------------------------------------------------------ */

test("recordSendAttempts stamps attempts and SENT only when unset", async () => {
  const saved: [string, unknown][] = [];
  await recordSendAttempts("m1", 3, {
    load: async () => ({ deliveryStatus: null }),
    save: async (id, data) => void saved.push([id, data]),
  });
  assert.deepEqual(saved, [["m1", { sendAttempts: 3, deliveryStatus: "SENT" }]]);

  saved.length = 0;
  await recordSendAttempts("m2", 1, {
    load: async () => ({ deliveryStatus: "DELIVERED" }),
    save: async (id, data) => void saved.push([id, data]),
  });
  assert.deepEqual(saved, [["m2", { sendAttempts: 1 }]]);
});

test("persistFailedSend writes an honest FAILED row shape (not yet wired)", async () => {
  const box: { data: Record<string, unknown> | null } = { data: null };
  const { messageId } = await persistFailedSend(
    {
      conversation: { id: "conv-1", channel: "WHATSAPP" },
      text: "hello",
      attempts: 3,
      errorCode: "NETWORK",
      errorMessage: "Could not reach Meta",
    },
    {
      create: async (data) => {
        box.data = data;
        return { id: "failed-row-1" };
      },
    },
  );
  assert.equal(messageId, "failed-row-1");
  assert.equal(box.data?.deliveryStatus, "FAILED");
  assert.equal(box.data?.sendAttempts, 3);
  assert.match(String(box.data?.externalMessageId), /^failed-/);
  assert.equal(box.data?.direction, "OUTBOUND");
});

/* ------------------------------------------------------------------ */
/* Channel health cache                                                */
/* ------------------------------------------------------------------ */

test("getChannelHealth: configured/ok/detail, cached 5 minutes, no Graph call when unconfigured", async () => {
  resetChannelHealthCache();
  let clock = 1_700_000_000_000;
  let testCalls = 0;
  const deps = {
    now: () => clock,
    diagnose: async () => ({
      endpointConfigured: true,
      missingCoreFields: [],
      channels: {
        MESSENGER: { live: true, missingFields: [] },
        INSTAGRAM: { live: false, missingFields: ["ig_id"] },
        WHATSAPP: { live: true, missingFields: [] },
      },
    }),
    testChannel: async (channel: "messenger" | "instagram" | "whatsapp") => {
      testCalls += 1;
      return {
        ok: channel === "messenger",
        detail: { bn: "বিস্তারিত", en: "detail" },
        checkedAt: new Date(clock).toISOString(),
      };
    },
  };

  const first = await getChannelHealth(deps);
  assert.deepEqual(
    first.map((e) => [e.channel, e.configured, e.ok]),
    [
      ["MESSENGER", true, true],
      ["INSTAGRAM", false, false],
      ["WHATSAPP", true, false],
    ],
  );
  assert.match(first[1]?.detail.en ?? "", /ig_id/);
  assert.equal(testCalls, 2); // instagram unconfigured -> no Graph call

  clock += 4 * 60_000; // inside TTL: cached, no new checks
  const cached = await getChannelHealth(deps);
  assert.equal(cached, first);
  assert.equal(testCalls, 2);

  clock += 2 * 60_000; // past TTL: re-check
  await getChannelHealth(deps);
  assert.equal(testCalls, 4);
  resetChannelHealthCache();
});

test("getChannelHealth: missing core fields -> all channels down with field names", async () => {
  resetChannelHealthCache();
  const entries = await getChannelHealth({
    now: () => 1_700_000_000_000,
    diagnose: async () => ({
      endpointConfigured: false,
      missingCoreFields: ["app_secret"],
      channels: {
        MESSENGER: { live: false, missingFields: [] },
        INSTAGRAM: { live: false, missingFields: [] },
        WHATSAPP: { live: false, missingFields: [] },
      },
    }),
    testChannel: async () => assert.fail("must not call Graph without core config"),
  });
  assert.equal(entries.length, 3);
  for (const entry of entries) {
    assert.equal(entry.configured, false);
    assert.equal(entry.ok, false);
    assert.match(entry.detail.en, /app_secret/);
  }
  resetChannelHealthCache();
});

/* ------------------------------------------------------------------ */
/* W7 wiring in handleMetaWebhookPost (automation + receipts hooks)    */
/* ------------------------------------------------------------------ */

const HOOK_SECRET = "w7-test-secret";
const hookReader: MetaSettingsReader = {
  getSetting: async (key) =>
    ({
      "meta.app_secret": HOOK_SECRET,
      "meta.webhook_verify_token": "verify",
      "meta.page_id": "page-1",
    })[key] ?? null,
};

function signHook(rawBody: string): string {
  return `sha256=${createHmac("sha256", HOOK_SECRET).update(rawBody, "utf8").digest("hex")}`;
}

const hookConversation: Conversation = {
  id: "conv-1",
  channel: "MESSENGER",
  externalThreadId: "psid-1",
  customerDisplayName: "Messenger customer",
  customerPhone: null,
  status: "OPEN",
  assignedAgentId: null,
  unreadCount: 1,
  lastMessageAt: "2026-12-11T00:00:00.000Z",
  createdAt: "2026-12-11T00:00:00.000Z",
};

function messengerMessageBody(mid: string, text: string): string {
  return JSON.stringify({
    object: "page",
    entry: [
      {
        id: "page-1",
        messaging: [
          {
            sender: { id: "psid-1" },
            recipient: { id: "page-1" },
            timestamp: 1_700_000_000_000,
            message: { mid, text },
          },
        ],
      },
    ],
  });
}

const flushHook = () => new Promise((r) => setImmediate(r));

test("auto-reply hook fires once for a non-duplicate message, isFirstMessage from inbound count", async () => {
  const hookCalls: { inboundText: string; isFirstMessage: boolean }[] = [];
  let inboundCount = 1;
  const deps = {
    reader: hookReader,
    isInboxEnabled: () => true,
    ingest: async () => ({ duplicate: false, conversation: hookConversation }),
    countInboundMessages: async () => inboundCount,
    maybeAutoReply: async (input: { inboundText: string; isFirstMessage: boolean }) => {
      hookCalls.push(input);
    },
  };

  const first = messengerMessageBody("mid.1", "দাম কত?");
  const res1 = await handleMetaWebhookPost(first, signHook(first), deps);
  assert.equal(res1.status, 200);
  await flushHook();
  assert.deepEqual(hookCalls, [{ conversation: hookConversation, inboundText: "দাম কত?", isFirstMessage: true }]);

  inboundCount = 5;
  const later = messengerMessageBody("mid.2", "আরেকটা প্রশ্ন");
  await handleMetaWebhookPost(later, signHook(later), deps);
  await flushHook();
  assert.equal(hookCalls.length, 2);
  assert.equal(hookCalls[1]?.isFirstMessage, false);
});

test("auto-reply hook does NOT fire for duplicates, flag-OFF, or comments", async () => {
  const hookCalls: unknown[] = [];
  const maybeAutoReply = async (input: unknown) => void hookCalls.push(input);

  const dupBody = messengerMessageBody("mid.dup", "hi");
  await handleMetaWebhookPost(dupBody, signHook(dupBody), {
    reader: hookReader,
    isInboxEnabled: () => true,
    ingest: async () => ({ duplicate: true, conversation: hookConversation }),
    maybeAutoReply,
  });
  await flushHook();
  assert.equal(hookCalls.length, 0);

  const offBody = messengerMessageBody("mid.off", "hi");
  const off = await handleMetaWebhookPost(offBody, signHook(offBody), {
    reader: hookReader,
    isInboxEnabled: () => false,
    ingest: async () => assert.fail("flag OFF must not ingest"),
    maybeAutoReply,
  });
  assert.deepEqual(off.json, { received: true, ignored: "feature_off" });
  await flushHook();
  assert.equal(hookCalls.length, 0);

  const commentBody = JSON.stringify({
    object: "page",
    entry: [
      {
        id: "page-1",
        changes: [
          {
            field: "feed",
            value: {
              item: "comment",
              verb: "add",
              comment_id: "c1",
              post_id: "post-1",
              from: { id: "user-1", name: "Customer" },
              message: "দাম?",
              created_time: 1_700_000_000,
            },
          },
        ],
      },
    ],
  });
  const commentRes = await handleMetaWebhookPost(commentBody, signHook(commentBody), {
    reader: hookReader,
    isInboxEnabled: () => true,
    ingest: async () => ({ duplicate: false, conversation: hookConversation }),
    ingestComment: async () => ({ duplicate: false, action: "created" as const }),
    maybeAutoReply,
  });
  assert.equal(commentRes.status, 200);
  await flushHook();
  assert.equal(hookCalls.length, 0);
});

test("auto-reply hook failure is caught + logged, webhook still 200", async () => {
  const logs: string[] = [];
  const body = messengerMessageBody("mid.boom", "hi");
  const res = await handleMetaWebhookPost(body, signHook(body), {
    reader: hookReader,
    isInboxEnabled: () => true,
    ingest: async () => ({ duplicate: false, conversation: hookConversation }),
    countInboundMessages: async () => 1,
    maybeAutoReply: async () => {
      throw new Error("automation exploded");
    },
    log: (m) => void logs.push(m),
  });
  assert.equal(res.status, 200);
  await flushHook();
  assert.equal(logs.length, 1);
  assert.match(logs[0] ?? "", /auto-reply hook failed/);
});
