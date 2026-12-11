import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { z } from "zod";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { getConversationDb } from "@/inbox/store";
import { MetaSendError, sendStaffReply } from "@/inbox/send";
import { recordSendAttempts, sendWithRetry } from "@/inbox/delivery";

// Staff reply on an inbox conversation — doc 22 ADV-6 part 2.
// Guard: RBAC customers.edit (sending a message to a customer is a
// WRITE — customers.view alone must not suffice, audit F6) + the
// module.f_commerce feature flag (OFF -> 403 FEATURE_LOCKED).
//
// Behaviour by channel configuration (Settings meta.* keys, read
// server-side only — no token ever appears in any response):
// - Channel CONFIGURED -> real send via src/inbox/send.ts. Provider
//   success persists an OUTBOUND InboxMessage carrying the platform
//   message id and returns it; provider failure -> 502 with the
//   provider's own error message and NOTHING persisted as sent;
//   provider success + local persist failure -> 500 PERSIST_FAILED
//   (the message DID leave — staff are told to check the channel
//   before resending, so nobody double-sends blind).
// - Flag OFF -> 403 FEATURE_LOCKED (checked here AND again inside
//   sendStaffReply, W1): never queued, never fake-sent.
// - Channel NOT configured -> 200 { status: "queued" }: the pre-ADV-6
//   honest demo behaviour, unchanged. Nothing is persisted and no API
//   is called; the client keeps the reply as a page-state intent
//   labelled "কিউ করা — পাঠানো হয়নি".
//
// Retry (W7): transient provider failures (network / HTTP 5xx / Meta
// internal-error codes 1+2) retry in-process, up to 2 retries with
// backoff — there is no BullMQ worker in this install to queue to,
// and a queue nobody consumes would be a fake "will retry" (see
// src/inbox/delivery.ts). 4xx provider rejects never retry.
// sendStaffReply persists ONLY after provider success, so a
// success-after-retry persists exactly one row; its sendAttempts +
// deliveryStatus=SENT are stamped after. Final failure -> 502 with
// attempts in details and NOTHING persisted: a FAILED row is ready
// in delivery.ts (persistFailedSend) but deliberately not written
// until the inbox UI renders deliveryStatus — today it would render
// as an ordinary sent bubble, i.e. fake-sent. A persist failure
// after provider success (non-MetaSendError) is never retried.
function locked() {
  return NextResponse.json(
    { error: { code: "FEATURE_LOCKED", message: "F-commerce inbox is locked for this install (module.f_commerce is OFF). / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF)।" } },
    { status: 403 },
  );
}

const replySchema = z.object({
  text: z.string().min(1).max(4000),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.edit");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const parsed = replySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_BODY", message: "A non-empty reply text (max 4000 chars) is required." } },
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

  const attempt = await sendWithRetry(
    () => sendStaffReply(conversation, parsed.data.text),
    {
      onRetry: ({ attempt: n, classification }) => {
        console.error(
          `[inbox-delivery] staff reply transient failure conversation=${conversation.id} attempt=${n} code=${classification.code} — retrying`,
        );
      },
    },
  );
  try {
    if (!attempt.ok) throw attempt.error;
    const outcome = attempt.value;
    if (outcome.status === "queued") {
      return NextResponse.json({
        data: { status: "queued", reason: outcome.reason, missingFields: outcome.missingFields },
        meta: { persistence: "database", module: "module.f_commerce", channelsLive: false },
      });
    }
    // Bookkeeping only — the message is sent + persisted; a failure
    // here must not turn success into an error response.
    await recordSendAttempts(outcome.message.id, attempt.attempts).catch((err: unknown) => {
      console.error(
        `[inbox-delivery] sendAttempts stamp failed message=${outcome.message.id}: ${
          err instanceof Error ? err.message : "unknown error"
        }`,
      );
    });
    return NextResponse.json({
      data: { status: "sent", message: outcome.message, attempts: attempt.attempts },
      meta: { persistence: "database", module: "module.f_commerce", channelsLive: true },
    });
  } catch (err) {
    if (err instanceof MetaSendError && err.code === "FEATURE_LOCKED") {
      // Flag flipped OFF between the route check and the send (or the
      // send layer's own gate fired): honest 403, not a provider 502.
      return locked();
    }
    if (err instanceof MetaSendError) {
      return NextResponse.json(
        {
          error: {
            code: "PROVIDER_SEND_FAILED",
            message: err.message,
            details: {
              providerCode: err.code,
              channel: err.channel,
              attempts: attempt.attempts,
              retryable: !attempt.ok && attempt.classification.retryable,
            },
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
            "Meta accepted the message but saving it to the inbox failed. Check the channel before resending to avoid a duplicate.",
        },
      },
      { status: 500 },
    );
  }
}
