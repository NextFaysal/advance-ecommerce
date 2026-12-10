"use client";

/**
 * LoyaltyPointsPanel — programme Phase 3 checkout redemption UI.
 *
 * Rendered by the checkout page ONLY when checkout-config reports
 * module.loyalty ON (flag OFF = zero change to checkout). Every
 * number shown comes from POST /api/v1/public/checkout/loyalty-quote
 * — the server re-derives the merchandise base (server prices minus
 * coupon minus tier) and sizes the redemption with the same caps
 * order create applies, so this panel never computes a discount
 * itself. The page re-quotes at submit and meta.loyalty reports the
 * final outcome on the confirmation screen.
 *
 * Ineligible states are explicit, never silent: guest -> sign-in
 * prompt, phone not entered yet, phone mismatch, no points, below
 * the minimum / order cap. No balance is ever shown for a guest or
 * a mismatched phone (the quote route withholds it).
 *
 * Styling: skin INPUT_CLASS + semantic theme tokens only, so every
 * checkout skin (Aurora, Bazaar, …) and dark mode inherit it.
 * Touch targets are 44px+.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { formatBdt } from "../../../src/checkout/pricing";
import { useDigitText } from "@/components/ui/numerals";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { CHECKOUT_STRINGS } from "@/checkout/strings";
import { normalizeReferralCode, readStoredReferralCode } from "../../../src/loyalty/referral-capture";

export interface LoyaltyQuote {
  enabled: boolean;
  eligible: boolean;
  reason: string | null;
  redeemPoishaPerPoint?: number;
  minRedeemPoints?: number;
  maxRedeemBps?: number;
  availablePoints?: number;
  availableValuePoisha?: number;
  maxPoints?: number;
  basePoisha?: number;
  quote?: { requestedPoints: number; points: number; redeemPoisha: number; cappedBy: string | null };
}

export interface LoyaltyQuoteInput {
  phone: string;
  items: { variantId: string; quantity: number }[];
  couponCode?: string;
  district?: string;
  shippingMethod?: string;
  requestedPoints?: number;
}

/** One quote round-trip. Null on any failure (network/HTTP) — the
 *  caller decides whether that blocks (submit) or just hides the
 *  discount preview (panel). */
export async function fetchLoyaltyQuote(input: LoyaltyQuoteInput): Promise<LoyaltyQuote | null> {
  try {
    const res = await fetch("/api/v1/public/checkout/loyalty-quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as { data?: LoyaltyQuote } | null;
    return json?.data ?? null;
  } catch {
    return null;
  }
}

export interface LoyaltySelection {
  /** Points the order payload will request (0 = none). */
  requestedPoints: number;
  /** Server-quoted discount for that request, for the totals preview. */
  redeemPoisha: number;
}

interface PanelProps {
  inputClass: string;
  items: { variantId: string; quantity: number }[];
  /** Live mirrors of the form's phone + coupon inputs. */
  phone: string;
  couponCode: string;
  district: string;
  shippingMethod: string;
  onSelectionChange: (selection: LoyaltySelection) => void;
}

export default function LoyaltyPointsPanel({
  inputClass,
  items,
  phone,
  couponCode,
  district,
  shippingMethod,
  onSelectionChange,
}: PanelProps) {
  const digits = useDigitText();
  const { locale } = useLocale();
  const s = pick(locale, CHECKOUT_STRINGS);
  const [quote, setQuote] = useState<LoyaltyQuote | null>(null);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [requested, setRequested] = useState(0);
  const seqRef = useRef(0);
  const selectionRef = useRef<LoyaltySelection>({ requestedPoints: 0, redeemPoisha: 0 });

  const itemsKey = items.map((i) => `${i.variantId}:${i.quantity}`).join(",");

  // Live server quote, debounced. Re-runs when anything that moves
  // the base or the ownership check changes: cart, phone, coupon,
  // district/shipping (coupon shipping scope), requested points.
  useEffect(() => {
    const seq = ++seqRef.current;
    setQuoting(true);
    const timer = window.setTimeout(() => {
      void fetchLoyaltyQuote({
        phone,
        items,
        couponCode: couponCode.trim() || undefined,
        district: district || undefined,
        shippingMethod,
        requestedPoints: requested,
      }).then((next) => {
        if (seqRef.current !== seq) return;
        setQuoting(false);
        if (!next) {
          setQuoteFailed(true);
          return;
        }
        setQuoteFailed(false);
        setQuote(next);
        // Clamp the picker to the server max so the slider/input can
        // never promise more than this order allows.
        if (typeof next.maxPoints === "number" && requested > next.maxPoints) {
          setRequested(next.maxPoints);
        }
      });
    }, 400);
    return () => window.clearTimeout(timer);
    // items identity is covered by itemsKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, phone, couponCode, district, shippingMethod, requested]);

  // Report the effective selection upward: a request the server
  // sized to 0 (below min / ineligible) submits as 0 — the customer
  // sees the reason here instead of a silent refusal after ordering.
  const effectivePoints = quote?.eligible ? (quote.quote?.points ?? 0) : 0;
  const effectiveRedeem = quote?.eligible ? (quote.quote?.redeemPoisha ?? 0) : 0;
  useEffect(() => {
    const next: LoyaltySelection = {
      requestedPoints: effectivePoints > 0 ? requested : 0,
      redeemPoisha: effectiveRedeem,
    };
    if (
      next.requestedPoints !== selectionRef.current.requestedPoints ||
      next.redeemPoisha !== selectionRef.current.redeemPoisha
    ) {
      selectionRef.current = next;
      onSelectionChange(next);
    }
  }, [effectivePoints, effectiveRedeem, requested, onSelectionChange]);

  // Flag flipped OFF between bootstrap and quote: hide entirely.
  if (quote && !quote.enabled) return null;

  const percent = quote?.maxRedeemBps !== undefined ? String(quote.maxRedeemBps / 100) : "";
  const note = quote ? interpolate(s.loyaltyNote, { percent: digits(percent) }) : null;

  let body: React.ReactNode;
  if (!quote && !quoteFailed) {
    body = <p className="text-sm text-text-muted">{s.loyaltyQuoting}</p>;
  } else if (quoteFailed && !quote) {
    body = <p className="text-sm text-text-muted">{s.loyaltyQuoteFailed}</p>;
  } else if (quote?.reason === "LOGIN_REQUIRED") {
    body = (
      <p className="text-sm leading-6 text-text-muted">
        {s.loyaltyGuest}{" "}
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
    body = <p className="text-sm leading-6 text-text-muted">{s.loyaltyPhoneRequired}</p>;
  } else if (quote?.reason === "PHONE_MISMATCH") {
    body = (
      <p role="status" className="text-sm leading-6 text-amber-700 dark:text-amber-300">
        {s.loyaltyPhoneMismatch}
      </p>
    );
  } else if (quote?.reason === "NO_POINTS_AVAILABLE") {
    body = <p className="text-sm leading-6 text-text-muted">{s.loyaltyNoPoints}</p>;
  } else if (quote && !quote.eligible) {
    // BELOW_MIN: balance and/or this order's cap under the minimum.
    body = (
      <p role="status" className="text-sm leading-6 text-text-muted">
        {interpolate(s.loyaltyBelowMin, {
          min: digits(String(quote.minRedeemPoints ?? 0)),
          points: digits(String(quote.availablePoints ?? 0)),
          max: digits(String(quote.maxPoints ?? 0)),
        })}
      </p>
    );
  } else if (quote?.eligible) {
    const maxPoints = quote.maxPoints ?? 0;
    const minPoints = quote.minRedeemPoints ?? 0;
    const belowMinPick = requested > 0 && requested < minPoints;
    body = (
      <div className="grid gap-3">
        <p className="text-sm leading-6 text-text-main">
          {interpolate(s.loyaltyAvailable, {
            points: digits(String(quote.availablePoints ?? 0)),
            value: digits(formatBdt(quote.availableValuePoisha ?? 0)),
            rate: digits(formatBdt(quote.redeemPoishaPerPoint ?? 0)),
          })}
        </p>
        <p className="text-xs leading-5 text-text-muted">
          {interpolate(s.loyaltyMinMax, {
            min: digits(String(minPoints)),
            max: digits(String(maxPoints)),
          })}
        </p>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-text-main">{s.loyaltyUseLabel}</span>
          <span className="flex items-center gap-3">
            <input
              type="range"
              min={0}
              max={maxPoints}
              step={1}
              value={Math.min(requested, maxPoints)}
              onChange={(e) => setRequested(Number(e.target.value))}
              aria-label={s.loyaltyUseLabel}
              className="h-11 min-w-0 flex-1 accent-brand-600"
            />
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={maxPoints}
              step={1}
              value={requested === 0 ? "" : requested}
              placeholder="0"
              onChange={(e) => {
                const value = Math.trunc(Number(e.target.value));
                setRequested(Number.isFinite(value) ? Math.max(0, Math.min(value, maxPoints)) : 0);
              }}
              aria-label={s.loyaltyUseLabel}
              className={`${inputClass} w-24 shrink-0 text-center tabular-nums`}
            />
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setRequested(maxPoints)}
            className="inline-flex min-h-[44px] items-center rounded-xl border border-brand-600 px-4 text-sm font-semibold text-brand-700 transition hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-500/10"
          >
            {s.loyaltyUseMax} ({digits(String(maxPoints))})
          </button>
          {requested > 0 ? (
            <button
              type="button"
              onClick={() => setRequested(0)}
              className="inline-flex min-h-[44px] items-center rounded-xl border border-border px-4 text-sm font-medium text-text-muted transition hover:bg-surface-2"
            >
              {s.loyaltyClear}
            </button>
          ) : null}
        </div>
        {belowMinPick ? (
          <p role="status" className="text-sm leading-6 text-amber-700 dark:text-amber-300">
            {interpolate(s.loyaltyBelowMin, {
              min: digits(String(minPoints)),
              points: digits(String(quote.availablePoints ?? 0)),
              max: digits(String(maxPoints)),
            })}
          </p>
        ) : effectivePoints > 0 ? (
          <p role="status" className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">
            {interpolate(s.loyaltyWillSave, {
              points: digits(String(effectivePoints)),
              amount: digits(formatBdt(effectiveRedeem)),
            })}
            {quoting ? <span className="ml-2 font-normal text-text-muted">{s.loyaltyQuoting}</span> : null}
          </p>
        ) : null}
        {quote.quote?.cappedBy === "BASE_CAP" && requested > maxPoints ? (
          <p className="text-xs leading-5 text-text-muted">
            {interpolate(s.loyaltyCapApplied, { max: digits(String(maxPoints)) })}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <fieldset className="rounded-2xl border border-border bg-surface-2/60 px-4 py-3.5">
      <legend className="px-1 text-sm font-semibold text-text-main">{s.loyaltyTitle}</legend>
      {body}
      {note ? <p className="mt-2 text-xs leading-5 text-text-muted">{note}</p> : null}
    </fieldset>
  );
}

/**
 * Manual referral-code entry (programme Phase 3). Binding itself is
 * the existing order-create path: the code rides the payload as
 * referralCode and bindReferralInTx binds the referee inside the
 * create transaction (first valid code wins, self-referral refused).
 * A code captured from a ?referral= link is shown and applies unless
 * the customer types a different one. A malformed manual code is
 * flagged inline and never sent — the order is never blocked by it.
 */
export function ReferralCodeField({
  inputClass,
  onCodeChange,
}: {
  inputClass: string;
  onCodeChange: (code: string | null) => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, CHECKOUT_STRINGS);
  const [storedCode, setStoredCode] = useState<string | null>(null);
  const [manual, setManual] = useState("");

  useEffect(() => {
    setStoredCode(readStoredReferralCode());
  }, []);

  const manualTrimmed = manual.trim();
  const manualNormalized = manualTrimmed ? normalizeReferralCode(manualTrimmed) : null;
  const invalid = manualTrimmed !== "" && manualNormalized === null;
  const effective = manualNormalized ?? (manualTrimmed === "" ? storedCode : null);

  useEffect(() => {
    onCodeChange(effective);
  }, [effective, onCodeChange]);

  return (
    <div>
      <label className="block">
        <span className="mb-1.5 block text-sm font-medium text-text-main">{s.referralLabel}</span>
        <input
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          autoComplete="off"
          placeholder={s.referralPlaceholder}
          aria-invalid={invalid || undefined}
          className={inputClass}
        />
      </label>
      {invalid ? (
        <p role="status" className="mt-1.5 text-xs leading-5 text-amber-700 dark:text-amber-300">
          {s.referralInvalid}
        </p>
      ) : manualTrimmed === "" && storedCode ? (
        <p className="mt-1.5 text-xs leading-5 text-text-muted">
          {interpolate(s.referralStoredNote, { code: storedCode })}
        </p>
      ) : (
        <p className="mt-1.5 text-xs leading-5 text-text-muted">{s.referralNote}</p>
      )}
    </div>
  );
}
