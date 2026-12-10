/**
 * Language wave L5 (audit 03 F5) — bilingual catalogue for the
 * contact-form validation messages.
 *
 * src/contact/schema.ts used to carry Bangla-only literals as its
 * Zod messages; the schema now carries the stable codes below and
 * the contact route localizes each issue at the response boundary
 * (localizeContactIssues) in the request locale, keeping the raw
 * Zod-issue shape ({ path: [...], code, message }) the contact
 * form's per-field error display consumes. Non-code messages pass
 * through unchanged. Dictionary typing follows the doc-30
 * contract (bn plain, en as the mapped type).
 */
import type { ZodIssue } from "zod";
import type { Locale } from "../i18n/locale";

const bn = {
  "contact.nameRequired": "আপনার নাম লিখুন।",
  "contact.nameTooShort": "নাম অন্তত ২ অক্ষরের হতে হবে।",
  "contact.nameTooLong": "নাম সর্বোচ্চ ৮০ অক্ষরের হতে পারে।",
  "contact.phoneRequired": "মোবাইল নম্বর দিন।",
  "contact.phoneInvalid": "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (যেমন 01XXXXXXXXX)।",
  "contact.emailInvalid": "সঠিক ইমেইল ঠিকানা দিন, অথবা ঘরটি খালি রাখুন।",
  "contact.emailTooLong": "ইমেইল সর্বোচ্চ ২০০ অক্ষরের হতে পারে।",
  "contact.subjectRequired": "বার্তার বিষয় লিখুন।",
  "contact.subjectTooShort": "বিষয় অন্তত ৩ অক্ষরের হতে হবে।",
  "contact.subjectTooLong": "বিষয় সর্বোচ্চ ১২০ অক্ষরের হতে পারে।",
  "contact.messageRequired": "আপনার বার্তা লিখুন।",
  "contact.messageTooShort": "বার্তা অন্তত ১০ অক্ষরের হতে হবে।",
  "contact.messageTooLong": "বার্তা সর্বোচ্চ ২০০০ অক্ষরের হতে পারে।",
};

export type ContactMessageCode = keyof typeof bn;

const en: { [K in ContactMessageCode]: string } = {
  "contact.nameRequired": "Please write your name.",
  "contact.nameTooShort": "Your name must be at least 2 characters.",
  "contact.nameTooLong": "Your name can be at most 80 characters.",
  "contact.phoneRequired": "Please enter your mobile number.",
  "contact.phoneInvalid": "Enter a valid Bangladeshi mobile number (e.g. 01XXXXXXXXX).",
  "contact.emailInvalid": "Enter a valid email address, or leave the field empty.",
  "contact.emailTooLong": "The email can be at most 200 characters.",
  "contact.subjectRequired": "Please write the subject of your message.",
  "contact.subjectTooShort": "The subject must be at least 3 characters.",
  "contact.subjectTooLong": "The subject can be at most 120 characters.",
  "contact.messageRequired": "Please write your message.",
  "contact.messageTooShort": "Your message must be at least 10 characters.",
  "contact.messageTooLong": "Your message can be at most 2000 characters.",
};

export const CONTACT_MESSAGES: Record<Locale, { [K in ContactMessageCode]: string }> = { bn, en };

export function localizeContactMessage(message: string, locale: Locale): string {
  return Object.prototype.hasOwnProperty.call(bn, message)
    ? CONTACT_MESSAGES[locale][message as ContactMessageCode]
    : message;
}

/** Issues with each message localized; the Zod-issue shape is kept. */
export function localizeContactIssues(issues: readonly ZodIssue[], locale: Locale): ZodIssue[] {
  return issues.map((i) => ({ ...i, message: localizeContactMessage(i.message, locale) }));
}
