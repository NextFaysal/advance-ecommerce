/**
 * W2 pilot — B2B due settlement + honest (order-derived) balances.
 * B2B full-ready programme, 2026-12-11 (audit §3 Critical #2,
 * Medium #9).
 *
 * Real-DB, real-domain-function pilot. It REFUSES to run unless
 * DATABASE_URL's database name is exactly `b2b_w2_pilot`. Never
 * point it at production/bice or the dev `advance_ecommerce` DB.
 *
 *   sudo pg_ctlcluster 16 main start
 *   sudo -u postgres dropdb --if-exists b2b_w2_pilot
 *   sudo -u postgres createdb b2b_w2_pilot
 *   cd ~/workspace/advance-ecommerce
 *   set -a; . apps/web/.env.local; set +a
 *   SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\?|$)#\1b2b_w2_pilot\2#')
 *   (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *      PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *      npx --yes prisma@5.22.0 migrate deploy)
 *   cd apps/web
 *   env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *     ./node_modules/.bin/tsx scripts/b2b-due-settlement-pilot.ts
 *
 * Journey asserted (amounts read back from the DB, shipping included):
 *   convert quotation A -> outstanding == order A total (derived),
 *   stored duePoisha cache reconciled to the same figure;
 *   convert B -> outstanding == A + B;
 *   overpayment -> rejected, balance unchanged;
 *   partial payment (A total + 10000) -> oldest-first allocation
 *   (A fully, B partially), A PAID / B PARTIAL, balance drops;
 *   idempotent replay (same key+amount) -> no double count;
 *   same key, different amount -> 409 conflict;
 *   full payment of the remainder -> outstanding 0, B PAID,
 *   available == credit limit, portal credit-used 0;
 *   convert C, then CANCEL it -> outstanding 0 (no phantom due,
 *   even though the stored cache still holds C's total);
 *   convert D, then RETURN it -> outstanding 0;
 *   convert E, pay in full, partial money-moved refund -> due
 *   re-opens by the refunded amount; order REFUNDED -> 0.
 * Cancel/return/refund status writes are direct row updates (the
 * state those funnels leave behind); the assertion is that the
 * order-derived balance — the only display source — follows.
 */
import { prisma } from "@advance-ecommerce/db";
import { convertQuotation } from "../src/orders/convert";
import {
  b2bOutstandingPoisha,
  recordB2bDuePayment,
} from "../src/b2b/balances";
import { buildB2bPortalDashboard, getB2bProfileByPhone } from "../src/b2b/portal";

const dbName = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "");
  } catch {
    return "";
  }
})();
if (dbName !== "b2b_w2_pilot") {
  console.error(`REFUSING to run: DATABASE_URL database is "${dbName}", not "b2b_w2_pilot".`);
  process.exit(2);
}

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: actual=${String(actual)} expected=${String(expected)}`);
}

const PHONE = "+8801712345678";
const CREDIT_LIMIT = 10_000_000;

async function main() {
  const admin = await prisma.user.create({
    data: { email: "w2-pilot-admin@example.invalid", name: "W2 Pilot Admin", passwordHash: "pilot-not-a-real-hash" },
  });
  const category = await prisma.category.create({
    data: { slug: "w2-pilot-category", nameBn: "পাইলট", nameEn: "Pilot" },
  });
  const product = await prisma.product.create({
    data: {
      slug: "w2-pilot-product",
      titleBn: "পাইলট পণ্য",
      titleEn: "Pilot Product",
      descriptionBn: "পাইলট",
      descriptionEn: "Pilot",
      categoryId: category.id,
      status: "ACTIVE",
      tags: [],
      weightGrams: 500,
      variants: {
        create: { attributes: {}, sku: "W2-PILOT-1", pricePoisha: 100_000, stock: 100, isActive: true },
      },
    },
    include: { variants: true },
  });
  const variant = product.variants[0];
  const customer = await prisma.customer.create({
    data: { name: "Pilot Buyer", phone: PHONE },
  });
  await prisma.address.create({
    data: {
      customerId: customer.id, division: "Dhaka", district: "Dhaka",
      upazila: "Mirpur", addressLine: "House 1, Road 2, Mirpur", isDefault: true,
    },
  });
  const b2b = await prisma.b2bCustomer.create({
    data: {
      companyName: "Pilot Traders", contactName: "Pilot Buyer", phone: PHONE,
      creditLimitPoisha: CREDIT_LIMIT, status: "APPROVED",
      // Legacy ratchet garbage: display must ignore this entirely.
      duePoisha: 999_999,
    },
  });
  check("legacy stored duePoisha ignored before any order", await b2bOutstandingPoisha(PHONE), 0);

  async function convert(label: string, qty: number, unitPricePoisha: number) {
    const quotation = await prisma.quotation.create({
      data: {
        b2bCustomerId: b2b.id,
        itemsJson: [{
          variantId: variant.id, sku: variant.sku, productName: "Pilot Product",
          quantity: qty, unitPricePoisha,
        }],
        totalPoisha: qty * unitPricePoisha,
        status: "ACCEPTED",
        validUntil: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      },
    });
    const result = await convertQuotation(quotation.id, { id: admin.id, permissions: [] });
    if (!result.ok) throw new Error(`${label} conversion failed: ${result.code} ${result.message}`);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: result.orderId } });
    console.log(`  ${label}: order ${order.orderNo} total=${order.totalPoisha} (lines ${qty * unitPricePoisha} + shipping ${order.shippingPoisha})`);
    return order;
  }

  const storedDue = async () =>
    (await prisma.b2bCustomer.findUniqueOrThrow({ where: { id: b2b.id } })).duePoisha;

  // --- Conversion A: due appears, cache reconciled (legacy 999999 gone)
  const orderA = await convert("A", 2, 90_000);
  check("outstanding after A == A total", await b2bOutstandingPoisha(PHONE), orderA.totalPoisha);
  check("stored duePoisha reconciled to derived", await storedDue(), orderA.totalPoisha);

  // --- Conversion B
  const orderB = await convert("B", 1, 50_000);
  const totalAB = orderA.totalPoisha + orderB.totalPoisha;
  check("outstanding after B == A+B", await b2bOutstandingPoisha(PHONE), totalAB);

  // --- Overpayment rejected, nothing moves
  const over = await recordB2bDuePayment(
    { b2bCustomerId: b2b.id, amountPoisha: totalAB + 1, method: "BKASH", reason: "pilot overpayment probe" },
    { id: admin.id },
  );
  check("overpayment rejected", over.ok ? "ok" : over.code, "OVERPAYMENT");
  check("balance unchanged after overpayment attempt", await b2bOutstandingPoisha(PHONE), totalAB);

  // --- Partial payment, oldest first: clears A, dents B
  const partialAmount = orderA.totalPoisha + 10_000;
  const partial = await recordB2bDuePayment(
    {
      b2bCustomerId: b2b.id, amountPoisha: partialAmount, method: "BKASH",
      reason: "pilot partial settlement", reference: "W2PILOTTRX1",
      idempotencyKey: "w2-pilot-partial-1",
    },
    { id: admin.id },
  );
  if (!partial.ok) throw new Error(`partial payment failed: ${partial.code} ${partial.message}`);
  check("partial allocations count", partial.allocations.length, 2);
  check("oldest order allocated first, in full", partial.allocations[0].amountPoisha, orderA.totalPoisha);
  check("second order allocated the remainder", partial.allocations[1].amountPoisha, 10_000);
  check("outstanding after partial", await b2bOutstandingPoisha(PHONE), totalAB - partialAmount);
  check("order A paymentStatus PAID", (await prisma.order.findUniqueOrThrow({ where: { id: orderA.id } })).paymentStatus, "PAID");
  check("order B paymentStatus PARTIAL", (await prisma.order.findUniqueOrThrow({ where: { id: orderB.id } })).paymentStatus, "PARTIAL");
  check("stored cache reconciled after partial", await storedDue(), totalAB - partialAmount);

  // --- Idempotent replay + conflict
  const paymentsBefore = await prisma.payment.count();
  const replay = await recordB2bDuePayment(
    {
      b2bCustomerId: b2b.id, amountPoisha: partialAmount, method: "BKASH",
      reason: "pilot partial settlement (retry)", reference: "W2PILOTTRX1",
      idempotencyKey: "w2-pilot-partial-1",
    },
    { id: admin.id },
  );
  check("replay flagged", replay.ok ? replay.replayed : "failed", true);
  check("replay created no new Payment rows", await prisma.payment.count(), paymentsBefore);
  check("balance unchanged after replay", await b2bOutstandingPoisha(PHONE), totalAB - partialAmount);
  const conflict = await recordB2bDuePayment(
    {
      b2bCustomerId: b2b.id, amountPoisha: partialAmount - 1, method: "BKASH",
      reason: "pilot conflict probe", idempotencyKey: "w2-pilot-partial-1",
    },
    { id: admin.id },
  );
  check("same key different amount conflicts", conflict.ok ? "ok" : conflict.code, "IDEMPOTENCY_CONFLICT");

  // --- Full payment of the remainder -> zero everywhere
  const remainder = totalAB - partialAmount;
  const full = await recordB2bDuePayment(
    { b2bCustomerId: b2b.id, amountPoisha: remainder, method: "COD", reason: "pilot full settlement" },
    { id: admin.id },
  );
  if (!full.ok) throw new Error(`full payment failed: ${full.code} ${full.message}`);
  check("outstanding after full payment", await b2bOutstandingPoisha(PHONE), 0);
  check("available credit restored to limit", full.availableCreditPoisha, CREDIT_LIMIT);
  check("order B paymentStatus PAID", (await prisma.order.findUniqueOrThrow({ where: { id: orderB.id } })).paymentStatus, "PAID");
  check("stored cache zero after full payment", await storedDue(), 0);

  const profile = await getB2bProfileByPhone(PHONE);
  if (!profile) throw new Error("portal profile not found");
  const dashboard = await buildB2bPortalDashboard(
    {
      id: customer.id, name: customer.name, phone: PHONE, phoneMasked: PHONE,
      email: null, hasPassword: false, createdAt: customer.createdAt.toISOString(),
    },
    profile,
  );
  check("portal credit-used is derived zero", dashboard.company.creditUsedPoisha, 0);
  check("portal available credit is the limit", dashboard.company.availableCreditPoisha, CREDIT_LIMIT);

  // --- Nothing-due payment rejected
  const nothing = await recordB2bDuePayment(
    { b2bCustomerId: b2b.id, amountPoisha: 100, method: "COD", reason: "pilot nothing-due probe" },
    { id: admin.id },
  );
  check("payment with nothing due rejected", nothing.ok ? "ok" : nothing.code, "NOTHING_DUE");

  // --- Cancelled order leaves no phantom due
  const orderC = await convert("C", 1, 40_000);
  check("outstanding after C", await b2bOutstandingPoisha(PHONE), orderC.totalPoisha);
  await prisma.order.update({ where: { id: orderC.id }, data: { status: "CANCELLED" } });
  check("cancelled order: no phantom due (derived)", await b2bOutstandingPoisha(PHONE), 0);
  console.log(`  (stored cache still holds ${await storedDue()} — display ignores it; next conversion/payment re-reconciles)`);

  // --- Returned order leaves no phantom due
  const orderD = await convert("D", 1, 30_000);
  check("outstanding after D (cache re-reconciled at conversion)", await b2bOutstandingPoisha(PHONE), orderD.totalPoisha);
  check("stored cache == D total only", await storedDue(), orderD.totalPoisha);
  await prisma.order.update({ where: { id: orderD.id }, data: { status: "RETURNED" } });
  check("returned order: no phantom due", await b2bOutstandingPoisha(PHONE), 0);

  // --- Refund: partial money-moved refund re-opens due; REFUNDED clears
  const orderE = await convert("E", 1, 20_000);
  const payE = await recordB2bDuePayment(
    { b2bCustomerId: b2b.id, amountPoisha: orderE.totalPoisha, method: "NAGAD", reason: "pilot E settlement" },
    { id: admin.id },
  );
  if (!payE.ok) throw new Error(`E payment failed: ${payE.code} ${payE.message}`);
  check("outstanding after paying E", await b2bOutstandingPoisha(PHONE), 0);
  await prisma.refund.create({
    data: { orderId: orderE.id, amountPoisha: 5_000, status: "SENT", method: "NAGAD", reason: "pilot partial refund" },
  });
  await prisma.order.update({ where: { id: orderE.id }, data: { paymentStatus: "PARTIALLY_REFUNDED" } });
  check("partial refund re-opens due by refunded amount", await b2bOutstandingPoisha(PHONE), 5_000);
  await prisma.order.update({ where: { id: orderE.id }, data: { status: "REFUNDED", paymentStatus: "REFUNDED" } });
  check("refunded order: no phantom due", await b2bOutstandingPoisha(PHONE), 0);

  // --- Audit rows exist for the settlements
  const audits = await prisma.auditLog.count({
    where: { action: "b2b.due_payment_record", entityId: b2b.id },
  });
  check("audit rows for recorded payments (>=3)", audits >= 3, true);

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
