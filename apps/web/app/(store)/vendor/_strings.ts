/** Vendor portal UI strings (Phase 4) — bn/en pairs, keys never localize. */
import type { Locale } from "@/i18n/locale";

export const VENDOR_STRINGS = {
  bn: {
    portal: "ভেন্ডর পোর্টাল",
    dashboard: "ড্যাশবোর্ড",
    products: "আমার পণ্য",
    orders: "অর্ডার",
    returns: "রিটার্ন",
    payouts: "পে-আউট",
    kyc: "KYC যাচাই",
    profile: "প্রোফাইল",
    logout: "লগআউট",
    locked: "এই মডিউলটি এই স্টোরে বন্ধ আছে। ভেন্ডর পোর্টাল চালু করতে স্টোর কর্তৃপক্ষকে বলুন।",
    sales: "মোট বিক্রি (আমার পণ্য)",
    pendingOrders: "অপেক্ষমাণ অর্ডার",
    productStates: "পণ্যের অবস্থা",
    balance: "উত্তোলনযোগ্য ব্যালেন্স",
    pendingEarnings: "অপেক্ষমাণ আয় (ম্যাচিউর হয়নি)",
    payable: "পরিশোধযোগ্য",
    paidOut: "পরিশোধিত (রেকর্ডকৃত)",
    held: "অনুরোধে আটকে আছে",
    debt: "বকেয়া (ক্লব্যাক ঋণ)",
    commission: "প্ল্যাটফর্ম কমিশন",
    kycState: "KYC অবস্থা",
    accountState: "অ্যাকাউন্ট অবস্থা",
    commissionRate: "কমিশন হার",
    viewAll: "সব দেখুন",
    noData: "এখনো কোনো তথ্য নেই।",
    approval: {
      PENDING_REVIEW: "রিভিউয়ের অপেক্ষায়",
      APPROVED: "অনুমোদিত",
      REJECTED: "প্রত্যাখ্যাত",
      CHANGES_REQUESTED: "পরিবর্তন চাওয়া হয়েছে",
    } as Record<string, string>,
    account: {
      ACTIVE: "সক্রিয়",
      PENDING: "অনুমোদনের অপেক্ষায়",
      SUSPENDED: "স্থগিত",
      REJECTED: "প্রত্যাখ্যাত",
    } as Record<string, string>,
  },
  en: {
    portal: "Vendor Portal",
    dashboard: "Dashboard",
    products: "My Products",
    orders: "Orders",
    returns: "Returns",
    payouts: "Payouts",
    kyc: "KYC Verification",
    profile: "Profile",
    logout: "Log out",
    locked: "This module is turned off for this store. Ask the store to enable the vendor portal.",
    sales: "Total sales (my products)",
    pendingOrders: "Pending orders",
    productStates: "Product states",
    balance: "Withdrawable balance",
    pendingEarnings: "Pending earnings (not matured)",
    payable: "Payable",
    paidOut: "Paid out (recorded)",
    held: "Held by requests",
    debt: "Debt (clawback owed)",
    commission: "Platform commission",
    kycState: "KYC status",
    accountState: "Account status",
    commissionRate: "Commission rate",
    viewAll: "View all",
    noData: "Nothing here yet.",
    approval: {
      PENDING_REVIEW: "Awaiting review",
      APPROVED: "Approved",
      REJECTED: "Rejected",
      CHANGES_REQUESTED: "Changes requested",
    } as Record<string, string>,
    account: {
      ACTIVE: "Active",
      PENDING: "Awaiting approval",
      SUSPENDED: "Suspended",
      REJECTED: "Rejected",
    } as Record<string, string>,
  },
};

export type VendorStrings = (typeof VENDOR_STRINGS)[Locale];

export const inputClass =
  "mt-1 min-h-[44px] w-full rounded-xl border border-border bg-card px-3 py-2 text-sm text-text-main focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";
export const labelClass = "block text-sm font-medium text-text-main";
export const primaryBtn =
  "inline-flex min-h-[44px] items-center justify-center rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60";
export const ghostBtn =
  "inline-flex min-h-[44px] items-center justify-center rounded-xl border border-border px-4 py-2 text-sm font-medium text-text-main transition hover:bg-brand-50 disabled:opacity-60";
export const cardClass = "rounded-3xl border border-border bg-card p-5 shadow-card sm:p-6";
export const errorClass =
  "rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300";
export const okClass =
  "rounded-xl bg-green-50 px-3 py-2 text-sm text-green-700 dark:bg-green-950 dark:text-green-300";

/** Pick the localized API error message from a coded error body. */
export function apiErrorMessage(body: unknown, locale: Locale, fallback: string): string {
  const err = (body as { error?: { message?: string; messageEn?: string } })?.error;
  if (!err) return fallback;
  return (locale === "en" ? err.messageEn : err.message) ?? err.message ?? fallback;
}

/** "1234.50" -> 123450 poisha; null when malformed (string math, no floats). */
export function takaToPoisha(raw: string): number | null {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!m) return null;
  const poisha = Number(m[1]) * 100 + Number(((m[2] ?? "") + "00").slice(0, 2));
  return Number.isSafeInteger(poisha) ? poisha : null;
}

export function poishaToTakaInput(poisha: number | null | undefined): string {
  if (poisha == null) return "";
  const taka = Math.trunc(poisha / 100);
  const paisa = poisha % 100;
  return paisa === 0 ? String(taka) : `${taka}.${String(paisa).padStart(2, "0")}`;
}
