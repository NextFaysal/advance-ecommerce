/** /vendor/payouts — commission/payout summary + request (Phase 4). */
import type { Metadata } from "next";
import Link from "next/link";
import { formatBdt } from "@/checkout/pricing";
import { formatDisplayDate } from "@/lib/format-date";
import { pick } from "@/i18n/locale";
import { getProgrammeConfig } from "@/lib/programme-config";
import { normalizeMarketplaceConfig } from "@/vendors/policy";
import {
  getVendorMoneySummaryDb, listVendorPayoutRequests,
} from "@/vendors/payout-store";
import { requireVendorPage } from "../_gate";
import { VendorLockedCard, VendorShell } from "../_shell";
import { VENDOR_STRINGS, cardClass } from "../_strings";
import VendorPayoutRequestForm from "../payout-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "পে-আউট — ভেন্ডর পোর্টাল",
  robots: { index: false, follow: false },
};

const T = {
  bn: {
    summary: "পে-আউট সারাংশ", requests: "আমার পে-আউট অনুরোধ", staffNote: "স্টাফের নোট",
    kycGate: "পে-আউটের জন্য KYC যাচাই সম্পন্ন হতে হবে।",
    goKyc: "KYC পেজে যান", notActive: "পে-আউট অনুরোধ শুধু সক্রিয় (ACTIVE) ভেন্ডররা পাঠাতে পারেন।",
    writeLocked: "মার্কেটপ্লেস মডিউল বন্ধ থাকায় পে-আউট অনুরোধ পাঠানো যাচ্ছে না।",
    status: { PENDING: "অপেক্ষমাণ", APPROVED: "অনুমোদিত", PAID: "পরিশোধিত (রেকর্ডকৃত)", REJECTED: "প্রত্যাখ্যাত" } as Record<string, string>,
  },
  en: {
    summary: "Payout summary", requests: "My payout requests", staffNote: "Staff note",
    kycGate: "KYC verification must be complete before payout.",
    goKyc: "Go to the KYC page", notActive: "Only ACTIVE vendors can request a payout.",
    writeLocked: "Marketplace is off, so payout requests cannot be sent.",
    status: { PENDING: "Pending", APPROVED: "Approved", PAID: "Paid (recorded)", REJECTED: "Rejected" } as Record<string, string>,
  },
};

export default async function VendorPayoutsPage() {
  const gate = await requireVendorPage();
  if (gate.locked) return <VendorLockedCard locale={gate.locale} />;
  const { locale, vendor, vendorId, canWrite } = gate.ctx;
  const s = pick(locale, VENDOR_STRINGS);
  const t = pick(locale, T);

  const [summary, requests, programme] = await Promise.all([
    getVendorMoneySummaryDb(vendorId),
    listVendorPayoutRequests(vendorId),
    getProgrammeConfig().catch(() => null),
  ]);
  const config = normalizeMarketplaceConfig(
    programme ? (programme.marketplace as unknown as Record<string, unknown>) : null,
  );
  const kycBlocked = config.requireKycForPayout && vendor.kycStatus !== "VERIFIED";

  const rows: [string, number][] = [
    [s.sales, summary.grossPoisha],
    [s.commission, -summary.commissionPoisha],
    [s.pendingEarnings, summary.pendingPoisha],
    [s.payable, summary.payablePoisha],
    [s.held, summary.heldPoisha],
    [s.paidOut, summary.paidOutPoisha],
    ...(summary.debtPoisha > 0 ? [[s.debt, summary.debtPoisha] as [string, number]] : []),
    [s.balance, summary.withdrawablePoisha],
  ];

  return (
    <VendorShell locale={locale} active="payouts" shopName={vendor.name}>
      <section className={cardClass}>
        <h2 className="font-display text-lg font-bold text-text-main">{t.summary}</h2>
        <dl className="mt-4 grid grid-cols-2 gap-4 text-sm lg:grid-cols-4">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt className="text-text-muted">{label}</dt>
              <dd className="mt-0.5 font-semibold text-text-main">
                {value < 0 ? `− ${formatBdt(-value)}` : formatBdt(value)}
              </dd>
            </div>
          ))}
        </dl>

        {!canWrite ? (
          <p role="status" className="mt-4 text-sm text-text-muted">{t.writeLocked}</p>
        ) : vendor.status !== "ACTIVE" ? (
          <p role="status" className="mt-4 text-sm text-text-muted">{t.notActive}</p>
        ) : kycBlocked ? (
          <p role="status" className="mt-4 text-sm text-text-muted">
            {t.kycGate}{" "}
            <Link href="/vendor/kyc" className="font-semibold text-brand-600 underline dark:text-brand-400">
              {t.goKyc}
            </Link>
          </p>
        ) : (
          <VendorPayoutRequestForm
            availablePoisha={summary.withdrawablePoisha}
            minPayoutPoisha={config.minPayoutPoisha}
            defaultMethod={vendor.payoutMethod}
            defaultAccountNote={vendor.payoutAccountNote}
          />
        )}

        {requests.length > 0 ? (
          <div className="mt-6 border-t border-border pt-4">
            <h3 className="font-display text-base font-bold text-text-main">{t.requests}</h3>
            <ul className="mt-2 divide-y divide-border text-sm">
              {requests.map((r) => (
                <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-3">
                  <span className="text-text-main">
                    {formatDisplayDate(r.createdAt, locale, { variant: "plain", timeZone: "Asia/Dhaka" })}
                    {" · "}{formatBdt(r.amountPoisha)} · {r.method}
                    {r.note ? <span className="block text-xs text-text-muted">{t.staffNote}: {r.note}</span> : null}
                  </span>
                  <span className="shrink-0 font-medium text-text-main">{t.status[r.status] ?? r.status}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </VendorShell>
  );
}
