/**
 * F-commerce unified inbox types — Agent 14 (Step 46, A6 / Part G).
 *
 * The RECEIVE side went live in ADV-6 part 1: src/inbox/meta-channels.ts
 * maps real Messenger / Instagram / WhatsApp webhook payloads into
 * InboundMessageInput below, with channel credentials read ONLY from
 * Admin Settings (meta.*, encrypted), never from code. The SEND side
 * is src/inbox/send.ts (ADV-6 part 2): real Graph/WhatsApp Cloud API
 * calls on configured channels, honest queued/provider-error outcomes
 * otherwise — never a fake sent.
 *
 * Identity rule: a conversation is keyed by (channel, externalThreadId). The
 * customer is linked to a store Customer only after a phone number is
 * captured in chat (phone-first, same as checkout) — never by scraping a
 * social profile.
 *
 * W7 (2026-12-11 inbox programme): FACEBOOK_COMMENT channel (W3),
 * COMMENT / TEMPLATE / PAYMENT_LINK / AUTO_REPLY kinds (W3–W5), and
 * the conversation/message fields the W3–W5 schema added (sourceType,
 * tags, customerId, avatarUrl, lastMessageAt, lastInboundAt,
 * followUpAt, attachmentUrl/Type, deliveryStatus, metaJson) are part
 * of the types + views. This module also carries the PURE list/tag
 * helpers (pagination parsing, cursor codec, filter where-builder,
 * tag normalization) so they unit-test without Prisma — store.ts
 * consumes them, routes validate with them.
 */
import { z } from "zod";
import { maskPhone, normalizeBdPhone } from "../checkout/phone";

export type InboxChannel = "MESSENGER" | "INSTAGRAM" | "WHATSAPP" | "FACEBOOK_COMMENT";

export const INBOX_CHANNELS: readonly InboxChannel[] = [
  "MESSENGER",
  "INSTAGRAM",
  "WHATSAPP",
  "FACEBOOK_COMMENT",
];

export type MessageDirection = "INBOUND" | "OUTBOUND";

export type MessageKind =
  | "TEXT"
  | "IMAGE"
  | "PRODUCT_CARD"
  | "ORDER_CARD"
  | "SYSTEM"
  | "COMMENT"
  | "TEMPLATE"
  | "PAYMENT_LINK"
  | "AUTO_REPLY";

export const MESSAGE_KINDS: readonly MessageKind[] = [
  "TEXT",
  "IMAGE",
  "PRODUCT_CARD",
  "ORDER_CARD",
  "SYSTEM",
  "COMMENT",
  "TEMPLATE",
  "PAYMENT_LINK",
  "AUTO_REPLY",
];

/** MESSAGE = DM thread; COMMENT = Facebook Page comment thread (W3). */
export type ConversationSourceType = "MESSAGE" | "COMMENT";

export const CONVERSATION_SOURCE_TYPES: readonly ConversationSourceType[] = [
  "MESSAGE",
  "COMMENT",
];

export type DeliveryStatus = "SENT" | "DELIVERED" | "READ" | "FAILED" | "QUEUED";

export interface InboxMessage {
  id: string;
  conversationId: string;
  direction: MessageDirection;
  kind: MessageKind;
  /** Text body for TEXT; caption / alt text for media kinds. Product/order cards carry a ref, not a payload copy. */
  text?: string;
  /** For PRODUCT_CARD / ORDER_CARD: the variant/order id the card refers to. */
  refId?: string;
  /** Platform message id, for dedupe on webhook retry. Unique per (channel, externalMessageId). */
  externalMessageId?: string;
  /** Media attachment (W6): stored URL + platform type (image/audio/video/file…). */
  attachmentUrl?: string | null;
  attachmentType?: string | null;
  /** Outbound delivery lifecycle; null for inbound / pre-W4 rows. */
  deliveryStatus?: DeliveryStatus | null;
  /** Facebook comment id for COMMENT-kind rows (W3), else null. */
  externalCommentId?: string | null;
  /** Kind-specific metadata (template name/vars, payment link, auto-reply rule, comment moderation…). */
  metaJson?: Record<string, unknown> | null;
  sentAt: string;
}

/** Outward message shape — same as InboxMessage (no phone lives on a message row). */
export type MessageView = InboxMessage;

export type ConversationStatus = "OPEN" | "PENDING" | "RESOLVED";

export const CONVERSATION_STATUSES: readonly ConversationStatus[] = [
  "OPEN",
  "PENDING",
  "RESOLVED",
];

export interface Conversation {
  id: string;
  channel: InboxChannel;
  /** Platform thread id. Opaque string — never parsed, never logged with PII. */
  externalThreadId: string;
  /** Display name from the platform profile. Shown to staff, never used as identity. */
  customerDisplayName: string;
  /** Set once a phone is captured + normalized in chat; null until then. */
  customerPhone: string | null;
  /** Linked store customer, once phone matching succeeds. */
  customerId?: string | null;
  status: ConversationStatus;
  assignedAgentId: string | null;
  /** Product variant the conversation started from (post/product card click), if any. */
  productRefId?: string;
  unreadCount: number;
  /** When staff last opened (marked read) this conversation; null = never. unreadCount counts INBOUND messages newer than this. */
  lastReadAt?: string | null;
  lastMessageAt: string;
  createdAt: string;
  // W3–W7 fields. Optional on the internal type so pre-W7 fixtures /
  // constructors keep compiling; the DB store always populates them
  // and the list/detail API always sends them (see ConversationView).
  sourceType?: ConversationSourceType;
  /** Facebook post id for COMMENT conversations, else null. */
  externalPostId?: string | null;
  /** Platform user id (PSID / IG id / wa_id / commenter id). */
  externalUserId?: string | null;
  avatarUrl?: string | null;
  tags?: string[];
  /** Newest INBOUND message time — drives the Meta 24h window. Null = none yet. */
  lastInboundAt?: string | null;
  /** Scheduled follow-up; due when <= now. Null = none scheduled. */
  followUpAt?: string | null;
}

/**
 * Outward conversation shape: phone masked (null stays null — the full
 * number is released only through the route's detectedPhone field
 * under customers.view_full_phone). The W7 fields are optional in the
 * type (service.ts toConversationView predates them) but the inbox
 * list/detail routes ALWAYS populate them.
 */
export interface ConversationView {
  id: string;
  channel: InboxChannel;
  customerDisplayName: string;
  phoneMasked: string | null;
  status: ConversationStatus;
  assignedAgentId: string | null;
  productRefId?: string;
  unreadCount: number;
  lastMessageAt: string;
  sourceType?: ConversationSourceType;
  externalPostId?: string | null;
  externalUserId?: string | null;
  avatarUrl?: string | null;
  customerId?: string | null;
  tags?: string[];
  lastInboundAt?: string | null;
  followUpAt?: string | null;
  createdAt?: string;
  /** Newest message, for list previews (list route only; null = no messages). */
  latestMessage?: MessageView | null;
}

export const inboundMessageSchema = z.object({
  channel: z.enum(["MESSENGER", "INSTAGRAM", "WHATSAPP", "FACEBOOK_COMMENT"]),
  externalThreadId: z.string().min(1),
  externalMessageId: z.string().min(1).optional(),
  customerDisplayName: z.string().min(1).max(120),
  kind: z
    .enum([
      "TEXT",
      "IMAGE",
      "PRODUCT_CARD",
      "ORDER_CARD",
      "SYSTEM",
      "COMMENT",
      "TEMPLATE",
      "PAYMENT_LINK",
      "AUTO_REPLY",
    ])
    .default("TEXT"),
  text: z.string().max(4000).optional(),
  refId: z.string().optional(),
  // W7 ingest stamps (all optional; store derives externalUserId from
  // externalThreadId when the caller does not carry the sender id).
  externalUserId: z.string().min(1).max(200).optional(),
  externalPostId: z.string().min(1).max(200).optional(),
  avatarUrl: z.string().min(1).max(2000).optional(),
  sourceType: z.enum(["MESSAGE", "COMMENT"]).optional(),
  attachmentUrl: z.string().min(1).max(2000).optional(),
  attachmentType: z.string().min(1).max(60).optional(),
  externalCommentId: z.string().min(1).max(200).optional(),
  metaJson: z.record(z.unknown()).optional(),
});

export type InboundMessageInput = z.infer<typeof inboundMessageSchema>;

/* ------------------------------------------------------------------ */
/* Tags (W7)                                                           */
/* ------------------------------------------------------------------ */

export const MAX_CONVERSATION_TAGS = 20;
export const MAX_TAG_LENGTH = 40;

/**
 * Normalize a tag list: trim, lowercase, drop empties / over-length,
 * dedupe (first occurrence wins), cap at MAX_CONVERSATION_TAGS.
 * Pure — the tags route validates counts before persisting so an
 * over-cap replace is a 400, never a silent truncation there; this
 * cap is the last-resort guard for other callers.
 */
/** Trim/lowercase/dedupe WITHOUT the count cap (route/store validate). */
export function distinctNormalizedTags(input: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim().toLowerCase();
    if (!tag || tag.length > MAX_TAG_LENGTH || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

export function normalizeTags(input: readonly unknown[]): string[] {
  return distinctNormalizedTags(input).slice(0, MAX_CONVERSATION_TAGS);
}

export interface TagPatch {
  /** Full replacement list (wins over add/remove when present). */
  tags?: readonly string[];
  add?: readonly string[];
  remove?: readonly string[];
}

/** Apply a replace or add/remove patch to the current tags. Pure. */
export function applyTagPatch(current: readonly string[], patch: TagPatch): string[] {
  if (patch.tags !== undefined) return normalizeTags(patch.tags);
  const remove = new Set(distinctNormalizedTags(patch.remove ?? []));
  const kept = distinctNormalizedTags(current).filter((t) => !remove.has(t));
  return normalizeTags([...kept, ...(patch.add ?? [])]);
}

/** Uncapped result of a patch — lets callers 400 instead of truncating. */
export function tagPatchResultCount(current: readonly string[], patch: TagPatch): number {
  if (patch.tags !== undefined) return distinctNormalizedTags(patch.tags).length;
  const remove = new Set(distinctNormalizedTags(patch.remove ?? []));
  const kept = distinctNormalizedTags(current).filter((t) => !remove.has(t));
  return distinctNormalizedTags([...kept, ...(patch.add ?? [])]).length;
}

/* ------------------------------------------------------------------ */
/* List pagination / search / filters (W7)                             */
/* ------------------------------------------------------------------ */

export const INBOX_LIST_DEFAULT_LIMIT = 50;
export const INBOX_LIST_MAX_LIMIT = 100;

export interface InboxListParams {
  /** Page size, clamped 1..100 (default 50). */
  limit: number;
  /** Offset pagination; ignored when cursor is set. */
  offset: number;
  /** Opaque cursor from a previous response's nextCursor, or null. */
  cursor: string | null;
  /** Free-text search (name / phone digits / message body / tag). */
  q: string | null;
  channel: InboxChannel | null;
  status: ConversationStatus | null;
  sourceType: ConversationSourceType | null;
  /** Normalized tag the conversation must carry. */
  tag: string | null;
  /** Staff user id, or "unassigned" for assignedToId = null. */
  assignedTo: string | null;
  /** Only conversations whose followUpAt is due (<= now). */
  dueFollowUp: boolean;
}

export const DEFAULT_INBOX_LIST_PARAMS: InboxListParams = {
  limit: INBOX_LIST_DEFAULT_LIMIT,
  offset: 0,
  cursor: null,
  q: null,
  channel: null,
  status: null,
  sourceType: null,
  tag: null,
  assignedTo: null,
  dueFollowUp: false,
};

function parseBoundedInt(raw: string | null | undefined, fallback: number, min: number, max: number): number {
  if (raw === null || raw === undefined || raw.trim() === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function truthyParam(raw: string | null | undefined): boolean {
  return raw === "1" || raw === "true" || raw === "yes";
}

/**
 * Parse + clamp list query params. Enum values are NOT validated here
 * (unknown channel/status/sourceType pass through as null only when
 * absent — the route checks the raw values and 400s on garbage);
 * actually: this helper returns the raw enum strings cast, and the
 * route validates membership before calling the store. `get` is a
 * URLSearchParams-style getter so the helper stays pure/testable.
 */
export function parseInboxListParams(
  get: (key: string) => string | null,
): InboxListParams {
  const q = get("q")?.trim();
  const tagRaw = get("tag");
  const assignedTo = get("assignedTo")?.trim();
  const cursor = get("cursor")?.trim();
  return {
    limit: parseBoundedInt(get("limit"), INBOX_LIST_DEFAULT_LIMIT, 1, INBOX_LIST_MAX_LIMIT),
    offset: parseBoundedInt(get("offset"), 0, 0, Number.MAX_SAFE_INTEGER),
    cursor: cursor ? cursor : null,
    q: q ? q.slice(0, 200) : null,
    channel: (get("channel")?.trim() || null) as InboxChannel | null,
    status: (get("status")?.trim() || null) as ConversationStatus | null,
    sourceType: (get("sourceType")?.trim() || null) as ConversationSourceType | null,
    tag: tagRaw ? (normalizeTags([tagRaw])[0] ?? null) : null,
    assignedTo: assignedTo ? assignedTo : null,
    dueFollowUp: truthyParam(get("dueFollowUp")),
  };
}

/* Cursor: base64url(JSON {t: lastMessageAt ISO, id}) — keyset over
 * (lastMessageAt desc, id desc), stable while new messages arrive. */
export interface InboxCursor {
  lastMessageAt: string;
  id: string;
}

export function encodeInboxCursor(cursor: InboxCursor): string {
  return Buffer.from(JSON.stringify({ t: cursor.lastMessageAt, id: cursor.id }), "utf8")
    .toString("base64url");
}

export function decodeInboxCursor(raw: string): InboxCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      t?: unknown;
      id?: unknown;
    };
    if (typeof parsed.t !== "string" || typeof parsed.id !== "string" || !parsed.id) return null;
    if (Number.isNaN(Date.parse(parsed.t))) return null;
    return { lastMessageAt: parsed.t, id: parsed.id };
  } catch {
    return null;
  }
}

/**
 * Structural Prisma where for InboxConversation (store.ts casts it to
 * Prisma.InboxConversationWhereInput). Kept structural + pure so the
 * search/filter semantics unit-test without a DB.
 *
 * Search q matches ANY of: customerName contains (insensitive),
 * message body contains (insensitive), tag equals normalized q, and
 * phone: the stored column is MASKED (+88019******78), so a full BD
 * number is masked the same way and matched exactly, while a digit
 * fragment (>= 3 digits) matches the masked column's visible prefix /
 * suffix digits. The full number is never stored or compared.
 */
export type InboxListWhere = Record<string, unknown>;

export function buildInboxListWhere(
  params: InboxListParams,
  now: Date = new Date(),
): InboxListWhere {
  const where: InboxListWhere = {};
  if (params.channel) where.channel = params.channel;
  if (params.status) where.status = params.status;
  if (params.sourceType) where.sourceType = params.sourceType;
  if (params.tag) where.tags = { has: params.tag };
  if (params.assignedTo) {
    where.assignedToId =
      params.assignedTo === "unassigned" || params.assignedTo === "none"
        ? null
        : params.assignedTo;
  }
  if (params.dueFollowUp) {
    where.followUpAt = { not: null, lte: now };
  }
  if (params.q) {
    const q = params.q;
    const or: InboxListWhere[] = [
      { customerName: { contains: q, mode: "insensitive" } },
      { messages: { some: { body: { contains: q, mode: "insensitive" } } } },
    ];
    const tag = normalizeTags([q])[0];
    if (tag) or.push({ tags: { has: tag } });
    const digits = q.replace(/\D/g, "");
    const normalized = digits ? normalizeBdPhone(digits) : null;
    if (normalized) {
      or.push({ customerPhoneMasked: { contains: maskPhone(normalized) } });
    } else if (digits.length >= 3) {
      or.push({ customerPhoneMasked: { contains: digits } });
    }
    where.OR = or;
  }
  return where;
}

/** Keyset clause for "strictly after this cursor" in desc order. */
export function buildInboxCursorWhere(cursor: InboxCursor): InboxListWhere {
  const at = new Date(cursor.lastMessageAt);
  return {
    OR: [
      { lastMessageAt: { lt: at } },
      { lastMessageAt: at, id: { lt: cursor.id } },
    ],
  };
}
