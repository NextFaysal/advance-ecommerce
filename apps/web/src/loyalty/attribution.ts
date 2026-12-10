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

/* ------------------------------------------------------------------ */
/* Affiliate click id (programme Phase 1 payload, Phase 3 checkout)    */
/* ------------------------------------------------------------------ */

/**
 * localStorage key for the AffiliateClick id minted by the click
 * recording endpoint (Phase 6). The checkout already forwards a
 * stored click id as `affiliateClickId` in the order payload, so the
 * moment click recording lands, click-proof attribution works with
 * no checkout change. Until then nothing writes this key and the
 * field is simply omitted (code-only attribution, as before).
 */
export const AFFILIATE_CLICK_STORAGE_KEY = "advance-ecommerce:affiliate-click";

export interface StoredAffiliateClick {
  clickId: string;
  /** Partner code the click belongs to — a click for a different
   *  code than the stored attribution code must not ride along. */
  code: string;
  /** Epoch ms when the click was recorded (window anchor). */
  capturedAt: number;
}

/** Persist a recorded click id. Called by the Phase 6 capture path. */
export function storeAffiliateClick(clickId: string, code: string): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeAffiliateCode(code);
  if (!normalized || typeof clickId !== "string" || clickId.length === 0 || clickId.length > 64) {
    return;
  }
  try {
    const value: StoredAffiliateClick = { clickId, code: normalized, capturedAt: Date.now() };
    window.localStorage.setItem(AFFILIATE_CLICK_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Best-effort, like the code capture above.
  }
}

/**
 * The stored click id when it is inside the attribution window AND
 * belongs to `code` (the code being attributed), else null. Expired
 * or malformed values are cleared on read. The server re-validates
 * the click (window, partner status, not converted) inside the
 * order-create transaction either way.
 */
export function readStoredAffiliateClickId(
  code: string | null,
  now: number = Date.now(),
): string | null {
  if (typeof window === "undefined" || !code) return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(AFFILIATE_CLICK_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: Partial<StoredAffiliateClick> | null = null;
  try {
    parsed = JSON.parse(raw) as Partial<StoredAffiliateClick> | null;
  } catch {
    parsed = null;
  }
  const clickId =
    typeof parsed?.clickId === "string" && parsed.clickId.length > 0 && parsed.clickId.length <= 64
      ? parsed.clickId
      : null;
  const capturedAt = typeof parsed?.capturedAt === "number" ? parsed.capturedAt : NaN;
  if (!clickId || !Number.isFinite(capturedAt) || now - capturedAt > AFFILIATE_ATTRIBUTION_WINDOW_MS) {
    try {
      window.localStorage.removeItem(AFFILIATE_CLICK_STORAGE_KEY);
    } catch {
      // Nothing to clear if storage itself is unavailable.
    }
    return null;
  }
  return normalizeAffiliateCode(parsed?.code) === code ? clickId : null;
}

/* ------------------------------------------------------------------ */
/* Coupon-code attribution link (Phase 6, schema-free)                 */
/* ------------------------------------------------------------------ */

/**
 * The Coupon model has no affiliate column, and Phase 6 adds no
 * schema: an affiliate-owned coupon is linked through the existing
 * `Coupon.customerGroup` label column as `affiliate:<PARTNER_CODE>`
 * (the same prefix-label convention as the customer-bound coupon's
 * `customer:<phone>` in src/marketing/service.ts — applyCoupon only
 * enforces the `customer:` form, every other value is an unenforced
 * label, so the marker never changes discount eligibility).
 *
 * Two link forms attribute an APPLIED coupon, in this order:
 *   1. explicit marker — customerGroup = `affiliate:<CODE>` (admin
 *      sets it in Admin > Marketing > coupon form, or via the admin
 *      coupons API; the coupon code itself may be anything, e.g.
 *      "EID10" owned by partner AFF-RAHIM10);
 *   2. code match — the coupon code IS an ACTIVE partner's code
 *      (the Phase 1 domain convention in
 *      money-db.resolveCouponAffiliateAttribution).
 * A rejected/expired coupon never attributes: the discount must
 * actually apply for the partner to earn on it.
 */
export const AFFILIATE_COUPON_GROUP_PREFIX = "affiliate:";

/** Build the customerGroup marker linking a coupon to a partner code.
 *  Returns null for a malformed code (never write a dead marker). */
export function affiliateCouponGroup(code: string): string | null {
  const normalized = normalizeAffiliateCode(code);
  return normalized ? `${AFFILIATE_COUPON_GROUP_PREFIX}${normalized}` : null;
}

/** Partner code named by a coupon's customerGroup marker, else null.
 *  Case-insensitive on both the prefix and the code. */
export function parseAffiliateCouponGroup(
  customerGroup: string | null | undefined,
): string | null {
  if (typeof customerGroup !== "string") return null;
  const value = customerGroup.trim();
  if (!value.toLowerCase().startsWith(AFFILIATE_COUPON_GROUP_PREFIX)) return null;
  return normalizeAffiliateCode(value.slice(AFFILIATE_COUPON_GROUP_PREFIX.length));
}

/* ------------------------------------------------------------------ */
/* Attribution precedence (Phase 6 decision)                           */
/* ------------------------------------------------------------------ */

export type AffiliateAttributionSource = "CLICK" | "CODE" | "COUPON";

/**
 * THE precedence decision for one order, applied identically by the
 * public orders route and admin manual create (the repository then
 * re-validates partner ACTIVE + self-purchase + click window inside
 * the create transaction — this function only picks the candidate):
 *
 *   1. Reseller XOR affiliate, reseller wins: a resolved reseller
 *      attribution suppresses affiliate attribution entirely
 *      (Order.commissionChannel = RESELLER; unchanged Phase 1 rule).
 *   2. Stacking policy AFFILIATE_OR_COUPON / NO_STACK + an APPLIED
 *      coupon ⇒ NO affiliate attribution at all: the customer took
 *      the coupon discount, so no commission stacks on top — this
 *      drops even a valid stored click, honouring the merchant's
 *      explicit policy choice. (Stricter than the Phase 1 pure
 *      helper resolveAttributionSource, which fell back to the
 *      click; the route-level decision is the one that spends
 *      money, so it is the strict one. Default policy STACK_ALL is
 *      unaffected.)
 *   3. Otherwise an applied affiliate-owned coupon beats a stored
 *      click/code (last-touch: typing the partner's coupon at
 *      checkout is the most recent explicit signal) — EXCEPT a
 *      staff-entered explicit affiliate code on a manual order,
 *      which is a deliberate human assertion and beats the coupon.
 *   4. Else the stored click/code partner attributes (CLICK when a
 *      click id rides along, CODE for code-only).
 *
 * When COUPON wins the caller must NOT forward the stored click id:
 * it belongs to the click partner, and the repository drops the
 * whole attribution on a click/partner mismatch.
 */
export function decideAffiliateAttribution(input: {
  hasReseller: boolean;
  /** Partner resolved from the stored ?aff= code (public) or the
   *  staff-entered code (manual), already ACTIVE-checked. */
  codePartnerId: string | null;
  /** True only for a staff-entered manual-order code. */
  codeIsExplicit?: boolean;
  hasClickId?: boolean;
  /** Partner resolved from the applied coupon's link, if any. */
  couponPartnerId: string | null;
  /** Any coupon actually applied (discount granted), partner-owned
   *  or not — the stacking-policy input. */
  couponApplied: boolean;
  stackingPolicy: string;
}): { partnerId: string; source: AffiliateAttributionSource } | null {
  if (input.hasReseller) return null;
  const policyForbidsAffiliateWithCoupon =
    input.stackingPolicy === "AFFILIATE_OR_COUPON" || input.stackingPolicy === "NO_STACK";
  if (input.couponApplied && policyForbidsAffiliateWithCoupon) return null;
  if (input.codePartnerId && input.codeIsExplicit) {
    return { partnerId: input.codePartnerId, source: "CODE" };
  }
  if (input.couponPartnerId) {
    return { partnerId: input.couponPartnerId, source: "COUPON" };
  }
  if (input.codePartnerId) {
    return { partnerId: input.codePartnerId, source: input.hasClickId ? "CLICK" : "CODE" };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Click-capture input hygiene (pure; used by the click route)         */
/* ------------------------------------------------------------------ */

/**
 * Sanitize a client-sent landing path for AffiliateClick.landingPath:
 * pathname only (query/fragment stripped — they can carry the ?aff=
 * code itself or unrelated PII), must be site-relative, capped.
 * Returns null for anything unusable; a click still records without
 * a landing path.
 */
export function sanitizeLandingPath(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const path = input.trim().split(/[?#]/)[0] ?? "";
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  return path.slice(0, 300);
}

/**
 * Sanitize a referrer for AffiliateClick.referrer: origin + pathname
 * only (query stripped for the same PII reason), http(s) only,
 * capped. Returns null when unparseable/absent.
 */
export function sanitizeReferrer(input: unknown): string | null {
  if (typeof input !== "string" || input.trim() === "") return null;
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.origin}${url.pathname}`.slice(0, 300);
  } catch {
    return null;
  }
}
