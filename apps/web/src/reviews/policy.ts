/**
 * Review submission — spam / rate-limit policy. Pure logic.
 *
 * Mirrors src/newsletter/policy.ts (the house pattern for public
 * forms), with the rate-limit key on the reviewer's normalized phone
 * instead of an email:
 *
 * 1. HONEYPOT — a hidden `website` field (see ReviewForm). If it
 *    arrives filled, the submission is a bot's: the route returns the
 *    normal 201 shape, stores NOTHING, and silently counts the drop.
 *    The response never reveals that a honeypot exists.
 *
 * 2. RATE LIMIT — max 5 attempts per hour per (phone + IP) pair,
 *    counted through the shared Redis-backed limiter
 *    (src/lib/rate-limit.ts) via checkReviewRateLimit below. The IP
 *    is a PLACEHOLDER: the route passes the first x-forwarded-for hop
 *    (or "unknown") until a trusted-proxy setup exists.
 */
// This policy module must stay free of server-only dependencies
// (client forms import its constants). The Redis-backed rate check
// lives in src/reviews/rate-limit.ts.

export const REVIEW_HONEYPOT_FIELD = "website";

/** Max photos a single review may carry (Wave D). Enforced in the
 *  upload-ticket endpoint, the create schema, and the form alike. */
export const MAX_REVIEW_PHOTOS = 4;

/** Rate limit for the review-photo upload-ticket endpoint: tickets
 *  are minted per (IP) — the reviewer has not identified themselves
 *  yet at attach time — 30 batches / hour is far above honest use
 *  (one batch per review attempt, ≤ MAX_REVIEW_PHOTOS files each). */
export const REVIEW_UPLOAD_RATE_LIMIT = {
  maxAttempts: 30,
  windowMs: 60 * 60_000, // 1 hour
} as const;

export const REVIEW_RATE_LIMIT = {
  maxAttempts: 5,
  windowMs: 60 * 60_000, // 1 hour
} as const;

/** True when the honeypot field arrived filled with a non-empty string. */
export function isReviewHoneypotTripped(rawBody: unknown): boolean {
  if (typeof rawBody !== "object" || rawBody === null) return false;
  const value = (rawBody as Record<string, unknown>)[REVIEW_HONEYPOT_FIELD];
  return typeof value === "string" && value.trim().length > 0;
}

/** Rate-limit key: normalized phone + (placeholder) IP. */
export function reviewRateLimitKey(normalizedPhone: string, ip: string): string {
  return `${normalizedPhone}|${ip}`;
}

/* The rate check itself lives in src/reviews/rate-limit.ts
 * (server-only — it loads the Redis limiter; this policy module is
 * imported by client code and must stay dependency-free). */

let honeypotDrops = 0;

/** Silently count a dropped bot submission (never surfaced publicly). */
export function noteReviewHoneypotDrop(): void {
  honeypotDrops += 1;
}

export function reviewHoneypotDropCount(): number {
  return honeypotDrops;
}
