/**
 * W3 pilot — staff quotation management (RFQ review -> re-price ->
 * send), real DB, real domain functions.
 * B2B full-ready programme, 2026-12-11 (audit §3 High #4 + #7).
 *
 * REFUSES to run unless DATABASE_URL's database name is exactly
 * `b2b_w3_pilot`. Never point it at production/bice or the dev
 * `advance_ecommerce` DB.
 *
 *   sudo pg_ctlcluster 16 main start
 *   sudo -u postgres dropdb --if-exists b2b_w3_pilot
 *   sudo -u postgres createdb b2b_w3_pilot
 *   cd ~/workspace/advance-ecommerce
 *   set -a; . apps/web/.env.local; set +a
 *   SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\?|$)#\1b2b_w3_pilot\2#')
 *   (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *      PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *      npx --yes prisma@5.22.0 migrate deploy)
 *   cd apps/web
 *   env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *     ./node_modules/.bin/tsx scripts/b2b-quotation-pilot.ts
 *
 * Journey asserted (state read back from the DB):
 *   buyer RFQ lands DRAFT with a PAST placeholder validUntil and a
 *   0-price line -> send refused (zero price) -> re-price ->
 *   send with validityDays=7 -> SENT, validUntil = today+7;
 *   staff PATCH-equivalent to ACCEPTED refused, to CONVERTED
 *   refused; re-price while SENT refused; recall -> re-price ->
 *   send again; extend validity while SENT; create staff quotation
 *   (zero-price line refused, unknown variant refused, PENDING
 *   customer refused, valid create audited); decline an RFQ;
 *   variant search finds the seeded SKU; audit rows exist for
 *   create/send/recall/reprice/extend/reject.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  createStaffQuotation,
  extendQuotationValidity,
  repriceQuotation,
  searchQuotationVariants,
  transitionStaffQuotation,
} from "../app/api/v1/admin/b2b/quotations/quotation-admin";
import { validityDateFrom } from "../app/api/v1/admin/b2b/quotations/quotation-rules";

const dbName = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "");
  } catch {
    return "";
  }
})();
if (dbName !== "b2b_w3_pilot") {
  console.error(`REFUSING to run: DATABASE_URL database is "${dbName}", not "b2b_w3_pilot".`);
  process.exit(2);
}

let failures = 0;
let checks = 0;
function check(label: string, actual: unknown, expected: unknown) {
  checks += 1;
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: actual=${String(actual)} expected=${String(expected)}`);
}

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  const admin = await prisma.user.create({
    data: {
      email: "w3-pilot-admin@example.invalid",
      name: "W3 Pilot Admin",
      passwordHash: "pilot-not-a-real-hash",
    },
  });
  const category = await prisma.category.create({
    data: { slug: "w3-pilot-category", nameBn: "পাইলট", nameEn: "Pilot" },
  });
  const product = await prisma.product.create({
    data: {
      slug: "w3-pilot-product",
      titleBn: "পাইলট পণ্য",
      titleEn: "Pilot Product",
      descriptionBn: "পাইলট",
      descriptionEn: "Pilot",
      categoryId: category.id,
      status: "ACTIVE",
      tags: [],
      weightGrams: 500,
      variants: {
        create: [
          { attributes: {}, sku: "W3-PILOT-1", pricePoisha: 100_000, stock: 100, isActive: true },
          { attributes: {}, sku: "W3-PILOT-2", pricePoisha: 50_000, stock: 50, isActive: true },
        ],
      },
    },
    include: { variants: true },
  });
  const [variant1, variant2] = product.variants;
  const approved = await prisma.b2bCustomer.create({
    data: {
      companyName: "Pilot Traders",
      contactName: "Pilot Buyer",
      phone: "+8801712345678",
      creditLimitPoisha: 10_000_000,
      status: "APPROVED",
      duePoisha: 0,
    },
  });
  const pending = await prisma.b2bCustomer.create({
    data: {
      companyName: "Pending Traders",
      contactName: "Pending Buyer",
      phone: "+8801812345678",
      creditLimitPoisha: 0,
      status: "PENDING",
      duePoisha: 0,
    },
  });

  // Buyer RFQ as requests.ts leaves it: DRAFT, placeholder validity
  // already past, one line snapshotted at a 0 group price.
  const rfq = await prisma.quotation.create({
    data: {
      b2bCustomerId: approved.id,
      itemsJson: [
        {
          variantId: variant1.id,
          sku: variant1.sku,
          productName: "পাইলট পণ্য",
          quantity: 10,
          unitPricePoisha: 0,
        },
      ],
      totalPoisha: 0,
      status: "DRAFT",
      validUntil: new Date("2020-01-01T00:00:00.000Z"),
    },
  });

  const sendZero = await transitionStaffQuotation(admin.id, rfq.id, "SENT", 7);
  check("send zero-price RFQ refused", sendZero.ok, false);
  check("send zero-price code", !sendZero.ok && sendZero.code, "INVALID_LINES");

  const repriceZero = await repriceQuotation(admin.id, rfq.id, [
    { variantId: variant1.id, quantity: 10, unitPricePoisha: 0 },
  ]);
  check("re-price to zero refused", repriceZero.ok, false);

  const repriced = await repriceQuotation(admin.id, rfq.id, [
    { variantId: variant1.id, quantity: 10, unitPricePoisha: 90_000 },
    { variantId: variant2.id, quantity: 4, unitPricePoisha: 45_000 },
  ]);
  check("re-price RFQ ok", repriced.ok, true);
  check(
    "re-priced total poisha",
    repriced.ok && repriced.quotation.totalPoisha,
    10 * 90_000 + 4 * 45_000,
  );
  check(
    "sku snapshotted server-side",
    repriced.ok && repriced.quotation.lines[0].sku,
    "W3-PILOT-1",
  );

  const sent = await transitionStaffQuotation(admin.id, rfq.id, "SENT", 7);
  check("send RFQ ok", sent.ok, true);
  check("status SENT", sent.ok && sent.quotation.status, "SENT");
  check(
    "validity reset to today+7 (not past placeholder)",
    sent.ok && sent.quotation.validUntil,
    validityDateFrom(today, 7),
  );

  const acceptBypass = await transitionStaffQuotation(admin.id, rfq.id, "ACCEPTED");
  check("staff ACCEPTED refused", acceptBypass.ok, false);
  check("staff ACCEPTED status 422", !acceptBypass.ok && acceptBypass.status, 422);
  const convertBypass = await transitionStaffQuotation(admin.id, rfq.id, "CONVERTED");
  check("staff CONVERTED refused", convertBypass.ok, false);
  check("staff CONVERTED status 422", !convertBypass.ok && convertBypass.status, 422);
  const stillSent = await prisma.quotation.findUnique({ where: { id: rfq.id } });
  check("row still SENT after bypass attempts", stillSent?.status, "SENT");
  check("no invented convertedOrderId", stillSent?.convertedOrderId, null);

  const repriceSent = await repriceQuotation(admin.id, rfq.id, [
    { variantId: variant1.id, quantity: 10, unitPricePoisha: 80_000 },
  ]);
  check("re-price while SENT refused", repriceSent.ok, false);

  const extended = await extendQuotationValidity(
    admin.id,
    rfq.id,
    validityDateFrom(today, 30) ?? "",
  );
  check("extend SENT validity ok", extended.ok, true);
  check(
    "extended validUntil",
    extended.ok && extended.quotation.validUntil,
    validityDateFrom(today, 30),
  );
  const extendPast = await extendQuotationValidity(admin.id, rfq.id, "2020-01-01");
  check("extend to past refused", extendPast.ok, false);

  const recalled = await transitionStaffQuotation(admin.id, rfq.id, "DRAFT");
  check("recall SENT -> DRAFT ok", recalled.ok, true);
  const repriced2 = await repriceQuotation(admin.id, rfq.id, [
    { variantId: variant1.id, quantity: 10, unitPricePoisha: 85_000 },
  ]);
  check("re-price after recall ok", repriced2.ok, true);
  const resent = await transitionStaffQuotation(admin.id, rfq.id, "SENT");
  check("re-send ok (default validity)", resent.ok, true);
  check(
    "re-send validity today+7 default",
    resent.ok && resent.quotation.validUntil,
    validityDateFrom(today, 7),
  );

  // Staff create paths.
  const createZero = await createStaffQuotation(admin.id, {
    b2bCustomerId: approved.id,
    lines: [{ variantId: variant1.id, quantity: 1, unitPricePoisha: 0 }],
  });
  check("create zero-price line refused", createZero.ok, false);
  const createUnknownVariant = await createStaffQuotation(admin.id, {
    b2bCustomerId: approved.id,
    lines: [{ variantId: "no-such-variant", quantity: 1, unitPricePoisha: 1000 }],
  });
  check("create unknown variant refused", createUnknownVariant.ok, false);
  check(
    "create unknown variant code",
    !createUnknownVariant.ok && createUnknownVariant.code,
    "INVALID_LINES",
  );
  const createPending = await createStaffQuotation(admin.id, {
    b2bCustomerId: pending.id,
    lines: [{ variantId: variant1.id, quantity: 1, unitPricePoisha: 1000 }],
  });
  check("create for PENDING customer refused", createPending.ok, false);
  check(
    "create PENDING code",
    !createPending.ok && createPending.code,
    "CUSTOMER_NOT_APPROVED",
  );
  const created = await createStaffQuotation(admin.id, {
    b2bCustomerId: approved.id,
    lines: [{ variantId: variant2.id, quantity: 20, unitPricePoisha: 40_000 }],
    validityDays: 14,
  });
  check("create staff quotation ok", created.ok, true);
  check("created DRAFT", created.ok && created.quotation.status, "DRAFT");
  check(
    "created validUntil today+14",
    created.ok && created.quotation.validUntil,
    validityDateFrom(today, 14),
  );

  // Decline a second RFQ draft.
  const rfq2 = await prisma.quotation.create({
    data: {
      b2bCustomerId: approved.id,
      itemsJson: [
        {
          variantId: variant2.id,
          sku: variant2.sku,
          productName: "পাইলট পণ্য",
          quantity: 2,
          unitPricePoisha: 50_000,
        },
      ],
      totalPoisha: 100_000,
      status: "DRAFT",
      validUntil: new Date("2020-01-01T00:00:00.000Z"),
    },
  });
  const declined = await transitionStaffQuotation(admin.id, rfq2.id, "REJECTED");
  check("decline RFQ ok", declined.ok, true);
  const revive = await transitionStaffQuotation(admin.id, rfq2.id, "SENT");
  check("REJECTED is terminal", revive.ok, false);

  const found = await searchQuotationVariants("W3-PILOT-1");
  check("variant search finds SKU", found.length, 1);
  check("variant search price", found[0]?.cataloguePricePoisha, 100_000);

  const audits = await prisma.auditLog.findMany({
    where: { entityType: "Quotation", actorId: admin.id },
    select: { action: true },
  });
  const actions = new Set(audits.map((a) => a.action));
  for (const action of [
    "b2b.quotation_create",
    "b2b.quotation_send",
    "b2b.quotation_recall",
    "b2b.quotation_reprice",
    "b2b.quotation_extend_validity",
    "b2b.quotation_reject",
  ]) {
    check(`audit row ${action}`, actions.has(action), true);
  }

  console.log(`\n${checks - failures}/${checks} checks passed`);
  await prisma.$disconnect();
  if (failures > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
