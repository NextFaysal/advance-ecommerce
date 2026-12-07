// Delivery OTP proof helpers — Agent 18 (E3).
// The OTP itself is a short-lived secret shared with the customer (SMS /
// order page). We persist ONLY its SHA-256 hash on the delivery proof and
// compare in constant time — the same hash-only rule used for payment-link
// tokens (src/bd/payment-link.ts) and API keys (src/extensibility/api-keys.ts).
import { createHash, randomInt, timingSafeEqual } from "node:crypto";

export function hashDeliveryOtp(code: string): string {
  return createHash("sha256").update(code.trim()).digest("hex");
}

/**
 * Mint a fresh 6-digit delivery OTP (audit F5). Same generation rule
 * as the pickup OTP (src/orders/pickup-otp.ts). The plain code is
 * returned to the caller ONCE (assignment response, for staff to relay
 * to the customer); only hashDeliveryOtp(code) is ever persisted, on
 * RiderDelivery.expectedProofOtpHash.
 */
export function generateDeliveryOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** Constant-time check of a plain code against a stored hash. */
export function verifyDeliveryOtp(code: string, storedHash: string): boolean {
  const candidate = Buffer.from(hashDeliveryOtp(code), "hex");
  const stored = Buffer.from(storedHash, "hex");
  if (candidate.length !== stored.length) return false;
  return timingSafeEqual(candidate, stored);
}

/**
 * Constant-time equality of two OTP hashes — the pre-hashed client
 * path of the DELIVERED transition (deliveryTransitionSchema.otpHash),
 * where the client submits a hash instead of the plain code.
 */
export function deliveryOtpHashMatches(submittedHash: string, storedHash: string): boolean {
  const submitted = Buffer.from(submittedHash, "hex");
  const stored = Buffer.from(storedHash, "hex");
  if (submitted.length === 0 || submitted.length !== stored.length) return false;
  return timingSafeEqual(submitted, stored);
}
