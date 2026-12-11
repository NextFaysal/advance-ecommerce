/**
 * Facebook Page COMMENTS — W3 of the inbox F-commerce programme
 * (audit: ~/workspace/ecommerce-platform/inbox-fcommerce-audit-2026-12-11.md,
 * gap #2: comments were completely absent).
 *
 * Three pieces, all behind module.f_commerce:
 *
 * 1. RECEIVE — Page feed webhook entries (object=page,
 *    entry[].changes[] with field="feed", value.item="comment") are
 *    parsed by parsePageFeedCommentEvents() and persisted by
 *    ingestCommentEvent(). The webhook handler
 *    (src/inbox/meta-channels.ts handleMetaWebhookPost) calls this
 *    ONLY after signature verification and the flag-OFF gate, so a
 *    switched-off add-on never accumulates comments either.
 *    A comment conversation is channel="FACEBOOK_COMMENT",
 *    sourceType="COMMENT", externalThreadId="<postId>:<commenterId>"
 *    (one thread per commenter per post), externalPostId=<postId>,
 *    externalUserId=<commenterId>, customerName=<sender name>.
 *    Each comment is a message kind="COMMENT", direction=INBOUND,
 *    externalCommentId=<comment_id> and externalMessageId=<comment_id>
 *    too, so the existing (channel, externalMessageId) unique
 *    constraint dedupes Meta webhook retries. metaJson carries
 *    { postId, parentId, permalink }.
 *    Our OWN Page's comments (from.id == page id — e.g. the echo of a
 *    public reply staff just posted) are ignored at parse time.
 *    verb=edited updates the stored body (+ metaJson.edited);
 *    verb=remove replaces the body with an honest Bangla placeholder
 *    and sets metaJson.removed (the original text is NOT retained —
 *    the customer deleted it on the platform);
 *    verb=hide/unhide only flips metaJson.moderation.
 *
 * 2. REPLY — sendCommentReply(): private reply via Graph
 *    POST /{comment_id}/private_replies {message} (opens a Messenger
 *    thread with the commenter on Meta's side; locally the outbound
 *    row stays in the COMMENT conversation as kind="TEXT" with
 *    metaJson.privateReply=true — we deliberately do NOT fabricate a
 *    MESSENGER conversation, because the webhook will create/link the
 *    real one if the customer answers), public reply via
 *    POST /{comment_id}/comments {message} (persisted kind="COMMENT"
 *    with the new comment id; its feed-webhook echo is own-page and
 *    ignored, so no duplicate).
 *
 * 3. MODERATION — moderateComment(): hide/unhide via
 *    POST /{comment_id} {is_hidden}, delete via DELETE /{comment_id};
 *    metaJson.moderation records hidden|visible|deleted only AFTER
 *    Meta accepts.
 *
 * Honesty contract (same as src/inbox/send.ts): flag OFF -> throws
 * FEATURE_LOCKED before anything; channel not configured -> honest
 * { status: "queued" } with NO fetch and NO persistence; provider
 * rejection -> CommentSendError with Meta's own message and nothing
 * persisted/marked; outbound rows persist only after provider
 * success, carrying the platform id. Tokens ride only the
 * Authorization header and never appear in outcomes or errors.
 *
 * Settings reader, fetch and the persistence store are injectable so
 * everything is unit-testable with zero network and zero DB
 * (comments.test.ts). Defaults lazily import Settings/prisma so
 * importing this module stays side-effect free.
 */
import { demoInboxFlags, isInboxEnabled } from "./flags";
import {
  META_CHANNEL_FIELDS,
  META_CORE_FIELDS,
  META_KEYS,
  type MetaSettingsReader,
} from "./meta-channels";

export const FACEBOOK_COMMENT_CHANNEL = "FACEBOOK_COMMENT";
export const COMMENT_MESSAGE_KIND = "COMMENT";
/** Same Graph version pin as src/inbox/send.ts (META_GRAPH_BASE). */
export const COMMENT_GRAPH_BASE = "https://graph.facebook.com/v19.0";

export type { MetaSettingsReader };

type FetchLike = typeof fetch;

/* ------------------------------------------------------------------ */
/* Feed webhook parsing (pure)                                         */
/* ------------------------------------------------------------------ */

export type CommentVerb = "add" | "edited" | "remove" | "hide" | "unhide";

export interface ParsedCommentEvent {
  verb: CommentVerb;
  commentId: string;
  postId: string;
  /** Parent comment id for replies-to-comments; null for top-level. */
  parentId: string | null;
  /** Commenter id as Meta reports it in the feed payload (from.id). */
  fromId: string;
  fromName: string;
  /** Comment text; honest placeholder for attachment-only comments. */
  message: string;
  permalink: string | null;
  /** Platform created_time, ISO. */
  createdAtIso: string;
  /** externalThreadId for the conversation: "<postId>:<commenterId>". */
  externalThreadId: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const VERBS: ReadonlySet<string> = new Set(["add", "edited", "remove", "hide", "unhide"]);

/**
 * Page feed payload -> the comment events it carries. Anything that
 * is not object=page + changes[field=feed] + value.item=comment with
 * a known verb yields nothing (post adds, reactions, shares, status
 * edits etc. never create inbox rows). Own-Page comments are dropped
 * here: from.id equal to the configured page id OR to the entry id
 * (the entry id IS the Page id in feed webhooks).
 */
export function parsePageFeedCommentEvents(
  payload: unknown,
  opts: { pageId?: string } = {},
): ParsedCommentEvent[] {
  const root = asRecord(payload);
  if (!root || str(root.object) !== "page") return [];
  const out: ParsedCommentEvent[] = [];
  for (const entryRaw of asArray(root.entry)) {
    const entry = asRecord(entryRaw);
    if (!entry) continue;
    const entryPageId = str(entry.id);
    for (const changeRaw of asArray(entry.changes)) {
      const change = asRecord(changeRaw);
      if (!change || str(change.field) !== "feed") continue;
      const value = asRecord(change.value);
      if (!value || str(value.item) !== "comment") continue;
      const verb = str(value.verb);
      if (!VERBS.has(verb)) continue;
      const commentId = str(value.comment_id);
      const postId = str(value.post_id);
      if (!commentId || !postId) continue;
      // Sender identity: current payloads carry from{id,name}; older
      // feed payloads carry sender_id/sender_name. Accept both.
      const from = asRecord(value.from);
      const fromId = str(from?.id) || str(value.sender_id);
      const fromName = str(from?.name) || str(value.sender_name);
      if (!fromId) continue;
      if (fromId === entryPageId || (opts.pageId && fromId === opts.pageId)) {
        continue; // our own Page commenting/replying — never an inbox row
      }
      let message = str(value.message);
      if (!message && verb === "add") {
        // Attachment-only comment (photo/video/sticker): honest
        // placeholder, never invented text. No text AND no
        // attachment marker is not a comment we can show — skip.
        if (value.photo || value.video) message = "[ছবিসহ মন্তব্য]";
        else continue;
      }
      const createdSec =
        typeof value.created_time === "number" ? value.created_time : Number(value.created_time);
      out.push({
        verb: verb as CommentVerb,
        commentId,
        postId,
        parentId: str(value.parent_id) || null,
        fromId,
        fromName: fromName || "Facebook customer",
        message,
        permalink: str(value.permalink_url) || str(value.permalink) || null,
        createdAtIso:
          Number.isFinite(createdSec) && createdSec > 0
            ? new Date(createdSec * 1000).toISOString()
            : new Date().toISOString(),
        externalThreadId: `${postId}:${fromId}`,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Persistence store (injectable; default = prisma)                    */
/* ------------------------------------------------------------------ */

export interface CommentConversationRow {
  id: string;
  channel: string;
  sourceType: string;
  externalPostId: string | null;
  externalUserId: string | null;
  customerName: string | null;
}

export interface CommentMessageRow {
  id: string;
  conversationId: string;
  channel: string;
  direction: string;
  kind: string;
  body: string | null;
  externalMessageId: string;
  externalCommentId: string | null;
  metaJson: Record<string, unknown> | null;
  createdAt: Date;
}

export interface CommentStore {
  upsertCommentConversation(input: {
    externalThreadId: string;
    externalPostId: string;
    externalUserId: string;
    customerName: string;
    at: Date;
  }): Promise<CommentConversationRow>;
  getConversation(id: string): Promise<CommentConversationRow | null>;
  findMessageByExternalId(
    channel: string,
    externalMessageId: string,
  ): Promise<CommentMessageRow | null>;
  findMessageByCommentId(commentId: string): Promise<CommentMessageRow | null>;
  /** Latest INBOUND comment in a conversation (default reply target). */
  latestInboundComment(conversationId: string): Promise<CommentMessageRow | null>;
  createMessage(input: {
    conversationId: string;
    channel: string;
    externalMessageId: string;
    externalCommentId: string | null;
    direction: "INBOUND" | "OUTBOUND";
    kind: string;
    body: string;
    metaJson: Record<string, unknown>;
    createdAt?: Date;
  }): Promise<CommentMessageRow>;
  updateMessage(
    id: string,
    patch: { body?: string; metaJson: Record<string, unknown> },
  ): Promise<CommentMessageRow>;
  touchConversation(id: string, at: Date, inbound: boolean): Promise<void>;
}

function metaOf(row: { metaJson: unknown }): Record<string, unknown> | null {
  const meta = asRecord(row.metaJson);
  return meta ? { ...meta } : null;
}

async function defaultStore(): Promise<CommentStore> {
  const { prisma } = await import("@advance-ecommerce/db");
  const toMessage = (row: {
    id: string;
    conversationId: string;
    channel: string;
    direction: string;
    kind: string;
    body: string | null;
    externalMessageId: string;
    externalCommentId: string | null;
    metaJson: unknown;
    createdAt: Date;
  }): CommentMessageRow => ({ ...row, metaJson: metaOf(row) });
  return {
    async upsertCommentConversation(input) {
      const row = await prisma.inboxConversation.upsert({
        where: {
          channel_externalThreadId: {
            channel: FACEBOOK_COMMENT_CHANNEL,
            externalThreadId: input.externalThreadId,
          },
        },
        create: {
          channel: FACEBOOK_COMMENT_CHANNEL,
          externalThreadId: input.externalThreadId,
          sourceType: "COMMENT",
          externalPostId: input.externalPostId,
          externalUserId: input.externalUserId,
          customerName: input.customerName,
          status: "OPEN",
          lastMessageAt: input.at,
          lastInboundAt: input.at,
        },
        update: {
          customerName: input.customerName,
          externalPostId: input.externalPostId,
          externalUserId: input.externalUserId,
          lastMessageAt: input.at,
          lastInboundAt: input.at,
        },
      });
      return row;
    },
    async getConversation(id) {
      return prisma.inboxConversation.findUnique({ where: { id } });
    },
    async findMessageByExternalId(channel, externalMessageId) {
      const row = await prisma.inboxMessage.findUnique({
        where: { channel_externalMessageId: { channel, externalMessageId } },
      });
      return row ? toMessage(row) : null;
    },
    async findMessageByCommentId(commentId) {
      const row = await prisma.inboxMessage.findFirst({
        where: { externalCommentId: commentId, channel: FACEBOOK_COMMENT_CHANNEL },
        orderBy: { createdAt: "asc" },
      });
      return row ? toMessage(row) : null;
    },
    async latestInboundComment(conversationId) {
      const row = await prisma.inboxMessage.findFirst({
        where: { conversationId, direction: "INBOUND", kind: COMMENT_MESSAGE_KIND },
        orderBy: { createdAt: "desc" },
      });
      return row ? toMessage(row) : null;
    },
    async createMessage(input) {
      const row = await prisma.inboxMessage.create({
        data: {
          conversationId: input.conversationId,
          channel: input.channel,
          externalMessageId: input.externalMessageId,
          externalCommentId: input.externalCommentId,
          direction: input.direction,
          kind: input.kind,
          body: input.body,
          metaJson: input.metaJson as never,
          ...(input.createdAt ? { createdAt: input.createdAt } : {}),
        },
      });
      return toMessage(row);
    },
    async updateMessage(id, patch) {
      const row = await prisma.inboxMessage.update({
        where: { id },
        data: {
          ...(patch.body !== undefined ? { body: patch.body } : {}),
          metaJson: patch.metaJson as never,
        },
      });
      return toMessage(row);
    },
    async touchConversation(id, at, inbound) {
      await prisma.inboxConversation.update({
        where: { id },
        data: { lastMessageAt: at, ...(inbound ? { lastInboundAt: at } : {}) },
      });
    },
  };
}

/* ------------------------------------------------------------------ */
/* Ingestion                                                           */
/* ------------------------------------------------------------------ */

export interface CommentIngestResult {
  /** True when (channel, externalMessageId) already existed — replay no-op. */
  duplicate: boolean;
  /** What happened: created | updated | removed | hidden | visible | ignored. */
  action: "created" | "updated" | "removed" | "hidden" | "visible" | "ignored";
  conversationId?: string;
  messageId?: string;
}

const REMOVED_BODY = "[মন্তব্যটি মুছে ফেলা হয়েছে]";

function isUniqueViolation(err: unknown): boolean {
  return asRecord(err)?.code === "P2002";
}

/**
 * Persist one parsed feed comment event. Dedupe rides the existing
 * (channel, externalMessageId) unique constraint with
 * externalMessageId = comment_id: a Meta retry is a no-op, including
 * the race where two deliveries land concurrently (P2002 -> duplicate).
 */
export async function ingestCommentEvent(
  event: ParsedCommentEvent,
  deps: { store?: CommentStore } = {},
): Promise<CommentIngestResult> {
  const store = deps.store ?? (await defaultStore());
  const at = new Date(event.createdAtIso);

  if (event.verb === "add" || event.verb === "edited") {
    const existing = await store.findMessageByExternalId(
      FACEBOOK_COMMENT_CHANNEL,
      event.commentId,
    );
    if (existing && event.verb === "add") {
      return { duplicate: true, action: "ignored", conversationId: existing.conversationId, messageId: existing.id };
    }
    if (existing && event.verb === "edited") {
      const updated = await store.updateMessage(existing.id, {
        body: event.message || existing.body || REMOVED_BODY,
        metaJson: { ...(existing.metaJson ?? {}), edited: true, editedAt: at.toISOString(), removed: false },
      });
      return { duplicate: false, action: "updated", conversationId: updated.conversationId, messageId: updated.id };
    }
    // add, or edited for a comment whose add we never saw (subscription
    // started late): create it, marked edited when applicable.
    const conversation = await store.upsertCommentConversation({
      externalThreadId: event.externalThreadId,
      externalPostId: event.postId,
      externalUserId: event.fromId,
      customerName: event.fromName,
      at,
    });
    try {
      const created = await store.createMessage({
        conversationId: conversation.id,
        channel: FACEBOOK_COMMENT_CHANNEL,
        externalMessageId: event.commentId,
        externalCommentId: event.commentId,
        direction: "INBOUND",
        kind: COMMENT_MESSAGE_KIND,
        body: event.message,
        metaJson: {
          postId: event.postId,
          parentId: event.parentId,
          permalink: event.permalink,
          ...(event.verb === "edited" ? { edited: true, editedAt: at.toISOString() } : {}),
        },
        createdAt: at,
      });
      return { duplicate: false, action: "created", conversationId: conversation.id, messageId: created.id };
    } catch (err) {
      if (isUniqueViolation(err)) {
        return { duplicate: true, action: "ignored", conversationId: conversation.id };
      }
      throw err;
    }
  }

  // remove / hide / unhide act on the stored row; unknown comment = no-op.
  const existing = await store.findMessageByCommentId(event.commentId);
  if (!existing) return { duplicate: false, action: "ignored" };
  if (event.verb === "remove") {
    const updated = await store.updateMessage(existing.id, {
      body: REMOVED_BODY,
      metaJson: { ...(existing.metaJson ?? {}), removed: true, removedAt: at.toISOString() },
    });
    return { duplicate: false, action: "removed", conversationId: updated.conversationId, messageId: updated.id };
  }
  const moderation = event.verb === "hide" ? "hidden" : "visible";
  const updated = await store.updateMessage(existing.id, {
    metaJson: { ...(existing.metaJson ?? {}), moderation, moderatedAt: at.toISOString() },
  });
  return { duplicate: false, action: moderation, conversationId: updated.conversationId, messageId: updated.id };
}

/* ------------------------------------------------------------------ */
/* Configuration (same field set as MESSENGER — comments ride the Page) */
/* ------------------------------------------------------------------ */

export class CommentSendError extends Error {
  readonly channel = FACEBOOK_COMMENT_CHANNEL;
  /** FEATURE_LOCKED | NOT_CONFIGURED | EMPTY_MESSAGE | NETWORK |
   *  HTTP_<status> | META_<provider code> | UNRECOGNIZED_RESPONSE |
   *  CONVERSATION_NOT_FOUND | NOT_COMMENT_CONVERSATION | COMMENT_NOT_FOUND */
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CommentSendError";
    this.code = code;
  }
}

export interface ResolvedCommentChannel {
  configured: boolean;
  /** Setting KEYS absent/empty — names only, safe to show staff. */
  missingFields: string[];
  /** Server-side only. Never serialise a ResolvedCommentChannel. */
  pageAccessToken?: string;
  pageId?: string;
}

async function defaultReader(): Promise<MetaSettingsReader> {
  const { getSetting } = await import("../lib/settings");
  return { getSetting };
}

export async function resolveCommentChannel(
  reader?: MetaSettingsReader,
): Promise<ResolvedCommentChannel> {
  const resolvedReader = reader ?? (await defaultReader());
  // Comments ride the Facebook Page exactly like Messenger, so the
  // required field set is Messenger's (core + page_id + page token) —
  // one definition of "configured" across the inbox (meta-channels).
  const requiredFields: readonly string[] = [
    ...META_CORE_FIELDS,
    ...META_CHANNEL_FIELDS.MESSENGER,
  ];
  const values = new Map<string, string | undefined>();
  await Promise.all(
    requiredFields.map(async (field) => {
      const raw = await resolvedReader.getSetting(`meta.${field}`).catch(() => null);
      const trimmed = raw?.trim();
      values.set(field, trimmed ? trimmed : undefined);
    }),
  );
  const missingFields = requiredFields
    .filter((field) => values.get(field) === undefined)
    .map((field) => `meta.${field}`);
  return {
    configured: missingFields.length === 0,
    missingFields,
    pageAccessToken: values.get("page_access_token"),
    pageId: values.get("page_id"),
  };
}

/** Page id from Settings (own-comment filter); "" when unconfigured. */
export async function loadConfiguredPageId(reader: MetaSettingsReader): Promise<string> {
  try {
    return ((await reader.getSetting(META_KEYS.pageId)) ?? "").trim();
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* Graph calls (private/public reply + moderation)                     */
/* ------------------------------------------------------------------ */

interface CommentActionDeps {
  isInboxEnabled?: () => boolean;
  reader?: MetaSettingsReader;
  fetchImpl?: FetchLike;
  store?: CommentStore;
}

function assertEnabled(deps: CommentActionDeps): void {
  const enabled = deps.isInboxEnabled ?? (() => isInboxEnabled(demoInboxFlags));
  if (!enabled()) {
    throw new CommentSendError(
      "FEATURE_LOCKED",
      "F-commerce inbox is locked for this install (module.f_commerce is OFF) — nothing was sent. / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF) — কিছু পাঠানো হয়নি।",
    );
  }
}

async function graphCall(
  resolved: ResolvedCommentChannel,
  path: string,
  init: { method: "POST" | "DELETE"; body?: Record<string, unknown> },
  fetchImpl: FetchLike,
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchImpl(`${COMMENT_GRAPH_BASE}/${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${resolved.pageAccessToken}`,
        "Content-Type": "application/json",
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    // No error detail: fetch errors can embed request material.
    throw new CommentSendError("NETWORK", "Could not reach Meta (network error or timeout).");
  }
  const body = asRecord(await res.json().catch(() => null));
  if (!res.ok) {
    const err = asRecord(body?.error);
    const message = str(err?.message);
    const code = typeof err?.code === "number" ? err.code : null;
    throw new CommentSendError(
      code !== null ? `META_${code}` : `HTTP_${res.status}`,
      message ? `Meta rejected the request: ${message}` : `Meta returned HTTP ${res.status}.`,
    );
  }
  return body ?? {};
}

async function loadCommentConversation(
  store: CommentStore,
  conversationId: string,
): Promise<CommentConversationRow> {
  const conversation = await store.getConversation(conversationId);
  if (!conversation) {
    throw new CommentSendError("CONVERSATION_NOT_FOUND", "Conversation not found.");
  }
  if (conversation.channel !== FACEBOOK_COMMENT_CHANNEL) {
    throw new CommentSendError(
      "NOT_COMMENT_CONVERSATION",
      "This conversation is not a Facebook comment thread.",
    );
  }
  return conversation;
}

async function loadTargetComment(
  store: CommentStore,
  conversationId: string,
  commentId: string | undefined,
): Promise<CommentMessageRow> {
  const target = commentId
    ? await store.findMessageByCommentId(commentId)
    : await store.latestInboundComment(conversationId);
  if (!target || target.conversationId !== conversationId || !target.externalCommentId) {
    throw new CommentSendError(
      "COMMENT_NOT_FOUND",
      "Comment not found in this conversation.",
    );
  }
  return target;
}

export type CommentReplyMode = "private" | "public";

export type CommentReplyOutcome =
  | {
      status: "sent";
      mode: CommentReplyMode;
      /** Platform id: private-reply message id, or new public comment id. */
      platformId: string;
      message: CommentMessageRow;
    }
  | { status: "queued"; reason: "CHANNEL_NOT_CONFIGURED"; missingFields: string[] };

/**
 * Staff reply to a comment. Target = explicit commentId, else the
 * latest inbound comment in the thread. Persists ONLY on provider
 * success (private: kind TEXT + metaJson.privateReply in THIS
 * conversation — see module header; public: kind COMMENT with the
 * new comment id). Unconfigured -> queued, nothing fetched/persisted.
 */
export async function sendCommentReply(
  input: { conversationId: string; mode: CommentReplyMode; body: string; commentId?: string },
  deps: CommentActionDeps = {},
): Promise<CommentReplyOutcome> {
  assertEnabled(deps);
  if (input.body.trim().length === 0) {
    throw new CommentSendError("EMPTY_MESSAGE", "Message text is empty.");
  }
  const store = deps.store ?? (await defaultStore());
  const conversation = await loadCommentConversation(store, input.conversationId);
  const target = await loadTargetComment(store, conversation.id, input.commentId);
  const resolved = await resolveCommentChannel(deps.reader);
  if (!resolved.configured) {
    return { status: "queued", reason: "CHANNEL_NOT_CONFIGURED", missingFields: resolved.missingFields };
  }
  const commentId = target.externalCommentId!;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = new Date();

  if (input.mode === "private") {
    const res = await graphCall(
      resolved,
      `${encodeURIComponent(commentId)}/private_replies`,
      { method: "POST", body: { message: input.body } },
      fetchImpl,
    );
    const platformId = str(res.id) || str(res.message_id);
    if (!platformId) {
      throw new CommentSendError(
        "UNRECOGNIZED_RESPONSE",
        "Meta accepted the private reply but returned no message id — it was NOT recorded as sent. Check Messenger before resending.",
      );
    }
    const message = await store.createMessage({
      conversationId: conversation.id,
      channel: FACEBOOK_COMMENT_CHANNEL,
      externalMessageId: platformId,
      externalCommentId: null,
      direction: "OUTBOUND",
      kind: "TEXT",
      body: input.body,
      metaJson: { privateReply: true, commentId, postId: conversation.externalPostId },
    });
    await store.touchConversation(conversation.id, now, false);
    return { status: "sent", mode: "private", platformId, message };
  }

  const res = await graphCall(
    resolved,
    `${encodeURIComponent(commentId)}/comments`,
    { method: "POST", body: { message: input.body } },
    fetchImpl,
  );
  const platformId = str(res.id);
  if (!platformId) {
    throw new CommentSendError(
      "UNRECOGNIZED_RESPONSE",
      "Meta accepted the public reply but returned no comment id — it was NOT recorded as sent. Check the post before resending.",
    );
  }
  const message = await store.createMessage({
    conversationId: conversation.id,
    channel: FACEBOOK_COMMENT_CHANNEL,
    externalMessageId: platformId,
    externalCommentId: platformId,
    direction: "OUTBOUND",
    kind: COMMENT_MESSAGE_KIND,
    body: input.body,
    metaJson: { publicReply: true, parentCommentId: commentId, postId: conversation.externalPostId },
  });
  await store.touchConversation(conversation.id, now, false);
  return { status: "sent", mode: "public", platformId, message };
}

export type CommentModerationAction = "hide" | "unhide" | "delete";

export type CommentModerationOutcome =
  | { status: "done"; action: CommentModerationAction; commentId: string; message: CommentMessageRow }
  | { status: "queued"; reason: "CHANNEL_NOT_CONFIGURED"; missingFields: string[] };

/**
 * Hide / unhide / delete a comment on the Page. metaJson.moderation
 * (and, for delete, the honest removed placeholder body) is written
 * only AFTER Meta accepts — a provider rejection changes nothing
 * locally, so the inbox never claims a comment is hidden when it is
 * still public.
 */
export async function moderateComment(
  input: { conversationId: string; action: CommentModerationAction; commentId?: string },
  deps: CommentActionDeps = {},
): Promise<CommentModerationOutcome> {
  assertEnabled(deps);
  const store = deps.store ?? (await defaultStore());
  const conversation = await loadCommentConversation(store, input.conversationId);
  const target = await loadTargetComment(store, conversation.id, input.commentId);
  const resolved = await resolveCommentChannel(deps.reader);
  if (!resolved.configured) {
    return { status: "queued", reason: "CHANNEL_NOT_CONFIGURED", missingFields: resolved.missingFields };
  }
  const commentId = target.externalCommentId!;
  const fetchImpl = deps.fetchImpl ?? fetch;
  if (input.action === "delete") {
    await graphCall(resolved, encodeURIComponent(commentId), { method: "DELETE" }, fetchImpl);
  } else {
    await graphCall(
      resolved,
      encodeURIComponent(commentId),
      { method: "POST", body: { is_hidden: input.action === "hide" } },
      fetchImpl,
    );
  }
  const now = new Date();
  const moderation =
    input.action === "hide" ? "hidden" : input.action === "unhide" ? "visible" : "deleted";
  const message = await store.updateMessage(target.id, {
    ...(input.action === "delete" ? { body: REMOVED_BODY } : {}),
    metaJson: {
      ...(target.metaJson ?? {}),
      moderation,
      moderatedAt: now.toISOString(),
      ...(input.action === "delete" ? { removed: true, removedAt: now.toISOString() } : {}),
    },
  });
  return { status: "done", action: input.action, commentId, message };
}

/* ------------------------------------------------------------------ */
/* Keyword groundwork (W5 auto-reply reuse)                            */
/* ------------------------------------------------------------------ */

export interface CommentKeywordRule {
  id?: string;
  keywords: readonly string[];
}

export interface CommentKeywordMatch {
  matched: boolean;
  /** Rules with at least one keyword present, in input order. */
  rules: CommentKeywordRule[];
  /** The exact keywords that matched (as configured, deduped). */
  keywords: string[];
}

function normalizeForKeyword(text: string): string {
  // NFC so Bangla conjuncts typed in different composition orders
  // still match; lowercase for English; collapse whitespace.
  return text.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Pure keyword matcher for comment text (W5 keyword auto-reply /
 * keyword->private-reply triggers build on this). Substring match on
 * NFC-normalised, lowercased text — works for Bangla and English
 * alike ("দাম" matches "দাম কত ভাই?", "price" matches "Price please").
 * Empty/whitespace keywords never match.
 */
export function matchCommentKeywords(
  text: string,
  rules: readonly CommentKeywordRule[],
): CommentKeywordMatch {
  const haystack = normalizeForKeyword(text);
  const matchedRules: CommentKeywordRule[] = [];
  const matchedKeywords: string[] = [];
  if (haystack) {
    for (const rule of rules) {
      let ruleMatched = false;
      for (const keyword of rule.keywords) {
        const needle = normalizeForKeyword(keyword);
        if (needle && haystack.includes(needle)) {
          ruleMatched = true;
          if (!matchedKeywords.includes(keyword)) matchedKeywords.push(keyword);
        }
      }
      if (ruleMatched) matchedRules.push(rule);
    }
  }
  return { matched: matchedRules.length > 0, rules: matchedRules, keywords: matchedKeywords };
}
