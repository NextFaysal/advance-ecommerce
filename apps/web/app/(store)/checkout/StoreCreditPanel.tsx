"use client";

/**
 * StoreCreditPanel — CRM W7 checkout store-credit UI.
 *
 * Always rendered (store credit is core, no feature flag). Every
 * number shown comes from POST /api/v1/public/checkout/
 * store-credit-quote — the server checks session + phone ownership
 * and sizes the application; this panel never computes a balance
 * itself. Guest checkout is labelled honestly: sign-in required,
 * no balance shown. Order create re-sizes + debits conditionally
 * in its transaction; meta.storeCredit reports the final outcome.
 *
 * Styling: semantic theme tokens (loyalty panel precedent),
 * 44px+ touch targets.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { formatBdt } from "../../../src/checkout/pricing";
import { useDigitText } from "@/components/ui/numerals";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { CHECKOUT_STRINGS } from "@/checkout/strings";

export interface StoreCreditSelection {
  /** Poisha the order payload will request (0 = none). */
  requestedPoisha: number;
  /** Server-quoted applied amount, for the totals preview. */
  appliedPoisha: number;
}

interface StoreCreditQuote {
  eligible: boolean;
  reason: string | null;
  balancePoisha?: number;
  maxApplicablePoisha?: number;
  quote?: { requestedPoisha: number | null; appliedPoisha: number; cappedBy: string | null };
}

interface PanelProps {
  /** Live mirror of the form's phone input (ownership check). */
  phone: string;
  /** Previewed amount due before credit (poisha) — display cap. */
  duePoisha: number;
  onSelectionChange: (selection: StoreCreditSelection) => void;
}

export default function StoreCreditPanel({
  phone,
  duePoisha,
  onSelectionChange,
}: PanelProps) {
  const digits = useDigitText();
  const { locale } = useLocale();
  const s = pick(locale, CHECKOUT_STRINGS);
  const [quote, setQuote] = useState<StoreCreditQuote | null>(null);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [useMax, setUseMax] = useState(false);
  const seqRef = useRef(0);
  const selectionRef = useRef<StoreCreditSelection>({ requestedPoisha: 0, appliedPoisha: 0 });

  const requestedPoisha = useMax ? (quote?.maxApplicablePoisha ?? 0) : 0;

  useEffect(() => {
    const seq = ++seqRef.current;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch("/api/v1/public/checkout/store-credit-quote", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              phone: phone || undefined,
              requestedPoisha: useMax ? undefined : 0,
              duePoisha,
            }),
          });
          if (seqRef.current !== seq) return;
          if (!res.ok) {
            setQuoteFailed(true);
            return;
          }
          const json = (await res.json().catch(() => null)) as { data?: StoreCreditQuote } | null;
          if (seqRef.current !== seq) return;
          if (!json?.data) {
            setQuoteFailed(true);
            return;
          }
          setQuoteFailed(false);
          setQuote(json.data);
        } catch {
          if (seqRef.current === seq) setQuoteFailed(true);
        }
      })();
    }, 400);
    return () => window.clearTimeout(timer);
  }, [phone, duePoisha, useMax]);

  // Report the effective selection upward: only a server-sized
  // application submits; anything else is 0 with the reason shown.
  const appliedPoisha =
    useMax && quote?.eligible ? (quote.quote?.appliedPoisha ?? 0) : 0;
  useEffect(() => {
    const next: StoreCreditSelection = {
      requestedPoisha: appliedPoisha > 0 ? requestedPoisha : 0,
      appliedPoisha,
    };
    if (
      next.requestedPoisha !== selectionRef.current.requestedPoisha ||
      next.appliedPoisha !== selectionRef.current.appliedPoisha
    ) {
      selectionRef.current = next;
      onSelectionChange(next);
    }
  }, [appliedPoisha, requestedPoisha, onSelectionChange]);

  let body: React.ReactNode;
  if (!quote && !quoteFailed) {
    body = <p className="text-sm text-text-muted">{s.storeCreditQuoting}</p>;
  } else if (quoteFailed && !quote) {
    body = <p className="text-sm text-text-muted">{s.storeCreditQuoteFailed}</p>;
  } else if (quote?.reason === "LOGIN_REQUIRED") {
    body = (
      <p className="text-sm leading-6 text-text-muted">
        {s.storeCreditGuest}{" "}
        <Link
          href="/account"
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-[44px] items-center font-semibold text-brand-700 underline underline-offset-2 dark:text-brand-300"
        >
          {s.loyaltySignIn}
        </Link>
      </p>
    );
  } else if (quote?.reason === "PHONE_REQUIRED") {
    body = <p className="text-sm leading-6 text-text-muted">{s.storeCreditPhoneRequired}</p>;
  } else if (quote?.reason === "PHONE_MISMATCH") {
    body = (
      <p role="status" className="text-sm leading-6 text-amber-700 dark:text-amber-300">
        {s.storeCreditPhoneMismatch}
      </p>
    );
  } else if (!quote?.eligible || (quote.balancePoisha ?? 0) <= 0) {
    body = <p className="text-sm leading-6 text-text-muted">{s.storeCreditNoBalance}</p>;
  } else {
    body = (
      <div className="space-y-3">
        <p className="text-sm leading-6 text-text-muted">
          {interpolate(s.storeCreditAvailable, {
            balance: digits(formatBdt(quote.balancePoisha ?? 0)),
            max: digits(formatBdt(quote.maxApplicablePoisha ?? 0)),
          })}
        </p>
        <label className="flex min-h-[44px] cursor-pointer items-center gap-3 text-sm font-medium text-text-main">
          <input
            type="checkbox"
            checked={useMax}
            onChange={(e) => setUseMax(e.target.checked)}
            className="h-5 w-5 shrink-0 accent-brand-600"
          />
          {s.storeCreditUseMax}
        </label>
        {useMax && appliedPoisha > 0 ? (
          <p className="text-sm font-semibold text-brand-700 dark:text-brand-300">
            {interpolate(s.storeCreditWillSave, { amount: digits(formatBdt(appliedPoisha)) })}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <section aria-label={s.storeCreditTitle} className="rounded-2xl border border-border bg-card p-5">
      <h2 className="text-base font-bold text-text-main">{s.storeCreditTitle}</h2>
      <div className="mt-2">{body}</div>
    </section>
  );
}
