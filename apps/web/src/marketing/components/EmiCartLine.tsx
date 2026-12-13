"use client";

// Real EMI cart line (W2, 2026-12-13) — one subtle line under the
// cart summary: "EMI from ৳X/month (N months) — choose bank and
// tenure at checkout". Rendered only when EMI is offered AND the
// cart total preview is eligible; otherwise nothing (no fake EMI,
// no below-minimum nagging on the cart — checkout explains there).
// Cheapest monthly is the cheapest attainable across enabled banks
// (per-bank terms incl. overrides), priced by the pure engine over
// the public config. Shared by every theme via CartPageClient.
import { cheapestMonthly, eligibility } from "@/payments/emi/engine";
import { formatPoisha } from "@/components/ui/money";
import { useDigitText } from "@/components/ui/numerals";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { EMI_STRINGS } from "@/marketing/emi-strings";
import { useEmiConfig } from "./emi-client";

export function EmiCartLine({ totalPoisha }: { totalPoisha: number }) {
  const config = useEmiConfig();
  const { locale } = useLocale();
  const s = pick(locale, EMI_STRINGS);
  const digits = useDigitText();

  if (config === null || !eligibility(totalPoisha, config).eligible) return null;
  let cheapest: { months: number; monthlyPoisha: number } | null = null;
  for (const bank of config.banks) {
    const c = cheapestMonthly(totalPoisha, config, bank.id);
    if (c !== null && (cheapest === null || c.monthlyPoisha < cheapest.monthlyPoisha)) {
      cheapest = c;
    }
  }
  if (cheapest === null) return null;

  return (
    <p className="mt-2 text-xs leading-5 text-text-muted">
      {digits(
        interpolate(s.cartLine, {
          amount: formatPoisha(cheapest.monthlyPoisha),
          months: cheapest.months,
        }),
      )}
    </p>
  );
}
