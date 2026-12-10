/** /vendor/orders/[id] — own sub-order / order detail (Phase 4). */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@advance-ecommerce/db";
import { formatBdt } from "@/checkout/pricing";
import { maskPhone } from "@/checkout/validation";
import { formatDisplayDate } from "@/lib/format-date";
import { lineTotalPoisha, qtyNumber } from "@/lib/quantity";
import { pick } from "@/i18n/locale";
import { getVendorSubOrderFulfilment } from "@/vendors/fulfilment";
import { requireVendorPage } from "../../_gate";
import VendorFulfilmentPanel from "./fulfilment-panel";
import { VendorLockedCard, VendorShell } from "../../_shell";
import { VENDOR_STRINGS, cardClass } from "../../_strings";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "অর্ডারের বিবরণ — ভেন্ডর পোর্টাল",
  robots: { index: false, follow: false },
};

const T = {
  bn: {
    back: "← সব অর্ডার", customer: "গ্রাহক", area: "এলাকা", lines: "আমার পণ্য",
    subtotal: "সাবটোটাল", discount: "ছাড়", shipping: "ডেলিভারি চার্জ", total: "মোট",
    cod: "COD সংগৃহীত", courier: "কুরিয়ার", tracking: "ট্র্যাকিং",
    commission: "কমিশন", earning: "আমার আয়", adjustment: "সমন্বয়",
    payableAt: "পরিশোধযোগ্য হবে", status: "অবস্থা", orderStatus: "মূল অর্ডারের অবস্থা",
  },
  en: {
    back: "← All orders", customer: "Customer", area: "Area", lines: "My items",
    subtotal: "Subtotal", discount: "Discount", shipping: "Delivery charge", total: "Total",
    cod: "COD collected", courier: "Courier", tracking: "Tracking",
    commission: "Commission", earning: "My earning", adjustment: "Adjustment",
    payableAt: "Payable from", status: "Status", orderStatus: "Parent order status",
  },
};

export default async function VendorOrderDetailPage({ params }: { params: { id: string } }) {
  const gate = await requireVendorPage();
  if (gate.locked) return <VendorLockedCard locale={gate.locale} />;
  const { locale, vendor, vendorId, canWrite } = gate.ctx;
  const s = pick(locale, VENDOR_STRINGS);
  const t = pick(locale, T);
  const date = (d: Date | null) =>
    d ? formatDisplayDate(d.toISOString(), locale, { variant: "plain", timeZone: "Asia/Dhaka" }) : null;

  const sub = await prisma.vendorSubOrder.findFirst({
    where: { id: params.id, vendorId },
    include: {
      order: {
        select: {
          orderNo: true, status: true, customerName: true, customerPhone: true,
          district: true, division: true,
        },
      },
      items: true,
      commissionLine: true,
    },
  });
  const legacyItems = sub
    ? []
    : await prisma.orderItem.findMany({
        where: { orderId: params.id, vendorId },
        include: {
          order: {
            select: {
              orderNo: true, status: true, customerName: true, customerPhone: true,
              district: true, division: true, createdAt: true,
            },
          },
        },
      });
  if (!sub && legacyItems.length === 0) notFound();

  const order = sub ? sub.order : legacyItems[0].order;
  const items = sub ? sub.items : legacyItems;
  const lines = items.map((i) => ({
    productName: i.productName, sku: i.sku, quantity: qtyNumber(i.quantity),
    unitPricePoisha: i.unitPricePoisha,
    lineTotalPoisha: lineTotalPoisha(i.unitPricePoisha, i.quantity) - i.discountPoisha,
  }));
  const commission = sub
    ? sub.commissionLine
    : await prisma.vendorCommissionLine.findFirst({ where: { orderId: params.id, vendorId } });
  const fulfilment = sub
    ? await getVendorSubOrderFulfilment(vendorId, sub.id).catch(() => null)
    : null;

  return (
    <VendorShell locale={locale} active="orders" shopName={vendor.name}>
      <Link href="/vendor/orders" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-brand-600 underline dark:text-brand-400">
        {t.back}
      </Link>
      <section className={cardClass}>
        <h2 className="font-display text-lg font-bold text-text-main">
          {sub ? sub.subOrderNo : order.orderNo}
          {sub ? <span className="ml-2 text-sm font-medium text-text-muted">({order.orderNo})</span> : null}
        </h2>
        <dl className="mt-4 grid grid-cols-2 gap-4 text-sm lg:grid-cols-3">
          <div><dt className="text-text-muted">{t.status}</dt>
            <dd className="mt-0.5 font-semibold text-text-main">{sub ? sub.status : order.status}</dd></div>
          {sub ? (
            <div><dt className="text-text-muted">{t.orderStatus}</dt>
              <dd className="mt-0.5 font-semibold text-text-main">{order.status}</dd></div>
          ) : null}
          <div><dt className="text-text-muted">{t.customer}</dt>
            <dd className="mt-0.5 font-semibold text-text-main">
              {order.customerName} · {maskPhone(order.customerPhone)}
            </dd></div>
          <div><dt className="text-text-muted">{t.area}</dt>
            <dd className="mt-0.5 font-semibold text-text-main">{order.district}, {order.division}</dd></div>
          {sub?.courier ? (
            <div><dt className="text-text-muted">{t.courier}</dt>
              <dd className="mt-0.5 font-semibold text-text-main">
                {sub.courier}{sub.trackingId ? ` · ${t.tracking}: ${sub.trackingId}` : ""}
              </dd></div>
          ) : null}
        </dl>

        <h3 className="mt-6 font-display text-base font-bold text-text-main">{t.lines}</h3>
        <ul className="mt-2 divide-y divide-border text-sm">
          {lines.map((line, i) => (
            <li key={i} className="flex flex-wrap justify-between gap-2 py-3">
              <span className="text-text-main">
                {line.productName} ×{line.quantity}
                <span className="block text-xs text-text-muted">{line.sku} · {formatBdt(line.unitPricePoisha)}</span>
              </span>
              <span className="font-semibold text-text-main">{formatBdt(line.lineTotalPoisha)}</span>
            </li>
          ))}
        </ul>

        <dl className="mt-4 space-y-1.5 border-t border-border pt-4 text-sm">
          {sub ? (
            <>
              <div className="flex justify-between"><dt className="text-text-muted">{t.subtotal}</dt><dd className="text-text-main">{formatBdt(sub.subtotalPoisha)}</dd></div>
              <div className="flex justify-between"><dt className="text-text-muted">{t.discount}</dt><dd className="text-text-main">− {formatBdt(sub.discountPoisha)}</dd></div>
              <div className="flex justify-between"><dt className="text-text-muted">{t.shipping}</dt><dd className="text-text-main">{formatBdt(sub.shippingPoisha)}</dd></div>
              <div className="flex justify-between font-semibold"><dt className="text-text-main">{t.total}</dt><dd className="text-text-main">{formatBdt(sub.totalPoisha)}</dd></div>
              <div className="flex justify-between"><dt className="text-text-muted">{t.cod}</dt><dd className="text-text-main">{formatBdt(sub.codCollectedPoisha)}</dd></div>
            </>
          ) : (
            <div className="flex justify-between font-semibold">
              <dt className="text-text-main">{t.total}</dt>
              <dd className="text-text-main">{formatBdt(lines.reduce((sum, l) => sum + l.lineTotalPoisha, 0))}</dd>
            </div>
          )}
          {commission ? (
            <>
              <div className="flex justify-between"><dt className="text-text-muted">{t.commission} ({(commission.commissionBps / 100).toFixed(2).replace(/\.?0+$/, "")}%)</dt><dd className="text-text-main">− {formatBdt(commission.commissionPoisha)}</dd></div>
              <div className="flex justify-between"><dt className="text-text-muted">{t.earning}</dt><dd className="font-semibold text-text-main">{formatBdt(commission.vendorEarningPoisha)}</dd></div>
              {commission.adjustmentPoisha !== 0 ? (
                <div className="flex justify-between"><dt className="text-text-muted">{t.adjustment}</dt><dd className="text-text-main">{formatBdt(commission.adjustmentPoisha)}</dd></div>
              ) : null}
              {commission.payableAt ? (
                <div className="flex justify-between"><dt className="text-text-muted">{t.payableAt}</dt><dd className="text-text-main">{date(commission.payableAt)}</dd></div>
              ) : null}
            </>
          ) : null}
        </dl>
        {sub && fulfilment ? (
          <VendorFulfilmentPanel subOrderId={sub.id} view={fulfilment} canWrite={canWrite} />
        ) : null}
        <p className="sr-only">{s.orders}</p>
      </section>
    </VendorShell>
  );
}
