/**
 * Inbox SEND honesty contract tests (W2-prep slice C, 2026-12-11;
 * audit: ~/workspace/ecommerce-platform/inbox-fcommerce-audit-2026-12-11.md).
 *
 * The contract under test (src/inbox/send.ts): a reply is recorded as
 * sent ONLY after the provider accepts it and returns a platform
 * message id. Provider rejection, network failure, or an
 * unrecognisable success body => MetaSendError and persist is NEVER
 * called (no fake "sent" bubble). Unconfigured channel => honest
 * { status: "queued" } with no fetch and no persistence. Tokens ride
 * only the Authorization header and never appear in outcomes/errors.
 *
 * Fetch is mocked throughout — no network, no DB (persist injected).
 * Run: npx tsx --test src/inbox/send.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MetaSettingsReader } from "./meta-channels";
import {
  MetaSendError,
  getMetaChannelLiveStatus,
  resolveMetaChannel,
  sendStaffReply,
} from "./send";
import type { Conversation, InboxChannel, InboxMessage } from "./types";

const PAGE_TOKEN = "page-token-not-real";
const WA_TOKEN = "wa-token-not-real";

function reader(values: Record<string, string>): MetaSettingsReader {
  return { getSetting: async (key) => values[key] ?? null };
}

const fullReader = reader({
  "meta.app_secret": "test-app-secret-not-real",
  "meta.webhook_verify_token": "test-verify-token-not-real",
  "meta.page_id": "page-123",
  "meta.page_access_token": PAGE_TOKEN,
  "meta.ig_id": "ig-123",
  "meta.whatsapp_phone_number_id": "wa-phone-123",
  "meta.whatsapp_access_token": WA_TOKEN,
});

function conversation(channel: InboxChannel, externalThreadId: string): Conversation {
  return {
    id: "conv-test-1",
    channel,
    externalThreadId,
    customerDisplayName: "Test Customer",
    customerPhone: null,
    status: "OPEN",
    assignedAgentId: null,
    unreadCount: 0,
    lastMessageAt: "2026-12-11T00:00:00.000Z",
    createdAt: "2026-12-11T00:00:00.000Z",
  };
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

function mockFetch(response: () => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return response();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function stubPersist() {
  const calls: { conversationId: string; text: string; externalMessageId: string }[] = [];
  const persistOutbound = async (
    conversationId: string,
    input: { text: string; externalMessageId: string },
  ): Promise<InboxMessage> => {
    calls.push({ conversationId, ...input });
    return {
      id: "msg-test-1",
      conversationId,
      direction: "OUTBOUND",
      kind: "TEXT",
      text: input.text,
      externalMessageId: input.externalMessageId,
      sentAt: "2026-12-11T00:00:00.000Z",
    };
  };
  return { persistOutbound, calls };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/* ------------------------------------------------------------------ */
/* Configuration resolution                                            */
/* ------------------------------------------------------------------ */

test("resolveMetaChannel: missing fields are key NAMES only, no values leak", async () => {
  const resolved = await resolveMetaChannel(
    "WHATSAPP",
    reader({ "meta.app_secret": "s3cret-value", "meta.webhook_verify_token": "vt" }),
  );
  assert.equal(resolved.configured, false);
  assert.deepEqual(resolved.missingFields, [
    "meta.whatsapp_phone_number_id",
    "meta.whatsapp_access_token",
  ]);
  assert.ok(!JSON.stringify(resolved.missingFields).includes("s3cret-value"));
});

test("getMetaChannelLiveStatus degrades to all-false when settings read throws", async () => {
  const throwing: MetaSettingsReader = {
    getSetting: async () => {
      throw new Error("settings store down");
    },
  };
  assert.deepEqual(await getMetaChannelLiveStatus(throwing), {
    MESSENGER: false,
    WHATSAPP: false,
    INSTAGRAM: false,
    FACEBOOK_COMMENT: false,
  });
  assert.deepEqual(await getMetaChannelLiveStatus(fullReader), {
    MESSENGER: true,
    WHATSAPP: true,
    INSTAGRAM: true,
    FACEBOOK_COMMENT: true,
  });
});

/* ------------------------------------------------------------------ */
/* Honesty: no fake sent                                               */
/* ------------------------------------------------------------------ */

test("flag OFF: FEATURE_LOCKED error (never queued), no fetch, no persistence", async () => {
  const fetchMock = mockFetch(() => jsonResponse(200, { message_id: "mid.should-not-happen" }));
  const persist = stubPersist();
  await assert.rejects(
    sendStaffReply(conversation("MESSENGER", "psid-test-1"), "হ্যালো", {
      reader: fullReader,
      isInboxEnabled: () => false,
      fetchImpl: fetchMock.fetchImpl,
      persistOutbound: persist.persistOutbound,
    }),
    (err: unknown) => err instanceof MetaSendError && err.code === "FEATURE_LOCKED",
  );
  assert.equal(fetchMock.calls.length, 0);
  assert.equal(persist.calls.length, 0);
});

test("unconfigured channel: queued outcome, no fetch, no persistence", async () => {
  const fetchMock = mockFetch(() => jsonResponse(200, { message_id: "mid.should-not-happen" }));
  const persist = stubPersist();
  const outcome = await sendStaffReply(conversation("MESSENGER", "psid-test-1"), "হ্যালো", {
    reader: reader({}),
    isInboxEnabled: () => true,
    fetchImpl: fetchMock.fetchImpl,
    persistOutbound: persist.persistOutbound,
  });
  assert.equal(outcome.status, "queued");
  assert.equal(fetchMock.calls.length, 0);
  assert.equal(persist.calls.length, 0);
});

test("provider rejection (WhatsApp 24h window 131047): throws, nothing persisted", async () => {
  const fetchMock = mockFetch(() =>
    jsonResponse(400, {
      error: {
        message: "Re-engagement message",
        code: 131047,
        error_data: { details: "24 hours have passed since the customer last replied" },
      },
    }),
  );
  const persist = stubPersist();
  await assert.rejects(
    sendStaffReply(conversation("WHATSAPP", "8801700000000"), "আপনার অর্ডার কনফার্ম হয়েছে", {
      reader: fullReader,
      isInboxEnabled: () => true,
      fetchImpl: fetchMock.fetchImpl,
      persistOutbound: persist.persistOutbound,
    }),
    (err: unknown) => {
      assert.ok(err instanceof MetaSendError);
      assert.equal(err.code, "META_131047");
      assert.ok(!err.message.includes(WA_TOKEN));
      return true;
    },
  );
  assert.equal(fetchMock.calls.length, 1);
  assert.equal(persist.calls.length, 0, "rejected send must never persist as sent");
});

test("provider rejection (Messenger token error): throws, nothing persisted", async () => {
  const fetchMock = mockFetch(() =>
    jsonResponse(400, { error: { message: "Invalid OAuth access token", code: 190 } }),
  );
  const persist = stubPersist();
  await assert.rejects(
    sendStaffReply(conversation("MESSENGER", "psid-test-1"), "হ্যালো", {
      reader: fullReader,
      isInboxEnabled: () => true,
      fetchImpl: fetchMock.fetchImpl,
      persistOutbound: persist.persistOutbound,
    }),
    (err: unknown) => err instanceof MetaSendError && err.code === "META_190",
  );
  assert.equal(persist.calls.length, 0);
});

test("network failure: NETWORK error, nothing persisted", async () => {
  const fetchMock = mockFetch(() => {
    throw new Error("socket hang up");
  });
  const persist = stubPersist();
  await assert.rejects(
    sendStaffReply(conversation("INSTAGRAM", "igsid-test-1"), "হ্যালো", {
      reader: fullReader,
      isInboxEnabled: () => true,
      fetchImpl: fetchMock.fetchImpl,
      persistOutbound: persist.persistOutbound,
    }),
    (err: unknown) => err instanceof MetaSendError && err.code === "NETWORK",
  );
  assert.equal(persist.calls.length, 0);
});

test("HTTP 200 without a platform message id is NOT recorded as sent", async () => {
  const fetchMock = mockFetch(() => jsonResponse(200, { recipient_id: "psid-test-1" }));
  const persist = stubPersist();
  await assert.rejects(
    sendStaffReply(conversation("MESSENGER", "psid-test-1"), "হ্যালো", {
      reader: fullReader,
      isInboxEnabled: () => true,
      fetchImpl: fetchMock.fetchImpl,
      persistOutbound: persist.persistOutbound,
    }),
    (err: unknown) => err instanceof MetaSendError && err.code === "UNRECOGNIZED_RESPONSE",
  );
  assert.equal(persist.calls.length, 0);
});

test("empty message text: rejected before any fetch", async () => {
  const fetchMock = mockFetch(() => jsonResponse(200, { message_id: "mid.nope" }));
  const persist = stubPersist();
  await assert.rejects(
    sendStaffReply(conversation("MESSENGER", "psid-test-1"), "   ", {
      reader: fullReader,
      isInboxEnabled: () => true,
      fetchImpl: fetchMock.fetchImpl,
      persistOutbound: persist.persistOutbound,
    }),
    (err: unknown) => err instanceof MetaSendError && err.code === "EMPTY_MESSAGE",
  );
  assert.equal(fetchMock.calls.length, 0);
  assert.equal(persist.calls.length, 0);
});

/* ------------------------------------------------------------------ */
/* Success paths: persist exactly once, with the platform id           */
/* ------------------------------------------------------------------ */

test("Messenger success: RESPONSE payload, bearer header, persist with platform id", async () => {
  const fetchMock = mockFetch(() =>
    jsonResponse(200, { recipient_id: "psid-test-1", message_id: "mid.out.1" }),
  );
  const persist = stubPersist();
  const outcome = await sendStaffReply(conversation("MESSENGER", "psid-test-1"), "দাম ৫০০ টাকা", {
    reader: fullReader,
    isInboxEnabled: () => true,
    fetchImpl: fetchMock.fetchImpl,
    persistOutbound: persist.persistOutbound,
  });
  assert.equal(outcome.status, "sent");
  if (outcome.status === "sent") assert.equal(outcome.platformMessageId, "mid.out.1");
  assert.equal(persist.calls.length, 1);
  assert.equal(persist.calls[0]?.externalMessageId, "mid.out.1");
  assert.ok(!JSON.stringify(outcome).includes(PAGE_TOKEN));

  assert.equal(fetchMock.calls.length, 1);
  const call = fetchMock.calls[0]!;
  assert.ok(call.url.endsWith("/me/messages"));
  assert.ok(!call.url.includes(PAGE_TOKEN), "token must not ride the URL");
  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers.Authorization, `Bearer ${PAGE_TOKEN}`);
  const payload = JSON.parse(String(call.init.body)) as Record<string, unknown>;
  assert.equal(payload.messaging_type, "RESPONSE");
  assert.deepEqual(payload.recipient, { id: "psid-test-1" });
  assert.deepEqual(payload.message, { text: "দাম ৫০০ টাকা" });
});

test("WhatsApp success: Cloud API URL/payload, digits-only recipient, persist once", async () => {
  const fetchMock = mockFetch(() =>
    jsonResponse(200, {
      messaging_product: "whatsapp",
      contacts: [{ input: "8801700000000", wa_id: "8801700000000" }],
      messages: [{ id: "wamid.out.1" }],
    }),
  );
  const persist = stubPersist();
  const outcome = await sendStaffReply(conversation("WHATSAPP", "+8801700000000"), "ধন্যবাদ!", {
    reader: fullReader,
    isInboxEnabled: () => true,
    fetchImpl: fetchMock.fetchImpl,
    persistOutbound: persist.persistOutbound,
  });
  assert.equal(outcome.status, "sent");
  assert.equal(persist.calls.length, 1);
  assert.equal(persist.calls[0]?.externalMessageId, "wamid.out.1");
  assert.ok(!JSON.stringify(outcome).includes(WA_TOKEN));

  const call = fetchMock.calls[0]!;
  assert.ok(call.url.endsWith("/wa-phone-123/messages"));
  const payload = JSON.parse(String(call.init.body)) as {
    messaging_product: string;
    to: string;
    type: string;
    text: { body: string };
  };
  assert.equal(payload.messaging_product, "whatsapp");
  assert.equal(payload.to, "8801700000000");
  assert.equal(payload.type, "text");
  assert.equal(payload.text.body, "ধন্যবাদ!");
});
