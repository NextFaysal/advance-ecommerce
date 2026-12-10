/**
 * Unified language system (doc 30) — PAY-LINK slice dictionary.
 *
 * Copy for the public payment-link surface: the /pay/[token] page,
 * its PayForm, and the public pay API route's error messages. Shape
 * follows the doc-30 contract: a `bn` object typed once, `en` typed
 * as the mapped PayLinkStrings — a missing/extra key in either
 * locale fails compilation, so the two can never drift.
 *
 * Usage: server surfaces `pick(locale, PAY_LINK_STRINGS)` with the
 * locale from getRequestLocale(); the client PayForm uses
 * `pick(useLocale().locale, PAY_LINK_STRINGS)`.
 * Templates use {name}-style placeholders via interpolate().
 */
import type { Locale } from "@/i18n/locale";

const bn = {
  // ---- page chrome ----
  payLinkMetaTitle: "পেমেন্ট — Advance Ecommerce",
  payLinkTitle: "পেমেন্ট",
  payLinkSecure: "নিরাপদ পেমেন্ট লিংক",
  payLinkOnline: "অনলাইন পেমেন্ট",
  payLinkLiveBanner:
    "লাইভ পেমেন্ট চালু আছে ({methods}) — এই মাধ্যমগুলোতে আসল টাকা পরিশোধ হবে।",
  payLinkSandboxBanner:
    "শুধু স্যান্ডবক্স সিমুলেশন — কোনো গেটওয়ে লাইভ নয়, আসল টাকা কাটা হবে না।",
  payLinkNotFoundTitle: "পেমেন্ট লিংক পাওয়া যায়নি",
  payLinkNotFoundBody: "লিংকটি ভুল বা মুছে ফেলা হয়েছে। দোকানে যোগাযোগ করুন।",
  payLinkAmountDue: "এখন পরিশোধযোগ্য",
  payLinkAmountPaid: "পরিশোধিত পরিমাণ",
  payLinkAmount: "লিংকের পরিমাণ",
  payLinkOrder: "অর্ডার",
  payLinkExpires: "মেয়াদ শেষ",
  payLinkPaidNotice: "এই লিংকের পেমেন্ট সম্পন্ন হয়েছে। ধন্যবাদ!",
  payLinkExpiredNotice:
    "এই লিংকের মেয়াদ শেষ হয়ে গেছে। নতুন লিংকের জন্য দোকানে যোগাযোগ করুন।",
  payLinkCancelledNotice:
    "এই লিংক বাতিল করা হয়েছে। সাহায্যের জন্য দোকানে যোগাযোগ করুন।",

  // ---- pay form ----
  payMethodBkash: "বিকাশ",
  payMethodNagad: "নগদ",
  payMethodCard: "কার্ড / SSLCommerz",
  payChooseMethod: "পেমেন্ট মাধ্যম বেছে নিন",
  payPhoneLabel: "মোবাইল নম্বর",
  paySubmit: "পেমেন্ট করুন",
  paySubmitting: "অপেক্ষা করুন…",
  payStartFailedFallback: "পেমেন্ট শুরু করা যায়নি।",
  payNetworkError: "নেটওয়ার্ক সমস্যা — আবার চেষ্টা করুন।",
  paySandboxWarningFallback: "সতর্কতা: এটি স্যান্ডবক্স সিমুলেশন — আসল টাকা কাটা হবে না।",
  payLiveRedirectTitle: "আসল গেটওয়েতে নেওয়া হচ্ছে…",
  payLiveRedirectBody:
    "আসল {method} চেকআউটে নেওয়া হচ্ছে — সেখানে পেমেন্ট সম্পন্ন করুন। এই পেজে ফিরে এলে লিংকের অবস্থায় পেমেন্ট দেখা যাবে।",
  paySandboxTitle: "স্যান্ডবক্স সিমুলেশন",
  paySimulatedCheckout: "সিমুলেটেড চেকআউট",

  // ---- API route errors ----
  payApiNotFound: "পেমেন্ট লিংক পাওয়া যায়নি।",
  payApiMethodPhone: "পেমেন্ট মাধ্যম ও সঠিক মোবাইল নম্বর দিন।",
  payApiPhoneInvalid: "সঠিক মোবাইল নম্বর দিন (01XXXXXXXXX)।",
  payApiStartFailed: "পেমেন্ট শুরু করা যায়নি, আবার চেষ্টা করুন।",
};

export type PayLinkStrings = { [K in keyof typeof bn]: string };

const en: PayLinkStrings = {
  // ---- page chrome ----
  payLinkMetaTitle: "Payment — Advance Ecommerce",
  payLinkTitle: "Payment",
  payLinkSecure: "Secure payment link",
  payLinkOnline: "Online payment",
  payLinkLiveBanner: "Live payment is on ({methods}) — real money moves on these methods.",
  payLinkSandboxBanner: "Sandbox simulation only — no gateway is live, no real money moves.",
  payLinkNotFoundTitle: "Payment link not found",
  payLinkNotFoundBody: "The link is wrong or has been deleted. Please contact the store.",
  payLinkAmountDue: "Payable now",
  payLinkAmountPaid: "Amount paid",
  payLinkAmount: "Link amount",
  payLinkOrder: "Order",
  payLinkExpires: "Expires",
  payLinkPaidNotice: "Payment for this link is complete. Thank you!",
  payLinkExpiredNotice: "This link has expired. Contact the store for a new link.",
  payLinkCancelledNotice: "This link has been cancelled. Contact the store for help.",

  // ---- pay form ----
  payMethodBkash: "bKash",
  payMethodNagad: "Nagad",
  payMethodCard: "Card / SSLCommerz",
  payChooseMethod: "Choose a payment method",
  payPhoneLabel: "Mobile number",
  paySubmit: "Pay now",
  paySubmitting: "Please wait…",
  payStartFailedFallback: "Couldn't start the payment.",
  payNetworkError: "Network problem — please try again.",
  paySandboxWarningFallback: "Warning: sandbox simulation — no real money moves.",
  payLiveRedirectTitle: "Taking you to the real gateway…",
  payLiveRedirectBody:
    "Taking you to the real {method} checkout — complete the payment there. When you return to this page, the link status will show the payment.",
  paySandboxTitle: "Sandbox simulation",
  paySimulatedCheckout: "Simulated checkout",

  // ---- API route errors ----
  payApiNotFound: "Payment link not found.",
  payApiMethodPhone: "Provide a payment method and a valid mobile number.",
  payApiPhoneInvalid: "Enter a valid mobile number (01XXXXXXXXX).",
  payApiStartFailed: "Couldn't start the payment, please try again.",
};

export const PAY_LINK_STRINGS: Record<Locale, PayLinkStrings> = { bn, en };
