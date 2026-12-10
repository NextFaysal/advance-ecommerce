import { formatBdt } from "@advance-ecommerce/validators";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "./strings";
import type { AccountReferral } from "./loyalty-model";
import ReferralActions from "./referral-actions";

/**
 * Referral section (wave 4B + programme Phase 3) — server component
 * on /account, fed by the shared read model (loyalty-model.ts):
 * own code + invite link on THIS install's domain (request host,
 * not the possibly-wrong NEXT_PUBLIC_APP_URL), copy/WhatsApp share,
 * invited/pending/qualified/earned stats, manual code entry, and
 * how-it-works with live programme amounts.
 *
 * Flag OFF: rendered only when the customer already has referral
 * history (page decides), read-only — stats + paused notice, no
 * code/link/share/manual entry (no new bindings while OFF).
 */
export default async function ReferralCard({ data }: { data: AccountReferral }) {
  const locale = await getRequestLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const { stats, rules } = data;

  const boundNote =
    data.boundAsReferee?.status === "PENDING"
      ? s.referralBoundPending
      : data.boundAsReferee?.status === "QUALIFIED"
        ? s.referralBoundQualified
        : data.boundAsReferee?.status === "REWARDED"
          ? s.referralBoundRewarded
          : null;

  return (
    <section
      id="referral"
      className="mt-6 scroll-mt-24 rounded-2xl border border-border bg-card p-5 shadow-card"
      aria-label={s.referralTitle}
    >
      <h2 className="text-base font-bold text-text-main">{s.referralTitle}</h2>
      <p className="mt-2 text-sm leading-6 text-text-muted">
        {interpolate(s.referralDesc, {
          referrerPoints: rules.referrerRewardPoints,
          refereePoints: rules.refereeRewardPoints,
        })}
      </p>

      {!data.enabled ? (
        <p className="mt-3 rounded-xl bg-warning-soft px-4 py-3 text-sm leading-6 text-warning-solid" role="status">
          {s.referralPaused}
        </p>
      ) : data.code ? (
        <ReferralActions
          code={data.code}
          link={data.link}
          refereeRewardPoints={rules.refereeRewardPoints}
          canBind={data.boundAsReferee === null}
        />
      ) : (
        <p className="mt-3 text-sm leading-6 text-text-muted">{s.referralUnavailable}</p>
      )}

      {boundNote ? (
        <p className="mt-4 rounded-xl bg-surface-2 px-4 py-3 text-sm leading-6 text-text-main" role="status">
          {boundNote}
        </p>
      ) : null}

      {/* Stats */}
      <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(
          [
            [s.referralStatsInvited, stats.invited],
            [s.referralStatsPending, stats.pending],
            [s.referralStatsQualified, stats.qualified + stats.rewarded],
            [s.referralStatsEarned, stats.earnedPoints],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-xl bg-surface-2 px-3.5 py-3 text-center">
            <dd className="text-lg font-bold text-text-main">{value}</dd>
            <dt className="mt-0.5 text-xs leading-5 text-text-muted">{label}</dt>
          </div>
        ))}
      </dl>

      {/* How it works — live amounts/min/hold from programme config. */}
      {data.enabled ? (
        <div className="mt-5">
          <h3 className="text-sm font-bold text-text-main">{s.referralHowTitle}</h3>
          <ol className="mt-2 list-decimal space-y-1.5 ps-5 text-sm leading-6 text-text-muted">
            <li>{s.referralHow1}</li>
            <li>
              {interpolate(s.referralHow2, {
                amount: formatBdt(rules.minOrderPoisha),
                referrerPoints: rules.referrerRewardPoints,
                refereePoints: rules.refereeRewardPoints,
              })}
            </li>
            {rules.holdDays > 0 ? (
              <li>{interpolate(s.referralHowHold, { days: rules.holdDays })}</li>
            ) : null}
            {rules.windowDays > 0 ? (
              <li>{interpolate(s.referralHowWindow, { days: rules.windowDays })}</li>
            ) : null}
            {rules.monthlyCap > 0 ? (
              <li>{interpolate(s.referralHowCap, { cap: rules.monthlyCap })}</li>
            ) : null}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
