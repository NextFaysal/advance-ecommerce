/**
 * Inbox DB store — Prisma-backed persistence (Agent-14 module swap).
 *
 * Replaces the in-memory demo store in service.ts for the inbox routes
 * and the admin page. Persistence is the DB, with webhook-style dedupe
 * on (channel, externalMessageId).
 *
 * Channels went RECEIVE-LIVE in ADV-6 part 1 (src/inbox/meta-channels.ts
 * + app/api/v1/public/meta/webhook): real Messenger / Instagram /
 * WhatsApp webhook events land here through ingestInboundMessage() —
 * but ONLY for channels fully configured in Settings (meta.*);
 * unconfigured channels cannot post (the webhook answers 404) and
 * `channelsLive` in the inbox API meta is computed from that config,
 * not hardcoded. The SEND side is src/inbox/send.ts (ADV-6 part 2):
 * on a configured channel a reply is dispatched through the Meta API
 * first and only then persisted here as an OUTBOUND row carrying the
 * platform message id; locally created outbound records (e.g. product
 * cards) are thread records, not by themselves deliveries.
 *
 * Deliberate TS <-> schema mappings (drift, see final report):
 * - Schema `customerName` <-> TS `customerDisplayName`; `body` <-> `text`.
 * - The schema stores ONLY `customerPhoneMasked`. The full phone on the
 *   TS Conversation is re-derived at read time by the existing
 *   extractPhoneFromMessages() over the stored message bodies — the
 *   customer's own chat text, exactly as in the demo store — and every
 *   outward shape still masks it (toConversationView). Nothing new is
 *   exposed.
 * - W7: customerId / sourceType / tags / avatarUrl / externalUserId /
 *   externalPostId / followUpAt / lastInboundAt read straight from
 *   their columns; lastMessageAt is the stamped column, never older
 *   than the newest message (pre-W7 rows may carry a stale stamp);
 *   unreadCount is derived as the count of
 *   INBOUND messages created after the conversation's `lastReadAt`
 *   read marker (ALL inbound messages while the marker is null — see
 *   markConversationReadDb). PRODUCT_CARD / ORDER_CARD refs persist in
 *   `InboxMessage.refId` (migration 20261026013000_inbox_message_ref_id,
 *   ADV-6); Conversation.productRefId derives from the first
 *   PRODUCT_CARD message's refId.
 * - Schema externalMessageId is REQUIRED: locally created messages
 *   without a platform id get a generated `local-<uuid>` id, which also
 *   keeps the dedupe unique constraint meaningful for them.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "@advance-ecommerce/db";
import { maskPhone } from "../checkout/validation";
import { extractPhoneFromMessages } from "./conversion";
import {
  applyTagPatch,
  buildInboxCursorWhere,
  buildInboxListWhere,
  decodeInboxCursor,
  encodeInboxCursor,
  MAX_CONVERSATION_TAGS,
  tagPatchResultCount,
  DEFAULT_INBOX_LIST_PARAMS,
  type Conversation,
  type ConversationSourceType,
  type ConversationStatus,
  type DeliveryStatus,
  type InboxChannel,
  type InboxListParams,
  type InboxMessage,
  type InboundMessageInput,
  type MessageDirection,
  type MessageKind,
  type TagPatch,
} from "./types";

type ConversationRow = NonNullable<Awaited<ReturnType<typeof prisma.inboxConversation.findUnique>>>;
type MessageRow = NonNullable<Awaited<ReturnType<typeof prisma.inboxMessage.findUnique>>>;

function rowToMessage(row: MessageRow): InboxMessage {
  return {
    id: row.id,
    conversationId: row.conversationId,
    direction: row.direction as MessageDirection,
    kind: row.kind as MessageKind,
    text: row.body ?? undefined,
    refId: row.refId ?? undefined,
    externalMessageId: row.externalMessageId,
    attachmentUrl: row.attachmentUrl,
    attachmentType: row.attachmentType,
    deliveryStatus: row.deliveryStatus as DeliveryStatus | null,
    externalCommentId: row.externalCommentId,
    metaJson:
      row.metaJson && typeof row.metaJson === "object" && !Array.isArray(row.metaJson)
        ? (row.metaJson as Record<string, unknown>)
        : null,
    sentAt: row.createdAt.toISOString(),
  };
}

/** W3–W7 conversation columns -> TS fields (shared by both read models). */
function rowExtras(row: ConversationRow) {
  return {
    sourceType: (row.sourceType === "COMMENT" ? "COMMENT" : "MESSAGE") as ConversationSourceType,
    externalPostId: row.externalPostId,
    externalUserId: row.externalUserId,
    avatarUrl: row.avatarUrl,
    customerId: row.customerId,
    tags: row.tags ?? [],
    lastInboundAt: row.lastInboundAt ? row.lastInboundAt.toISOString() : null,
    followUpAt: row.followUpAt ? row.followUpAt.toISOString() : null,
  };
}

/** Stamped lastMessageAt, but never older than the newest message seen. */
function effectiveLastMessageAt(row: ConversationRow, newestMessageAt: string | null): string {
  const stamped = row.lastMessageAt ? row.lastMessageAt.getTime() : 0;
  const newest = newestMessageAt ? Date.parse(newestMessageAt) : 0;
  const best = Math.max(stamped, newest);
  return best > 0 ? new Date(best).toISOString() : row.createdAt.toISOString();
}

function rowToConversation(row: ConversationRow, messages: InboxMessage[]): Conversation {
  const detectedPhone = extractPhoneFromMessages(messages);
  const lastMessageAt = effectiveLastMessageAt(
    row,
    messages.length > 0 ? messages[messages.length - 1]!.sentAt : null,
  );
  // Read model: unread = INBOUND messages that arrived after the last
  // time staff opened the conversation. A null marker (never opened)
  // means every inbound message is unread.
  const lastReadMs = row.lastReadAt ? row.lastReadAt.getTime() : null;
  // The conversation "started from" the product on its first
  // PRODUCT_CARD message, when that card carried a ref (ADV-6).
  const productCard = messages.find((m) => m.kind === "PRODUCT_CARD" && m.refId);
  return {
    id: row.id,
    channel: row.channel as InboxChannel,
    externalThreadId: row.externalThreadId,
    customerDisplayName: row.customerName ?? "",
    customerPhone: detectedPhone,
    status: row.status as ConversationStatus,
    assignedAgentId: row.assignedToId,
    productRefId: productCard?.refId,
    unreadCount: messages.filter(
      (m) =>
        m.direction === "INBOUND" &&
        (lastReadMs === null || Date.parse(m.sentAt) > lastReadMs),
    ).length,
    lastReadAt: row.lastReadAt ? row.lastReadAt.toISOString() : null,
    lastMessageAt,
    createdAt: row.createdAt.toISOString(),
    ...rowExtras(row),
  };
}

async function messagesForConversationDb(conversationId: string): Promise<InboxMessage[]> {
  const rows = await prisma.inboxMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "asc" },
  });
  return rows.map(rowToMessage);
}

/**
 * The list read model WITHOUT a thread: every field rowToConversation
 * derives from the message list, precomputed by loadInbox's batched
 * queries (latest message, first product card, inbound scan). The
 * values are exactly the ones rowToConversation would produce from
 * the full thread — see the per-field notes in loadInbox.
 */
function rowToConversationSummary(
  row: ConversationRow,
  bits: {
    customerPhone: string | null;
    lastMessageAt: string;
    productRefId: string | undefined;
    unreadCount: number;
  },
): Conversation {
  return {
    id: row.id,
    channel: row.channel as InboxChannel,
    externalThreadId: row.externalThreadId,
    customerDisplayName: row.customerName ?? "",
    customerPhone: bits.customerPhone,
    status: row.status as ConversationStatus,
    assignedAgentId: row.assignedToId,
    productRefId: bits.productRefId,
    unreadCount: bits.unreadCount,
    lastReadAt: row.lastReadAt ? row.lastReadAt.toISOString() : null,
    lastMessageAt: bits.lastMessageAt,
    createdAt: row.createdAt.toISOString(),
    ...rowExtras(row),
  };
}

/** Legacy export (speed wave S1 cap); W7 page size lives in types.ts. */
export const INBOX_LIST_LIMIT = 100;

export interface InboxListResult {
  conversations: Conversation[];
  latestMessageByConversation: Map<string, InboxMessage | undefined>;
  /** Conversations matching the filters/search (before pagination). */
  total: number;
  /** Cursor for the next page, or null when this page is the last. */
  nextCursor: string | null;
  limit: number;
  /** Offset used; null when cursor pagination was used. */
  offset: number | null;
}

/**
 * Conversation list (page + list route) — W7 rewrite of speed wave S1.
 *
 * Ordering: newest first by the stamped `lastMessageAt` column
 * (id desc tiebreak) — the old loader returned a 100-row window in
 * createdAt-ASCENDING presentation order, so the freshest thread sat
 * at the BOTTOM and anything past 100 conversations was unreachable.
 * Now: search (q) + channel/status/sourceType/tag/assignedTo/
 * dueFollowUp filters (buildInboxListWhere), limit (default 50, max
 * 100) with offset OR keyset-cursor pagination, `total` for the
 * filtered set, and `nextCursor` when another page exists. Callers
 * with no params (the admin page) get the first newest-first page.
 *
 * The per-conversation read model is unchanged from S1: FOUR batched
 * queries for the page (latest message, first product card, inbound
 * scan for phone + unread) — no N+1, no full threads. Full threads
 * load only via getConversationDb.
 */
export async function loadInbox(
  params: InboxListParams = DEFAULT_INBOX_LIST_PARAMS,
): Promise<InboxListResult> {
  const where = buildInboxListWhere(params);
  const cursor = params.cursor ? decodeInboxCursor(params.cursor) : null;
  // An undecodable cursor is treated as "first page" here; the route
  // validates and 400s before calling, so this only guards direct
  // internal callers.
  const pageWhere = cursor ? { AND: [where, buildInboxCursorWhere(cursor)] } : where;
  const [total, pagePlusOne] = await Promise.all([
    prisma.inboxConversation.count({ where: where as never }),
    prisma.inboxConversation.findMany({
      where: pageWhere as never,
      orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
      // Fetch one extra row to know whether a next page exists.
      take: params.limit + 1,
      ...(cursor ? {} : { skip: params.offset }),
    }),
  ]);
  const hasMore = pagePlusOne.length > params.limit;
  const rows = hasMore ? pagePlusOne.slice(0, params.limit) : pagePlusOne;
  const lastRow = rows[rows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeInboxCursor({
          lastMessageAt: (lastRow.lastMessageAt ?? lastRow.createdAt).toISOString(),
          id: lastRow.id,
        })
      : null;
  const latestMessageByConversation = new Map<string, InboxMessage | undefined>();
  const base = {
    total,
    nextCursor,
    limit: params.limit,
    offset: cursor ? null : params.offset,
  };
  if (rows.length === 0) return { conversations: [], latestMessageByConversation, ...base };
  const ids = rows.map((r) => r.id);

  const [latestRows, productCardRows, inboundRows] = await Promise.all([
    // Latest message per conversation (Postgres DISTINCT ON via
    // Prisma's distinct; the (conversationId, createdAt) index
    // serves it). Full rows: the page renders a preview from them.
    prisma.inboxMessage.findMany({
      where: { conversationId: { in: ids } },
      orderBy: [{ conversationId: "asc" }, { createdAt: "desc" }],
      distinct: ["conversationId"],
    }),
    // First PRODUCT_CARD message carrying a ref, per conversation.
    prisma.inboxMessage.findMany({
      where: { conversationId: { in: ids }, kind: "PRODUCT_CARD", refId: { not: null } },
      orderBy: [{ conversationId: "asc" }, { createdAt: "asc" }],
      distinct: ["conversationId"],
      select: { conversationId: true, refId: true },
    }),
    // Every INBOUND message of the page, oldest first — the phone
    // scan and the unread counts are computed from this one result.
    prisma.inboxMessage.findMany({
      where: { conversationId: { in: ids }, direction: "INBOUND" },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const latestByConversation = new Map<string, MessageRow>();
  for (const row of latestRows) {
    latestByConversation.set(row.conversationId, row);
    latestMessageByConversation.set(row.conversationId, rowToMessage(row));
  }
  const productRefByConversation = new Map<string, string>();
  for (const row of productCardRows) {
    if (row.refId) productRefByConversation.set(row.conversationId, row.refId);
  }
  const inboundByConversation = new Map<string, MessageRow[]>();
  for (const row of inboundRows) {
    const group = inboundByConversation.get(row.conversationId);
    if (group) group.push(row);
    else inboundByConversation.set(row.conversationId, [row]);
  }

  const conversations = rows.map((row) => {
    const inbound = (inboundByConversation.get(row.id) ?? []).map(rowToMessage);
    const lastReadMs = row.lastReadAt ? row.lastReadAt.getTime() : null;
    const latest = latestByConversation.get(row.id);
    return rowToConversationSummary(row, {
      customerPhone: extractPhoneFromMessages(inbound),
      lastMessageAt: effectiveLastMessageAt(
        row,
        latest ? latest.createdAt.toISOString() : null,
      ),
      productRefId: productRefByConversation.get(row.id),
      unreadCount: inbound.filter(
        (m) => lastReadMs === null || Date.parse(m.sentAt) > lastReadMs,
      ).length,
    });
  });
  return { conversations, latestMessageByConversation, ...base };
}

export async function getConversationDb(
  conversationId: string,
): Promise<{ conversation: Conversation; messages: InboxMessage[] } | null> {
  const row = await prisma.inboxConversation.findUnique({ where: { id: conversationId } });
  if (!row) return null;
  const messages = await messagesForConversationDb(row.id);
  return { conversation: rowToConversation(row, messages), messages };
}

/**
 * Mark a conversation read: stamps `lastReadAt = now`, so the read
 * model (rowToConversation) reports unreadCount 0 until a NEW inbound
 * message arrives after the stamp. Returns the re-read conversation
 * (its unreadCount is computed from the persisted marker, so a caller
 * — or a page reload — always agrees), or null when the conversation
 * does not exist.
 */
export async function markConversationReadDb(
  conversationId: string,
): Promise<Conversation | null> {
  const existing = await prisma.inboxConversation.findUnique({
    where: { id: conversationId },
    select: { id: true },
  });
  if (!existing) return null;
  const row = await prisma.inboxConversation.update({
    where: { id: conversationId },
    data: { lastReadAt: new Date() },
  });
  const messages = await messagesForConversationDb(row.id);
  return rowToConversation(row, messages);
}

export interface IngestResult {
  conversation: Conversation;
  message: InboxMessage;
  /** True when (channel, externalMessageId) already existed — a no-op replay. */
  duplicate: boolean;
}

/**
 * Ingest one inbound message (the ChannelAdapter seam): upserts the
 * conversation by (channel, externalThreadId), inserts the message
 * unless (channel, externalMessageId) already exists — a webhook retry
 * is a no-op, never a second row. When the thread's text yields a valid
 * BD phone, the conversation's stored masked phone is refreshed (the
 * full number itself is never written to the conversation row).
 */
export async function ingestInboundMessage(
  input: InboundMessageInput & { direction?: MessageDirection; sentAtIso?: string },
): Promise<IngestResult> {
  const externalMessageId = input.externalMessageId ?? `local-${randomUUID()}`;
  const direction = input.direction ?? "INBOUND";
  // Platform send time when the caller carries one (Meta webhooks):
  // the row's createdAt doubles as the message sentAt in the read
  // model, so a backfilled/replayed event keeps its true position in
  // the thread. Invalid/absent values fall back to now.
  const platformSentAt = input.sentAtIso ? new Date(input.sentAtIso) : null;
  const at =
    platformSentAt && !Number.isNaN(platformSentAt.getTime()) ? platformSentAt : new Date();
  // Sender id: explicit when the caller carries it; otherwise the
  // thread id IS the sender id on every Meta channel we ingest
  // (Messenger PSID / Instagram id / WhatsApp wa_id), so stamp that
  // rather than leaving externalUserId null until meta-channels
  // learns to pass it.
  const externalUserId = input.externalUserId ?? input.externalThreadId;
  const sourceType: ConversationSourceType =
    input.sourceType ?? (input.channel === "FACEBOOK_COMMENT" ? "COMMENT" : "MESSAGE");
  const existingMessage = await prisma.inboxMessage.findUnique({
    where: {
      channel_externalMessageId: { channel: input.channel, externalMessageId },
    },
  });

  let conversationRow = await prisma.inboxConversation.upsert({
    where: {
      channel_externalThreadId: {
        channel: input.channel,
        externalThreadId: input.externalThreadId,
      },
    },
    create: {
      channel: input.channel,
      externalThreadId: input.externalThreadId,
      customerName: input.customerDisplayName,
      status: "OPEN",
      sourceType,
      externalUserId,
      externalPostId: input.externalPostId ?? null,
      avatarUrl: input.avatarUrl ?? null,
      lastMessageAt: at,
      lastInboundAt: direction === "INBOUND" ? at : null,
    },
    update: {},
  });

  if (existingMessage) {
    // Webhook replay: no new row, no activity re-stamp (the original
    // ingest stamped it) — only backfill identity fields a pre-W7
    // row may still be missing.
    if (!conversationRow.externalUserId || (input.avatarUrl && !conversationRow.avatarUrl)) {
      conversationRow = await prisma.inboxConversation.update({
        where: { id: conversationRow.id },
        data: {
          externalUserId: conversationRow.externalUserId ?? externalUserId,
          avatarUrl: conversationRow.avatarUrl ?? input.avatarUrl ?? null,
        },
      });
    }
    const messages = await messagesForConversationDb(conversationRow.id);
    return {
      conversation: rowToConversation(conversationRow, messages),
      message: rowToMessage(existingMessage),
      duplicate: true,
    };
  }

  const created = await prisma.inboxMessage.create({
    data: {
      conversationId: conversationRow.id,
      channel: input.channel,
      externalMessageId,
      direction,
      kind: input.kind,
      body: input.text ?? null,
      refId: input.refId ?? null,
      attachmentUrl: input.attachmentUrl ?? null,
      attachmentType: input.attachmentType ?? null,
      externalCommentId: input.externalCommentId ?? null,
      ...(input.metaJson ? { metaJson: input.metaJson as never } : {}),
      createdAt: at,
    },
  });

  const messages = await messagesForConversationDb(conversationRow.id);
  const detected = extractPhoneFromMessages(messages);
  // One conversation update for every stamp this ingest owes:
  // activity (monotonic — a backfilled old event never moves
  // lastMessageAt/lastInboundAt backwards), identity backfill, and
  // the masked-phone refresh. The full number is never written.
  const patch: Record<string, unknown> = {};
  if (!conversationRow.lastMessageAt || at > conversationRow.lastMessageAt) {
    patch.lastMessageAt = at;
  }
  if (
    direction === "INBOUND" &&
    (!conversationRow.lastInboundAt || at > conversationRow.lastInboundAt)
  ) {
    patch.lastInboundAt = at;
  }
  if (!conversationRow.externalUserId) patch.externalUserId = externalUserId;
  if (input.externalPostId && !conversationRow.externalPostId) {
    patch.externalPostId = input.externalPostId;
  }
  if (input.avatarUrl && conversationRow.avatarUrl !== input.avatarUrl) {
    patch.avatarUrl = input.avatarUrl;
  }
  if (detected) {
    const masked = maskPhone(detected);
    if (conversationRow.customerPhoneMasked !== masked) patch.customerPhoneMasked = masked;
  }
  if (Object.keys(patch).length > 0) {
    conversationRow = await prisma.inboxConversation.update({
      where: { id: conversationRow.id },
      data: patch as never,
    });
  }

  return {
    conversation: rowToConversation(conversationRow, messages),
    message: rowToMessage(created),
    duplicate: false,
  };
}

/**
 * Persist a staff reply AFTER the channel provider accepted it (ADV-6
 * send path, src/inbox/send.ts). The row carries the PLATFORM message
 * id as externalMessageId — never a local placeholder — so a persisted
 * OUTBOUND row is proof of delivery acceptance, and the (channel,
 * externalMessageId) unique constraint dedupes a retried write.
 * Callers must invoke this ONLY on provider success: a failed send
 * persists nothing, so the thread never shows a fake "sent" bubble.
 * Throws when the conversation does not exist.
 */
export async function appendOutboundMessageDb(
  conversationId: string,
  input: { text: string; externalMessageId: string },
): Promise<InboxMessage> {
  const conversationRow = await prisma.inboxConversation.findUnique({
    where: { id: conversationId },
    select: { channel: true },
  });
  if (!conversationRow) throw new Error(`Inbox conversation not found: ${conversationId}`);
  const created = await prisma.inboxMessage.create({
    data: {
      conversationId,
      channel: conversationRow.channel,
      externalMessageId: input.externalMessageId,
      direction: "OUTBOUND",
      kind: "TEXT",
      body: input.text,
    },
  });
  await prisma.inboxConversation.update({
    where: { id: conversationId },
    data: { lastMessageAt: created.createdAt },
  });
  return rowToMessage(created);
}

/**
 * Update conversation status (OPEN, PENDING, RESOLVED) or assigned agent.
 */
export async function updateConversationStatusDb(
  conversationId: string,
  patch: { status?: ConversationStatus; assignedToId?: string | null },
): Promise<Conversation | null> {
  const existing = await prisma.inboxConversation.findUnique({
    where: { id: conversationId },
    select: { id: true },
  });
  if (!existing) return null;
  const data: { status?: string; assignedToId?: string | null } = {};
  if (patch.status !== undefined) data.status = patch.status;
  if (patch.assignedToId !== undefined) data.assignedToId = patch.assignedToId;

  const row = await prisma.inboxConversation.update({
    where: { id: conversationId },
    data,
  });
  const messages = await messagesForConversationDb(row.id);
  return rowToConversation(row, messages);
}

/**
 * Persist an outbound product recommendation card into the conversation.
 */
export async function appendProductCardMessageDb(
  conversationId: string,
  variantId: string,
  productTitle: string,
): Promise<InboxMessage> {
  const conversationRow = await prisma.inboxConversation.findUnique({
    where: { id: conversationId },
    select: { channel: true },
  });
  if (!conversationRow) throw new Error(`Inbox conversation not found: ${conversationId}`);
  const created = await prisma.inboxMessage.create({
    data: {
      conversationId,
      channel: conversationRow.channel,
      externalMessageId: `prod-card-${randomUUID()}`,
      direction: "OUTBOUND",
      kind: "PRODUCT_CARD",
      body: `🛍️ পণ্যের সুপারিশ: ${productTitle}`,
      refId: variantId,
    },
  });
  await prisma.inboxConversation.update({
    where: { id: conversationId },
    data: { lastMessageAt: created.createdAt },
  });
  return rowToMessage(created);
}

/**
 * Replace / add / remove conversation tags (W7 tags route).
 * Normalization (trim/lowercase/dedupe/cap 20) is applyTagPatch;
 * an over-cap result throws RangeError (TOO_MANY_TAGS) so the route
 * answers 400 instead of silently truncating.
 * Returns the persisted tags, or null when the conversation does
 * not exist.
 */
export async function updateConversationTagsDb(
  conversationId: string,
  patch: TagPatch,
): Promise<string[] | null> {
  const existing = await prisma.inboxConversation.findUnique({
    where: { id: conversationId },
    select: { tags: true },
  });
  if (!existing) return null;
  if (tagPatchResultCount(existing.tags ?? [], patch) > MAX_CONVERSATION_TAGS) {
    throw new RangeError(`TOO_MANY_TAGS: max ${MAX_CONVERSATION_TAGS} tags per conversation`);
  }
  const tags = applyTagPatch(existing.tags ?? [], patch);
  const row = await prisma.inboxConversation.update({
    where: { id: conversationId },
    data: { tags },
    select: { tags: true },
  });
  return row.tags ?? tags;
}
