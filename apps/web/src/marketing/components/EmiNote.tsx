// EMI breakdown — PDP server component (ADV-18B; Real EMI W1+W2).
// Two sources, one surface:
//   - module.emi ON + merchant EMI enabled -> REAL engine plans
//     (src/payments/emi) from the payments.emi.config doc: an
//     "EMI from ৳X/month" headline (cheapest attainable monthly
//     across enabled banks) plus an expandable bank × tenure table
//     (monthly, total payable, ০% সুদ where bank/merchant-borne,
//     interest amount where customer-borne). Figures are estimates
//     from the merchant's rate table — copy says final terms are
//     the bank/gateway's (SSLCommerz hosted page is authoritative).
//   - otherwise -> the legacy display-only breakdown from
//     payments.emi.* keys, gated by module.marketing_mechanics,
//     exactly as before.
// Renders NOTHING when neither source offers EMI at this price
// (disabled, below the minimum, no banks/tenures) — no fake EMI.
// Shared by all 7 theme PDP compositions; each passes its locale.
import { marketingMechanicsEnabled } from "@/marketing/docs";
import { loadEmiConfig, computeEmiBreakdown, EMI_LABEL_BN } from "@/marketing/emi";
import {
  allPlans,
  cheapestMonthly,
  eligibility,
  type EmiConfig,
  type EmiPlanQuote,
} from "@/payments/emi/engine";
import { emiModuleEnabled, loadEmiConfigV2 } from "@/payments/emi/config";
import { formatPoisha } from "@/components/ui/money";
import { DigitText } from "@/components/ui/numerals";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { EMI_STRINGS, type EmiStrings } from "@/marketing/emi-strings";

function bearerShort(s: EmiStrings, bearer: EmiPlanQuote["bearer"]): string {
  return bearer === "bank"
    ? s.bearerBankShort
    : bearer === "merchant"
      ? s.bearerMerchantShort
      : s.bearerCustomerShort;
}

function RealEmiNote({
  config,
  totalPoisha,
  s,
  locale,
}: {
  config: EmiConfig;
  totalPoisha: number;
  s: EmiStrings;
  locale: Locale;
}) {
  const banks = config.banks.filter((b) => b.enabled);
  // Headline = cheapest monthly a customer can actually get (per-bank
  // terms incl. overrides), never a default-terms figure no bank offers.
  let cheapest: { months: number; monthlyPoisha: number } | null = null;
  for (const bank of banks) {
    const c = cheapestMonthly(totalPoisha, config, bank.id);
    if (c !== null && (cheapest === null || c.monthlyPoisha < cheapest.monthlyPoisha)) {
      cheapest = c;
    }
  }
  if (cheapest === null) return null;

  return (
    <div className="mt-4 rounded-2xl bg-surface-2 p-4 ring-1 ring-border">
      <p className="text-sm font-bold text-text-main">{s.title}</p>
      <p className="mt-1 text-base font-bold text-text-main">
        <DigitText
          text={interpolate(s.fromMonthlyMonths, {
            amount: formatPoisha(cheapest.monthlyPoisha),
            months: cheapest.months,
          })}
        />
      </p>
      <details className="group mt-1">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-brand-700 marker:hidden hover:underline dark:text-brand-300 [&::-webkit-details-marker]:hidden">
          {s.viewPlans}
          <span aria-hidden="true" className="transition-transform group-open:rotate-180">
            ▾
          </span>
        </summary>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[340px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-text-muted">
                <th scope="col" className="py-2 pr-2 font-semibold">{s.colBank}</th>
                <th scope="col" className="py-2 pr-2 font-semibold">{s.colTenure}</th>
                <th scope="col" className="py-2 pr-2 text-right font-semibold">{s.colMonthly}</th>
                <th scope="col" className="py-2 pr-2 text-right font-semibold">{s.colTotal}</th>
                <th scope="col" className="py-2 text-right font-semibold">{s.colInterest}</th>
              </tr>
            </thead>
            <tbody>
              {banks.map((bank) => {
                const plans = allPlans(totalPoisha, config, bank.id);
                return plans.map((plan, i) => (
                  <tr key={`${bank.id}-${plan.months}`} className="border-b border-border/60 last:border-0">
                    {i === 0 ? (
                      <th
                        scope="rowgroup"
                        rowSpan={plans.length}
                        className="py-2 pr-2 align-top font-semibold text-text-main"
                      >
                        {locale === "bn" ? bank.nameBn || bank.name : bank.name}
                      </th>
                    ) : null}
                    <td className="py-2 pr-2 text-text-muted">
                      <DigitText text={interpolate(s.monthsUnit, { months: plan.months })} />
                    </td>
                    <td className="py-2 pr-2 text-right font-mono font-bold tabular-nums text-text-main">
                      <DigitText text={formatPoisha(plan.monthlyPoisha)} />
                    </td>
                    <td className="py-2 pr-2 text-right tabular-nums text-text-muted">
                      <DigitText text={formatPoisha(plan.totalPayablePoisha)} />
                    </td>
                    <td className="py-2 text-right tabular-nums text-text-muted">
                      {plan.customerInterestPoisha > 0 ? (
                        <DigitText text={formatPoisha(plan.customerInterestPoisha)} />
                      ) : (
                        <>
                          {s.zeroInterest}{" "}
                          <span className="text-xs text-text-subtle">
                            ({bearerShort(s, plan.bearer)})
                          </span>
                        </>
                      )}
                    </td>
                  </tr>
                ));
              })}
            </tbody>
          </table>
        </div>
      </details>
      <p className="mt-2 text-xs leading-5 text-text-subtle">{s.estimateNote}</p>
      <p className="mt-1 text-xs text-text-subtle">{s.variantNote}</p>
    </div>
  );
}

export async function EmiNote({
  totalPoisha,
  locale = "bn",
}: {
  totalPoisha: number;
  locale?: Locale;
}) {
  const s = pick(locale, EMI_STRINGS);
  if (emiModuleEnabled()) {
    // Module activated: the real config is the only EMI truth. No
    // legacy fallback — showing superseded display terms (or terms
    // while the merchant toggle is off) would misquote the customer.
    const config = await loadEmiConfigV2().catch(() => null);
    if (config === null || !eligibility(totalPoisha, config).eligible) return null;
    return <RealEmiNote config={config} totalPoisha={totalPoisha} s={s} locale={locale} />;
  }
  if (!marketingMechanicsEnabled()) return null;
  const config = await loadEmiConfig().catch(() => null);
  if (config === null) return null;
  const lines = computeEmiBreakdown(totalPoisha, config);
  if (lines.length === 0) return null;
  return (
    <div className="mt-4 rounded-2xl bg-surface-2 p-4 ring-1 ring-border">
      <p className="text-sm font-bold text-text-main">
        {locale === "bn" ? EMI_LABEL_BN : s.title}
      </p>
      <ul className="mt-2 space-y-1 text-sm text-text-muted">
        {lines.map((b) => (
          <li key={b.months}>
            <DigitText
              text={interpolate(s.legacyLine, {
                months: b.months,
                monthly: formatPoisha(b.perMonthPoisha),
                total: formatPoisha(b.totalWithSurchargePoisha),
              })}
            />
            {b.surchargePoisha > 0 ? (
              <>
                {" ("}
                <DigitText
                  text={interpolate(s.legacySurcharge, {
                    amount: formatPoisha(b.surchargePoisha),
                  })}
                />
                {")"}
              </>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-text-subtle">{s.variantNote}</p>
    </div>
  );
}
