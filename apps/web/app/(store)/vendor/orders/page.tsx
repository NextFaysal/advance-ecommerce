/** /vendor/orders — own sub-orders + legacy orders (Phase 4 read). */
import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@advance-ecommerce/db";
import { formatBdt } from "@/checkout/pricing";
import { maskPhone } from "@/checkout/validation";
import { formatDisplayDate } from "@/lib/format-date";
import { lineTotalPoisha, qtyNumber } from "@/lib/quantity";
import { pick } from "@/i18n/locale";
import { requireVendorPage } from "../_gate";
import { VendorLockedCard, VendorShell } from "../_shell";
import { VENDOR_STRINGS, cardClass } from "../_strings";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "অর্ডার — ভেন্ডর পোর্টাল",
  robots: { index: false, follow: false },
};

const T = {
  bn: { empty: "এখনো কোনো অর্ডারে আপনার পণ্য যায়নি।", myTotal: "আমার মোট", earning: "আয়", detail: "বিস্তারিত" },
  en: { empty: "Your products have not appeared in any order yet.", myTotal: "My total", earning: "Earning", detail: "Details" },
};

export default async function VendorOrdersPage() {
  const gate = await requireVendorPage();
  if (gate.locked) return <VendorLockedCard locale={gate.locale} />;
  const { locale, vendor, vendorId } = gate.ctx;
  const s = pick(locale, VENDOR_STRINGS);
  const t = pick(locale, T);

  const subOrders = await prisma.vendorSubOrder.findMany({
    where: { vendorId },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      order: { select: { orderNo: true, status: true, customerName: true, customerPhone: true } },
      items: { select: { productName: true, quantity: true } },
      commissionLine: { select: { vendorEarningPoisha: true, status: true } },
    },
  });
  const legacyItems = await prisma.orderItem.findMany({
    where: { vendorId, subOrderId: null },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      order: { select: { id: true, orderNo: true, status: true, customerName: true, customerPhone: true, createdAt: true } },
    },
  });
  const legacyByOrder = new Map<string, typeof legacyItems>();
  for (const item of legacyItems) {
    const list = legacyByOrder.get(item.orderId) ?? [];
    list.push(item);
    legacyByOrder.set(item.orderId, list);
  }

  const rows = [
    ...subOrders.map((sub) => ({
      id: sub.id,
      label: sub.subOrderNo,
      orderNo: sub.order.orderNo,
      status: sub.status,
      createdAt: sub.createdAt,
      customer: `${sub.order.customerName} · ${maskPhone(sub.order.customerPhone)}`,
      lines: sub.items.map((i) => `${i.productName} ×${qtyNumber(i.quantity)}`).join(", "),
      totalPoisha: sub.totalPoisha,
      earningPoisha: sub.commissionLine?.vendorEarningPoisha ?? null,
    })),
    ...[...legacyByOrder.values()].map((items) => ({
      id: items[0].orderId,
      label: items[0].order.orderNo,
      orderNo: items[0].order.orderNo,
      status: items[0].order.status,
      createdAt: items[0].order.createdAt,
      customer: `${items[0].order.customerName} · ${maskPhone(items[0].order.customerPhone)}`,
      lines: items.map((i) => `${i.productName} ×${qtyNumber(i.quantity)}`).join(", "),
      totalPoisha: items.reduce(
        (sum, i) => sum + lineTotalPoisha(i.unitPricePoisha, i.quantity) - i.discountPoisha, 0,
      ),
      earningPoisha: null,
    })),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  return (
    <VendorShell locale={locale} active="orders" shopName={vendor.name}>
      <section className={cardClass}>
        <h2 className="font-display text-lg font-bold text-text-main">{s.orders}</h2>
        {rows.length === 0 ? (
          <p className="mt-3 text-sm text-text-muted">{t.empty}</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-start gap-3 py-4">
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-sm font-semibold text-text-main">
                    {row.label}
                    <span className="ml-2 font-sans text-xs font-medium text-text-muted">{row.status}</span>
                  </p>
                  <p className="text-xs text-text-muted">
                    {formatDisplayDate(row.createdAt.toISOString(), locale, { variant: "plain", timeZone: "Asia/Dhaka" })}
                    {" · "}{row.customer}
                  </p>
                  <p className="mt-1 text-sm text-text-main">{row.lines}</p>
                  <p className="text-sm text-text-muted">
                    {t.myTotal}: <strong className="text-text-main">{formatBdt(row.totalPoisha)}</strong>
                    {row.earningPoisha !== null ? <> · {t.earning}: {formatBdt(row.earningPoisha)}</> : null}
                  </p>
                </div>
                <Link
                  href={`/vendor/orders/${row.id}`}
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-border px-4 py-2 text-sm font-medium text-text-main transition hover:bg-brand-50 dark:hover:bg-brand-950"
                >
                  {t.detail}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </VendorShell>
  );
}
