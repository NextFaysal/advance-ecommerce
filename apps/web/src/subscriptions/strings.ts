/**
 * Unified language system (doc 30) — SUBSCRIBE CARDS slice dictionary.
 *
 * Copy for the two PDP subscribe cards: Subscribe & Save
 * (src/subscriptions/subscribe-save-card.tsx) and the subscription
 * box card (src/boxes/box-subscribe-card.tsx). Shape follows the
 * doc-30 contract: a `bn` object typed once, `en` typed as the
 * mapped SubscribeStrings — a missing/extra key in either locale
 * fails compilation, so the two can never drift.
 *
 * Usage (both cards are client components):
 * `pick(useLocale().locale, SUBSCRIBE_STRINGS)`.
 * Templates use {name}-style placeholders via interpolate().
 */
import type { Locale } from "@/i18n/locale";

const bn = {
  // ---- shared by both cards ----
  subFailed: "সাবস্ক্রাইব করা যায়নি — আবার চেষ্টা করুন।",
  subFailedConn: "সাবস্ক্রাইব করা যায়নি — সংযোগ যাচাই করে আবার চেষ্টা করুন।",
  subLoginCta: "লগইন করুন",
  subLoadError: "এখন সাবস্ক্রিপশনের তথ্য লোড করা যাচ্ছে না — পরে আবার চেষ্টা করুন।",
  subMySubscriptions: "আমার সাবস্ক্রিপশন",
  subDoneAfter: "পেজ থেকে।",
  subAddressBefore: "সাবস্ক্রিপশনের জন্য একটি সংরক্ষিত ঠিকানা দরকার —",
  subAddAddressCta: "অ্যাকাউন্টে ঠিকানা যোগ করুন",
  subAddressAfter: ", তারপর এখানে ফিরে আসুন।",
  subAddressAria: "ডেলিভারির ঠিকানা",
  subBusy: "চালু হচ্ছে…",

  // ---- Subscribe & Save card ----
  subTitle: "🔁 সাবস্ক্রাইব করে অটো-ডেলিভারি",
  subDiscountBadge: "প্রতি অর্ডারে {percent}% ছাড়",
  subBody:
    "একবার সেট করলেই নির্ধারিত সময়ে অর্ডার তৈরি হয়ে ক্যাশ অন ডেলিভারিতে পৌঁছে যাবে। যেকোনো সময় অ্যাকাউন্ট থেকে থামাতে, বদলাতে বা বাতিল করতে পারবেন — কোনো চার্জ ছাড়াই।",
  subGuestBefore: "সাবস্ক্রাইব করতে",
  subGuestAfter: "— তারপর এই পণ্য থেকেই সাবস্ক্রিপশন চালু করা যাবে।",
  subDoneTitle: "✅ সাবস্ক্রিপশন চালু হয়েছে",
  subDoneBefore: "প্রথম ডেলিভারির অর্ডার তৈরি হবে: {date}। পরিচালনা করুন",
  subVariantAria: "ভ্যারিয়েন্ট",
  subIntervalAria: "বিরতি",
  subQtyEach: "{n}টি করে",
  subSubscribeCta: "সাবস্ক্রাইব করুন",
  subOutOfStock: "পণ্যটি এখন স্টকে নেই — স্টকে ফিরলে সাবস্ক্রাইব করা যাবে।",

  // ---- Subscription box card ----
  boxTitle: "📦 সাবস্ক্রিপশন বক্স — প্রতি সাইকেলে নতুন তালিকা",
  boxDiscountBadge: "প্রতি বাক্সে {percent}% ছাড়",
  boxBody:
    "এই বাক্সের ভিতরের পণ্য প্রতি সাইকেলে বদলায় — আমরা আগেই তালিকা জানিয়ে দিই। দাম থাকে বাক্সের দামটাই; ক্যাশ অন ডেলিভারিতে পৌঁছে যাবে। যেকোনো সময় অ্যাকাউন্ট থেকে থামাতে বা বাতিল করতে পারবেন।",
  boxNextBox: "পরের বাক্স · সাইকেল {cycleKey}",
  boxCycleUnannounced:
    "এই সাইকেলের বাক্সের তালিকা এখনো ঘোষণা হয়নি। তালিকা নির্ধারণ না হলে ওই চক্রে অর্ডার তৈরি হবে না — আগের সাইকেলের বাক্স পাঠিয়ে দেওয়া হবে না।",
  boxGuestBefore: "বক্স সাবস্ক্রাইব করতে",
  boxGuestAfter: "— তারপর এই পেজ থেকেই চালু করা যাবে।",
  boxDoneTitle: "✅ বক্স সাবস্ক্রিপশন চালু হয়েছে",
  boxDoneBefore: "প্রথম বাক্সের অর্ডার তৈরি হবে: {date}। পরিচালনা করুন",
  boxVariantAria: "বাক্সের ধরন",
  boxCycleAria: "সাইকেল",
  boxQtyAria: "বাক্সের সংখ্যা",
  boxQtyEach: "{n}টি বাক্স করে",
  boxSubscribeCta: "বক্স সাবস্ক্রাইব করুন",
  boxOutOfStock: "বাক্সটি এখন স্টকে নেই — স্টকে ফিরলে সাবস্ক্রাইব করা যাবে।",
};

export type SubscribeStrings = { [K in keyof typeof bn]: string };

const en: SubscribeStrings = {
  // ---- shared by both cards ----
  subFailed: "Couldn't subscribe — please try again.",
  subFailedConn: "Couldn't subscribe — check your connection and try again.",
  subLoginCta: "log in",
  subLoadError: "Subscription info can't be loaded right now — please try again later.",
  subMySubscriptions: "My Subscriptions",
  subDoneAfter: "page.",
  subAddressBefore: "A subscription needs a saved address —",
  subAddAddressCta: "add an address in your account",
  subAddressAfter: ", then come back here.",
  subAddressAria: "Delivery address",
  subBusy: "Starting…",

  // ---- Subscribe & Save card ----
  subTitle: "🔁 Subscribe for auto-delivery",
  subDiscountBadge: "{percent}% off every order",
  subBody:
    "Set it once and orders are created on schedule and delivered cash-on-delivery. Pause, change or cancel anytime from your account — no charges.",
  subGuestBefore: "To subscribe,",
  subGuestAfter: "— then you can start a subscription right from this product.",
  subDoneTitle: "✅ Subscription started",
  subDoneBefore: "Your first delivery order will be created on: {date}. Manage it from the",
  subVariantAria: "Variant",
  subIntervalAria: "Interval",
  subQtyEach: "{n} at a time",
  subSubscribeCta: "Subscribe",
  subOutOfStock: "This product is out of stock — you can subscribe when it's back.",

  // ---- Subscription box card ----
  boxTitle: "📦 Subscription box — a new list every cycle",
  boxDiscountBadge: "{percent}% off every box",
  boxBody:
    "The contents of this box change every cycle — we announce the list in advance. The price stays the box price; it arrives cash-on-delivery. Pause or cancel anytime from your account.",
  boxNextBox: "Next box · Cycle {cycleKey}",
  boxCycleUnannounced:
    "This cycle's box list hasn't been announced yet. If no list is set, no order is created for that cycle — the previous cycle's box is never sent instead.",
  boxGuestBefore: "To subscribe to the box,",
  boxGuestAfter: "— then you can start right from this page.",
  boxDoneTitle: "✅ Box subscription started",
  boxDoneBefore: "Your first box order will be created on: {date}. Manage it from the",
  boxVariantAria: "Box type",
  boxCycleAria: "Cycle",
  boxQtyAria: "Number of boxes",
  boxQtyEach: "{n} boxes at a time",
  boxSubscribeCta: "Subscribe to the box",
  boxOutOfStock: "This box is out of stock — you can subscribe when it's back.",
};

export const SUBSCRIBE_STRINGS: Record<Locale, SubscribeStrings> = { bn, en };
