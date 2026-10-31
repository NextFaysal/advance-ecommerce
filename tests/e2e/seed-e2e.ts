/**
 * E2E fixture seed — test data ONLY, for the Playwright suite.
 *
 * Prereqs: base seed has run (`pnpm db:seed` — roles, geo, sample
 * warehouse/zones) and the first Owner exists (create-first-owner.ts).
 *
 * Creates / refreshes:
 *   1. Store default locale = "en" (the specs' selectors are English;
 *      the login spec's labels only exist in the en dictionary).
 *   2. A purchasable ACTIVE product (slug from E2E_SEED_PRODUCT_SLUG,
 *      default "e2e-cotton-sharee") with an in-stock variant + ledger
 *      inventory row.
 *   3. TWO FRESH PENDING COD orders on every run — one per Playwright
 *      project (the order-status spec mutates its order
 *      PENDING -> CONFIRMED, so orders cannot be shared or reused).
 *      Ids are printed as `E2E_SEED_ORDER_ID_MOBILE=<id>` and
 *      `E2E_SEED_ORDER_ID_DESKTOP=<id>` for the runner to export.
 *   4. Per-spec staff users (E2E_ORDERS_EMAIL / E2E_SETTINGS_EMAIL,
 *      same local test password as the Owner). REQUIRED by the login
 *      rate limiter: it allows 5 attempts per 15 min per
 *      IP+identifier and counts EVERY attempt (successes included,
 *      no reset — see app/api/v1/admin/auth/login/route.ts), so one
 *      shared admin account across all specs exhausts the budget and
 *      later logins get 429 (first-run finding, Wave 4D).
 *
 * Run:  npx tsx tests/e2e/seed-e2e.ts        (DATABASE_URL in env)
 */
import { randomBytes, scryptSync } from "node:crypto";
import { prisma } from "../../packages/db/src/index";

function hashPassword(password: string): string {
  // Same scrypt format as src/lib/auth.ts / create-first-owner.ts.
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

const PRODUCT_SLUG = process.env["E2E_SEED_PRODUCT_SLUG"] ?? "e2e-cotton-sharee";
const VARIANT_SKU = "E2E-SHAREE-001";
const CUSTOMER_PHONE = "+8801700000001";
const PRICE_POISHA = 85_000;
const SHIPPING_POISHA = 6_000;

async function main(): Promise<void> {
  // 1. English storefront/admin for the specs' English selectors.
  await prisma.setting.upsert({
    where: { key: "general.locale" },
    create: { key: "general.locale", value: "en", category: "general", isPublic: true },
    update: { value: "en" },
  });

  // 2. Purchasable product.
  const category = await prisma.category.findUnique({ where: { slug: "general" } });
  if (!category) throw new Error("Category 'general' missing — run the base seed first.");
  const product = await prisma.product.upsert({
    where: { slug: PRODUCT_SLUG },
    create: {
      slug: PRODUCT_SLUG,
      titleBn: "E2E সুতি শাড়ি (TEST ONLY)",
      titleEn: "E2E Cotton Sharee (TEST ONLY)",
      descriptionBn: "E2E test product — not a real listing.",
      descriptionEn: "E2E test product — not a real listing.",
      categoryId: category.id,
      status: "ACTIVE",
      tags: ["e2e", "sharee"],
    },
    update: { status: "ACTIVE" },
  });
  const variant = await prisma.productVariant.upsert({
    where: { sku: VARIANT_SKU },
    create: {
      productId: product.id,
      attributes: { size: "Standard" },
      sku: VARIANT_SKU,
      pricePoisha: PRICE_POISHA,
      stock: 50,
      isActive: true,
    },
    update: { pricePoisha: PRICE_POISHA, stock: 50, isActive: true, deletedAt: null },
  });
  const warehouse = await prisma.warehouse.findUnique({ where: { id: "sample-main-warehouse" } });
  if (!warehouse) throw new Error("Sample warehouse missing — run the base seed first.");
  await prisma.inventoryItem.upsert({
    where: { variantId_warehouseId: { variantId: variant.id, warehouseId: warehouse.id } },
    create: { variantId: variant.id, warehouseId: warehouse.id, quantityOnHand: 50, quantityReserved: 0 },
    update: { quantityOnHand: 50 },
  });

  // 3. Per-spec staff users so each login identifier keeps its own
  // rate-limit budget (see header). Password = E2E_ADMIN_PASSWORD.
  const staffPassword = process.env["E2E_ADMIN_PASSWORD"];
  if (!staffPassword) throw new Error("E2E_ADMIN_PASSWORD not set — needed for per-spec staff users.");
  const ownerRole = await prisma.role.findUnique({ where: { name: "Owner" } });
  if (!ownerRole) throw new Error("Owner role missing — run the base seed first.");
  for (const emailKey of ["E2E_ORDERS_EMAIL", "E2E_SETTINGS_EMAIL"] as const) {
    const email = process.env[emailKey];
    if (!email) continue;
    await prisma.user.upsert({
      where: { email: email.toLowerCase() },
      create: {
        email: email.toLowerCase(),
        name: `E2E Staff (${emailKey})`,
        passwordHash: hashPassword(staffPassword),
        roleId: ownerRole.id,
        isActive: true,
      },
      update: { isActive: true, failedLoginAttempts: 0, lockedUntil: null, deletedAt: null },
    });
  }
  // Also clear any lockout the shared Owner picked up in earlier runs.
  const adminEmail = process.env["E2E_ADMIN_EMAIL"];
  if (adminEmail) {
    await prisma.user.updateMany({
      where: { email: adminEmail.toLowerCase() },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });
  }

  // 4. Fresh PENDING orders for the order-status spec (one per project).
  const customer = await prisma.customer.upsert({
    where: { phone: CUSTOMER_PHONE },
    create: { name: "E2E Customer", phone: CUSTOMER_PHONE },
    update: {},
  });
  const makeOrder = async () => {
    const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e5)}`.toUpperCase();
    return prisma.order.create({
      data: {
        orderNo: `ORD-E2E-${suffix}`,
        customerId: customer.id,
        customerName: "E2E Customer",
        customerPhone: CUSTOMER_PHONE,
        division: "Dhaka",
        district: "Dhaka",
        upazila: "Dhanmondi",
        addressLine: "House 1, Road 1, Dhanmondi, Dhaka",
        status: "PENDING",
        paymentMethod: "COD",
        subtotalPoisha: PRICE_POISHA,
        shippingPoisha: SHIPPING_POISHA,
        totalPoisha: PRICE_POISHA + SHIPPING_POISHA,
        idempotencyKey: `e2e-fixture-${suffix}`,
        items: {
          create: [
            {
              variantId: variant.id,
              productName: "E2E Cotton Sharee (TEST ONLY)",
              sku: VARIANT_SKU,
              unitPricePoisha: PRICE_POISHA,
              quantity: 1,
            },
          ],
        },
      },
      select: { id: true, orderNo: true },
    });
  };
  const orderMobile = await makeOrder();
  const orderDesktop = await makeOrder();

  console.log(
    `E2E fixtures ready: product=${PRODUCT_SLUG} orders=${orderMobile.orderNo},${orderDesktop.orderNo}`,
  );
  console.log(`E2E_SEED_ORDER_ID_MOBILE=${orderMobile.id}`);
  console.log(`E2E_SEED_ORDER_ID_DESKTOP=${orderDesktop.id}`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
