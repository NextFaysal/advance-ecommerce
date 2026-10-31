/**
 * Referral attribution capture — Wave 4B (audit doc 36, item A10
 * remainder).
 *
 * THE GAP THIS CLOSES: the referral reward machinery was complete —
 * Referral table, qualifyReferral()'s verdict (referee's FIRST order
 * DELIVERED -> points to referrer + referee), the delivered-order
 * hook looking the referral up by referee — but NO code path ever
 * created a Referral row, because there was nothing to bind WITH:
 * Referral.code was a generated output, not a lookup key, and
 * buildReferralLink pointed at /?ref=, the RESELLER programme's
 * param, so even a shared loyalty link attributed to the wrong
 * programme. The chain now mirrors the reseller (wave 6) and
 * affiliate (wave 3B) chains end to end:
 *
 *   Customer.referralCode (DB, unique, generated at creation —
 *   src/loyalty/referral-code.ts)
 *     -> share link: <storefront>/?referral=CODE (the referral
 *        programme's OWN param — ?ref= is the reseller programme's
 *        and ?aff= the affiliate programme's; overloading either
 *        would make one code silently attribute to the wrong
 *        programme)
 *     -> <ReferralCapture> (mounted in the storefront shell) stores
 *        { code, capturedAt } in localStorage on ANY storefront page
 *     -> the checkout page includes the stored code in the order
 *        create payload while it is inside the attribution window
 *        (DEFAULT_LOYALTY_CONFIG.referralCookieWindowDays = 30 days)
 *     -> inside the order-create transaction, the (find-or-created)
 *        referee Customer is bound: code -> referrer Customer ->
 *        Referral row (src/loyalty/referral-binding.ts). Referral
 *        .refereeId is @unique, so a customer is bound exactly once,
 *        at the first order that carries a valid code; self-referral
 *        and same-phone binds are refused by validateReferralSignup.
 *     -> the delivered-order hook's existing by-referee lookup finds
 *        the row and pays the configured rewards; the reversal hook
 *        claws them back from the ledger if that order is returned /
 *        refunded (the reward entries carry the qualifying order id).
 *
 * Binding at ORDER CREATE — not at account registration — because
 * registration has no referral input (the capture lives in the
 * visitor's browser, and only checkout reads it), while the order
 * create is where the referee Customer row is guaranteed to exist
 * (checkout find-or-creates it by phone). A guest who registers later
 * claims that same row, so the binding survives registration either
 * way.
 *
 * This module is the shared, client-safe half: constants, code
 * normalization, and the localStorage helpers (window-guarded, the
 * same conventions as src/loyalty/attribution.ts). The DB halves
 * (generation, lazy backfill, binding) live in referral-code.ts and
 * referral-binding.ts.
 */
import { DEFAULT_LOYALTY_CONFIG } from "./types";

/** localStorage key for the captured referral code. */
export const REFERRAL_CODE_STORAGE_KEY = "advance-ecommerce:referral-code";

/** Attribution window: a captured code binds orders placed within
 *  this window of capture (DEFAULT_LOYALTY_CONFIG
 *  .referralCookieWindowDays in src/loyalty/types.ts). After that the
 *  stored code is ignored (and cleared on read). */
export const REFERRAL_ATTRIBUTION_WINDOW_MS =
  DEFAULT_LOYALTY_CONFIG.referralCookieWindowDays * 24 * 60 * 60 * 1000;

/** Canonical stored code shape: REF-XXXX-XXXX over the referral
 *  alphabet (no 0/O/1/I/L — see CODE_ALPHABET in referral.ts). */
const REFERRAL_CODE_PATTERN = /^REF-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/;

/**
 * Normalize a raw referral code (URL param, API payload, stored
 * value) to its canonical form: trimmed, uppercased, dashes optional
 * in the input ("REFXXXXXXXX" and "REF-XXXX-XXXX" both normalize to
 * REF-XXXX-XXXX). Referral codes are system-generated (fixed shape),
 * unlike merchant-chosen affiliate codes, so the shape is strict.
 * Returns null for anything malformed — callers treat null as "no
 * attribution", never as an error.
 */
export function normalizeReferralCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const compact = input.trim().toUpperCase().replace(/[\s-]/g, "");
  if (!compact.startsWith("REF") || compact.length !== 11) return null;
  const body = compact.slice(3);
  const candidate = `REF-${body.slice(0, 4)}-${body.slice(4)}`;
  return REFERRAL_CODE_PATTERN.test(candidate) ? candidate : null;
}

/* ------------------------------------------------------------------ */
/* Browser storage (window-guarded; no-ops during SSR)                 */
/* ------------------------------------------------------------------ */

export interface StoredReferralCode {
  code: string;
  /** Epoch ms when the ?referral= link was captured. */
  capturedAt: number;
}

/** Persist a captured code with the capture timestamp. Invalid codes
 *  are ignored — a malformed ?referral= can never poison later
 *  checkouts. */
export function storeReferralCode(code: string): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeReferralCode(code);
  if (!normalized) return;
  try {
    const value: StoredReferralCode = { code: normalized, capturedAt: Date.now() };
    window.localStorage.setItem(REFERRAL_CODE_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage unavailable (private mode etc.) — attribution is
    // best-effort and must never break the storefront.
  }
}

/**
 * The stored code when it is still inside the attribution window,
 * else null. Expired or malformed values are cleared on read so a
 * stale code cannot bind (or be retried) forever.
 */
export function readStoredReferralCode(now: number = Date.now()): string | null {
  if (typeof window === "undefined") return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(REFERRAL_CODE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: Partial<StoredReferralCode> | null = null;
  try {
    parsed = JSON.parse(raw) as Partial<StoredReferralCode> | null;
  } catch {
    parsed = null;
  }
  const code = normalizeReferralCode(parsed?.code);
  const capturedAt = typeof parsed?.capturedAt === "number" ? parsed.capturedAt : NaN;
  if (!code || !Number.isFinite(capturedAt) || now - capturedAt > REFERRAL_ATTRIBUTION_WINDOW_MS) {
    clearStoredReferralCode();
    return null;
  }
  return code;
}

export function clearStoredReferralCode(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(REFERRAL_CODE_STORAGE_KEY);
  } catch {
    // Nothing to clear if storage itself is unavailable.
  }
}
