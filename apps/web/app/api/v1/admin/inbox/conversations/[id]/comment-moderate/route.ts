import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { getSetting } from "@/lib/settings";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { CommentSendError, moderateComment } from "@/inbox/comments";

// Facebook comment moderation — W3 (inbox F-commerce programme).
// Guard: RBAC customers.edit + module.f_commerce (OFF -> 403
// FEATURE_LOCKED), same as comment-reply.
//
// Body: { action: "hide" | "unhide" | "delete", commentId?: string }
//   hide/unhide -> Graph POST /{comment_id} { is_hidden }
//   delete      -> Graph DELETE /{comment_id}
//   commentId omitted -> the latest inbound comment in the thread.
// metaJson.moderation is written only AFTER Meta accepts, so the
// inbox never claims a comment is hidden/deleted while it is still
// public. Not configured -> 200 { data: { status: "queued", ... } }
// (nothing fetched, nothing marked — same contract as reply routes).
// Meta rejects -> 502 with Meta's own message, nothing changed.
function locked() {
  return NextResponse.json(
    { error: { code: "FEATURE_LOCKED", message: "F-commerce inbox is locked for this install (module.f_commerce is OFF). / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF)।" } },
    { status: 403 },
  );
}

const bodySchema = z.object({
  action: z.enum(["hide", "unhide", "delete"]),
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
      { error: { code: "INVALID_BODY", message: "action (hide|unhide|delete) is required." } },
      { status: 400 },
    );
  }

  try {
    const outcome = await moderateComment(
      {
        conversationId: params.id,
        action: parsed.data.action,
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
        status: "done",
        action: outcome.action,
        commentId: outcome.commentId,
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
      if (err.code === "NOT_COMMENT_CONVERSATION") {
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
            "Meta may have applied the moderation but saving it to the inbox failed. Check the post before retrying.",
        },
      },
      { status: 500 },
    );
  }
}
