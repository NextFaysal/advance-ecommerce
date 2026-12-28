/**
 * Unified language system (doc 30) — STATUS slice dictionary.
 *
 * Every user-visible chrome string on /status comes from here, in
 * the ACTIVE locale only (2026-12-28 audit fix: the page used to
 * render Bangla and English stacked together in both modes).
 * Shape follows the doc-30 contract: a `bn` object typed once, `en`
 * typed as the mapped StatusStrings — a missing/extra key in either
 * locale fails compilation, so the two can never drift.
 *
 * Component labels and probe details carry their own {Bn, En} pairs
 * in src/status/checks.ts (they are probe results, not chrome);
 * the page picks by the same locale.
 *
 * Usage: server component `pick(locale, STATUS_STRINGS)` with the
 * locale from getRequestLocale(). Templates use {name}-style
 * placeholders via interpolate().
 */
import type { Locale } from "@/i18n/locale";

const bn = {
  metaTitle: "সিস্টেম অবস্থা",
  metaDescription:
    "{store}-এর ডাটাবেস, ক্যাশ, ব্যাকগ্রাউন্ড কিউ, সার্চ ও স্টোরেজের এই মুহূর্তের অবস্থা।",
  heading: "সিস্টেম অবস্থা",
  intro:
    "আমাদের প্রতিটি সেবার এই মুহূর্তের অবস্থা — পেজটি খোলার সময় প্রতিটি অংশ সরাসরি যাচাই করা হয়েছে।",
  overallOperational: "সব সিস্টেম চালু আছে",
  overallDegraded: "সিস্টেম চালু আছে — কয়েকটি সেবা সীমিত বা কনফিগার করা হয়নি",
  overallDown: "কিছু সিস্টেমে সমস্যা দেখা দিয়েছে",
  stateOperational: "চালু আছে",
  stateDegraded: "সীমিত সেবা",
  stateDown: "বন্ধ আছে",
  stateNotConfigured: "কনফিগার করা হয়নি",
  lastChecked: "সর্বশেষ যাচাই: {when} (ঢাকা সময়) — পেজটি রিফ্রেশ করলে আবার যাচাই হবে।",
  honestyNote:
    "আপটাইমের শতাংশ বা আগের ঘটনার (ইনসিডেন্ট) ইতিহাস এখনো রেকর্ড করা হয় না — এই পেজ শুধু এই মুহূর্তের সরাসরি অবস্থা দেখায়, অতীতের কোনো দাবি করে না।",
};

export type StatusStrings = { [K in keyof typeof bn]: string };

const en: StatusStrings = {
  metaTitle: "System Status",
  metaDescription:
    "The live status of the {store} database, cache, job queues, search and storage.",
  heading: "System Status",
  intro:
    "The live state of each service, probed at the moment this page was loaded.",
  overallOperational: "All systems operational",
  overallDegraded: "Systems are running — some services are limited or not configured",
  overallDown: "Some systems are experiencing problems",
  stateOperational: "Operational",
  stateDegraded: "Degraded",
  stateDown: "Down",
  stateNotConfigured: "Not configured",
  lastChecked: "Last checked: {when} (Dhaka time) — refresh the page to check again.",
  honestyNote:
    "Uptime percentages and incident history are not tracked yet — this page reports only the live state, with no claims about the past.",
};

export const STATUS_STRINGS: Record<Locale, StatusStrings> = { bn, en };
