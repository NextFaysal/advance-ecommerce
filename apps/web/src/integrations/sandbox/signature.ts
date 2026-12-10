// Webhook signature verification — Agent 9; timestamp discipline
// hardened in audit wave D (item 11, 2026-12-10).
// Pure HMAC-SHA256, timing-safe comparison. The secret is NEVER hardcoded
// here: the caller supplies it from Admin Settings (encrypted, server-side
// only via getIntegrationConfigWithSecrets) or, for sandbox testing only,
// from the local env var SANDBOX_WEBHOOK_TEST_SECRET. If no secret is
// available, verification FAILS — an unverified webhook is never applied.
// A real provider secret must never be put in code, logs, or a test fixture.
//
// TIMESTAMP DISCIPLINE (wave D):
//  - When the sender supplies a timestamp, it is (a) REQUIRED to be
//    inside WEBHOOK_TIMESTAMP_TOLERANCE_MS of now (stale AND future
//    timestamps are rejected — a captured webhook cannot be replayed
//    later, and a far-future one cannot be pre-positioned), and
//    (b) COVERED BY THE SIGNATURE: the signed payload is
//    "<timestamp>.<rawBody>", so the timestamp cannot be swapped or
//    refreshed without the secret. This matches the platform's own
//    outgoing-webhook convention (src/extensibility/webhooks.ts
//    signs `${timestamp}.${body}`).
//  - When NO timestamp is supplied, the legacy body-only HMAC is
//    accepted. That is the documented exception path for providers
//    whose fixed signing scheme cannot cover a timestamp (their
//    spec fixes the signed payload — e.g. the courier live branches
//    for providers whose real scheme is the platform contract
//    without a timestamp header, and Pathao, whose own scheme sends
//    the secret itself and signs nothing). For those callers replay
//    protection rests on idempotency instead: processWebhook's
//    dedupe plus, for courier events, the ShipmentEvent
//    idempotency-key UNIQUE constraint in the DB. Callers that CAN
//    send a timestamp must do so — an unsigned-timestamp or
//    timestamp-less sender gets strictly weaker replay protection.
import { createHmac, timingSafeEqual } from "node:crypto";

/** Max accepted |now - webhook timestamp| when a timestamp is sent. */
export const WEBHOOK_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

export interface SignatureCheck {
  verified: boolean;
  reason: string | null;
}

/**
 * The exact bytes a sender must HMAC: "<timestamp>.<rawBody>" when a
 * timestamp is present, the raw body alone when it is not. Exported
 * so in-repo senders/translators (e.g. the Pathao courier branch,
 * which translates Pathao's secret-header scheme into this platform
 * HMAC locally) sign byte-identically to what the verifier expects.
 */
export function hmacSignedPayload(rawBody: string, timestamp?: string): string {
  return timestamp !== undefined ? `${timestamp}.${rawBody}` : rawBody;
}

/** Hex HMAC-SHA256 of the signed payload (see hmacSignedPayload). */
export function computeHmacSignature(
  secret: string,
  rawBody: string,
  timestamp?: string,
): string {
  return createHmac("sha256", secret).update(hmacSignedPayload(rawBody, timestamp), "utf8").digest("hex");
}

/** Expected format: hex HMAC-SHA256 of the signed payload, optionally "sha256=<hex>". */
export function verifyHmacSignature(
  secret: string | null | undefined,
  rawBody: string,
  signature: string | null | undefined,
  timestamp?: string,
): SignatureCheck {
  if (!secret) return { verified: false, reason: "no_secret_configured" };
  if (!signature) return { verified: false, reason: "missing_signature" };
  if (timestamp !== undefined) {
    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) return { verified: false, reason: "invalid_timestamp" };
    // Timestamp is seconds in most providers; accept seconds or milliseconds.
    const tsMs = ts < 1e12 ? ts * 1000 : ts;
    if (Math.abs(Date.now() - tsMs) > WEBHOOK_TIMESTAMP_TOLERANCE_MS) {
      return { verified: false, reason: "timestamp_out_of_window" };
    }
  }
  const clean = signature.startsWith("sha256=") ? signature.slice("sha256=".length) : signature;
  const expected = computeHmacSignature(secret, rawBody, timestamp);
  let verified = false;
  try {
    const a = Buffer.from(clean, "hex");
    const b = Buffer.from(expected, "hex");
    verified = a.length === b.length && timingSafeEqual(a, b);
  } catch {
    verified = false;
  }
  return { verified, reason: verified ? null : "signature_mismatch" };
}
