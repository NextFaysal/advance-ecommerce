"use client";

/**
 * Affiliate portal login form (Phase 6) — posts phone + portal PIN
 * to /api/v1/public/affiliate/login; the API sets the httpOnly
 * session cookie. Error codes map to bn/en copy; the API never
 * reveals which part failed.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { pick, type Locale } from "@/i18n/locale";
import { AFFILIATE_STRINGS, affiliateErrorCopy } from "../_strings";

const inputClass =
  "mt-1.5 min-h-11 w-full rounded-xl border border-border bg-bg-app px-4 py-2.5 text-sm text-text-main outline-none transition placeholder:text-text-subtle focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30";

export default function AffiliateLoginForm({ locale }: { locale: Locale }) {
  const s = pick(locale, AFFILIATE_STRINGS);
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
      const res = await fetch("/api/v1/public/affiliate/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone, pin }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
      if (!res.ok) {
        setError(affiliateErrorCopy(s, body.error?.code));
        return;
      }
      router.push("/affiliate");
      router.refresh();
    } catch {
      setError(s.errGeneric);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-6 space-y-4">
      <label className="block">
        <span className="text-sm font-medium text-text-main">{s.phone.replace(" *", "")}</span>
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
      <label className="block">
        <span className="text-sm font-medium text-text-main">{s.pin}</span>
        <input
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/[^\d]/g, "").slice(0, 8))}
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          placeholder={s.pinPh}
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
        className="brand-gradient min-h-11 w-full rounded-xl px-4 text-sm font-semibold text-white shadow-md transition hover:opacity-90 disabled:opacity-60"
      >
        {busy ? s.loggingIn : s.loginSubmit}
      </button>
      <p className="text-xs leading-6 text-text-muted">{s.pinHint}</p>
    </form>
  );
}
