/**
 * /vendor — vendor portal dashboard home (Phase 4).
 * Sales, pending orders, product states, KYC state and balance from
 * real rows (money-core summary via payout-store). Sections live on
 * their own pages: products / orders / returns / payouts / kyc /
 * profile. Gate: module.vendor_portal + session (suspended = login).
 */
import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@advance-ecommerce/db";
import { formatBdt } from "@/checkout/pricing";
import { pick } from "@/i18n/locale";
import { vendorKycStatusLabel, type VendorKycStatus } from "@/vendors/kyc";
import { getVendorKyc } from "@/vendors/kyc-store";
import { getVendorMoneySummaryDb } from "@/vendors/payout-store";
import { requireVendorPage } from "./_gate";
import { VendorLockedCard, VendorShell } from "./_shell";
import { VENDOR_STRINGS, cardClass } from "./_strings";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ভেন্ডর পোর্টাল — Advance Ecommerce",
  robots: { index: false, follow: false },
};

const PENDING_ORDER_STATUSES = ["PENDING", "CONFIRMED", "PACKED", "SHIPPED", "PROCESSING"];

export default async function VendorDashboardPage() {
  const gate = await requireVendorPage();
  if (gate.locked) return <VendorLockedCard locale={gate.locale} />;
  const { locale, vendor, vendorId } = gate.ctx;
  const s = pick(locale, VENDOR_STRINGS);

  const [summary, products, pendingSubOrders, kycRecord] = await Promise.all([
    getVendorMoneySummaryDb(vendorId),
    prisma.vendorProduct.findMany({
      where: { vendorId, deletedAt: null },
      select: { approval: true, productId: true },
    }),
    prisma.vendorSubOrder.count({
      where: { vendorId, status: { in: PENDING_ORDER_STATUSES } },
    }),
    getVendorKyc(vendorId),
  ]);
  const kycStatus = (
    vendor.kycStatus && vendor.kycStatus !== "NOT_SUBMITTED"
      ? vendor.kycStatus
      : kycRecord.status
  ) as VendorKycStatus;
  const byApproval = new Map<string, number>();
  for (const p of products) byApproval.set(p.approval, (byApproval.get(p.approval) ?? 0) + 1);

  const stats: { label: string; value: string; href?: string }[] = [
    { label: s.sales, value: formatBdt(summary.grossPoisha), href: "/vendor/orders" },
    { label: s.pendingOrders, value: String(pendingSubOrders), href: "/vendor/orders" },
    { label: s.balance, value: formatBdt(summary.withdrawablePoisha), href: "/vendor/payouts" },
    { label: s.pendingEarnings, value: formatBdt(summary.pendingPoisha), href: "/vendor/payouts" },
    { label: s.payable, value: formatBdt(summary.payablePoisha), href: "/vendor/payouts" },
    { label: s.paidOut, value: formatBdt(summary.paidOutPoisha), href: "/vendor/payouts" },
    ...(summary.debtPoisha > 0
      ? [{ label: s.debt, value: formatBdt(summary.debtPoisha), href: "/vendor/payouts" }]
      : []),
  ];

  return (
    <VendorShell locale={locale} active="dashboard" shopName={vendor.name}>
      <section className={cardClass}>
        <dl className="grid grid-cols-2 gap-4 text-sm lg:grid-cols-3">
          <div>
            <dt className="text-text-muted">{s.accountState}</dt>
            <dd className="mt-0.5 font-semibold text-text-main">
              {s.account[vendor.status] ?? vendor.status}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted">{s.kycState}</dt>
            <dd className="mt-0.5 font-semibold text-text-main">
              <Link href="/vendor/kyc" className="underline decoration-dotted underline-offset-4">
                {vendorKycStatusLabel(kycStatus, locale)}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-text-muted">{s.commissionRate}</dt>
            <dd className="mt-0.5 font-semibold text-text-main">
              {(vendor.commissionBps / 100).toFixed(2).replace(/\.?0+$/, "")}%
            </dd>
          </div>
        </dl>
        {kycRecord.note && (kycStatus === "REJECTED" || kycStatus === "DOCUMENTS_REQUESTED") ? (
          <p role="alert" className="mt-4 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            {kycRecord.note}
          </p>
        ) : null}
      </section>

      <section aria-label={s.dashboard} className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        {stats.map((stat) => (
          <Link key={stat.label} href={stat.href ?? "/vendor"} className={`${cardClass} block transition hover:shadow-md`}>
            <p className="text-sm text-text-muted">{stat.label}</p>
            <p className="mt-1 font-display text-xl font-bold text-text-main">{stat.value}</p>
          </Link>
        ))}
      </section>

      <section className={cardClass}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-lg font-bold text-text-main">{s.productStates}</h2>
          <Link href="/vendor/products" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-brand-600 underline dark:text-brand-400">
            {s.viewAll}
          </Link>
        </div>
        {products.length === 0 ? (
          <p className="mt-3 text-sm text-text-muted">{s.noData}</p>
        ) : (
          <ul className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {[...byApproval.entries()].map(([approval, count]) => (
              <li key={approval} className="rounded-2xl border border-border p-3">
                <p className="font-display text-lg font-bold text-text-main">{count}</p>
                <p className="text-text-muted">{s.approval[approval] ?? approval}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </VendorShell>
  );
}
