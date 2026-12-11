/**
 * Facebook COMMENTS contract tests — W3 (2026-12-11 inbox programme;
 * audit gap #2: comments were completely absent).
 *
 * Covers: feed payload parsing (add/edited/remove/hide, own-Page
 * ignore, non-comment feed items ignored), ingestion dedupe on
 * (FACEBOOK_COMMENT, comment_id) incl. webhook replay through
 * handleMetaWebhookPost, edit/remove/hide honesty, private/public
 * reply + moderation Graph calls with persist-only-on-success,
 * unconfigured -> queued with no fetch, flag OFF -> FEATURE_LOCKED,
 * and the W5 keyword matcher (Bangla + English).
 *
 * Fetch + store + settings are injected — no network, no DB.
 * Run: npx tsx --test src/inbox/comments.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import {
  FACEBOOK_COMMENT_CHANNEL,
  ingestCommentEvent,
  matchCommentKeywords,
  moderateComment,
  parsePageFeedCommentEvents,
  sendCommentReply,
  type CommentConversationRow,
  type CommentMessageRow,
  type CommentStore,
  type MetaSettingsReader,
} from "./comments";
import { handleMetaWebhookPost } from "./meta-channels";

const PAGE_ID = "page-123";
const PAGE_TOKEN = "page-token-not-real";

function reader(values: Record<string, string>): MetaSettingsReader {
  return { getSetting: async (key) => values[key] ?? null };
}

const configuredReader = reader({
  "meta.app_secret": "test-app-secret-not-real",
  "meta.webhook_verify_token": "test-verify-token-not-real",
  "meta.page_id": PAGE_ID,
  "meta.page_access_token": PAGE_TOKEN,
});

/* In-memory store reproducing the DB unique constraints. */
function memoryStore() {
  const conversations = new Map<string, CommentConversationRow>();
  const byThread = new Map<string, string>();
  const messages: CommentMessageRow[] = [];
  let seq = 0;
  const store: CommentStore = {
    async upsertCommentConversation(input) {
      const key = `${FACEBOOK_COMMENT_CHANNEL}:${input.externalThreadId}`;
      const existingId = byThread.get(key);
      if (existingId) {
        const row = conversations.get(existingId)!;
        row.customerName = input.customerName;
        row.externalPostId = input.externalPostId;
        row.externalUserId = input.externalUserId;
        return row;
      }
      const row: CommentConversationRow = {
        id: `conv-${++seq}`,
        channel: FACEBOOK_COMMENT_CHANNEL,
        sourceType: "COMMENT",
        externalPostId: input.externalPostId,
        externalUserId: input.externalUserId,
        customerName: input.customerName,
      };
      conversations.set(row.id, row);
      byThread.set(key, row.id);
      return row;
    },
    async getConversation(id) {
      return conversations.get(id) ?? null;
    },
    async findMessageByExternalId(channel, externalMessageId) {
      return (
        messages.find((m) => m.channel === channel && m.externalMessageId === externalMessageId) ??
        null
      );
    },
    async findMessageByCommentId(commentId) {
      return messages.find((m) => m.externalCommentId === commentId) ?? null;
    },
    async latestInboundComment(conversationId) {
      const inbound = messages.filter(
        (m) => m.conversationId === conversationId && m.direction === "INBOUND" && m.kind === "COMMENT",
      );
      return inbound[inbound.length - 1] ?? null;
    },
    async createMessage(input) {
      if (
        messages.some(
          (m) => m.channel === input.channel && m.externalMessageId === input.externalMessageId,
        )
      ) {
        throw Object.assign(new Error("unique"), { code: "P2002" });
      }
      const row: CommentMessageRow = {
        id: `msg-${++seq}`,
        conversationId: input.conversationId,
        channel: input.channel,
        direction: input.direction,
        kind: input.kind,
        body: input.body,
        externalMessageId: input.externalMessageId,
        externalCommentId: input.externalCommentId,
        metaJson: input.metaJson,
        createdAt: input.createdAt ?? new Date(),
      };
      messages.push(row);
      return row;
    },
    async updateMessage(id, patch) {
      const row = messages.find((m) => m.id === id)!;
      if (patch.body !== undefined) row.body = patch.body;
      row.metaJson = patch.metaJson;
      return row;
    },
    async touchConversation() {},
  };
  return { store, conversations, messages };
}

function feedPayload(value: Record<string, unknown>, entryId = PAGE_ID) {
  return {
    object: "page",
    entry: [{ id: entryId, time: 1_700_000_000, changes: [{ field: "feed", value }] }],
  };
}

function commentValue(overrides: Record<string, unknown> = {}) {
  return {
    item: "comment",
    verb: "add",
    comment_id: "post-9_comment-1",
    post_id: "post-9",
    parent_id: "post-9",
    from: { id: "user-77", name: "Rahim Uddin" },
    message: "দাম কত ভাই?",
    created_time: 1_700_000_000,
    permalink_url: "https://facebook.example/post-9?comment_id=comment-1",
    ...overrides,
  };
}

function mockFetch(response: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return response();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */

test("parse: comment add -> event with post+commenter thread, name, permalink", () => {
  const events = parsePageFeedCommentEvents(feedPayload(commentValue()), { pageId: PAGE_ID });
  assert.equal(events.length, 1);
  const e = events[0]!;
  assert.equal(e.verb, "add");
  assert.equal(e.commentId, "post-9_comment-1");
  assert.equal(e.postId, "post-9");
  assert.equal(e.fromId, "user-77");
  assert.equal(e.fromName, "Rahim Uddin");
  assert.equal(e.message, "দাম কত ভাই?");
  assert.equal(e.externalThreadId, "post-9:user-77");
  assert.equal(e.permalink, "https://facebook.example/post-9?comment_id=comment-1");
});

test("parse: own-Page comments ignored (configured page id AND entry id)", () => {
  const own = commentValue({ from: { id: PAGE_ID, name: "Our Shop" } });
  assert.deepEqual(parsePageFeedCommentEvents(feedPayload(own), { pageId: PAGE_ID }), []);
  // Even without a configured page id, entry.id is the Page id.
  assert.deepEqual(parsePageFeedCommentEvents(feedPayload(own), {}), []);
});

test("parse: non-comment feed items, other fields/objects, junk -> nothing", () => {
  assert.deepEqual(
    parsePageFeedCommentEvents(feedPayload(commentValue({ item: "post" })), { pageId: PAGE_ID }),
    [],
  );
  assert.deepEqual(
    parsePageFeedCommentEvents(feedPayload(commentValue({ item: "reaction", verb: "add" })), {}),
    [],
  );
  assert.deepEqual(parsePageFeedCommentEvents({ object: "instagram", entry: [] }, {}), []);
  assert.deepEqual(parsePageFeedCommentEvents(null, {}), []);
  assert.deepEqual(parsePageFeedCommentEvents("garbage", {}), []);
  // Legacy sender_id/sender_name shape still parses.
  const legacy = commentValue({ from: undefined, sender_id: "user-9", sender_name: "Karim" });
  const events = parsePageFeedCommentEvents(feedPayload(legacy), { pageId: PAGE_ID });
  assert.equal(events[0]?.fromId, "user-9");
  assert.equal(events[0]?.fromName, "Karim");
});

/* ------------------------------------------------------------------ */
/* Ingestion + dedupe                                                  */
/* ------------------------------------------------------------------ */

test("ingest: add creates FACEBOOK_COMMENT conversation + COMMENT message; replay dedupes", async () => {
  const { store, conversations, messages } = memoryStore();
  const [event] = parsePageFeedCommentEvents(feedPayload(commentValue()), { pageId: PAGE_ID });
  const first = await ingestCommentEvent(event!, { store });
  assert.equal(first.action, "created");
  assert.equal(first.duplicate, false);
  const conv = [...conversations.values()][0]!;
  assert.equal(conv.channel, "FACEBOOK_COMMENT");
  assert.equal(conv.sourceType, "COMMENT");
  assert.equal(conv.externalPostId, "post-9");
  assert.equal(conv.externalUserId, "user-77");
  assert.equal(conv.customerName, "Rahim Uddin");
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.kind, "COMMENT");
  assert.equal(messages[0]?.direction, "INBOUND");
  assert.equal(messages[0]?.externalCommentId, "post-9_comment-1");
  assert.equal(messages[0]?.metaJson?.postId, "post-9");

  const replay = await ingestCommentEvent(event!, { store });
  assert.equal(replay.duplicate, true);
  assert.equal(messages.length, 1);
  assert.equal(conversations.size, 1);
});

test("ingest: edited updates body, remove placeholders + flags, hide flips moderation", async () => {
  const { store, messages } = memoryStore();
  const parse = (v: Record<string, unknown>) =>
    parsePageFeedCommentEvents(feedPayload(commentValue(v)), { pageId: PAGE_ID })[0]!;
  await ingestCommentEvent(parse({}), { store });

  const edited = await ingestCommentEvent(
    parse({ verb: "edited", message: "দাম কত ভাই? ডেলিভারি সহ" }),
    { store },
  );
  assert.equal(edited.action, "updated");
  assert.equal(messages[0]?.body, "দাম কত ভাই? ডেলিভারি সহ");
  assert.equal(messages[0]?.metaJson?.edited, true);

  const hidden = await ingestCommentEvent(parse({ verb: "hide", message: "" }), { store });
  assert.equal(hidden.action, "hidden");
  assert.equal(messages[0]?.metaJson?.moderation, "hidden");
  assert.equal(messages[0]?.body, "দাম কত ভাই? ডেলিভারি সহ"); // staff still see it

  const removed = await ingestCommentEvent(parse({ verb: "remove", message: "" }), { store });
  assert.equal(removed.action, "removed");
  assert.equal(messages[0]?.metaJson?.removed, true);
  assert.ok(!String(messages[0]?.body).includes("দাম")); // original not retained

  // Remove for a comment we never stored: honest no-op.
  const unknown = await ingestCommentEvent(
    parse({ verb: "remove", comment_id: "post-9_nope", message: "" }),
    { store },
  );
  assert.equal(unknown.action, "ignored");
});

test("webhook: feed comment ingests via handleMetaWebhookPost; replay counts duplicate; flag OFF stores nothing", async () => {
  const { store, messages } = memoryStore();
  const body = JSON.stringify(feedPayload(commentValue()));
  const sign = (b: string) =>
    `sha256=${createHmac("sha256", "test-app-secret-not-real").update(b, "utf8").digest("hex")}`;
  const deps = {
    reader: configuredReader,
    ingest: async () => ({ duplicate: false }),
    ingestComment: (event: Parameters<typeof ingestCommentEvent>[0]) =>
      ingestCommentEvent(event, { store }),
    isInboxEnabled: () => true,
  };
  const first = await handleMetaWebhookPost(body, sign(body), deps);
  assert.equal(first.status, 200);
  assert.deepEqual(first.json?.comments, {
    received: 1,
    ingested: 1,
    duplicates: 0,
    updated: 0,
    ignored: 0,
  });
  const replay = await handleMetaWebhookPost(body, sign(body), deps);
  assert.deepEqual(replay.json?.comments, {
    received: 1,
    ingested: 0,
    duplicates: 1,
    updated: 0,
    ignored: 0,
  });
  assert.equal(messages.length, 1);

  const off = await handleMetaWebhookPost(body, sign(body), {
    ...deps,
    isInboxEnabled: () => false,
  });
  assert.deepEqual(off.json, { received: true, ignored: "feature_off" });
  assert.equal(messages.length, 1);
});

/* ------------------------------------------------------------------ */
/* Reply + moderation                                                  */
/* ------------------------------------------------------------------ */

async function seeded() {
  const mem = memoryStore();
  const [event] = parsePageFeedCommentEvents(feedPayload(commentValue()), { pageId: PAGE_ID });
  const { conversationId } = await ingestCommentEvent(event!, { store: mem.store });
  return { ...mem, conversationId: conversationId! };
}

test("private reply: POST private_replies, persists TEXT + privateReply in comment thread", async () => {
  const { store, messages, conversationId } = await seeded();
  const { fetchImpl, calls } = mockFetch(() => json({ id: "mid.private.1", recipient_id: "user-77" }));
  const outcome = await sendCommentReply(
    { conversationId, mode: "private", body: "ভাই, ইনবক্সে দাম পাঠালাম" },
    { store, reader: configuredReader, fetchImpl, isInboxEnabled: () => true },
  );
  assert.equal(outcome.status, "sent");
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.url.endsWith("/post-9_comment-1/private_replies"));
  assert.equal(
    (calls[0]!.init.headers as Record<string, string>).Authorization,
    `Bearer ${PAGE_TOKEN}`,
  );
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { message: "ভাই, ইনবক্সে দাম পাঠালাম" });
  const outbound = messages.find((m) => m.direction === "OUTBOUND")!;
  assert.equal(outbound.kind, "TEXT");
  assert.equal(outbound.externalMessageId, "mid.private.1");
  assert.equal(outbound.metaJson?.privateReply, true);
  assert.equal(outbound.metaJson?.commentId, "post-9_comment-1");
  assert.ok(!JSON.stringify(outcome).includes(PAGE_TOKEN));
});

test("public reply: POST /comments, persists COMMENT with new comment id", async () => {
  const { store, messages, conversationId } = await seeded();
  const { fetchImpl, calls } = mockFetch(() => json({ id: "post-9_reply-1" }));
  const outcome = await sendCommentReply(
    { conversationId, mode: "public", body: "দাম ৫০০ টাকা ভাই" },
    { store, reader: configuredReader, fetchImpl, isInboxEnabled: () => true },
  );
  assert.equal(outcome.status, "sent");
  assert.ok(calls[0]!.url.endsWith("/post-9_comment-1/comments"));
  const outbound = messages.find((m) => m.direction === "OUTBOUND")!;
  assert.equal(outbound.kind, "COMMENT");
  assert.equal(outbound.externalCommentId, "post-9_reply-1");
  assert.equal(outbound.metaJson?.publicReply, true);
});

test("reply: provider rejection throws Meta's message and persists NOTHING", async () => {
  const { store, messages, conversationId } = await seeded();
  const { fetchImpl } = mockFetch(() =>
    json({ error: { message: "Comment is too old for private reply", code: 10900 } }, 400),
  );
  await assert.rejects(
    sendCommentReply(
      { conversationId, mode: "private", body: "hi" },
      { store, reader: configuredReader, fetchImpl, isInboxEnabled: () => true },
    ),
    /Comment is too old/,
  );
  assert.equal(messages.filter((m) => m.direction === "OUTBOUND").length, 0);
});

test("reply + moderate: unconfigured -> queued, no fetch; flag OFF -> FEATURE_LOCKED", async () => {
  const { store, conversationId } = await seeded();
  const { fetchImpl, calls } = mockFetch(() => json({ id: "x" }));
  const queued = await sendCommentReply(
    { conversationId, mode: "public", body: "hi" },
    { store, reader: reader({}), fetchImpl, isInboxEnabled: () => true },
  );
  assert.equal(queued.status, "queued");
  if (queued.status === "queued") {
    assert.ok(queued.missingFields.includes("meta.page_access_token"));
  }
  const queuedMod = await moderateComment(
    { conversationId, action: "hide" },
    { store, reader: reader({}), fetchImpl, isInboxEnabled: () => true },
  );
  assert.equal(queuedMod.status, "queued");
  assert.equal(calls.length, 0);

  await assert.rejects(
    sendCommentReply(
      { conversationId, mode: "public", body: "hi" },
      { store, reader: configuredReader, fetchImpl, isInboxEnabled: () => false },
    ),
    (err: unknown) => (err as { code?: string }).code === "FEATURE_LOCKED",
  );
  assert.equal(calls.length, 0);
});

test("moderate: hide POSTs is_hidden, delete DELETEs; metaJson written only on success", async () => {
  const { store, messages, conversationId } = await seeded();
  const ok = mockFetch(() => json({ success: true }));
  const hidden = await moderateComment(
    { conversationId, action: "hide", commentId: "post-9_comment-1" },
    { store, reader: configuredReader, fetchImpl: ok.fetchImpl, isInboxEnabled: () => true },
  );
  assert.equal(hidden.status, "done");
  assert.equal(ok.calls[0]!.init.method, "POST");
  assert.deepEqual(JSON.parse(String(ok.calls[0]!.init.body)), { is_hidden: true });
  assert.equal(messages[0]?.metaJson?.moderation, "hidden");

  const failing = mockFetch(() => json({ error: { message: "No permission", code: 200 } }, 403));
  await assert.rejects(
    moderateComment(
      { conversationId, action: "delete", commentId: "post-9_comment-1" },
      { store, reader: configuredReader, fetchImpl: failing.fetchImpl, isInboxEnabled: () => true },
    ),
    /No permission/,
  );
  // Failed delete changed nothing locally.
  assert.equal(messages[0]?.metaJson?.moderation, "hidden");
  assert.equal(messages[0]?.body, "দাম কত ভাই?");

  const deleted = await moderateComment(
    { conversationId, action: "delete", commentId: "post-9_comment-1" },
    { store, reader: configuredReader, fetchImpl: ok.fetchImpl, isInboxEnabled: () => true },
  );
  assert.equal(deleted.status, "done");
  assert.equal(ok.calls[1]!.init.method, "DELETE");
  assert.equal(messages[0]?.metaJson?.moderation, "deleted");
  assert.equal(messages[0]?.metaJson?.removed, true);
});

test("reply: comment from another conversation / unknown conversation rejected", async () => {
  const { store, conversationId } = await seeded();
  const { fetchImpl, calls } = mockFetch(() => json({ id: "x" }));
  await assert.rejects(
    sendCommentReply(
      { conversationId, mode: "public", body: "hi", commentId: "post-9_other" },
      { store, reader: configuredReader, fetchImpl, isInboxEnabled: () => true },
    ),
    (err: unknown) => (err as { code?: string }).code === "COMMENT_NOT_FOUND",
  );
  await assert.rejects(
    sendCommentReply(
      { conversationId: "conv-nope", mode: "public", body: "hi" },
      { store, reader: configuredReader, fetchImpl, isInboxEnabled: () => true },
    ),
    (err: unknown) => (err as { code?: string }).code === "CONVERSATION_NOT_FOUND",
  );
  assert.equal(calls.length, 0);
});

/* ------------------------------------------------------------------ */
/* Keyword groundwork                                                  */
/* ------------------------------------------------------------------ */

test("matchCommentKeywords: Bangla + English contains, case/space-insensitive, empties ignored", () => {
  const rules = [
    { id: "price", keywords: ["দাম", "price", "কত টাকা"] },
    { id: "order", keywords: ["order", "অর্ডার"] },
    { id: "empty", keywords: ["", "   "] },
  ];
  const bn = matchCommentKeywords("ভাই দাম কত?", rules);
  assert.equal(bn.matched, true);
  assert.deepEqual(bn.rules.map((r) => r.id), ["price"]);
  assert.deepEqual(bn.keywords, ["দাম"]);

  const en = matchCommentKeywords("  PRICE   please, want to Order ", rules);
  assert.deepEqual(en.rules.map((r) => r.id), ["price", "order"]);

  const none = matchCommentKeywords("সুন্দর পণ্য!", rules);
  assert.equal(none.matched, false);
  assert.deepEqual(none.rules, []);
  assert.equal(matchCommentKeywords("", rules).matched, false);
});
