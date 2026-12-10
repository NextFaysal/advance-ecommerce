import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { DataTable } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { Money, formatPoisha } from "@/components/ui/money";
import { Phone } from "@/components/ui/phone";
import {
  DEFAULT_LOYALTY_CONFIG as config,
  availableBalance,
  lifetimeEarnedPoints,
  summarizeAffiliatePayout,
  tierForLifetimePoints,
} from "@/loyalty/index";
import { loyaltyStore } from "@/loyalty/db-store";
import { featureFlags } from "@/lib/feature-flags";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick } from "@/i18n/locale";
import { LOYALTY_STRINGS } from "./strings";

export const dynamic = "force-dynamic";

// Loyalty + Referral + Affiliate admin.
// REAL DATA (rewired 2026-10-25): members are the customers holding rows
// in the append-only PointsLedgerEntry ledger; balances and tiers are
// DERIVED by folding the ledger (src/loyalty/points.ts) — a balance is
// never stored or edited. Referrals and affiliate partners/commissions
// come from their DB tables via src/loyalty/db-store.ts — the same
// store the admin API (GET /api/v1/admin/loyalty) reads. An empty
// ledger renders honest empty states, never sample rows; a failed DB
// read renders an error state, never demo data.
export default async function LoyaltyPage() {
  const locale = await getRequestLocale();
  const s = pick(locale, LOYALTY_STRINGS);
  const nowIso = new Date().toISOString();

  let view: {
    members: {
      customerId: string;
      name: string;
      phone: string;
      balance: number;
      lifetime: number;
      tierLabel: string;
    }[];
    referrals: {
      code: string;
      referrerName: string;
      status: string;
      qualifyingOrderId: string | null;
    }[];
    affiliates: {
      name: string;
      code: string;
      commissionBps: number;
      pendingPoisha: number;
      payablePoisha: number;
      paidPoisha: number;
    }[];
    totalPayable: number;
    loyaltyFlagOn: boolean;
  } | null = null;

  try {
    const memberRows = await loyaltyStore.listMembers();
    const members = await Promise.all(
      memberRows.map(async (m) => {
        const entries = await loyaltyStore.listEntries(m.customerId);
        const lifetime = lifetimeEarnedPoints(entries);
        const tier = tierForLifetimePoints(lifetime);
        return {
          customerId: m.customerId,
          name: m.name,
          phone: m.phone,
          balance: availableBalance(entries, nowIso),
          lifetime,
          tierLabel: locale === "en" ? tier.labelEn : tier.labelBn,
        };
      }),
    );
    const nameByCustomerId = new Map(members.map((m) => [m.customerId, m.name]));

    const [referralRows, affiliateRows, commissions] = await Promise.all([
      loyaltyStore.listReferrals(),
      loyaltyStore.listAffiliates(),
      loyaltyStore.listCommissions(),
    ]);
    const affiliates = affiliateRows.map((a) => {
      const s = summarizeAffiliatePayout(commissions, a.id);
      return {
        name: a.name,
        code: a.code,
        commissionBps: a.commissionBps,
        pendingPoisha: s.pendingPoisha,
        payablePoisha: s.payablePoisha,
        paidPoisha: s.paidPoisha,
      };
    });

    await ensureDbFeatureFlags();
    const loyaltyFlagOn = featureFlags.isFeatureEnabled("module.loyalty");

    view = {
      members,
      referrals: referralRows.map((r) => ({
        code: r.code,
        referrerName: nameByCustomerId.get(r.referrerCustomerId) ?? r.referrerCustomerId,
        status: r.status,
        qualifyingOrderId: r.qualifyingOrderId,
      })),
      affiliates,
      totalPayable: affiliates.reduce((sum, a) => sum + a.payablePoisha, 0),
      loyaltyFlagOn,
    };
  } catch {
    view = null;
  }

  if (view === null) {
    return (
      <div className="space-y-6">
        <PageHeader title={s.title} description={s.errorDescription} />
        <Card className="border-rose-300 bg-rose-50 text-sm text-rose-900">{s.errorCard}</Card>
      </div>
    );
  }

  const memberTableRows = view.members.map((m) => ({
    name: m.name,
    phone: <Phone phone={m.phone} />,
    balance: <span className="tnum">{m.balance}</span>,
    lifetime: <span className="tnum">{m.lifetime}</span>,
    tier: <Badge>{m.tierLabel}</Badge>,
    redeemValue: <Money poisha={m.balance * config.redeemPoishaPerPoint} />,
  }));

  const referralTableRows = view.referrals.map((r) => ({
    code: r.code,
    referrer: r.referrerName,
    status: <Badge>{r.status}</Badge>,
    reward: (
      <span className="tnum">
        {interpolate(s.rewardPoints, { a: config.referrerRewardPoints, b: config.refereeRewardPoints })}
      </span>
    ),
    order: r.qualifyingOrderId ?? "—",
  }));

  const affiliateTableRows = view.affiliates.map((a) => ({
    name: a.name,
    code: a.code,
    commission: <span className="tnum">{`${(a.commissionBps / 100).toFixed(2)}%`}</span>,
    pending: <Money poisha={a.pendingPoisha} />,
    payable: <Money poisha={a.payablePoisha} />,
    paid: <Money poisha={a.paidPoisha} />,
  }));

  return (
    <div className="space-y-6">
      <PageHeader title={s.title} description={s.description} />

      <Card className="border-amber-300 bg-amber-50 text-sm text-amber-900">
        {s.flagPrefix} <strong>module.loyalty</strong> {s.flagMiddle}{" "}
        <strong>{view.loyaltyFlagOn ? s.flagOn : s.flagOff}</strong>
        {s.flagSuffix}
      </Card>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label={s.statMembers} value={String(view.members.length)} delta={s.deltaRealLedger} icon={<Icon name="users" size={22} />} />
        <StatCard label={s.statReferrals} value={String(view.referrals.length)} delta={s.deltaRealData} icon={<Icon name="sparkles" size={22} />} />
        <StatCard label={s.statAffiliates} value={String(view.affiliates.length)} delta={s.deltaRealData} icon={<Icon name="store" size={22} />} />
        <StatCard label={s.statPayable} value={formatPoisha(view.totalPayable)} delta={s.deltaPayable} icon={<Icon name="banknote" size={22} />} />
      </div>

      <Card>
        <h2 className="font-semibold">{s.configTitle}</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-text-muted">
          <li>{interpolate(s.configEarn, { points: config.earnPointsPer100Poisha })}</li>
          <li>
            {interpolate(s.configRedeem, {
              value: formatPoisha(config.redeemPoishaPerPoint),
              pct: (config.maxRedeemBpsOfSubtotal / 100).toFixed(0),
            })}
          </li>
          <li>{interpolate(s.configExpiry, { days: config.pointsExpiryDays })}</li>
          <li>
            {interpolate(s.configReferral, {
              referrer: config.referrerRewardPoints,
              referee: config.refereeRewardPoints,
            })}
          </li>
          <li>
            {interpolate(s.configAffiliate, {
              pct: (config.affiliateDefaultCommissionBps / 100).toFixed(0),
              cookieDays: config.affiliateCookieWindowDays,
              returnDays: config.affiliateReturnWindowDays,
            })}
          </li>
        </ul>
      </Card>

      <div>
        <DataTable
          caption={s.membersCaption}
          columns={[
            { key: "name", header: s.colName },
            { key: "phone", header: s.colPhone },
            { key: "balance", header: s.colBalance },
            { key: "lifetime", header: s.colLifetime },
            { key: "tier", header: s.colTier },
            { key: "redeemValue", header: s.colRedeemValue },
          ]}
          rows={memberTableRows}
        />
        {view.members.length === 0 ? <p className="mt-2 text-sm text-text-muted">{s.membersEmpty}</p> : null}
      </div>

      <div>
        <DataTable
          caption={s.referralsCaption}
          columns={[
            { key: "code", header: s.colCode },
            { key: "referrer", header: s.colReferrer },
            { key: "status", header: s.colStatus },
            { key: "reward", header: s.colReward },
            { key: "order", header: s.colOrder },
          ]}
          rows={referralTableRows}
        />
        {view.referrals.length === 0 ? <p className="mt-2 text-sm text-text-muted">{s.referralsEmpty}</p> : null}
      </div>

      <div>
        <DataTable
          caption={s.affiliatesCaption}
          columns={[
            { key: "name", header: s.colPartner },
            { key: "code", header: s.colCode },
            { key: "commission", header: s.colCommission },
            { key: "pending", header: s.colPending },
            { key: "payable", header: s.colPayable },
            { key: "paid", header: s.colPaid },
          ]}
          rows={affiliateTableRows}
        />
        {view.affiliates.length === 0 ? <p className="mt-2 text-sm text-text-muted">{s.affiliatesEmpty}</p> : null}
      </div>
    </div>
  );
}
