"use client";
import Link from "next/link";

/**
 * F-commerce unified inbox UI — Agent 40, on Agent 14's src/inbox contracts.
 *
 * All conversation data comes from the src/inbox TEMPORARY DEMO store via
 * the server page (same shapes as GET /api/v1/admin/inbox). This component
 * holds page state only:
 * - The reply composer is REAL on configured channels (ADV-6 part 2):
 *   the server page passes a boolean `channelLive` map (Meta Settings
 *   presence only — tokens never reach the browser). On a LIVE channel
 *   "পাঠান" POSTs to /api/v1/admin/inbox/conversations/[id]/reply,
 *   which sends through the Meta API; success appends the persisted
 *   OUTBOUND message the route returns, and a provider failure shows
 *   the provider's error with the draft kept — never a fake "sent".
 *   On an UNCONFIGURED channel the composer keeps the original demo
 *   behaviour exactly: "{s.queueButton}" records the reply as an
 *   intent in page state, labelled পাঠানো হয়নি, and nothing is sent.
 *   (If the config changed after page load, the route can still answer
 *   status "queued" on a live-looking channel — handled the same way.)
 * - The conversion panel POSTs to /api/v1/admin/inbox/draft, which runs
 *   buildOrderDraft() SERVER-SIDE and resolves the customer's phone there
 *   (D1 fix — this component never receives or holds a full phone number;
 *   the page passes ConversationView[] + pre-masked detected phones only).
 *   A draft is NOT an order — it is shown here so staff can confirm it in
 *   the manual-order form.
 * - Phone numbers are masked in every list/panel view (maskPhone, the
 *   same helper src/inbox/service uses for ConversationView).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { StatCard } from "@/components/ui/stat-card";
import { maskPhone } from "@/checkout/validation";
import { formatDisplayDateTime } from "@/lib/format-date";
import { formatBdt } from "@/checkout/pricing";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { apiErrorText } from "@/admin/api-error";
import { INBOX_STRINGS, type InboxStrings } from "./strings";
import type { DraftResult, OrderDraft } from "@/inbox/conversion";
import BotDraftPanel from "./bot-draft-panel";
import type {
  ConversationStatus,
  ConversationView,
  InboxChannel,
  InboxMessage,
} from "@/inbox/types";

type ChannelFilter = "ALL" | InboxChannel;

interface QueuedReply {
  text: string;
  queuedAt: string;
}

const CHANNEL_LABEL: Record<InboxChannel, string> = {
  MESSENGER: "Messenger",
  WHATSAPP: "WhatsApp",
  INSTAGRAM: "Instagram",
};

const CHANNEL_TONE: Record<InboxChannel, "info" | "success" | "brand"> = {
  MESSENGER: "info",
  WHATSAPP: "success",
  INSTAGRAM: "brand",
};

function statusLabels(s: InboxStrings): Record<ConversationStatus, string> {
  return { OPEN: s.statusOpen, PENDING: s.statusPending, RESOLVED: s.statusResolved };
}

const QUICK_REPLIES: { labelKey: "qrDeliveryLabel" | "qrPaymentLabel" | "qrOrderInfoLabel" | "qrThanksLabel"; text: string }[] = [
  { labelKey: "qrDeliveryLabel", text: "আমাদের ডেলিভারি চার্জ: ঢাকার ভেতরে ৬০ টাকা, ঢাকার বাইরে ১২০ টাকা।" },
  { labelKey: "qrPaymentLabel", text: "ক্যাশ অন ডেলিভারি এবং বিকাশ/নগদে পেমেন্ট করার সুবিধা রয়েছে।" },
  { labelKey: "qrOrderInfoLabel", text: "অর্ডারটি নিশ্চিত করতে অনুগ্রহ করে আপনার নাম, মোবাইল নম্বর এবং সম্পূর্ণ ঠিকানা পাঠান।" },
  { labelKey: "qrThanksLabel", text: "আমাদের সাথে থাকার জন্য ধন্যবাদ! আর কোনো তথ্য জানার থাকলে অবশ্যই জানাবেন।" },
];

function channelFilters(s: InboxStrings): { id: ChannelFilter; label: string }[] {
  return [
  { id: "ALL", label: s.filterAll },
  { id: "MESSENGER", label: "Messenger" },
  { id: "WHATSAPP", label: "WhatsApp" },
  { id: "INSTAGRAM", label: "Instagram" },
  ];
}

function messagePreview(m: InboxMessage | undefined, s: InboxStrings): string {
  if (!m) return "—";
  if (m.text) return m.text;
  switch (m.kind) {
    case "PRODUCT_CARD":
      return s.previewProductCard;
    case "IMAGE":
      return s.previewImage;
    case "ORDER_CARD":
      return s.previewOrderCard;
    default:
      return s.previewSystem;
  }
}

function MessageBody({ message, s }: { message: InboxMessage; s: InboxStrings }) {
  switch (message.kind) {
    case "PRODUCT_CARD":
      return (
        <div>
          <p>
{s.parserConfidenceLabel}{" "}
            {message.refId ? <span className="font-mono text-xs">({message.refId})</span> : null}
          </p>
          {message.text ? <p className="mt-1">{message.text}</p> : null}
        </div>
      );
    case "IMAGE":
      return (
        <div>
          <p>{s.previewImage}</p>
          {message.text ? <p className="mt-1">{message.text}</p> : null}
        </div>
      );
    case "ORDER_CARD":
      return (
        <div>
          <p>
            {s.previewOrderCard}{" "}
            {message.refId ? <span className="font-mono text-xs">({message.refId})</span> : null}
          </p>
          {message.text ? <p className="mt-1">{message.text}</p> : null}
        </div>
      );
    case "SYSTEM":
      return <p className="italic">{message.text ?? s.previewSystem}</p>;
    default:
      return <p>{message.text ?? ""}</p>;
  }
}

export default function InboxClient({
  conversations,
  threads,
  detectedPhoneMasked,
  channelLive,
}: {
  /** Masked views only — full customer phones never reach the browser. */
  conversations: ConversationView[];
  threads: Record<string, InboxMessage[]>;
  /** Phone detected in chat, already masked server-side (null = none). */
  detectedPhoneMasked: Record<string, string | null>;
  /** Per-channel Meta configuration presence (booleans only, computed
   *  server-side from encrypted Settings — no token material). Live
   *  channel -> the composer really sends; otherwise demo queueing. */
  channelLive: Record<InboxChannel, boolean>;
}) {
  const { locale } = useLocale();
  const s = pick(locale, INBOX_STRINGS);
  const statusLabel = statusLabels(s);
  const [liveConversations, setLiveConversations] = useState<ConversationView[]>(conversations);
  const [liveThreads, setLiveThreads] = useState<Record<string, InboxMessage[]>>(threads);
  // Speed wave S1: the page ships a FULL thread only for the
  // initially selected conversation (conversations[0]); every other
  // entry in `threads` is a one-message preview stub (the latest
  // message, all the list renders). This set tracks which threads
  // are fully loaded; selecting a conversation outside it fetches
  // its thread via ?conversationId= (see the effect below).
  const [fullThreadIds, setFullThreadIds] = useState<ReadonlySet<string>>(
    () => new Set(conversations[0] ? [conversations[0].id] : []),
  );
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(conversations[0]?.id ?? null);
  // Responsive Wave R2: below lg the layout shows EITHER the list OR
  // the open thread (never one long stacked scroll); lg+ master/detail
  // ignores this state entirely.
  const [mobileView, setMobileView] = useState<"list" | "thread">("list");
  const [replyText, setReplyText] = useState("");
  const [queuedReplies, setQueuedReplies] = useState<Record<string, QueuedReply[]>>({});

  useEffect(() => {
    setLiveConversations(conversations);
  }, [conversations]);
  useEffect(() => {
    setLiveThreads(threads);
    // A rebuilt page payload re-stubs every thread except the
    // initially selected one — reset the full-thread registry to
    // match, so a stale "loaded" mark never hides a stub.
    setFullThreadIds(new Set(conversations[0] ? [conversations[0].id] : []));
  }, [threads, conversations]);

  const [autoSync, setAutoSync] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncTime, setLastSyncTime] = useState<string>("");

  const syncInbox = async () => {
    setSyncing(true);
    try {
      const res = await fetch("/api/v1/admin/inbox");
      if (res.ok) {
        const json = await res.json();
        if (json?.data?.conversations && Array.isArray(json.data.conversations)) {
          setLiveConversations(json.data.conversations);
        }
      }
      if (selectedId) {
        const msgRes = await fetch(`/api/v1/admin/inbox?conversationId=${selectedId}`);
        if (msgRes.ok) {
          const msgJson = await msgRes.json();
          if (msgJson?.data?.messages && Array.isArray(msgJson.data.messages)) {
            setLiveThreads((prev) => ({ ...prev, [selectedId]: msgJson.data.messages }));
            setFullThreadIds((prev) => new Set(prev).add(selectedId));
          }
        }
      }
      setLastSyncTime(new Date().toLocaleTimeString(locale === "bn" ? "bn-BD" : "en-GB", { hour: "numeric", minute: "2-digit", second: "2-digit" }));
    } catch {
      // non-blocking
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    if (!autoSync) return;
    // Speed wave S1: 7 s -> 20 s, and no polling while the tab is
    // hidden (the interval skips hidden ticks; returning to the tab
    // syncs once immediately so the view is never stale on focus).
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
  }, [autoSync, selectedId]);

  // Speed wave S1: lazy full-thread load — selecting a conversation
  // whose entry is still a one-message preview stub fetches the real
  // thread through the same ?conversationId= path the poll uses.
  // Until it lands, the pane shows the stub (the latest message);
  // the composer-reset effect below re-runs when the full thread
  // arrives, so the draft prefill lands exactly as before.
  useEffect(() => {
    if (!selectedId || fullThreadIds.has(selectedId)) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/v1/admin/inbox?conversationId=${selectedId}`);
        if (!res.ok) return;
        const json = await res.json();
        const messages = json?.data?.messages;
        if (cancelled || !Array.isArray(messages)) return;
        setLiveThreads((prev) => ({ ...prev, [selectedId]: messages }));
        setFullThreadIds((prev) => new Set(prev).add(selectedId));
      } catch {
        // Non-blocking: the stub stays; the next poll heals it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId, fullThreadIds]);

  const [staffList, setStaffList] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    fetch("/api/v1/admin/staff?page=1&pageSize=100")
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (payload?.data?.members && Array.isArray(payload.data.members)) {
          setStaffList(payload.data.members.map((m: any) => ({ id: m.id, name: m.name || m.email })));
        }
      })
      .catch(() => {});
  }, []);

  const [statusUpdating, setStatusUpdating] = useState(false);
  const changeConversationStatus = async (newStatus: ConversationStatus) => {
    if (!selected || statusUpdating) return;
    setStatusUpdating(true);
    try {
      const res = await fetch(`/api/v1/admin/inbox/conversations/${selected.id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (res.ok) {
        const payload = await res.json();
        if (payload?.data?.conversation) {
          setReadViews((prev) => ({ ...prev, [selected.id]: payload.data.conversation }));
          setLiveConversations((prev) =>
            prev.map((c) => (c.id === selected.id ? { ...c, status: newStatus } : c)),
          );
        }
      }
    } catch {
      // non-blocking
    } finally {
      setStatusUpdating(false);
    }
  };

  const changeAssignee = async (agentId: string) => {
    if (!selected || statusUpdating) return;
    setStatusUpdating(true);
    const assignedToId = agentId === "" ? null : agentId;
    try {
      const res = await fetch(`/api/v1/admin/inbox/conversations/${selected.id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignedToId }),
      });
      if (res.ok) {
        const payload = await res.json();
        if (payload?.data?.conversation) {
          setReadViews((prev) => ({ ...prev, [selected.id]: payload.data.conversation }));
          setLiveConversations((prev) =>
            prev.map((c) => (c.id === selected.id ? { ...c, assignedAgentId: assignedToId } : c)),
          );
        }
      }
    } catch {
      // non-blocking
    } finally {
      setStatusUpdating(false);
    }
  };

  const [showProductShare, setShowProductShare] = useState(false);
  const [prodVariantId, setProdVariantId] = useState("");
  const [prodTitle, setProdTitle] = useState("");
  const [prodUrl, setProdUrl] = useState("");
  const [prodSharing, setProdSharing] = useState(false);

  const shareProductCard = async () => {
    if (!selected || !prodVariantId.trim() || !prodTitle.trim() || prodSharing) return;
    setProdSharing(true);
    try {
      const res = await fetch(`/api/v1/admin/inbox/conversations/${selected.id}/product-card`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          variantId: prodVariantId.trim(),
          productTitle: prodTitle.trim(),
          productUrl: prodUrl.trim() || undefined,
        }),
      });
      if (res.ok) {
        const payload = await res.json();
        if (payload?.data?.message) {
          setLiveThreads((prev) => ({
            ...prev,
            [selected.id]: [...(prev[selected.id] ?? []), payload.data.message],
          }));
          setProdVariantId("");
          setProdTitle("");
          setProdUrl("");
          setShowProductShare(false);
        }
      }
    } catch {
      // error
    } finally {
      setProdSharing(false);
    }
  };
  /* ---- ADV-6 part 2: real-send state. Sent messages returned by the
   * reply route (persisted OUTBOUND rows with platform ids) are kept
   * per conversation and appended to the server-prop thread for
   * display; a reload shows the same rows from the DB. sendPhase is
   * per open conversation and resets when the selection changes. */
  const [sentMessages, setSentMessages] = useState<Record<string, InboxMessage[]>>({});
  const [sendPhase, setSendPhase] = useState<
    { kind: "idle" } | { kind: "sending" } | { kind: "failed"; message: string }
  >({ kind: "idle" });
  const [draftName, setDraftName] = useState("");
  const [draftAddressText, setDraftAddressText] = useState("");
  const [draftQty, setDraftQty] = useState(1);
  const [draftResult, setDraftResult] = useState<DraftResult | null>(null);
  const [draftSubmitting, setDraftSubmitting] = useState(false);
  /* ---- O4 (wave 22): convert-to-order panel state. Delimited block —
   * the panel below POSTs to /admin/inbox/conversations/[id]/
   * convert-to-order, which creates a REAL order server-side through
   * the shared manual-create service. This client never holds or
   * sends a full phone number; the server resolves it from the
   * conversation (D1 privacy rule above still holds). */
  const [convItems, setConvItems] = useState<
    { variantId: string; quantity: number; priceTaka: string }[]
  >([{ variantId: "", quantity: 1, priceTaka: "" }]);
  const [convDivision, setConvDivision] = useState("");
  const [convDistrict, setConvDistrict] = useState("");
  const [convUpazila, setConvUpazila] = useState("");
  const [convAddressLine, setConvAddressLine] = useState("");
  const [convPayment, setConvPayment] = useState<"cod" | "bkash" | "nagad">("cod");
  const [convShipping, setConvShipping] = useState<"inside_dhaka" | "outside_dhaka" | "pickup">(
    "inside_dhaka",
  );
  const [convSubmitting, setConvSubmitting] = useState(false);
  const [convResult, setConvResult] = useState<
    | { ok: true; orderId: string; orderNo: string; totalPoisha: number | null }
    | { ok: false; message: string }
    | null
  >(null);

  /* ---- W0-E (doc 21 G3-10): read markers. Conversations arrive as
   * server props; when staff opens one, the mark-read route stamps
   * lastReadAt server-side and returns the conversation re-read
   * through the same read model the page used — that returned view
   * replaces the prop in `readViews`, so the badge clears with the
   * SERVER's number (a reload recomputes the same value from the
   * persisted marker — the two always agree). On any failure nothing
   * is overridden: the badge keeps the last server-reported count. */
  const [readViews, setReadViews] = useState<Record<string, ConversationView>>({});
  const views = useMemo(
    () => liveConversations.map((c) => readViews[c.id] ?? c),
    [liveConversations, readViews],
  );
  const filteredViews = useMemo(
    () => views.filter((v) => channelFilter === "ALL" || v.channel === channelFilter),
    [views, channelFilter],
  );
  const selected = liveConversations.find((c) => c.id === selectedId) ?? null;
  const selectedView = selected;
  const selectedMessages = selected
    ? [...(liveThreads[selected.id] ?? []), ...(sentMessages[selected.id] ?? [])]
    : [];
  const selectedLive = selected ? channelLive[selected.channel] : false;
  const anyChannelLive = channelLive.MESSENGER || channelLive.WHATSAPP || channelLive.INSTAGRAM;
  const selectedQueued = selected ? (queuedReplies[selected.id] ?? []) : [];
  const totalUnread = views.reduce((sum, v) => sum + v.unreadCount, 0);

  // The open conversation's thread as currently loaded (the page's
  // initial full thread, a preview stub, or the lazily fetched full
  // thread — liveThreads wins once a fetch lands). Memoised on the
  // thread entry itself so the composer-reset effect below re-runs
  // only when the open thread actually changes.
  const selectedThread = useMemo(
    () => (selected ? (liveThreads[selected.id] ?? threads[selected.id] ?? []) : []),
    [selected, liveThreads, threads],
  );

  // Reset the composer + draft form whenever the open conversation changes:
  // name pre-fills from the platform display name, address text from the
  // last inbound text message (the message a staffer would copy by hand).
  // Speed wave S1: the prefill reads selectedThread and re-runs when the
  // lazily fetched full thread replaces the preview stub, so the address
  // prefill still comes from the thread's last inbound text.
  useEffect(() => {
    if (!selected) return;
    setReplyText("");
    setSendPhase({ kind: "idle" });
    setDraftResult(null);
    setDraftName(selected.customerDisplayName);
    const inboundTexts = selectedThread.filter(
      (m) => m.direction === "INBOUND" && m.kind === "TEXT" && m.text,
    );
    setDraftAddressText(inboundTexts[inboundTexts.length - 1]?.text ?? "");
    setDraftQty(1);
    // O4: reset the convert-to-order panel for the newly opened
    // conversation; the first item row pre-fills from the product the
    // conversation started from, when it has one.
    setConvItems([{ variantId: selected.productRefId ?? "", quantity: 1, priceTaka: "" }]);
    setConvDivision("");
    setConvDistrict("");
    setConvUpazila("");
    setConvAddressLine("");
    setConvPayment("cod");
    setConvShipping("inside_dhaka");
    setConvResult(null);
  }, [selected, selectedThread]);

  // W0-E: opening a conversation marks it read server-side (the
  // initially displayed conversation counts as opened). One in-flight
  // call per conversation; the effect re-runs when the returned view
  // lands in readViews and stops because unreadCount is then 0.
  const markReadInFlight = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!selectedId) return;
    const view = views.find((v) => v.id === selectedId);
    if (!view || view.unreadCount === 0) return;
    if (markReadInFlight.current.has(selectedId)) return;
    markReadInFlight.current.add(selectedId);
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/v1/admin/inbox/conversations/${selectedId}/mark-read`, {
          method: "POST",
        });
        const payload: unknown = await res.json().catch(() => null);
        const updated = (
          payload as { data?: { conversation?: ConversationView } } | null
        )?.data?.conversation;
        if (!cancelled && res.ok && updated) {
          setReadViews((prev) => ({ ...prev, [updated.id]: updated }));
        }
      } catch {
        // Best-effort by design: a failed mark-read leaves the badge
        // at the last server-reported count — never a fake zero.
      } finally {
        markReadInFlight.current.delete(selectedId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId, views]);

  const queueReply = () => {
    if (!selected || replyText.trim().length === 0) return;
    const entry: QueuedReply = { text: replyText.trim(), queuedAt: new Date().toISOString() };
    setQueuedReplies((prev) => ({
      ...prev,
      [selected.id]: [...(prev[selected.id] ?? []), entry],
    }));
    setReplyText("");
  };

  // ADV-6 part 2: REAL send on a live channel. The route decides from
  // live Settings: "sent" returns the persisted OUTBOUND message (it
  // is appended to the thread and the composer clears); "queued"
  // means the channel turned out not to be configured after all —
  // fall back to the exact demo intent rendering; any error keeps the
  // draft text and shows the provider's own message (no fake sent).
  const sendReply = async () => {
    if (!selected || sendPhase.kind === "sending" || replyText.trim().length === 0) return;
    const conversationId = selected.id;
    const text = replyText.trim();
    setSendPhase({ kind: "sending" });
    try {
      const res = await fetch(`/api/v1/admin/inbox/conversations/${conversationId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const payload: unknown = await res.json().catch(() => null);
      const body = payload as {
        data?: { status?: string; message?: InboxMessage };
        error?: { message?: string };
      } | null;
      if (res.ok && body?.data?.status === "sent" && body.data.message) {
        const message = body.data.message;
        setSentMessages((prev) => ({
          ...prev,
          [conversationId]: [...(prev[conversationId] ?? []), message],
        }));
        setReplyText("");
        setSendPhase({ kind: "idle" });
      } else if (res.ok && body?.data?.status === "queued") {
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
          message: apiErrorText(body?.error, locale, s.sendFailedFallback),
        });
      }
    } catch {
      setSendPhase({
        kind: "failed",
        message: s.serverUnreachable,
      });
    }
  };

  // The draft is built by the server draft route: it resolves the phone
  // from the conversation / chat server-side (this client has no full
  // number to send) and runs the same buildOrderDraft() logic there.
  const buildDraft = async () => {
    if (!selected || draftSubmitting) return;
    if (!selected.productRefId) {
      setDraftResult({
        ok: false,
        errors: [
          s.draftNoProduct,
        ],
      });
      return;
    }
    const conversationId = selected.id;
    setDraftSubmitting(true);
    try {
      const res = await fetch("/api/v1/admin/inbox/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId,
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
            ? details
            : [apiErrorText(body?.error, locale, s.serverUnreachable)];
        setDraftResult({ ok: false, errors });
      }
    } catch {
      setDraftResult({
        ok: false,
        errors: [s.serverUnreachable],
      });
    } finally {
      setDraftSubmitting(false);
    }
  };

  /* ---- O4 (wave 22): convert-to-order actions ---- */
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

  // Creates a REAL order (unlike the draft above). The phone is NOT
  // sent — the server resolves it from the conversation; if none is
  // usable the server answers 422 and its message is shown as-is.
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
      setConvResult({
        ok: false,
        message: s.serverUnreachable,
      });
    } finally {
      setConvSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {anyChannelLive ? (
          <div className="flex-1 rounded-xl border border-success-solid/30 bg-success-soft px-4 py-2.5 text-xs text-text-main">
            {s.liveBannerPrefix}<strong>{s.liveBannerStrong}</strong>{s.liveBannerSuffix}
            <Link href="/admin/settings/integrations" className="ml-2 font-semibold underline hover:text-brand-700 dark:hover:text-brand-300">
              {s.liveSettingsLink}
            </Link>
          </div>
        ) : (
          <div className="flex-1 rounded-xl border border-warning-solid/30 bg-warning-soft px-4 py-2.5 text-xs text-text-main">
            {s.demoBannerText}
            <Link href="/admin/settings/integrations" className="ml-2 font-semibold underline hover:text-brand-700 dark:hover:text-brand-300">
              {s.demoSettingsLink}
            </Link>
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void syncInbox()}
            disabled={syncing}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-semibold text-text-main shadow-2xs hover:bg-surface-2 transition"
          >
            <span>{syncing ? "🔄" : "⚡"}</span>
            <span>{syncing ? s.syncing : s.refresh}</span>
            {lastSyncTime && <span className="text-[10px] text-text-muted font-normal">({lastSyncTime})</span>}
          </button>
          <button
            type="button"
            onClick={() => setAutoSync((p) => !p)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition ${
              autoSync ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-border bg-card text-text-muted"
            }`}
          >
            <span className={`inline-block h-2 w-2 rounded-full ${autoSync ? "bg-emerald-500 animate-pulse" : "bg-neutral-400"}`} />
            <span>{autoSync ? s.autoSyncOn : s.autoSyncOff}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label={s.statTotalConversations} value={String(views.length)} delta={s.statDb} icon="💬" />
        <StatCard label={s.statUnread} value={String(totalUnread)} delta={s.statDb} icon="🔔" />
        <StatCard label={s.statChannels} value="3" delta={s.statChannelsDelta} icon="🔌" />
        <StatCard
          label={s.statConnection}
          value={anyChannelLive ? s.statPartialLive : s.statNone}
          delta={
            anyChannelLive
              ? (Object.keys(CHANNEL_LABEL) as InboxChannel[])
                  .map((ch) => `${CHANNEL_LABEL[ch]} ${channelLive[ch] ? "✓" : s.statDemo}`)
                  .join(" · ")
              : s.statTypeOnlyDemo
          }
          icon="🔌"
        />
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label={s.filterTablistLabel}>
        {channelFilters(s).map((f) => {
          const count =
            f.id === "ALL" ? views.length : views.filter((v) => v.channel === f.id).length;
          const active = channelFilter === f.id;
          return (
            <Button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={active}
              variant={active ? "primary" : "outline"}
              size="sm"
              onClick={() => setChannelFilter(f.id)}
            >
              {f.label} ({count})
            </Button>
          );
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
        <Card className={`h-fit ${mobileView === "thread" ? "hidden lg:block" : ""}`}>
          <h2 className="mb-3 font-display text-base font-semibold text-text-main">{s.conversationsHeading}</h2>
          {filteredViews.length === 0 ? (
            <EmptyState
              title={s.emptyConvTitle}
              description={s.emptyConvDesc}
            />
          ) : (
            <ul className="divide-y divide-border">
              {filteredViews.map((v) => {
                const msgs = threads[v.id] ?? [];
                const last = msgs[msgs.length - 1];
                const isActive = v.id === selectedId;
                return (
                  <li key={v.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(v.id);
                        setMobileView("thread");
                      }}
                      aria-current={isActive}
                      className={`w-full rounded-xl px-2 py-3 text-left ${isActive ? "bg-brand-soft" : "hover:bg-surface-2"}`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-medium">{v.customerDisplayName}</span>
                        {v.unreadCount > 0 ? (
                          <Badge tone="danger">{interpolate(s.unreadBadge, { n: v.unreadCount })}</Badge>
                        ) : null}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-text-muted">
                        <Badge tone={CHANNEL_TONE[v.channel]}>{CHANNEL_LABEL[v.channel]}</Badge>
                        <span>{statusLabel[v.status]}</span>
                        <span>{formatDisplayDateTime(v.lastMessageAt, locale, { variant: "compact" })}</span>
                      </span>
                      <span className="mt-1 block truncate text-sm text-text-muted">
                        {messagePreview(last, s)}
                      </span>
                      <span className="mt-1 block text-xs text-text-muted">
{s.phoneLabel} {v.phoneMasked ?? s.phoneNotFound} · {s.assignedLabel}{" "}
                        {v.assignedAgentId ?? s.assignedNone}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div className={`space-y-6 ${mobileView === "list" ? "hidden lg:block" : ""}`}>
          {/* Back to the conversation list — mobile/tablet only (lg+
              keeps master/detail side by side). */}
          <button
            type="button"
            onClick={() => setMobileView("list")}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-sm font-medium text-text-main shadow-xs transition hover:bg-surface-2 lg:hidden"
          >
            {s.backToList}
          </button>
          {selected && selectedView ? (
            <>
              <Card>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-base font-semibold text-text-main">{selected.customerDisplayName}</h2>
                    <Badge tone={CHANNEL_TONE[selected.channel]}>
                      {CHANNEL_LABEL[selected.channel]}
                    </Badge>
                    <span className="text-xs text-text-muted">
                      📞 {selectedView.phoneMasked ?? s.phoneMissing}
                    </span>
                  </div>

                  {/* Status & Assignment controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-lg border border-border bg-card p-0.5 text-xs">
                      {(["OPEN", "PENDING", "RESOLVED"] as ConversationStatus[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => void changeConversationStatus(st)}
                          disabled={statusUpdating || selected.status === st}
                          className={`rounded-md px-2.5 py-1 font-medium transition ${
                            selected.status === st
                              ? st === "RESOLVED"
                                ? "bg-emerald-600 text-white font-semibold shadow-xs"
                                : st === "PENDING"
                                  ? "bg-amber-600 text-white font-semibold shadow-xs"
                                  : "bg-brand-600 text-white font-semibold shadow-xs"
                              : "text-text-muted hover:text-text-main hover:bg-surface-2"
                          }`}
                        >
                          {statusLabel[st]}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5 text-xs text-text-muted">
                      <span>👤 {s.assignedLabel}</span>
                      <select
                        value={selected.assignedAgentId ?? ""}
                        onChange={(e) => void changeAssignee(e.target.value)}
                        disabled={statusUpdating}
                        className="rounded-lg border border-border bg-card px-2 py-1 text-xs outline-none focus:border-brand-500"
                      >
                        <option value="">{s.unassignedOption}</option>
                        {staffList.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="space-y-3">
                  {selectedMessages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex ${m.direction === "OUTBOUND" ? "justify-end" : "justify-start"}`}
                    >
                      <div
                        className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
                          m.direction === "OUTBOUND"
                            ? "bg-brand-600 text-white"
                            : "bg-surface-2 text-text-main"
                        }`}
                      >
                        <MessageBody message={m} s={s} />
                        <p
                          className={`mt-1 text-right text-[11px] ${
                            m.direction === "OUTBOUND" ? "text-white/70" : "text-text-muted"
                          }`}
                        >
                          {formatDisplayDateTime(m.sentAt, locale, { variant: "compact" })}
                        </p>
                      </div>
                    </div>
                  ))}
                  {selectedQueued.map((q, i) => (
                    <div key={`queued-${i}`} className="flex justify-end">
                      <div className="max-w-[80%] rounded-2xl border border-dashed border-warning-solid/50 bg-warning-soft px-3 py-2 text-sm text-text-main">
                        <p>{q.text}</p>
                        <p className="mt-1 text-right text-[11px]">
                          <Badge tone="warning">{s.queuedBadge}</Badge>{" "}
                          {formatDisplayDateTime(q.queuedAt, locale, { variant: "compact" })}
                        </p>
                      </div>
                    </div>
                  ))}
                  {selectedMessages.length === 0 && selectedQueued.length === 0 ? (
                    <p className="text-sm text-text-muted">{s.noMessages}</p>
                  ) : null}
                </div>

                <div className="mt-5 rounded-2xl border border-border/60 bg-surface-2/40 p-4">
                  {/* Quick Replies row */}
                  <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-text-muted">{s.quickReplyHeading}</span>
                    {QUICK_REPLIES.map((qr, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setReplyText((prev) => (prev ? `${prev} ${qr.text}` : qr.text))}
                        className="rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] font-medium text-text-main shadow-2xs hover:bg-brand-50 hover:text-brand-700 hover:border-brand-200 transition"
                      >
                        {s[qr.labelKey]}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setShowProductShare((prev) => !prev)}
                      className="ml-auto rounded-full border border-brand-300 bg-brand-50 px-2.5 py-0.5 text-[11px] font-semibold text-brand-700 hover:bg-brand-100 transition"
                    >
                      {s.recommendProduct}
                    </button>
                  </div>

                  {showProductShare && (
                    <div className="mb-3 rounded-xl border border-brand-200 bg-brand-soft/50 p-3 text-xs">
                      <p className="font-semibold text-brand-900 mb-2 dark:text-brand-200">{s.recommendCardTitle}</p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          type="text"
                          placeholder={s.recommendVariantPh}
                          value={prodVariantId}
                          onChange={(e) => setProdVariantId(e.target.value)}
                          className="h-8 rounded-lg border border-border bg-card px-2 text-xs"
                        />
                        <input
                          type="text"
                          placeholder={s.recommendNamePh}
                          value={prodTitle}
                          onChange={(e) => setProdTitle(e.target.value)}
                          className="h-8 rounded-lg border border-border bg-card px-2 text-xs"
                        />
                        <input
                          type="text"
                          placeholder={s.recommendUrlPh}
                          value={prodUrl}
                          onChange={(e) => setProdUrl(e.target.value)}
                          className="h-8 rounded-lg border border-border bg-card px-2 text-xs"
                        />
                      </div>
                      <div className="mt-2 flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowProductShare(false)}
                          className="px-2.5 py-1 text-xs text-text-muted hover:text-text-main"
                        >
                          {s.cancel}
                        </button>
                        <button
                          type="button"
                          onClick={() => void shareProductCard()}
                          disabled={!prodVariantId.trim() || !prodTitle.trim() || prodSharing}
                          className="rounded-lg bg-brand-600 px-3 py-1 font-semibold text-white shadow-xs hover:bg-brand-700 disabled:opacity-50"
                        >
                          {prodSharing ? s.sendingCard : s.sendCard}
                        </button>
                      </div>
                    </div>
                  )}

                  <label htmlFor="inbox-reply" className="mb-1 block text-xs font-medium text-text-muted">
                    {selectedLive
                      ? interpolate(s.replyLabelLive, { channel: CHANNEL_LABEL[selected.channel] })
                      : s.replyLabelDemo}
                  </label>
                  <textarea
                    id="inbox-reply"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    rows={3}
                    placeholder={s.replyPlaceholder}
                    className="w-full rounded-[10px] border border-border bg-card px-3 py-2 text-sm outline-none focus:border-brand-500"
                  />
                  {selectedLive ? (
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      <Button
                        type="button"
                        onClick={sendReply}
                        disabled={replyText.trim().length === 0 || sendPhase.kind === "sending"}
                      >
                        {sendPhase.kind === "sending" ? s.sending : s.send}
                      </Button>
                      {sendPhase.kind === "failed" ? (
                        <p role="alert" className="text-xs font-medium text-danger">
                          {interpolate(s.sendFailedText, { message: sendPhase.message })}</p>
                      ) : (
                        <p className="text-xs text-text-muted">
{interpolate(s.liveSendNote, { channel: CHANNEL_LABEL[selected.channel] })}</p>
                      )}
                    </div>
                  ) : (
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      <Button type="button" onClick={queueReply} disabled={replyText.trim().length === 0}>
                        {s.queueButton}
                      </Button>
                      <p className="text-xs text-text-muted">{s.queueNote}</p>
                    </div>
                  )}
                </div>
              </Card>

              {selected ? <BotDraftPanel conversationId={selected.id} /> : null}

              <Card>
                <h2 className="mb-1 font-display text-base font-semibold text-text-main">{s.draftHeading}</h2>
                <p className="mb-4 text-sm text-text-muted">
                  {s.draftDescA}<code>buildOrderDraft()</code>{s.draftDescB}<strong>{s.draftDescNotOrder}</strong>{s.draftDescC}
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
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
                    onChange={(e) => setDraftQty(Math.max(1, Number(e.target.value) || 1))}
                    helper={
                      selected.productRefId
                        ? interpolate(s.draftProductHelper, { id: selected.productRefId })
                        : s.draftNoProductHelper
                    }
                  />
                </div>
                <div className="mt-3">
                  <label htmlFor="draft-address" className="mb-1 block text-xs font-medium text-text-muted">
                    {s.draftAddressLabel}
                  </label>
                  <textarea
                    id="draft-address"
                    value={draftAddressText}
                    onChange={(e) => setDraftAddressText(e.target.value)}
                    rows={3}
                    className="w-full rounded-[10px] border border-border bg-card px-3 py-2 text-sm outline-none focus:border-brand-500"
                  />
                </div>
                <p className="mt-2 text-xs text-text-muted">
                  {s.detectedPhoneLabel}{" "}
                  <span className="font-mono tabular-nums">
                    {detectedPhoneMasked[selected.id] ??
                      selectedView.phoneMasked ??
                      s.detectedPhoneNone}
                  </span>
                </p>
                <div className="mt-3">
                  <Button
                    type="button"
                    variant="gradient"
                    onClick={buildDraft}
                    disabled={draftSubmitting}
                  >
                    {draftSubmitting ? s.draftBuilding : s.draftBuild}
                  </Button>
                </div>

                {draftResult ? (
                  draftResult.ok ? (
                    <div className="mt-4 rounded-2xl border border-success-solid/30 bg-success-soft p-4 text-sm text-text-main">
                      <p className="font-semibold">
{s.draftDoneTitle}
                      </p>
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
                          {draftResult.draft.address.upazila}, {draftResult.draft.address.district},{" "}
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
                          <Badge tone="warning">
                            {s.staffConfirmBadge}
                          </Badge>
                        </p>
                      ) : null}
                      <p className="mt-3">
                        <Link
                          href="/admin/orders"
                          className="inline-flex min-h-[44px] items-center rounded-md bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"
                        >
                          {s.manualOrderCta}
                        </Link>{" "}
                        <span className="text-xs">
                          {s.manualOrderNote}
                        </span>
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
              </Card>

              {/* ===== O4 (wave 22): convert-to-order panel — creates a
                  REAL order via POST /admin/inbox/conversations/[id]/
                  convert-to-order (shared manual-create service,
                  source "inbox"). Distinct from the draft above: this
                  persists. The phone is resolved server-side from the
                  conversation; no full number is held or sent here. */}
              <Card>
                <h2 className="mb-1 font-display text-base font-semibold text-text-main">{s.convHeading}</h2>
                <p className="mb-4 text-sm text-text-muted">
                  {s.convDescA}<strong>{s.convDescStrong}</strong>{s.convDescB}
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
                            prev.map((p, j) => (j === idx ? { ...p, variantId: e.target.value } : p)),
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
                              j === idx ? { ...p, quantity: Math.max(1, Number(e.target.value) || 1) } : p,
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
                            prev.map((p, j) => (j === idx ? { ...p, priceTaka: e.target.value } : p)),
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
                      setConvItems((prev) => [...prev, { variantId: "", quantity: 1, priceTaka: "" }])
                    }
                  >
                    {s.addItem}
                  </Button>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <Input
                    label={s.divisionLabel}
                    name="conv-division"
                    value={convDivision}
                    onChange={(e) => setConvDivision(e.target.value)}
                  />
                  <Input
                    label={s.districtLabel}
                    name="conv-district"
                    value={convDistrict}
                    onChange={(e) => setConvDistrict(e.target.value)}
                  />
                  <Input
                    label={s.upazilaLabel}
                    name="conv-upazila"
                    value={convUpazila}
                    onChange={(e) => setConvUpazila(e.target.value)}
                  />
                  <Input
                    label={s.fullAddressLabel}
                    name="conv-address-line"
                    value={convAddressLine}
                    onChange={(e) => setConvAddressLine(e.target.value)}
                  />
                  <div>
                    <label htmlFor="conv-payment" className="mb-1 block text-xs font-medium text-text-muted">
                      {s.paymentLabel}
                    </label>
                    <select
                      id="conv-payment"
                      value={convPayment}
                      onChange={(e) => setConvPayment(e.target.value as "cod" | "bkash" | "nagad")}
                      className="w-full rounded-[10px] border border-border bg-card px-3 py-2 text-sm outline-none focus:border-brand-500"
                    >
                      <option value="cod">{s.payCod}</option>
                      <option value="bkash">{s.payBkash}</option>
                      <option value="nagad">{s.payNagad}</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="conv-shipping" className="mb-1 block text-xs font-medium text-text-muted">
                      {s.shippingLabel}
                    </label>
                    <select
                      id="conv-shipping"
                      value={convShipping}
                      onChange={(e) =>
                        setConvShipping(e.target.value as "inside_dhaka" | "outside_dhaka" | "pickup")
                      }
                      className="w-full rounded-[10px] border border-border bg-card px-3 py-2 text-sm outline-none focus:border-brand-500"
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
                    onClick={convertOrder}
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
                          className="font-mono font-semibold text-brand-700 dark:text-brand-300 hover:underline"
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
              </Card>
            </>
          ) : (
            <EmptyState
              title={s.noSelectionTitle}
              description={s.noSelectionDesc}
            />
          )}
        </div>
      </div>
    </div>
  );
}
