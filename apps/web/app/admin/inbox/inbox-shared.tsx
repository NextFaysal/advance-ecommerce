"use client";

/**
 * Shared inbox UI pieces (W1–W7 integration): channel labels/tones
 * (incl. FACEBOOK_COMMENT), message rendering with attachments +
 * delivery ticks + kind badges, the 24h-window helper, and the small
 * API types the composer/management panels share. Contracts come from
 * src/inbox/*.ts headers + the route comments — nothing here invents
 * a field the backend does not send.
 */
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { apiErrorText } from "@/admin/api-error";
import type { Locale } from "@/i18n/locale";
import type { InboxStrings } from "./strings";
import type {
  ConversationStatus,
  DeliveryStatus,
  InboxChannel,
  InboxMessage,
} from "@/inbox/types";

export function channelLabel(channel: InboxChannel, s: InboxStrings): string {
  switch (channel) {
    case "MESSENGER":
      return "Messenger";
    case "WHATSAPP":
      return "WhatsApp";
    case "INSTAGRAM":
      return "Instagram";
    case "FACEBOOK_COMMENT":
      return s.channelFacebookComment;
  }
}

export const CHANNEL_TONE: Record<
  InboxChannel,
  "info" | "success" | "brand" | "warning"
> = {
  MESSENGER: "info",
  WHATSAPP: "success",
  INSTAGRAM: "brand",
  FACEBOOK_COMMENT: "warning",
};

export const ALL_CHANNELS: InboxChannel[] = [
  "MESSENGER",
  "WHATSAPP",
  "INSTAGRAM",
  "FACEBOOK_COMMENT",
];

export function statusLabels(
  s: InboxStrings,
): Record<ConversationStatus, string> {
  return {
    OPEN: s.statusOpen,
    PENDING: s.statusPending,
    RESOLVED: s.statusResolved,
  };
}

/** 44px touch target for every custom (non-Button) control. */
const focusRing =
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";
export const chipClass = `inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-text-main shadow-2xs transition duration-fast hover:bg-surface-2 disabled:opacity-50 ${focusRing}`;
export const smallButtonClass = `inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-text-main shadow-2xs transition duration-fast hover:bg-surface-2 disabled:opacity-50 ${focusRing}`;
export const inputClass =
  "min-h-[44px] w-full rounded-[10px] border border-border bg-card px-3 py-2 text-base text-text-main outline-none transition duration-fast placeholder:text-text-subtle focus:border-brand-500 focus:ring-[3px] focus:ring-ring/30 sm:text-sm";
export const labelClass = "mb-1 block text-xs font-medium text-text-muted";

/* ------------------------------------------------------------------ */
/* Avatar + channel identity (redesign 2026-12-11)                     */
/* Colour is spent ONLY on channel identity, unread and send state;    */
/* everything else stays on neutral admin tokens.                      */
/* ------------------------------------------------------------------ */

export const CHANNEL_DOT: Record<InboxChannel, string> = {
  MESSENGER: "bg-info-solid",
  WHATSAPP: "bg-success-solid",
  INSTAGRAM: "bg-brand-ink",
  FACEBOOK_COMMENT: "bg-warning-solid",
};

export function ChannelDot({ channel }: { channel: InboxChannel }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${CHANNEL_DOT[channel]}`}
    />
  );
}

/**
 * Customer avatar: profile photo when Meta gave one, otherwise an
 * initial monogram on a neutral surface (never a fake photo). The
 * channel dot rides the corner so channel identity survives even
 * when the row's text chips truncate.
 */
export function Avatar({
  name,
  avatarUrl,
  channel,
  size = "md",
}: {
  name: string;
  avatarUrl?: string | null;
  channel?: InboxChannel;
  size?: "md" | "lg";
}) {
  const box = size === "lg" ? "h-12 w-12 text-base" : "h-10 w-10 text-sm";
  return (
    <span className="relative shrink-0">
      {avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={avatarUrl}
          alt=""
          className={`${box} rounded-full object-cover ring-1 ring-border`}
          loading="lazy"
        />
      ) : (
        <span
          aria-hidden="true"
          className={`flex ${box} items-center justify-center rounded-full bg-surface-2 font-semibold text-text-muted ring-1 ring-border`}
        >
          {(name || "?").trim().slice(0, 1)}
        </span>
      )}
      {channel ? (
        <span
          aria-hidden="true"
          className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-card ${CHANNEL_DOT[channel]}`}
        />
      ) : null}
    </span>
  );
}

/** Skeleton bars for panel loading states (shimmer token, reduced-motion safe). */
export function SkeletonRows({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="space-y-2.5">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="h-11 animate-pulse rounded-xl bg-surface-2"
          style={{ opacity: 1 - i * 0.22 }}
        />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* API row shapes (route contracts)                                    */
/* ------------------------------------------------------------------ */

export interface QuickReplyView {
  id: string;
  titleBn: string;
  titleEn: string;
  bodyBn: string;
  bodyEn: string;
  resolvedBodyBn: string;
  resolvedBodyEn: string;
  sortOrder: number;
  isActive: boolean;
}

export interface WaTemplateView {
  id: string;
  name: string;
  language: string;
  category: string;
  bodyText: string;
  variableCount: number;
  status: string;
  metaId: string | null;
}

export interface AutoReplyRuleView {
  id: string;
  kind: "WELCOME" | "AWAY" | "KEYWORD";
  keywords: string[];
  replyBn: string;
  replyEn: string;
  channels: string[];
  startHour: number | null;
  endHour: number | null;
  cooldownHours: number;
  isActive: boolean;
}

export interface CatalogItem {
  variantId: string;
  productTitle: string;
  variantTitle: string | null;
  pricePoisha: number;
  imageUrl: string | null;
  sku: string;
}

export interface ChannelHealthEntry {
  channel: InboxChannel;
  configured: boolean;
  ok: boolean;
  detail: { bn: string; en: string };
  checkedAt: string;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  errorMessage: string | null;
}

/** fetch + envelope unwrap; error text via the shared bilingual helper. */
export async function inboxApi<T>(
  url: string,
  locale: Locale,
  fallback: string,
  init?: RequestInit,
): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    const body: unknown = await res.json().catch(() => null);
    const envelope = body as {
      data?: T;
      meta?: Record<string, unknown>;
      error?: { message?: string };
    } | null;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: null,
        errorMessage: apiErrorText(envelope?.error, locale, fallback),
      };
    }
    return {
      ok: true,
      status: res.status,
      data: (envelope?.data ?? null) as T | null,
      errorMessage: null,
    };
  } catch {
    return { ok: false, status: 0, data: null, errorMessage: fallback };
  }
}

/** Like inboxApi but also returns meta (list pagination / settings). */
export async function inboxApiMeta<T>(
  url: string,
  locale: Locale,
  fallback: string,
  init?: RequestInit,
): Promise<ApiResult<T> & { meta: Record<string, unknown> | null }> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    const body: unknown = await res.json().catch(() => null);
    const envelope = body as {
      data?: T;
      meta?: Record<string, unknown>;
      error?: { message?: string };
    } | null;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: null,
        meta: null,
        errorMessage: apiErrorText(envelope?.error, locale, fallback),
      };
    }
    return {
      ok: true,
      status: res.status,
      data: (envelope?.data ?? null) as T | null,
      meta: envelope?.meta ?? null,
      errorMessage: null,
    };
  } catch {
    return { ok: false, status: 0, data: null, meta: null, errorMessage: fallback };
  }
}

/* ------------------------------------------------------------------ */
/* 24h window (mirrors src/inbox/templates.ts isWithin24h)             */
/* ------------------------------------------------------------------ */

export interface WindowState {
  state: "open" | "closed" | "unknown";
  expiresAt: string | null;
}

export function windowState(lastInboundAt: string | null | undefined): WindowState {
  if (!lastInboundAt) return { state: "unknown", expiresAt: null };
  const at = Date.parse(lastInboundAt);
  if (Number.isNaN(at)) return { state: "unknown", expiresAt: null };
  const expires = at + 24 * 60 * 60 * 1000;
  return {
    state: Date.now() < expires ? "open" : "closed",
    expiresAt: new Date(expires).toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Message meta helpers                                                */
/* ------------------------------------------------------------------ */

export function metaString(
  m: InboxMessage,
  key: string,
): string | null {
  const v = m.metaJson?.[key];
  return typeof v === "string" && v ? v : null;
}

export function metaBool(m: InboxMessage, key: string): boolean {
  return m.metaJson?.[key] === true;
}

/** Comment permalink from metaJson (W3 stores {postId,parentId,permalink}). */
export function commentPermalink(m: InboxMessage): string | null {
  const link = metaString(m, "permalink");
  return link && /^https?:\/\//.test(link) ? link : null;
}

export function messagePreview(
  m: InboxMessage | null | undefined,
  s: InboxStrings,
): string {
  if (!m) return "—";
  if (m.text) return m.text;
  if (m.attachmentUrl || m.attachmentType) return s.previewAttachment;
  switch (m.kind) {
    case "PRODUCT_CARD":
      return s.previewProductCard;
    case "IMAGE":
      return s.previewImage;
    case "ORDER_CARD":
      return s.previewOrderCard;
    case "COMMENT":
      return s.previewComment;
    case "TEMPLATE":
      return s.previewTemplate;
    case "PAYMENT_LINK":
      return s.previewPaymentLink;
    case "AUTO_REPLY":
      return s.previewAutoReply;
    default:
      return s.previewSystem;
  }
}

/* ------------------------------------------------------------------ */
/* Delivery ticks + kind badges                                        */
/* ------------------------------------------------------------------ */

export function DeliveryTicks({
  status,
  s,
  onDark,
}: {
  status: DeliveryStatus | null | undefined;
  s: InboxStrings;
  onDark?: boolean;
}) {
  if (!status) return null;
  if (status === "FAILED") {
    // FAILED must LOOK failed — danger badge, never a quiet tick.
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-danger px-2 py-0.5 text-[11px] font-bold text-white">
        ✕ {s.deliveryFailed}
      </span>
    );
  }
  const label =
    status === "READ"
      ? s.deliveryRead
      : status === "DELIVERED"
        ? s.deliveryDelivered
        : status === "QUEUED"
          ? s.deliveryQueued
          : s.deliverySent;
  const ticks =
    status === "READ" || status === "DELIVERED"
      ? "✓✓"
      : status === "QUEUED"
        ? "◷"
        : "✓";
  return (
    <span
      className={`inline-flex items-center gap-1 text-[11px] ${
        status === "READ"
          ? onDark
            ? "font-semibold text-sky-200"
            : "font-semibold text-sky-600 dark:text-sky-400"
          : onDark
            ? "text-white/70"
            : "text-text-muted"
      }`}
      title={label}
      aria-label={label}
    >
      <span aria-hidden="true">{ticks}</span>
      <span>{label}</span>
    </span>
  );
}

export function KindBadge({
  message,
  s,
}: {
  message: InboxMessage;
  s: InboxStrings;
}) {
  const moderation = metaString(message, "moderation");
  const badges: { label: string; tone: "brand" | "info" | "success" | "warning" | "danger" | "neutral" }[] =
    [];
  switch (message.kind) {
    case "COMMENT":
      badges.push({ label: s.kindComment, tone: "warning" });
      break;
    case "TEMPLATE":
      badges.push({
        label: metaString(message, "templateName")
          ? `${s.kindTemplate}: ${metaString(message, "templateName")}`
          : s.kindTemplate,
        tone: "info",
      });
      break;
    case "PAYMENT_LINK":
      badges.push({ label: s.kindPaymentLink, tone: "success" });
      break;
    case "AUTO_REPLY":
      badges.push({ label: s.kindAutoReply, tone: "brand" });
      break;
    case "PRODUCT_CARD":
      badges.push({ label: s.kindProductCard, tone: "neutral" });
      break;
    case "IMAGE":
      badges.push({ label: s.kindImage, tone: "neutral" });
      break;
    case "ORDER_CARD":
      badges.push({ label: s.kindOrderCard, tone: "neutral" });
      break;
    default:
      break;
  }
  if (metaBool(message, "privateReply")) {
    badges.push({ label: s.commentPrivateReplyBadge, tone: "info" });
  }
  if (message.kind === "COMMENT" && message.direction === "OUTBOUND") {
    badges.push({ label: s.commentPublicReplyBadge, tone: "success" });
  }
  if (moderation === "hidden") badges.push({ label: s.commentHiddenBadge, tone: "danger" });
  if (moderation === "deleted") badges.push({ label: s.commentDeletedBadge, tone: "danger" });
  if (metaBool(message, "edited")) badges.push({ label: s.commentEditedBadge, tone: "neutral" });
  if (metaBool(message, "removed")) badges.push({ label: s.commentRemovedBadge, tone: "danger" });
  if (badges.length === 0) return null;
  return (
    <span className="mb-1 flex flex-wrap gap-1">
      {badges.map((b) => (
        <Badge key={b.label} tone={b.tone}>
          {b.label}
        </Badge>
      ))}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Attachment + body rendering                                         */
/* ------------------------------------------------------------------ */

function AttachmentView({
  message,
  s,
}: {
  message: InboxMessage;
  s: InboxStrings;
}) {
  // Mirrored private media needs media.view; metaJson keeps the
  // short-lived provider URL as fallback for staff without it (W6).
  const attachmentMeta = message.metaJson?.attachment as
    | { providerUrl?: unknown }
    | undefined;
  const providerUrl =
    typeof attachmentMeta?.providerUrl === "string" ? attachmentMeta.providerUrl : null;
  const [useProvider, setUseProvider] = useState(false);
  const url =
    useProvider && providerUrl ? providerUrl : (message.attachmentUrl ?? providerUrl);
  const type = (message.attachmentType ?? "").toLowerCase();
  if (!url && !type) return null;
  if (!url) {
    return <p className="mt-1 text-xs italic opacity-80">{s.attachmentUnavailable}</p>;
  }
  const isImage =
    type.startsWith("image") || type === "sticker" || message.kind === "IMAGE";
  if (isImage) {
    return (
      <a href={url} target="_blank" rel="noreferrer" className="mt-1 block">
        {/* Plain img: provider/private URLs are not next/image domains. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt={s.attachmentImageAlt}
          className="max-h-56 w-auto max-w-full rounded-xl object-cover"
          loading="lazy"
          onError={() => {
            if (providerUrl && !useProvider) setUseProvider(true);
          }}
        />
        <span className="mt-0.5 block text-[11px] underline">{s.attachmentOpen}</span>
      </a>
    );
  }
  const label = type.startsWith("audio")
    ? s.attachmentAudio
    : type.startsWith("video")
      ? s.attachmentVideo
      : s.attachmentFile;
  return (
    <span className="mt-1 block">
      {type.startsWith("audio") ? (
        <audio controls src={url} className="max-w-full" preload="none" />
      ) : null}
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex min-h-[44px] items-center gap-1 text-xs font-medium underline"
      >
        {label} · {s.attachmentOpen}
      </a>
    </span>
  );
}

export function MessageBody({
  message,
  s,
}: {
  message: InboxMessage;
  s: InboxStrings;
}) {
  const permalink = commentPermalink(message);
  return (
    <div className="min-w-0 break-words">
      <KindBadge message={message} s={s} />
      {message.kind === "SYSTEM" ? (
        <p className="italic">{message.text ?? s.previewSystem}</p>
      ) : message.text ? (
        <p className="whitespace-pre-wrap">{message.text}</p>
      ) : null}
      {(message.kind === "PRODUCT_CARD" || message.kind === "ORDER_CARD") &&
      message.refId ? (
        <p className="mt-1.5 inline-block max-w-full truncate rounded-lg bg-black/10 px-2 py-1 font-mono text-[11px] dark:bg-white/10">
          {message.refId}
        </p>
      ) : null}
      <AttachmentView message={message} s={s} />
      {permalink ? (
        <a
          href={permalink}
          target="_blank"
          rel="noreferrer"
          className="mt-1 inline-flex min-h-[44px] items-center text-xs font-medium underline"
        >
          {s.commentPermalink}
        </a>
      ) : null}
    </div>
  );
}
