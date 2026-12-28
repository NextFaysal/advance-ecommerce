/**
 * Loyalty points section (programme Phase 3) — server component on
 * /account. Renders the ONE customer-facing tier (lifetime-points
 * tier; the spend-based member pricing group is labelled as a group,
 * never a second tier), available/held balances with taka value at
 * the live redeem rate, soonest-expiry warning, the history ledger
 * and the earn/redeem rules from live programme config.
 *
 * Flag OFF: the page still renders this when the customer has any
 * points history (earned liability stays visible — see
 * loyalty-model.ts header); rules collapse to a paused notice.
 */
import { formatBdt } from "@advance-ecommerce/validators";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick } from "@/i18n/locale";
import { formatDisplayDate } from "@/lib/format-date";
import { Icon } from "@/components/ui/icon";
import { ACCOUNT_STRINGS } from "./strings";
import type { AccountLoyalty, LoyaltyHistoryCategory } from "./loyalty-model";

const HISTORY_SHOWN = 20;

function pctFromBps(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/0$/, "");
}

export default async function LoyaltySection({ data }: { data: AccountLoyalty }) {
  const locale = await getRequestLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const tierLabel = locale === "bn" ? data.tier.labelBn : data.tier.labelEn;
  const nextTierLabel = data.nextTier
    ? locale === "bn"
      ? data.nextTier.labelBn
      : data.nextTier.labelEn
    : "";
  const categoryLabel: Record<LoyaltyHistoryCategory, string> = {
    earn: s.loyaltyCatEarn,
    redeem: s.loyaltyCatRedeem,
    adjust: s.loyaltyCatAdjust,
    expire: s.loyaltyCatExpire,
    referral: s.loyaltyCatReferral,
    referral_clawback: s.loyaltyCatReferralClawback,
    clawback: s.loyaltyCatClawback,
    restore: s.loyaltyCatRestore,
  };
  const shown = data.history.slice(0, HISTORY_SHOWN);

  return (
    <section
      id="loyalty"
      className="mt-6 scroll-mt-24 rounded-2xl border border-border bg-card p-5 shadow-card"
      aria-label={s.loyaltyTitle}
    >
      <h2 className="flex items-center gap-2.5 text-base font-bold text-text-main">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary-strong text-white"
        >
          <Icon name="sparkles" size={18} />
        </span>
        {s.loyaltyTitle}
      </h2>

      {!data.enabled ? (
        <p className="mt-3 rounded-xl bg-warning-soft px-4 py-3 text-sm leading-6 text-warning-solid" role="status">
          {s.loyaltyPaused}
        </p>
      ) : null}

      {/* Tier — the one and only customer-facing tier. */}
      <div className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm text-text-muted">{s.loyaltyTierLabel}</span>
        <span className="text-lg font-bold text-primary-strong">{tierLabel}</span>
        <span className="text-sm text-text-muted">
          {interpolate(s.loyaltyLifetime, { points: data.lifetimePoints })}
        </span>
      </div>
      {data.nextTier ? (
        <div className="mt-3">
          <div
            className="h-2.5 w-full overflow-hidden rounded-full bg-surface-2"
            role="progressbar"
            aria-valuenow={data.tierProgressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={interpolate(s.loyaltyTierProgressAria, { tier: nextTierLabel })}
          >
            <div className="brand-gradient h-full rounded-full" style={{ width: `${data.tierProgressPct}%` }} />
          </div>
          <p className="mt-2 text-sm leading-6 text-text-muted">
            {interpolate(s.loyaltyNextTier, { tier: nextTierLabel, points: data.pointsToNextTier })}
          </p>
        </div>
      ) : (
        <p className="mt-2 text-sm leading-6 text-text-muted">{s.loyaltyTopTier}</p>
      )}

      {/* Balances */}
      <dl className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl bg-surface-2 px-4 py-3">
          <dt className="text-sm text-text-muted">{s.loyaltyAvailable}</dt>
          <dd className="mt-1 text-xl font-bold text-text-main">
            {data.availablePoints}{" "}
            <span className="text-sm font-semibold text-text-muted">{s.loyaltyPointsUnit}</span>
          </dd>
          <dd className="mt-0.5 text-sm text-text-muted">
            {interpolate(s.loyaltyValue, { amount: formatBdt(data.availableValuePoisha) })}
          </dd>
        </div>
        <div className="rounded-xl bg-surface-2 px-4 py-3">
          <dt className="text-sm text-text-muted">{s.loyaltyHeld}</dt>
          <dd className="mt-1 text-xl font-bold text-text-main">
            {data.heldPoints}{" "}
            <span className="text-sm font-semibold text-text-muted">{s.loyaltyPointsUnit}</span>
          </dd>
          <dd className="mt-0.5 text-sm text-text-muted">
            {interpolate(s.loyaltyValue, { amount: formatBdt(data.heldValuePoisha) })}
          </dd>
        </div>
      </dl>

      {data.soonestExpiry ? (
        <p className="mt-3 flex items-start gap-2 rounded-xl bg-warning-soft px-4 py-3 text-sm font-medium leading-6 text-warning-solid" role="alert">
          <Icon name="alert" size={18} className="mt-0.5 shrink-0" />
          {interpolate(s.loyaltyExpiryWarning, {
            points: data.soonestExpiry.points,
            date: formatDisplayDate(data.soonestExpiry.expiresAt, locale),
          })}
        </p>
      ) : null}

      {/* Rules from live config — hidden while paused (no new earn). */}
      {data.enabled ? (
        <div className="mt-5">
          <h3 className="text-sm font-bold text-text-main">{s.loyaltyRulesTitle}</h3>
          <ul className="mt-2 list-disc space-y-1.5 ps-5 text-sm leading-6 text-text-muted">
            <li>{interpolate(s.loyaltyRuleEarn, { pct: pctFromBps(data.rules.earnBps) })}</li>
            <li>
              {data.rules.creditBasis === "DELIVERED"
                ? s.loyaltyRuleCreditDelivered
                : s.loyaltyRuleCreditCollected}
            </li>
            {data.rules.holdDays > 0 ? (
              <li>{interpolate(s.loyaltyRuleHold, { days: data.rules.holdDays })}</li>
            ) : null}
            <li>
              {interpolate(s.loyaltyRuleValue, {
                amount: formatBdt(data.rules.redeemPoishaPerPoint),
              })}
            </li>
            <li>
              {interpolate(s.loyaltyRuleRedeem, {
                min: data.rules.minRedeemPoints,
                pct: pctFromBps(data.rules.maxRedeemBps),
              })}
            </li>
            <li>
              {data.rules.expiryDays > 0
                ? interpolate(s.loyaltyRuleExpiry, { days: data.rules.expiryDays })
                : s.loyaltyRuleNoExpiry}
            </li>
          </ul>
        </div>
      ) : null}

      {/* History ledger */}
      <div className="mt-5">
        <h3 className="text-sm font-bold text-text-main">{s.loyaltyHistoryTitle}</h3>
        {shown.length === 0 ? (
          <p className="mt-2 text-sm leading-6 text-text-muted">{s.loyaltyHistoryEmpty}</p>
        ) : (
          <>
            <ul className="mt-2 divide-y divide-border">
              {shown.map((item) => (
                <li key={item.id} className="flex items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-text-main">
                      {categoryLabel[item.category]}
                      {item.orderNo ? (
                        <>
                          {" · "}
                          <a
                            href={`/track?orderNo=${encodeURIComponent(item.orderNo)}`}
                            className="text-primary-strong hover:underline"
                          >
                            {item.orderNo}
                          </a>
                        </>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-xs leading-5 text-text-muted">
                      {formatDisplayDate(item.createdAt, locale)}
                      {item.heldUntil
                        ? ` · ${interpolate(s.loyaltyHeldUntil, { date: formatDisplayDate(item.heldUntil, locale) })}`
                        : ""}
                      {item.points > 0 && item.expiresAt
                        ? ` · ${interpolate(s.loyaltyExpiresOn, { date: formatDisplayDate(item.expiresAt, locale) })}`
                        : ""}
                    </p>
                    {item.reason ? (
                      <p className="mt-0.5 break-words text-xs leading-5 text-text-muted">{item.reason}</p>
                    ) : null}
                  </div>
                  <span
                    className={`shrink-0 text-sm font-bold ${item.points >= 0 ? "text-success-solid" : "text-danger"}`}
                  >
                    {item.points >= 0 ? "+" : ""}
                    {item.points}
                  </span>
                </li>
              ))}
            </ul>
            {data.historyTotal > shown.length ? (
              <p className="mt-2 text-xs leading-5 text-text-muted">
                {interpolate(s.loyaltyHistoryMore, {
                  shown: shown.length,
                  total: data.historyTotal,
                })}
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
