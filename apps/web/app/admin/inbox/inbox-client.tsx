"use client";
import Link from "next/link";

/**
 * F-commerce unified inbox UI — W1–W7 integration.
 *
 * Data: server page props (masked ConversationView[] + latest-message
 * stubs, full thread for the first conversation) then the inbox API:
 * list search/filters/cursor pagination, per-conversation thread,
 * health, quick replies, catalog search, templates, auto-reply rules.
 * Sends are REAL on configured channels and honestly queued/not-sent
 * otherwise — never a fake "sent" (see composer-tools.tsx).
 *
 * Realtime decision: 20s polling KEPT (visibility-aware: hidden tabs
 * skip ticks and sync on return). There is no websocket/SSE infra in
 * this install and the bice deployment is Vercel-only (no worker), so
 * a socket layer would be new infrastructure, not a UI change. New
 * messages surface via a document-title unread badge and an optional
 * browser Notification (permission button in the health banner); no
 * sound asset exists, so no sound is faked.
 *
 * Privacy: only masked views reach the browser; the order draft and
 * convert-to-order resolve the phone server-side.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { maskPhone } from "@/checkout/validation";
import { formatDisplayDateTime } from "@/lib/format-date";
import { formatBdt } from "@/checkout/pricing";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { apiErrorText } from "@/admin/api-error";
import { INBOX_STRINGS } from "./strings";
import type { DraftResult, OrderDraft } from "@/inbox/conversion";
import BotDraftPanel from "./bot-draft-panel";
import ComposerTools from "./composer-tools";
import ConversationMeta from "./conversation-meta";
import HealthBanner from "./health-banner";
import ManagementPanels from "./management-panels";
import {
  ALL_CHANNELS,
  Avatar,
  CHANNEL_TONE,
  ChannelDot,
  DeliveryTicks,
  MessageBody,
  SkeletonRows,
  channelLabel,
  chipClass,
  inboxApi,
  inputClass,
  labelClass,
  messagePreview,
  metaString,
  smallButtonClass,
  statusLabels,
  windowState,
} from "./inbox-shared";
import type {
  ConversationStatus,
  ConversationView,
  InboxChannel,
  InboxMessage,
} from "@/inbox/types";

type ChannelFilter = "ALL" | InboxChannel;
type StatusFilter = "ALL" | ConversationStatus;

interface QueuedReply {
  text: string;
  queuedAt: string;
}

const PAGE_LIMIT = 50;

export default function InboxClient({
  conversations,
  threads,
  detectedPhoneMasked,
  channelLive,
}: {
  conversations: ConversationView[];
  threads: Record<string, InboxMessage[]>;
  detectedPhoneMasked: Record<string, string | null>;
  channelLive: Record<InboxChannel, boolean>;
}) {
  const { locale } = useLocale();
  const s = pick(locale, INBOX_STRINGS);
  const statusLabel = statusLabels(s);

  const [liveConversations, setLiveConversations] =
    useState<ConversationView[]>(conversations);
  const [liveThreads, setLiveThreads] =
    useState<Record<string, InboxMessage[]>>(threads);
  const [fullThreadIds, setFullThreadIds] = useState<ReadonlySet<string>>(
    () => new Set(conversations[0] ? [conversations[0].id] : []),
  );
  const [selectedId, setSelectedId] = useState<string | null>(
    conversations[0]?.id ?? null,
  );
  const [mobileView, setMobileView] = useState<"list" | "thread">("list");
  const [replyText, setReplyText] = useState("");
  const [commentMode, setCommentMode] = useState<"private" | "public">("private");
  const [queuedReplies, setQueuedReplies] = useState<Record<string, QueuedReply[]>>({});
  const [sentMessages, setSentMessages] = useState<Record<string, InboxMessage[]>>({});
  const [readViews, setReadViews] = useState<Record<string, ConversationView>>({});
  const [moderationNotice, setModerationNotice] = useState<{
    kind: "ok" | "warn" | "error";
    text: string;
  } | null>(null);

  /* ---- list filters + pagination ---- */
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("ALL");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [dueOnly, setDueOnly] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listTotal, setListTotal] = useState<number | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listFailed, setListFailed] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setTagFilter(tagInput.trim().toLowerCase());
    }, 350);
    return () => clearTimeout(t);
  }, [searchInput, tagInput]);

  const listParams = useCallback(
    (cursor: string | null) => {
      const params = new URLSearchParams({ limit: String(PAGE_LIMIT) });
      if (cursor) params.set("cursor", cursor);
      if (searchQuery) params.set("q", searchQuery);
      if (channelFilter !== "ALL") params.set("channel", channelFilter);
      if (statusFilter !== "ALL") params.set("status", statusFilter);
      if (tagFilter) params.set("tag", tagFilter);
      if (dueOnly) params.set("dueFollowUp", "1");
      return params.toString();
    },
    [searchQuery, channelFilter, statusFilter, tagFilter, dueOnly],
  );

  const fetchListPage = useCallback(
    async (cursor: string | null, mode: "replace" | "append" | "merge") => {
      const res = await inboxApi<{
        conversations: ConversationView[];
        total: number;
        nextCursor: string | null;
      }>(`/api/v1/admin/inbox?${listParams(cursor)}`, locale, s.listLoadFailed);
      if (!res.ok || !res.data) {
        if (mode === "replace") setListFailed(true);
        return false;
      }
      setListFailed(false);
      setListTotal(res.data.total);
      // Poll-merge keeps load-more pages, but with filters active a
      // merge would retain non-matching rows — replace instead.
      const hasFilters =
        searchQuery !== "" ||
        channelFilter !== "ALL" ||
        statusFilter !== "ALL" ||
        tagFilter !== "" ||
        dueOnly;
      const effectiveMode = mode === "merge" && hasFilters ? "replace" : mode;
      if (effectiveMode !== "merge") setNextCursor(res.data.nextCursor);
      const incoming = res.data.conversations;
      setLiveConversations((prev) => {
        if (effectiveMode === "replace") return incoming;
        const byId = new Map(prev.map((c) => [c.id, c]));
        for (const c of incoming) byId.set(c.id, c);
        const merged = [...byId.values()];
        // Newest first (server order is lastMessageAt desc).
        merged.sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
        return merged;
      });
      // Latest-message previews ride along on each list item.
      setLiveThreads((prev) => {
        const next = { ...prev };
        for (const c of incoming) {
          if (c.latestMessage && !fullThreadIds.has(c.id)) {
            next[c.id] = [c.latestMessage];
          }
        }
        return next;
      });
      return true;
    },
    [listParams, locale, s.listLoadFailed, fullThreadIds, searchQuery, channelFilter, statusFilter, tagFilter, dueOnly],
  );

  // Filter/search changes reload the first page from the server.
  const firstFilterRun = useRef(true);
  useEffect(() => {
    if (firstFilterRun.current) {
      firstFilterRun.current = false;
      void fetchListPage(null, "replace");
      return;
    }
    void fetchListPage(null, "replace");
  }, [fetchListPage]);

  const loadMore = async () => {
    if (!nextCursor || listLoading) return;
    setListLoading(true);
    await fetchListPage(nextCursor, "append");
    setListLoading(false);
  };

  const clearFilters = () => {
    setChannelFilter("ALL");
    setStatusFilter("ALL");
    setSearchInput("");
    setTagInput("");
    setDueOnly(false);
  };
  const filtersActive =
    channelFilter !== "ALL" ||
    statusFilter !== "ALL" ||
    searchQuery !== "" ||
    tagFilter !== "" ||
    dueOnly;

  /* ---- polling (20s, visibility-aware) + title badge ---- */
  const [autoSync, setAutoSync] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState("");
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  const fetchThread = useCallback(
    async (conversationId: string) => {
      const res = await inboxApi<{
        conversation: ConversationView;
        messages: InboxMessage[];
      }>(
        `/api/v1/admin/inbox?conversationId=${encodeURIComponent(conversationId)}`,
        locale,
        s.listLoadFailed,
      );
      if (res.ok && res.data) {
        setLiveThreads((prev) => ({ ...prev, [conversationId]: res.data!.messages }));
        setFullThreadIds((prev) => new Set(prev).add(conversationId));
        setReadViews((prev) => ({
          ...prev,
          [conversationId]: res.data!.conversation,
        }));
        return true;
      }
      return false;
    },
    [locale, s.listLoadFailed],
  );

  const syncInbox = useCallback(async () => {
    setSyncing(true);
    try {
      await fetchListPage(null, "merge");
      const current = selectedIdRef.current;
      if (current) await fetchThread(current);
      setLastSyncTime(
        new Date().toLocaleTimeString(locale === "bn" ? "bn-BD" : "en-GB", {
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
        }),
      );
    } finally {
      setSyncing(false);
    }
  }, [fetchListPage, fetchThread, locale]);

  useEffect(() => {
    if (!autoSync) return;
    const interval = setInterval(() => {
      if (document.hidden) return;
      void syncInbox();
    }, 20000);
    const onVisibility = () => {
      if (!document.hidden) void syncInbox();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [autoSync, syncInbox]);

  const views = useMemo(
    () => liveConversations.map((c) => readViews[c.id] ?? c),
    [liveConversations, readViews],
  );
  const totalUnread = views.reduce((sum, v) => sum + v.unreadCount, 0);

  // Document-title unread badge + optional Notification on increase.
  const prevUnreadRef = useRef<number | null>(null);
  useEffect(() => {
    const baseTitle = document.title.replace(/^\(\d+\)\s*/, "");
    document.title = totalUnread > 0 ? `(${totalUnread}) ${baseTitle}` : baseTitle;
    const prev = prevUnreadRef.current;
    if (
      prev !== null &&
      totalUnread > prev &&
      document.hidden &&
      "Notification" in window &&
      Notification.permission === "granted"
    ) {
      try {
        new Notification(s.newMessageTitle, {
          body: interpolate(s.unreadBadge, { n: totalUnread }),
        });
      } catch {
        // Notification construction can throw on some mobile browsers.
      }
    }
    prevUnreadRef.current = totalUnread;
  }, [totalUnread, s.newMessageTitle, s.unreadBadge]);
  useEffect(
    () => () => {
      document.title = document.title.replace(/^\(\d+\)\s*/, "");
    },
    [],
  );

  /* ---- selection / thread ---- */
  const selected =
    views.find((c) => c.id === selectedId) ??
    (selectedId ? (readViews[selectedId] ?? null) : null);
  const selectedMessages = useMemo(() => {
    if (!selected) return [];
    const seen = new Set<string>();
    const all = [
      ...(liveThreads[selected.id] ?? []),
      ...(sentMessages[selected.id] ?? []),
    ];
    return all.filter((m) => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });
  }, [selected, liveThreads, sentMessages]);
  const selectedLive = selected ? channelLive[selected.channel] : false;
  const anyChannelLive = ALL_CHANNELS.some((c) => channelLive[c]);
  const selectedQueued = selected ? (queuedReplies[selected.id] ?? []) : [];
  const isCommentThread =
    selected?.channel === "FACEBOOK_COMMENT" || selected?.sourceType === "COMMENT";

  const knownOrderId = useMemo(() => {
    for (const m of selectedMessages) {
      if (m.kind === "ORDER_CARD" && m.refId) return m.refId;
      const orderId = metaString(m, "orderId");
      if (orderId) return orderId;
    }
    return null;
  }, [selectedMessages]);

  useEffect(() => {
    if (!selectedId || fullThreadIds.has(selectedId)) return;
    void fetchThread(selectedId);
  }, [selectedId, fullThreadIds, fetchThread]);

  // Mark read on open (server stamps lastReadAt; badge uses its count).
  const markReadInFlight = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!selectedId) return;
    const view = views.find((v) => v.id === selectedId);
    if (!view || view.unreadCount === 0) return;
    if (markReadInFlight.current.has(selectedId)) return;
    markReadInFlight.current.add(selectedId);
    void (async () => {
      try {
        const res = await fetch(
          `/api/v1/admin/inbox/conversations/${selectedId}/mark-read`,
          { method: "POST" },
        );
        const payload: unknown = await res.json().catch(() => null);
        const updated = (
          payload as { data?: { conversation?: ConversationView } } | null
        )?.data?.conversation;
        if (res.ok && updated) {
          setReadViews((prev) => ({ ...prev, [updated.id]: updated }));
        }
      } catch {
        // Best-effort: badge keeps the last server-reported count.
      } finally {
        markReadInFlight.current.delete(selectedId);
      }
    })();
  }, [selectedId, views]);

  const patchConversation = useCallback(
    (patch: Partial<ConversationView>) => {
      if (!selectedId) return;
      setLiveConversations((prev) =>
        prev.map((c) => (c.id === selectedId ? { ...c, ...patch } : c)),
      );
      setReadViews((prev) =>
        prev[selectedId]
          ? { ...prev, [selectedId]: { ...prev[selectedId], ...patch } }
          : prev,
      );
    },
    [selectedId],
  );

  const appendSentMessage = useCallback((message: InboxMessage) => {
    setSentMessages((prev) => ({
      ...prev,
      [message.conversationId]: [...(prev[message.conversationId] ?? []), message],
    }));
  }, []);

  /* ---- staff list / status / assignment ---- */
  const [staffList, setStaffList] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    fetch("/api/v1/admin/staff?page=1&pageSize=100")
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (payload?.data?.members && Array.isArray(payload.data.members)) {
          setStaffList(
            payload.data.members.map(
              (m: { id: string; name?: string; email?: string }) => ({
                id: m.id,
                name: m.name || m.email || m.id,
              }),
            ),
          );
        }
      })
      .catch(() => {});
  }, []);

  const [statusUpdating, setStatusUpdating] = useState(false);
  const postStatus = async (body: Record<string, unknown>) => {
    if (!selected || statusUpdating) return;
    setStatusUpdating(true);
    try {
      const res = await fetch(
        `/api/v1/admin/inbox/conversations/${selected.id}/status`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (res.ok) {
        const payload = await res.json().catch(() => null);
        const updated = payload?.data?.conversation as ConversationView | undefined;
        if (updated) {
          setReadViews((prev) => ({ ...prev, [updated.id]: updated }));
          setLiveConversations((prev) =>
            prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)),
          );
        }
      }
    } catch {
      // non-blocking
    } finally {
      setStatusUpdating(false);
    }
  };

  /* ---- composer send (text or comment reply) ---- */
  const [sendPhase, setSendPhase] = useState<
    { kind: "idle" } | { kind: "sending" } | { kind: "failed"; message: string }
  >({ kind: "idle" });

  const queueReply = () => {
    if (!selected || !replyText.trim()) return;
    const entry: QueuedReply = {
      text: replyText.trim(),
      queuedAt: new Date().toISOString(),
    };
    setQueuedReplies((prev) => ({
      ...prev,
      [selected.id]: [...(prev[selected.id] ?? []), entry],
    }));
    setReplyText("");
  };

  const sendReply = async () => {
    if (!selected || sendPhase.kind === "sending" || !replyText.trim()) return;
    const conversationId = selected.id;
    const text = replyText.trim();
    setSendPhase({ kind: "sending" });
    const url = isCommentThread
      ? `/api/v1/admin/inbox/conversations/${conversationId}/comment-reply`
      : `/api/v1/admin/inbox/conversations/${conversationId}/reply`;
    const body = isCommentThread
      ? { mode: commentMode, body: text }
      : { text };
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload: unknown = await res.json().catch(() => null);
      const envelope = payload as {
        data?: { status?: string; message?: InboxMessage };
        error?: { message?: string };
      } | null;
      if (res.ok && envelope?.data?.status === "sent" && envelope.data.message) {
        appendSentMessage(envelope.data.message);
        setReplyText("");
        setSendPhase({ kind: "idle" });
      } else if (res.ok && envelope?.data?.status === "queued") {
        const entry: QueuedReply = { text, queuedAt: new Date().toISOString() };
        setQueuedReplies((prev) => ({
          ...prev,
          [conversationId]: [...(prev[conversationId] ?? []), entry],
        }));
        setReplyText("");
        setSendPhase({ kind: "idle" });
      } else {
        setSendPhase({
          kind: "failed",
          message: apiErrorText(envelope?.error, locale, s.sendFailedFallback),
        });
      }
    } catch {
      setSendPhase({ kind: "failed", message: s.serverUnreachable });
    }
  };

  /* ---- comment moderation ---- */
  const moderate = async (
    message: InboxMessage,
    action: "hide" | "unhide" | "delete",
  ) => {
    if (!selected) return;
    if (action === "delete" && !window.confirm(s.moderateConfirmDelete)) return;
    setModerationNotice(null);
    const res = await inboxApi<{ status?: string; message?: InboxMessage }>(
      `/api/v1/admin/inbox/conversations/${selected.id}/comment-moderate`,
      locale,
      s.sendFailedFallback,
      {
        method: "POST",
        body: JSON.stringify({
          action,
          ...(message.externalCommentId
            ? { commentId: message.externalCommentId }
            : {}),
        }),
      },
    );
    if (!res.ok) {
      setModerationNotice({
        kind: "error",
        text: interpolate(s.moderateFailed, { message: res.errorMessage ?? "" }),
      });
      return;
    }
    if (res.data?.status === "queued") {
      setModerationNotice({ kind: "warn", text: s.moderateQueued });
      return;
    }
    setModerationNotice({ kind: "ok", text: s.moderateDone });
    void fetchThread(selected.id);
  };

  /* ---- order draft + convert-to-order (server resolves phone) ---- */
  const [draftName, setDraftName] = useState("");
  const [draftAddressText, setDraftAddressText] = useState("");
  const [draftQty, setDraftQty] = useState(1);
  const [draftResult, setDraftResult] = useState<DraftResult | null>(null);
  const [draftSubmitting, setDraftSubmitting] = useState(false);
  const [convItems, setConvItems] = useState<
    { variantId: string; quantity: number; priceTaka: string }[]
  >([{ variantId: "", quantity: 1, priceTaka: "" }]);
  const [convDivision, setConvDivision] = useState("");
  const [convDistrict, setConvDistrict] = useState("");
  const [convUpazila, setConvUpazila] = useState("");
  const [convAddressLine, setConvAddressLine] = useState("");
  const [convPayment, setConvPayment] = useState<"cod" | "bkash" | "nagad">("cod");
  const [convShipping, setConvShipping] = useState<
    "inside_dhaka" | "outside_dhaka" | "pickup"
  >("inside_dhaka");
  const [convSubmitting, setConvSubmitting] = useState(false);
  const [convResult, setConvResult] = useState<
    | { ok: true; orderId: string; orderNo: string; totalPoisha: number | null }
    | { ok: false; message: string }
    | null
  >(null);

  // Reset composer/draft only when the OPEN conversation changes —
  // polling thread updates must never wipe a half-typed reply.
  const prefilledForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    setReplyText("");
    setSendPhase({ kind: "idle" });
    setModerationNotice(null);
    setDraftResult(null);
    setDraftName(selected.customerDisplayName);
    setDraftQty(1);
    setConvItems([
      { variantId: selected.productRefId ?? "", quantity: 1, priceTaka: "" },
    ]);
    setConvDivision("");
    setConvDistrict("");
    setConvUpazila("");
    setConvAddressLine("");
    setConvPayment("cod");
    setConvShipping("inside_dhaka");
    setConvResult(null);
    prefilledForRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Address prefill once the full thread for this conversation lands.
  useEffect(() => {
    if (!selected || prefilledForRef.current === selected.id) return;
    if (!fullThreadIds.has(selected.id)) return;
    const inboundTexts = selectedMessages.filter(
      (m) => m.direction === "INBOUND" && m.kind === "TEXT" && m.text,
    );
    setDraftAddressText(inboundTexts[inboundTexts.length - 1]?.text ?? "");
    prefilledForRef.current = selected.id;
  }, [selected, selectedMessages, fullThreadIds]);

  const buildDraft = async () => {
    if (!selected || draftSubmitting) return;
    if (!selected.productRefId) {
      setDraftResult({ ok: false, errors: [s.draftNoProduct] });
      return;
    }
    setDraftSubmitting(true);
    try {
      const res = await fetch("/api/v1/admin/inbox/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: selected.id,
          customerName: draftName,
          addressText: draftAddressText,
          items: [{ variantId: selected.productRefId, quantity: draftQty }],
        }),
      });
      const payload: unknown = await res.json().catch(() => null);
      const body = payload as {
        data?: { draft: OrderDraft };
        error?: { message?: string; details?: unknown };
      } | null;
      if (res.ok && body?.data?.draft) {
        setDraftResult({ ok: true, draft: body.data.draft });
      } else {
        const details = body?.error?.details;
        const errors =
          Array.isArray(details) && details.every((d) => typeof d === "string")
            ? (details as string[])
            : [apiErrorText(body?.error, locale, s.serverUnreachable)];
        setDraftResult({ ok: false, errors });
      }
    } catch {
      setDraftResult({ ok: false, errors: [s.serverUnreachable] });
    } finally {
      setDraftSubmitting(false);
    }
  };

  const fillConvertFromDraft = () => {
    if (!draftResult?.ok) return;
    const d = draftResult.draft;
    setConvDivision(d.address.division);
    setConvDistrict(d.address.district);
    setConvUpazila(d.address.upazila);
    setConvAddressLine(d.address.addressLine);
    setConvItems(
      d.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity, priceTaka: "" })),
    );
  };

  const convertOrder = async () => {
    if (!selected || convSubmitting) return;
    const items = convItems
      .filter((i) => i.variantId.trim() !== "")
      .map((i) => ({
        variantId: i.variantId.trim(),
        quantity: Math.max(1, Math.floor(i.quantity) || 1),
        ...(i.priceTaka.trim() !== "" && Number.isFinite(Number(i.priceTaka))
          ? { unitPricePoisha: Math.round(Number(i.priceTaka) * 100) }
          : {}),
      }));
    if (items.length === 0) {
      setConvResult({ ok: false, message: s.convNeedVariant });
      return;
    }
    setConvSubmitting(true);
    setConvResult(null);
    try {
      const res = await fetch(
        `/api/v1/admin/inbox/conversations/${selected.id}/convert-to-order`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customerName: draftName,
            items,
            address: {
              division: convDivision,
              district: convDistrict,
              upazila: convUpazila,
              addressLine: convAddressLine,
            },
            paymentMethod: convPayment,
            shippingMethod: convShipping,
          }),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      const body = payload as {
        data?: { order: { id: string; orderNo: string; totalPoisha: number | null } };
        error?: { message?: string };
      } | null;
      if (res.ok && body?.data?.order) {
        setConvResult({
          ok: true,
          orderId: body.data.order.id,
          orderNo: body.data.order.orderNo,
          totalPoisha: body.data.order.totalPoisha,
        });
      } else {
        setConvResult({
          ok: false,
          message: apiErrorText(body?.error, locale, s.convOrderFailedFallback),
        });
      }
    } catch {
      setConvResult({ ok: false, message: s.serverUnreachable });
    } finally {
      setConvSubmitting(false);
    }
  };

  const channelFilterOptions: { id: ChannelFilter; label: string }[] = [
    { id: "ALL", label: s.filterAll },
    ...ALL_CHANNELS.map((c) => ({ id: c as ChannelFilter, label: channelLabel(c, s) })),
  ];

  /* ---- redesign 2026-12-11: view + context drawer + thread scroll ---- */
  const [view, setView] = useState<"inbox" | "manage">("inbox");
  const [contextOpen, setContextOpen] = useState(false);
  // Context panel mounts ONCE: static pane at xl, drawer below it.
  // (Rendering both would duplicate form ids + double-fetch the bot
  // draft, so the mount point follows the breakpoint, not CSS.)
  const [isXl, setIsXl] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1280px)");
    const update = () => setIsXl(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const threadScrollRef = useRef<HTMLDivElement | null>(null);
  const selectedMessageCount = selectedMessages.length + selectedQueued.length;
  useEffect(() => {
    const el = threadScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [selectedId, selectedMessageCount]);

  const dayLabel = (iso: string): string => {
    const d = new Date(iso);
    const now = new Date();
    const sameDay = (a: Date, b: Date) =>
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();
    if (sameDay(d, now)) return s.todayLabel;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameDay(d, yesterday)) return s.yesterdayLabel;
    return formatDisplayDateTime(iso, locale, { variant: "compact" });
  };

  /* ---------------------------------------------------------------- */
  /* Context panel (right pane / drawer): profile, meta, bot, order   */
  /* ---------------------------------------------------------------- */
  const contextPanel = selected ? (
    <div className="space-y-5 p-4">
      <section aria-label={s.profileSection}>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-text-muted">
          {s.profileSection}
        </h3>
        <div className="flex items-center gap-3">
          <Avatar
            name={selected.customerDisplayName}
            avatarUrl={selected.avatarUrl}
            channel={selected.channel}
            size="lg"
          />
          <div className="min-w-0">
            <p className="truncate font-display text-base font-semibold text-text-main">
              {selected.customerDisplayName}
            </p>
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
              <ChannelDot channel={selected.channel} />
              {channelLabel(selected.channel, s)}
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {selected.phoneMasked ?? s.phoneMissing}
              </span>
            </p>
          </div>
        </div>
        {(selected.tags ?? []).length > 0 ? (
          <p className="mt-3 flex flex-wrap gap-1">
            {(selected.tags ?? []).map((tag) => (
              <Badge key={tag} tone="neutral">{tag}</Badge>
            ))}
          </p>
        ) : null}
        <ConversationMeta
          key={`meta-${selected.id}`}
          conversation={selected}
          s={s}
          locale={locale}
          onConversationPatch={patchConversation}
          onThreadRefresh={() => void fetchThread(selected.id)}
        />
      </section>

      <section aria-label={s.orderSection} className="space-y-4 border-t border-border pt-4">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          {s.orderSection}
        </h3>

        <BotDraftPanel conversationId={selected.id} />

        <div>
          <h4 className="mb-1 font-display text-sm font-semibold text-text-main">
            {s.draftHeading}
          </h4>
          <p className="mb-3 text-xs leading-relaxed text-text-muted">
            {s.draftDescA}
            <code>buildOrderDraft()</code>
            {s.draftDescB}
            <strong>{s.draftDescNotOrder}</strong>
            {s.draftDescC}
          </p>
          <div className="space-y-3">
            <Input
              label={s.customerNameLabel}
              name="draft-name"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
            />
            <Input
              label={s.qtyLabel}
              name="draft-qty"
              type="number"
              min={1}
              value={draftQty}
              onChange={(e) =>
                setDraftQty(Math.max(1, Number(e.target.value) || 1))
              }
              helper={
                selected.productRefId
                  ? interpolate(s.draftProductHelper, { id: selected.productRefId })
                  : s.draftNoProductHelper
              }
            />
            <div>
              <label htmlFor="draft-address" className={labelClass}>
                {s.draftAddressLabel}
              </label>
              <textarea
                id="draft-address"
                value={draftAddressText}
                onChange={(e) => setDraftAddressText(e.target.value)}
                rows={3}
                className={`${inputClass} h-auto`}
              />
            </div>
          </div>
          <p className="mt-2 text-xs text-text-muted">
            {s.detectedPhoneLabel}{" "}
            <span className="font-mono tabular-nums">
              {detectedPhoneMasked[selected.id] ??
                selected.phoneMasked ??
                s.detectedPhoneNone}
            </span>
          </p>
          <div className="mt-3">
            <Button
              type="button"
              variant="gradient"
              onClick={() => void buildDraft()}
              disabled={draftSubmitting}
            >
              {draftSubmitting ? s.draftBuilding : s.draftBuild}
            </Button>
          </div>
          {draftResult ? (
            draftResult.ok ? (
              <div className="mt-4 rounded-2xl border border-success-solid/30 bg-success-soft p-4 text-sm text-text-main">
                <p className="font-semibold">{s.draftDoneTitle}</p>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  <li>{s.nameLineLabel} {draftResult.draft.customerName}</li>
                  <li>
                    {s.phoneLineLabel}{" "}
                    <span className="font-mono tabular-nums">
                      {maskPhone(draftResult.draft.phone)}
                    </span>{" "}
                    {s.fullPhoneNote}
                  </li>
                  <li>
                    {s.addressLineLabel} {draftResult.draft.address.addressLine},{" "}
                    {draftResult.draft.address.upazila},{" "}
                    {draftResult.draft.address.district},{" "}
                    {draftResult.draft.address.division}
                    {draftResult.draft.address.union
                      ? `, ${draftResult.draft.address.union}`
                      : ""}
                  </li>
                  <li>
                    {s.itemsLineLabel}{" "}
                    {draftResult.draft.items
                      .map((i) => `${i.variantId} × ${i.quantity}`)
                      .join(", ")}
                  </li>
                  <li>
                    {s.parserConfidenceLabel}{" "}
                    {Math.round(draftResult.draft.addressConfidence * 100)}%
                  </li>
                </ul>
                {draftResult.draft.needsStaffConfirmation ? (
                  <p className="mt-2">
                    <Badge tone="warning">{s.staffConfirmBadge}</Badge>
                  </p>
                ) : null}
                <p className="mt-3">
                  <Link
                    href="/admin/orders"
                    className="inline-flex min-h-[44px] items-center rounded-md bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                  >
                    {s.manualOrderCta}
                  </Link>{" "}
                  <span className="text-xs">{s.manualOrderNote}</span>
                </p>
              </div>
            ) : (
              <div className="mt-4 rounded-2xl border border-danger/30 bg-danger-soft p-4 text-sm text-text-main">
                <p className="font-semibold">{s.draftFailedTitle}</p>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {draftResult.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )
          ) : null}
        </div>

        <div className="border-t border-border pt-4">
          <h4 className="mb-1 font-display text-sm font-semibold text-text-main">
            {s.convHeading}
          </h4>
          <p className="mb-3 text-xs leading-relaxed text-text-muted">
            {s.convDescA}
            <strong>{s.convDescStrong}</strong>
            {s.convDescB}
          </p>
          {draftResult?.ok ? (
            <div className="mb-3">
              <Button type="button" variant="outline" size="sm" onClick={fillConvertFromDraft}>
                {s.fillFromDraft}
              </Button>
            </div>
          ) : null}
          <div className="space-y-2">
            {convItems.map((item, idx) => (
              <div key={idx} className="grid gap-2 sm:grid-cols-[1fr_90px_130px_auto]">
                <Input
                  label={idx === 0 ? "Variant ID" : undefined}
                  name={`conv-variant-${idx}`}
                  value={item.variantId}
                  onChange={(e) =>
                    setConvItems((prev) =>
                      prev.map((p, j) =>
                        j === idx ? { ...p, variantId: e.target.value } : p,
                      ),
                    )
                  }
                  placeholder="variant id"
                />
                <Input
                  label={idx === 0 ? s.qtyLabel : undefined}
                  name={`conv-qty-${idx}`}
                  type="number"
                  min={1}
                  value={item.quantity}
                  onChange={(e) =>
                    setConvItems((prev) =>
                      prev.map((p, j) =>
                        j === idx
                          ? { ...p, quantity: Math.max(1, Number(e.target.value) || 1) }
                          : p,
                      ),
                    )
                  }
                />
                <Input
                  label={idx === 0 ? s.priceLabel : undefined}
                  name={`conv-price-${idx}`}
                  type="number"
                  min={0}
                  value={item.priceTaka}
                  onChange={(e) =>
                    setConvItems((prev) =>
                      prev.map((p, j) =>
                        j === idx ? { ...p, priceTaka: e.target.value } : p,
                      ),
                    )
                  }
                  placeholder={s.pricePlaceholder}
                />
                <div className={idx === 0 ? "pt-6" : ""}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setConvItems((prev) =>
                        prev.length > 1 ? prev.filter((_, j) => j !== idx) : prev,
                      )
                    }
                  >
                    {s.removeItem}
                  </Button>
                </div>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setConvItems((prev) => [
                  ...prev,
                  { variantId: "", quantity: 1, priceTaka: "" },
                ])
              }
            >
              {s.addItem}
            </Button>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Input label={s.divisionLabel} name="conv-division" value={convDivision} onChange={(e) => setConvDivision(e.target.value)} />
            <Input label={s.districtLabel} name="conv-district" value={convDistrict} onChange={(e) => setConvDistrict(e.target.value)} />
            <Input label={s.upazilaLabel} name="conv-upazila" value={convUpazila} onChange={(e) => setConvUpazila(e.target.value)} />
            <Input label={s.fullAddressLabel} name="conv-address-line" value={convAddressLine} onChange={(e) => setConvAddressLine(e.target.value)} />
            <div>
              <label htmlFor="conv-payment" className={labelClass}>{s.paymentLabel}</label>
              <select
                id="conv-payment"
                value={convPayment}
                onChange={(e) => setConvPayment(e.target.value as "cod" | "bkash" | "nagad")}
                className={inputClass}
              >
                <option value="cod">{s.payCod}</option>
                <option value="bkash">{s.payBkash}</option>
                <option value="nagad">{s.payNagad}</option>
              </select>
            </div>
            <div>
              <label htmlFor="conv-shipping" className={labelClass}>{s.shippingLabel}</label>
              <select
                id="conv-shipping"
                value={convShipping}
                onChange={(e) =>
                  setConvShipping(
                    e.target.value as "inside_dhaka" | "outside_dhaka" | "pickup",
                  )
                }
                className={inputClass}
              >
                <option value="inside_dhaka">{s.shipInsideDhaka}</option>
                <option value="outside_dhaka">{s.shipOutsideDhaka}</option>
                <option value="pickup">{s.shipPickup}</option>
              </select>
            </div>
          </div>
          <div className="mt-4">
            <Button
              type="button"
              variant="gradient"
              onClick={() => void convertOrder()}
              disabled={convSubmitting}
            >
              {convSubmitting ? s.convSubmitting : s.convSubmit}
            </Button>
          </div>
          {convResult ? (
            convResult.ok ? (
              <div className="mt-4 rounded-2xl border border-success-solid/30 bg-success-soft p-4 text-sm text-text-main">
                <p className="font-semibold">{s.convDoneTitle}</p>
                <p className="mt-1">
                  {s.convOrderNoLabel}{" "}
                  <Link
                    href={`/admin/orders/${convResult.orderId}`}
                    className="font-mono font-semibold text-brand-700 hover:underline dark:text-brand-300"
                  >
                    {convResult.orderNo}
                  </Link>
                  {convResult.totalPoisha !== null
                    ? ` · ${interpolate(s.convTotalSuffix, { amount: formatBdt(convResult.totalPoisha) })}`
                    : ""}
                </p>
              </div>
            ) : (
              <div className="mt-4 rounded-2xl border border-danger/30 bg-danger-soft p-4 text-sm text-text-main">
                <p className="font-semibold">{s.convFailedTitle}</p>
                <p className="mt-1">{convResult.message}</p>
              </div>
            )
          ) : null}
        </div>
      </section>
    </div>
  ) : null;

  return (
    <div className="space-y-3">
      {/* Top strip: view switch, honest channel state, sync controls.
          The old page stacked a status paragraph, health card, demo
          banner and four stat cards above the inbox itself — all of
          that is one compact strip now (redesign 2026-12-11). */}
      <div
        className={`rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-xs ${
          view === "inbox" && mobileView === "thread" ? "hidden lg:block" : ""
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div
            className="inline-flex rounded-xl border border-border bg-surface-2/60 p-1"
            role="tablist"
            aria-label={s.manageTitle}
          >
            {(
              [
                { id: "inbox", label: s.viewInbox },
                { id: "manage", label: s.manageTitle },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={view === t.id}
                onClick={() => setView(t.id)}
                className={`min-h-[44px] rounded-lg px-3.5 text-sm font-medium transition duration-fast focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 ${
                  view === t.id
                    ? "bg-card font-semibold text-text-main shadow-xs"
                    : "text-text-muted hover:text-text-main"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <p className="text-sm text-text-muted">
            {interpolate(s.statsSummary, {
              total: listTotal ?? views.length,
              unread: totalUnread,
            })}
          </p>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void syncInbox()}
              disabled={syncing}
              className={smallButtonClass}
            >
              <span>{syncing ? s.syncing : s.refresh}</span>
              {lastSyncTime ? (
                <span className="text-[10px] font-normal tabular-nums text-text-muted">
                  ({lastSyncTime})
                </span>
              ) : null}
            </button>
            <button
              type="button"
              aria-pressed={autoSync}
              onClick={() => setAutoSync((p) => !p)}
              className={`${smallButtonClass} ${
                autoSync ? "border-success-solid/40 bg-success-soft text-success-solid" : ""
              }`}
            >
              <span
                aria-hidden="true"
                className={`inline-block h-2 w-2 rounded-full ${
                  autoSync ? "animate-pulse bg-success-solid" : "bg-text-subtle"
                }`}
              />
              <span>{autoSync ? s.autoSyncOn : s.autoSyncOff}</span>
            </button>
          </div>
        </div>
        <div className="mt-2.5 border-t border-border pt-2.5">
          <HealthBanner s={s} locale={locale} />
        </div>
        <p
          role="status"
          className={`mt-2.5 rounded-xl px-3 py-2 text-xs leading-relaxed ${
            anyChannelLive
              ? "bg-success-soft text-text-main"
              : "bg-warning-soft text-text-main"
          }`}
        >
          {anyChannelLive ? (
            <>
              {s.liveBannerPrefix}
              <strong>{s.liveBannerStrong}</strong>
              {s.liveBannerSuffix}
            </>
          ) : (
            s.demoBannerText
          )}
          <Link
            href="/admin/settings/integrations"
            className="ml-2 font-semibold underline hover:text-brand-700 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 dark:hover:text-brand-300"
          >
            {anyChannelLive ? s.liveSettingsLink : s.demoSettingsLink}
          </Link>
        </p>
      </div>

      {view === "manage" ? (
        <ManagementPanels s={s} locale={locale} />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-xs lg:grid lg:h-[calc(100dvh-15.5rem)] lg:min-h-[500px] lg:grid-cols-[340px_minmax(0,1fr)] xl:grid-cols-[350px_minmax(0,1fr)_330px]">
          {/* ---------- Pane 1: conversation list ---------- */}
          <section
            aria-label={s.conversationsHeading}
            className={`min-h-0 flex-col border-border lg:flex lg:border-r ${
              mobileView === "thread" ? "hidden" : "flex"
            }`}
          >
            <div className="space-y-2.5 border-b border-border p-3">
              <div className="flex items-baseline justify-between gap-2 px-1">
                <h2 className="font-display text-base font-semibold text-text-main">
                  {s.conversationsHeading}
                </h2>
                {listTotal !== null ? (
                  <span className="text-xs tabular-nums text-text-muted">
                    {interpolate(s.listTotal, { n: listTotal })}
                  </span>
                ) : null}
              </div>
              <div>
                <label htmlFor="inbox-search" className="sr-only">
                  {s.searchLabel}
                </label>
                <input
                  id="inbox-search"
                  className={inputClass}
                  placeholder={s.searchPh}
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  type="search"
                />
              </div>
              {/* 3×2 grid (not a scroll row): all six controls stay
                  visible inside the narrow list pane — no horizontal
                  scrollbar, no clipped labels, at every breakpoint. */}
              <div
                className="grid grid-cols-3 gap-1.5"
                role="tablist"
                aria-label={s.filterTablistLabel}
              >
                {channelFilterOptions.map((f) => {
                  const active = channelFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setChannelFilter(f.id)}
                      className={`inline-flex min-h-[44px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-[11px] font-medium transition duration-fast focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 min-[400px]:text-xs ${
                        active
                          ? "border-brand-600 bg-brand-600 font-semibold text-white"
                          : "border-border bg-card text-text-muted hover:bg-surface-2 hover:text-text-main"
                      }`}
                    >
                      {f.id !== "ALL" ? <ChannelDot channel={f.id} /> : null}
                      {f.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-expanded={filtersOpen}
                  onClick={() => setFiltersOpen((p) => !p)}
                  className={`inline-flex min-h-[44px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-[11px] font-medium transition duration-fast focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 min-[400px]:text-xs ${
                    filtersOpen || filtersActive
                      ? "border-brand-400 bg-brand-soft font-semibold text-text-main"
                      : "border-border bg-card text-text-muted hover:bg-surface-2 hover:text-text-main"
                  }`}
                >
                  {s.filtersToggle}
                  {filtersActive ? (
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-brand-600" />
                  ) : null}
                </button>
              </div>
              {filtersOpen ? (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="inbox-status-filter" className={labelClass}>
                      {s.statusFilterLabel}
                    </label>
                    <select
                      id="inbox-status-filter"
                      className={inputClass}
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                    >
                      <option value="ALL">{s.filterAll}</option>
                      {(["OPEN", "PENDING", "RESOLVED"] as ConversationStatus[]).map((st) => (
                        <option key={st} value={st}>{statusLabel[st]}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="inbox-tag-filter" className={labelClass}>
                      {s.tagFilterLabel}
                    </label>
                    <input
                      id="inbox-tag-filter"
                      className={inputClass}
                      placeholder={s.tagFilterPh}
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                    />
                  </div>
                  <div className="col-span-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      aria-pressed={dueOnly}
                      onClick={() => setDueOnly((p) => !p)}
                      className={`${chipClass} ${dueOnly ? "border-warning-solid bg-warning-soft font-semibold" : ""}`}
                    >
                      {s.dueFollowUpFilter}
                    </button>
                    {filtersActive ? (
                      <button type="button" className={chipClass} onClick={clearFilters}>
                        {s.clearFilters}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
              {listFailed ? (
                <p role="alert" className="px-1 text-xs font-medium text-danger">
                  {s.listLoadFailed}
                </p>
              ) : null}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {views.length === 0 ? (
                listLoading ? (
                  <div className="p-3">
                    <SkeletonRows rows={5} />
                  </div>
                ) : (
                  <div className="px-5 py-10 text-center">
                    <p className="font-display text-base font-semibold text-text-main">
                      {s.emptyConvTitle}
                    </p>
                    <p className="mx-auto mt-1.5 max-w-[260px] text-sm leading-relaxed text-text-muted">
                      {!anyChannelLive && !filtersActive
                        ? s.emptySetupDesc
                        : s.emptyConvDesc}
                    </p>
                    {!anyChannelLive && !filtersActive ? (
                      <Link
                        href="/admin/settings/integrations"
                        className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-brand-600 px-4 text-sm font-semibold text-white transition duration-fast hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                      >
                        {s.setupCta}
                      </Link>
                    ) : null}
                    {filtersActive ? (
                      <button
                        type="button"
                        className={`${chipClass} mt-4`}
                        onClick={clearFilters}
                      >
                        {s.clearFilters}
                      </button>
                    ) : null}
                  </div>
                )
              ) : (
                <ul className="divide-y divide-border/70">
                  {views.map((v) => {
                    const last =
                      v.latestMessage ??
                      (liveThreads[v.id] ?? [])[(liveThreads[v.id] ?? []).length - 1];
                    const isActive = v.id === selectedId;
                    const unread = v.unreadCount > 0;
                    const due =
                      v.followUpAt !== null &&
                      v.followUpAt !== undefined &&
                      Date.parse(v.followUpAt) <= Date.now();
                    const assigneeName =
                      staffList.find((m) => m.id === v.assignedAgentId)?.name ??
                      v.assignedAgentId ??
                      null;
                    return (
                      <li key={v.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(v.id);
                            setMobileView("thread");
                          }}
                          aria-current={isActive}
                          className={`relative flex min-h-[44px] w-full gap-3 px-3 py-3 text-left transition duration-fast focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-[3px] focus-visible:ring-ring/40 ${
                            isActive ? "bg-brand-soft" : "hover:bg-surface-2/70"
                          }`}
                        >
                          {isActive ? (
                            <span
                              aria-hidden="true"
                              className="absolute inset-y-0 left-0 w-[3px] bg-brand-600"
                            />
                          ) : null}
                          <Avatar
                            name={v.customerDisplayName}
                            avatarUrl={v.avatarUrl}
                            channel={v.channel}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-baseline gap-2">
                              <span
                                className={`min-w-0 flex-1 truncate text-sm text-text-main ${
                                  unread ? "font-bold" : "font-medium"
                                }`}
                              >
                                {v.customerDisplayName}
                              </span>
                              <span className="shrink-0 text-[11px] tabular-nums text-text-muted">
                                {formatDisplayDateTime(v.lastMessageAt, locale, {
                                  variant: "compact",
                                })}
                              </span>
                            </span>
                            <span className="mt-0.5 flex items-center gap-2">
                              <span
                                className={`min-w-0 flex-1 truncate text-[13px] ${
                                  unread
                                    ? "font-medium text-text-main"
                                    : "text-text-muted"
                                }`}
                              >
                                {messagePreview(last, s)}
                              </span>
                              {unread ? (
                                <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-brand-600 px-1.5 text-[11px] font-bold tabular-nums text-white">
                                  {v.unreadCount}
                                  <span className="sr-only">
                                    {interpolate(s.unreadBadge, { n: v.unreadCount })}
                                  </span>
                                </span>
                              ) : null}
                            </span>
                            <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-text-muted">
                              <span className="inline-flex items-center gap-1">
                                <span
                                  aria-hidden="true"
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    v.status === "RESOLVED"
                                      ? "bg-success-solid"
                                      : v.status === "PENDING"
                                        ? "bg-warning-solid"
                                        : "bg-info-solid"
                                  }`}
                                />
                                {statusLabel[v.status]}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{channelLabel(v.channel, s)}</span>
                              {due ? <Badge tone="warning">{s.followUpDueBadge}</Badge> : null}
                              {v.followUpAt && !due ? (
                                <span>
                                  {interpolate(s.followUpAtBadge, {
                                    when: formatDisplayDateTime(v.followUpAt, locale, {
                                      variant: "compact",
                                    }),
                                  })}
                                </span>
                              ) : null}
                              {(v.tags ?? []).slice(0, 2).map((tag) => (
                                <Badge key={tag} tone="neutral">{tag}</Badge>
                              ))}
                              {(v.tags ?? []).length > 2 ? (
                                <span>+{(v.tags ?? []).length - 2}</span>
                              ) : null}
                            </span>
                            <span className="mt-0.5 block truncate text-[11px] text-text-subtle">
                              {s.phoneLabel} {v.phoneMasked ?? s.phoneNotFound}
                              {assigneeName
                                ? ` · ${s.assignedLabel} ${assigneeName}`
                                : ` · ${s.assignedNone}`}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            {nextCursor ? (
              <div className="border-t border-border p-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={listLoading}
                  onClick={() => void loadMore()}
                  className="w-full"
                >
                  {listLoading ? s.loadingMore : s.loadMore}
                </Button>
              </div>
            ) : null}
          </section>

          {/* ---------- Pane 2: thread ---------- */}
          <section
            aria-label={selected ? selected.customerDisplayName : s.noSelectionTitle}
            className={`min-w-0 flex-col lg:flex ${
              mobileView === "list" ? "hidden" : "flex"
            }`}
          >
            {selected ? (
              <>
                <div className="border-b border-border px-3 py-2.5 sm:px-4">
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setMobileView("list")}
                      aria-label={s.backToList}
                      className={`${smallButtonClass} shrink-0 px-2.5 lg:hidden`}
                    >
                      <span aria-hidden="true">←</span>
                      <span className="hidden min-[480px]:inline">{s.backToList.replace("← ", "")}</span>
                    </button>
                    <Avatar
                      name={selected.customerDisplayName}
                      avatarUrl={selected.avatarUrl}
                      channel={selected.channel}
                    />
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate font-display text-base font-semibold leading-tight text-text-main">
                        {selected.customerDisplayName}
                      </h2>
                      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-text-muted">
                        <ChannelDot channel={selected.channel} />
                        <span>{channelLabel(selected.channel, s)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {selected.phoneMasked ?? s.phoneMissing}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            windowState(selected.lastInboundAt).state === "open"
                              ? "font-medium text-success-solid"
                              : windowState(selected.lastInboundAt).state === "closed"
                                ? "font-medium text-danger"
                                : ""
                          }
                        >
                          {windowState(selected.lastInboundAt).state === "open"
                            ? interpolate(s.windowOpenShort, {
                                when: formatDisplayDateTime(
                                  windowState(selected.lastInboundAt).expiresAt ?? "",
                                  locale,
                                  { variant: "compact" },
                                ),
                              })
                            : windowState(selected.lastInboundAt).state === "closed"
                              ? s.windowClosedShort
                              : s.windowUnknownShort}
                        </span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setContextOpen(true)}
                      className={`${smallButtonClass} shrink-0 xl:hidden`}
                    >
                      {s.contextOpen}
                    </button>
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <div
                      className="inline-flex rounded-lg border border-border bg-surface-2/60 p-0.5 text-xs"
                      role="group"
                      aria-label={s.statusFilterLabel}
                    >
                      {(["OPEN", "PENDING", "RESOLVED"] as ConversationStatus[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => void postStatus({ status: st })}
                          disabled={statusUpdating || selected.status === st}
                          aria-pressed={selected.status === st}
                          className={`min-h-[44px] rounded-md px-2.5 py-1 font-medium transition duration-fast focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 ${
                            selected.status === st
                              ? st === "RESOLVED"
                                ? "bg-success-solid font-semibold text-white shadow-xs"
                                : st === "PENDING"
                                  ? "bg-warning-solid font-semibold text-white shadow-xs"
                                  : "bg-brand-600 font-semibold text-white shadow-xs"
                              : "text-text-muted hover:bg-card hover:text-text-main"
                          }`}
                        >
                          {statusLabel[st]}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-text-muted">
                      <label htmlFor="inbox-assignee">{s.assignedLabel}</label>
                      <select
                        id="inbox-assignee"
                        value={selected.assignedAgentId ?? ""}
                        onChange={(e) =>
                          void postStatus({
                            assignedToId: e.target.value === "" ? null : e.target.value,
                          })
                        }
                        disabled={statusUpdating}
                        className="min-h-[44px] max-w-[180px] rounded-lg border border-border bg-card px-2 py-1 text-xs text-text-main outline-none focus:border-brand-500 focus:ring-[3px] focus:ring-ring/30"
                      >
                        <option value="">{s.unassignedOption}</option>
                        {staffList.map((m) => (
                          <option key={m.id} value={m.id}>{m.name}</option>
                        ))}
                      </select>
                    </div>
                    {(selected.tags ?? []).map((tag) => (
                      <Badge key={tag} tone="neutral">{tag}</Badge>
                    ))}
                  </div>
                </div>

                {moderationNotice ? (
                  <p
                    role={moderationNotice.kind === "error" ? "alert" : "status"}
                    className={`mx-3 mt-3 rounded-xl px-3 py-2 text-xs sm:mx-4 ${
                      moderationNotice.kind === "ok"
                        ? "bg-success-soft text-text-main"
                        : moderationNotice.kind === "warn"
                          ? "bg-warning-soft text-text-main"
                          : "bg-danger-soft text-danger"
                    }`}
                  >
                    {moderationNotice.text}
                  </p>
                ) : null}

                <div
                  ref={threadScrollRef}
                  className="min-h-[320px] flex-1 space-y-3 overflow-y-auto bg-surface-2/40 px-3 py-4 sm:px-4 lg:min-h-0"
                >
                  {selectedMessages.map((m, idx) => {
                    const outbound = m.direction === "OUTBOUND";
                    const failed = m.deliveryStatus === "FAILED";
                    const isComment = m.kind === "COMMENT";
                    const prev = selectedMessages[idx - 1];
                    const showDay =
                      !prev || dayLabel(prev.sentAt) !== dayLabel(m.sentAt);
                    return (
                      <div key={m.id}>
                        {showDay ? (
                          <p className="mb-3 flex justify-center">
                            <span className="rounded-full bg-card px-3 py-1 text-[11px] font-medium text-text-muted shadow-xs ring-1 ring-border">
                              {dayLabel(m.sentAt)}
                            </span>
                          </p>
                        ) : null}
                        {m.kind === "SYSTEM" ? (
                          <p className="flex justify-center">
                            <span className="max-w-[85%] rounded-full bg-card px-3 py-1.5 text-center text-xs italic text-text-muted ring-1 ring-border">
                              {m.text ?? s.previewSystem}
                            </span>
                          </p>
                        ) : (
                          <div
                            className={`flex items-end gap-2 ${
                              outbound ? "justify-end" : "justify-start"
                            }`}
                          >
                            {!outbound ? (
                              <Avatar
                                name={selected.customerDisplayName}
                                avatarUrl={selected.avatarUrl}
                              />
                            ) : null}
                            <div
                              className={`max-w-[85%] px-3.5 py-2.5 text-sm leading-relaxed shadow-xs sm:max-w-[75%] ${
                                failed
                                  ? "rounded-2xl rounded-br-md border-2 border-danger bg-danger-soft text-text-main"
                                  : outbound
                                    ? "rounded-2xl rounded-br-md bg-brand-600 text-white"
                                    : isComment
                                      ? "rounded-2xl rounded-bl-md border border-warning-solid/40 bg-warning-soft text-text-main"
                                      : "rounded-2xl rounded-bl-md bg-card text-text-main ring-1 ring-border"
                              }`}
                            >
                              <MessageBody message={m} s={s} />
                              <p
                                className={`mt-1 flex flex-wrap items-center justify-end gap-2 text-[11px] tabular-nums ${
                                  outbound && !failed ? "text-white/70" : "text-text-muted"
                                }`}
                              >
                                <span>
                                  {formatDisplayDateTime(m.sentAt, locale, {
                                    variant: "compact",
                                  })}
                                </span>
                                {outbound ? (
                                  <DeliveryTicks
                                    status={m.deliveryStatus}
                                    s={s}
                                    onDark={!failed}
                                  />
                                ) : null}
                              </p>
                              {isComment && !outbound ? (
                                <span className="mt-1.5 flex flex-wrap gap-1.5">
                                  {metaString(m, "moderation") === "hidden" ? (
                                    <button
                                      type="button"
                                      className={chipClass}
                                      onClick={() => void moderate(m, "unhide")}
                                    >
                                      {s.moderateUnhide}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className={chipClass}
                                      onClick={() => void moderate(m, "hide")}
                                    >
                                      {s.moderateHide}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className={`${chipClass} text-danger`}
                                    onClick={() => void moderate(m, "delete")}
                                  >
                                    {s.moderateDelete}
                                  </button>
                                </span>
                              ) : null}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {selectedQueued.map((q, i) => (
                    <div key={`queued-${i}`} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-md border border-dashed border-warning-solid/60 bg-warning-soft px-3.5 py-2.5 text-sm leading-relaxed text-text-main sm:max-w-[75%]">
                        <p className="whitespace-pre-wrap break-words">{q.text}</p>
                        <p className="mt-1 text-right text-[11px] tabular-nums">
                          <Badge tone="warning">{s.queuedBadge}</Badge>{" "}
                          {formatDisplayDateTime(q.queuedAt, locale, {
                            variant: "compact",
                          })}
                        </p>
                      </div>
                    </div>
                  ))}
                  {selectedMessages.length === 0 && selectedQueued.length === 0 ? (
                    <p className="py-8 text-center text-sm text-text-muted">
                      {s.noMessages}
                    </p>
                  ) : null}
                </div>

                {/* Composer — sticky at the thread foot, thumb-reachable */}
                <div className="border-t border-border bg-card px-3 py-3 sm:px-4">
                  <ComposerTools
                    key={selected.id}
                    conversation={selected}
                    s={s}
                    locale={locale}
                    knownOrderId={convResult?.ok ? convResult.orderId : knownOrderId}
                    onInsertText={(text) =>
                      setReplyText((prev) => (prev ? `${prev} ${text}` : text))
                    }
                    onMessageSent={appendSentMessage}
                  />

                  {isCommentThread ? (
                    <div className="mb-3">
                      <span className={labelClass}>{s.commentModeLabel}</span>
                      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={s.commentModeLabel}>
                        {(
                          [
                            { id: "private", label: s.commentModePrivate },
                            { id: "public", label: s.commentModePublic },
                          ] as const
                        ).map((mode) => (
                          <button
                            key={mode.id}
                            type="button"
                            role="radio"
                            aria-checked={commentMode === mode.id}
                            onClick={() => setCommentMode(mode.id)}
                            className={`${chipClass} ${
                              commentMode === mode.id
                                ? "border-brand-400 bg-brand-soft font-semibold"
                                : ""
                            }`}
                          >
                            {mode.label}
                          </button>
                        ))}
                      </div>
                      <p className="mt-1 text-xs text-text-muted">
                        {commentMode === "private"
                          ? s.commentReplyNotePrivate
                          : s.commentReplyNotePublic}
                      </p>
                    </div>
                  ) : null}

                  <label htmlFor="inbox-reply" className={labelClass}>
                    {selectedLive
                      ? interpolate(s.replyLabelLive, {
                          channel: channelLabel(selected.channel, s),
                        })
                      : s.replyLabelDemo}
                  </label>
                  <div className="flex items-end gap-2">
                    <textarea
                      id="inbox-reply"
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      rows={2}
                      placeholder={s.replyPlaceholder}
                      className={`${inputClass} h-auto min-w-0 flex-1 resize-y`}
                    />
                    {selectedLive ? (
                      <Button
                        type="button"
                        onClick={() => void sendReply()}
                        disabled={!replyText.trim() || sendPhase.kind === "sending"}
                        className="shrink-0"
                      >
                        {sendPhase.kind === "sending" ? s.sending : s.send}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        onClick={queueReply}
                        disabled={!replyText.trim()}
                        className="shrink-0"
                      >
                        {s.queueButton}
                      </Button>
                    )}
                  </div>
                  {selectedLive ? (
                    sendPhase.kind === "failed" ? (
                      <p role="alert" className="mt-2 text-xs font-medium text-danger">
                        {interpolate(s.sendFailedText, { message: sendPhase.message })}
                      </p>
                    ) : (
                      <p className="mt-2 text-xs text-text-muted">
                        {interpolate(s.liveSendNote, {
                          channel: channelLabel(selected.channel, s),
                        })}
                      </p>
                    )
                  ) : (
                    <p className="mt-2 text-xs text-text-muted">{s.queueNote}</p>
                  )}
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center px-6 py-16">
                <div className="text-center">
                  <p className="font-display text-base font-semibold text-text-main">
                    {s.noSelectionTitle}
                  </p>
                  <p className="mt-1.5 text-sm text-text-muted">{s.noSelectionDesc}</p>
                </div>
              </div>
            )}
          </section>

          {/* ---------- Pane 3: context (xl) ---------- */}
          <aside
            aria-label={s.contextTitle}
            className="hidden min-h-0 overflow-y-auto border-l border-border bg-card xl:block"
          >
            {isXl ? (
              contextPanel ?? (
                <p className="p-4 text-sm text-text-muted">{s.noSelectionDesc}</p>
              )
            ) : null}
          </aside>
        </div>
      )}

      {/* Context drawer (<xl, incl. mobile full-height) */}
      {contextOpen && selected && !isXl ? (
        <div className="fixed inset-0 z-50 xl:hidden" role="dialog" aria-modal="true" aria-label={s.contextTitle}>
          <button
            type="button"
            aria-label={s.contextClose}
            onClick={() => setContextOpen(false)}
            className="absolute inset-0 h-full w-full bg-black/50"
          />
          <div className="absolute inset-y-0 right-0 flex w-full max-w-[400px] flex-col bg-card shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <h2 className="font-display text-base font-semibold text-text-main">
                {s.contextTitle}
              </h2>
              <button
                type="button"
                onClick={() => setContextOpen(false)}
                className={smallButtonClass}
              >
                {s.backToThread}
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{contextPanel}</div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
