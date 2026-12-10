"use client";

/**
 * Affiliate payout request form (Phase 6). Unlike the reseller
 * form there is no amount field: the request allocates the WHOLE
 * unallocated PAYABLE balance (admin CREATE semantics), so the
 * partner only confirms method + account. The server re-checks
 * minimum/balance inside the allocation transaction — the disabled
 * state here is a hint, never the enforcement. Coded errors map to
 * bn/en copy; BELOW_MINIMUM/NOTHING_PAYABLE details refresh the
 * figures the partner sees.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatBdt } from "@/checkout/pricing";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { AFFILIATE_STRINGS, affiliateErrorCopy } from "./_strings";

const inputClass =
  "mt-1.5 min-h-11 w-full rounded-xl border border-border bg-bg-app px-4 py-2.5 text-sm text-text-main outline-none transition placeholder:text-text-subtle focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30";

export default function AffiliatePayoutForm({
  locale,
  payablePoisha,
  minPayoutPoisha,
  shortfallPoisha,
  eligible,
  defaultMethod,
  defaultAccountNote,
}: {
  locale: Locale;
  payablePoisha: number;
  minPayoutPoisha: number;
  shortfallPoisha: number;
  eligible: boolean;
  defaultMethod: string | null;
  defaultAccountNote: string | null;
}) {
  const s = pick(locale, AFFILIATE_STRINGS);
  const router = useRouter();
  const [method, setMethod] = useState(defaultMethod ?? "BKASH");
  const [accountNote, setAccountNote] = useState(defaultAccountNote ?? "");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (!accountNote.trim()) return setError(s.errPayoutDetails);
    setBusy(true);
    try {
      const res = await fetch("/api/v1/public/affiliate/payouts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method, accountNote: accountNote.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; details?: { shortfallPoisha?: number; minPayoutPoisha?: number } };
      };
      if (!res.ok) {
        if (body.error?.code === "BELOW_MINIMUM" && body.error.details) {
          setError(
            interpolate(s.belowMin, {
              min: formatBdt(body.error.details.minPayoutPoisha ?? minPayoutPoisha),
              shortfall: formatBdt(body.error.details.shortfallPoisha ?? shortfallPoisha),
            }),
          );
        } else {
          setError(affiliateErrorCopy(s, body.error?.code));
        }
        router.refresh();
        return;
      }
      setDone(true);
      router.refresh();
    } catch {
      setError(s.errGeneric);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-4 space-y-3">
      <p className="text-sm leading-6 text-text-muted">{s.payoutIntro}</p>
      <p className="text-sm text-text-muted">
        {s.payable}: <strong className="text-text-main">{formatBdt(payablePoisha)}</strong>
      </p>
      {!eligible ? (
        <p role="status" className="rounded-xl bg-brand-50 px-4 py-3 text-sm text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
          {payablePoisha > 0
            ? interpolate(s.belowMin, {
                min: formatBdt(minPayoutPoisha),
                shortfall: formatBdt(shortfallPoisha),
              })
            : s.nothingPayable}
        </p>
      ) : null}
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
          <input
            value={accountNote}
            onChange={(e) => setAccountNote(e.target.value)}
            placeholder={s.payoutAccountPh}
            className={inputClass}
            required
          />
        </label>
      </div>
      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="rounded-xl bg-green-50 px-4 py-3 text-sm text-green-700 dark:bg-green-500/10 dark:text-green-300">
          {s.payoutDone}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={busy || !eligible}
        className="brand-gradient min-h-11 rounded-xl px-5 text-sm font-semibold text-white shadow-md transition hover:opacity-90 disabled:opacity-60"
      >
        {busy ? s.payoutSending : s.payoutSubmit}
      </button>
    </form>
  );
}
