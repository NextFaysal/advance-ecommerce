"use client";

/**
 * Affiliate application form (Phase 6) — client island. Posts to
 * POST /api/v1/public/affiliate/apply, which creates the PENDING
 * partner the admin queue reviews. Client validation is a courtesy
 * only; the API re-validates (BD phone, duplicate guard, rate
 * limits) and its error CODE is mapped to bn/en copy here.
 */
import { useState } from "react";
import Link from "next/link";
import { normalizeBdPhone } from "@/checkout/phone";
import { pick, type Locale } from "@/i18n/locale";
import { AFFILIATE_STRINGS, affiliateErrorCopy } from "../_strings";

const inputClass =
  "mt-1.5 min-h-11 w-full rounded-xl border border-border bg-bg-app px-4 py-2.5 text-sm text-text-main outline-none transition placeholder:text-text-subtle focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30";

export default function AffiliateApplyForm({ locale }: { locale: Locale }) {
  const s = pick(locale, AFFILIATE_STRINGS);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [payoutMethod, setPayoutMethod] = useState("BKASH");
  const [payoutAccountNote, setPayoutAccountNote] = useState("");
  const [note, setNote] = useState("");
  const [website, setWebsite] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 2) return setError(s.required);
    if (!normalizeBdPhone(phone)) return setError(s.errPhone);
    setBusy(true);
    try {
      const res = await fetch("/api/v1/public/affiliate/apply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          phone: phone.trim(),
          email: email.trim() || null,
          payoutMethod,
          payoutAccountNote: payoutAccountNote.trim() || null,
          note: note.trim() || null,
          website,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
      if (!res.ok) {
        setError(affiliateErrorCopy(s, body.error?.code));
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
      <div role="status">
        <h2 className="font-display text-lg font-bold text-text-main">{s.applySuccessTitle}</h2>
        <p className="mt-2 text-sm leading-7 text-text-muted">{s.applySuccessBody}</p>
        <Link
          href="/"
          className="mt-4 inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-medium text-text-main transition hover:bg-brand-50 dark:hover:bg-brand-500/10"
        >
          {s.homeLink}
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.name}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder={s.namePh} className={inputClass} required />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.phone}</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="01XXXXXXXXX" className={inputClass} required />
          <span className="mt-1 block text-xs leading-5 text-text-muted">{s.phoneHint}</span>
        </label>
      </div>
      <label className="block">
        <span className="text-sm font-medium text-text-main">{s.email}</span>
        <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="email" className={inputClass} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.payoutMethod}</span>
          <select value={payoutMethod} onChange={(e) => setPayoutMethod(e.target.value)} className={inputClass}>
            <option value="BKASH">{s.payoutBkash}</option>
            <option value="NAGAD">{s.payoutNagad}</option>
            <option value="BANK">{s.payoutBank}</option>
            <option value="OTHER">{s.payoutOther}</option>
          </select>
        </label>
        <label className="block">
          <span className="text-sm font-medium text-text-main">{s.payoutAccount}</span>
          <input value={payoutAccountNote} onChange={(e) => setPayoutAccountNote(e.target.value)} placeholder={s.payoutAccountPh} className={inputClass} />
          <span className="mt-1 block text-xs leading-5 text-text-muted">{s.payoutHint}</span>
        </label>
      </div>
      <label className="block">
        <span className="text-sm font-medium text-text-main">{s.note}</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={s.notePh} className={inputClass} />
      </label>
      {/* Honeypot — hidden from humans, bots fill it. */}
      <label className="hidden" aria-hidden="true">
        Website
        <input value={website} onChange={(e) => setWebsite(e.target.value)} tabIndex={-1} autoComplete="off" />
      </label>
      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={busy}
        className="brand-gradient min-h-11 w-full rounded-xl px-4 text-sm font-semibold text-white shadow-md transition hover:opacity-90 disabled:opacity-60 sm:w-auto sm:min-w-44"
      >
        {busy ? s.applying : s.applySubmit}
      </button>
    </form>
  );
}
