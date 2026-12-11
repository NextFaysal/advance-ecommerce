import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { getConversationDb } from "@/inbox/store";
import { MetaSendError } from "@/inbox/send";
import { isPublicHttpsUrl, sendStaffImage } from "@/inbox/media-profile";
import { INBOX_CHANNELS } from "@/inbox/types";

// Send an image on an inbox conversation — W6 (audit gap: image
// sending was missing). Guard: customers.edit + module.f_commerce
// (OFF -> 403 FEATURE_LOCKED).
//
// Body: {imageUrl, caption?} — imageUrl must be a public https URL
// Meta can fetch (media-library asset URL or any public CDN URL).
// Behaviour (src/inbox/media-profile.ts sendStaffImage):
// - channel configured -> Graph attachment image (Messenger/IG) or
//   WhatsApp image-by-link with native caption; Messenger/IG
//   captions go as a follow-up text (no native caption there) and
//   a caption failure returns status:"sent" + warning, honestly.
// - provider success persists ONE kind=IMAGE row with
//   attachmentUrl/attachmentType and the platform message id;
//   provider failure -> 502 with Meta's message, nothing persisted.
// - channel not configured -> 200 {status:"queued"}, nothing
//   persisted, no API called (honest not-sent).
function locked() {
  return NextResponse.json(
    {
      error: {
        code: "FEATURE_LOCKED",
        message:
          "F-commerce inbox is locked for this install (module.f_commerce is OFF). / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF)।",
      },
    },
    { status: 403 },
  );
}

const imageSchema = z
  .object({
    imageUrl: z.string().trim().min(1).max(2048),
    caption: z.string().trim().max(1024).optional(),
  })
  .strict();

export async function POST(req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const parsed = imageSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !isPublicHttpsUrl(parsed.data.imageUrl)) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BODY",
          message:
            "Expected {imageUrl (public https URL), caption? (max 1024 chars)}. / ছবির লিংক অবশ্যই পাবলিক https:// হতে হবে।",
        },
      },
      { status: 400 },
    );
  }

  let conversation;
  try {
    const found = await getConversationDb(params.id);
    if (!found) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Conversation not found." } },
        { status: 404 },
      );
    }
    conversation = found.conversation;
  } catch {
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
      { status: 503 },
    );
  }
  if (!INBOX_CHANNELS.includes(conversation.channel)) {
    return NextResponse.json(
      {
        error: {
          code: "CHANNEL_NOT_SUPPORTED",
          message:
            "Images cannot be sent on this conversation type — use a private reply to open a Messenger thread first.",
        },
      },
      { status: 422 },
    );
  }

  try {
    const outcome = await sendStaffImage(conversation, {
      imageUrl: parsed.data.imageUrl,
      caption: parsed.data.caption ?? null,
    });
    if (outcome.status === "queued") {
      return NextResponse.json({
        data: {
          status: "queued",
          sent: false,
          reason: outcome.reason,
          missingFields: outcome.missingFields,
        },
        meta: { persistence: "database", module: "module.f_commerce", channelsLive: false },
      });
    }
    return NextResponse.json({
      data: {
        status: "sent",
        sent: true,
        message: outcome.message,
        platformMessageId: outcome.platformMessageId,
        ...(outcome.warning ? { warning: outcome.warning } : {}),
      },
      meta: { persistence: "database", module: "module.f_commerce", channelsLive: true },
    });
  } catch (err) {
    if (err instanceof MetaSendError && err.code === "FEATURE_LOCKED") {
      return locked();
    }
    if (err instanceof MetaSendError && err.code === "INVALID_IMAGE_URL") {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: 400 },
      );
    }
    if (err instanceof MetaSendError) {
      return NextResponse.json(
        {
          error: {
            code: "PROVIDER_SEND_FAILED",
            message: err.message,
            details: { providerCode: err.code, channel: err.channel },
          },
        },
        { status: 502 },
      );
    }
    return NextResponse.json(
      {
        error: {
          code: "PERSIST_FAILED",
          message:
            "Meta accepted the image but saving it to the inbox failed. Check the channel before resending to avoid a duplicate.",
        },
      },
      { status: 500 },
    );
  }
}
