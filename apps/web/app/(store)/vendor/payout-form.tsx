"use client";

/**
 * Vendor payout request form (Phase 4): amount in taka -> integer
 * poisha (string math). Server enforces both-flags + ACTIVE + KYC
 * gate + minimum + available balance; coded bn/en errors render by
 * locale. PAID later only records an external payment by staff.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { formatBdt } from "@/checkout/pricing";
import {
  VENDOR_STRINGS, apiErrorMessage, errorClass, inputClass, labelClass,
  okClass, primaryBtn, takaToPoisha,
} from "./_strings";

const T = {
  bn: {
    amount: "পরিমাণ (টাকা)", method: "মাধ্যম", account: "কোন অ্যাকাউন্টে পাঠাতে হবে",
    accountPh: "যেমন: বিকাশ পার্সোনাল 01XXXXXXXXX", submit: "পে-আউট অনুরোধ পাঠান",
    busy: "পাঠানো হচ্ছে…", done: "অনুরোধ পাঠানো হয়েছে — স্টোর যাচাই করে অনুমোদন দিলে এই পেজেই স্ট্যাটাস দেখতে পাবেন।",
    badAmount: "সঠিক পরিমাণ লিখুন (টাকায়)।", failed: "অনুরোধ পাঠানো যায়নি — আবার চেষ্টা করুন।",
    min: "সর্বনিম্ন অনুরোধ", note: "অনুরোধ পাঠালে কোনো টাকা কাটা বা পাঠানো হয় না — স্টাফ অনুমোদনের পর সিস্টেমের বাইরে (বিকাশ/নগদ/ব্যাংক) পেমেন্ট করে এখানে \"পরিশোধিত\" রেকর্ড করেন।",
    bkash: "বিকাশ", nagad: "নগদ", bank: "ব্যাংক",
  },
  en: {
    amount: "Amount (taka)", method: "Method", account: "Pay to which account",
    accountPh: "e.g. bKash personal 01XXXXXXXXX", submit: "Request payout",
    busy: "Sending…", done: "Request sent — once the store approves it, the status will show on this page.",
    badAmount: "Enter a valid amount (taka).", failed: "Could not send the request — try again.",
    min: "Minimum request", note: "Sending a request does not move money — after approval, staff pay externally (bKash/Nagad/bank) and record it as \"paid\" here.",
    bkash: "bKash", nagad: "Nagad", bank: "Bank",
  },
};

export default function VendorPayoutRequestForm({
  availablePoisha, minPayoutPoisha, defaultMethod, defaultAccountNote,
}: {
  availablePoisha: number;
  minPayoutPoisha: number;
  defaultMethod?: string | null;
  defaultAccountNote?: string | null;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const s = pick(locale, VENDOR_STRINGS);
  const t = pick(locale, T);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState(
    defaultMethod === "NAGAD" || defaultMethod === "BANK" ? defaultMethod : "BKASH",
  );
  const [accountNote, setAccountNote] = useState(defaultAccountNote ?? "");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setDone(false);
    const amountPoisha = takaToPoisha(amount);
    if (amountPoisha === null || amountPoisha <= 0) { setError(t.badAmount); return; }
    setBusy(true);
    try {
      const res = await fetch("/api/v1/public/vendor/payouts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amountPoisha, method, accountNote }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(apiErrorMessage(body, locale, t.failed)); return; }
      setDone(true); setAmount("");
      router.refresh();
    } catch { setError(t.failed); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={onSubmit} className="mt-4 space-y-3">
      <p className="text-sm text-text-muted">
        {s.balance}: <strong className="text-text-main">{formatBdt(availablePoisha)}</strong>
        <span className="block text-xs">{t.min} {formatBdt(minPayoutPoisha)}।</span>
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>{t.amount}
          <input className={inputClass} value={amount} required inputMode="decimal" placeholder="1000"
            onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className={labelClass}>{t.method}
          <select className={inputClass} value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="BKASH">{t.bkash}</option>
            <option value="NAGAD">{t.nagad}</option>
            <option value="BANK">{t.bank}</option>
          </select>
        </label>
      </div>
      <label className={labelClass}>{t.account}
        <input className={inputClass} value={accountNote} required placeholder={t.accountPh}
          onChange={(e) => setAccountNote(e.target.value)} />
      </label>
      {error ? <p role="alert" className={errorClass}>{error}</p> : null}
      {done ? <p role="status" className={okClass}>{t.done}</p> : null}
      <button type="submit" className={primaryBtn} disabled={busy || availablePoisha <= 0}>
        {busy ? t.busy : t.submit}
      </button>
      <p className="text-xs leading-6 text-text-muted">{t.note}</p>
    </form>
  );
}
