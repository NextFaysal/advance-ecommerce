"use client";

/**
 * Vendor portal login form (ADV-13) — two steps:
 *  1. phone -> POST /api/v1/public/vendor/login/request-otp
 *     (the code is queued for SMS delivery by the worker);
 *  2. code  -> POST /api/v1/public/vendor/login/verify
 *     (the API sets the httpOnly session cookie).
 * This component never sees a token. Delivery copy is kept honest:
 * the code is QUEUED for the SMS worker — this form never claims an
 * SMS has already reached the phone.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { apiErrorMessage } from "../_strings";

const T = {
  bn: {
    phone: "মোবাইল নম্বর", code: "৬ সংখ্যার কোড", send: "SMS কোড পাঠান",
    sending: "কোড পাঠানো হচ্ছে…", login: "লগইন করুন", verifying: "যাচাই হচ্ছে…",
    resend: "আবার কোড পাঠান",
    hint: "নম্বরটি আপনার ভেন্ডর অ্যাকাউন্টে দেওয়া নম্বর হতে হবে। কোডটি একবারই ব্যবহার করা যায় এবং ১০ মিনিট পর্যন্ত বৈধ থাকে।",
    queued: "কোডটি SMS পাঠানোর জন্য কিউতে দেওয়া হয়েছে — SMS পৌঁছালে ১০ মিনিটের মধ্যে কোডটি দিয়ে লগইন করুন।",
    notQueued: "কোড তৈরি হয়েছে, তবে SMS কিউতে দেওয়া যায়নি — কিছুক্ষণ পরে আবার চেষ্টা করুন।",
    otpFailed: "কোড চাওয়া যায়নি — আবার চেষ্টা করুন।",
    otpConn: "কোড চাওয়া যায়নি — সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।",
    loginFailed: "লগইন করা যায়নি — আবার চেষ্টা করুন।",
    loginConn: "লগইন করা যায়নি — সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।",
  },
  en: {
    phone: "Mobile number", code: "6-digit code", send: "Send SMS code",
    sending: "Sending code…", login: "Log in", verifying: "Verifying…",
    resend: "Resend code",
    hint: "Use the number on your vendor account. The code works once and stays valid for 10 minutes.",
    queued: "The code is queued for SMS delivery — log in with it within 10 minutes of arrival.",
    notQueued: "The code was created but could not be queued for SMS — try again shortly.",
    otpFailed: "Could not request a code — try again.",
    otpConn: "Could not request a code — check your connection and try again.",
    loginFailed: "Could not log in — try again.",
    loginConn: "Could not log in — check your connection and try again.",
  },
};

export default function VendorLoginForm() {
  const router = useRouter();
  const { locale } = useLocale();
  const t = pick(locale, T);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function requestOtp(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/public/vendor/login/request-otp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
        meta?: { delivery?: string };
      };
      if (!res.ok) {
        setError(apiErrorMessage(body, locale, t.otpFailed));
        return;
      }
      setStep("code");
      setNotice(
        body.meta?.delivery === "queued"
          ? t.queued
          : t.notQueued,
      );
    } catch {
      setError(t.otpConn);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/public/vendor/login/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone, code }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setError(apiErrorMessage(body, locale, t.loginFailed));
        return;
      }
      router.push("/vendor");
      router.refresh();
    } catch {
      setError(t.loginConn);
    } finally {
      setBusy(false);
    }
  }

  const inputClass =
    "mt-1.5 h-12 w-full rounded-xl border border-border bg-bg-app px-4 text-sm text-text-main outline-none transition placeholder:text-text-subtle focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30";

  if (step === "phone") {
    return (
      <form onSubmit={requestOtp} className="mt-6 space-y-4">
        <label className="block">
          <span className="text-sm font-medium text-text-main">{t.phone}</span>
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
            autoComplete="tel"
            placeholder="01XXXXXXXXX"
            className={inputClass}
            required
          />
        </label>
        {error ? (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={busy}
          className="brand-gradient h-12 w-full rounded-xl text-sm font-semibold text-white shadow-md transition hover:opacity-90 disabled:opacity-60"
        >
          {busy ? t.sending : t.send}
        </button>
        <p className="text-xs leading-6 text-text-muted">
{t.hint}
        </p>
      </form>
    );
  }

  return (
    <form onSubmit={verify} className="mt-6 space-y-4">
      {notice ? (
        <p role="status" className="rounded-xl bg-brand-50 px-4 py-3 text-sm text-brand-700">
          {notice}
        </p>
      ) : null}
      <label className="block">
        <span className="text-sm font-medium text-text-main">{t.code}</span>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="••••••"
          className={inputClass}
          required
        />
      </label>
      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={busy}
        className="brand-gradient h-12 w-full rounded-xl text-sm font-semibold text-white shadow-md transition hover:opacity-90 disabled:opacity-60"
      >
        {busy ? t.verifying : t.login}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => requestOtp()}
        className="h-12 w-full rounded-xl border border-border bg-bg-app px-4 text-sm font-semibold text-text-main transition hover:border-brand-500 disabled:opacity-60"
      >
        {t.resend}
      </button>
    </form>
  );
}
