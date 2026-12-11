/**
 * Inbox media / profile / product-card backend — W6 of the inbox
 * F-commerce programme (audit: image sending + rich product cards
 * were missing, and the old product-card route persisted a card
 * BEFORE dispatch and swallowed provider failures with
 * `.catch(() => {})`, so staff saw a "sent" card the customer never
 * received — audit High).
 *
 * Pieces (all behind module.f_commerce; routes own RBAC):
 *
 * 1. INBOUND MEDIA — extractInboundAttachments() (pure) pulls the
 *    media descriptors out of a raw Meta webhook payload;
 *    persistInboundMedia() stores attachmentUrl/attachmentType (+
 *    metaJson.attachment) on the already-ingested InboxMessage row,
 *    matched by (channel, externalMessageId). Messenger/Instagram
 *    attachments carry a signed CDN URL in the payload. WhatsApp
 *    carries only a media id: the download URL is fetched from
 *    Graph GET /{media-id} with the WhatsApp token when configured;
 *    without a token (or on provider error) the row keeps an honest
 *    unresolved placeholder (attachmentType + metaJson mediaId,
 *    attachmentUrl NULL) that a later re-run can still resolve.
 *
 *    MIRRORING: provider URLs EXPIRE (WhatsApp media URLs live
 *    ~5 minutes; Messenger/IG CDN URLs are signed and die in days),
 *    so for image/sticker attachments persistInboundMedia tries to
 *    mirror the bytes into the media library as a PRIVATE asset
 *    (private/ prefix, confirmMediaAsset visibility:"private",
 *    folder "inbox") and stores that authenticated app URL
 *    (/api/v1/media/private/<id>) as attachmentUrl. It deliberately
 *    does NOT use src/media/import-url.ts importMediaFromUrl():
 *    that registers a PUBLIC asset, and a customer's chat photo
 *    must never become a public bucket object. (Its SSRF-guarded
 *    fetchExternalImage() IS reused for Messenger/IG downloads;
 *    WhatsApp downloads need the Bearer token the import fetcher
 *    cannot send, so those bytes are fetched here, capped, from
 *    the Graph-returned URL only.) Mirroring is best-effort: no
 *    storage configured, unsupported mime (e.g. GIF stickers),
 *    oversize or any failure keeps the provider URL and records
 *    metaJson.attachment.mirrorReason — the expiry risk is then
 *    real and documented in metaJson.providerUrlExpires=true.
 *    Video/audio/file attachments are NOT mirrored (size + the
 *    library's image-first pipeline); they keep the provider URL
 *    with the same expiry flag. NOTE: rendering a mirrored private
 *    URL needs the media.view permission (private-media route);
 *    metaJson.attachment.providerUrl keeps the short-lived
 *    provider URL as a fallback for staff without it.
 *
 * 2. SEND IMAGE — sendStaffImage(): Graph attachment image
 *    (Messenger/IG), WhatsApp image-by-link with caption. The
 *    Messenger/IG Send API has no image caption, so a caption goes
 *    as a follow-up text message; if THAT fails the image row is
 *    still persisted (it WAS delivered) with
 *    metaJson.image.captionDelivered=false and a warning in the
 *    outcome — never a fake "caption sent".
 *
 * 3. PRODUCT CARD — sendProductCard(variantId) resolves title /
 *    variant / price / image / URL from the catalog SERVER-side
 *    (the route accepts {variantId} ONLY — client-supplied titles
 *    and URLs are gone). Messenger/IG get a generic-template card
 *    (image, title, price subtitle, web_url button); WhatsApp gets
 *    image + caption (text when the variant has no image).
 *    Exactly ONE InboxMessage row (kind=PRODUCT_CARD) is persisted,
 *    only AFTER provider success, carrying the platform message id.
 *
 * 4. CATALOG SEARCH — searchCatalogVariants() for the picker:
 *    active variants of ACTIVE products only.
 *
 * 5. PROFILE + LINK — fetchSenderProfile() (Graph name/profile_pic
 *    for Messenger/IG; WhatsApp has no profile API — the name
 *    already arrives in webhook contacts), refreshConversation
 *    Profile() applies it without clobbering a real stored name,
 *    and linkCustomerToConversation() links by customerId or by
 *    phone matched on the normalized BD number (masked in every
 *    outward shape).
 *
 * Honesty contract (same as src/inbox/send.ts): flag OFF ->
 * MetaSendError FEATURE_LOCKED before anything; channel not
 * configured -> { status: "queued" } with NO fetch and NO
 * persistence (nothing is recorded as sent); provider rejection ->
 * MetaSendError with Meta's own message and NOTHING persisted.
 * Tokens ride only the Authorization header and never appear in
 * outcomes, errors or metaJson.
 *
 * Settings reader, fetch, persistence and the mirror step are
 * injectable so everything is unit-testable with zero network and
 * zero DB (media-profile.test.ts). Prisma/settings/media imports
 * are lazy or side-effect-free, matching templates.ts/send.ts.
 */
import { prisma } from "@advance-ecommerce/db";
import { maskPhone, normalizeBdPhone } from "../checkout/phone";
import { getSetting } from "../lib/settings";
import { demoInboxFlags, isInboxEnabled } from "./flags";
import type { MetaSettingsReader } from "./meta-channels";
import {
  META_GRAPH_BASE,
  MetaSendError,
  resolveMetaChannel,
  sendMetaTextMessage,
  type ResolvedMetaChannel,
} from "./send";
import type { InboxChannel } from "./types";

export type { MetaSettingsReader };

const defaultReader: MetaSettingsReader = { getSetting };

type FetchLike = typeof fetch;

/** The conversation fields the send/profile paths actually need. */
export interface MediaConversationRef {
  id: string;
  channel: InboxChannel;
  externalThreadId: string;
}

export class MediaProfileError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "MediaProfileError";
    this.code = code;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function strOrNull(value: unknown): string | null {
  const s = str(value).trim();
  return s ? s : null;
}

/* ------------------------------------------------------------------ */
/* 1. Inbound attachment extraction (pure)                             */
/* ------------------------------------------------------------------ */

export type InboundAttachmentType = "image" | "video" | "audio" | "file" | "sticker";

/** Provider type string -> canonical attachmentType. Anything not
 *  listed (share / fallback / template / location / reaction …) is
 *  not media and extracts nothing. */
const ATTACHMENT_TYPE_MAP: Record<string, InboundAttachmentType> = {
  image: "image",
  video: "video",
  audio: "audio",
  voice: "audio",
  file: "file",
  document: "file",
  sticker: "sticker",
};

export interface InboundAttachment {
  channel: InboxChannel;
  /** Platform message id — the join key to the ingested row. */
  externalMessageId: string;
  /** Sender scoped id (PSID / IGSID / wa_id). */
  externalThreadId: string;
  type: InboundAttachmentType;
  /** Signed provider URL when the payload carries one
   *  (Messenger/IG). Null for WhatsApp until Graph resolves the
   *  media id. EXPIRES — see the mirroring note in the header. */
  url: string | null;
  /** WhatsApp media id (Graph GET /{id} -> download URL). */
  mediaId: string | null;
  mimeType: string | null;
  filename: string | null;
  caption: string | null;
  /** WhatsApp sha256 of the media bytes, when reported. */
  sha256: string | null;
}

/**
 * Raw Meta webhook payload -> the media attachments it carries.
 * Pure; mirrors normalizeMetaWebhookPayload's family rules
 * (object=page|instagram|whatsapp_business_account), skips echoes
 * and events without a message id (nothing to attach to).
 */
export function extractInboundAttachments(payload: unknown): InboundAttachment[] {
  const root = asRecord(payload);
  if (!root) return [];
  const object = str(root.object);
  const out: InboundAttachment[] = [];

  if (object === "whatsapp_business_account") {
    for (const entry of asArray(root.entry)) {
      for (const change of asArray(asRecord(entry)?.changes)) {
        const value = asRecord(asRecord(change)?.value);
        for (const msgRaw of asArray(value?.messages)) {
          const msg = asRecord(msgRaw);
          if (!msg) continue;
          const from = str(msg.from);
          const id = str(msg.id);
          const rawType = str(msg.type);
          const type = ATTACHMENT_TYPE_MAP[rawType];
          if (!from || !id || !type) continue;
          const media = asRecord(msg[rawType]);
          const mediaId = strOrNull(media?.id);
          if (!mediaId) continue;
          out.push({
            channel: "WHATSAPP",
            externalMessageId: id,
            externalThreadId: from,
            type,
            url: null,
            mediaId,
            mimeType: strOrNull(media?.mime_type),
            filename: strOrNull(media?.filename),
            caption: strOrNull(media?.caption),
            sha256: strOrNull(media?.sha256),
          });
        }
      }
    }
    return out;
  }

  if (object === "page" || object === "instagram") {
    const channel: InboxChannel = object === "page" ? "MESSENGER" : "INSTAGRAM";
    for (const entry of asArray(root.entry)) {
      for (const eventRaw of asArray(asRecord(entry)?.messaging)) {
        const event = asRecord(eventRaw);
        if (!event) continue;
        const senderId = str(asRecord(event.sender)?.id);
        const message = asRecord(event.message);
        if (!senderId || !message || message.is_echo === true) continue;
        const mid = str(message.mid);
        if (!mid) continue;
        for (const attRaw of asArray(message.attachments)) {
          const att = asRecord(attRaw);
          const type = ATTACHMENT_TYPE_MAP[str(att?.type)];
          if (!type) continue;
          const attPayload = asRecord(att?.payload);
          const url = strOrNull(attPayload?.url);
          if (!url) continue;
          out.push({
            channel,
            externalMessageId: mid,
            externalThreadId: senderId,
            type,
            url,
            mediaId: null,
            mimeType: null,
            filename: null,
            caption: null,
            sha256: null,
          });
        }
      }
    }
    return out;
  }

  return [];
}

/* ------------------------------------------------------------------ */
/* 1b. Persist inbound media onto the ingested message row             */
/* ------------------------------------------------------------------ */

export interface InboundMediaMessageRow {
  id: string;
  kind: string;
  attachmentUrl: string | null;
  attachmentType: string | null;
  metaJson: Record<string, unknown> | null;
}

export interface InboundMediaStore {
  findMessage(
    channel: InboxChannel,
    externalMessageId: string,
  ): Promise<InboundMediaMessageRow | null>;
  updateMessage(
    id: string,
    patch: {
      attachmentUrl: string | null;
      attachmentType: string;
      kind?: string;
      metaJson: Record<string, unknown>;
    },
  ): Promise<void>;
}

const defaultInboundMediaStore: InboundMediaStore = {
  async findMessage(channel, externalMessageId) {
    const row = await prisma.inboxMessage.findUnique({
      where: { channel_externalMessageId: { channel, externalMessageId } },
      select: { id: true, kind: true, attachmentUrl: true, attachmentType: true, metaJson: true },
    });
    if (!row) return null;
    return {
      ...row,
      metaJson: asRecord(row.metaJson),
    };
  },
  async updateMessage(id, patch) {
    await prisma.inboxMessage.update({
      where: { id },
      data: {
        attachmentUrl: patch.attachmentUrl,
        attachmentType: patch.attachmentType,
        ...(patch.kind ? { kind: patch.kind } : {}),
        metaJson: patch.metaJson as never,
      },
    });
  },
};

export type MirrorResult =
  | { url: string; assetId?: string }
  | { url: null; reason: string };

export type MirrorFn = (input: {
  attachment: InboundAttachment;
  providerUrl: string;
  /** WhatsApp download needs the Bearer token; Messenger/IG signed
   *  URLs do not. Server-side only — never log or persist it. */
  whatsappAccessToken?: string;
  fetchImpl?: FetchLike;
}) => Promise<MirrorResult>;

export interface PersistInboundMediaDeps {
  reader?: MetaSettingsReader;
  fetchImpl?: FetchLike;
  store?: InboundMediaStore;
  /** true/undefined = attempt the private-media mirror for
   *  image/sticker; false = keep provider URLs; a function
   *  replaces the mirror step (tests). */
  mirror?: boolean | MirrorFn;
}

export interface PersistInboundMediaItemResult {
  channel: InboxChannel;
  externalMessageId: string;
  type: InboundAttachmentType;
  status:
    | "stored" // attachmentUrl written (mirrored or provider)
    | "unresolved" // placeholder written, no URL yet (retryable)
    | "skipped_duplicate" // row already had an attachmentUrl
    | "skipped_no_message"; // ingest has not created the row
  /** True when attachmentUrl is a mirrored private-media URL. */
  mirrored: boolean;
  hasUrl: boolean;
}

export interface PersistInboundMediaSummary {
  received: number;
  stored: number;
  unresolved: number;
  skipped: number;
  results: PersistInboundMediaItemResult[];
}

const MIRROR_MAX_BYTES = 15 * 1024 * 1024;
const MIRROR_MIME_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/avif": ".avif",
};

/**
 * Default mirror: download the image bytes and register a PRIVATE
 * MediaAsset (folder "inbox"). Best-effort — every failure returns
 * { url: null, reason } and the caller keeps the provider URL.
 * Storage is checked BEFORE any download so an unconfigured
 * install pays no fetch latency in the webhook path.
 */
async function mirrorToPrivateMedia(input: {
  attachment: InboundAttachment;
  providerUrl: string;
  whatsappAccessToken?: string;
  fetchImpl?: FetchLike;
}): Promise<MirrorResult> {
  const { attachment, providerUrl } = input;
  try {
    const mediaServer = await import("../catalog/media-server");
    const config = await mediaServer.resolveStorageConfig();
    if (config === null) return { url: null, reason: "storage_not_configured" };

    let bytes: Uint8Array;
    let contentType: string;
    if (attachment.channel === "WHATSAPP") {
      // The Graph-returned media URL only serves bytes to a request
      // carrying the WhatsApp token. https-only, size-capped.
      if (!providerUrl.startsWith("https://")) {
        return { url: null, reason: "provider_url_not_https" };
      }
      const fetchImpl = input.fetchImpl ?? fetch;
      const res = await fetchImpl(providerUrl, {
        headers: { Authorization: `Bearer ${input.whatsappAccessToken ?? ""}` },
      });
      if (!res.ok) return { url: null, reason: `download_http_${res.status}` };
      contentType = (res.headers.get("content-type") ?? "")
        .split(";")[0]!
        .trim()
        .toLowerCase();
      if (!MIRROR_MIME_EXT[contentType]) {
        return { url: null, reason: `unsupported_mime_${contentType || "unknown"}` };
      }
      const buffer = new Uint8Array(await res.arrayBuffer());
      if (buffer.byteLength === 0 || buffer.byteLength > MIRROR_MAX_BYTES) {
        return { url: null, reason: "download_size_out_of_range" };
      }
      bytes = buffer;
    } else {
      // Messenger/IG signed CDN URL: reuse the media library's
      // SSRF-guarded fetcher (public-host check per redirect hop,
      // image mime allowlist, 25 MB cap).
      const { fetchExternalImage } = await import("../media/import-url");
      const fetched = await fetchExternalImage(providerUrl);
      bytes = fetched.bytes;
      contentType = fetched.contentType;
    }

    const filename = `inbox-${attachment.channel.toLowerCase()}-${Date.now()}${
      MIRROR_MIME_EXT[contentType] ?? ".img"
    }`;
    const key = mediaServer.buildPrivateMediaKey("inbox", filename);
    const put = await mediaServer.putStorageObject(config, key, contentType, bytes);
    if (!put.ok) return { url: null, reason: "storage_put_failed" };
    const { confirmMediaAsset } = await import("../media/service");
    const asset = await confirmMediaAsset({
      storageKey: key,
      url: mediaServer.mediaPublicUrl(config, key),
      filename,
      mimeType: contentType,
      sizeBytes: bytes.byteLength,
      folder: "inbox",
      altText: attachment.caption,
      visibility: "private",
    });
    // asset.url is the authenticated app route for private assets.
    return { url: asset.url, assetId: asset.id };
  } catch {
    // Deliberately no error detail: download errors can embed the
    // signed provider URL, which must not reach logs/metaJson.
    return { url: null, reason: "mirror_failed" };
  }
}

/** WhatsApp media id -> short-lived download URL via Graph.
 *  Returns null (honest unresolved) on any failure. */
async function resolveWhatsappMediaUrl(
  mediaId: string,
  resolved: ResolvedMetaChannel,
  fetchImpl?: FetchLike,
): Promise<{ url: string; mimeType: string | null } | null> {
  if (!resolved.configured || !resolved.whatsappAccessToken) return null;
  try {
    const res = await (fetchImpl ?? fetch)(
      `${META_GRAPH_BASE}/${encodeURIComponent(mediaId)}`,
      { headers: { Authorization: `Bearer ${resolved.whatsappAccessToken}` } },
    );
    if (!res.ok) return null;
    const body = asRecord(await res.json().catch(() => null));
    const url = strOrNull(body?.url);
    if (!url) return null;
    return { url, mimeType: strOrNull(body?.mime_type) };
  } catch {
    return null;
  }
}

/**
 * Store the payload's attachments on their ingested message rows.
 * Coordinator wiring: call AFTER ingest (message rows must exist),
 * with the same raw payload; safe to re-run — rows that already
 * carry an attachmentUrl are skipped, unresolved WhatsApp rows
 * retry resolution. Never throws per attachment: one bad media
 * item must not fail the webhook ack for the rest. The summary
 * carries NO URLs (signed provider URLs stay out of logs).
 *
 * One row = one attachmentUrl column: a multi-attachment message
 * stores the FIRST attachment in the columns and every attachment
 * descriptor in metaJson.attachments.
 */
export async function persistInboundMedia(
  payload: unknown,
  deps: PersistInboundMediaDeps = {},
): Promise<PersistInboundMediaSummary> {
  const attachments = extractInboundAttachments(payload);
  const store = deps.store ?? defaultInboundMediaStore;
  const reader = deps.reader ?? defaultReader;
  const mirrorFn: MirrorFn | null =
    deps.mirror === false
      ? null
      : typeof deps.mirror === "function"
        ? deps.mirror
        : mirrorToPrivateMedia;

  // Group by message: first attachment owns the columns.
  const byMessage = new Map<string, InboundAttachment[]>();
  for (const att of attachments) {
    const key = `${att.channel}:${att.externalMessageId}`;
    const group = byMessage.get(key);
    if (group) group.push(att);
    else byMessage.set(key, [att]);
  }

  const results: PersistInboundMediaItemResult[] = [];
  let whatsappResolved: ResolvedMetaChannel | null = null;

  for (const group of byMessage.values()) {
    const first = group[0]!;
    const base: PersistInboundMediaItemResult = {
      channel: first.channel,
      externalMessageId: first.externalMessageId,
      type: first.type,
      status: "skipped_no_message",
      mirrored: false,
      hasUrl: false,
    };
    try {
      const row = await store.findMessage(first.channel, first.externalMessageId);
      if (!row) {
        results.push(base);
        continue;
      }
      if (row.attachmentUrl) {
        results.push({ ...base, status: "skipped_duplicate", hasUrl: true });
        continue;
      }

      // Resolve the provider URL (WhatsApp needs the Graph hop).
      let providerUrl = first.url;
      let mimeType = first.mimeType;
      let unresolvedReason: string | null = null;
      if (!providerUrl && first.mediaId) {
        whatsappResolved ??= await resolveMetaChannel("WHATSAPP", reader);
        if (!whatsappResolved.configured) {
          unresolvedReason = "channel_not_configured";
        } else {
          const resolvedMedia = await resolveWhatsappMediaUrl(
            first.mediaId,
            whatsappResolved,
            deps.fetchImpl,
          );
          if (resolvedMedia) {
            providerUrl = resolvedMedia.url;
            mimeType = mimeType ?? resolvedMedia.mimeType;
          } else {
            unresolvedReason = "media_url_fetch_failed";
          }
        }
      }

      // Mirror images/stickers into private media when possible.
      let attachmentUrl: string | null = providerUrl;
      let mirrored = false;
      let mediaAssetId: string | null = null;
      let mirrorReason: string | null = null;
      if (providerUrl && (first.type === "image" || first.type === "sticker")) {
        if (mirrorFn) {
          const mirror = await mirrorFn({
            attachment: first,
            providerUrl,
            whatsappAccessToken: whatsappResolved?.whatsappAccessToken,
            fetchImpl: deps.fetchImpl,
          });
          if (mirror.url === null) {
            mirrorReason = mirror.reason;
          } else {
            attachmentUrl = mirror.url;
            mirrored = true;
            mediaAssetId = mirror.assetId ?? null;
          }
        } else {
          mirrorReason = "mirror_disabled";
        }
      } else if (providerUrl) {
        mirrorReason = "unsupported_type";
      }

      const attachmentMeta: Record<string, unknown> = {
        type: first.type,
        mediaId: first.mediaId,
        mimeType,
        filename: first.filename,
        caption: first.caption,
        sha256: first.sha256,
        source: mirrored ? "media_library_private" : providerUrl ? "provider" : "unresolved",
        // Provider URLs expire; a mirrored private URL does not.
        providerUrlExpires: !mirrored,
        ...(mirrored && providerUrl ? { providerUrl } : {}),
        ...(mediaAssetId ? { mediaAssetId } : {}),
        ...(mirrorReason ? { mirrorReason } : {}),
        ...(unresolvedReason ? { unresolvedReason } : {}),
      };
      const metaJson: Record<string, unknown> = {
        ...(row.metaJson ?? {}),
        attachment: attachmentMeta,
        attachments: group.map((att) => ({
          type: att.type,
          mediaId: att.mediaId,
          mimeType: att.mimeType,
          filename: att.filename,
          caption: att.caption,
          // Only the first attachment's URL is resolved/stored in
          // the columns; later ones keep their payload URL (if
          // any) here, still expiry-flagged by the parent meta.
          url: att === first ? attachmentUrl : att.url,
        })),
      };
      await store.updateMessage(row.id, {
        attachmentUrl,
        attachmentType: first.type,
        // Image/sticker rows render as IMAGE even when the text
        // body rode along (body is preserved as the caption).
        ...((first.type === "image" || first.type === "sticker") && row.kind !== "IMAGE"
          ? { kind: "IMAGE" }
          : {}),
        metaJson,
      });
      results.push({
        ...base,
        status: attachmentUrl ? "stored" : "unresolved",
        mirrored,
        hasUrl: attachmentUrl !== null,
      });
    } catch {
      // Store/DB failure for this message: report unresolved, keep
      // going — the webhook must still ack the other messages.
      results.push({ ...base, status: "unresolved" });
    }
  }

  return {
    received: attachments.length,
    stored: results.filter((r) => r.status === "stored").length,
    unresolved: results.filter((r) => r.status === "unresolved").length,
    skipped: results.filter((r) => r.status.startsWith("skipped")).length,
    results,
  };
}

/* ------------------------------------------------------------------ */
/* Shared Graph send plumbing (image + product card)                   */
/* ------------------------------------------------------------------ */

export interface SentMediaMessage {
  id: string;
  conversationId: string;
  direction: "OUTBOUND";
  kind: "IMAGE" | "PRODUCT_CARD";
  /** Caption (IMAGE) or card summary text (PRODUCT_CARD). */
  text: string | null;
  attachmentUrl: string | null;
  attachmentType: string | null;
  refId: string | null;
  externalMessageId: string;
  deliveryStatus: "SENT";
  metaJson: Record<string, unknown>;
  sentAt: string;
}

export interface PersistSentMediaInput {
  conversationId: string;
  channel: InboxChannel;
  externalMessageId: string;
  kind: "IMAGE" | "PRODUCT_CARD";
  body: string | null;
  attachmentUrl: string | null;
  attachmentType: string | null;
  refId: string | null;
  metaJson: Record<string, unknown>;
}

async function persistSentMediaDb(
  input: PersistSentMediaInput,
): Promise<SentMediaMessage> {
  const row = await prisma.inboxMessage.create({
    data: {
      conversationId: input.conversationId,
      channel: input.channel,
      externalMessageId: input.externalMessageId,
      direction: "OUTBOUND",
      kind: input.kind,
      body: input.body,
      refId: input.refId,
      attachmentUrl: input.attachmentUrl,
      attachmentType: input.attachmentType,
      deliveryStatus: "SENT",
      metaJson: input.metaJson as never,
    },
  });
  return {
    id: row.id,
    conversationId: row.conversationId,
    direction: "OUTBOUND",
    kind: input.kind,
    text: input.body,
    attachmentUrl: input.attachmentUrl,
    attachmentType: input.attachmentType,
    refId: input.refId,
    externalMessageId: input.externalMessageId,
    deliveryStatus: "SENT",
    metaJson: input.metaJson,
    sentAt: row.createdAt.toISOString(),
  };
}

export interface MediaSendDeps {
  isInboxEnabled?: () => boolean;
  reader?: MetaSettingsReader;
  fetchImpl?: FetchLike;
  /** Called ONLY after provider success. Defaults to the DB write. */
  persist?: (input: PersistSentMediaInput) => Promise<SentMediaMessage>;
}

export type MediaSendOutcome =
  | {
      status: "sent";
      message: SentMediaMessage;
      platformMessageId: string;
      /** Set when part of the send honestly did not go out
       *  (Messenger/IG caption follow-up failure). */
      warning?: string;
    }
  | { status: "queued"; reason: "CHANNEL_NOT_CONFIGURED"; missingFields: string[] };

function assertInboxEnabled(channel: InboxChannel, deps: MediaSendDeps): void {
  const enabled = deps.isInboxEnabled ?? (() => isInboxEnabled(demoInboxFlags));
  if (!enabled()) {
    throw new MetaSendError(
      channel,
      "FEATURE_LOCKED",
      "F-commerce inbox is locked for this install (module.f_commerce is OFF) — the message was not sent. / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF) — বার্তা পাঠানো হয়নি।",
    );
  }
}

interface MetaErrorBody {
  error?: { message?: unknown; code?: unknown };
}

/** POST one message payload to the channel endpoint; returns the
 *  platform message id or throws MetaSendError (provider message
 *  surfaced verbatim, token never included). */
async function postGraphMessage(input: {
  resolved: ResolvedMetaChannel;
  payload: Record<string, unknown>;
  fetchImpl?: FetchLike;
}): Promise<{ platformMessageId: string }> {
  const { resolved } = input;
  const url =
    resolved.channel === "WHATSAPP"
      ? `${META_GRAPH_BASE}/${resolved.whatsappPhoneNumberId}/messages`
      : `${META_GRAPH_BASE}/me/messages`;
  const token =
    resolved.channel === "WHATSAPP"
      ? resolved.whatsappAccessToken!
      : resolved.pageAccessToken!;
  let res: Response;
  try {
    res = await (input.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input.payload),
    });
  } catch {
    throw new MetaSendError(
      resolved.channel,
      "NETWORK",
      "Could not reach Meta (network error or timeout).",
    );
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as MetaErrorBody | null)?.error;
    const message = typeof err?.message === "string" ? err.message : null;
    const code = typeof err?.code === "number" ? err.code : null;
    throw new MetaSendError(
      resolved.channel,
      code !== null ? `META_${code}` : `HTTP_${res.status}`,
      message
        ? `Meta rejected the message: ${message}`
        : `Meta returned HTTP ${res.status}.`,
    );
  }
  const platformMessageId =
    resolved.channel === "WHATSAPP"
      ? (body as { messages?: { id?: unknown }[] } | null)?.messages?.[0]?.id
      : (body as { message_id?: unknown } | null)?.message_id;
  if (typeof platformMessageId !== "string" || platformMessageId.length === 0) {
    throw new MetaSendError(
      resolved.channel,
      "UNRECOGNIZED_RESPONSE",
      "Meta accepted the request but returned no message id — the message was NOT recorded as sent.",
    );
  }
  return { platformMessageId };
}

/** Staff-supplied image URL must be a public https URL Meta can
 *  fetch: no credentials, no localhost / private-IP literal. */
export function isPublicHttpsUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    return false;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    ) {
      return false;
    }
  }
  if (host === "::1" || host.startsWith("[::1]")) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* 2. Send image                                                       */
/* ------------------------------------------------------------------ */

/** Pure payload builder (tests pin the wire shape). Caption rides
 *  natively on WhatsApp only; Messenger/IG captions are a separate
 *  text message (sendStaffImage handles that). */
export function buildImageSendPayload(input: {
  channel: InboxChannel;
  recipientId: string;
  imageUrl: string;
  caption?: string | null;
}): Record<string, unknown> {
  if (input.channel === "WHATSAPP") {
    return {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: input.recipientId.replace(/\D/g, ""),
      type: "image",
      image: {
        link: input.imageUrl,
        ...(input.caption?.trim() ? { caption: input.caption.trim().slice(0, 1024) } : {}),
      },
    };
  }
  return {
    recipient: { id: input.recipientId },
    messaging_type: "RESPONSE",
    message: {
      attachment: {
        type: "image",
        payload: { url: input.imageUrl, is_reusable: false },
      },
    },
  };
}

export async function sendStaffImage(
  conversation: MediaConversationRef,
  input: { imageUrl: string; caption?: string | null },
  deps: MediaSendDeps = {},
): Promise<MediaSendOutcome> {
  assertInboxEnabled(conversation.channel, deps);
  const imageUrl = input.imageUrl.trim();
  if (!isPublicHttpsUrl(imageUrl)) {
    throw new MetaSendError(
      conversation.channel,
      "INVALID_IMAGE_URL",
      "Image URL must be a public https:// URL Meta can fetch. / ছবির লিংক অবশ্যই পাবলিক https:// হতে হবে।",
    );
  }
  const caption = input.caption?.trim() ? input.caption.trim().slice(0, 1024) : null;
  const resolved = await resolveMetaChannel(
    conversation.channel,
    deps.reader ?? defaultReader,
  );
  if (!resolved.configured) {
    return {
      status: "queued",
      reason: "CHANNEL_NOT_CONFIGURED",
      missingFields: resolved.missingFields,
    };
  }
  const { platformMessageId } = await postGraphMessage({
    resolved,
    payload: buildImageSendPayload({
      channel: conversation.channel,
      recipientId: conversation.externalThreadId,
      imageUrl,
      caption,
    }),
    fetchImpl: deps.fetchImpl,
  });

  // Messenger/IG: no native caption — follow-up text. Its failure
  // does not unsend the image; record it honestly on the one row.
  let captionDelivered = conversation.channel === "WHATSAPP" ? caption !== null : false;
  let captionPlatformMessageId: string | null = null;
  let captionErrorCode: string | null = null;
  if (caption && conversation.channel !== "WHATSAPP") {
    try {
      const sent = await sendMetaTextMessage({
        resolved,
        recipientId: conversation.externalThreadId,
        text: caption,
        fetchImpl: deps.fetchImpl,
      });
      captionDelivered = true;
      captionPlatformMessageId = sent.platformMessageId;
    } catch (err) {
      captionErrorCode = err instanceof MetaSendError ? err.code : "UNKNOWN";
    }
  }

  const persist = deps.persist ?? persistSentMediaDb;
  const message = await persist({
    conversationId: conversation.id,
    channel: conversation.channel,
    externalMessageId: platformMessageId,
    kind: "IMAGE",
    body: caption,
    attachmentUrl: imageUrl,
    attachmentType: "image",
    refId: null,
    metaJson: {
      image: {
        captionDelivered: caption ? captionDelivered : null,
        ...(captionPlatformMessageId ? { captionPlatformMessageId } : {}),
        ...(captionErrorCode ? { captionErrorCode } : {}),
      },
    },
  });
  return {
    status: "sent",
    message,
    platformMessageId,
    ...(caption && !captionDelivered
      ? {
          warning:
            "Image sent, but the caption text failed to send. / ছবি গেছে, কিন্তু ক্যাপশন পাঠানো যায়নি।",
        }
      : {}),
  };
}

/* ------------------------------------------------------------------ */
/* 3+4. Catalog resolution, search, product card                       */
/* ------------------------------------------------------------------ */

/** Integer poisha -> "৳1,250" / "৳1,250.50" (en-IN grouping, same
 *  as the payment-link route). Pure. */
export function formatPoishaPrice(pricePoisha: number): string {
  const taka = pricePoisha / 100;
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: pricePoisha % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(taka);
  return `৳${formatted}`;
}

/** Variant attributes record -> "Red / XL". Empty -> null. Pure. */
export function variantTitleFromAttributes(attributes: unknown): string | null {
  const record = asRecord(attributes);
  if (!record) return null;
  const values = Object.values(record)
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());
  return values.length > 0 ? values.join(" / ") : null;
}

export interface CatalogVariantCard {
  variantId: string;
  productId: string;
  slug: string;
  productTitle: string;
  variantTitle: string | null;
  pricePoisha: number;
  compareAtPoisha: number | null;
  imageUrl: string | null;
  sku: string;
  /** Absolute when baseUrl is absolute, else the /product/<slug> path. */
  url: string;
}

interface CatalogVariantRow {
  id: string;
  sku: string;
  pricePoisha: number;
  compareAtPoisha: number | null;
  imageUrl: string | null;
  attributes: unknown;
  product: {
    id: string;
    slug: string;
    titleBn: string;
    titleEn: string;
    ogImage: string | null;
    images: { url: string }[];
  };
}

const catalogVariantSelect = {
  id: true,
  sku: true,
  pricePoisha: true,
  compareAtPoisha: true,
  imageUrl: true,
  attributes: true,
  product: {
    select: {
      id: true,
      slug: true,
      titleBn: true,
      titleEn: true,
      ogImage: true,
      images: { orderBy: { sortOrder: "asc" as const }, take: 1, select: { url: true } },
    },
  },
};

function rowToCard(row: CatalogVariantRow, baseUrl: string): CatalogVariantCard {
  const base = baseUrl.replace(/\/$/, "");
  return {
    variantId: row.id,
    productId: row.product.id,
    slug: row.product.slug,
    productTitle: row.product.titleBn || row.product.titleEn,
    variantTitle: variantTitleFromAttributes(row.attributes),
    pricePoisha: row.pricePoisha,
    compareAtPoisha: row.compareAtPoisha,
    imageUrl: row.imageUrl ?? row.product.images[0]?.url ?? row.product.ogImage ?? null,
    sku: row.sku,
    url: `${base}/product/${row.product.slug}`,
  };
}

/**
 * Server-side catalog resolution for a product card. Only sellable
 * variants resolve: variant active + not deleted, product ACTIVE +
 * not deleted. Anything else is null (route: 404) — staff can never
 * card a draft/archived product whose link would 404 for the
 * customer, and never inject a client-supplied title/price/URL.
 */
export async function resolveCatalogVariantCard(
  variantId: string,
  baseUrl: string,
  deps: {
    findVariant?: (variantId: string) => Promise<CatalogVariantRow | null>;
  } = {},
): Promise<CatalogVariantCard | null> {
  const findVariant =
    deps.findVariant ??
    (async (id: string) =>
      prisma.productVariant.findFirst({
        where: {
          id,
          isActive: true,
          deletedAt: null,
          product: { status: "ACTIVE", deletedAt: null },
        },
        select: catalogVariantSelect,
      }) as Promise<CatalogVariantRow | null>);
  const row = await findVariant(variantId);
  return row ? rowToCard(row, baseUrl) : null;
}

export interface CatalogSearchItem {
  variantId: string;
  productTitle: string;
  variantTitle: string | null;
  pricePoisha: number;
  imageUrl: string | null;
  sku: string;
}

export const CATALOG_SEARCH_LIMIT = 20;

/** Picker search: title (bn/en), slug or SKU contains q
 *  (case-insensitive); empty q returns the newest sellable
 *  variants. Limit 20, sellable-only (same rule as the card). */
export async function searchCatalogVariants(
  q: string,
): Promise<CatalogSearchItem[]> {
  const query = q.trim().slice(0, 100);
  const rows = (await prisma.productVariant.findMany({
    where: {
      isActive: true,
      deletedAt: null,
      product: { status: "ACTIVE", deletedAt: null },
      ...(query
        ? {
            OR: [
              { sku: { contains: query, mode: "insensitive" as const } },
              {
                product: {
                  OR: [
                    { titleBn: { contains: query, mode: "insensitive" as const } },
                    { titleEn: { contains: query, mode: "insensitive" as const } },
                    { slug: { contains: query, mode: "insensitive" as const } },
                  ],
                },
              },
            ],
          }
        : {}),
    },
    orderBy: { updatedAt: "desc" },
    take: CATALOG_SEARCH_LIMIT,
    select: catalogVariantSelect,
  })) as CatalogVariantRow[];
  return rows.map((row) => {
    const card = rowToCard(row, "");
    return {
      variantId: card.variantId,
      productTitle: card.productTitle,
      variantTitle: card.variantTitle,
      pricePoisha: card.pricePoisha,
      imageUrl: card.imageUrl,
      sku: card.sku,
    };
  });
}

export type ProductCardFormat = "generic_template" | "image_caption" | "text";

/** Pure wire payload for a product card. Messenger/IG: generic
 *  template (title/subtitle capped at Meta's 80 chars; web_url
 *  button + default_action only when the URL is absolute https).
 *  WhatsApp: image + caption, or plain text without an image. */
export function buildProductCardSendPayload(input: {
  channel: InboxChannel;
  recipientId: string;
  card: CatalogVariantCard;
}): { payload: Record<string, unknown>; format: ProductCardFormat; bodyText: string } {
  const { channel, recipientId, card } = input;
  const price = formatPoishaPrice(card.pricePoisha);
  const titleLine = card.variantTitle
    ? `${card.productTitle} (${card.variantTitle})`
    : card.productTitle;
  const bodyText = `🛍️ ${titleLine} — ${price}\n${card.url}`;

  if (channel === "WHATSAPP") {
    const to = recipientId.replace(/\D/g, "");
    if (card.imageUrl && isPublicHttpsUrl(card.imageUrl)) {
      return {
        format: "image_caption",
        bodyText,
        payload: {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to,
          type: "image",
          image: { link: card.imageUrl, caption: bodyText.slice(0, 1024) },
        },
      };
    }
    return {
      format: "text",
      bodyText,
      payload: {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { preview_url: true, body: bodyText },
      },
    };
  }

  const absolute = isPublicHttpsUrl(card.url);
  const element: Record<string, unknown> = {
    title: titleLine.slice(0, 80),
    subtitle: `${price} · অর্ডার করতে ট্যাপ করুন`.slice(0, 80),
    ...(card.imageUrl && isPublicHttpsUrl(card.imageUrl)
      ? { image_url: card.imageUrl }
      : {}),
    ...(absolute
      ? {
          default_action: { type: "web_url", url: card.url },
          buttons: [{ type: "web_url", url: card.url, title: "অর্ডার করুন" }],
        }
      : {}),
  };
  return {
    format: "generic_template",
    bodyText,
    payload: {
      recipient: { id: recipientId },
      messaging_type: "RESPONSE",
      message: {
        attachment: {
          type: "template",
          payload: { template_type: "generic", elements: [element] },
        },
      },
    },
  };
}

export interface SendProductCardDeps extends MediaSendDeps {
  findVariant?: (variantId: string) => Promise<CatalogVariantRow | null>;
}

/**
 * Send a catalog product card. Throws MediaProfileError
 * VARIANT_NOT_FOUND for unknown/unsellable variants (route: 404),
 * MetaSendError FEATURE_LOCKED / provider errors (route: 403/502,
 * NOTHING persisted), or returns the honest queued outcome when
 * the channel is unconfigured (nothing persisted). On success
 * exactly one PRODUCT_CARD row exists, carrying the platform id.
 */
export async function sendProductCard(
  conversation: MediaConversationRef,
  variantId: string,
  input: { baseUrl: string },
  deps: SendProductCardDeps = {},
): Promise<MediaSendOutcome & { card?: CatalogVariantCard }> {
  assertInboxEnabled(conversation.channel, deps);
  const card = await resolveCatalogVariantCard(variantId, input.baseUrl, {
    findVariant: deps.findVariant,
  });
  if (!card) {
    throw new MediaProfileError(
      "VARIANT_NOT_FOUND",
      "Product variant not found or not available for sale. / পণ্যটি পাওয়া যায়নি বা বিক্রির জন্য উপলব্ধ নয়।",
    );
  }
  const resolved = await resolveMetaChannel(
    conversation.channel,
    deps.reader ?? defaultReader,
  );
  if (!resolved.configured) {
    return {
      status: "queued",
      reason: "CHANNEL_NOT_CONFIGURED",
      missingFields: resolved.missingFields,
      card,
    };
  }
  const { payload, format, bodyText } = buildProductCardSendPayload({
    channel: conversation.channel,
    recipientId: conversation.externalThreadId,
    card,
  });
  const { platformMessageId } = await postGraphMessage({
    resolved,
    payload,
    fetchImpl: deps.fetchImpl,
  });
  const persist = deps.persist ?? persistSentMediaDb;
  const message = await persist({
    conversationId: conversation.id,
    channel: conversation.channel,
    externalMessageId: platformMessageId,
    kind: "PRODUCT_CARD",
    body: bodyText,
    attachmentUrl: card.imageUrl,
    attachmentType: card.imageUrl ? "image" : null,
    refId: card.variantId,
    metaJson: {
      productCard: {
        variantId: card.variantId,
        productId: card.productId,
        slug: card.slug,
        productTitle: card.productTitle,
        variantTitle: card.variantTitle,
        pricePoisha: card.pricePoisha,
        imageUrl: card.imageUrl,
        url: card.url,
        format,
      },
    },
  });
  return { status: "sent", message, platformMessageId, card };
}

/* ------------------------------------------------------------------ */
/* 5. Sender profile + customer linking                                */
/* ------------------------------------------------------------------ */

/** Neutral labels meta-channels/comments stamp before a real name
 *  is known. A fetched/linked name may replace ONLY these (or an
 *  empty name) — never a staff-edited or phone-captured name. */
export const PLACEHOLDER_CUSTOMER_NAMES: ReadonlySet<string> = new Set([
  "Messenger customer",
  "Instagram customer",
  "WhatsApp customer",
  "Facebook customer",
]);

export function isPlaceholderCustomerName(name: string | null | undefined): boolean {
  const trimmed = (name ?? "").trim();
  return trimmed.length === 0 || PLACEHOLDER_CUSTOMER_NAMES.has(trimmed);
}

export type SenderProfileResult =
  | {
      status: "ok";
      channel: InboxChannel;
      externalUserId: string;
      name: string | null;
      avatarUrl: string | null;
    }
  | { status: "not_configured"; channel: InboxChannel; missingFields: string[] }
  | {
      status: "unsupported";
      channel: InboxChannel;
      reason: "whatsapp_name_from_webhook";
    }
  | { status: "provider_error"; channel: InboxChannel; code: string; message: string };

/**
 * Graph profile lookup for a Messenger PSID / Instagram IGSID:
 * GET /{id}?fields=name,profile_pic (IG adds username as the name
 * fallback). WhatsApp has no consumer profile API — the display
 * name already arrives in webhook contacts[].profile.name, so it
 * honestly returns "unsupported" instead of inventing a lookup.
 * Never throws; the coordinator decides what to log/apply.
 */
export async function fetchSenderProfile(
  channel: InboxChannel,
  externalUserId: string,
  deps: { reader?: MetaSettingsReader; fetchImpl?: FetchLike } = {},
): Promise<SenderProfileResult> {
  if (channel === "WHATSAPP") {
    return { status: "unsupported", channel, reason: "whatsapp_name_from_webhook" };
  }
  const resolved = await resolveMetaChannel(channel, deps.reader ?? defaultReader);
  if (!resolved.configured || !resolved.pageAccessToken) {
    return { status: "not_configured", channel, missingFields: resolved.missingFields };
  }
  const fields =
    channel === "INSTAGRAM" ? "name,username,profile_pic" : "name,profile_pic";
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(
      `${META_GRAPH_BASE}/${encodeURIComponent(externalUserId)}?fields=${fields}`,
      { headers: { Authorization: `Bearer ${resolved.pageAccessToken}` } },
    );
  } catch {
    return {
      status: "provider_error",
      channel,
      code: "NETWORK",
      message: "Could not reach Meta (network error or timeout).",
    };
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as MetaErrorBody | null)?.error;
    const message = typeof err?.message === "string" ? err.message : null;
    const code = typeof err?.code === "number" ? err.code : null;
    return {
      status: "provider_error",
      channel,
      code: code !== null ? `META_${code}` : `HTTP_${res.status}`,
      message: message
        ? `Meta rejected the profile lookup: ${message}`
        : `Meta returned HTTP ${res.status}.`,
    };
  }
  const record = asRecord(body);
  return {
    status: "ok",
    channel,
    externalUserId,
    name: strOrNull(record?.name) ?? strOrNull(record?.username),
    avatarUrl: strOrNull(record?.profile_pic),
  };
}

export interface ConversationProfileRow {
  id: string;
  channel: string;
  externalThreadId: string;
  externalUserId: string | null;
  customerName: string | null;
  avatarUrl: string | null;
}

export interface ProfileStore {
  findConversation(id: string): Promise<ConversationProfileRow | null>;
  updateConversation(
    id: string,
    patch: {
      customerName?: string;
      avatarUrl?: string;
      externalUserId?: string;
    },
  ): Promise<void>;
}

const defaultProfileStore: ProfileStore = {
  async findConversation(id) {
    return prisma.inboxConversation.findUnique({
      where: { id },
      select: {
        id: true,
        channel: true,
        externalThreadId: true,
        externalUserId: true,
        customerName: true,
        avatarUrl: true,
      },
    });
  },
  async updateConversation(id, patch) {
    await prisma.inboxConversation.update({ where: { id }, data: patch });
  },
};

export type RefreshProfileResult =
  | {
      status: "updated" | "unchanged";
      conversationId: string;
      customerName: string | null;
      avatarUrl: string | null;
      externalUserId: string | null;
    }
  | { status: "not_found"; conversationId: string }
  | {
      status: "not_configured" | "unsupported" | "provider_error";
      conversationId: string;
      detail: SenderProfileResult;
    };

/**
 * Fetch + apply the sender profile for one conversation. Name is
 * written only over a placeholder/empty name; avatarUrl whenever
 * Graph returns one; externalUserId is backfilled from the thread
 * id for MESSAGE conversations (comment conversations already
 * carry the commenter id there). WhatsApp: no fetch — only the
 * externalUserId (= wa_id) backfill, name stays webhook-sourced.
 * Coordinator wiring: call after first ingest of a conversation
 * (or lazily when staff open a placeholder-named thread).
 */
export async function refreshConversationProfile(
  conversationId: string,
  deps: {
    reader?: MetaSettingsReader;
    fetchImpl?: FetchLike;
    store?: ProfileStore;
  } = {},
): Promise<RefreshProfileResult> {
  const store = deps.store ?? defaultProfileStore;
  const row = await store.findConversation(conversationId);
  if (!row) return { status: "not_found", conversationId };

  // Comment threads ride the Page: profile lookup is Messenger's.
  const channel: InboxChannel =
    row.channel === "INSTAGRAM"
      ? "INSTAGRAM"
      : row.channel === "WHATSAPP"
        ? "WHATSAPP"
        : "MESSENGER";
  const externalUserId = row.externalUserId ?? row.externalThreadId;

  if (channel === "WHATSAPP") {
    if (!row.externalUserId) {
      await store.updateConversation(row.id, { externalUserId });
      return {
        status: "updated",
        conversationId,
        customerName: row.customerName,
        avatarUrl: row.avatarUrl,
        externalUserId,
      };
    }
    return {
      status: "unsupported",
      conversationId,
      detail: { status: "unsupported", channel, reason: "whatsapp_name_from_webhook" },
    };
  }

  const profile = await fetchSenderProfile(channel, externalUserId, deps);
  if (profile.status !== "ok") {
    return { status: profile.status, conversationId, detail: profile };
  }
  const patch: { customerName?: string; avatarUrl?: string; externalUserId?: string } =
    {};
  if (profile.name && isPlaceholderCustomerName(row.customerName)) {
    patch.customerName = profile.name.slice(0, 120);
  }
  if (profile.avatarUrl && profile.avatarUrl !== row.avatarUrl) {
    patch.avatarUrl = profile.avatarUrl;
  }
  if (!row.externalUserId) patch.externalUserId = externalUserId;
  if (Object.keys(patch).length === 0) {
    return {
      status: "unchanged",
      conversationId,
      customerName: row.customerName,
      avatarUrl: row.avatarUrl,
      externalUserId: row.externalUserId,
    };
  }
  await store.updateConversation(row.id, patch);
  return {
    status: "updated",
    conversationId,
    customerName: patch.customerName ?? row.customerName,
    avatarUrl: patch.avatarUrl ?? row.avatarUrl,
    externalUserId: patch.externalUserId ?? row.externalUserId,
  };
}

/* ------------------------------------------------------------------ */
/* Customer linking by id or normalized phone                          */
/* ------------------------------------------------------------------ */

/** Pure phone-match resolution: normalized +8801… form, the stored
 *  spellings a legacy Customer.phone might carry, and the masked
 *  outward form. Null when the input is not a valid BD mobile. */
export function resolvePhoneMatch(rawPhone: string): {
  normalized: string;
  candidates: string[];
  masked: string;
} | null {
  const normalized = normalizeBdPhone(rawPhone.trim());
  if (!normalized) return null;
  const national = normalized.slice(3); // 01XXXXXXXXX
  const candidates = [normalized, `880${national.slice(1)}`, national];
  return { normalized, candidates, masked: maskPhone(normalized) };
}

export interface LinkCustomerResult {
  conversationId: string;
  customerId: string;
  customerName: string;
  /** Masked — the full number never leaves this module. */
  phoneMasked: string;
  matchedBy: "customer_id" | "phone";
}

export interface LinkCustomerStore {
  findConversation(id: string): Promise<{
    id: string;
    customerName: string | null;
  } | null>;
  findCustomerById(
    id: string,
  ): Promise<{ id: string; name: string; phone: string } | null>;
  findCustomerByPhones(
    candidates: string[],
  ): Promise<{ id: string; name: string; phone: string } | null>;
  updateConversation(
    id: string,
    patch: { customerId: string; customerPhoneMasked: string; customerName?: string },
  ): Promise<void>;
}

const defaultLinkCustomerStore: LinkCustomerStore = {
  async findConversation(id) {
    return prisma.inboxConversation.findUnique({
      where: { id },
      select: { id: true, customerName: true },
    });
  },
  async findCustomerById(id) {
    return prisma.customer.findUnique({
      where: { id },
      select: { id: true, name: true, phone: true },
    });
  },
  async findCustomerByPhones(candidates) {
    return prisma.customer.findFirst({
      where: { phone: { in: candidates } },
      select: { id: true, name: true, phone: true },
    });
  },
  async updateConversation(id, patch) {
    await prisma.inboxConversation.update({ where: { id }, data: patch });
  },
};

/**
 * Link a conversation to a store Customer by id OR by phone
 * (exactly one). Phone matching normalizes first (+8801…) and
 * also accepts the legacy stored spellings; the response carries
 * the masked number only. customerName is filled from the
 * customer record only over a placeholder. Throws
 * MediaProfileError: CONVERSATION_NOT_FOUND / CUSTOMER_NOT_FOUND /
 * INVALID_PHONE / INVALID_INPUT (route maps to 404/404/400/400).
 */
export async function linkCustomerToConversation(
  conversationId: string,
  input: { customerId?: string; phone?: string },
  deps: { store?: LinkCustomerStore } = {},
): Promise<LinkCustomerResult> {
  const customerId = input.customerId?.trim() || undefined;
  const phone = input.phone?.trim() || undefined;
  if ((customerId && phone) || (!customerId && !phone)) {
    throw new MediaProfileError(
      "INVALID_INPUT",
      "Pass exactly one of customerId or phone. / customerId অথবা phone — যেকোনো একটি দিন।",
    );
  }
  const store = deps.store ?? defaultLinkCustomerStore;
  const conversation = await store.findConversation(conversationId);
  if (!conversation) {
    throw new MediaProfileError("CONVERSATION_NOT_FOUND", "Conversation not found.");
  }

  let customer: { id: string; name: string; phone: string } | null;
  let matchedBy: "customer_id" | "phone";
  if (customerId) {
    customer = await store.findCustomerById(customerId);
    matchedBy = "customer_id";
  } else {
    const match = resolvePhoneMatch(phone!);
    if (!match) {
      throw new MediaProfileError(
        "INVALID_PHONE",
        "A valid Bangladesh mobile number is required (01XXXXXXXXX). / সঠিক বাংলাদেশি মোবাইল নম্বর দিন (01XXXXXXXXX)।",
      );
    }
    customer = await store.findCustomerByPhones(match.candidates);
    matchedBy = "phone";
  }
  if (!customer) {
    throw new MediaProfileError(
      "CUSTOMER_NOT_FOUND",
      "No store customer matches. / এই তথ্যে কোনো গ্রাহক পাওয়া যায়নি।",
    );
  }

  const normalizedCustomerPhone = normalizeBdPhone(customer.phone);
  const phoneMasked = normalizedCustomerPhone
    ? maskPhone(normalizedCustomerPhone)
    : maskPhone(customer.phone);
  await store.updateConversation(conversationId, {
    customerId: customer.id,
    customerPhoneMasked: phoneMasked,
    ...(isPlaceholderCustomerName(conversation.customerName)
      ? { customerName: customer.name.slice(0, 120) }
      : {}),
  });
  return {
    conversationId,
    customerId: customer.id,
    customerName: customer.name,
    phoneMasked,
    matchedBy,
  };
}
