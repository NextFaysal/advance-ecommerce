/** /vendor/returns — own return lines + clawback effect (Phase 4). */
import type { Metadata } from "next";
import { prisma } from "@advance-ecommerce/db";
import { formatBdt } from "@/checkout/pricing";
import { formatDisplayDate } from "@/lib/format-date";
import { qtyNumber } from "@/lib/quantity";
import { pick } from "@/i18n/locale";
import { requireVendorPage } from "../_gate";
import { VendorLockedCard, VendorShell } from "../_shell";
import { VENDOR_STRINGS, cardClass } from "../_strings";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "রিটার্ন — ভেন্ডর পোর্টাল",
  robots: { index: false, follow: false },
};

const T = {
  bn: {
    empty: "আপনার পণ্যের কোনো রিটার্ন নেই।", reason: "কারণ", decision: "সিদ্ধান্তের কারণ",
    clawback: "ক্লব্যাক (আয় থেকে বাদ)", noClawback: "এখনো ক্লব্যাক রেকর্ড হয়নি",
  },
  en: {
    empty: "No returns for your products.", reason: "Reason", decision: "Decision reason",
    clawback: "Clawback (deducted from earnings)", noClawback: "No clawback recorded yet",
  },
};

export default async function VendorReturnsPage() {
  const gate = await requireVendorPage();
  if (gate.locked) return <VendorLockedCard locale={gate.locale} />;
  const { locale, vendor, vendorId } = gate.ctx;
  const s = pick(locale, VENDOR_STRINGS);
  const t = pick(locale, T);

  const items = await prisma.returnItem.findMany({
    where: { orderItem: { vendorId } },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      orderItem: { select: { productName: true, sku: true } },
      return: {
        select: {
          id: true, status: true, reason: true, decisionReason: true, createdAt: true,
          order: { select: { orderNo: true } },
        },
      },
    },
  });
  const returnIds = [...new Set(items.map((i) => i.return.id))];
  const clawbacks = returnIds.length
    ? await prisma.vendorRefund.findMany({
        where: { vendorId, returnId: { in: returnIds } },
        select: { returnId: true, amountPoisha: true },
      })
    : [];
  const clawbackByReturn = new Map<string, number>();
  for (const c of clawbacks) {
    if (c.returnId) clawbackByReturn.set(c.returnId, (clawbackByReturn.get(c.returnId) ?? 0) + c.amountPoisha);
  }
  const byReturn = new Map<string, typeof items>();
  for (const item of items) {
    const list = byReturn.get(item.return.id) ?? [];
    list.push(item);
    byReturn.set(item.return.id, list);
  }

  return (
    <VendorShell locale={locale} active="returns" shopName={vendor.name}>
      <section className={cardClass}>
        <h2 className="font-display text-lg font-bold text-text-main">{s.returns}</h2>
        {byReturn.size === 0 ? (
          <p className="mt-3 text-sm text-text-muted">{t.empty}</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {[...byReturn.values()].map((group) => {
              const r = group[0].return;
              const clawback = clawbackByReturn.get(r.id);
              return (
                <li key={r.id} className="py-4">
                  <p className="font-mono text-sm font-semibold text-text-main">
                    {r.order.orderNo}
                    <span className="ml-2 font-sans text-xs font-medium text-text-muted">{r.status}</span>
                  </p>
                  <p className="text-xs text-text-muted">
                    {formatDisplayDate(r.createdAt.toISOString(), locale, { variant: "plain", timeZone: "Asia/Dhaka" })}
                  </p>
                  <p className="mt-1 text-sm text-text-main">
                    {group.map((i) => `${i.orderItem.productName} ×${qtyNumber(i.quantity)}`).join(", ")}
                  </p>
                  <p className="text-sm text-text-muted">{t.reason}: {r.reason}</p>
                  {r.decisionReason ? (
                    <p className="text-sm text-text-muted">{t.decision}: {r.decisionReason}</p>
                  ) : null}
                  <p className="mt-1 text-sm">
                    {clawback !== undefined ? (
                      <span className="font-semibold text-red-700 dark:text-red-300">
                        {t.clawback}: − {formatBdt(clawback)}
                      </span>
                    ) : (
                      <span className="text-text-muted">{t.noClawback}</span>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </VendorShell>
  );
}
