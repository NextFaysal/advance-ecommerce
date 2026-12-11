/**
 * W4 pilot — B2B payment terms + real overdue + aging.
 * B2B full-ready programme, 2026-12-11 (audit §3 High #3).
 *
 * Real-DB, real-domain-function pilot. It REFUSES to run unless
 * DATABASE_URL's database name is exactly `b2b_w4_pilot`. Never
 * point it at production/bice or the dev `advance_ecommerce` DB.
 * Applying the migration to the scratch DB is part of the proof:
 *
 *   sudo pg_ctlcluster 16 main start
 *   sudo -u postgres dropdb --if-exists b2b_w4_pilot
 *   sudo -u postgres createdb b2b_w4_pilot
 *   cd ~/workspace/advance-ecommerce
 *   set -a; . apps/web/.env.local; set +a
 *   SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\?|$)#\1b2b_w4_pilot\2#')
 *   (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *      PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *      npx --yes prisma@5.22.0 migrate deploy)
 *   cd apps/web
 *   env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *     ./node_modules/.bin/tsx scripts/b2b-payment-terms-pilot.ts
 *
 * Journey asserted (amounts/dates read back from the DB):
 *   terms validation (0..365, reason required on change, default 30);
 *   customer terms=0 -> convert A -> Order.b2bDueDate == today,
 *   oldestDueDate == today, not overdue today, overdue tomorrow;
 *   next-day state (due dates backdated one day — the state tomorrow
 *   sees) + STALE stored oldestDueDate -> conversion B refused
 *   CREDIT_OVERDUE, stored date self-healed, quotation stays ACCEPTED;
 *   partial payment leaving the oldest order unpaid -> oldestDueDate
 *   unchanged, still overdue; pay in full -> oldestDueDate cleared,
 *   zero outstanding never overdue, B converts (due today);
 *   terms edited to 30 -> convert C -> due today+30, oldest stays B's;
 *   pay B exactly (oldest-due-first) -> oldestDueDate moves to C's;
 *   aging buckets current/1-30/31-60/61-90/90+ on crafted due dates
 *   incl. an undated legacy order (current) and a partial payment,
 *   per-customer + totals; bucket boundary unit checks.
 */
import { prisma } from "@advance-ecommerce/db";
import { convertQuotation } from "../src/orders/convert";
import {
  agingBucketFor,
  b2bAgingByPhone,
  b2bDueDateFor,
  b2bOutstandingPoisha,
  recordB2bDuePayment,
} from "../src/b2b/balances";
import { checkCredit } from "../src/b2b/service";
import {
  planB2bCustomerCreate,
  planB2bCustomerUpdate,
} from "../src/b2b/customer-admin";
import type { B2bCustomer } from "../src/b2b/types";

const dbName = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "");
  } catch {
    return "";
  }
})();
if (dbName !== "b2b_w4_pilot") {
  console.error(`REFUSING to run: DATABASE_URL database is "${dbName}", not "b2b_w4_pilot".`);
  process.exit(2);
}

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: actual=${String(actual)} expected=${String(expected)}`);
}

const DAY_MS = 86_400_000;
const todayIso = new Date().toISOString().slice(0, 10);
const addDaysIso = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
const tomorrowIso = addDaysIso(todayIso, 1);
const yesterdayIso = addDaysIso(todayIso, -1);

const PHONE = "+8801712345678";
const PHONE2 = "+8801812345678";
const CREDIT_LIMIT = 10_000_000;

async function main() {
  // --- Pure checks: due-date arithmetic, buckets, zero-outstanding
  check("b2bDueDateFor terms=0 is order day",
    b2bDueDateFor(new Date(`${todayIso}T15:30:00.000Z`), 0).toISOString().slice(0, 10), todayIso);
  check("b2bDueDateFor terms=30",
    b2bDueDateFor(new Date(`${todayIso}T15:30:00.000Z`), 30).toISOString().slice(0, 10),
    addDaysIso(todayIso, 30));
  for (const [due, bucket] of [
    [null, "current"], [todayIso, "current"], [tomorrowIso, "current"],
    [addDaysIso(todayIso, -1), "days1To30"], [addDaysIso(todayIso, -30), "days1To30"],
    [addDaysIso(todayIso, -31), "days31To60"], [addDaysIso(todayIso, -60), "days31To60"],
    [addDaysIso(todayIso, -61), "days61To90"], [addDaysIso(todayIso, -90), "days61To90"],
    [addDaysIso(todayIso, -91), "days90Plus"],
  ] as const) {
    check(`aging bucket due=${due}`, agingBucketFor(due, todayIso).bucket, bucket);
  }
  const zeroOwing: B2bCustomer = {
    id: "x", businessName: "X", contactName: "", phone: PHONE,
    approvalStatus: "APPROVED", creditLimitPoisha: CREDIT_LIMIT,
    paymentTermsDays: 0, outstandingPoisha: 0,
    oldestDueDate: yesterdayIso, createdAt: todayIso,
  };
  check("zero outstanding is never overdue",
    checkCredit(zeroOwing, 1000, todayIso).overdue, false);
  check("due today is not overdue",
    checkCredit({ ...zeroOwing, outstandingPoisha: 5000, oldestDueDate: todayIso }, 1000, todayIso).overdue,
    false);
  check("due yesterday + outstanding is overdue",
    checkCredit({ ...zeroOwing, outstandingPoisha: 5000 }, 1000, todayIso).overdue, true);

  // --- Terms validation (customer-admin planning)
  const createDefault = planB2bCustomerCreate({ businessName: "X", phone: "01712345678" });
  check("create defaults terms to 30",
    createDefault.ok ? createDefault.value.input.paymentTermsDays : "invalid", 30);
  for (const bad of [-1, 366, 1.5, "30"]) {
    const plan = planB2bCustomerCreate(
      { businessName: "X", phone: "01712345678", paymentTermsDays: bad });
    check(`create rejects terms=${String(bad)}`, plan.ok, false);
  }
  const current: B2bCustomer = { ...zeroOwing, paymentTermsDays: 30, oldestDueDate: undefined };
  const noReason = planB2bCustomerUpdate(current, { paymentTermsDays: 0 });
  check("terms change without reason refused",
    noReason.ok ? "ok" : noReason.code, "REASON_REQUIRED");
  const withReason = planB2bCustomerUpdate(
    current, { paymentTermsDays: 0, reason: "pilot: cash-on-order buyer" });
  check("terms change with reason planned",
    withReason.ok ? withReason.value.changedFields.join(",") : "invalid", "paymentTermsDays");
  const sameTerms = planB2bCustomerUpdate(current, { paymentTermsDays: 30 });
  check("same terms is no change, no reason needed",
    sameTerms.ok ? sameTerms.value.changedFields.length : "invalid", 0);

  // --- Seed catalogue + buyer
  const admin = await prisma.user.create({
    data: { email: "w4-pilot-admin@example.invalid", name: "W4 Pilot Admin", passwordHash: "pilot-not-a-real-hash" },
  });
  const category = await prisma.category.create({
    data: { slug: "w4-pilot-category", nameBn: "পাইলট", nameEn: "Pilot" },
  });
  const product = await prisma.product.create({
    data: {
      slug: "w4-pilot-product", titleBn: "পাইলট পণ্য", titleEn: "Pilot Product",
      descriptionBn: "পাইলট", descriptionEn: "Pilot", categoryId: category.id,
      status: "ACTIVE", tags: [], weightGrams: 500,
      variants: {
        create: { attributes: {}, sku: "W4-PILOT-1", pricePoisha: 100_000, stock: 100, isActive: true },
      },
    },
    include: { variants: true },
  });
  const variant = product.variants[0];
  for (const [name, phone] of [["Pilot Buyer", PHONE], ["Pilot Buyer Two", PHONE2]] as const) {
    const customer = await prisma.customer.create({ data: { name, phone } });
    await prisma.address.create({
      data: {
        customerId: customer.id, division: "Dhaka", district: "Dhaka",
        upazila: "Mirpur", addressLine: "House 1, Road 2, Mirpur", isDefault: true,
      },
    });
  }

  // Migration default on a bare row (existing-row safety).
  const bare = await prisma.b2bCustomer.create({
    data: { companyName: "Bare Defaults", contactName: "", phone: "+8801912345678", status: "PENDING" },
  });
  check("schema default paymentTermsDays=30", bare.paymentTermsDays, 30);

  const b2b = await prisma.b2bCustomer.create({
    data: {
      companyName: "Pilot Traders", contactName: "Pilot Buyer", phone: PHONE,
      creditLimitPoisha: CREDIT_LIMIT, paymentTermsDays: 0, status: "APPROVED",
    },
  });

  async function makeQuotation(b2bCustomerId: string, qty: number, unitPricePoisha: number) {
    return prisma.quotation.create({
      data: {
        b2bCustomerId,
        itemsJson: [{
          variantId: variant.id, sku: variant.sku, productName: "Pilot Product",
          quantity: qty, unitPricePoisha,
        }],
        totalPoisha: qty * unitPricePoisha,
        status: "ACCEPTED",
        validUntil: new Date(Date.now() + 7 * DAY_MS),
      },
    });
  }
  async function convert(b2bCustomerId: string, qty: number, unitPricePoisha: number) {
    const quotation = await makeQuotation(b2bCustomerId, qty, unitPricePoisha);
    const result = await convertQuotation(quotation.id, { id: admin.id, permissions: [] });
    if (!result.ok) throw new Error(`conversion failed: ${result.code} ${result.message}`);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: result.orderId } });
    return { quotation, result, order };
  }
  const storedOldest = async (id: string) => {
    const row = await prisma.b2bCustomer.findUniqueOrThrow({ where: { id } });
    return row.oldestDueDate ? row.oldestDueDate.toISOString().slice(0, 10) : null;
  };

  // --- Terms=0 conversion: due today, oldestDueDate set, not overdue
  const a = await convert(b2b.id, 2, 90_000);
  check("A result b2bDueDate == today (terms 0)", a.result.b2bDueDate, todayIso);
  check("A order b2bDueDate == today",
    a.order.b2bDueDate?.toISOString().slice(0, 10), todayIso);
  check("oldestDueDate == today after A", await storedOldest(b2b.id), todayIso);
  const creditToday = checkCredit(
    { ...zeroOwing, outstandingPoisha: a.order.totalPoisha, oldestDueDate: todayIso },
    1000, todayIso);
  check("not overdue on the due day", creditToday.overdue, false);
  const creditTomorrow = checkCredit(
    { ...zeroOwing, outstandingPoisha: a.order.totalPoisha, oldestDueDate: todayIso },
    1000, tomorrowIso);
  check("overdue the next day (simulated)", creditTomorrow.overdue, true);
  check("next-day check blocks credit", creditTomorrow.allowed, false);

  // --- Next-day state: backdate A's due date (what tomorrow sees)
  // and stale the stored oldestDueDate to null. Conversion B must be
  // refused CREDIT_OVERDUE and the stored date self-healed.
  await prisma.order.update({
    where: { id: a.order.id },
    data: { b2bDueDate: new Date(`${yesterdayIso}T00:00:00.000Z`) },
  });
  await prisma.b2bCustomer.update({ where: { id: b2b.id }, data: { oldestDueDate: null } });
  const quotationB = await makeQuotation(b2b.id, 1, 50_000);
  const refused = await convertQuotation(quotationB.id, { id: admin.id, permissions: [] });
  check("overdue conversion refused", refused.ok ? "ok" : refused.code, "CREDIT_OVERDUE");
  check("refusal is 409", refused.ok ? 200 : refused.httpStatus, 409);
  check("stored oldestDueDate self-healed to yesterday",
    await storedOldest(b2b.id), yesterdayIso);
  check("quotation B stays ACCEPTED after refusal",
    (await prisma.quotation.findUniqueOrThrow({ where: { id: quotationB.id } })).status,
    "ACCEPTED");
  check("no extra order created by refusal",
    await prisma.order.count({ where: { customerPhone: PHONE, source: "b2b" } }), 1);

  // --- Partial payment leaving the oldest order unpaid keeps the date
  const partial = await recordB2bDuePayment(
    { b2bCustomerId: b2b.id, amountPoisha: 10_000, method: "BKASH", reason: "pilot partial" },
    { id: admin.id },
  );
  if (!partial.ok) throw new Error(`partial failed: ${partial.code} ${partial.message}`);
  check("oldestDueDate kept after partial payment",
    await storedOldest(b2b.id), yesterdayIso);
  check("outstanding after partial",
    await b2bOutstandingPoisha(PHONE), a.order.totalPoisha - 10_000);
  const refusedAgain = await convertQuotation(quotationB.id, { id: admin.id, permissions: [] });
  check("still CREDIT_OVERDUE after partial payment",
    refusedAgain.ok ? "ok" : refusedAgain.code, "CREDIT_OVERDUE");

  // --- Pay in full: cleared, not overdue, B converts due today
  const settle = await recordB2bDuePayment(
    {
      b2bCustomerId: b2b.id,
      amountPoisha: a.order.totalPoisha - 10_000,
      method: "COD", reason: "pilot settle A",
    },
    { id: admin.id },
  );
  if (!settle.ok) throw new Error(`settle failed: ${settle.code} ${settle.message}`);
  check("oldestDueDate cleared at zero", await storedOldest(b2b.id), null);
  check("outstanding zero after settle", await b2bOutstandingPoisha(PHONE), 0);
  const bResult = await convertQuotation(quotationB.id, { id: admin.id, permissions: [] });
  if (!bResult.ok) throw new Error(`B conversion failed: ${bResult.code} ${bResult.message}`);
  const orderB = await prisma.order.findUniqueOrThrow({ where: { id: bResult.orderId } });
  check("B converts after clearing, due today", bResult.b2bDueDate, todayIso);
  check("oldestDueDate == B due date", await storedOldest(b2b.id), todayIso);

  // --- Terms edited to 30: C due today+30, oldest stays B's; paying
  // B exactly (oldest-due-first) moves oldest to C's date.
  await prisma.b2bCustomer.update({
    where: { id: b2b.id }, data: { paymentTermsDays: 30 },
  });
  const c = await convert(b2b.id, 1, 40_000);
  check("C due date == today+30 (new terms)", c.result.b2bDueDate, addDaysIso(todayIso, 30));
  check("B due date unchanged by terms edit",
    (await prisma.order.findUniqueOrThrow({ where: { id: orderB.id } }))
      .b2bDueDate?.toISOString().slice(0, 10),
    todayIso);
  check("oldestDueDate still B's date", await storedOldest(b2b.id), todayIso);
  const payB = await recordB2bDuePayment(
    { b2bCustomerId: b2b.id, amountPoisha: orderB.totalPoisha, method: "NAGAD", reason: "pilot pay B" },
    { id: admin.id },
  );
  if (!payB.ok) throw new Error(`payB failed: ${payB.code} ${payB.message}`);
  check("allocation hit oldest-due order B first",
    payB.allocations[0]?.orderId, orderB.id);
  check("oldestDueDate moved to C's date",
    await storedOldest(b2b.id), addDaysIso(todayIso, 30));

  // --- Aging: second customer, crafted due dates across all buckets
  const b2b2 = await prisma.b2bCustomer.create({
    data: {
      companyName: "Aging Traders", contactName: "Pilot Buyer Two", phone: PHONE2,
      creditLimitPoisha: CREDIT_LIMIT, paymentTermsDays: 30, status: "APPROVED",
    },
  });
  // Convert all six first (due today+30, nothing overdue), THEN
  // backdate the due dates into the buckets — backdating mid-loop
  // would (correctly) make the next conversion CREDIT_OVERDUE.
  const agingOrders: { orderId: string; total: number; due: string | null }[] = [];
  for (const [unitPrice, due] of [
    [11_000, addDaysIso(todayIso, 5)],   // current
    [12_000, addDaysIso(todayIso, -10)], // 1-30
    [13_000, addDaysIso(todayIso, -45)], // 31-60
    [14_000, addDaysIso(todayIso, -75)], // 61-90
    [15_000, addDaysIso(todayIso, -120)], // 90+
    [16_000, null],                      // undated legacy -> current
  ] as const) {
    const { order } = await convert(b2b2.id, 1, unitPrice);
    agingOrders.push({ orderId: order.id, total: order.totalPoisha, due });
  }
  for (const o of agingOrders) {
    await prisma.order.update({
      where: { id: o.orderId },
      data: { b2bDueDate: o.due ? new Date(`${o.due}T00:00:00.000Z`) : null },
    });
  }
  // Partial payment lands on the oldest-due (120d) order first.
  const agingPartial = await recordB2bDuePayment(
    { b2bCustomerId: b2b2.id, amountPoisha: 5_000, method: "BKASH", reason: "pilot aging partial" },
    { id: admin.id },
  );
  if (!agingPartial.ok) throw new Error(`aging partial failed: ${agingPartial.code}`);
  check("aging partial allocated to 90+ order",
    agingPartial.allocations[0]?.orderId, agingOrders[4].orderId);
  check("oldestDueDate recomputed to 120d-ago date",
    await storedOldest(b2b2.id), addDaysIso(todayIso, -120));

  const aging = await b2bAgingByPhone([PHONE, PHONE2], todayIso);
  const aging2 = aging.get(PHONE2);
  if (!aging2) throw new Error("aging missing for customer 2");
  check("aging current = future-due + undated legacy",
    aging2.buckets.currentPoisha, agingOrders[0].total + agingOrders[5].total);
  check("aging 1-30 bucket", aging2.buckets.days1To30Poisha, agingOrders[1].total);
  check("aging 31-60 bucket", aging2.buckets.days31To60Poisha, agingOrders[2].total);
  check("aging 61-90 bucket", aging2.buckets.days61To90Poisha, agingOrders[3].total);
  check("aging 90+ bucket net of partial payment",
    aging2.buckets.days90PlusPoisha, agingOrders[4].total - 5_000);
  check("aging total == order-derived outstanding",
    aging2.buckets.totalPoisha, await b2bOutstandingPoisha(PHONE2));
  check("aging oldestDueDate", aging2.oldestDueDate, addDaysIso(todayIso, -120));
  const aging1 = aging.get(PHONE);
  if (!aging1) throw new Error("aging missing for customer 1");
  check("customer 1 aging all current (C not yet due)",
    aging1.buckets.currentPoisha, c.order.totalPoisha);
  check("customer 1 aging total", aging1.buckets.totalPoisha, c.order.totalPoisha);

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
