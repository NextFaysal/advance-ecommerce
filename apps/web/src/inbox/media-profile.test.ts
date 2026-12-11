/**
 * Inbox media/profile/product-card tests — W6.
 *
 * Pure + injected-deps coverage of src/inbox/media-profile.ts:
 * attachment extraction per channel family, product-card / image
 * wire payloads, phone normalize+match candidates, and the honesty
 * contract (queued = no fetch/no persist, provider error = throw
 * with nothing persisted, success = exactly one persisted row).
 * Fetch/store/mirror are faked throughout — no network, no DB.
 * Run: npx tsx --test src/inbox/media-profile.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MetaSettingsReader } from "./meta-channels";
import {
  MediaProfileError,
  buildImageSendPayload,
  buildProductCardSendPayload,
  extractInboundAttachments,
  fetchSenderProfile,
  formatPoishaPrice,
  isPlaceholderCustomerName,
  isPublicHttpsUrl,
  linkCustomerToConversation,
  persistInboundMedia,
  refreshConversationProfile,
  resolvePhoneMatch,
  sendProductCard,
  sendStaffImage,
  variantTitleFromAttributes,
  type CatalogVariantCard,
  type InboundMediaMessageRow,
  type PersistSentMediaInput,
  type SentMediaMessage,
} from "./media-profile";
import { MetaSendError } from "./send";

function reader(values: Record<string, string>): MetaSettingsReader {
  return { getSetting: async (key) => values[key] ?? null };
}

const fullReader = reader({
  "meta.app_secret": "test-app-secret-not-real",
  "meta.webhook_verify_token": "test-verify-token-not-real",
  "meta.page_id": "page-123",
  "meta.page_access_token": "test-page-token-not-real",
  "meta.ig_id": "ig-123",
  "meta.whatsapp_phone_number_id": "wa-phone-123",
  "meta.whatsapp_access_token": "test-wa-token-not-real",
});

const emptyReader = reader({});

function mockFetch(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return handler(String(url), init ?? {});
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubPersist() {
  const calls: PersistSentMediaInput[] = [];
  const persist = async (input: PersistSentMediaInput): Promise<SentMediaMessage> => {
    calls.push(input);
    return {
      id: "msg-1",
      conversationId: input.conversationId,
      direction: "OUTBOUND",
      kind: input.kind,
      text: input.body,
      attachmentUrl: input.attachmentUrl,
      attachmentType: input.attachmentType,
      refId: input.refId,
      externalMessageId: input.externalMessageId,
      deliveryStatus: "SENT",
      metaJson: input.metaJson,
      sentAt: "2026-12-11T00:00:00.000Z",
    };
  };
  return { persist, calls };
}

const card: CatalogVariantCard = {
  variantId: "var-1",
  productId: "prod-1",
  slug: "leather-watch",
  productTitle: "চামড়ার ঘড়ি",
  variantTitle: "Brown / 42mm",
  pricePoisha: 125050,
  compareAtPoisha: null,
  imageUrl: "https://cdn.example.com/watch.jpg",
  sku: "WATCH-BRN-42",
  url: "https://shop.example.com/product/leather-watch",
};

/* ---------------------------------------------------------------- */
/* Attachment extraction (pure)                                      */
/* ---------------------------------------------------------------- */

test("extract: Messenger image + sticker attachments, echo and share skipped", () => {
  const payload = {
    object: "page",
    entry: [
      {
        messaging: [
          {
            sender: { id: "psid-1" },
            message: {
              mid: "m-1",
              attachments: [
                { type: "image", payload: { url: "https://cdn.example.com/a.jpg" } },
                { type: "share", payload: { url: "https://example.com/post" } },
              ],
            },
          },
          {
            sender: { id: "psid-1" },
            message: {
              mid: "m-echo",
              is_echo: true,
              attachments: [{ type: "image", payload: { url: "https://cdn.example.com/e.jpg" } }],
            },
          },
          {
            sender: { id: "psid-2" },
            message: {
              mid: "m-2",
              attachments: [{ type: "sticker", payload: { url: "https://cdn.example.com/s.png", sticker_id: 369 } }],
            },
          },
        ],
      },
    ],
  };
  const out = extractInboundAttachments(payload);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    channel: "MESSENGER",
    externalMessageId: "m-1",
    externalThreadId: "psid-1",
    type: "image",
    url: "https://cdn.example.com/a.jpg",
    mediaId: null,
    mimeType: null,
    filename: null,
    caption: null,
    sha256: null,
  });
  assert.equal(out[1]?.type, "sticker");
  assert.equal(out[1]?.externalThreadId, "psid-2");
});

test("extract: Instagram video attachment", () => {
  const out = extractInboundAttachments({
    object: "instagram",
    entry: [
      {
        messaging: [
          {
            sender: { id: "igsid-1" },
            message: {
              mid: "ig-1",
              attachments: [{ type: "video", payload: { url: "https://cdn.example.com/v.mp4" } }],
            },
          },
        ],
      },
    ],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0]?.channel, "INSTAGRAM");
  assert.equal(out[0]?.type, "video");
});

test("extract: WhatsApp image/document/voice carry media id, no URL; text ignored", () => {
  const out = extractInboundAttachments({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                { from: "8801712345678", id: "wamid.1", type: "text", text: { body: "hi" } },
                {
                  from: "8801712345678",
                  id: "wamid.2",
                  type: "image",
                  image: { id: "media-9", mime_type: "image/jpeg", caption: "এইটা", sha256: "abc" },
                },
                {
                  from: "8801712345678",
                  id: "wamid.3",
                  type: "document",
                  document: { id: "media-10", mime_type: "application/pdf", filename: "invoice.pdf" },
                },
                {
                  from: "8801712345678",
                  id: "wamid.4",
                  type: "audio",
                  audio: { id: "media-11", mime_type: "audio/ogg", voice: true },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(out.length, 3);
  assert.equal(out[0]?.type, "image");
  assert.equal(out[0]?.url, null);
  assert.equal(out[0]?.mediaId, "media-9");
  assert.equal(out[0]?.caption, "এইটা");
  assert.equal(out[1]?.type, "file");
  assert.equal(out[1]?.filename, "invoice.pdf");
  assert.equal(out[2]?.type, "audio");
});

test("extract: unknown family / garbage yields nothing", () => {
  assert.deepEqual(extractInboundAttachments(null), []);
  assert.deepEqual(extractInboundAttachments({ object: "user" }), []);
  assert.deepEqual(extractInboundAttachments("nope"), []);
});

/* ---------------------------------------------------------------- */
/* Persist inbound media (injected store)                            */
/* ---------------------------------------------------------------- */

function stubInboundStore(rows: Map<string, InboundMediaMessageRow>) {
  const updates: { id: string; patch: unknown }[] = [];
  return {
    updates,
    store: {
      findMessage: async (channel: string, externalMessageId: string) =>
        rows.get(`${channel}:${externalMessageId}`) ?? null,
      updateMessage: async (id: string, patch: unknown) => {
        updates.push({ id, patch });
      },
    },
  };
}

const messengerImagePayload = {
  object: "page",
  entry: [
    {
      messaging: [
        {
          sender: { id: "psid-1" },
          message: {
            mid: "m-1",
            attachments: [{ type: "image", payload: { url: "https://cdn.example.com/a.jpg" } }],
          },
        },
      ],
    },
  ],
};

test("persistInboundMedia: mirrored image stores private URL + expiry meta", async () => {
  const { store, updates } = stubInboundStore(
    new Map([
      ["MESSENGER:m-1", { id: "row-1", kind: "IMAGE", attachmentUrl: null, attachmentType: null, metaJson: null }],
    ]),
  );
  const summary = await persistInboundMedia(messengerImagePayload, {
    reader: fullReader,
    store,
    mirror: async () => ({ url: "/api/v1/media/private/asset-1", assetId: "asset-1" }),
  });
  assert.equal(summary.stored, 1);
  assert.equal(summary.results[0]?.mirrored, true);
  const patch = updates[0]?.patch as {
    attachmentUrl: string;
    attachmentType: string;
    metaJson: { attachment: Record<string, unknown> };
  };
  assert.equal(patch.attachmentUrl, "/api/v1/media/private/asset-1");
  assert.equal(patch.attachmentType, "image");
  assert.equal(patch.metaJson.attachment.source, "media_library_private");
  assert.equal(patch.metaJson.attachment.providerUrlExpires, false);
  assert.equal(patch.metaJson.attachment.providerUrl, "https://cdn.example.com/a.jpg");
});

test("persistInboundMedia: mirror failure keeps provider URL, flagged expiring", async () => {
  const { store, updates } = stubInboundStore(
    new Map([
      ["MESSENGER:m-1", { id: "row-1", kind: "TEXT", attachmentUrl: null, attachmentType: null, metaJson: { keep: 1 } }],
    ]),
  );
  const summary = await persistInboundMedia(messengerImagePayload, {
    reader: fullReader,
    store,
    mirror: async () => ({ url: null, reason: "storage_not_configured" }),
  });
  assert.equal(summary.stored, 1);
  const patch = updates[0]?.patch as {
    attachmentUrl: string;
    kind?: string;
    metaJson: { keep: number; attachment: Record<string, unknown> };
  };
  assert.equal(patch.attachmentUrl, "https://cdn.example.com/a.jpg");
  assert.equal(patch.kind, "IMAGE");
  assert.equal(patch.metaJson.keep, 1);
  assert.equal(patch.metaJson.attachment.providerUrlExpires, true);
  assert.equal(patch.metaJson.attachment.mirrorReason, "storage_not_configured");
});

test("persistInboundMedia: WhatsApp without token -> honest unresolved placeholder", async () => {
  const { store, updates } = stubInboundStore(
    new Map([
      ["WHATSAPP:wamid.2", { id: "row-2", kind: "IMAGE", attachmentUrl: null, attachmentType: null, metaJson: null }],
    ]),
  );
  const summary = await persistInboundMedia(
    {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: "8801712345678",
                    id: "wamid.2",
                    type: "image",
                    image: { id: "media-9", mime_type: "image/jpeg" },
                  },
                ],
              },
            },
          ],
        },
      ],
    },
    { reader: emptyReader, store },
  );
  assert.equal(summary.unresolved, 1);
  const patch = updates[0]?.patch as {
    attachmentUrl: string | null;
    attachmentType: string;
    metaJson: { attachment: Record<string, unknown> };
  };
  assert.equal(patch.attachmentUrl, null);
  assert.equal(patch.attachmentType, "image");
  assert.equal(patch.metaJson.attachment.mediaId, "media-9");
  assert.equal(patch.metaJson.attachment.unresolvedReason, "channel_not_configured");
});

test("persistInboundMedia: WhatsApp media id resolved via Graph when token configured", async () => {
  const { store, updates } = stubInboundStore(
    new Map([
      ["WHATSAPP:wamid.2", { id: "row-2", kind: "IMAGE", attachmentUrl: null, attachmentType: null, metaJson: null }],
    ]),
  );
  const { fetchImpl, calls } = mockFetch(() =>
    jsonResponse({ url: "https://lookaside.example.com/media-9", mime_type: "image/jpeg" }),
  );
  const summary = await persistInboundMedia(
    {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: "8801712345678",
                    id: "wamid.2",
                    type: "image",
                    image: { id: "media-9", mime_type: "image/jpeg" },
                  },
                ],
              },
            },
          ],
        },
      ],
    },
    { reader: fullReader, store, fetchImpl, mirror: false },
  );
  assert.equal(summary.stored, 1);
  assert.match(calls[0]?.url ?? "", /\/media-9$/);
  const patch = updates[0]?.patch as { attachmentUrl: string };
  assert.equal(patch.attachmentUrl, "https://lookaside.example.com/media-9");
});

test("persistInboundMedia: duplicate row and missing row are skipped, no update", async () => {
  const { store, updates } = stubInboundStore(
    new Map([
      ["MESSENGER:m-1", { id: "row-1", kind: "IMAGE", attachmentUrl: "https://cdn.example.com/old.jpg", attachmentType: "image", metaJson: null }],
    ]),
  );
  const dup = await persistInboundMedia(messengerImagePayload, { reader: fullReader, store });
  assert.equal(dup.skipped, 1);
  assert.equal(dup.results[0]?.status, "skipped_duplicate");

  const empty = stubInboundStore(new Map());
  const missing = await persistInboundMedia(messengerImagePayload, {
    reader: fullReader,
    store: empty.store,
  });
  assert.equal(missing.results[0]?.status, "skipped_no_message");
  assert.equal(updates.length + empty.updates.length, 0);
});

/* ---------------------------------------------------------------- */
/* Payload builders (pure)                                           */
/* ---------------------------------------------------------------- */

test("buildImageSendPayload: Messenger attachment vs WhatsApp link+caption", () => {
  assert.deepEqual(
    buildImageSendPayload({
      channel: "MESSENGER",
      recipientId: "psid-1",
      imageUrl: "https://cdn.example.com/a.jpg",
      caption: "ignored on messenger payload",
    }),
    {
      recipient: { id: "psid-1" },
      messaging_type: "RESPONSE",
      message: {
        attachment: {
          type: "image",
          payload: { url: "https://cdn.example.com/a.jpg", is_reusable: false },
        },
      },
    },
  );
  assert.deepEqual(
    buildImageSendPayload({
      channel: "WHATSAPP",
      recipientId: "+8801712345678",
      imageUrl: "https://cdn.example.com/a.jpg",
      caption: "দেখুন",
    }),
    {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "8801712345678",
      type: "image",
      image: { link: "https://cdn.example.com/a.jpg", caption: "দেখুন" },
    },
  );
});

test("buildProductCardSendPayload: Messenger generic template with price + button", () => {
  const { payload, format, bodyText } = buildProductCardSendPayload({
    channel: "MESSENGER",
    recipientId: "psid-1",
    card,
  });
  assert.equal(format, "generic_template");
  assert.match(bodyText, /চামড়ার ঘড়ি \(Brown \/ 42mm\) — ৳1,250\.50/);
  const message = payload.message as {
    attachment: { payload: { template_type: string; elements: Record<string, unknown>[] } };
  };
  assert.equal(message.attachment.payload.template_type, "generic");
  const element = message.attachment.payload.elements[0]!;
  assert.equal(element.title, "চামড়ার ঘড়ি (Brown / 42mm)");
  assert.match(String(element.subtitle), /^৳1,250\.50/);
  assert.equal(element.image_url, "https://cdn.example.com/watch.jpg");
  assert.deepEqual(element.buttons, [
    { type: "web_url", url: card.url, title: "অর্ডার করুন" },
  ]);
});

test("buildProductCardSendPayload: WhatsApp image caption; no image -> text", () => {
  const withImage = buildProductCardSendPayload({
    channel: "WHATSAPP",
    recipientId: "8801712345678",
    card,
  });
  assert.equal(withImage.format, "image_caption");
  assert.equal((withImage.payload.image as { link: string }).link, card.imageUrl);

  const noImage = buildProductCardSendPayload({
    channel: "WHATSAPP",
    recipientId: "8801712345678",
    card: { ...card, imageUrl: null },
  });
  assert.equal(noImage.format, "text");
  assert.equal(noImage.payload.type, "text");
});

test("formatPoishaPrice + variantTitleFromAttributes + isPublicHttpsUrl", () => {
  assert.equal(formatPoishaPrice(125000), "৳1,250");
  assert.equal(formatPoishaPrice(99), "৳0.99");
  assert.equal(variantTitleFromAttributes({ color: "Red", size: "XL" }), "Red / XL");
  assert.equal(variantTitleFromAttributes({}), null);
  assert.equal(variantTitleFromAttributes(null), null);
  assert.equal(isPublicHttpsUrl("https://cdn.example.com/a.jpg"), true);
  assert.equal(isPublicHttpsUrl("http://cdn.example.com/a.jpg"), false);
  assert.equal(isPublicHttpsUrl("https://localhost/a.jpg"), false);
  assert.equal(isPublicHttpsUrl("https://192.168.1.5/a.jpg"), false);
  assert.equal(isPublicHttpsUrl("https://user:pass@cdn.example.com/a.jpg"), false);
});

/* ---------------------------------------------------------------- */
/* Send honesty: image + product card                                */
/* ---------------------------------------------------------------- */

const messengerConv = { id: "conv-1", channel: "MESSENGER" as const, externalThreadId: "psid-1" };
const whatsappConv = { id: "conv-2", channel: "WHATSAPP" as const, externalThreadId: "8801712345678" };

test("sendStaffImage: unconfigured -> queued, no fetch, no persist", async () => {
  const { fetchImpl, calls } = mockFetch(() => jsonResponse({ message_id: "x" }));
  const { persist, calls: persistCalls } = stubPersist();
  const outcome = await sendStaffImage(
    messengerConv,
    { imageUrl: "https://cdn.example.com/a.jpg" },
    { reader: emptyReader, fetchImpl, persist, isInboxEnabled: () => true },
  );
  assert.equal(outcome.status, "queued");
  assert.equal(calls.length, 0);
  assert.equal(persistCalls.length, 0);
});

test("sendStaffImage: provider error -> MetaSendError, nothing persisted", async () => {
  const { fetchImpl } = mockFetch(() =>
    jsonResponse({ error: { message: "Invalid image URL", code: 100 } }, 400),
  );
  const { persist, calls: persistCalls } = stubPersist();
  await assert.rejects(
    sendStaffImage(
      messengerConv,
      { imageUrl: "https://cdn.example.com/a.jpg" },
      { reader: fullReader, fetchImpl, persist, isInboxEnabled: () => true },
    ),
    (err: unknown) =>
      err instanceof MetaSendError && err.code === "META_100" && /Invalid image URL/.test(err.message),
  );
  assert.equal(persistCalls.length, 0);
});

test("sendStaffImage: WhatsApp success persists one IMAGE row with attachment", async () => {
  const { fetchImpl } = mockFetch(() => jsonResponse({ messages: [{ id: "wamid.out.1" }] }));
  const { persist, calls: persistCalls } = stubPersist();
  const outcome = await sendStaffImage(
    whatsappConv,
    { imageUrl: "https://cdn.example.com/a.jpg", caption: "দেখুন" },
    { reader: fullReader, fetchImpl, persist, isInboxEnabled: () => true },
  );
  assert.equal(outcome.status, "sent");
  assert.equal(persistCalls.length, 1);
  assert.equal(persistCalls[0]?.kind, "IMAGE");
  assert.equal(persistCalls[0]?.attachmentUrl, "https://cdn.example.com/a.jpg");
  assert.equal(persistCalls[0]?.externalMessageId, "wamid.out.1");
  assert.equal(persistCalls[0]?.body, "দেখুন");
});

test("sendStaffImage: Messenger caption follow-up failure -> sent + warning, one row", async () => {
  let call = 0;
  const { fetchImpl } = mockFetch(() => {
    call += 1;
    return call === 1
      ? jsonResponse({ message_id: "m-img-1" })
      : jsonResponse({ error: { message: "window closed", code: 10 } }, 400);
  });
  const { persist, calls: persistCalls } = stubPersist();
  const outcome = await sendStaffImage(
    messengerConv,
    { imageUrl: "https://cdn.example.com/a.jpg", caption: "ক্যাপশন" },
    { reader: fullReader, fetchImpl, persist, isInboxEnabled: () => true },
  );
  assert.equal(outcome.status, "sent");
  if (outcome.status === "sent") assert.match(outcome.warning ?? "", /caption/);
  assert.equal(persistCalls.length, 1);
  const meta = persistCalls[0]?.metaJson as { image: { captionDelivered: boolean } };
  assert.equal(meta.image.captionDelivered, false);
});

test("sendProductCard: unknown variant -> VARIANT_NOT_FOUND before any fetch", async () => {
  const { fetchImpl, calls } = mockFetch(() => jsonResponse({ message_id: "x" }));
  const { persist, calls: persistCalls } = stubPersist();
  await assert.rejects(
    sendProductCard(
      messengerConv,
      "var-unknown",
      { baseUrl: "https://shop.example.com" },
      {
        reader: fullReader,
        fetchImpl,
        persist,
        isInboxEnabled: () => true,
        findVariant: async () => null,
      },
    ),
    (err: unknown) => err instanceof MediaProfileError && err.code === "VARIANT_NOT_FOUND",
  );
  assert.equal(calls.length, 0);
  assert.equal(persistCalls.length, 0);
});

function variantRow() {
  return {
    id: "var-1",
    sku: "WATCH-BRN-42",
    pricePoisha: 125050,
    compareAtPoisha: null,
    imageUrl: null,
    attributes: { color: "Brown", size: "42mm" },
    product: {
      id: "prod-1",
      slug: "leather-watch",
      titleBn: "চামড়ার ঘড়ি",
      titleEn: "Leather Watch",
      ogImage: null,
      images: [{ url: "https://cdn.example.com/watch.jpg" }],
    },
  };
}

test("sendProductCard: provider error -> 502-class throw, NOTHING persisted (audit High)", async () => {
  const { fetchImpl } = mockFetch(() =>
    jsonResponse({ error: { message: "Template not allowed", code: 100 } }, 400),
  );
  const { persist, calls: persistCalls } = stubPersist();
  await assert.rejects(
    sendProductCard(
      messengerConv,
      "var-1",
      { baseUrl: "https://shop.example.com" },
      {
        reader: fullReader,
        fetchImpl,
        persist,
        isInboxEnabled: () => true,
        findVariant: async () => variantRow(),
      },
    ),
    (err: unknown) => err instanceof MetaSendError && err.code === "META_100",
  );
  assert.equal(persistCalls.length, 0);
});

test("sendProductCard: success persists exactly one PRODUCT_CARD row from catalog data", async () => {
  const { fetchImpl, calls } = mockFetch(() => jsonResponse({ message_id: "m-card-1" }));
  const { persist, calls: persistCalls } = stubPersist();
  const outcome = await sendProductCard(
    messengerConv,
    "var-1",
    { baseUrl: "https://shop.example.com" },
    {
      reader: fullReader,
      fetchImpl,
      persist,
      isInboxEnabled: () => true,
      findVariant: async () => variantRow(),
    },
  );
  assert.equal(outcome.status, "sent");
  assert.equal(calls.length, 1);
  assert.equal(persistCalls.length, 1);
  assert.equal(persistCalls[0]?.kind, "PRODUCT_CARD");
  assert.equal(persistCalls[0]?.refId, "var-1");
  assert.equal(persistCalls[0]?.externalMessageId, "m-card-1");
  assert.equal(persistCalls[0]?.attachmentUrl, "https://cdn.example.com/watch.jpg");
  assert.match(persistCalls[0]?.body ?? "", /https:\/\/shop\.example\.com\/product\/leather-watch/);
});

test("sendProductCard: unconfigured -> queued with resolved card, nothing persisted", async () => {
  const { fetchImpl, calls } = mockFetch(() => jsonResponse({ message_id: "x" }));
  const { persist, calls: persistCalls } = stubPersist();
  const outcome = await sendProductCard(
    whatsappConv,
    "var-1",
    { baseUrl: "https://shop.example.com" },
    {
      reader: emptyReader,
      fetchImpl,
      persist,
      isInboxEnabled: () => true,
      findVariant: async () => variantRow(),
    },
  );
  assert.equal(outcome.status, "queued");
  assert.equal(outcome.card?.pricePoisha, 125050);
  assert.equal(calls.length, 0);
  assert.equal(persistCalls.length, 0);
});

test("send paths: flag OFF -> FEATURE_LOCKED, never queued", async () => {
  await assert.rejects(
    sendStaffImage(
      messengerConv,
      { imageUrl: "https://cdn.example.com/a.jpg" },
      { reader: fullReader, isInboxEnabled: () => false },
    ),
    (err: unknown) => err instanceof MetaSendError && err.code === "FEATURE_LOCKED",
  );
});

/* ---------------------------------------------------------------- */
/* Profile                                                           */
/* ---------------------------------------------------------------- */

test("fetchSenderProfile: Messenger name/profile_pic; WhatsApp unsupported; unconfigured honest", async () => {
  const { fetchImpl, calls } = mockFetch(() =>
    jsonResponse({ name: "Rahim Uddin", profile_pic: "https://cdn.example.com/p.jpg" }),
  );
  const ok = await fetchSenderProfile("MESSENGER", "psid-1", {
    reader: fullReader,
    fetchImpl,
  });
  assert.deepEqual(ok, {
    status: "ok",
    channel: "MESSENGER",
    externalUserId: "psid-1",
    name: "Rahim Uddin",
    avatarUrl: "https://cdn.example.com/p.jpg",
  });
  assert.match(calls[0]?.url ?? "", /fields=name,profile_pic/);

  const wa = await fetchSenderProfile("WHATSAPP", "8801712345678", {
    reader: fullReader,
    fetchImpl,
  });
  assert.equal(wa.status, "unsupported");

  const unconfigured = await fetchSenderProfile("INSTAGRAM", "igsid-1", {
    reader: emptyReader,
    fetchImpl,
  });
  assert.equal(unconfigured.status, "not_configured");
});

test("refreshConversationProfile: placeholder name replaced, real name kept", async () => {
  const patches: unknown[] = [];
  const store = {
    findConversation: async () => ({
      id: "conv-1",
      channel: "MESSENGER",
      externalThreadId: "psid-1",
      externalUserId: null,
      customerName: "Messenger customer",
      avatarUrl: null,
    }),
    updateConversation: async (_id: string, patch: unknown) => {
      patches.push(patch);
    },
  };
  const { fetchImpl } = mockFetch(() =>
    jsonResponse({ name: "Rahim Uddin", profile_pic: "https://cdn.example.com/p.jpg" }),
  );
  const result = await refreshConversationProfile("conv-1", {
    reader: fullReader,
    fetchImpl,
    store,
  });
  assert.equal(result.status, "updated");
  assert.deepEqual(patches[0], {
    customerName: "Rahim Uddin",
    avatarUrl: "https://cdn.example.com/p.jpg",
    externalUserId: "psid-1",
  });
  assert.equal(isPlaceholderCustomerName("Rahim Uddin"), false);
  assert.equal(isPlaceholderCustomerName("Messenger customer"), true);
  assert.equal(isPlaceholderCustomerName(null), true);
});

/* ---------------------------------------------------------------- */
/* Phone normalize + link customer                                   */
/* ---------------------------------------------------------------- */

test("resolvePhoneMatch: all BD spellings normalize to one match set, masked outward", () => {
  for (const raw of ["01712345678", "+8801712345678", "8801712345678", "01712-345 678"]) {
    const match = resolvePhoneMatch(raw);
    assert.equal(match?.normalized, "+8801712345678", raw);
    assert.deepEqual(match?.candidates, [
      "+8801712345678",
      "8801712345678",
      "01712345678",
    ]);
    assert.equal(match?.masked, "+8801******78");
    assert.ok(!match?.masked.includes("712345"));
  }
  assert.equal(resolvePhoneMatch("01212345678"), null); // invalid operator prefix
  assert.equal(resolvePhoneMatch("12345"), null);
  assert.equal(resolvePhoneMatch(""), null);
});

test("linkCustomerToConversation: phone match sets customerId, returns masked only", async () => {
  const updates: unknown[] = [];
  const store = {
    findConversation: async () => ({ id: "conv-1", customerName: "WhatsApp customer" }),
    findCustomerById: async () => null,
    findCustomerByPhones: async (candidates: string[]) => {
      assert.ok(candidates.includes("+8801712345678"));
      return { id: "cust-1", name: "Rahim Uddin", phone: "+8801712345678" };
    },
    updateConversation: async (_id: string, patch: unknown) => {
      updates.push(patch);
    },
  };
  const result = await linkCustomerToConversation(
    "conv-1",
    { phone: "01712345678" },
    { store },
  );
  assert.equal(result.customerId, "cust-1");
  assert.equal(result.phoneMasked, "+8801******78");
  assert.equal(result.matchedBy, "phone");
  assert.deepEqual(updates[0], {
    customerId: "cust-1",
    customerPhoneMasked: "+8801******78",
    customerName: "Rahim Uddin",
  });
});

test("linkCustomerToConversation: invalid phone / no match / both inputs rejected", async () => {
  const store = {
    findConversation: async () => ({ id: "conv-1", customerName: "Rahim" }),
    findCustomerById: async () => null,
    findCustomerByPhones: async () => null,
    updateConversation: async () => {},
  };
  await assert.rejects(
    linkCustomerToConversation("conv-1", { phone: "999" }, { store }),
    (err: unknown) => err instanceof MediaProfileError && err.code === "INVALID_PHONE",
  );
  await assert.rejects(
    linkCustomerToConversation("conv-1", { phone: "01712345678" }, { store }),
    (err: unknown) => err instanceof MediaProfileError && err.code === "CUSTOMER_NOT_FOUND",
  );
  await assert.rejects(
    linkCustomerToConversation(
      "conv-1",
      { customerId: "cust-1", phone: "01712345678" },
      { store },
    ),
    (err: unknown) => err instanceof MediaProfileError && err.code === "INVALID_INPUT",
  );
});
