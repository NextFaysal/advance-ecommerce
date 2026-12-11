import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { getConversationDb } from "@/inbox/store";
import { MetaSendError, sendStaffReply } from "@/inbox/send";
import {
  WaTemplateError,
  clearFollowUpDb,
  isWithin24h,
  resolveFollowUpHours,
  resolveLastInboundAtDb,
  sendWaTemplateMessage,
  setFollowUpDb,
  windowExpiresAt,
} from "@/inbox/templates";

// Conversation follow-up scheduling + nudge — W4 (abandoned/COD
// follow-up from the inbox; audit 2026-12-11 gap 5).
// Guard: module.f_commerce + customers.view (GET) / customers.edit
// (POST). The due list across conversations is
// GET /api/v1/admin/inbox/templates?dueFollowUps=1.
//
// GET -> {followUpAt, lastInboundAt, within24h, windowExpiresAt}
// POST {action:"set", hours? | at?}
//      -> followUpAt = at (ISO) or now + hours; hours defaults to
//         setting f_commerce.follow_up_hours (default 24).
// POST {action:"clear"} -> followUpAt = null.
// POST {action:"send-nudge", body?, templateName?, language?, variables?}
//      -> respects Meta's 24h window, never abuses message tags:
//         inside window: free-form text via sendStaffReply (body
//           defaults to a polite Bangla nudge);
//         outside + WhatsApp + templateName: approved-template send;
//         outside + WhatsApp, no template: 409 WINDOW_CLOSED;
//         outside + Messenger/Instagram: 409 WINDOW_CLOSED (no tag
//           abuse — staff must wait for the customer or use another
//           channel).
//         A successful nudge clears followUpAt; a failed/not-sent
//         nudge leaves it set so the conversation stays due.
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

function notFound() {
  return NextResponse.json(
    { error: { code: "NOT_FOUND", message: "Conversation not found." } },
    { status: 404 },
  );
}

function dbNotReady() {
  return NextResponse.json(
    { error: { code: "DB_NOT_READY", message: "Inbox database is not available." } },
    { status: 503 },
  );
}

const DEFAULT_NUDGE_BODY =
  "আসসালামু আলাইকুম! আপনার অর্ডার/জিজ্ঞাসার ব্যাপারে আমরা অপেক্ষা করছি — কোনো সাহায্য লাগলে জানাবেন। ধন্যবাদ!";

async function loadConversationRow(id: string) {
  const row = await prisma.inboxConversation.findUnique({
    where: { id },
    select: {
      id: true,
      channel: true,
      externalThreadId: true,
      lastInboundAt: true,
      followUpAt: true,
    },
  });
  if (!row) return null;
  return { ...row, lastInboundAt: await resolveLastInboundAtDb(row.id, row.lastInboundAt) };
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  let row;
  try {
    row = await loadConversationRow(params.id);
  } catch {
    return dbNotReady();
  }
  if (!row) return notFound();
  return NextResponse.json({
    data: {
      conversationId: row.id,
      channel: row.channel,
      followUpAt: row.followUpAt ? row.followUpAt.toISOString() : null,
      lastInboundAt: row.lastInboundAt ? row.lastInboundAt.toISOString() : null,
      within24h: isWithin24h(row.lastInboundAt),
      windowExpiresAt: windowExpiresAt(row.lastInboundAt),
    },
    meta: { persistence: "database", module: "module.f_commerce" },
  });
}

const followUpSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set"),
    hours: z.number().positive().max(24 * 30).optional(),
    at: z.string().datetime().optional(),
  }),
  z.object({ action: z.literal("clear") }),
  z.object({
    action: z.literal("send-nudge"),
    body: z.string().min(1).max(4000).optional(),
    templateName: z.string().min(1).max(512).optional(),
    language: z.string().min(2).max(10).optional(),
    variables: z.array(z.string().max(1000)).max(20).optional(),
  }),
]);

export async function POST(req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const parsed = followUpSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BODY",
          message:
            'Expected {action:"set", hours?|at?} | {action:"clear"} | {action:"send-nudge", body?, templateName?, language?, variables?}.',
          details: parsed.error.issues,
        },
      },
      { status: 400 },
    );
  }

  let row;
  try {
    row = await loadConversationRow(params.id);
  } catch {
    return dbNotReady();
  }
  if (!row) return notFound();

  const meta = { persistence: "database", module: "module.f_commerce" };

  if (parsed.data.action === "set") {
    const hours = parsed.data.hours ?? (await resolveFollowUpHours());
    const followUpAt = parsed.data.at
      ? new Date(parsed.data.at)
      : new Date(Date.now() + hours * 60 * 60 * 1000);
    const saved = await setFollowUpDb(params.id, followUpAt).catch(() => null);
    if (!saved) return dbNotReady();
    return NextResponse.json({
      data: { status: "scheduled", conversationId: saved.id, followUpAt: saved.followUpAt },
      meta,
    });
  }

  if (parsed.data.action === "clear") {
    const cleared = await clearFollowUpDb(params.id).catch(() => false);
    if (!cleared) return dbNotReady();
    return NextResponse.json({
      data: { status: "cleared", conversationId: params.id, followUpAt: null },
      meta,
    });
  }

  // send-nudge
  const within24h = isWithin24h(row.lastInboundAt);
  const windowMeta = {
    ...meta,
    within24h,
    windowExpiresAt: windowExpiresAt(row.lastInboundAt),
  };

  if (!within24h) {
    if (row.channel === "WHATSAPP" && parsed.data.templateName) {
      try {
        const outcome = await sendWaTemplateMessage({
          conversation: row,
          templateName: parsed.data.templateName,
          language: parsed.data.language,
          variables: parsed.data.variables ?? [],
        });
        await clearFollowUpDb(params.id).catch(() => false);
        return NextResponse.json({
          data: {
            status: "sent",
            sent: true,
            via: "template",
            message: outcome.message,
            platformMessageId: outcome.platformMessageId,
            followUpAt: null,
          },
          meta: windowMeta,
        });
      } catch (err) {
        if (err instanceof WaTemplateError) {
          const status =
            err.code === "TEMPLATE_NOT_FOUND"
              ? 404
              : err.code === "INVALID_VARIABLES"
                ? 422
                : err.code === "PERSIST_FAILED"
                  ? 500
                  : err.code === "TEMPLATE_NOT_APPROVED" || err.code === "NOT_CONFIGURED"
                    ? 409
                    : 502;
          return NextResponse.json(
            {
              error: {
                code: status === 502 ? "PROVIDER_SEND_FAILED" : err.code,
                message: err.message,
                details: {
                  providerCode: err.code,
                  ...(err.missingFields ? { missingFields: err.missingFields } : {}),
                },
              },
            },
            { status },
          );
        }
        return dbNotReady();
      }
    }
    return NextResponse.json(
      {
        error: {
          code: "WINDOW_CLOSED",
          message:
            row.channel === "WHATSAPP"
              ? "24h window is closed — a free-form nudge cannot be sent. Choose an approved WhatsApp template (templateName) instead. / ২৪ ঘণ্টার উইন্ডো বন্ধ — সাধারণ বার্তা পাঠানো যাবে না। APPROVED WhatsApp টেমপ্লেট বেছে নিন।"
              : "24h window is closed — this channel has no template path, so the nudge cannot be sent until the customer writes again. / ২৪ ঘণ্টার উইন্ডো বন্ধ — গ্রাহক আবার বার্তা না দিলে এই চ্যানেলে নাজ পাঠানো যাবে না।",
          details: { channel: row.channel, windowExpiresAt: windowMeta.windowExpiresAt },
        },
      },
      { status: 409 },
    );
  }

  // Inside the window: free-form text.
  let conversation;
  try {
    const found = await getConversationDb(params.id);
    if (!found) return notFound();
    conversation = found.conversation;
  } catch {
    return dbNotReady();
  }
  try {
    const outcome = await sendStaffReply(
      conversation,
      parsed.data.body ?? DEFAULT_NUDGE_BODY,
    );
    if (outcome.status === "queued") {
      return NextResponse.json({
        data: {
          status: "not_sent",
          sent: false,
          reason: "CHANNEL_NOT_CONFIGURED",
          message:
            "Channel is not configured — the nudge was NOT sent and the follow-up stays due. / চ্যানেল সেটআপ করা নেই — নাজ পাঠানো হয়নি, ফলো-আপ বাকি আছে।",
          missingFields: outcome.missingFields,
          followUpAt: row.followUpAt ? row.followUpAt.toISOString() : null,
        },
        meta: windowMeta,
      });
    }
    await clearFollowUpDb(params.id).catch(() => false);
    return NextResponse.json({
      data: {
        status: "sent",
        sent: true,
        via: "text",
        message: outcome.message,
        platformMessageId: outcome.platformMessageId,
        followUpAt: null,
      },
      meta: { ...windowMeta, channelsLive: true },
    });
  } catch (err) {
    if (err instanceof MetaSendError && err.code === "FEATURE_LOCKED") return locked();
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
            "Meta accepted the nudge but saving it to the inbox failed. Check the channel before resending to avoid a duplicate.",
        },
      },
      { status: 500 },
    );
  }
}
