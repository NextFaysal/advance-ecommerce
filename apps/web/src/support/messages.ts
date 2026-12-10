/**
 * Language wave L5 (audit 03 F5) — bilingual catalogue for the
 * support-ticket validation messages.
 *
 * src/support/schema.ts used to carry Bangla-only literals as its
 * Zod messages; the schema now carries the stable codes below and
 * the account tickets route localizes each issue at the response
 * boundary in the request locale, keeping the raw Zod-issue shape.
 * Non-code messages pass through unchanged. Dictionary typing
 * follows the doc-30 contract (bn plain, en as the mapped type).
 */
import type { ZodIssue } from "zod";
import type { Locale } from "../i18n/locale";

const bn = {
  "support.subjectRequired": "বিষয় লিখুন",
  "support.bodyRequired": "বার্তা লিখুন",
};

export type SupportMessageCode = keyof typeof bn;

const en: { [K in SupportMessageCode]: string } = {
  "support.subjectRequired": "Please write a subject.",
  "support.bodyRequired": "Please write your message.",
};

export const SUPPORT_MESSAGES: Record<Locale, { [K in SupportMessageCode]: string }> = { bn, en };

export function localizeSupportMessage(message: string, locale: Locale): string {
  return Object.prototype.hasOwnProperty.call(bn, message)
    ? SUPPORT_MESSAGES[locale][message as SupportMessageCode]
    : message;
}

/** Issues with each message localized; the Zod-issue shape is kept. */
export function localizeSupportIssues(issues: readonly ZodIssue[], locale: Locale): ZodIssue[] {
  return issues.map((i) => ({ ...i, message: localizeSupportMessage(i.message, locale) }));
}
