import { NextResponse } from "next/server";
import { b2bGuardError, requireB2bAdmin } from "@/b2b/guard";
import { demoB2bFlags } from "@/b2b/flags";
import { b2bStore } from "@/b2b/db-store";
import { b2bOutstandingByPhone } from "@/b2b/balances";
import { maskPhone } from "@/checkout/validation";

// B2B overview — Agent 16, Step 48 (A12). Paid add-on: module.b2b flag is
// checked first by the guard (403 FEATURE_LOCKED when off). Phones are
// masked in list output; full phone needs customers.view_full_phone and is
// never returned by this overview route. DB-backed (Prisma) since 2026-10-24.
//
// W2 (2026-12-11): outstandingPoisha is ORDER-DERIVED
// (src/b2b/balances.ts — the credit-enforcement formula), overriding
// the stored duePoisha the db-store mapping carries, which only ever
// incremented and permanently overstated dues after any payment.
// availableCreditPoisha / overdue are computed from the derived
// figure, so this overview, the buyer portal and enforcement agree.

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireB2bAdmin("b2b.view");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const today = new Date().toISOString().slice(0, 10);
  const stored = await b2bStore.listCustomers();
  const outstandingByPhone = await b2bOutstandingByPhone(stored.map((c) => c.phone));
  const customers = stored.map((c) => {
    const outstandingPoisha = outstandingByPhone.get(c.phone) ?? 0;
    return {
      ...c,
      phone: maskPhone(c.phone),
      outstandingPoisha,
      availableCreditPoisha: Math.max(0, c.creditLimitPoisha - outstandingPoisha),
      overdue: Boolean(c.oldestDueDate && c.oldestDueDate < today && outstandingPoisha > 0),
    };
  });
  return NextResponse.json({
    data: {
      flags: demoB2bFlags.list(),
      customers,
      quotations: await b2bStore.listQuotations(),
    },
    meta: {
      persistence: "database",
      outstandingSource: "order-derived (src/b2b/balances.ts)",
    },
  });
}
