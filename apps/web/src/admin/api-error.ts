/**
 * Language wave L5 (audit 02 H7) — shared display helper for admin
 * API errors.
 *
 * The admin API already returns structured errors ({ code, message }
 * — 600+ coded responses, no message-only ones), but the messages
 * are English-only and ~240 admin UI call sites surfaced
 * `error.message` raw, PREFERING it over their localized fallback —
 * so Bangla-preference staff saw English error text on otherwise
 * fully-localized pages.
 *
 * apiErrorText() is the one display rule from now on:
 *  1. A KNOWN error code renders the localized generic text below
 *     (these codes' server messages carry no extra information —
 *     they are of the form "X input invalid." / "Y not found.").
 *  2. A known recurring message PATTERN (database-unavailable and
 *     "… input invalid" boilerplate) renders the same localized
 *     generic text even when the code is unfamiliar.
 *  3. Any OTHER server message is surfaced VERBATIM — real detail
 *     (which slug conflicts, which rule failed) is never swallowed.
 *  4. No usable error at all → the caller's localized fallback.
 *
 * Dictionary typing follows the doc-30 contract (bn plain, en as
 * the mapped type).
 */
import { pick, type Locale } from "../i18n/locale";

const bn = {
  validation: "তথ্য সঠিক নয় — আবার দেখে চেষ্টা করুন।",
  notFound: "পাওয়া যায়নি।",
  unauthenticated: "আগে লগইন করুন।",
  forbidden: "আপনার এই কাজটি করার অনুমতি নেই।",
  featureLocked: "এই মডিউলটি এই ইনস্টলে বন্ধ আছে।",
  rateLimited: "অনেকবার চেষ্টা করা হয়েছে — কিছুক্ষণ পর আবার চেষ্টা করুন।",
  methodNotAllowed: "এই পদ্ধতিটি অনুমোদিত নয়।",
  dbUnavailable: "ডাটাবেস এখন প্রস্তুত নয় — কিছুক্ষণ পর আবার চেষ্টা করুন।",
};

export type ApiErrorStrings = { [K in keyof typeof bn]: string };

const en: ApiErrorStrings = {
  validation: "The submitted information isn't valid — please review it and try again.",
  notFound: "Not found.",
  unauthenticated: "Please log in first.",
  forbidden: "You don't have permission to do this.",
  featureLocked: "This module is locked for this install.",
  rateLimited: "Too many attempts — please try again in a little while.",
  methodNotAllowed: "That method isn't allowed here.",
  dbUnavailable: "The database isn't ready right now — please try again in a little while.",
};

export const API_ERROR_STRINGS: Record<Locale, ApiErrorStrings> = { bn, en };

/** Error code → dictionary key, for codes whose generic text loses nothing. */
const CODE_TO_KEY: Record<string, keyof ApiErrorStrings> = {
  VALIDATION_ERROR: "validation",
  INVALID_INPUT: "validation",
  VALIDATION_FAILED: "validation",
  INVALID_BODY: "validation",
  NOT_FOUND: "notFound",
  UNAUTHENTICATED: "unauthenticated",
  FORBIDDEN: "forbidden",
  FEATURE_LOCKED: "featureLocked",
  RATE_LIMITED: "rateLimited",
  METHOD_NOT_ALLOWED: "methodNotAllowed",
  DB_NOT_READY: "dbUnavailable",
  DB_ERROR: "dbUnavailable",
  PRISMA_PENDING: "dbUnavailable",
};

const DB_MESSAGE_PATTERN = /database is not available|needs a working database|database (is )?unavailable/i;
const INPUT_INVALID_PATTERN = /input invalid/i;

/**
 * The text to show for an admin API error body. `error` is the
 * response's `error` object (or anything/null); `fallback` is the
 * call site's own localized fallback for when the server sent
 * nothing usable.
 */
export function apiErrorText(
  error: { code?: unknown; message?: unknown } | null | undefined,
  locale: Locale,
  fallback: string,
): string {
  const s = pick(locale, API_ERROR_STRINGS);
  const code = typeof error?.code === "string" ? error.code : null;
  if (code !== null && code in CODE_TO_KEY) {
    return s[CODE_TO_KEY[code] as keyof ApiErrorStrings];
  }
  const message = typeof error?.message === "string" ? error.message.trim() : "";
  if (message !== "") {
    if (DB_MESSAGE_PATTERN.test(message)) return s.dbUnavailable;
    if (INPUT_INVALID_PATTERN.test(message)) return s.validation;
    return message;
  }
  return fallback;
}
