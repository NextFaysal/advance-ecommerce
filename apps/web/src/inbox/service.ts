/**
 * Inbox views + DEMO fixture data. Agent 14.
 *
 * PERSISTENCE SWAP DONE: the production path is src/inbox/store.ts
 * (Prisma tables InboxConversation / InboxMessage, dedupe on
 * (channel, externalMessageId)); all routes and the admin page
 * read/write through it. toConversationView / messagesForConversation
 * below stay — they are the pure view helpers the DB store reuses. The
 * DEMO_* arrays remain only as labelled fixtures. Channel I/O lives
 * in src/inbox/meta-channels.ts (receive) + src/inbox/send.ts (send);
 * this module calls no channel API.
 */
import { maskPhone } from "../checkout/validation";
import type { Conversation, ConversationView, InboxMessage } from "./types";

export const DEMO_CONVERSATIONS: Conversation[] = [
  {
    id: "conv-1",
    channel: "MESSENGER",
    externalThreadId: "demo-thread-messenger-1",
    customerDisplayName: "Nusrat Jahan",
    customerPhone: "+8801912345678",
    status: "OPEN",
    assignedAgentId: null,
    productRefId: "var-jamdani-red",
    unreadCount: 2,
    lastMessageAt: "2026-10-24T07:10:00.000Z",
    createdAt: "2026-10-24T07:02:00.000Z",
  },
  {
    id: "conv-2",
    channel: "WHATSAPP",
    externalThreadId: "demo-thread-whatsapp-1",
    customerDisplayName: "Tanvir Ahmed",
    customerPhone: null,
    status: "OPEN",
    assignedAgentId: null,
    unreadCount: 1,
    lastMessageAt: "2026-10-24T07:12:00.000Z",
    createdAt: "2026-10-24T07:11:00.000Z",
  },
];

export const DEMO_MESSAGES: InboxMessage[] = [
  {
    id: "msg-1",
    conversationId: "conv-1",
    direction: "INBOUND",
    kind: "PRODUCT_CARD",
    text: "Eta nite chai",
    refId: "var-jamdani-red",
    sentAt: "2026-10-24T07:02:00.000Z",
  },
  {
    id: "msg-2",
    conversationId: "conv-1",
    direction: "INBOUND",
    kind: "TEXT",
    text: "Nusrat Jahan, 01912345678, House 12 Road 5 Dhanmondi Dhaka",
    sentAt: "2026-10-24T07:10:00.000Z",
  },
];

export const demoConversations: Conversation[] = [...DEMO_CONVERSATIONS];
export const demoMessages: InboxMessage[] = [...DEMO_MESSAGES];

export function toConversationView(c: Conversation): ConversationView {
  return {
    id: c.id,
    channel: c.channel,
    customerDisplayName: c.customerDisplayName,
    phoneMasked: c.customerPhone ? maskPhone(c.customerPhone) : null,
    status: c.status,
    assignedAgentId: c.assignedAgentId,
    productRefId: c.productRefId,
    unreadCount: c.unreadCount,
    lastMessageAt: c.lastMessageAt,
    // W7 fields (W3–W6 schema): populate so page/list consumers never
    // see a view missing sourceType/tags/avatar/customer link/window
    // + follow-up state. Defaults mirror the API route's view builder.
    sourceType: c.sourceType ?? "MESSAGE",
    externalPostId: c.externalPostId ?? null,
    externalUserId: c.externalUserId ?? null,
    avatarUrl: c.avatarUrl ?? null,
    customerId: c.customerId ?? null,
    tags: c.tags ?? [],
    lastInboundAt: c.lastInboundAt ?? null,
    followUpAt: c.followUpAt ?? null,
    createdAt: c.createdAt,
  };
}

export function messagesForConversation(
  messages: readonly InboxMessage[],
  conversationId: string,
): InboxMessage[] {
  return messages
    .filter((m) => m.conversationId === conversationId)
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt));
}
