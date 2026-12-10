/**
 * /sell — "Sell on <store>" vendor application page (Phase 4).
 *
 * Gate: module.vendor_portal OR module.multi_vendor. Both OFF = a
 * real 404, exactly as if the route did not exist (zero storefront
 * change while the add-on is locked). Submissions land in the
 * VendorApplication PENDING queue Admin → Vendors reviews; approval
 * mints the Vendor, after which the seller signs in at /vendor/login
 * with phone + SMS OTP. The page says exactly that — no promise of
 * instant selling.
 */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getBusinessIdentity } from "@/identity/business-identity";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { vendorSellEnabled } from "@/vendors/public-presence";
import SellForm from "./sell-form";

export const dynamic = "force-dynamic";

const STRINGS = {
  bn: {
    title: "{store}-এ বিক্রি করুন",
    metaDescription:
      "{store}-এ আপনার দোকানের পণ্য বিক্রির জন্য আবেদন করুন। অনুমোদনের পর মোবাইল নম্বর ও SMS কোড দিয়ে ভেন্ডর পোর্টালে লগইন করে পণ্য যোগ করুন।",
    intro:
      "আপনার দোকানের তথ্য দিয়ে আবেদন করুন। স্টোর টিম আবেদনটি যাচাই করে অনুমোদন দিলে আপনার মোবাইল নম্বরে যোগাযোগ করা হবে — তারপর ভেন্ডর পোর্টালে SMS কোড দিয়ে লগইন করে পণ্য যোগ ও বিক্রি শুরু করতে পারবেন।",
    step1Title: "১. আবেদন করুন",
    step1Body: "নিচের ফর্মে দোকান ও মালিকের তথ্য দিন।",
    step2Title: "২. যাচাই ও অনুমোদন",
    step2Body: "স্টোর টিম আবেদন পর্যালোচনা করে সিদ্ধান্ত জানাবে।",
    step3Title: "৩. পোর্টালে লগইন",
    step3Body: "অনুমোদনের পর মোবাইল নম্বর ও SMS কোড (OTP) দিয়ে লগইন করে পণ্য যোগ করুন।",
  },
  en: {
    title: "Sell on {store}",
    metaDescription:
      "Apply to sell your shop's products on {store}. After approval, sign in to the vendor portal with your mobile number and an SMS code to add products.",
    intro:
      "Apply with your shop's details. If the store team reviews and approves your application, they will contact you on your mobile number — then you can sign in to the vendor portal with an SMS code, add products, and start selling.",
    step1Title: "1. Apply",
    step1Body: "Fill in your shop and owner details below.",
    step2Title: "2. Review & approval",
    step2Body: "The store team reviews the application and lets you know the decision.",
    step3Title: "3. Portal sign-in",
    step3Body: "After approval, sign in with your mobile number and SMS code (OTP) to add products.",
  },
} satisfies Record<Locale, Record<string, string>>;

async function storeName(locale: Locale): Promise<string> {
  const identity = await getBusinessIdentity().catch(() => null);
  const name = identity?.storeName?.trim();
  if (name) return name;
  return locale === "en" ? "our store" : "আমাদের স্টোর";
}

export async function generateMetadata(): Promise<Metadata> {
  if (!(await vendorSellEnabled())) {
    return { title: "Not found", robots: { index: false, follow: false } };
  }
  const locale = await getRequestLocale();
  const s = pick(locale, STRINGS);
  const store = await storeName(locale);
  return {
    title: interpolate(s.title, { store }),
    description: interpolate(s.metaDescription, { store }),
    alternates: { canonical: "/sell" },
    openGraph: {
      title: interpolate(s.title, { store }),
      description: interpolate(s.metaDescription, { store }),
      type: "website",
      url: "/sell",
      locale: locale === "en" ? "en_US" : "bn_BD",
    },
  };
}

export default async function SellPage() {
  if (!(await vendorSellEnabled())) notFound();
  const locale = await getRequestLocale();
  const s = pick(locale, STRINGS);
  const store = await storeName(locale);

  const steps = [
    [s.step1Title, s.step1Body],
    [s.step2Title, s.step2Body],
    [s.step3Title, s.step3Body],
  ] as const;

  return (
    <main className="mx-auto min-w-0 max-w-3xl px-4 py-8 sm:px-6 lg:py-12">
      <h1 className="break-words font-display text-h1 text-text-main [overflow-wrap:anywhere]">
        {interpolate(s.title, { store })}
      </h1>
      <p className="mt-3 max-w-2xl text-sm leading-7 text-text-muted">{s.intro}</p>

      <ol className="mt-6 grid gap-3 sm:grid-cols-3">
        {steps.map(([title, body]) => (
          <li
            key={title}
            className="rounded-2xl border border-border bg-card p-4 shadow-card"
          >
            <p className="text-sm font-bold text-text-main">{title}</p>
            <p className="mt-1 text-xs leading-5 text-text-muted">{body}</p>
          </li>
        ))}
      </ol>

      <div className="mt-6">
        <SellForm locale={locale} />
      </div>
    </main>
  );
}
