"use client";

/**
 * Affiliate profile + PIN forms (Phase 6). Profile edits PATCH
 * /api/v1/public/affiliate/profile (name/email/payout details;
 * phone + code are admin-only identity). PIN change POSTs
 * /api/v1/public/affiliate/pin with the current PIN; the server
 * revokes other sessions and reissues this cookie.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { pick, type Locale } from "@/i18n/locale";
import { AFFILIATE_STRINGS, affiliateErrorCopy } from "./_strings";

const inputClass =
  "mt-1.5 min-h-11 w-full rounded-xl border border-border bg-bg-app px-4 py-2.5 text-sm text-text-main outline-none transition placeholder:text-text-subtle focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30";

function Notice({ error, done }: { error: string | null; done: string | null }) {
  return (
    <>
      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="rounded-xl bg-green-50 px-4 py-3 text-sm text-green-700 dark:bg-green-500/10 dark:text-green-300">
          {done}
        </p>
      ) : null}
    </>
  );
}

export function AffiliateProfileForm({
  locale,
  defaultName,
  defaultEmail,
  defaultMethod,
  defaultAccountNote,
}: {
  locale: Locale;
  defaultName: string;
  defaultEmail: string | null;
  defaultMethod: string | null;
  defaultAccountNote: string | null;
}) {
  const s = pick(locale, AFFILIATE_STRINGS);
  const router = useRouter();
  const [name, setName] = useState(defaultName);
  const [email, setEmail] = useState(defaultEmail ?? "");
  const [method, setMethod] = useState(defaultMethod ?? "BKASH");
  const [accountNote, setAccountNote] = useState(defaultAccountNote ?? "");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    setBusy(true);
    try {
      const res = await fetch("/api/v1/public/affiliate/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim() || null,
          payoutMethod: method,
          payoutAccountNote: accountNote.trim() || null,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
      if (!res.ok) return setError(affiliateErrorCopy(s, body.error?.code));
      setDone(s.saved);
      router.refresh();
    } catch {
      setError(s.errGeneric);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-4 space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.name.replace(" *", "")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" className={inputClass} required />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.email}</span>
          <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="email" className={inputClass} />
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.payoutMethodLabel}</span>
          <select value={method} onChange={(e) => setMethod(e.target.value)} className={inputClass}>
            <option value="BKASH">{s.payoutBkash}</option>
            <option value="NAGAD">{s.payoutNagad}</option>
            <option value="BANK">{s.payoutBank}</option>
            <option value="OTHER">{s.payoutOther}</option>
          </select>
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.payoutAccountLabel}</span>
          <input value={accountNote} onChange={(e) => setAccountNote(e.target.value)} placeholder={s.payoutAccountPh} className={inputClass} />
        </label>
      </div>
      <Notice error={error} done={done} />
      <button
        type="submit"
        disabled={busy}
        className="brand-gradient min-h-11 rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90 disabled:opacity-60"
      >
        {busy ? s.saving : s.save}
      </button>
      <p className="text-xs leading-6 text-text-muted">{s.profileHint}</p>
    </form>
  );
}

export function AffiliatePinForm({ locale }: { locale: Locale }) {
  const s = pick(locale, AFFILIATE_STRINGS);
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const digits = (v: string) => v.replace(/[^\d]/g, "").slice(0, 8);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    if (newPin !== confirmPin) return setError(s.pinMismatch);
    setBusy(true);
    try {
      const res = await fetch("/api/v1/public/affiliate/pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currentPin, newPin }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
      if (!res.ok) return setError(affiliateErrorCopy(s, body.error?.code));
      setDone(s.pinDone);
      setCurrentPin("");
      setNewPin("");
      setConfirmPin("");
    } catch {
      setError(s.errGeneric);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-4 space-y-3">
      <label className="block">
        <span className="text-sm font-medium text-text-main">{s.currentPin}</span>
        <input value={currentPin} onChange={(e) => setCurrentPin(digits(e.target.value))} type="password" inputMode="numeric" autoComplete="current-password" className={inputClass} required />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.newPin}</span>
          <input value={newPin} onChange={(e) => setNewPin(digits(e.target.value))} type="password" inputMode="numeric" autoComplete="new-password" className={inputClass} required />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.confirmPin}</span>
          <input value={confirmPin} onChange={(e) => setConfirmPin(digits(e.target.value))} type="password" inputMode="numeric" autoComplete="new-password" className={inputClass} required />
        </label>
      </div>
      <Notice error={error} done={done} />
      <button
        type="submit"
        disabled={busy}
        className="brand-gradient min-h-11 rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90 disabled:opacity-60"
      >
        {busy ? s.saving : s.pinSubmit}
      </button>
    </form>
  );
}
