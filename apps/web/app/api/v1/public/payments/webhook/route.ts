// Public payment webhook (sandbox) — Agent 9.
// POST /api/v1/public/payments/webhook?provider=bkash|nagad|sslcommerz
// Contract (see sandbox/README.md and sandbox/webhook.ts):
//  - The RAW body is read with req.text() and the HMAC signature in the
//    x-webhook-signature header is verified BEFORE anything is applied.
//    Unverified webhooks are logged and rejected with 401, never applied.
//  - The secret comes server-side from Admin Settings (encrypted) if a
//    row exists, otherwise from the local env SANDBOX_WEBHOOK_TEST_SECRET
//    (sandbox testing only). There is no hardcoded secret; with neither
//    configured, every webhook is rejected — that is intentional.
//  - idempotencyKey (header x-idempotency-key or body field) makes a
//    replay return the first result with duplicate:true — a duplicate
//    webhook never applies twice.
//  - Body: { paymentAttemptId, gatewayTransactionId, rawStatus, idempotencyKey? }
//    rawStatus is mapped per provider in sandbox/status-mapping.ts.
// Persistence: DB-backed (2026-10-24) — the mapped status is written to
// the persisted PaymentAttempt + Payment rows in one transaction. The
// webhook attempt log itself stays process-local (no webhook_logs table
// in the schema — see sandbox/store.ts).
import { NextResponse } from "next/server";
import { z } from "zod";
import { processWebhook, WEBHOOK_HEADERS } from "@/integrations/sandbox/webhook";
import { mapPaymentRawStatus } from "@/integrations/sandbox/status-mapping";
import { applyAttemptStatus, findAttemptById } from "@/integrations/sandbox/db-store";
import { markOrderPayment } from "@/orders/repository";
import { SANDBOX_PAYMENT_METHODS } from "@/integrations/sandbox/payment-gateway";
import { getSetting } from "@/lib/settings";

const bodySchema = z.object({
  paymentAttemptId: z.string().min(1),
  gatewayTransactionId: z.string().min(1),
  rawStatus: z.string().min(1),
  idempotencyKey: z.string().min(1).optional(),
});

async function webhookSecret(provider: string): Promise<string | null> {
  try {
    const fromSettings = await getSetting(`payment.${provider}.webhook_secret`);
    if (fromSettings) return fromSettings;
  } catch {
    // Settings/DB not available in a pure sandbox run — fall through to env.
  }
  return process.env.SANDBOX_WEBHOOK_TEST_SECRET ?? null;
}

export async function POST(req: Request) {
  const provider = new URL(req.url).searchParams.get("provider") ?? "";
  if (!(SANDBOX_PAYMENT_METHODS as readonly string[]).includes(provider)) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Unknown or non-sandbox payment provider." } },
      { status: 400 },
    );
  }
  const rawBody = await req.text();
  let body: unknown = {};
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Webhook body must be JSON." } },
      { status: 400 },
    );
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid webhook body." } },
      { status: 400 },
    );
  }
  const idempotencyKey =
    req.headers.get(WEBHOOK_HEADERS.idempotencyKey) ?? parsed.data.idempotencyKey ?? null;
  if (!idempotencyKey) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "An idempotency key is required." } },
      { status: 400 },
    );
  }
  const secret = await webhookSecret(provider);
  const result = await processWebhook({
    channel: "payment",
    provider,
    rawBody,
    signature: req.headers.get(WEBHOOK_HEADERS.signature),
    timestamp: req.headers.get(WEBHOOK_HEADERS.timestamp) ?? undefined,
    idempotencyKey,
    secret,
    apply: async () => {
      // SANDBOX-ONLY GUARD (audit F6): this webhook is the SANDBOX
      // channel — its secret is a sandbox/test secret (Settings
      // webhook_secret or the SANDBOX_WEBHOOK_TEST_SECRET env). It
      // must never mutate a LIVE attempt. Two checks, mirroring the
      // sandbox checkout route's gates:
      //  1. the method's Settings mode must still be "sandbox" (an
      //     admin flipping the method to "live" closes this channel,
      //     exactly like the simulated checkout page);
      //  2. the target attempt must be a sandbox attempt — sandbox
      //     attempt ids are SBX-prefixed by construction
      //     (integrations/sandbox/deterministic.ts) while live
      //     attempts carry live ids in the same table, so a
      //     sandbox-secret-signed payload naming a live attempt id
      //     is refused here even if the gateway ids line up.
      const mode = (await getSetting(`payment.${provider}.mode`)) ?? "sandbox";
      if (mode !== "sandbox") {
        return { applied: false, reason: "method_not_in_sandbox_mode" };
      }
      const attempt = await findAttemptById(parsed.data.paymentAttemptId);
      if (!attempt || attempt.method !== provider) {
        return { applied: false, reason: "attempt_not_found" };
      }
      if (!attempt.attemptId.startsWith("SBX-")) {
        return { applied: false, reason: "not_a_sandbox_attempt" };
      }
      if (attempt.gatewayTransactionId !== parsed.data.gatewayTransactionId) {
        return { applied: false, reason: "transaction_mismatch" };
      }
      const status = mapPaymentRawStatus(provider, parsed.data.rawStatus);
      if (status === null) return { applied: false, reason: "unknown_raw_status" };
      // Writing the mapped status is naturally idempotent: a replayed
      // webhook (after a restart) re-writes the same status, never a
      // second transition.
      await applyAttemptStatus(
        attempt.attemptId,
        status,
        status === "PAID" ? attempt.amountPoisha : status === "FAILED" ? 0 : undefined,
      );
      if (status === "PAID") {
        // Order-paid funnel: the attempt + Payment rows are persisted
        // above; the funnel recomputes the linked Order's payment
        // status from the persisted rows and publishes
        // payment.succeeded on the transition into PAID. A replayed
        // webhook (duplicate key) never reaches apply() again, and
        // the funnel itself is idempotent regardless.
        await markOrderPayment(attempt.orderId, {
          paymentStatus: "PAID",
          source: "payment_webhook",
          reference: idempotencyKey,
        });
      }
      return { applied: true, reason: null };
    },
  });
  return NextResponse.json(
    {
      data: {
        verified: result.verified,
        duplicate: result.duplicate,
        applied: result.applied,
        reason: result.reason,
      },
      meta: { sandbox: true },
    },
    { status: result.httpStatus },
  );
}
