import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { getConversationDb } from "@/inbox/store";
import { MetaSendError } from "@/inbox/send";
import { MediaProfileError, sendProductCard } from "@/inbox/media-profile";
import { INBOX_CHANNELS } from "@/inbox/types";

// Product card from an inbox conversation — W6 (audit High fix).
// Guard: customers.edit + module.f_commerce (OFF -> 403 FEATURE_LOCKED).
//
// Body: {variantId} ONLY (.strict() — the old route accepted a
// client-supplied productTitle/productUrl, persisted the card
// BEFORE dispatch, then swallowed provider failures with
// .catch(() => {}), so staff saw a "sent" card the customer never
// received and the thread gained a duplicate text entry on top).
// Now src/inbox/media-profile.ts resolves title/variant/price/
// image/URL from the catalog server-side and:
// - unknown / unsellable variant -> 404 VARIANT_NOT_FOUND;
// - channel not configured -> 200 {status:"queued"} + the resolved
//   card preview, NOTHING persisted (honest not-sent);
// - provider rejection -> 502 PROVIDER_SEND_FAILED with Meta's own
//   message, NOTHING persisted as sent;
// - provider success -> exactly ONE kind=PRODUCT_CARD row carrying
//   the platform message id (generic template on Messenger/IG,
//   image+caption on WhatsApp).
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

const cardSchema = z.object({ variantId: z.string().trim().min(1).max(200) }).strict();

export async function POST(req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const parsed = cardSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BODY",
          message:
            "Expected {variantId} only — title, price, image and URL are resolved from the catalog server-side.",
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
            "Product cards cannot be sent on this conversation type — use a private reply to open a Messenger thread first.",
        },
      },
      { status: 422 },
    );
  }

  const baseUrl = (
    process.env.NEXT_PUBLIC_APP_URL ?? new URL(req.url).origin
  ).replace(/\/$/, "");

  try {
    const outcome = await sendProductCard(conversation, parsed.data.variantId, {
      baseUrl,
    });
    if (outcome.status === "queued") {
      return NextResponse.json({
        data: {
          status: "queued",
          sent: false,
          reason: outcome.reason,
          missingFields: outcome.missingFields,
          card: outcome.card,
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
        card: outcome.card,
      },
      meta: { persistence: "database", module: "module.f_commerce", channelsLive: true },
    });
  } catch (err) {
    if (err instanceof MediaProfileError && err.code === "VARIANT_NOT_FOUND") {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: 404 },
      );
    }
    if (err instanceof MetaSendError && err.code === "FEATURE_LOCKED") {
      return locked();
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
            "Meta accepted the product card but saving it to the inbox failed. Check the channel before resending to avoid a duplicate.",
        },
      },
      { status: 500 },
    );
  }
}
