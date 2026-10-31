/**
 * Payment-link settlement from a VERIFIED gateway attempt — wave 2C.
 *
 * A payment link counts as paid only when money actually moved: a
 * persisted PaymentAttempt that (a) was created by the link flow —
 * its idempotency key is `plink-live-<linkId>-<method>`, written at
 * initiation in src/storefront-ux/pay-link-view.ts — (b) stands PAID
 * in the database AFTER the gateway adapter's server-side verify()
 * ran (the adapters check the provider's own record + exact amount
 * before applying PAID; browser status params are never evidence),
 * and (c) carries exactly the link's amount.
 *
 * The gateway callback/IPN routes (bkash / sslcommerz / nagad) call
 * settlePaymentLinkForAttempt() after a PAID outcome. This function
 * re-reads the attempt from the DB rather than trusting anything the
 * callback handler was handed, and applies the pure transition rules
 * of src/bd/payment-link.ts (markPaymentLinkPaid — an expired or
 * cancelled link is REFUSED even here: staff reconcile those by hand,
 * the money fact lives on the attempt + order either way).
 *
 * Idempotent: an already-paid link settles again as a no-op success,
 * so a doubled callback or a callback+IPN pair is harmless. Attempts
 * whose key is not a link key (ordinary checkout attempts) are a
 * quiet no-op — this runs on every gateway callback.
 *
 * Sandbox attempts NEVER settle a link: their keys carry the
 * `plink-` prefix (no `-live-`), and simulated money must never mark
 * a link paid.
 */
import { findAttemptById } from "../integrations/sandbox/db-store";
import { markPaymentLinkPaid, paymentLinkStore } from "./payment-link";

export const LINK_LIVE_KEY_PREFIX = "plink-live-";

const LINK_METHODS = new Set(["bkash", "nagad", "sslcommerz"]);

/** Parse `plink-live-<linkId>-<method>`; link ids themselves start
 *  with `plink-` and contain no further dashes in their hash part,
 *  so the method is simply the final dash segment. */
export function parseLinkLiveKey(
  idempotencyKey: string,
): { linkId: string; method: string } | null {
  if (!idempotencyKey.startsWith(LINK_LIVE_KEY_PREFIX)) return null;
  const rest = idempotencyKey.slice(LINK_LIVE_KEY_PREFIX.length);
  const cut = rest.lastIndexOf("-");
  if (cut <= 0) return null;
  const linkId = rest.slice(0, cut);
  const method = rest.slice(cut + 1);
  // The DB lookup in settlePaymentLinkForAttempt() is the real
  // validation — an unknown id simply finds no link.
  if (!LINK_METHODS.has(method) || linkId === "") return null;
  return { linkId, method };
}

export type LinkSettleResult =
  | { settled: true; alreadyPaid?: boolean }
  | { settled: false; reason: string };

export async function settlePaymentLinkForAttempt(attemptId: string): Promise<LinkSettleResult> {
  const attempt = await findAttemptById(attemptId).catch(() => null);
  if (!attempt) return { settled: false, reason: "attempt_not_found" };
  const parsed = parseLinkLiveKey(attempt.idempotencyKey);
  if (!parsed) return { settled: false, reason: "not_a_link_attempt" };
  if (attempt.method !== parsed.method) return { settled: false, reason: "method_mismatch" };
  if (attempt.status !== "PAID") return { settled: false, reason: `attempt_${attempt.status.toLowerCase()}` };

  const link = await paymentLinkStore.getById(parsed.linkId).catch(() => null);
  if (!link) return { settled: false, reason: "link_not_found" };
  if (link.status === "paid") return { settled: true, alreadyPaid: true };
  if (attempt.amountPoisha !== link.amountPoisha) {
    return { settled: false, reason: "amount_mismatch" };
  }
  if (attempt.paidPoisha < link.amountPoisha) {
    return { settled: false, reason: "paid_less_than_link_amount" };
  }
  const transition = markPaymentLinkPaid(link);
  if (!transition.ok) return { settled: false, reason: transition.error };
  await paymentLinkStore.update(transition.record);
  return { settled: true };
}
