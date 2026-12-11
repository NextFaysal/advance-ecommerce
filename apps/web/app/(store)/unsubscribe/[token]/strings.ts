/**
 * Unsubscribe page dictionary (CRM W4) — bn typed once, en parity-checked.
 */
import type { Locale } from "@/i18n/locale";

const bn = {
  title: "অফার বার্তা বন্ধ করুন",
  intro:
    "{store} থেকে অফার ও আপডেটের বার্তা পাওয়া বন্ধ করতে নিচে বেছে নিন। অর্ডার, পেমেন্ট ও ডেলিভারির প্রয়োজনীয় বার্তা আগের মতোই আসবে।",
  channelSms: "SMS অফার",
  channelEmail: "ইমেইল অফার",
  channelWhatsapp: "WhatsApp অফার",
  channelPush: "Push নোটিফিকেশন অফার",
  on: "চালু আছে",
  off: "বন্ধ আছে",
  stopThis: "এটি বন্ধ করুন",
  stopAll: "সব অফার বার্তা বন্ধ করুন",
  working: "অপেক্ষা করুন…",
  doneAll: "হয়ে গেছে — সব অফার বার্তা বন্ধ করা হয়েছে।",
  doneOne: "হয়ে গেছে — এই চ্যানেলের অফার বার্তা বন্ধ করা হয়েছে।",
  failed: "সমস্যা হয়েছে — আবার চেষ্টা করুন।",
  invalidTitle: "লিংকটি সঠিক নয়",
  invalidText: "এই আনসাবস্ক্রাইব লিংকটি কাজ করছে না। বার্তায় দেওয়া লিংকটি আবার যাচাই করুন।",
  backHome: "হোমপেজে ফিরুন",
};

export type UnsubscribeStrings = { [K in keyof typeof bn]: string };

const en: UnsubscribeStrings = {
  title: "Stop offer messages",
  intro:
    "Choose below to stop receiving offers and updates from {store}. Essential order, payment and delivery messages will still arrive.",
  channelSms: "SMS offers",
  channelEmail: "Email offers",
  channelWhatsapp: "WhatsApp offers",
  channelPush: "Push notification offers",
  on: "On",
  off: "Off",
  stopThis: "Stop this",
  stopAll: "Stop all offer messages",
  working: "Please wait…",
  doneAll: "Done — all offer messages are now off.",
  doneOne: "Done — offer messages on this channel are now off.",
  failed: "Something went wrong — please try again.",
  invalidTitle: "This link is not valid",
  invalidText: "This unsubscribe link does not work. Please check the link in the message again.",
  backHome: "Back to homepage",
};

export const UNSUBSCRIBE_STRINGS: Record<Locale, UnsubscribeStrings> = { bn, en };
