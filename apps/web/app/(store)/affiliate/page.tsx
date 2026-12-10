/**
 * /affiliate — affiliate partner dashboard (Phase 6).
 *
 * Gate: affiliate_session cookie (phone + PIN login at
 * /affiliate/login; session verification re-checks ACTIVE status +
 * sessionVersion on every request). NOT flag-gated: while
 * module.loyalty is OFF the partner still sees existing balances
 * and can request payout (flag policy in _portal-lib) — a banner
 * says the programme is paused for NEW commission. All data is the
 * partner's own (buildAffiliateDashboard); customer phones masked;
 * PAID copy says staff recorded an external payment.
 */
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { formatBdt } from "@/checkout/pricing";
import { interpolate, intlLocale, pick, type Locale } from "@/i18n/locale";
import { getRequestLocale } from "@/i18n/server";
import {
  AFFILIATE_SESSION_COOKIE,
  verifyAffiliateSessionToken,
} from "@/loyalty/affiliate-portal-auth";
import { prisma } from "@advance-ecommerce/db";
import { buildAffiliateDashboard, storeOrigin } from "./_portal-lib";
import { AFFILIATE_STRINGS, type AffiliateStrings } from "./_strings";
import AffiliateLogoutButton from "./logout-button";
import AffiliatePayoutForm from "./payout-form";
import { AffiliatePinForm, AffiliateProfileForm } from "./profile-forms";
import AffiliateShareActions from "./share-actions";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  return {
    title: pick(locale, AFFILIATE_STRINGS).portalTitle,
    robots: { index: false, follow: false },
  };
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-3xl border border-border bg-card p-6 shadow-card">
      <h2 className="font-display text-lg font-bold text-text-main">{title}</h2>
      {children}
    </section>
  );
}

function commissionStatusLabel(s: AffiliateStrings, status: string | null): string {
  switch (status) {
    case "PENDING":
      return s.statusPending;
    case "PAYABLE":
      return s.statusPayable;
    case "PAID":
      return s.statusPaid;
    case "VOID":
      return s.statusVoid;
    default:
      return status ?? "—";
  }
}

function payoutStatusLabel(s: AffiliateStrings, status: string): string {
  switch (status) {
    case "PENDING":
      return s.payoutStatusPending;
    case "APPROVED":
      return s.payoutStatusApproved;
    case "PAID":
      return s.payoutStatusPaid;
    case "REJECTED":
      return s.payoutStatusRejected;
    default:
      return status;
  }
}

function methodLabel(s: AffiliateStrings, method: string): string {
  switch (method) {
    case "BKASH":
      return s.payoutBkash;
    case "NAGAD":
      return s.payoutNagad;
    case "BANK":
      return s.payoutBank;
    case "OTHER":
      return s.payoutOther;
    default:
      return method;
  }
}

export default async function AffiliatePortalPage() {
  const store = await cookies();
  const partnerId = await verifyAffiliateSessionToken(store.get(AFFILIATE_SESSION_COOKIE)?.value);
  if (!partnerId) redirect("/affiliate/login");
  const partner = await prisma.affiliatePartner.findFirst({
    where: { id: partnerId, deletedAt: null },
  });
  if (!partner || partner.status !== "ACTIVE") redirect("/affiliate/login");

  const locale: Locale = await getRequestLocale();
  const s = pick(locale, AFFILIATE_STRINGS);
  const d = await buildAffiliateDashboard(partner, await storeOrigin());
  const dateFmt = (iso: string) => new Date(iso).toLocaleDateString(intlLocale(locale));
  const rate = (d.partner.commissionBps / 100).toFixed(2).replace(/\.?0+$/, "");

  const balanceRows: Array<[string, number]> = [
    [s.pending, d.balances.pendingPoisha],
    [s.payable, d.balances.payablePoisha],
    [s.inRequests, d.balances.inRequestsPoisha],
    [s.paid, d.balances.paidPoisha],
    [s.adjustments, d.balances.adjustmentsPoisha],
    [s.voided, d.balances.voidPoisha],
  ];

  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-10">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-text-main">
            {interpolate(s.welcome, { name: d.partner.name })}
          </h1>
          <p className="mt-1 text-sm text-text-muted">
            {d.partner.phoneMasked} · {s.rateLabel}:{" "}
            <strong className="text-text-main">{rate}%</strong>
          </p>
        </div>
        <AffiliateLogoutButton locale={locale} />
      </header>

      {!d.flagOn ? (
        <p
          role="status"
          className="rounded-2xl border border-border bg-brand-50 px-5 py-4 text-sm leading-6 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300"
        >
          {s.flagOffNote}
        </p>
      ) : null}

      <div className="grid gap-6 md:grid-cols-2">
        <Card title={s.shareTitle}>
          <p className="mt-3 text-sm text-text-muted">
            {s.yourCode}: <code className="font-semibold text-text-main">{d.partner.code}</code>
          </p>
          <p className="mt-2 break-all rounded-xl bg-brand-50 px-3 py-2.5 text-sm text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
            <code>{d.shareLink}</code>
          </p>
          <AffiliateShareActions locale={locale} shareLink={d.shareLink} code={d.partner.code} />
          <p className="mt-3 text-xs leading-6 text-text-muted">
            {interpolate(s.shareHint, {
              days: d.config.windowDays,
              returnDays: d.config.returnWindowDays,
            })}
          </p>
        </Card>

        <Card title={s.clicksTitle}>
          <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
            <div>
              <dt className="text-text-muted">{s.clicks}</dt>
              <dd className="mt-0.5 text-lg font-semibold text-text-main">{d.clicks.total}</dd>
            </div>
            <div>
              <dt className="text-text-muted">{s.convertedClicks}</dt>
              <dd className="mt-0.5 text-lg font-semibold text-text-main">{d.clicks.converted}</dd>
            </div>
            <div>
              <dt className="text-text-muted">{s.ordersCount}</dt>
              <dd className="mt-0.5 text-lg font-semibold text-text-main">{d.ordersTotal}</dd>
            </div>
          </dl>
          <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-border pt-4 text-sm">
            {balanceRows.map(([label, value]) => (
              <div key={label}>
                <dt className="text-text-muted">{label}</dt>
                <dd className="mt-0.5 font-semibold text-text-main">{formatBdt(value)}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>

      <Card title={s.payoutTitle}>
        <AffiliatePayoutForm
          locale={locale}
          payablePoisha={d.balances.payablePoisha}
          minPayoutPoisha={d.config.minPayoutPoisha}
          shortfallPoisha={d.balances.shortfallPoisha}
          eligible={d.balances.payoutEligible}
          defaultMethod={d.partner.payoutMethod}
          defaultAccountNote={d.partner.payoutAccountNote}
        />
        {d.payoutRequests.length > 0 ? (
          <ul className="mt-5 space-y-2">
            {d.payoutRequests.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3 py-2.5 text-sm"
              >
                <span className="text-text-main">
                  {formatBdt(r.amountPoisha)} · {methodLabel(s, r.method)} · {dateFmt(r.createdAt)}
                </span>
                <span className="text-text-muted">{payoutStatusLabel(s, r.status)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-4 text-sm text-text-muted">{s.noPayoutRequests}</p>
        )}
      </Card>

      <Card title={s.ordersTitle}>
        {d.orders.length > 0 ? (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead>
                <tr className="text-text-muted">
                  <th className="py-2 pr-3 font-medium">{s.colOrder}</th>
                  <th className="py-2 pr-3 font-medium">{s.colCustomer}</th>
                  <th className="py-2 pr-3 font-medium">{s.colAmount}</th>
                  <th className="py-2 pr-3 font-medium">{s.colStatus}</th>
                  <th className="py-2 font-medium">{s.colCommission}</th>
                </tr>
              </thead>
              <tbody>
                {d.orders.map((o) => (
                  <tr key={o.orderId} className="border-t border-border">
                    <td className="py-2.5 pr-3 text-text-main">
                      {o.orderNo}
                      <span className="block text-xs text-text-muted">{dateFmt(o.createdAt)}</span>
                    </td>
                    <td className="py-2.5 pr-3 text-text-main">
                      {o.customerName}{" "}
                      <span className="text-text-muted">({o.customerPhoneMasked})</span>
                    </td>
                    <td className="py-2.5 pr-3 text-text-main">{formatBdt(o.totalPoisha)}</td>
                    <td className="py-2.5 pr-3 text-text-muted">{o.status}</td>
                    <td className="py-2.5 text-text-main">
                      {o.commissionPoisha !== null ? formatBdt(o.commissionPoisha) : "—"}{" "}
                      <span className="text-text-muted">
                        ({commissionStatusLabel(s, o.commissionStatus)})
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-sm text-text-muted">{s.noOrders}</p>
        )}
      </Card>

      <Card title={s.commissionsTitle}>
        {d.commissions.length > 0 ? (
          <ul className="mt-4 space-y-2">
            {d.commissions.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3 py-2.5 text-sm"
              >
                <span className="text-text-muted">
                  {dateFmt(c.createdAt)} · {commissionStatusLabel(s, c.status)}
                  {c.adjustmentPoisha !== 0
                    ? ` · ${s.adjustments}: ${formatBdt(c.adjustmentPoisha)}`
                    : ""}
                </span>
                <span className="font-medium text-text-main">{formatBdt(c.netPoisha)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-text-muted">{s.noCommissions}</p>
        )}
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card title={s.profileTitle}>
          <AffiliateProfileForm
            locale={locale}
            defaultName={d.partner.name}
            defaultEmail={d.partner.email}
            defaultMethod={d.partner.payoutMethod}
            defaultAccountNote={d.partner.payoutAccountNote}
          />
        </Card>
        <Card title={s.pinTitle}>
          <AffiliatePinForm locale={locale} />
        </Card>
      </div>
    </main>
  );
}
