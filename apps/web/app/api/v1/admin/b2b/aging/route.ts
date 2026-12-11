import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { b2bGuardError, requireB2bAdmin } from "@/b2b/guard";
import { b2bAgingByPhone, type B2bAgingBuckets } from "@/b2b/balances";
import { maskPhone } from "@/checkout/validation";

// B2B aging report — W4 (2026-12-11, audit §3 High #3: no aging
// report existed and overdue could never fire).
//
// GET  per-customer outstanding bucketed by whole days past each
//      order's frozen due date (Order.b2bDueDate): current (not yet
//      due, incl. undated pre-W4 orders) / 1-30 / 31-60 / 61-90 /
//      90+ days overdue, remaining amounts order-derived exactly
//      like enforcement/display (src/b2b/balances.ts), plus a totals
//      row across all owing customers. Only customers who owe
//      something are listed, most-overdue first; phones masked.
//      [b2b.view]
//
// Guard order: module.b2b flag -> session -> permission
// (src/b2b/guard.ts), fail-closed.

export const dynamic = "force-dynamic";

function addBuckets(into: B2bAgingBuckets, from: B2bAgingBuckets): void {
  into.currentPoisha += from.currentPoisha;
  into.days1To30Poisha += from.days1To30Poisha;
  into.days31To60Poisha += from.days31To60Poisha;
  into.days61To90Poisha += from.days61To90Poisha;
  into.days90PlusPoisha += from.days90PlusPoisha;
  into.totalPoisha += from.totalPoisha;
}

export async function GET() {
  const guard = await requireB2bAdmin("b2b.view");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });

  const todayIso = new Date().toISOString().slice(0, 10);
  const customers = await prisma.b2bCustomer.findMany({
    where: { deletedAt: null },
    select: {
      id: true, companyName: true, contactName: true, phone: true,
      status: true, creditLimitPoisha: true, paymentTermsDays: true,
    },
    orderBy: { createdAt: "asc" },
  });
  const aging = await b2bAgingByPhone(customers.map((c) => c.phone), todayIso);

  const totals: B2bAgingBuckets = {
    currentPoisha: 0, days1To30Poisha: 0, days31To60Poisha: 0,
    days61To90Poisha: 0, days90PlusPoisha: 0, totalPoisha: 0,
  };
  const rows = customers
    .map((c) => {
      const a = aging.get(c.phone);
      if (!a || a.buckets.totalPoisha === 0) return null;
      addBuckets(totals, a.buckets);
      const overduePoisha = a.buckets.totalPoisha - a.buckets.currentPoisha;
      return {
        b2bCustomerId: c.id,
        businessName: c.companyName,
        contactName: c.contactName,
        phoneMasked: maskPhone(c.phone),
        approvalStatus: c.status === "PENDING_APPROVAL" ? "PENDING" : c.status,
        paymentTermsDays: c.paymentTermsDays,
        creditLimitPoisha: c.creditLimitPoisha,
        oldestDueDate: a.oldestDueDate,
        overdue: Boolean(a.oldestDueDate && a.oldestDueDate < todayIso),
        overduePoisha,
        buckets: a.buckets,
        orders: a.orders,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .sort((x, y) => {
      if (y.overduePoisha !== x.overduePoisha) return y.overduePoisha - x.overduePoisha;
      const ox = x.oldestDueDate ?? "9999-12-31";
      const oy = y.oldestDueDate ?? "9999-12-31";
      return ox < oy ? -1 : ox > oy ? 1 : 0;
    });

  return NextResponse.json({
    data: {
      asOfDate: todayIso,
      customers: rows,
      totals,
      owingCustomerCount: rows.length,
      overdueCustomerCount: rows.filter((r) => r.overdue).length,
    },
    meta: { persistence: "database" },
  });
}
