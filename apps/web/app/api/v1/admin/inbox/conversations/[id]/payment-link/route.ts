import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { getConversationDb } from "@/inbox/store";
import { MetaSendError, sendStaffReply } from "@/inbox/send";
import { isWithin24h, resolveLastInboundAtDb, windowExpiresAt } from "@/inbox/templates";
import { createPaymentLink, paymentLinkStore } from "@/bd/payment-link";
import { SandboxOrderNotFoundError } from "@/integrations/sandbox/db-store";
import { emiCollectionBlockForOrderRef } from "@/payments/emi/order-db";

// Payment link from an inbox conversation — W4 (audit gap: payment
// links existed but were not wired into the inbox).
// Guard: customers.edit + module.f_commerce (OFF -> 403 FEATURE_LOCKED).
// Sending a pay link is a customer write, same as a reply; creating
// the link itself reuses src/bd/payment-link.ts unchanged.
//
// Body: {amountPoisha?, purpose?, orderId, ttlMinutes?}
// - orderId (id or orderNo) is REQUIRED: a payment link is an FK to a
//   real Order (settlement credits that order), so a chat with no
//   order yet must convert-to-order first -> 422 ORDER_REQUIRED.
// - amountPoisha is integer poisha; when omitted it defaults to the
//   order's totalPoisha. purpose defaults to "cod_advance".
// - The URL is built on NEXT_PUBLIC_APP_URL (request origin fallback)
//   — NOT the payment-link module's example.invalid default.
// - Send: inside the 24h window the link text goes through
//   sendStaffReply (real channel send) and persists as
//   kind=PAYMENT_LINK, deliveryStatus=SENT. Outside the window, on an
//   unconfigured channel, or on provider rejection the link is still
//   created and returned with sent:false + an honest reason, so staff
//   can copy/send it another way — never labelled sent when it was not.
// - metaJson carries {paymentLinkId, orderId, amountPoisha, purpose}
//   and deliberately NOT the URL: the plain token exists once in this
//   response and in the message body the customer received; the
//   payment_links table stores only its SHA-256 hash (module rule).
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

const paymentLinkSchema = z.object({
  // Integer poisha only; capped at the Postgres Int range.
  amountPoisha: z.number().int().positive().max(2_147_483_647).optional(),
  purpose: z.string().min(1).max(100).optional(),
  orderId: z.string().min(1).max(200).optional(),
  ttlMinutes: z.number().int().min(5).max(60 * 24 * 30).optional(),
});

function formatTaka(amountPoisha: number): string {
  const taka = amountPoisha / 100;
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: amountPoisha % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(taka);
  return `৳${formatted}`;
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const parsed = paymentLinkSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BODY",
          message: "Expected {amountPoisha? (integer poisha), purpose?, orderId, ttlMinutes?}.",
          details: parsed.error.issues,
        },
      },
      { status: 400 },
    );
  }
  if (!parsed.data.orderId) {
    return NextResponse.json(
      {
        error: {
          code: "ORDER_REQUIRED",
          message:
            "A payment link must belong to an order — convert this chat to an order first, then send its payment link. / পেমেন্ট লিংক অর্ডারের সঙ্গে যুক্ত থাকতে হয় — আগে চ্যাট থেকে অর্ডার তৈরি করুন।",
        },
      },
      { status: 422 },
    );
  }

  let conversation;
  let lastInboundAt: Date | null;
  try {
    const [found, row] = await Promise.all([
      getConversationDb(params.id),
      prisma.inboxConversation.findUnique({
        where: { id: params.id },
        select: { lastInboundAt: true },
      }),
    ]);
    if (!found || !row) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Conversation not found." } },
        { status: 404 },
      );
    }
    conversation = found.conversation;
    lastInboundAt = await resolveLastInboundAtDb(params.id, row.lastInboundAt);
  } catch {
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
      { status: 503 },
    );
  }

  // Amount: explicit poisha wins; otherwise the order total.
  let amountPoisha = parsed.data.amountPoisha;
  if (amountPoisha === undefined) {
    const order = await prisma.order
      .findFirst({
        where: { OR: [{ id: parsed.data.orderId }, { orderNo: parsed.data.orderId }] },
        select: { totalPoisha: true },
      })
      .catch(() => null);
    if (!order) {
      return NextResponse.json(
        { error: { code: "ORDER_NOT_FOUND", message: "Order not found for this payment link." } },
        { status: 400 },
      );
    }
    amountPoisha = order.totalPoisha;
    if (!Number.isInteger(amountPoisha) || amountPoisha <= 0) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_AMOUNT",
            message: "Order total is zero — pass an explicit amountPoisha for the link.",
          },
        },
        { status: 422 },
      );
    }
  }

  // EMI W4: never send a payment link that would collect an EMI
  // principal outside the gateway EMI session (or double-collect a
  // chosen plan). Staff re-initiate from the order's EMI panel.
  const emiBlock = await emiCollectionBlockForOrderRef(parsed.data.orderId);
  if (emiBlock) {
    return NextResponse.json(
      { error: { code: emiBlock.code, message: `${emiBlock.copy.bn} / ${emiBlock.copy.en}` } },
      { status: 409 },
    );
  }

  const baseUrl = (
    process.env.NEXT_PUBLIC_APP_URL ?? new URL(req.url).origin
  ).replace(/\/$/, "");
  const created = createPaymentLink({
    orderId: parsed.data.orderId,
    amountPoisha,
    purpose: parsed.data.purpose ?? "cod_advance",
    ttlMinutes: parsed.data.ttlMinutes ?? 60 * 48,
    baseUrl,
  });
  try {
    await paymentLinkStore.add(created.record);
  } catch (err) {
    if (err instanceof SandboxOrderNotFoundError) {
      return NextResponse.json(
        { error: { code: "ORDER_NOT_FOUND", message: "Order not found for this payment link." } },
        { status: 400 },
      );
    }
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Payment link could not be saved." } },
      { status: 503 },
    );
  }

  const purpose = parsed.data.purpose ?? "cod_advance";
  const text =
    `আসসালামু আলাইকুম! আপনার পেমেন্ট লিংক (${formatTaka(amountPoisha)}): ${created.url}\n` +
    `লিংকে ক্লিক করে পেমেন্ট সম্পন্ন করুন। ধন্যবাদ!`;
  const within24h = isWithin24h(lastInboundAt);
  const paymentLink = {
    id: created.record.id,
    orderId: created.record.orderId,
    amountPoisha,
    purpose,
    status: created.record.status,
    expiresAt: created.record.expiresAt,
    // Returned once, for staff to copy when it was not sent in-chat.
    url: created.url,
  };
  const meta = {
    persistence: "database",
    module: "module.f_commerce",
    within24h,
    windowExpiresAt: windowExpiresAt(lastInboundAt),
  };

  if (!within24h) {
    return NextResponse.json(
      {
        data: {
          status: "not_sent",
          sent: false,
          reason: "WINDOW_CLOSED",
          message:
            "24h window is closed, so the link was created but NOT sent in this chat. Copy it and send another way, or send an approved WhatsApp template. / ২৪ ঘণ্টার উইন্ডো বন্ধ — লিংক তৈরি হয়েছে কিন্তু এই চ্যাটে পাঠানো হয়নি।",
          paymentLink,
          copyText: text,
        },
        meta,
      },
      { status: 201 },
    );
  }

  try {
    const outcome = await sendStaffReply(conversation, text, {
      persistOutbound: async (conversationId, input) => {
        const row = await prisma.inboxMessage.create({
          data: {
            conversationId,
            channel: conversation.channel,
            externalMessageId: input.externalMessageId,
            direction: "OUTBOUND",
            kind: "PAYMENT_LINK",
            body: input.text,
            deliveryStatus: "SENT",
            refId: created.record.id,
            metaJson: {
              paymentLinkId: created.record.id,
              orderId: created.record.orderId,
              amountPoisha,
              purpose,
            },
          },
        });
        return {
          id: row.id,
          conversationId: row.conversationId,
          direction: "OUTBOUND" as const,
          // MessageKind (types.ts) has no PAYMENT_LINK yet — the DB row
          // carries the true kind; this view value is for the caller.
          kind: "PAYMENT_LINK" as never,
          text: input.text,
          refId: created.record.id,
          externalMessageId: input.externalMessageId,
          sentAt: row.createdAt.toISOString(),
        };
      },
    });
    if (outcome.status === "queued") {
      return NextResponse.json(
        {
          data: {
            status: "not_sent",
            sent: false,
            reason: "CHANNEL_NOT_CONFIGURED",
            message:
              "Channel is not configured, so the link was created but NOT sent. Copy it and send another way. / চ্যানেল সেটআপ করা নেই — লিংক তৈরি হয়েছে কিন্তু পাঠানো হয়নি।",
            missingFields: outcome.missingFields,
            paymentLink,
            copyText: text,
          },
          meta,
        },
        { status: 201 },
      );
    }
    return NextResponse.json(
      {
        data: {
          status: "sent",
          sent: true,
          message: outcome.message,
          platformMessageId: outcome.platformMessageId,
          paymentLink,
        },
        meta: { ...meta, channelsLive: true },
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof MetaSendError) {
      // Link exists and is usable; only the in-chat send failed.
      return NextResponse.json(
        {
          data: {
            status: "not_sent",
            sent: false,
            reason: err.code === "FEATURE_LOCKED" ? "FEATURE_LOCKED" : "PROVIDER_ERROR",
            message:
              "Payment link created but the in-chat send failed — copy the link and send it another way. / লিংক তৈরি হয়েছে কিন্তু চ্যাটে পাঠানো যায়নি — লিংক কপি করে অন্যভাবে পাঠান।",
            providerError: err.message,
            providerCode: err.code,
            paymentLink,
            copyText: text,
          },
          meta,
        },
        { status: 201 },
      );
    }
    // Provider accepted, local persist failed: it DID reach the customer.
    return NextResponse.json(
      {
        data: {
          status: "sent_not_recorded",
          sent: true,
          recorded: false,
          message:
            "The link was sent to the customer but saving it to the inbox failed. Do not resend blindly. / লিংক গ্রাহকের কাছে গেছে কিন্তু ইনবক্সে সেভ হয়নি — আবার পাঠাবেন না।",
          paymentLink,
        },
        meta,
      },
      { status: 201 },
    );
  }
}
