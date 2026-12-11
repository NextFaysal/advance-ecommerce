import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { getSetting } from "@/lib/settings";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { CommentSendError, sendCommentReply } from "@/inbox/comments";

// Staff reply to a Facebook comment — W3 (inbox F-commerce programme).
// Guard: RBAC customers.edit (sending to a customer is a WRITE, same
// as the message reply route) + module.f_commerce (OFF -> 403
// FEATURE_LOCKED, never queued, never fake-sent).
//
// Body: { mode: "private" | "public", body: string, commentId?: string }
//   private -> Graph POST /{comment_id}/private_replies; the outbound
//              row stays in this FACEBOOK_COMMENT conversation as
//              kind TEXT + metaJson.privateReply=true.
//   public  -> Graph POST /{comment_id}/comments; persisted as kind
//              COMMENT with the new comment id.
//   commentId omitted -> the latest inbound comment in the thread.
// Responses mirror the reply route's honesty contract:
//   configured + Meta accepts -> 200 { data: { status: "sent", mode,
//     platformId, message } }
//   not configured -> 200 { data: { status: "queued", reason,
//     missingFields } } — nothing fetched, nothing persisted.
//   Meta rejects -> 502 PROVIDER_SEND_FAILED with Meta's own message,
//     nothing persisted. Wrong conversation/comment -> 404/422.
function locked() {
  return NextResponse.json(
    { error: { code: "FEATURE_LOCKED", message: "F-commerce inbox is locked for this install (module.f_commerce is OFF). / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF)।" } },
    { status: 403 },
  );
}

const bodySchema = z.object({
  mode: z.enum(["private", "public"]),
  body: z.string().min(1).max(4000),
  commentId: z.string().min(1).max(200).optional(),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_BODY", message: "mode (private|public) and a non-empty body (max 4000 chars) are required." } },
      { status: 400 },
    );
  }

  try {
    const outcome = await sendCommentReply(
      {
        conversationId: params.id,
        mode: parsed.data.mode,
        body: parsed.data.body,
        commentId: parsed.data.commentId,
      },
      { reader: { getSetting } },
    );
    if (outcome.status === "queued") {
      return NextResponse.json({
        data: { status: "queued", reason: outcome.reason, missingFields: outcome.missingFields },
        meta: { persistence: "database", module: "module.f_commerce", channelsLive: false },
      });
    }
    return NextResponse.json({
      data: {
        status: "sent",
        mode: outcome.mode,
        platformId: outcome.platformId,
        message: outcome.message,
      },
      meta: { persistence: "database", module: "module.f_commerce", channelsLive: true },
    });
  } catch (err) {
    if (err instanceof CommentSendError) {
      if (err.code === "FEATURE_LOCKED") return locked();
      if (err.code === "CONVERSATION_NOT_FOUND" || err.code === "COMMENT_NOT_FOUND") {
        return NextResponse.json(
          { error: { code: "NOT_FOUND", message: err.message } },
          { status: 404 },
        );
      }
      if (err.code === "NOT_COMMENT_CONVERSATION" || err.code === "EMPTY_MESSAGE") {
        return NextResponse.json(
          { error: { code: err.code, message: err.message } },
          { status: 422 },
        );
      }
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
            "Meta may have accepted the reply but saving it to the inbox failed. Check the post/Messenger before resending to avoid a duplicate.",
        },
      },
      { status: 500 },
    );
  }
}
