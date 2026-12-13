"use client";

// Real EMI checkout panel (W2, 2026-12-13) — rendered inside the
// checkout payment step ONLY when EMI is offered (module.emi ON +
// merchant toggle ON, via the public emi-config) AND SSLCommerz is
// an available payment method. Otherwise renders nothing and
// checkout behaves exactly as before.
//
// Behaviour contract:
// - Toggle on  -> SSLCommerz becomes the payment method (EMI runs
//   on its hosted page; the gateway collects the card and the bank
//   splits it monthly). Picking another method turns EMI off.
// - Bank + tenure selectors price live from the pure engine over
//   the public config (customer-facing rates) — monthly, total
//   payable, and who bears the interest. Figures are labelled
//   estimates; final terms are the bank/gateway's.
// - Total below the EMI minimum (e.g. store credit / loyalty pulled
//   it down): the option is disabled with the reason shown. If EMI
//   was already on when the total dropped, selectors disable, the
//   reason shows, and the page blocks submit until EMI is turned
//   off — never a silent downgrade to a non-EMI order. (A coupon
//   discount is server-only, so a coupon-driven drop below the
//   minimum is caught by the server at order creation and its
//   error is surfaced by the page as-is.)
// - Selection is reported up as {bankId, months}; the page submits
//   it as `emi: { bankId, months }` beside paymentMethod
//   "sslcommerz" and the server re-validates it (W3).
import { useEffect, useMemo, useState } from "react";
import { allPlans, eligibility, planQuote } from "@/payments/emi/engine";
import { formatPoisha } from "@/components/ui/money";
import { useDigitText } from "@/components/ui/numerals";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { EMI_STRINGS } from "@/marketing/emi-strings";
import { useEmiConfig, type EmiSelection } from "./emi-client";

export interface EmiPanelState {
  /** Toggle is on (customer wants EMI), valid or not. */
  active: boolean;
  /** Current total is below the EMI minimum. */
  belowMin: boolean;
  minOrderPoisha: number;
  /** Bank + tenure both chosen. */
  complete: boolean;
}

export function EmiCheckoutPanel({
  principalPoisha,
  sslAvailable,
  paymentMethod,
  onSelectSsl,
  onSelectionChange,
}: {
  /** Amount that would be charged via the gateway (order total due). */
  principalPoisha: number;
  sslAvailable: boolean;
  paymentMethod: string;
  onSelectSsl: () => void;
  onSelectionChange: (selection: EmiSelection | null, state: EmiPanelState) => void;
}) {
  const config = useEmiConfig();
  const { locale } = useLocale();
  const s = pick(locale, EMI_STRINGS);
  const digits = useDigitText();

  const [active, setActive] = useState(false);
  const [bankId, setBankId] = useState<string>("");
  const [months, setMonths] = useState<number>(0);

  // Defaults once the config arrives: first bank, longest tenure
  // (the cheapest monthly — the headline plan).
  useEffect(() => {
    if (config === null) return;
    setBankId((prev) =>
      prev !== "" && config.banks.some((b) => b.id === prev) ? prev : (config.banks[0]?.id ?? ""),
    );
    setMonths((prev) =>
      config.tenures.some((t) => t.months === prev)
        ? prev
        : (config.tenures[config.tenures.length - 1]?.months ?? 0),
    );
  }, [config]);

  // Picking a non-SSLCommerz method turns EMI off — EMI cannot ride
  // another method, and keeping the toggle on would mislead.
  useEffect(() => {
    if (active && paymentMethod !== "sslcommerz") setActive(false);
  }, [active, paymentMethod]);

  const elig = useMemo(
    () => (config === null ? null : eligibility(principalPoisha, config)),
    [config, principalPoisha],
  );
  // Below-minimum includes a zero due (store credit covered all):
  // eligibility reports invalid_amount there, but the customer-facing
  // truth is the same — this total cannot carry EMI.
  const belowMin =
    elig !== null && !elig.eligible && principalPoisha < (config?.minOrderPoisha ?? 0);
  const complete = bankId !== "" && months > 0;
  const quote =
    config !== null && active && !belowMin && complete
      ? planQuote(principalPoisha, months, bankId, config)
      : null;
  const tenurePlans =
    config !== null && bankId !== "" && !belowMin
      ? allPlans(principalPoisha, config, bankId)
      : [];

  // Report selection + state up on every relevant change. Selection
  // is non-null ONLY for a submittable EMI choice.
  useEffect(() => {
    if (config === null) {
      onSelectionChange(null, { active: false, belowMin: false, minOrderPoisha: 0, complete: false });
      return;
    }
    const selection: EmiSelection | null =
      active && !belowMin && complete && paymentMethod === "sslcommerz" && quote !== null
        ? { bankId, months }
        : null;
    onSelectionChange(selection, {
      active,
      belowMin,
      minOrderPoisha: config.minOrderPoisha,
      complete,
    });
    // quote is derived from the deps below; including it would loop
    // on object identity. onSelectionChange must be stable (useCallback).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, active, belowMin, complete, paymentMethod, bankId, months, principalPoisha]);

  if (config === null || !sslAvailable) return null;

  const money = (poisha: number) => digits(formatPoisha(poisha));

  return (
    <fieldset className="rounded-2xl border border-border bg-surface-2/60 px-4 py-3.5">
      <label
        className={`flex min-h-[44px] items-center gap-2.5 text-sm font-semibold text-text-main ${
          belowMin && !active ? "cursor-not-allowed opacity-60" : "cursor-pointer"
        }`}
      >
        <input
          type="checkbox"
          checked={active}
          disabled={belowMin && !active}
          onChange={(e) => {
            setActive(e.target.checked);
            if (e.target.checked && paymentMethod !== "sslcommerz") onSelectSsl();
          }}
          className="h-5 w-5 shrink-0 accent-brand-600"
        />
        {s.checkoutToggle}
      </label>
      <p className="mt-1 text-xs leading-5 text-text-muted">{s.checkoutToggleHint}</p>
      {!active && paymentMethod !== "sslcommerz" && !belowMin ? (
        <p className="mt-1 text-xs leading-5 text-text-subtle">{s.selectSslHint}</p>
      ) : null}
      {belowMin ? (
        <p role="status" className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          {digits(
            interpolate(s.belowMin, {
              min: formatPoisha(config.minOrderPoisha),
              total: formatPoisha(principalPoisha),
            }),
          )}
        </p>
      ) : null}

      {active && !belowMin ? (
        <div className="mt-3 grid gap-3">
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-text-main">{s.bankLabel}</span>
            <select
              value={bankId}
              onChange={(e) => setBankId(e.target.value)}
              className="h-12 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-brand-600"
            >
              {config.banks.map((bank) => (
                <option key={bank.id} value={bank.id}>
                  {locale === "bn" ? bank.nameBn || bank.name : bank.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-1.5 text-sm font-medium text-text-main">{s.tenureLabel}</legend>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={s.tenureLabel}>
              {tenurePlans.map((plan) => (
                <label
                  key={plan.months}
                  className={`flex min-h-[44px] cursor-pointer flex-col justify-center rounded-xl border px-3 py-1.5 text-sm focus-within:ring-2 focus-within:ring-brand-600 ${
                    months === plan.months
                      ? "border-brand-600 bg-brand-50 font-bold text-text-main dark:bg-brand-500/10"
                      : "border-border bg-surface text-text-muted"
                  }`}
                >
                  <input
                    type="radio"
                    name="emiTenure"
                    value={plan.months}
                    checked={months === plan.months}
                    onChange={() => setMonths(plan.months)}
                    className="sr-only"
                  />
                  <span>{digits(interpolate(s.monthsUnit, { months: plan.months }))}</span>
                  <span className="text-xs font-normal tabular-nums">
                    {money(plan.monthlyPoisha)}
                    {s.perMonthSuffix}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {quote !== null ? (
            <div className="rounded-xl bg-surface px-3.5 py-3 text-sm ring-1 ring-border">
              <p className="font-bold text-text-main">
                {digits(
                  interpolate(s.planSummary, {
                    monthly: formatPoisha(quote.monthlyPoisha),
                    months: quote.months,
                    total: formatPoisha(quote.totalPayablePoisha),
                  }),
                )}
                {quote.customerInterestPoisha > 0 ? (
                  <>
                    {" ("}
                    {digits(
                      interpolate(s.planSummaryInterest, {
                        amount: formatPoisha(quote.customerInterestPoisha),
                      }),
                    )}
                    {")"}
                  </>
                ) : null}
              </p>
              <p className="mt-1 text-text-muted">
                {quote.bearer === "bank"
                  ? s.bearerBank
                  : quote.bearer === "merchant"
                    ? s.bearerMerchant
                    : s.bearerCustomer}
              </p>
              <p className="mt-1 text-xs leading-5 text-text-subtle">{s.estimateNote}</p>
            </div>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}
