/**
 * Affiliate attribution capture — Wave 3B (audit doc 36, item A10).
 *
 * THE GAP THIS CLOSES: AffiliatePartner (with a unique `code` and its
 * own `commissionBps`) and AffiliateCommission existed, and
 * recordAffiliateCommissionForDelivery could record a commission —
 * but nothing ever attributed an order to a partner: the 30-day
 * cookie window in src/loyalty/types.ts was a type-level contract
 * only, so affiliate commission NEVER fired. The chain now mirrors
 * the reseller chain (src/reseller/attribution.ts) end to end:
 *
 *   AffiliatePartner.code (DB, unique, merchant-created, e.g.
 *   "AFF-RAHIM10")
 *     -> share link: <storefront>/?aff=CODE
 *     -> <AffiliateCapture> (mounted in the storefront shell) stores
 *        { code, capturedAt } in localStorage on ANY storefront page
 *     -> the checkout page includes the stored code in the order
 *        create payload while it is inside the attribution window
 *        (30 days from capture — DEFAULT_LOYALTY_CONFIG
 *        .affiliateCookieWindowDays)
 *     -> the server resolves code -> AffiliatePartner (ACTIVE only —
 *        see resolveAffiliateAttribution in affiliate-attribution.ts)
 *        and createOrderRecord persists Order.affiliatePartnerId at
 *        create time
 *     -> the delivered-order hook records the commission at the
 *        partner's own commissionBps; the reversal hook VOIDs it if
 *        the order is returned/refunded.
 *
 * The param is ?aff= — deliberately NOT ?ref=: that param belongs to
 * the reseller programme (and the loyalty referral helper historically
 * pointed at it too); overloading it would make one code silently
 * attribute to the wrong programme.
 *
 * This module is the shared, client-safe half: constants, code
 * normalization, and the localStorage helpers (window-guarded, the
 * same conventions as src/reseller/attribution.ts). The DB half
 * (resolution) lives in affiliate-attribution.ts.
 */

/** localStorage key for the captured affiliate code. */
export const AFFILIATE_CODE_STORAGE_KEY = "advance-ecommerce:affiliate-code";

/** Attribution window: a captured code attributes orders placed
 *  within 30 days of capture (DEFAULT_LOYALTY_CONFIG
 *  .affiliateCookieWindowDays in src/loyalty/types.ts). After that
 *  the stored code is ignored (and cleared on read). */
export const AFFILIATE_ATTRIBUTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Normalize a raw affiliate code (URL param, API payload, stored
 * value) to its canonical form: trimmed, uppercased, 3–32 chars of
 * letters/digits/dash/underscore starting with a letter or digit.
 * Affiliate codes are merchant-chosen (the type example is
 * "AFF-RAHIM10"), not generated from a fixed alphabet like reseller
 * codes, so the shape is deliberately permissive — the server
 * resolves it against ACTIVE partners only, and anything unknown
 * simply attributes nothing. Returns null for anything malformed —
 * callers treat null as "no attribution", never as an error.
 */
export function normalizeAffiliateCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const code = input.trim().toUpperCase();
  if (code.length < 3 || code.length > 32) return null;
  if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(code)) return null;
  return code;
}

/* ------------------------------------------------------------------ */
/* Browser storage (window-guarded; no-ops during SSR)                 */
/* ------------------------------------------------------------------ */

export interface StoredAffiliateCode {
  code: string;
  /** Epoch ms when the ?aff= link was captured. */
  capturedAt: number;
}

/** Persist a captured code with the capture timestamp. Invalid codes
 *  are ignored — a malformed ?aff= can never poison later checkouts. */
export function storeAffiliateCode(code: string): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeAffiliateCode(code);
  if (!normalized) return;
  try {
    const value: StoredAffiliateCode = { code: normalized, capturedAt: Date.now() };
    window.localStorage.setItem(AFFILIATE_CODE_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage unavailable (private mode etc.) — attribution is
    // best-effort and must never break the storefront.
  }
}

/**
 * The stored code when it is still inside the attribution window,
 * else null. Expired or malformed values are cleared on read so a
 * stale code cannot attribute (or be retried) forever.
 */
export function readStoredAffiliateCode(now: number = Date.now()): string | null {
  if (typeof window === "undefined") return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(AFFILIATE_CODE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: Partial<StoredAffiliateCode> | null = null;
  try {
    parsed = JSON.parse(raw) as Partial<StoredAffiliateCode> | null;
  } catch {
    parsed = null;
  }
  const code = normalizeAffiliateCode(parsed?.code);
  const capturedAt = typeof parsed?.capturedAt === "number" ? parsed.capturedAt : NaN;
  if (!code || !Number.isFinite(capturedAt) || now - capturedAt > AFFILIATE_ATTRIBUTION_WINDOW_MS) {
    clearStoredAffiliateCode();
    return null;
  }
  return code;
}

export function clearStoredAffiliateCode(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(AFFILIATE_CODE_STORAGE_KEY);
  } catch {
    // Nothing to clear if storage itself is unavailable.
  }
}
