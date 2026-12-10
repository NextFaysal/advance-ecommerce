"use client";

/**
 * /sell application form (Phase 4) — client island. Posts to
 * POST /api/v1/public/vendor-applications, which creates the PENDING
 * VendorApplication the admin queue reviews. Client validation is a
 * courtesy only; the API re-validates everything (BD phone, duplicate
 * phone/application guard, rate limits) and its error CODE is mapped
 * to bn/en copy here — server messages are never shown raw.
 */
import { useState } from "react";
import Link from "next/link";
import { normalizeBdPhone } from "@/checkout/phone";
import { pick, type Locale } from "@/i18n/locale";

const STRINGS = {
  bn: {
    shopName: "দোকানের নাম *",
    shopNamePh: "যেমন: রহিম ফ্যাশন",
    ownerName: "মালিকের নাম *",
    ownerNamePh: "আপনার পুরো নাম",
    phone: "মোবাইল নম্বর *",
    phoneHint: "অনুমোদনের পর এই নম্বরেই SMS কোড দিয়ে ভেন্ডর পোর্টালে লগইন করবেন।",
    email: "ইমেইল (ঐচ্ছিক)",
    address: "দোকান/ব্যবসার ঠিকানা *",
    addressPh: "বাসা/দোকান, রোড, এলাকা",
    district: "জেলা *",
    division: "বিভাগ *",
    descriptionBn: "দোকানের বিবরণ (বাংলা)",
    descriptionEn: "Shop description (English)",
    descriptionHint: "বাংলা বা ইংরেজি — অন্তত একটি বিবরণ দিন। অনুমোদনের পর এটি আপনার দোকানের পেজে দেখাতে পারে।",
    payoutMethod: "পেমেন্ট নেওয়ার মাধ্যম *",
    payoutBkash: "বিকাশ",
    payoutNagad: "নগদ",
    payoutBank: "ব্যাংক অ্যাকাউন্ট",
    payoutOther: "অন্যান্য",
    payoutHint: "অ্যাকাউন্ট নম্বর এখন লাগবে না — অনুমোদনের পর পোর্টালে নিরাপদে দেবেন।",
    submit: "আবেদন জমা দিন",
    submitting: "জমা হচ্ছে…",
    successTitle: "আবেদন জমা হয়েছে ✓",
    successBody:
      "ধন্যবাদ! আপনার আবেদনটি এখন পর্যালোচনার অপেক্ষায় আছে। স্টোর টিম যাচাই করে অনুমোদন দিলে এই মোবাইল নম্বরে যোগাযোগ করা হবে। অনুমোদনের পর ভেন্ডর পোর্টালে গিয়ে মোবাইল নম্বর ও SMS কোড (OTP) দিয়ে লগইন করে পণ্য যোগ করতে পারবেন।",
    portalLink: "ভেন্ডর পোর্টালে যান",
    homeLink: "হোমে ফিরুন",
    errValidation: "কিছু তথ্য ঠিক নেই — লাল চিহ্নিত ঘরগুলো পরীক্ষা করুন।",
    errPhone: "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (01 দিয়ে শুরু, ১১ ডিজিট)।",
    errDescription: "বাংলা বা ইংরেজিতে দোকানের বিবরণ দিন।",
    errDuplicate: "এই মোবাইল নম্বরে ইতিমধ্যে একটি আবেদন পর্যালোচনাধীন আছে। অনুগ্রহ করে অপেক্ষা করুন — নতুন আবেদন লাগবে না।",
    errAlreadyVendor: "এই মোবাইল নম্বরটি ইতিমধ্যে অনুমোদিত ভেন্ডরের। সরাসরি ভেন্ডর পোর্টালে লগইন করুন।",
    errVendorExists: "এই মোবাইল নম্বরটি স্টোরে আগে থেকেই নিবন্ধিত। সাহায্যের জন্য স্টোরে যোগাযোগ করুন।",
    errRate: "অনেকবার চেষ্টা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।",
    errGeneric: "আবেদন জমা দেওয়া যায়নি — সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।",
    required: "এই ঘরটি আবশ্যক।",
  },
  en: {
    shopName: "Shop name *",
    shopNamePh: "e.g. Rahim Fashion",
    ownerName: "Owner name *",
    ownerNamePh: "Your full name",
    phone: "Mobile number *",
    phoneHint: "After approval you will sign in to the vendor portal with an SMS code sent to this number.",
    email: "Email (optional)",
    address: "Shop / business address *",
    addressPh: "House/shop, road, area",
    district: "District *",
    division: "Division *",
    descriptionBn: "দোকানের বিবরণ (বাংলা)",
    descriptionEn: "Shop description (English)",
    descriptionHint: "Give a description in Bangla or English (at least one). After approval it may appear on your shop page.",
    payoutMethod: "Payout method *",
    payoutBkash: "bKash",
    payoutNagad: "Nagad",
    payoutBank: "Bank account",
    payoutOther: "Other",
    payoutHint: "No account number needed now — you will add it securely in the portal after approval.",
    submit: "Submit application",
    submitting: "Submitting…",
    successTitle: "Application submitted ✓",
    successBody:
      "Thank you! Your application is now waiting for review. If the store team approves it, they will contact you on this mobile number. After approval, go to the vendor portal and sign in with your mobile number and the SMS code (OTP) to add your products.",
    portalLink: "Go to the vendor portal",
    homeLink: "Back to home",
    errValidation: "Some details are not right — check the highlighted fields.",
    errPhone: "Enter a valid Bangladeshi mobile number (starts with 01, 11 digits).",
    errDescription: "Describe your shop in Bangla or English.",
    errDuplicate: "An application for this mobile number is already under review. Please wait — no new application is needed.",
    errAlreadyVendor: "This mobile number already belongs to an approved vendor. Sign in to the vendor portal instead.",
    errVendorExists: "This mobile number is already registered with the store. Please contact the store for help.",
    errRate: "Too many attempts. Please try again in a little while.",
    errGeneric: "Could not submit the application — check your connection and try again.",
    required: "This field is required.",
  },
} satisfies Record<Locale, Record<string, string>>;

const inputClass =
  "mt-1.5 min-h-11 w-full rounded-xl border border-border bg-bg-app px-4 py-2.5 text-sm text-text-main outline-none transition placeholder:text-text-subtle focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30";
const labelClass = "block text-sm font-medium text-text-main";
const hintClass = "mt-1 text-xs leading-5 text-text-muted";
const fieldErrorClass = "mt-1 text-xs font-medium text-danger";

type FieldKey =
  | "shopName" | "ownerName" | "phone" | "email" | "addressLine"
  | "district" | "division" | "descriptionBn" | "descriptionEn" | "payoutMethod";

export default function SellForm({ locale }: { locale: Locale }) {
  const s = pick(locale, STRINGS);
  const [values, setValues] = useState<Record<FieldKey, string>>({
    shopName: "", ownerName: "", phone: "", email: "", addressLine: "",
    district: "", division: "", descriptionBn: "", descriptionEn: "",
    payoutMethod: "BKASH",
  });
  const [website, setWebsite] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  function set(key: FieldKey, value: string) {
    setValues((v) => ({ ...v, [key]: value }));
    setFieldErrors((e) => ({ ...e, [key]: undefined }));
  }

  function validate(): boolean {
    const errors: Partial<Record<FieldKey, string>> = {};
    if (values.shopName.trim().length < 2) errors.shopName = s.required;
    if (values.ownerName.trim().length < 2) errors.ownerName = s.required;
    if (!normalizeBdPhone(values.phone.trim())) errors.phone = s.errPhone;
    if (values.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim())) {
      errors.email = s.errValidation;
    }
    if (values.addressLine.trim().length < 5) errors.addressLine = s.required;
    if (values.district.trim().length < 2) errors.district = s.required;
    if (values.division.trim().length < 2) errors.division = s.required;
    if (!values.descriptionBn.trim() && !values.descriptionEn.trim()) {
      errors.descriptionBn = s.errDescription;
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!validate()) {
      setError(s.errValidation);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/v1/public/vendor-applications", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          shopName: values.shopName.trim(),
          ownerName: values.ownerName.trim(),
          phone: values.phone.trim(),
          email: values.email.trim() || null,
          addressLine: values.addressLine.trim(),
          district: values.district.trim(),
          division: values.division.trim(),
          descriptionBn: values.descriptionBn.trim() || null,
          descriptionEn: values.descriptionEn.trim() || null,
          payoutMethod: values.payoutMethod,
          website,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; details?: Array<{ path: string }> };
      };
      if (!res.ok) {
        const code = body.error?.code;
        if (code === "DUPLICATE_APPLICATION") setError(s.errDuplicate);
        else if (code === "ALREADY_VENDOR") setError(s.errAlreadyVendor);
        else if (code === "VENDOR_EXISTS") setError(s.errVendorExists);
        else if (code === "RATE_LIMITED") setError(s.errRate);
        else if (code === "VALIDATION_ERROR") {
          const paths = new Set((body.error?.details ?? []).map((d) => d.path));
          if (paths.has("phone")) {
            setFieldErrors({ phone: s.errPhone });
            setError(s.errPhone);
          } else {
            setError(s.errValidation);
          }
        } else setError(s.errGeneric);
        return;
      }
      setDone(true);
    } catch {
      setError(s.errGeneric);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="rounded-3xl border border-border bg-card p-6 shadow-card sm:p-8">
        <p role="status" className="font-display text-xl font-bold text-text-main">
          {s.successTitle}
        </p>
        <p className="mt-3 text-sm leading-7 text-text-muted">{s.successBody}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link
            href="/vendor/login"
            className="brand-gradient inline-flex min-h-11 items-center rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90"
          >
            {s.portalLink}
          </Link>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center rounded-xl border border-border px-5 text-sm font-semibold text-text-main transition hover:bg-bg-app"
          >
            {s.homeLink}
          </Link>
        </div>
      </div>
    );
  }

  const field = (
    key: FieldKey,
    label: string,
    props: React.InputHTMLAttributes<HTMLInputElement> = {},
    hint?: string,
  ) => (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <input
        value={values[key]}
        onChange={(e) => set(key, e.target.value)}
        className={inputClass}
        aria-invalid={fieldErrors[key] ? true : undefined}
        {...props}
      />
      {hint ? <span className={hintClass}>{hint}</span> : null}
      {fieldErrors[key] ? (
        <span role="alert" className={fieldErrorClass}>{fieldErrors[key]}</span>
      ) : null}
    </label>
  );

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className="rounded-3xl border border-border bg-card p-6 shadow-card sm:p-8"
    >
      <div className="grid gap-5 sm:grid-cols-2">
        {field("shopName", s.shopName, { placeholder: s.shopNamePh, autoComplete: "organization", maxLength: 120 })}
        {field("ownerName", s.ownerName, { placeholder: s.ownerNamePh, autoComplete: "name", maxLength: 120 })}
        {field("phone", s.phone, {
          placeholder: "01XXXXXXXXX", inputMode: "tel", autoComplete: "tel", maxLength: 20,
        }, s.phoneHint)}
        {field("email", s.email, {
          placeholder: "you@example.com", inputMode: "email", autoComplete: "email", maxLength: 200,
        })}
      </div>

      <div className="mt-5">
        {field("addressLine", s.address, {
          placeholder: s.addressPh, autoComplete: "street-address", maxLength: 300,
        })}
      </div>
      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        {field("district", s.district, { autoComplete: "address-level2", maxLength: 100 })}
        {field("division", s.division, { autoComplete: "address-level1", maxLength: 100 })}
      </div>

      <div className="mt-5 grid gap-5">
        <label className="block">
          <span className={labelClass}>{s.descriptionBn}</span>
          <textarea
            value={values.descriptionBn}
            onChange={(e) => set("descriptionBn", e.target.value)}
            rows={3}
            maxLength={1000}
            className={`${inputClass} resize-y`}
            aria-invalid={fieldErrors.descriptionBn ? true : undefined}
          />
          {fieldErrors.descriptionBn ? (
            <span role="alert" className={fieldErrorClass}>{fieldErrors.descriptionBn}</span>
          ) : null}
        </label>
        <label className="block">
          <span className={labelClass}>{s.descriptionEn}</span>
          <textarea
            value={values.descriptionEn}
            onChange={(e) => set("descriptionEn", e.target.value)}
            rows={3}
            maxLength={1000}
            className={`${inputClass} resize-y`}
          />
          <span className={hintClass}>{s.descriptionHint}</span>
        </label>
      </div>

      <fieldset className="mt-5">
        <legend className={labelClass}>{s.payoutMethod}</legend>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(
            [
              ["BKASH", s.payoutBkash],
              ["NAGAD", s.payoutNagad],
              ["BANK", s.payoutBank],
              ["OTHER", s.payoutOther],
            ] as const
          ).map(([value, label]) => (
            <label
              key={value}
              className={`flex min-h-11 cursor-pointer items-center justify-center rounded-xl border px-3 text-sm font-medium transition ${
                values.payoutMethod === value
                  ? "border-brand-500 bg-brand-500/10 text-text-main"
                  : "border-border text-text-muted hover:bg-bg-app"
              }`}
            >
              <input
                type="radio"
                name="payoutMethod"
                value={value}
                checked={values.payoutMethod === value}
                onChange={() => set("payoutMethod", value)}
                className="sr-only"
              />
              {label}
            </label>
          ))}
        </div>
        <p className={hintClass}>{s.payoutHint}</p>
      </fieldset>

      {/* Honeypot — hidden from people, filled by bots. */}
      <div aria-hidden="true" className="absolute -left-[9999px] top-auto h-px w-px overflow-hidden">
        <label>
          Website
          <input
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
            tabIndex={-1}
            autoComplete="off"
          />
        </label>
      </div>

      {error ? (
        <p role="alert" className="mt-5 rounded-xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={busy}
        className="brand-gradient mt-6 flex min-h-12 w-full items-center justify-center rounded-xl text-sm font-semibold text-white shadow-md transition hover:opacity-90 disabled:opacity-60"
      >
        {busy ? s.submitting : s.submit}
      </button>
      <p className="mt-3 text-center text-xs leading-5 text-text-muted">
        {locale === "en"
          ? "Already approved? Sign in with your mobile number — "
          : "ইতিমধ্যে অনুমোদিত? মোবাইল নম্বর দিয়ে লগইন করুন — "}
        <Link href="/vendor/login" className="font-semibold text-brand-600 underline-offset-2 hover:underline">
          {s.portalLink}
        </Link>
      </p>
    </form>
  );
}
