/**
 * Unified language system (doc 30) — KNOWLEDGE BASE slice dictionary.
 *
 * Every user-visible chrome string on /kb and /kb/[slug] (and their
 * /bn|/en prefixed twins) comes from here. Shape follows the doc-30
 * contract: a `bn` object typed once, `en` typed as the mapped
 * KbStrings — a missing/extra key in either locale fails
 * compilation, so the two can never drift.
 *
 * Article titles/bodies are merchant DATA from the
 * `support.kb_articles` Setting doc ({titleBn, titleEn, bodyBn,
 * bodyEn}) and are never translated here; the view picks the active
 * locale's field and falls back to the other language only when the
 * merchant left that field empty.
 *
 * Usage: server components `pick(locale, KB_STRINGS)` — locale from
 * getRequestLocale() on the unprefixed route, from the [locale]
 * segment on the prefixed one. Templates use {name}-style
 * placeholders via interpolate().
 */
import type { Locale } from "@/i18n/locale";

const bn = {
  // ---- index page ----
  metaTitle: "সাহায্য কেন্দ্র",
  metaDescription:
    "ডেলিভারি, পেমেন্ট, রিটার্নসহ সাধারণ সব প্রশ্নের উত্তর — {store} সাহায্য কেন্দ্র।",
  heading: "সাহায্য কেন্দ্র",
  introBefore: "সাধারণ প্রশ্নের উত্তর এখানে পাবেন। উত্তর না পেলে",
  introAfter: "খুলুন — আমাদের টিম উত্তর দেবে।",
  emptyBefore: "এখনো কোনো সাহায্য আর্টিকেল প্রকাশ করা হয়নি। আপনার প্রশ্নের জন্য সরাসরি একটি",
  emptyAfter: "খুলুন।",
  ticketLink: "সাপোর্ট টিকিট",
  readMore: "পুরোটা পড়ুন →",

  // ---- article page ----
  backToIndex: "← সাহায্য কেন্দ্র",
  articleMetaTitle: "{title} — সাহায্য কেন্দ্র",
  // Heading over the OTHER language's body, written in that other
  // language on purpose (it labels the section below it).
  otherLanguageHeading: "English",
  stillStuckBefore: "এই উত্তরে সমস্যার সমাধান না হলে",
  stillStuckAfter: "খুলুন।",
};

export type KbStrings = { [K in keyof typeof bn]: string };

const en: KbStrings = {
  // ---- index page ----
  metaTitle: "Help Centre",
  metaDescription:
    "Answers to common questions about delivery, payment, returns and more — the {store} help centre.",
  heading: "Help Centre",
  introBefore: "Find answers to common questions here. If you don't find yours, open a",
  introAfter: "— our team will reply.",
  emptyBefore: "No help articles have been published yet. For your question, open a",
  emptyAfter: "directly.",
  ticketLink: "support ticket",
  readMore: "Read more →",

  // ---- article page ----
  backToIndex: "← Help Centre",
  articleMetaTitle: "{title} — Help Centre",
  otherLanguageHeading: "বাংলা",
  stillStuckBefore: "If this answer doesn't solve your problem, open a",
  stillStuckAfter: ".",
};

export const KB_STRINGS: Record<Locale, KbStrings> = { bn, en };
