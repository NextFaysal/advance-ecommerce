import { ensureCustomerReferralCode } from "@/loyalty/referral-code";
import { buildReferralLink } from "@/loyalty/referral";
import { DEFAULT_LOYALTY_CONFIG } from "@/loyalty/types";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "./strings";

/**
 * Referral card (wave 4B) — server component on the account page,
 * beside the membership tier card. Shows the customer's OWN referral
 * code + share link (buildReferralLink — /?referral=CODE, the
 * referral programme's own param; NOT the reseller ?ref=).
 *
 * The code is read via ensureCustomerReferralCode: customers created
 * since wave 4B were born with one, and for older rows this view IS
 * the lazy backfill point — the code is minted and saved here, once,
 * the first time the customer actually looks at it. Reward figures
 * are the live loyalty config values the delivered-order hook pays
 * (DEFAULT_LOYALTY_CONFIG — the same config source the admin loyalty
 * surface reports), never hardcoded copy.
 */
export default async function ReferralCard({ customerId }: { customerId: string }) {
  const locale = await getRequestLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  let code: string | null = null;
  try {
    code = await ensureCustomerReferralCode(customerId);
  } catch {
    code = null; // rendered as the honest unavailable state below
  }
  const origin = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return (
    <section
      className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card"
      aria-label={s.referralTitle}
    >
      <h2 className="text-base font-bold text-text-main">{s.referralTitle}</h2>
      <p className="mt-2 text-sm leading-6 text-text-muted">
        {interpolate(s.referralDesc, {
          referrerPoints: DEFAULT_LOYALTY_CONFIG.referrerRewardPoints,
          refereePoints: DEFAULT_LOYALTY_CONFIG.refereeRewardPoints,
        })}
      </p>
      {code ? (
        <dl className="mt-4 space-y-3 text-sm">
          <div>
            <dt className="text-text-muted">{s.referralCodeLabel}</dt>
            <dd className="mt-0.5 font-mono text-base font-bold tracking-wide text-brand-700">{code}</dd>
          </div>
          <div>
            <dt className="text-text-muted">{s.referralLinkLabel}</dt>
            <dd className="mt-0.5 break-all font-mono text-[13px] text-text-main">
              {buildReferralLink(origin, code)}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="mt-3 text-sm leading-6 text-text-muted">{s.referralUnavailable}</p>
      )}
    </section>
  );
}
