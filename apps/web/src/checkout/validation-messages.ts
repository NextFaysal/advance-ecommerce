/**
 * Language wave L5 (audit 03 F3) — bilingual catalogue for the
 * checkout validation messages.
 *
 * src/checkout/validation.ts used to carry Romanised-Bangla
 * ("Banglish") literals ("Division dite hobe", "Nam dite hobe") as
 * its Zod messages, and every surface — the public orders API, the
 * checkout page, the funnel QuickOrderForm — showed them verbatim
 * to every customer. The schemas are now locale-neutral: each
 * message IS a stable code from this catalogue (e.g.
 * "checkout.divisionRequired"), and each display point maps
 * code → text in the ACTIVE locale:
 *
 *  - validateCheckoutForm(..., { locale }) formats client-side
 *    errors with formatValidationIssues();
 *  - POST /api/v1/public/orders returns error.details as
 *    { path, code, message } objects (message already localized
 *    server-side in the request locale) via validationIssueDetails();
 *  - the checkout page / QuickOrderForm re-localize those details
 *    by code in the visitor's active locale via
 *    formatApiValidationDetails(), so the rendered language always
 *    follows the UI language even if the server's resolved locale
 *    differed.
 *
 * Messages that are NOT catalogue codes (Zod's own defaults, the
 * nested module-selection schemas' messages) pass through every
 * helper unchanged — same text as before this wave, never a raw
 * code shown to a customer.
 *
 * Dictionary typing follows the doc-30 contract: `bn` is written
 * plainly and `en` is typed as the mapped catalogue type, so a
 * missing/extra key fails compile.
 */
import type { ZodIssue } from "zod";
import { FALLBACK_LOCALE, type Locale } from "../i18n/locale";

const bn = {
  "checkout.divisionRequired": "বিভাগ দিন",
  "checkout.districtRequired": "জেলা দিন",
  "checkout.upazilaRequired": "উপজেলা দিন",
  "checkout.addressLineRequired": "পুরো ঠিকানা (বাসা/হোল্ডিং/এলাকা) দিন",
  "checkout.quantityInvalid": "পরিমাণ সঠিক হতে হবে (ধনাত্মক, সর্বোচ্চ ৩ দশমিক)",
  "checkout.nameRequired": "নাম দিন",
  "checkout.phoneInvalid": "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (01XXXXXXXXX)",
  "checkout.emailInvalid": "সঠিক ইমেইল দিন",
  "checkout.cartEmpty": "কার্ট খালি — আগে পণ্য যোগ করুন",
  "checkout.cartTooMany": "কার্টে সর্বোচ্চ ৫০টি আইটেম থাকতে পারবে",
  "checkout.duplicateVariant": "একই ভ্যারিয়েন্ট কার্টে দুবার আছে — পরিমাণ বাড়িয়ে দিন",
  "checkout.idempotencyKeyInvalid": "Idempotency key সঠিক UUID হতে হবে",
};

export type CheckoutValidationMessageCode = keyof typeof bn;

const en: { [K in CheckoutValidationMessageCode]: string } = {
  "checkout.divisionRequired": "Please select a division.",
  "checkout.districtRequired": "Please select a district.",
  "checkout.upazilaRequired": "Please select an upazila.",
  "checkout.addressLineRequired": "Please enter your full address (house/holding/area).",
  "checkout.quantityInvalid": "Quantity must be valid (positive, up to 3 decimal places).",
  "checkout.nameRequired": "Please enter your name.",
  "checkout.phoneInvalid": "Enter a valid Bangladeshi mobile number (01XXXXXXXXX).",
  "checkout.emailInvalid": "Enter a valid email address.",
  "checkout.cartEmpty": "Your cart is empty — add a product first.",
  "checkout.cartTooMany": "The cart can hold at most 50 items.",
  "checkout.duplicateVariant":
    "The same variant is in the cart twice — increase its quantity instead.",
  "checkout.idempotencyKeyInvalid": "The idempotency key must be a valid UUID.",
};

export const CHECKOUT_VALIDATION_MESSAGES: Record<
  Locale,
  { [K in CheckoutValidationMessageCode]: string }
> = { bn, en };

/** True when a Zod issue message is one of this catalogue's codes. */
export function isCheckoutValidationCode(message: string): message is CheckoutValidationMessageCode {
  return Object.prototype.hasOwnProperty.call(bn, message);
}

/**
 * Localize one issue message: a catalogue code becomes the active
 * locale's text; anything else (Zod defaults, other schemas'
 * messages) passes through unchanged.
 */
export function localizeValidationMessage(message: string, locale: Locale): string {
  return isCheckoutValidationCode(message) ? CHECKOUT_VALIDATION_MESSAGES[locale][message] : message;
}

/**
 * The historical display format — "path.to.field: message" — with
 * each message localized. Used by the client-side validators
 * (checkout page, QuickOrderForm, staff manual-order builder).
 */
export function formatValidationIssues(
  issues: readonly ZodIssue[],
  locale: Locale = FALLBACK_LOCALE,
): string[] {
  return issues.map((i) => `${i.path.join(".")}: ${localizeValidationMessage(i.message, locale)}`);
}

/**
 * Structured details for API responses: the client can re-localize
 * by `code` in its own active locale; `message` is already
 * localized server-side in the request locale as a fallback.
 */
export function validationIssueDetails(
  issues: readonly ZodIssue[],
  locale: Locale,
): { path: string; code: string; message: string }[] {
  return issues.map((i) => ({
    path: i.path.join("."),
    code: isCheckoutValidationCode(i.message) ? i.message : i.code,
    message: localizeValidationMessage(i.message, locale),
  }));
}

/**
 * Render an API error.details payload (the objects produced by
 * validationIssueDetails) as display strings in the client's
 * active locale. Legacy string entries pass through as-is; an
 * object whose code is unknown falls back to its server-localized
 * message — a raw code is never shown.
 */
export function formatApiValidationDetails(details: unknown, locale: Locale): string[] {
  if (!Array.isArray(details)) return [];
  return details.map((d) => {
    if (typeof d === "string") return d;
    if (d !== null && typeof d === "object") {
      const entry = d as { path?: unknown; code?: unknown; message?: unknown };
      const path = typeof entry.path === "string" ? entry.path : "";
      const message =
        typeof entry.code === "string" && isCheckoutValidationCode(entry.code)
          ? CHECKOUT_VALIDATION_MESSAGES[locale][entry.code]
          : typeof entry.message === "string"
            ? entry.message
            : "";
      return path ? `${path}: ${message}` : message;
    }
    return String(d);
  });
}
