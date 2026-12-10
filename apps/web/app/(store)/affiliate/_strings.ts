/**
 * Affiliate portal copy (Phase 6) — bn + en, one dictionary for the
 * apply / login / dashboard surfaces. Pure module (client-safe):
 * server pages pick by getRequestLocale(), client islands receive
 * the locale and pick the same way. API errors are coded; clients
 * map codes to copy here, never render server text raw.
 */
import type { Locale } from "@/i18n/locale";

export const AFFILIATE_STRINGS = {
  bn: {
    portalTitle: "অ্যাফিলিয়েট পোর্টাল",
    applyTitle: "অ্যাফিলিয়েট পার্টনার হিসেবে আবেদন করুন",
    applyIntro:
      "আপনার নিজের লিংক শেয়ার করুন — ওই লিংক দিয়ে অর্ডার হলে প্রতিটি ডেলিভারি হওয়া অর্ডারে কমিশন পাবেন। আবেদন অনুমোদিত হলেই স্টোর থেকে আপনার লিংক ও পোর্টাল পিন দেওয়া হবে।",
    rateLine: "কমিশন হার: ডেলিভারি হওয়া অর্ডারের পণ্যমূল্যের {rate}% (শিপিং বাদে)",
    windowLine: "লিংকে ক্লিকের {days} দিনের মধ্যে অর্ডার করলে সেটি আপনার নামে যুক্ত হয়।",
    minPayoutLine: "সর্বনিম্ন পে-আউট: {amount} — ব্যালেন্স এতটুকু হলেই উত্তোলনের অনুরোধ করা যাবে।",
    step1Title: "১. আবেদন করুন",
    step1Body: "নিচের ফর্মে নাম, মোবাইল নম্বর ও পেমেন্ট মাধ্যম দিন।",
    step2Title: "২. যাচাই ও অনুমোদন",
    step2Body: "স্টোর টিম আবেদন পর্যালোচনা করে সিদ্ধান্ত জানাবে। অনুমোদন ছাড়া লিংক চালু হয় না।",
    step3Title: "৩. লিংক ও পিন পান",
    step3Body:
      "অনুমোদনের পর স্টোর আপনার মোবাইল নম্বরে যোগাযোগ করে পোর্টাল পিন দেবে। সেই পিন দিয়ে এখানে লগইন করে লিংক, কমিশন ও পে-আউট দেখতে পারবেন।",
    name: "আপনার নাম *",
    namePh: "পুরো নাম",
    phone: "মোবাইল নম্বর *",
    phoneHint: "অনুমোদনের পর এই নম্বর ও পোর্টাল পিন দিয়েই লগইন করবেন।",
    email: "ইমেইল (ঐচ্ছিক)",
    payoutMethod: "কমিশন নেওয়ার মাধ্যম *",
    payoutBkash: "বিকাশ",
    payoutNagad: "নগদ",
    payoutBank: "ব্যাংক অ্যাকাউন্ট",
    payoutOther: "অন্যান্য",
    payoutAccount: "অ্যাকাউন্ট তথ্য (ঐচ্ছিক)",
    payoutAccountPh: "যেমন: বিকাশ পার্সোনাল 01XXXXXXXXX",
    payoutHint: "এখন না দিলেও চলবে — অনুমোদনের পর পোর্টালে যোগ করতে পারবেন।",
    note: "কোথায় শেয়ার করবেন? (ঐচ্ছিক)",
    notePh: "যেমন: ফেসবুক পেজ / ইউটিউব চ্যানেলের নাম",
    applySubmit: "আবেদন জমা দিন",
    applying: "জমা হচ্ছে…",
    applySuccessTitle: "আবেদন জমা হয়েছে ✓",
    applySuccessBody:
      "ধন্যবাদ! আপনার আবেদনটি এখন পর্যালোচনার অপেক্ষায় আছে। স্টোর টিম অনুমোদন দিলে আপনার মোবাইল নম্বরে যোগাযোগ করে পোর্টাল পিন দেওয়া হবে — তারপর লগইন করে নিজের লিংক পাবেন। অনুমোদনের আগে লিংক বা কমিশন চালু হয় না।",
    alreadyPartnerLink: "ইতিমধ্যে পার্টনার? লগইন করুন",
    homeLink: "হোমে ফিরুন",
    loginTitle: "অ্যাফিলিয়েট লগইন",
    loginIntro: "আপনার মোবাইল নম্বর ও পোর্টাল পিন দিয়ে লগইন করুন — লিংক, কমিশন ও পে-আউট সব এক জায়গায়।",
    pin: "পোর্টাল পিন",
    pinPh: "আপনার পিন (৪–৮ সংখ্যা)",
    loginSubmit: "লগইন করুন",
    loggingIn: "লগইন হচ্ছে…",
    pinHint:
      "পিনটি স্টোর থেকে দেওয়া হয় — পিন না থাকলে বা ভুলে গেলে স্টোরে যোগাযোগ করুন। আপনার শেয়ার লিংকের কোড দিয়ে লগইন হয় না; কোডটি শুধু অর্ডার যুক্ত করার জন্য।",
    applyLink: "পার্টনার হতে আবেদন করুন",
    welcome: "স্বাগতম, {name}",
    rateLabel: "কমিশন হার",
    logout: "লগআউট",
    shareTitle: "আপনার শেয়ার লিংক",
    yourCode: "আপনার কোড",
    copyLink: "লিংক কপি করুন",
    copyCode: "কোড কপি করুন",
    copied: "কপি হয়েছে ✓",
    whatsappShare: "WhatsApp-এ শেয়ার করুন",
    shareText: "এই লিংক থেকে অর্ডার করুন: {link}",
    shareHint:
      "এই লিংক দিয়ে কেউ {days} দিনের মধ্যে অর্ডার করলে অর্ডারটি আপনার নামে যুক্ত হয়। অর্ডার ডেলিভারি হলে কমিশন জমা হয়; রিটার্নের সময়সীমা ({returnDays} দিন) পার হলে তা উত্তোলনযোগ্য হয়।",
    clicksTitle: "ক্লিক ও অর্ডার",
    clicks: "মোট ক্লিক",
    convertedClicks: "অর্ডারে রূপ নিয়েছে",
    ordersCount: "যুক্ত অর্ডার",
    commissionTitle: "কমিশন ও ব্যালেন্স",
    pending: "অপেক্ষমাণ (ডেলিভারি/রিটার্ন সময় বাকি)",
    payable: "উত্তোলনযোগ্য ব্যালেন্স",
    inRequests: "পে-আউট অনুরোধে আছে",
    paid: "পরিশোধিত (স্টোর পাঠিয়েছে)",
    adjustments: "সমন্বয় (রিটার্ন ইত্যাদি)",
    voided: "বাতিল",
    payoutTitle: "পে-আউট অনুরোধ",
    payoutIntro:
      "উত্তোলনযোগ্য ব্যালেন্স পুরোটাই এক অনুরোধে যাবে। অনুরোধ পাঠালেই টাকা যায় না — স্টোর অনুমোদন করে বাইরে থেকে (বিকাশ/নগদ/ব্যাংক) পাঠিয়ে এখানে “পরিশোধিত” চিহ্নিত করে।",
    payoutMethodLabel: "মাধ্যম",
    payoutAccountLabel: "কোন অ্যাকাউন্টে পাঠাতে হবে",
    payoutSubmit: "পে-আউট অনুরোধ পাঠান",
    payoutSending: "পাঠানো হচ্ছে…",
    payoutDone: "✅ অনুরোধ পাঠানো হয়েছে — স্টোর যাচাই করে অনুমোদন দিলে এই পেজেই স্ট্যাটাস দেখতে পাবেন।",
    belowMin: "সর্বনিম্ন পে-আউট {min} — আর {shortfall} হলেই অনুরোধ করা যাবে।",
    nothingPayable: "এখন উত্তোলনযোগ্য ব্যালেন্স নেই।",
    noPayoutRequests: "এখনো কোনো পে-আউট অনুরোধ করেননি।",
    ordersTitle: "আপনার অর্ডারসমূহ",
    colOrder: "অর্ডার",
    colCustomer: "গ্রাহক",
    colAmount: "পরিমাণ",
    colStatus: "স্ট্যাটাস",
    colCommission: "কমিশন",
    noOrders: "এখনো আপনার লিংক দিয়ে কোনো অর্ডার হয়নি।",
    commissionsTitle: "কমিশন তালিকা",
    noCommissions: "এখনো কোনো কমিশন জমা হয়নি।",
    profileTitle: "প্রোফাইল ও পেমেন্ট তথ্য",
    profileHint: "মোবাইল নম্বর ও কোড বদলাতে স্টোরে যোগাযোগ করুন — এগুলো লগইন ও লিংকের পরিচয়।",
    save: "সংরক্ষণ করুন",
    saving: "সংরক্ষণ হচ্ছে…",
    saved: "✅ সংরক্ষিত হয়েছে।",
    pinTitle: "পিন পরিবর্তন",
    currentPin: "বর্তমান পিন",
    newPin: "নতুন পিন (৪–৮ সংখ্যা)",
    confirmPin: "নতুন পিন আবার লিখুন",
    pinSubmit: "পিন বদলান",
    pinDone: "✅ পিন বদলানো হয়েছে। অন্য ডিভাইসের লগইন বন্ধ হয়ে গেছে।",
    pinMismatch: "নতুন পিন দুইবার একই হয়নি।",
    flagOffNote:
      "নোট: এই স্টোরে অ্যাফিলিয়েট প্রোগ্রাম আপাতত বন্ধ — নতুন অর্ডারে কমিশন জমবে না, তবে আপনার জমা ব্যালেন্স দেখা ও উত্তোলনের অনুরোধ করা যাবে।",
    statusPending: "অপেক্ষমাণ",
    statusPayable: "উত্তোলনযোগ্য",
    statusPaid: "পরিশোধিত",
    statusVoid: "বাতিল",
    payoutStatusPending: "অপেক্ষমাণ",
    payoutStatusApproved: "অনুমোদিত",
    payoutStatusPaid: "পরিশোধিত (স্টোর বাইরে থেকে পাঠিয়েছে)",
    payoutStatusRejected: "প্রত্যাখ্যাত",
    errValidation: "কিছু তথ্য ঠিক নেই — ঘরগুলো পরীক্ষা করে আবার চেষ্টা করুন।",
    errPhone: "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (01 দিয়ে শুরু, ১১ ডিজিট)।",
    errDuplicate: "এই মোবাইল নম্বরে ইতিমধ্যে একটি আবেদন পর্যালোচনাধীন আছে। অনুগ্রহ করে অপেক্ষা করুন — নতুন আবেদন লাগবে না।",
    errAlreadyPartner: "এই মোবাইল নম্বরটি ইতিমধ্যে অ্যাফিলিয়েট পার্টনারের। সরাসরি লগইন করুন।",
    errContactStore: "এই মোবাইল নম্বরটি স্টোরে আগে থেকেই নিবন্ধিত। সাহায্যের জন্য স্টোরে যোগাযোগ করুন।",
    errCredentials: "মোবাইল নম্বর বা পিন মেলেনি।",
    errNotActive: "আপনার অ্যাফিলিয়েট অ্যাকাউন্ট এখনো সক্রিয় নয় — স্টোরের সাথে যোগাযোগ করুন।",
    errRate: "অনেকবার চেষ্টা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।",
    errNotConfigured: "পোর্টাল লগইন এই স্টোরে এখনো চালু হয়নি — স্টোরে যোগাযোগ করুন।",
    errPayoutDetails: "পে-আউট মাধ্যম ও অ্যাকাউন্ট তথ্য দিন (নিচের প্রোফাইল অংশে সংরক্ষণও করতে পারেন)।",
    errBelowMinimum: "ব্যালেন্স সর্বনিম্ন পে-আউটের চেয়ে কম।",
    errNothingPayable: "উত্তোলনযোগ্য ব্যালেন্স নেই।",
    errCurrentPin: "বর্তমান পিন মেলেনি।",
    errInvalidPin: "নতুন পিন ৪–৮ সংখ্যার হতে হবে এবং বর্তমান পিন থেকে আলাদা হতে হবে।",
    errGeneric: "কাজটি করা যায়নি — সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।",
    required: "এই ঘরটি আবশ্যক।",
  },
  en: {
    portalTitle: "Affiliate Portal",
    applyTitle: "Apply to become an affiliate partner",
    applyIntro:
      "Share your own link — when an order comes through it, you earn commission on every delivered order. Once your application is approved, the store gives you your link and portal PIN.",
    rateLine: "Commission: {rate}% of the merchandise value of delivered orders (shipping excluded)",
    windowLine: "Orders placed within {days} days of clicking your link are attributed to you.",
    minPayoutLine: "Minimum payout: {amount} — you can request a payout once your balance reaches it.",
    step1Title: "1. Apply",
    step1Body: "Give your name, mobile number and payout method below.",
    step2Title: "2. Review & approval",
    step2Body: "The store team reviews your application and lets you know. Your link only goes live after approval.",
    step3Title: "3. Get your link & PIN",
    step3Body:
      "After approval the store contacts you on your mobile number with a portal PIN. Log in here with that PIN to see your link, commission and payouts.",
    name: "Your name *",
    namePh: "Full name",
    phone: "Mobile number *",
    phoneHint: "After approval you will log in with this number and your portal PIN.",
    email: "Email (optional)",
    payoutMethod: "How should we pay your commission? *",
    payoutBkash: "bKash",
    payoutNagad: "Nagad",
    payoutBank: "Bank account",
    payoutOther: "Other",
    payoutAccount: "Account details (optional)",
    payoutAccountPh: "e.g. bKash personal 01XXXXXXXXX",
    payoutHint: "You can skip this now and add it in the portal after approval.",
    note: "Where will you share? (optional)",
    notePh: "e.g. your Facebook page / YouTube channel name",
    applySubmit: "Submit application",
    applying: "Submitting…",
    applySuccessTitle: "Application submitted ✓",
    applySuccessBody:
      "Thank you! Your application is now under review. If the store team approves it, they will contact you on your mobile number with a portal PIN — then log in to get your link. No link or commission is active before approval.",
    alreadyPartnerLink: "Already a partner? Log in",
    homeLink: "Back to home",
    loginTitle: "Affiliate login",
    loginIntro: "Log in with your mobile number and portal PIN — your link, commission and payouts in one place.",
    pin: "Portal PIN",
    pinPh: "Your PIN (4–8 digits)",
    loginSubmit: "Log in",
    loggingIn: "Logging in…",
    pinHint:
      "The PIN is issued by the store — if you don't have one or forgot it, contact the store. The code in your share link does not log you in; it only attributes orders.",
    applyLink: "Apply to become a partner",
    welcome: "Welcome, {name}",
    rateLabel: "Commission rate",
    logout: "Log out",
    shareTitle: "Your share link",
    yourCode: "Your code",
    copyLink: "Copy link",
    copyCode: "Copy code",
    copied: "Copied ✓",
    whatsappShare: "Share on WhatsApp",
    shareText: "Order from this link: {link}",
    shareHint:
      "Orders placed within {days} days of using this link are attributed to you. Commission is recorded when an order is delivered and becomes payable after the return window ({returnDays} days).",
    clicksTitle: "Clicks & orders",
    clicks: "Total clicks",
    convertedClicks: "Converted to orders",
    ordersCount: "Attributed orders",
    commissionTitle: "Commission & balance",
    pending: "Pending (delivery / return window)",
    payable: "Payable balance",
    inRequests: "In payout requests",
    paid: "Paid (sent by the store)",
    adjustments: "Adjustments (returns etc.)",
    voided: "Void",
    payoutTitle: "Payout request",
    payoutIntro:
      "Your whole payable balance goes into one request. Sending a request does not move money — the store approves it, pays externally (bKash/Nagad/bank) and marks it paid here.",
    payoutMethodLabel: "Method",
    payoutAccountLabel: "Account to pay into",
    payoutSubmit: "Send payout request",
    payoutSending: "Sending…",
    payoutDone: "✅ Request sent — once the store reviews and approves it, you will see the status on this page.",
    belowMin: "Minimum payout is {min} — {shortfall} more to go before you can request.",
    nothingPayable: "You have no payable balance right now.",
    noPayoutRequests: "You have not requested a payout yet.",
    ordersTitle: "Your orders",
    colOrder: "Order",
    colCustomer: "Customer",
    colAmount: "Amount",
    colStatus: "Status",
    colCommission: "Commission",
    noOrders: "No orders through your link yet.",
    commissionsTitle: "Commission list",
    noCommissions: "No commission recorded yet.",
    profileTitle: "Profile & payout details",
    profileHint: "To change your mobile number or code, contact the store — they are your login and link identity.",
    save: "Save",
    saving: "Saving…",
    saved: "✅ Saved.",
    pinTitle: "Change PIN",
    currentPin: "Current PIN",
    newPin: "New PIN (4–8 digits)",
    confirmPin: "Repeat new PIN",
    pinSubmit: "Change PIN",
    pinDone: "✅ PIN changed. Logins on other devices have been signed out.",
    pinMismatch: "The new PIN entries do not match.",
    flagOffNote:
      "Note: the affiliate programme is currently paused on this store — new orders will not earn commission, but you can still see your balance and request payout of what you have earned.",
    statusPending: "Pending",
    statusPayable: "Payable",
    statusPaid: "Paid",
    statusVoid: "Void",
    payoutStatusPending: "Pending",
    payoutStatusApproved: "Approved",
    payoutStatusPaid: "Paid (sent externally by the store)",
    payoutStatusRejected: "Rejected",
    errValidation: "Some details look wrong — please check the fields and try again.",
    errPhone: "Enter a valid Bangladesh mobile number (11 digits starting with 01).",
    errDuplicate: "An application for this mobile number is already under review. Please wait — no need to apply again.",
    errAlreadyPartner: "This mobile number already belongs to an affiliate partner. Please log in instead.",
    errContactStore: "This mobile number is already registered with the store. Please contact the store for help.",
    errCredentials: "Mobile number or PIN did not match.",
    errNotActive: "Your affiliate account is not active yet — please contact the store.",
    errRate: "Too many attempts. Please try again later.",
    errNotConfigured: "Portal login is not set up on this store yet — please contact the store.",
    errPayoutDetails: "Give a payout method and account details (you can also save them in the profile section below).",
    errBelowMinimum: "Your balance is below the minimum payout.",
    errNothingPayable: "You have no payable balance.",
    errCurrentPin: "Current PIN did not match.",
    errInvalidPin: "The new PIN must be 4–8 digits and different from the current PIN.",
    errGeneric: "That did not work — check your connection and try again.",
    required: "This field is required.",
  },
} satisfies Record<Locale, Record<string, string>>;

export type AffiliateStrings = (typeof AFFILIATE_STRINGS)["bn"];

/** Map an API error code to localized copy (never raw server text). */
export function affiliateErrorCopy(s: AffiliateStrings, code: string | undefined): string {
  switch (code) {
    case "VALIDATION_ERROR":
    case "INVALID_INPUT":
      return s.errValidation;
    case "INVALID_PHONE":
      return s.errPhone;
    case "DUPLICATE_APPLICATION":
      return s.errDuplicate;
    case "ALREADY_PARTNER":
      return s.errAlreadyPartner;
    case "PARTNER_EXISTS":
      return s.errContactStore;
    case "INVALID_CREDENTIALS":
      return s.errCredentials;
    case "PARTNER_NOT_ACTIVE":
      return s.errNotActive;
    case "RATE_LIMITED":
      return s.errRate;
    case "PORTAL_NOT_CONFIGURED":
      return s.errNotConfigured;
    case "PAYOUT_DETAILS_MISSING":
      return s.errPayoutDetails;
    case "BELOW_MINIMUM":
      return s.errBelowMinimum;
    case "NOTHING_PAYABLE":
      return s.errNothingPayable;
    case "CURRENT_PIN_MISMATCH":
      return s.errCurrentPin;
    case "INVALID_PIN":
      return s.errInvalidPin;
    default:
      return s.errGeneric;
  }
}
