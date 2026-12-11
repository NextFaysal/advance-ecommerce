/**
 * W8 pilot — B2B hardening (audit Medium #10/#12, Low list).
 * B2B full-ready programme, 2026-12-11.
 *
 * Real-DB pilot for the convert-expiry guard + pure checks for the
 * flag/trading/rate-limit decisions the portal guard wires. REFUSES
 * to run unless DATABASE_URL's database name is exactly
 * `b2b_w8_pilot`. Never point it at production/bice or dev DB.
 *
 *   sudo pg_ctlcluster 16 main start
 *   sudo -u postgres dropdb --if-exists b2b_w8_pilot
 *   sudo -u postgres createdb b2b_w8_pilot
 *   cd ~/workspace/advance-ecommerce
 *   set -a; . apps/web/.env.local; set +a
 *   SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\?|$)#\1b2b_w8_pilot\2#')
 *   (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *      PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *      npx --yes prisma@5.22.0 migrate deploy)
 *   cd apps/web
 *   env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *     ./node_modules/.bin/tsx scripts/b2b-hardening-pilot.ts
 *
 * Asserted: flag-mismatch matrix; trading refusal for
 * portal-without-admin and for PENDING/SUSPENDED/REJECTED buyers
 * (APPROVED + both flags passes); submission rate limit allows
 * B2B_SUBMIT_RATE_MAX then refuses with retryAfter; ACCEPTED
 * quotation past validUntil+7 refused QUOTATION_EXPIRED by
 * convertQuotation itself (the admin-convert path — W5 only checked
 * the portal), status left ACCEPTED, no order created; boundary day
 * (validUntil+7 == today) is NOT expiry-refused; credit refusal
 * message carries ৳ taka, not raw poisha; Manager b2b.view grant
 * migration landed (RolePermission row) when roles are seeded.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  B2B_SUBMIT_RATE_MAX,
  B2B_SUBMIT_RATE_WINDOW_MS,
  b2bFlagMismatch,
  b2bTradingRefusal,
} from "../src/b2b/flags";
import { b2bAcceptedExpired, b2bAcceptedExpiresAt } from "../src/b2b/service";
import { checkRateLimit } from "../src/lib/rate-limit";
import { convertQuotation } from "../src/orders/convert";

const dbName = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "");
  } catch {
    return "";
  }
})();
if (dbName !== "b2b_w8_pilot") {
  console.error(`REFUSING to run: DATABASE_URL database is "${dbName}", not "b2b_w8_pilot".`);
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
const dateAt = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

async function main() {
  // --- Medium #10: flag mismatch matrix
  check("both on = no mismatch", b2bFlagMismatch(true, true), null);
  check("both off = no mismatch", b2bFlagMismatch(false, false), null);
  check("portal only", b2bFlagMismatch(false, true), "portal-without-admin");
  check("admin only", b2bFlagMismatch(true, false), "admin-without-portal");

  // --- Medium #10/#12: trading refusal (guard decision)
  check("approved + admin on passes",
    b2bTradingRefusal({ adminOn: true, approvalStatus: "APPROVED" }), null);
  check("portal-without-admin refused",
    b2bTradingRefusal({ adminOn: false, approvalStatus: "APPROVED" })?.code,
    "B2B_TRADING_UNAVAILABLE");
  for (const status of ["PENDING", "SUSPENDED", "REJECTED"]) {
    const refusal = b2bTradingRefusal({ adminOn: true, approvalStatus: status });
    check(`${status} refused`, refusal?.code, "B2B_ACCOUNT_NOT_APPROVED");
    check(`${status} message bilingual`, refusal?.message.includes(" / "), true);
  }

  // --- Medium #12: submission rate limit (memory backend, no Redis)
  const key = `b2b-submit:pilot-${Date.now()}`;
  let allowed = 0;
  for (let i = 0; i < B2B_SUBMIT_RATE_MAX; i += 1) {
    const rate = await checkRateLimit(key, B2B_SUBMIT_RATE_MAX, B2B_SUBMIT_RATE_WINDOW_MS);
    if (rate.allowed) allowed += 1;
  }
  check("rate limit allows max", allowed, B2B_SUBMIT_RATE_MAX);
  const over = await checkRateLimit(key, B2B_SUBMIT_RATE_MAX, B2B_SUBMIT_RATE_WINDOW_MS);
  check("rate limit refuses max+1", over.allowed, false);
  check("rate limit retryAfter positive", over.retryAfterSeconds > 0, true);

  // --- Expiry arithmetic (shared helper)
  check("expiry = validUntil + 7d", b2bAcceptedExpiresAt("2026-12-20", "2026-12-11T00:00:00Z"), "2026-12-27");
  check("expiry day itself not expired", b2bAcceptedExpired("2026-12-20", "2026-12-11T00:00:00Z", "2026-12-27"), false);
  check("day after expiry expired", b2bAcceptedExpired("2026-12-20", "2026-12-11T00:00:00Z", "2026-12-28"), true);

  // --- DB: expired ACCEPTED refused by convertQuotation (admin path)
  const category = await prisma.category.create({
    data: { slug: "w8-pilot-category", nameBn: "পাইলট", nameEn: "Pilot" },
  });
  const product = await prisma.product.create({
    data: {
      slug: "w8-pilot-product", titleBn: "পাইলট পণ্য", titleEn: "Pilot Product",
      descriptionBn: "পাইলট", descriptionEn: "Pilot", categoryId: category.id,
      status: "ACTIVE", tags: [], weightGrams: 500,
      variants: {
        create: { attributes: {}, sku: "W8-PILOT-1", pricePoisha: 100_000, stock: 500, isActive: true },
      },
    },
    include: { variants: true },
  });
  const variant = product.variants[0];
  const phone = "+8801712345679";
  await prisma.customer.create({ data: { name: "W8 Buyer", phone } });
  const b2b = await prisma.b2bCustomer.create({
    data: {
      companyName: "W8 Traders", contactName: "W8 Buyer", phone,
      creditLimitPoisha: 10_000_000, paymentTermsDays: 30, status: "APPROVED",
    },
  });
  async function makeAccepted(validUntilIso: string, unitPricePoisha = 90_000) {
    return prisma.quotation.create({
      data: {
        b2bCustomerId: b2b.id,
        itemsJson: [{
          variantId: variant.id, sku: variant.sku, productName: "Pilot Product",
          quantity: 1, unitPricePoisha,
        }],
        totalPoisha: unitPricePoisha,
        status: "ACCEPTED",
        validUntil: dateAt(validUntilIso),
      },
    });
  }
  const address = {
    division: "Dhaka", district: "Dhaka", upazila: "Mirpur",
    addressLine: "House 1, Road 2, Mirpur",
  };
  const actor = { id: "w8-pilot-staff", permissions: ["b2b.manage"] };

  const expired = await makeAccepted(addDaysIso(todayIso, -8)); // grace ended yesterday
  const expiredResult = await convertQuotation(expired.id, actor, { address });
  check("expired ACCEPTED convert refused", expiredResult.ok ? "ok" : expiredResult.code, "QUOTATION_EXPIRED");
  check("expired refusal is 409", expiredResult.ok ? 200 : expiredResult.httpStatus, 409);
  const expiredRow = await prisma.quotation.findUniqueOrThrow({ where: { id: expired.id } });
  check("expired quotation stays ACCEPTED", expiredRow.status, "ACCEPTED");
  check("expired quotation has no order", expiredRow.convertedOrderId, null);

  const boundary = await makeAccepted(addDaysIso(todayIso, -7)); // expiry == today
  const boundaryResult = await convertQuotation(boundary.id, actor, { address });
  check("boundary day not expiry-refused",
    boundaryResult.ok ? "ok" : boundaryResult.code === "QUOTATION_EXPIRED" ? "expired" : boundaryResult.code,
    "ok");

  // --- Taka, not raw poisha, in the admin-side credit refusal
  await prisma.b2bCustomer.update({
    where: { id: b2b.id }, data: { creditLimitPoisha: 1_000 },
  });
  const overLimit = await makeAccepted(addDaysIso(todayIso, 7), 500_000);
  const overResult = await convertQuotation(overLimit.id, actor, { address });
  check("over-limit refused", overResult.ok ? "ok" : overResult.code, "CREDIT_LIMIT_EXCEEDED");
  check("refusal uses taka sign", !overResult.ok && overResult.message.includes("৳"), true);
  check("refusal has no raw poisha",
    !overResult.ok && !/poisha|পয়সা/.test(overResult.message), true);

  // --- Manager grant migration (only meaningful when roles seeded;
  // migrate deploy on an empty DB has no Role rows — report honestly)
  const managerRole = await prisma.role.findFirst({ where: { name: "Manager" } });
  if (managerRole) {
    const grant = await prisma.rolePermission.findFirst({
      where: { roleId: managerRole.id, permission: { key: "b2b.view" } },
    });
    check("Manager holds b2b.view (migration/seed)", grant !== null, true);
    const manage = await prisma.rolePermission.findFirst({
      where: { roleId: managerRole.id, permission: { key: "b2b.manage" } },
    });
    check("Manager does NOT hold b2b.manage", manage, null);
  } else {
    console.log("SKIP  Manager grant check: no Role rows in scratch DB (migrate-only).");
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
