import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { toConversationView } from "@/inbox/service";
import { getConversationDb, loadInbox } from "@/inbox/store";
import { getInboxChannelsLiveMeta } from "@/inbox/meta-channels";
import { getSetting } from "@/lib/settings";
import { extractPhoneFromMessages } from "@/inbox/conversion";
import { maskPhone } from "@/checkout/validation";
import {
  CONVERSATION_SOURCE_TYPES,
  CONVERSATION_STATUSES,
  INBOX_CHANNELS,
  decodeInboxCursor,
  parseInboxListParams,
  type Conversation,
  type ConversationView,
  type InboxMessage,
} from "@/inbox/types";

// F-commerce inbox — Agent 14, Step 46 (A6/G). RBAC: customers.view.
// Phone privacy (D2 fix): the extracted phone is returned MASKED by
// default; the full number is released only when the caller's session
// holds customers.view_full_phone — the same gate the call-center uses.
// The list shape carries phoneDetected: boolean alongside the masked
// value so clients never need the full number to render state.
// Feature flag: module.f_commerce (defaults OFF -> 403 FEATURE_LOCKED).
// Persistence: Prisma DB via src/inbox/store.ts. Receive side is LIVE
// for configured channels (ADV-6 part 1 — Meta webhook in
// src/inbox/meta-channels.ts); meta.channelsLive + meta.channels are
// COMPUTED from Settings (meta.*), never hardcoded. The send side
// (Graph API replies) is src/inbox/send.ts behind the reply route.
//
// W7 list contract (additions only — old clients keep working):
//   GET ?limit=50&offset=0        page size (1..100, default 50) + offset
//   GET ?cursor=<nextCursor>      keyset pagination (wins over offset)
//   GET ?q=<text>                 search name / phone digits (masked
//                                 column) / message body / exact tag
//   GET ?channel=MESSENGER|INSTAGRAM|WHATSAPP|FACEBOOK_COMMENT
//   GET ?status=OPEN|PENDING|RESOLVED
//   GET ?sourceType=MESSAGE|COMMENT
//   GET ?tag=<tag>                normalized (trim/lowercase)
//   GET ?assignedTo=<staffId>|me|unassigned
//   GET ?dueFollowUp=1            followUpAt due (<= now)
//   -> data { conversations, total, nextCursor, limit, offset }
//      conversations are NEWEST first (lastMessageAt desc); each item
//      also carries sourceType, externalPostId, externalUserId,
//      avatarUrl, customerId, tags, lastInboundAt, followUpAt,
//      createdAt, latestMessage (preview or null).
//   Invalid channel/status/sourceType/cursor -> 400 INVALID_QUERY.
//   GET ?conversationId=<id>      unchanged, plus the same extra
//                                 conversation fields; messages now
//                                 carry attachmentUrl/Type,
//                                 deliveryStatus, externalCommentId,
//                                 metaJson.
function locked() {
  return NextResponse.json(
    { error: { code: "FEATURE_LOCKED", message: "F-commerce inbox is locked for this install (module.f_commerce is OFF). / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF)।" } },
    { status: 403 },
  );
}

function dbNotReady() {
  return NextResponse.json(
    { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
    { status: 503 },
  );
}

function invalidQuery(message: string) {
  return NextResponse.json(
    { error: { code: "INVALID_QUERY", message } },
    { status: 400 },
  );
}

/**
 * toConversationView (service.ts, pre-W7) + the W7 fields. Phone stays
 * masked via toConversationView — nothing here adds the full number.
 */
function toInboxConversationView(
  c: Conversation,
  latestMessage?: InboxMessage | null,
): ConversationView {
  return {
    ...toConversationView(c),
    sourceType: c.sourceType ?? "MESSAGE",
    externalPostId: c.externalPostId ?? null,
    externalUserId: c.externalUserId ?? null,
    avatarUrl: c.avatarUrl ?? null,
    customerId: c.customerId ?? null,
    tags: c.tags ?? [],
    lastInboundAt: c.lastInboundAt ?? null,
    followUpAt: c.followUpAt ?? null,
    createdAt: c.createdAt,
    ...(latestMessage !== undefined ? { latestMessage } : {}),
  };
}

export async function GET(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();
  const url = new URL(req.url);
  const conversationId = url.searchParams.get("conversationId");
  const channelsMeta = await getInboxChannelsLiveMeta({ getSetting });
  try {
    if (conversationId) {
      const found = await getConversationDb(conversationId);
      if (!found) {
        return NextResponse.json({ error: { code: "NOT_FOUND", message: "Conversation not found." } }, { status: 404 });
      }
      const canViewFullPhone = guard.permissions.includes("customers.view_full_phone");
      const detected = extractPhoneFromMessages(found.messages);
      return NextResponse.json({
        data: {
          conversation: toInboxConversationView(found.conversation),
          messages: found.messages,
          detectedPhone: detected
            ? canViewFullPhone
              ? detected
              : maskPhone(detected)
            : null,
          phoneDetected: detected !== null,
        },
        meta: { persistence: "database", module: "module.f_commerce", ...channelsMeta },
      });
    }

    const params = parseInboxListParams((key) => url.searchParams.get(key));
    if (params.channel && !INBOX_CHANNELS.includes(params.channel)) {
      return invalidQuery(`channel must be one of ${INBOX_CHANNELS.join(", ")}.`);
    }
    if (params.status && !CONVERSATION_STATUSES.includes(params.status)) {
      return invalidQuery(`status must be one of ${CONVERSATION_STATUSES.join(", ")}.`);
    }
    if (params.sourceType && !CONVERSATION_SOURCE_TYPES.includes(params.sourceType)) {
      return invalidQuery(
        `sourceType must be one of ${CONVERSATION_SOURCE_TYPES.join(", ")}.`,
      );
    }
    if (params.cursor && !decodeInboxCursor(params.cursor)) {
      return invalidQuery("cursor is not a valid inbox pagination cursor.");
    }
    if (params.assignedTo === "me") params.assignedTo = guard.userId;

    const { conversations, latestMessageByConversation, total, nextCursor, limit, offset } =
      await loadInbox(params);
    return NextResponse.json({
      data: {
        conversations: conversations.map((c) =>
          toInboxConversationView(c, latestMessageByConversation.get(c.id) ?? null),
        ),
        total,
        nextCursor,
        limit,
        offset,
      },
      meta: { persistence: "database", module: "module.f_commerce", ...channelsMeta },
    });
  } catch {
    return dbNotReady();
  }
}
