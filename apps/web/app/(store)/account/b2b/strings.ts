/**
 * W5 B2B portal strings (bn+en) — new copy for the buyer-portal
 * completion wave, kept beside the portal page (the account-wide
 * strings stay in ../strings.ts; these keys are portal-only).
 * Same pattern: bn is the source shape, en must match it exactly.
 */
const bn = {
  linesSubtotal: "পণ্যের মোট",
  shippingEstimate: "আনুমানিক ডেলিভারি চার্জ",
  shippingEstimateRange: "আনুমানিক ডেলিভারি চার্জ: {min} – {max} (ঠিকানা অনুযায়ী)",
  grandTotalEstimate: "আনুমানিক সর্বমোট (ডেলিভারিসহ)",
  grandTotalEstimateRange: "আনুমানিক সর্বমোট (ডেলিভারিসহ): {min} – {max}",
  shippingBasisSaved: "আপনার সংরক্ষিত ঠিকানা ({district}) অনুযায়ী হিসাব — চূড়ান্ত চার্জ অর্ডারে বসবে।",
  shippingBasisLastOrder: "আপনার আগের অর্ডারের ঠিকানা ({district}) অনুযায়ী হিসাব — চূড়ান্ত চার্জ অর্ডারে বসবে।",
  shippingBasisRange:
    "আপনার কোনো সংরক্ষিত ঠিকানা নেই — ঢাকার ভিতরে/বাইরে অনুযায়ী রেঞ্জ দেখানো হচ্ছে; ঠিকানা দিলে চূড়ান্ত চার্জ অর্ডারে বসবে।",
  acceptConfirmGrand: "গ্রহণ করলে আনুমানিক সর্বমোট {total} (ডেলিভারিসহ) ক্রেডিটে বুক হবে।",
  acceptConfirmGrandRange:
    "গ্রহণ করলে আনুমানিক সর্বমোট {min} – {max} (ডেলিভারিসহ, ঠিকানা অনুযায়ী) ক্রেডিটে বুক হবে।",
  acceptedPending:
    "কোটেশনটি গৃহীত হয়েছে, কিন্তু অর্ডার তৈরি হয়নি। নিচে ঠিকানা যাচাই করে আবার চেষ্টা করুন, অথবা প্রত্যাখ্যান করুন।",
  acceptedExpires: "আবার চেষ্টা করার শেষ তারিখ: {date}",
  acceptedExpiredNote:
    "গৃহীত কোটেশনের মেয়াদ শেষ — নতুন কোটেশনের জন্য স্টোরে যোগাযোগ করুন।",
  deliveryHeading: "ডেলিভারির তথ্য",
  contactName: "যোগাযোগের নাম",
  contactPhone: "মোবাইল নম্বর (B2B অ্যাকাউন্টের নম্বর)",
  division: "বিভাগ",
  district: "জেলা",
  upazila: "উপজেলা / থানা",
  unionOptional: "ইউনিয়ন (ঐচ্ছিক)",
  addressLine: "বিস্তারিত ঠিকানা",
  addressPrefilledSaved: "আপনার সংরক্ষিত ঠিকানা থেকে পূরণ করা — প্রয়োজনে বদলে নিন।",
  addressPrefilledLastOrder: "আপনার আগের অর্ডারের ঠিকানা থেকে পূরণ করা — প্রয়োজনে বদলে নিন।",
  addressRequiredHint: "ডেলিভারির ঠিকানা দিন — এটি ছাড়া অর্ডার তৈরি হবে না।",
  retryConvert: "আবার চেষ্টা করুন — অর্ডার তৈরি করুন",
  withdraw: "প্রত্যাখ্যান / প্রত্যাহার করুন",
  invoicePdf: "চালান (PDF)",
  trackOrder: "ট্র্যাক করুন",
  dueDate: "পরিশোধের শেষ তারিখ: {date}",
  overdueBadge: "মেয়াদোত্তীর্ণ",
  dueTodayBadge: "আজই শেষ তারিখ",
  oldestDueOverdue: "সবচেয়ে পুরনো বকেয়া মেয়াদোত্তীর্ণ — পরিশোধ না হলে নতুন ক্রেডিট অর্ডার হবে না।",
  creditUsedDerived: "ব্যবহৃত ক্রেডিট (অর্ডার থেকে হিসাব করা বকেয়া)",
  ordersNote:
    "প্রতিটি অর্ডারের চালান (PDF) ডাউনলোড করা যাবে; অর্ডার নম্বর বা ট্র্যাক লিংকে বিস্তারিত অবস্থা দেখা যাবে। মোট, পরিশোধিত ও বকেয়া আসল রেকর্ড থেকে হিসাব করা।",
  tierBreaksLabel: "পরিমাণে ছাড়",
  tierBreakLine: "{qty}+ পিসে ইউনিট মূল্য",
  tierNote:
    "বেশি পরিমাণে অর্ডার করলে ইউনিট মূল্য কমতে পারে — প্রতিটি পণ্যের নিচে পরিমাণ-স্তর দেখানো আছে। RFQ/বাল্ক অর্ডারে লাইনের মোট পরিমাণ অনুযায়ী মূল্য বসবে।",
  priceSearchLabel: "মূল্য তালিকায় খুঁজুন",
  priceSearchPlaceholder: "পণ্যের নাম বা SKU লিখুন…",
  priceSearchBtn: "খুঁজুন",
  priceSearchClear: "সব পণ্য দেখুন",
  pricePageInfo: "পৃষ্ঠা {page} / {totalPages} — মোট {total}টি পণ্য",
  pricePrevPage: "আগের পৃষ্ঠা",
  priceNextPage: "পরের পৃষ্ঠা",
  priceNoSearchResults: "এই খোঁজে কোনো পণ্য পাওয়া যায়নি।",
};

const en: typeof bn = {
  linesSubtotal: "Items subtotal",
  shippingEstimate: "Estimated delivery charge",
  shippingEstimateRange: "Estimated delivery charge: {min} – {max} (by address)",
  grandTotalEstimate: "Estimated grand total (incl. delivery)",
  grandTotalEstimateRange: "Estimated grand total (incl. delivery): {min} – {max}",
  shippingBasisSaved:
    "Estimated for your saved address ({district}) — the final charge is set on the order.",
  shippingBasisLastOrder:
    "Estimated for your last order's address ({district}) — the final charge is set on the order.",
  shippingBasisRange:
    "You have no saved address — showing the inside/outside-Dhaka range; the final charge is set on the order once you give an address.",
  acceptConfirmGrand:
    "Accepting books an estimated grand total of {total} (incl. delivery) on credit.",
  acceptConfirmGrandRange:
    "Accepting books an estimated grand total of {min} – {max} (incl. delivery, by address) on credit.",
  acceptedPending:
    "This quotation was accepted but no order was created yet. Check the delivery details below and retry, or decline it.",
  acceptedExpires: "Retry by: {date}",
  acceptedExpiredNote:
    "This accepted quotation has expired — ask the store for a fresh quotation.",
  deliveryHeading: "Delivery details",
  contactName: "Contact name",
  contactPhone: "Mobile number (your B2B account number)",
  division: "Division",
  district: "District",
  upazila: "Upazila / Thana",
  unionOptional: "Union (optional)",
  addressLine: "Full address",
  addressPrefilledSaved: "Prefilled from your saved address — edit if needed.",
  addressPrefilledLastOrder: "Prefilled from your last order's address — edit if needed.",
  addressRequiredHint: "Enter a delivery address — the order cannot be created without one.",
  retryConvert: "Retry — create the order",
  withdraw: "Decline / withdraw",
  invoicePdf: "Invoice (PDF)",
  trackOrder: "Track",
  dueDate: "Payment due date: {date}",
  overdueBadge: "Overdue",
  dueTodayBadge: "Due today",
  oldestDueOverdue:
    "Your oldest due is overdue — no new credit order until it is paid.",
  creditUsedDerived: "Credit used (dues calculated from orders)",
  ordersNote:
    "Download each order's invoice (PDF); use the order number or track link for detailed status. Total, paid and due are calculated from the actual records.",
  tierBreaksLabel: "Quantity breaks",
  tierBreakLine: "Unit price at {qty}+ pcs",
  tierNote:
    "Ordering more can lower the unit price — quantity breaks are shown under each product. RFQ/bulk lines are priced by the line's total quantity.",
  priceSearchLabel: "Search the price list",
  priceSearchPlaceholder: "Type a product name or SKU…",
  priceSearchBtn: "Search",
  priceSearchClear: "Show all products",
  pricePageInfo: "Page {page} of {totalPages} — {total} products",
  pricePrevPage: "Previous page",
  priceNextPage: "Next page",
  priceNoSearchResults: "No product matches this search.",
};

export const B2B_PORTAL_STRINGS = { bn, en } as const;
export type B2bPortalStrings = typeof bn;
