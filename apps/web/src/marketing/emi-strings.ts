/**
 * Real EMI storefront strings (W2, 2026-12-13) — doc-30 pattern.
 *
 * Shared by the PDP note (EmiNote, server), the cart line
 * (EmiCartLine, client) and the checkout EMI panel
 * (EmiCheckoutPanel, client) so the three surfaces quote EMI in
 * identical words. Checkout-page chrome strings stay in
 * src/checkout/strings.ts per that file's rule; the EMI panel is a
 * shared marketing component (like EmiCheckoutNote before it), so
 * its copy lives here with the other EMI surfaces.
 *
 * HONESTY RULES baked into the copy:
 * - Figures are ESTIMATES from the merchant's admin rate table; the
 *   hosted gateway page (SSLCommerz) and the issuing bank set the
 *   final terms — every surface says so ("চূড়ান্ত শর্ত
 *   ব্যাংক/গেটওয়ের").
 * - "০% সুদ" is claimed only where the bank/merchant bears the
 *   interest; customer-borne plans show the interest amount.
 *
 * Dictionary typing follows doc 30: `bn` plain, `en` typed as the
 * mapped EmiStrings so a missing/extra key fails compilation.
 */
import type { Locale } from "@/i18n/locale";

const bn = {
  // Headline / titles
  title: "EMI সুবিধা ব্যাংক কার্ডে",
  fromMonthly: "EMI শুরু মাসে {amount} থেকে",
  fromMonthlyMonths: "EMI শুরু মাসে {amount} থেকে ({months} মাসের কিস্তিতে)",
  viewPlans: "সব ব্যাংকের কিস্তির হিসাব দেখুন",
  cartLine: "EMI-তে মাসে {amount} থেকে ({months} মাস) — চেকআউটে ব্যাংক ও মেয়াদ বেছে নিন",
  variantNote: "ভ্যারিয়েন্ট অনুযায়ী মূল্য বদলালে কিস্তির পরিমাণও বদলাবে।",
  estimateNote:
    "এই হিসাব আনুমানিক — চূড়ান্ত শর্ত ব্যাংক/গেটওয়ের; পেমেন্টের সময় গেটওয়ের পেজেই চূড়ান্ত কিস্তি দেখানো হবে।",

  // Plan table (PDP)
  colBank: "ব্যাংক",
  colTenure: "মেয়াদ",
  colMonthly: "মাসিক কিস্তি",
  colTotal: "মোট পরিশোধ",
  colInterest: "সুদ",
  monthsUnit: "{months} মাস",
  perMonthSuffix: "/মাস",
  zeroInterest: "০% সুদ",
  interestAmount: "সুদ {amount}",

  // Bearer labels — who pays the interest
  bearerBank: "সুদ ব্যাংক বহন করবে — আপনার জন্য ০% সুদ",
  bearerMerchant: "সুদ দোকান বহন করবে — আপনার জন্য ০% সুদ",
  bearerCustomer: "সুদ আপনার কিস্তির সঙ্গে যোগ হবে",
  bearerBankShort: "ব্যাংক বহন করে",
  bearerMerchantShort: "দোকান বহন করে",
  bearerCustomerShort: "আপনি বহন করবেন",

  // Checkout panel
  checkoutToggle: "EMI কিস্তিতে পরিশোধ করুন (ব্যাংক কার্ড)",
  checkoutToggleHint:
    "SSLCommerz-এর নিরাপদ পেজে কার্ড দিয়ে কিস্তি চালু হবে — মোট টাকা একবারেই কার্ডে ধার্য হবে, ব্যাংক মাসে মাসে কাটবে।",
  bankLabel: "ব্যাংক বেছে নিন",
  tenureLabel: "মেয়াদ বেছে নিন",
  planSummary: "মাসে {monthly} × {months} মাস — মোট পরিশোধ {total}",
  planSummaryInterest: "এর মধ্যে সুদ {amount}",
  belowMin:
    "EMI-র জন্য অর্ডারের মোট কমপক্ষে {min} হতে হবে — বর্তমান মোট {total}, তাই এই অর্ডারে EMI পাওয়া যাবে না।",
  belowMinShort: "EMI পেতে মোট কমপক্ষে {min} লাগবে",
  selectSslHint: "EMI চালু করলে পেমেন্ট মাধ্যম হিসেবে SSLCommerz (কার্ড) বেছে নেওয়া হবে।",
  errSelectBankTenure: "EMI-র জন্য ব্যাংক ও মেয়াদ বেছে নিন, অথবা EMI বন্ধ করে অর্ডার করুন।",
  errBelowMinSubmit:
    "অর্ডারের মোট EMI-র সর্বনিম্ন পরিমাণের ({min}) নিচে নেমে গেছে — EMI বন্ধ করে আবার চেষ্টা করুন।",

  // Order confirmation (W4): the frozen plan from meta.emi
  confirmTitle: "আপনার EMI পরিকল্পনা",
  confirmPlan: "{bank} — মাসে {monthly} × {months} মাস",
  confirmTotal: "মোট পরিশোধযোগ্য {total}",
  confirmInterestIncluded: "এর মধ্যে সুদ {amount} (আপনি বহন করবেন)",
  confirmZeroInterest: "আপনার জন্য ০% সুদ",
  confirmStatusPending:
    "অবস্থা: EMI পেমেন্ট বাকি — গেটওয়ের নিরাপদ পেজে কার্ড দিয়ে পেমেন্ট সম্পন্ন করুন। পেমেন্টের পর ব্যাংক কিস্তিতে রূপান্তর করতে ৫–৭ কর্মদিবস নিতে পারে; তখন পর্যন্ত EMI ব্যাংক-নিশ্চিত নয়।",

  // Legacy display-only note (module.emi OFF path, unchanged terms)
  legacyLine: "{months} মাসের কিস্তি: মাসে {monthly} (মোট {total})",
  legacySurcharge: "সারচার্জ {amount}",
};

export type EmiStrings = { [K in keyof typeof bn]: string };

const en: EmiStrings = {
  title: "EMI available on bank cards",
  fromMonthly: "EMI from {amount}/month",
  fromMonthlyMonths: "EMI from {amount}/month ({months}-month plan)",
  viewPlans: "See instalment plans for all banks",
  cartLine: "EMI from {amount}/month ({months} months) — choose bank and tenure at checkout",
  variantNote: "Instalment amounts change if the variant price changes.",
  estimateNote:
    "These figures are estimates — final terms are set by the bank/gateway; the gateway payment page shows the final instalment.",

  colBank: "Bank",
  colTenure: "Tenure",
  colMonthly: "Monthly",
  colTotal: "Total payable",
  colInterest: "Interest",
  monthsUnit: "{months} months",
  perMonthSuffix: "/month",
  zeroInterest: "0% interest",
  interestAmount: "interest {amount}",

  bearerBank: "Interest borne by the bank — 0% interest for you",
  bearerMerchant: "Interest borne by the store — 0% interest for you",
  bearerCustomer: "Interest is added to your instalments",
  bearerBankShort: "borne by bank",
  bearerMerchantShort: "borne by store",
  bearerCustomerShort: "borne by you",

  checkoutToggle: "Pay in EMI instalments (bank card)",
  checkoutToggleHint:
    "Instalments start on SSLCommerz's secure page with your card — the full amount is charged to the card once and your bank collects it monthly.",
  bankLabel: "Choose your bank",
  tenureLabel: "Choose tenure",
  planSummary: "{monthly}/month × {months} months — total payable {total}",
  planSummaryInterest: "including {amount} interest",
  belowMin:
    "EMI needs an order total of at least {min} — the current total is {total}, so EMI is not available for this order.",
  belowMinShort: "EMI needs a total of at least {min}",
  selectSslHint: "Turning EMI on selects SSLCommerz (card) as the payment method.",
  errSelectBankTenure: "Choose a bank and tenure for EMI, or turn EMI off to place the order.",
  errBelowMinSubmit:
    "The order total has dropped below the EMI minimum ({min}) — turn EMI off and try again.",

  confirmTitle: "Your EMI plan",
  confirmPlan: "{bank} — {monthly}/month × {months} months",
  confirmTotal: "Total payable {total}",
  confirmInterestIncluded: "including {amount} interest (borne by you)",
  confirmZeroInterest: "0% interest for you",
  confirmStatusPending:
    "Status: EMI payment pending — complete payment with your card on the gateway's secure page. After payment, your bank can take 5-7 working days to convert it to instalments; until then the EMI is not bank-confirmed.",

  legacyLine: "{months}-month instalments: {monthly}/month (total {total})",
  legacySurcharge: "surcharge {amount}",
};

export const EMI_STRINGS: Record<Locale, EmiStrings> = { bn, en };
