"use client";

/**
 * Reseller portal login form (ADV-12; credential replaced in audit
 * wave F1b, 2026-12-07) — posts phone + portal PIN to
 * /api/v1/public/reseller/login; the API sets the httpOnly session
 * cookie. This component never sees a token. The PIN is set by the
 * store admin — the public referral code no longer logs anyone in.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function ResellerLoginForm() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/public/reseller/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone, pin }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!res.ok) {
        setError(body.error?.message ?? "লগইন করা যায়নি — আবার চেষ্টা করুন।");
        return;
      }
      router.push("/reseller");
      router.refresh();
    } catch {
      setError("লগইন করা যায়নি — সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-6 space-y-4">
      <label className="block">
        <span className="text-sm font-medium text-text-main">মোবাইল নম্বর</span>
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          inputMode="tel"
          autoComplete="tel"
          placeholder="01XXXXXXXXX"
          className="mt-1.5 h-12 w-full rounded-xl border border-border bg-bg-app px-4 text-sm text-text-main outline-none transition placeholder:text-text-subtle focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
          required
        />
      </label>
      <label className="block">
        <span className="text-sm font-medium text-text-main">পোর্টাল পিন</span>
        <input
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/[^\d]/g, "").slice(0, 8))}
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          placeholder="আপনার পিন (৪–৮ সংখ্যা)"
          className="mt-1.5 h-12 w-full rounded-xl border border-border bg-bg-app px-4 text-sm text-text-main outline-none transition placeholder:text-text-subtle focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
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
        {busy ? "লগইন হচ্ছে…" : "লগইন করুন"}
      </button>
      <p className="text-xs leading-6 text-text-muted">
        পিনটি স্টোর থেকে দেওয়া হয় — পিন না থাকলে বা ভুলে গেলে স্টোরে যোগাযোগ করুন।
        আপনার রেফারেল কোড দিয়ে আর লগইন হয় না; কোডটি শুধু অর্ডার অ্যাট্রিবিউশনের জন্য।
      </p>
    </form>
  );
}
