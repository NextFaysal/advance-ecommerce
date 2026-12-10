/**
 * Language wave L5 (audit 03 F5) — bilingual catalogue for the
 * public review-form validation messages.
 *
 * src/reviews/schema.ts used to carry Bangla-only literals as its
 * Zod messages; the schema now carries the stable codes below and
 * the reviews route localizes at the response boundary in the
 * request locale. Non-code messages pass through unchanged.
 * Dictionary typing follows the doc-30 contract (bn plain, en as
 * the mapped type).
 */
import type { ZodIssue } from "zod";
import type { Locale } from "../i18n/locale";

const bn = {
  "review.nameRequired": "নাম দিন",
  "review.phoneInvalid": "সঠিক বাংলাদেশি মোবাইল নম্বর দিন",
  "review.otpCodeInvalid": "৬ সংখ্যার কোড দিন",
  "review.bodyRequired": "রিভিউ লিখুন",
};

export type ReviewMessageCode = keyof typeof bn;

const en: { [K in ReviewMessageCode]: string } = {
  "review.nameRequired": "Please enter your name.",
  "review.phoneInvalid": "Enter a valid Bangladeshi mobile number.",
  "review.otpCodeInvalid": "Enter the 6-digit code.",
  "review.bodyRequired": "Please write your review.",
};

export const REVIEW_MESSAGES: Record<Locale, { [K in ReviewMessageCode]: string }> = { bn, en };

export function localizeReviewMessage(message: string, locale: Locale): string {
  return Object.prototype.hasOwnProperty.call(bn, message)
    ? REVIEW_MESSAGES[locale][message as ReviewMessageCode]
    : message;
}

/** "path: message" display strings with each message localized. */
export function formatReviewIssues(issues: readonly ZodIssue[], locale: Locale): string[] {
  return issues.map((i) => `${i.path.join(".")}: ${localizeReviewMessage(i.message, locale)}`);
}
