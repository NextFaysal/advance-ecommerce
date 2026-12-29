/**
 * Unified language system (doc 30) — SHARED UI dictionary.
 *
 * Common words every surface needs (navigation, cart, account, generic
 * actions and states). Domain surfaces keep their own dictionaries next
 * to their code, but they ALL follow this shape: a `bn` object typed
 * once, and `en` typed as `typeof bn` — TypeScript then refuses to
 * compile a dictionary whose key sets differ, which is how "one locale
 * is missing half the strings" (the old mix problem) becomes impossible.
 *
 * Usage: `const t = pick(locale, COMMON_STRINGS)` in server components,
 * or `const { t } = useLocale()` (t = the common dict for the active
 * locale) in client components.
 */
import type { Locale } from "./locale";

const bn = {
  // Brand / navigation
  home: "হোম",
  shop: "শপ",
  categories: "ক্যাটাগরি",
  allProducts: "সব পণ্য",
  search: "খুঁজুন",
  searchPlaceholder: "পণ্য খুঁজুন…",
  cart: "কার্ট",
  wishlist: "উইশলিস্ট",
  compare: "তুলনা",
  account: "অ্যাকাউন্ট",
  myAccount: "আমার অ্যাকাউন্ট",
  login: "লগইন",
  register: "রেজিস্টার",
  logout: "লগআউট",
  trackOrder: "অর্ডার ট্র্যাক করুন",
  // Short form for narrow tiles (mobile menu quick actions), where
  // the full "…করুন" label truncated.
  trackOrderShort: "অর্ডার ট্র্যাক",
  offers: "অফার",
  menu: "মেনু",
  close: "বন্ধ করুন",
  language: "ভাষা",

  // Commerce
  addToCart: "কার্টে যোগ করুন",
  buyNow: "এখনই কিনুন",
  checkout: "চেকআউট",
  price: "দাম",
  total: "মোট",
  subtotal: "সাবটোটাল",
  deliveryCharge: "ডেলিভারি চার্জ",
  discount: "ছাড়",
  free: "ফ্রি",
  inStock: "স্টকে আছে",
  outOfStock: "স্টক শেষ",
  quantity: "পরিমাণ",
  orderNow: "অর্ডার করুন",
  viewAll: "সব দেখুন",
  details: "বিস্তারিত",
  reviews: "রিভিউ",

  // Generic actions / states
  save: "সেভ করুন",
  saving: "সেভ হচ্ছে…",
  cancel: "বাতিল",
  delete: "মুছে ফেলুন",
  edit: "সম্পাদনা",
  add: "যোগ করুন",
  back: "পেছনে",
  next: "পরবর্তী",
  previous: "আগের",
  submit: "জমা দিন",
  loading: "লোড হচ্ছে…",
  noResults: "কিছু পাওয়া যায়নি",
  yes: "হ্যাঁ",
  no: "না",
  status: "অবস্থা",
  actions: "অ্যাকশন",
  name: "নাম",
  phone: "ফোন",
  email: "ইমেইল",
  address: "ঠিকানা",
  date: "তারিখ",
  all: "সব",

  // Utility pages (404 / offline) — doc 32 P7: this copy used to be
  // hardcoded Bangla in app/not-found.tsx and app/offline/*; the bn
  // values below are those originals verbatim, en is the translation.
  notFoundTitle: "পেজটি পাওয়া যায়নি",
  notFoundBody:
    "আপনি যে পেজটি খুঁজছেন তা সরে গেছে অথবা লিংকটি ভুল। দোকান থেকে আবার শুরু করুন — পছন্দের পণ্য অপেক্ষা করছে।",
  notFoundShopCta: "দোকানে যান",
  notFoundHomeCta: "হোমপেজ",
  notFoundCategoriesLabel: "জনপ্রিয় ক্যাটাগরি",
  notFoundShortcutsLabel: "দরকারি লিংক",
  offlineMetaTitle: "অফলাইন",
  offlineMetaDescription: "ইন্টারনেট সংযোগ নেই। সংযোগ ফিরে এলে আবার চেষ্টা করুন।",
  offlineTitle: "ইন্টারনেট সংযোগ নেই",
  offlineBody:
    "আপনি এখন অফলাইনে আছেন। আগে দেখা পেজগুলো ক্যাশ থেকে খুলতে পারে, কিন্তু নতুন অর্ডার, পেমেন্ট বা স্টক আপডেটের জন্য ইন্টারনেট লাগবে। সংযোগ ফিরে এলে আবার চেষ্টা করুন।",
  offlineRetry: "আবার চেষ্টা করুন",
  offlineHomeCta: "হোমপেজে যান",
  offlineFootnote:
    "আপনার কার্টের পণ্য এই ডিভাইসেই সংরক্ষিত আছে — সংযোগ ফিরলে সেখান থেকেই কেনাকাটা চালিয়ে যেতে পারবেন।",

  // PDP shared islands (age gate + description section) — these
  // components are theme-agnostic, so their copy lives in the common
  // dictionary and follows the page locale via useLocale().t.
  ageGateTitle: "বয়স-সীমাবদ্ধ পণ্য",
  ageGateBody:
    "এই পণ্যটি কিনতে আপনার বয়স কমপক্ষে {minAge} বছর হতে হবে। আপনি নিশ্চিত করছেন আপনার বয়স {minAge}+ — এটি একটি স্ব-ঘোষণা (attestation); আমরা কোনো পরিচয়পত্র বা জন্মতারিখ যাচাই করি না। চেকআউটের সময়ও এই নিশ্চিতকরণটি অর্ডারে রেকর্ড হবে।",
  ageGateConfirm: "আপনি নিশ্চিত করছেন আপনার বয়স {minAge}+",
  ageGateContinue: "নিশ্চিত করে এগিয়ে যান",
  descriptionHeading: "পণ্যের বিবরণ",
  descriptionLanguageLabel: "বিবরণের ভাষা",

  // Password reset on the sign-in form (E1) — AuthForms lives in
  // src/customer-auth, so its copy lives here in the common
  // dictionary rather than the account page's own slice.
  forgotPassword: "পাসওয়ার্ড ভুলে গেছেন?",
  resetPasswordTitle: "OTP দিয়ে নতুন পাসওয়ার্ড সেট করুন",
  resetPasswordDesc:
    "আপনার মোবাইল নম্বরে একটি ৬ সংখ্যার কোড পাঠানো হবে। কোডটি দিয়ে নতুন পাসওয়ার্ড সেট করলেই লগইন হয়ে যাবে।",
  resetPhoneLabel: "মোবাইল নম্বর",
  resetSendCode: "কোড পাঠান",
  resetCodeSent: "কোড পাঠানোর অনুরোধ কিউতে দেওয়া হয়েছে। ৬ সংখ্যার কোডটি ১০ মিনিট বৈধ।",
  resetSimulated: "ডেমো মোড: SMS গেটওয়ে সেটআপ হয়নি — আসল SMS পাঠানো হয়নি, কোডটি শুধু কিউতে আছে।",
  resetCodeLabel: "৬ সংখ্যার কোড",
  resetNewPasswordLabel: "নতুন পাসওয়ার্ড",
  resetPolicyHint: "কমপক্ষে ৮ অক্ষর।",
  resetSubmit: "নতুন পাসওয়ার্ড সেট করে লগইন করুন",
  resetBack: "পাসওয়ার্ড লগইনে ফিরুন",
  resetChangeNumber: "নম্বর বদলান",
  resetResend: "আবার কোড পাঠান",
  resetGenericError: "কিছু একটা সমস্যা হয়েছে। আবার চেষ্টা করুন।",

  // Footer
  aboutUs: "আমাদের সম্পর্কে",
  contactUs: "যোগাযোগ",
  privacyPolicy: "গোপনীয়তা নীতি",
  terms: "শর্তাবলি",
  refundPolicy: "রিফান্ড নীতি",
  shippingPolicy: "শিপিং নীতি",
  faq: "সাধারণ জিজ্ঞাসা",
  customerService: "কাস্টমার সার্ভিস",
  quickLinks: "দ্রুত লিংক",
  allRightsReserved: "সর্বস্বত্ব সংরক্ষিত",
};

/**
 * Same KEYS as bn, values are plain strings (NOT bn's literal types —
 * `as const` on bn would make every value a unique literal type and no
 * English string could ever satisfy it). Missing/extra keys in `en`
 * still fail to compile, which is the parity guarantee we actually want.
 */
export type CommonStrings = { [K in keyof typeof bn]: string };

const en: CommonStrings = {
  home: "Home",
  shop: "Shop",
  categories: "Categories",
  allProducts: "All Products",
  search: "Search",
  searchPlaceholder: "Search products…",
  cart: "Cart",
  wishlist: "Wishlist",
  compare: "Compare",
  account: "Account",
  myAccount: "My Account",
  login: "Login",
  register: "Register",
  logout: "Logout",
  trackOrder: "Track Order",
  trackOrderShort: "Track Order",
  offers: "Offers",
  menu: "Menu",
  close: "Close",
  language: "Language",

  addToCart: "Add to Cart",
  buyNow: "Buy Now",
  checkout: "Checkout",
  price: "Price",
  total: "Total",
  subtotal: "Subtotal",
  deliveryCharge: "Delivery Charge",
  discount: "Discount",
  free: "Free",
  inStock: "In Stock",
  outOfStock: "Out of Stock",
  quantity: "Quantity",
  orderNow: "Order Now",
  viewAll: "View All",
  details: "Details",
  reviews: "Reviews",

  save: "Save",
  saving: "Saving…",
  cancel: "Cancel",
  delete: "Delete",
  edit: "Edit",
  add: "Add",
  back: "Back",
  next: "Next",
  previous: "Previous",
  submit: "Submit",
  loading: "Loading…",
  noResults: "Nothing found",
  yes: "Yes",
  no: "No",
  status: "Status",
  actions: "Actions",
  name: "Name",
  phone: "Phone",
  email: "Email",
  address: "Address",
  date: "Date",
  all: "All",

  notFoundTitle: "Page not found",
  notFoundBody:
    "The page you're looking for has moved or the link is wrong. Start again from the shop — your favourite products are waiting.",
  notFoundShopCta: "Go to Shop",
  notFoundHomeCta: "Homepage",
  notFoundCategoriesLabel: "Popular categories",
  notFoundShortcutsLabel: "Useful links",
  offlineMetaTitle: "Offline",
  offlineMetaDescription: "No internet connection. Please try again when you're back online.",
  offlineTitle: "No internet connection",
  offlineBody:
    "You're offline right now. Pages you've already visited may open from cache, but new orders, payments and stock updates need an internet connection. Please try again when you're back online.",
  offlineRetry: "Try again",
  offlineHomeCta: "Go to homepage",
  offlineFootnote:
    "The items in your cart are saved on this device — when the connection returns, you can pick up shopping right where you left off.",

  ageGateTitle: "Age-restricted product",
  ageGateBody:
    "You must be at least {minAge} years old to buy this product. You are confirming that you are {minAge}+ — this is a self-declaration (attestation); we do not verify any identity document or date of birth. This confirmation will also be recorded on your order at checkout.",
  ageGateConfirm: "I confirm I am at least {minAge} years old.",
  ageGateContinue: "Confirm & continue",
  descriptionHeading: "Product description",
  descriptionLanguageLabel: "Description language",

  forgotPassword: "Forgot your password?",
  resetPasswordTitle: "Set a new password with OTP",
  resetPasswordDesc:
    "We'll send a 6-digit code to your mobile number. Set a new password with it and you'll be logged in.",
  resetPhoneLabel: "Mobile number",
  resetSendCode: "Send code",
  resetCodeSent: "Your code request has been queued. The 6-digit code is valid for 10 minutes.",
  resetSimulated: "Demo mode: no SMS gateway is configured — no real SMS was sent; the code is only queued.",
  resetCodeLabel: "6-digit code",
  resetNewPasswordLabel: "New password",
  resetPolicyHint: "At least 8 characters.",
  resetSubmit: "Set new password & log in",
  resetBack: "Back to password login",
  resetChangeNumber: "Change number",
  resetResend: "Resend code",
  resetGenericError: "Something went wrong. Please try again.",

  aboutUs: "About Us",
  contactUs: "Contact",
  privacyPolicy: "Privacy Policy",
  terms: "Terms & Conditions",
  refundPolicy: "Refund Policy",
  shippingPolicy: "Shipping Policy",
  faq: "FAQ",
  customerService: "Customer Service",
  quickLinks: "Quick Links",
  allRightsReserved: "All rights reserved",
};

export const COMMON_STRINGS: Record<Locale, CommonStrings> = { bn, en };
