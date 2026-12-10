/**
 * Programme Phase 7 — local end-to-end pilot (marketplace + loyalty).
 *
 * WHAT THIS IS
 *   A real-DB, real-domain-function pilot of the six programme journeys:
 *     1. Vendor application -> admin approve -> KYC submit+verify ->
 *        product create -> approve+publish -> catalog ACTIVE.
 *     2. Mixed cart (vendor + house) order -> sub-orders + snapshots +
 *        per-vendor shipping -> vendor accept/pack/ship (manual
 *        tracking) -> parcels delivered + COD collected -> vendor
 *        commission line -> sweep maturation -> payout request ->
 *        approve -> mark paid.
 *     3. Loyalty earn on collected order -> balance -> redeem on next
 *        order -> partial return -> earn clawback + redeem restore
 *        (prorated).
 *     4. Referral bind -> referee first qualifying order delivered +
 *        collected -> reward held -> maturation -> both balances.
 *     5. Affiliate apply -> approve + PIN -> click -> order with click
 *        -> delivered + collected -> commission pending -> maturation
 *        -> payout request -> approve -> paid.
 *     6. Flags OFF order -> no sub-order / points / commission accrual.
 *   Every step prints PASS/FAIL with the amounts asserted. Exit code
 *   is non-zero when any step fails. This script fixes nothing; a
 *   FAIL is evidence for the coordinator.
 *
 * HOW IT RUNS (fresh scratch DB every run — idempotent by rebuild)
 *   The script REFUSES to run unless DATABASE_URL's database name is
 *   exactly `programme_pilot`. Never point it at production/bice or
 *   the dev `advance_ecommerce` DB.
 *
 *     # 1. local stack up (Postgres + Redis): ~/workspace/tools/restore-local-stack.sh
 *     # 2. fresh scratch DB + migrations:
 *     sudo -u postgres dropdb --if-exists programme_pilot
 *     sudo -u postgres createdb programme_pilot
 *     cd ~/workspace/advance-ecommerce
 *     set -a; . apps/web/.env.local; set +a
 *     SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\?|$)#\1programme_pilot\2#')
 *     (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *        PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *        npx --yes prisma@5.22.0 migrate deploy)
 *     # 3. run the pilot (REDIS_URL unset on purpose: settings cache
 *     #    stays in-process and programme notices cannot queue real
 *     #    SMS/email; POSTGRES_PRISMA_URL unset so it cannot win over
 *     #    DATABASE_URL in packages/db):
 *     cd apps/web
 *     env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *       ./node_modules/.bin/tsx scripts/programme-pilot.ts
 *
 *   Minimal seed (admin user, category, house product) is created by
 *   the script itself in the scratch DB. Feature flags
 *   module.multi_vendor / module.vendor_portal / module.loyalty are
 *   turned ON through the real DB flag source (setEnabled + flush),
 *   the same write path the admin flags API uses. Programme settings
 *   stay at their shipped defaults (vendor commission 1000 bps,
 *   affiliate 500 bps, loyalty earn 100 bps / 50 poisha per point,
 *   referral 100/50 points, min payouts 50000 poisha, return/hold
 *   windows 7 days, PER_VENDOR shipping, COLLECTED credit basis);
 *   only the programme notification toggles are switched off.
 *
 * DOMAIN vs ROUTE-LOGIC REPLICATION
 *   Where a domain function exists it is imported and called
 *   (createOrderRecord, quoteCheckoutShipping, vendorSubOrderAction,
 *   syncVendorSubOrderFromShipment, completeSplitShipmentDelivery,
 *   decideVendorProduct, createVendorPayoutRequestDb /
 *   decideVendorPayoutRequestDb, recordAffiliateClick,
 *   getPointsBalance, returns lifecycle, processProgrammeSweeps...).
 *   A few journeys live only inside Next route handlers (auth +
 *   HTTP); for those the pilot replays the route's exact DB writes
 *   using the same domain helpers the route uses, and says so inline:
 *   vendor application submit/approve, KYC submit/verify, vendor
 *   product create, affiliate apply/approve/SET_PIN, affiliate
 *   payout request/approve/mark-paid. HTTP + auth are out of scope.
 *
 * TIME TRAVEL
 *   Maturation windows (7 days) are crossed by stamping payableAt /
 *   holdUntil / ledger availableAt into the past, then running the
 *   real sweep (processProgrammeSweeps). That is the only direct
 *   money-table write besides seed/flag setup.
 *
 * MONEY MAP (poisha; defaults above; Dhaka = inside_dhaka 6000/parcel)
 *   Vendor listing 600000, house product 400000.
 *   Order 1 (A, mixed): subtotal 1000000, shipping 6000+6000=12000,
 *     total 1012000; vendor slice 606000, house slice 406000;
 *     commission 10% of 600000 = 60000, vendor earning 540000;
 *     loyalty earn floor(1000000*1%/50) = 200 points.
 *   Order 2 (A, house x2): subtotal 800000, redeem 200 pts = 10000,
 *     shipping 6000, total 796000; earn base 790000 -> 158 points.
 *     Partial return 1 unit: returned base 395000, earn clawback
 *     158-79 = 79, redeem restore floor(200*395000/790000) = 100;
 *     A balance 200-200+158-79+100 = 179.
 *   Order 3 (B referee, house x1): total 406000, earn 80 points;
 *     referral held: A +100, B +50; after maturation A available
 *     179+100 = 279, B available 80+50 = 130.
 *   Order 4 (C, affiliate click, house x3): subtotal 1200000,
 *     shipping 6000, total 1206000; affiliate commission 5% of
 *     1200000 = 60000 (>= 50000 minimum payout).
 *   Order 5 (D, flags OFF, mixed): subtotal 1000000, PER_ORDER
 *     shipping 6000, total 1006000; zero programme accrual.
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "../src/checkout/validation";
import { quoteCheckoutShipping, parcelShippingByKey } from "../src/checkout/vendor-shipping";
import { computePricing } from "../src/checkout/pricing";
import { sizeLoyaltyRedemption } from "../src/checkout/programme-allocation";
import { zoneForDistrict } from "../src/checkout/shipping-core";
import { dbFeatureFlagSource, ensureDbFeatureFlags, flushFeatureFlagWrites } from "../src/lib/feature-flags-db";
import { isFeatureEnabled } from "../src/lib/feature-flags";
import { getProgrammeConfig } from "../src/lib/programme-config";
import { setSetting } from "../src/lib/settings";
import { writeAudit } from "../src/lib/audit";
import { createOrderRecord, applyOrderTransition } from "../src/orders/repository";
import { transitionOrderForCourierEvent } from "../src/courier/order-sync";
import { createReturn, approveReturn, receiveReturn, completeReturn } from "../src/orders/returns";
import { createSplitShipment, completeSplitShipmentDelivery } from "../src/shipments/split-shipments";
import { applyShipmentStatus } from "../src/integrations/sandbox/db-store";
import { marketplaceConfig, uniqueVendorSlug, syncVendorKycColumn } from "../app/api/v1/admin/vendors/admin-helpers";
import { decideVendorProduct } from "../app/api/v1/admin/vendors/publish";
import { assertVendorPhoneAvailable } from "../src/vendors/publish";
import { parseVendorProductInput } from "../app/api/v1/public/vendor/_product-input";
import { recordVendorDocument, decideVendorDocument } from "../src/vendors/documents";
import { canVendorSubmitKyc, planKycTransition } from "../src/vendors/kyc";
import { getVendorKyc, setVendorKyc } from "../src/vendors/kyc-store";
import { vendorSubOrderAction, syncVendorSubOrderFromShipment } from "../src/vendors/fulfilment";
import {
  createVendorPayoutRequestDb,
  decideVendorPayoutRequestDb,
  getVendorMoneySummaryDb,
} from "../src/vendors/payout-store";
import { getPointsBalance, recordAffiliateClick } from "../src/loyalty/money-db";
import { payoutEligibility } from "../src/loyalty/programme";
import { loadProgrammeConfig } from "../src/loyalty/config";
import { hashPortalPin, isValidPortalPin, verifyPortalPin } from "../src/reseller/portal-auth";
import { processProgrammeSweeps } from "../src/jobs/programme-sweeps";

/* ------------------------------------------------------------------ */
/* Harness                                                             */
/* ------------------------------------------------------------------ */

interface StepResult { journey: string; step: string; ok: boolean; detail: string }
const results: StepResult[] = [];

function assertEq(actual: unknown, expected: unknown, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function assertTrue(cond: unknown, label: string): void {
  if (!cond) throw new Error(`${label}: expected truthy, got ${JSON.stringify(cond)}`);
}

async function step(journey: string, name: string, fn: () => Promise<string>): Promise<void> {
  try {
    const detail = await fn();
    results.push({ journey, step: name, ok: true, detail });
    console.log(`PASS [${journey}] ${name} — ${detail}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ journey, step: name, ok: false, detail });
    console.log(`FAIL [${journey}] ${name} — ${detail}`);
  }
}

const ADDRESS = {
  division: "Dhaka",
  district: "Dhaka",
  upazila: "Mirpur",
  union: undefined as string | undefined,
  addressLine: "House 1, Road 2, Mirpur, Dhaka",
};

let idemSeq = 0;
function idem(tag: string): string {
  idemSeq += 1;
  return `programme-pilot-${tag}-${idemSeq}`;
}

/** Price + create an order the way public checkout does (quote -> pricing -> createOrderRecord). */
async function placeOrder(input: {
  tag: string;
  customerName: string;
  customerPhone: string;
  lines: { variantId: string; productName: string; sku: string; unitPricePoisha: number; quantity: number; weightGrams: number }[];
  loyaltyRedemption?: { customerId: string; points: number; redeemPoisha: number } | null;
  referralCode?: string;
  affiliatePartnerId?: string;
  affiliateClickId?: string;
}) {
  const subtotalPoisha = input.lines.reduce((s, l) => s + l.unitPricePoisha * l.quantity, 0);
  const shipping = await quoteCheckoutShipping({
    district: ADDRESS.district,
    shippingMethod: zoneForDistrict(ADDRESS.district),
    lines: input.lines.map((l) => ({
      variantId: l.variantId,
      subtotalPoisha: l.unitPricePoisha * l.quantity,
      weightGrams: l.weightGrams * l.quantity,
    })),
  });
  const loyaltyDiscountPoisha = input.loyaltyRedemption?.redeemPoisha ?? 0;
  const pricing = computePricing({
    itemsSubtotalPoisha: subtotalPoisha,
    couponDiscountPoisha: 0,
    tierDiscountPoisha: 0,
    loyaltyDiscountPoisha,
    shippingPoisha: shipping.shippingPoisha,
    codFeePoisha: shipping.codFeePoisha,
    taxBps: 0,
  });
  const created = await createOrderRecord({
    idempotencyKey: idem(input.tag),
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    address: ADDRESS,
    items: input.lines.map((l) => ({
      variantId: l.variantId,
      productName: l.productName,
      sku: l.sku,
      unitPricePoisha: l.unitPricePoisha,
      quantity: l.quantity,
    })),
    pricing: {
      subtotalPoisha: pricing.subtotalPoisha,
      discountPoisha: pricing.couponDiscountPoisha + pricing.tierDiscountPoisha + pricing.loyaltyDiscountPoisha,
      shippingPoisha: pricing.shippingPoisha,
      codFeePoisha: pricing.codFeePoisha,
      taxPoisha: pricing.taxPoisha,
      totalPoisha: pricing.grandTotalPoisha,
    },
    paymentMethod: "cod",
    riskScore: 0,
    appliedCoupon: null,
    source: "website",
    locale: "en",
    ...(input.loyaltyRedemption ? { loyaltyRedemption: input.loyaltyRedemption } : {}),
    ...(input.referralCode ? { referralCode: input.referralCode } : {}),
    ...(input.affiliatePartnerId ? { affiliatePartnerId: input.affiliatePartnerId } : {}),
    ...(input.affiliateClickId ? { affiliateClickId: input.affiliateClickId } : {}),
    ...(shipping.perVendorApplied ? { parcelShippingPoisha: parcelShippingByKey(shipping) } : {}),
  });
  if (created.replayed) throw new Error(`order ${input.tag} unexpectedly replayed`);
  return { created, shipping, pricing };
}

/** Staff confirm, then courier-event delivery with full COD collection. */
async function confirmAndDeliver(orderId: string, totalPoisha: number, adminId: string, tag: string) {
  const confirmed = await applyOrderTransition(orderId, "CONFIRMED", adminId, "pilot confirm");
  if (confirmed.kind !== "ok") throw new Error(`confirm ${tag}: ${JSON.stringify(confirmed)}`);
  const delivered = await transitionOrderForCourierEvent(orderId, "DELIVERED", {
    provider: "steadfast",
    eventId: `programme-pilot-delivered-${tag}`,
    codCollectedPoisha: totalPoisha,
    note: "pilot delivery + COD collection",
  });
  if (!delivered.applied) throw new Error(`deliver ${tag}: ${JSON.stringify(delivered)}`);
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  assertEq(order?.status, "DELIVERED", `${tag} order status`);
  assertEq(order?.paymentStatus, "PAID", `${tag} payment status`);
  return order!;
}

/* ------------------------------------------------------------------ */
/* Pilot                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  // Safety gate: scratch DB only, by exact database name.
  const url = process.env.DATABASE_URL ?? "";
  const dbName = (() => {
    try { return new URL(url).pathname.replace(/^\//, ""); } catch { return ""; }
  })();
  if (dbName !== "programme_pilot") {
    console.error(`REFUSING TO RUN: DATABASE_URL database is "${dbName || "(unparsable)"}", expected exactly "programme_pilot".`);
    process.exitCode = 2;
    return;
  }
  if (process.env.POSTGRES_PRISMA_URL) {
    console.error("REFUSING TO RUN: POSTGRES_PRISMA_URL is set and would override DATABASE_URL. Unset it.");
    process.exitCode = 2;
    return;
  }
  console.log("Programme pilot — scratch DB programme_pilot, shipped programme defaults.\n");

  /* ---- Setup: minimal seed + flags ON ---- */
  let adminId = "";
  let categoryId = "";
  let houseVariantId = "";
  const HOUSE_PRICE = 400_000;
  const VENDOR_PRICE = 600_000;

  await step("setup", "minimal seed (admin, category, house product)", async () => {
    const admin = await prisma.user.create({
      data: { email: "pilot-admin@example.invalid", name: "Pilot Admin", passwordHash: "pilot-not-a-real-hash" },
    });
    adminId = admin.id;
    const category = await prisma.category.create({
      data: { slug: "pilot-category", nameBn: "পাইলট", nameEn: "Pilot" },
    });
    categoryId = category.id;
    const house = await prisma.product.create({
      data: {
        slug: "pilot-house-product",
        titleBn: "হাউস পণ্য",
        titleEn: "Pilot House Product",
        descriptionBn: "পাইলট হাউস পণ্য",
        descriptionEn: "Pilot house product",
        categoryId,
        status: "ACTIVE",
        tags: [],
        weightGrams: 500,
        variants: {
          create: { attributes: {}, sku: "PILOT-HOUSE-1", pricePoisha: HOUSE_PRICE, stock: 100, isActive: true },
        },
      },
      include: { variants: true },
    });
    houseVariantId = house.variants[0]!.id;
    return `admin=${adminId} category=${categoryId} houseVariant=${houseVariantId} price=${HOUSE_PRICE}`;
  });

  await step("setup", "flags ON in scratch DB (multi_vendor, vendor_portal, loyalty)", async () => {
    for (const key of ["module.multi_vendor", "module.vendor_portal", "module.loyalty"]) {
      dbFeatureFlagSource.setEnabled(key, true);
    }
    await flushFeatureFlagWrites();
    await ensureDbFeatureFlags();
    for (const key of ["module.multi_vendor", "module.vendor_portal", "module.loyalty"]) {
      assertEq(isFeatureEnabled(key), true, `flag ${key} in-process`);
      const row = await prisma.featureFlag.findUnique({ where: { key } });
      assertEq(row?.enabled, true, `flag ${key} persisted`);
    }
    // No real SMS/email can queue from the pilot.
    await setSetting({ key: "programme.notifications.sms_enabled", value: "false", actorId: adminId, reason: "pilot" });
    await setSetting({ key: "programme.notifications.email_enabled", value: "false", actorId: adminId, reason: "pilot" });
    const config = await getProgrammeConfig();
    assertEq(config.marketplace.vendorDefaultCommissionBps, 1000, "vendor default bps");
    assertEq(config.marketplace.shippingMode, "PER_VENDOR", "shipping mode");
    assertEq(config.marketplace.creditBasis, "COLLECTED", "marketplace credit basis");
    assertEq(config.loyalty.earnBps, 100, "loyalty earn bps");
    assertEq(config.loyalty.redeemPoishaPerPoint, 50, "poisha per point");
    assertEq(config.affiliate.defaultBps, 500, "affiliate default bps");
    assertEq(config.affiliate.minPayoutPoisha, 50_000, "affiliate min payout");
    return "3 flags ON+persisted; defaults vendor=1000bps affiliate=500bps earn=100bps/50poisha";
  });

  /* ---- Journey 1: vendor onboarding -> publish ---- */
  const vendorPhone = normalizeBdPhone("01711000001")!;
  let vendorId = "";
  let vendorVariantId = "";

  await step("1-vendor", "application submitted (public /sell route writes replayed)", async () => {
    // Route logic replay: app/api/v1/public/vendor-applications POST
    // (flag gate + rate limit + honeypot are HTTP-layer; the DB write
    // and note packing below are the route's, verbatim in shape).
    const row = await prisma.vendorApplication.create({
      data: {
        shopName: "Pilot Vendor Shop",
        ownerName: "Pilot Vendor Owner",
        phone: vendorPhone,
        email: "pilot-vendor@example.invalid",
        addressLine: "Shop 3, New Market, Dhaka",
        district: "Dhaka",
        division: "Dhaka",
        note: "Shop description (en): Pilot vendor shop\nPayout method: BKASH (account details to be collected after approval)\nSource: public /sell application",
        status: "PENDING",
      },
    });
    await writeAudit({
      actorId: null,
      action: "vendors.application.submit",
      entityType: "VendorApplication",
      entityId: row.id,
      afterJson: { shopName: "Pilot Vendor Shop", status: row.status, source: "public-sell" },
      reason: "Vendor application submitted from the public /sell page (pilot).",
    });
    (globalThis as Record<string, unknown>).__pilotApplicationId = row.id;
    return `application=${row.id} status=PENDING phone=${vendorPhone}`;
  });

  await step("1-vendor", "admin approve mints ACTIVE vendor (admin applications route logic replayed)", async () => {
    // Route logic replay: app/api/v1/admin/vendors/applications PATCH
    // APPROVE (guard omitted; phone guard, config, slug, transaction
    // and audit are the route's own helpers/writes).
    const applicationId = (globalThis as Record<string, unknown>).__pilotApplicationId as string;
    const application = await prisma.vendorApplication.findUnique({ where: { id: applicationId } });
    assertTrue(application, "application exists");
    assertEq(application!.status, "PENDING", "application status");
    await assertVendorPhoneAvailable(application!.phone, {});
    const config = await marketplaceConfig();
    const commissionBps = config.defaultCommissionBps;
    const slug = await uniqueVendorSlug(application!.shopName);
    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      const vendor = await tx.vendor.create({
        data: {
          name: application!.shopName,
          ownerName: application!.ownerName,
          phone: application!.phone,
          email: application!.email,
          commissionBps,
          status: "ACTIVE",
          slug,
          addressLine: application!.addressLine,
          district: application!.district,
          division: application!.division,
          applicationNote: application!.note,
          approvedAt: now,
        },
      });
      const row = await tx.vendorApplication.update({
        where: { id: application!.id },
        data: { status: "APPROVED", vendorId: vendor.id, reviewedById: adminId, reviewedAt: now, rejectionReason: null },
      });
      return { row, vendor };
    });
    vendorId = result.vendor.id;
    await writeAudit({
      actorId: adminId,
      action: "vendors.application.approve",
      entityType: "VendorApplication",
      entityId: result.row.id,
      beforeJson: { status: "PENDING" },
      afterJson: { status: "APPROVED", vendorId, commissionBps, vendorCreated: true },
      reason: "Pilot application approval.",
    });
    assertEq(result.vendor.status, "ACTIVE", "vendor status");
    assertEq(commissionBps, 1000, "vendor commission bps (programme default)");
    return `vendor=${vendorId} slug=${slug} status=ACTIVE commissionBps=1000`;
  });

  await step("1-vendor", "KYC document + submit + staff verify", async () => {
    const doc = await recordVendorDocument(vendorId, {
      kind: "TRADE_LICENSE",
      fileName: "pilot-trade-licence.pdf",
      note: "pilot document",
    });
    // Vendor submit (public/vendor/kyc/submit route logic replayed):
    const current = await getVendorKyc(vendorId);
    assertTrue(canVendorSubmitKyc(current.status), `KYC submittable from ${current.status}`);
    const docCount = await prisma.vendorDocument.count({ where: { vendorId } });
    assertTrue(docCount >= 1, "at least one KYC document on file");
    const nowIso = new Date().toISOString();
    await setVendorKyc({ ...current, status: "PENDING", submittedAt: nowIso, updatedAt: nowIso, updatedById: null }, vendorId);
    await prisma.vendor.update({ where: { id: vendorId }, data: { kycStatus: "PENDING", kycVerifiedAt: null } });
    // Staff verify (admin/vendors/[id]/kyc route logic replayed):
    const pending = await getVendorKyc(vendorId);
    assertEq(pending.status, "PENDING", "KYC status after submit");
    const plan = planKycTransition({ current: pending, to: "VERIFIED", actorId: adminId, actor: "staff", note: null });
    assertTrue(plan.ok && plan.record, `KYC plan: ${plan.error ?? ""}`);
    await setVendorKyc({ ...plan.record!, note: pending.note }, adminId);
    if (plan.vendorUpdate) {
      await syncVendorKycColumn(vendorId, plan.vendorUpdate.kycStatus, plan.vendorUpdate.kycVerifiedAt);
    }
    await decideVendorDocument(doc.id, { status: "VERIFIED" });
    const vendor = await prisma.vendor.findUnique({ where: { id: vendorId } });
    assertEq(vendor?.kycStatus, "VERIFIED", "vendor kycStatus column");
    assertTrue(vendor?.kycVerifiedAt, "kycVerifiedAt stamped");
    const kyc = await getVendorKyc(vendorId);
    assertEq(kyc.status, "VERIFIED", "KYC setting-doc status");
    return `document=${doc.id} VERIFIED; kycStatus=VERIFIED (column + setting doc)`;
  });

  await step("1-vendor", "product create -> approve+publish -> catalog ACTIVE", async () => {
    // Create (public/vendor/products POST route logic replayed, using
    // the route's own input parser):
    const parsed = parseVendorProductInput({
      nameBn: "ভেন্ডর পণ্য",
      nameEn: "Pilot Vendor Product",
      descriptionBn: "পাইলট ভেন্ডর পণ্য",
      descriptionEn: "Pilot vendor product",
      categoryId,
      imageUrls: [],
      sku: "PILOT-VENDOR-1",
      pricePoisha: VENDOR_PRICE,
      stock: 50,
      weightGrams: 500,
    });
    assertTrue(parsed.ok, "vendor product input parses");
    if (!parsed.ok) throw new Error("unreachable");
    const input = parsed.data;
    const listing = await prisma.vendorProduct.create({
      data: {
        vendorId,
        productName: input.nameBn,
        sku: input.sku,
        pricePoisha: input.pricePoisha,
        compareAtPoisha: input.compareAtPoisha ?? null,
        stock: input.stock,
        weightGrams: input.weightGrams ?? null,
        descriptionBn: input.descriptionBn ?? null,
        descriptionEn: input.descriptionEn ?? null,
        categoryId: input.categoryId ?? null,
        imageUrls: input.imageUrls,
        attributes: { nameBn: input.nameBn, nameEn: input.nameEn },
        approval: "PENDING_REVIEW",
        rejectionReason: null,
        submittedAt: new Date(),
      },
    });
    // Approve + publish: the real admin decision function.
    const decision = await decideVendorProduct({ vendorProductId: listing.id, to: "APPROVED", actorId: adminId });
    assertTrue(decision.ok, `decideVendorProduct: ${decision.ok ? "" : decision.message}`);
    if (!decision.ok) throw new Error("unreachable");
    assertEq(decision.publish.published, true, `published (blocker=${decision.publish.blocker})`);
    assertTrue(decision.publish.variantId, "catalog variant linked");
    vendorVariantId = decision.publish.variantId!;
    const catalog = await prisma.product.findUnique({
      where: { id: decision.publish.productId! },
      include: { variants: true },
    });
    assertEq(catalog?.status, "ACTIVE", "catalog product status");
    assertEq(catalog?.variants[0]?.pricePoisha, VENDOR_PRICE, "catalog variant price");
    assertEq(catalog?.variants[0]?.stock, 50, "catalog variant stock");
    const freshListing = await prisma.vendorProduct.findUnique({ where: { id: listing.id } });
    assertEq(freshListing?.approval, "APPROVED", "listing approval");
    assertEq(freshListing?.variantId, vendorVariantId, "listing variant link");
    return `listing=${listing.id} APPROVED; catalog=${catalog!.slug} ACTIVE variant=${vendorVariantId} price=${VENDOR_PRICE} stock=50`;
  });

  /* ---- Journey 2: mixed cart -> fulfilment -> commission -> payout ---- */
  const phoneA = normalizeBdPhone("01711000002")!;
  let order1Id = "";
  let customerAId = "";
  let referralCodeA = "";
  let vendorSubOrderId = "";
  let houseSubOrderId = "";

  await step("2-mixed-order", "mixed cart order create: sub-orders, snapshots, per-vendor shipping", async () => {
    const { created, shipping } = await placeOrder({
      tag: "order1",
      customerName: "Pilot Customer A",
      customerPhone: phoneA,
      lines: [
        { variantId: vendorVariantId, productName: "Pilot Vendor Product", sku: "PILOT-VENDOR-1", unitPricePoisha: VENDOR_PRICE, quantity: 1, weightGrams: 500 },
        { variantId: houseVariantId, productName: "Pilot House Product", sku: "PILOT-HOUSE-1", unitPricePoisha: HOUSE_PRICE, quantity: 1, weightGrams: 500 },
      ],
    });
    order1Id = created.orderId;
    assertEq(shipping.perVendorApplied, true, "per-vendor shipping applied");
    assertEq(shipping.shippingPoisha, 12_000, "shipping total (2 parcels x 6000)");
    assertEq(created.subOrderCount, 2, "sub-order count");
    const order = await prisma.order.findUnique({ where: { id: order1Id }, include: { items: true } });
    assertEq(order?.subtotalPoisha, 1_000_000, "order subtotal");
    assertEq(order?.shippingPoisha, 12_000, "order shipping");
    assertEq(order?.totalPoisha, 1_012_000, "order total");
    assertEq(order?.loyaltyEarnBasePoisha, 1_000_000, "loyalty earn base snapshot");
    assertTrue(order?.programmeConfigSnapshot, "programme config snapshot frozen");
    customerAId = order!.customerId;
    const vendorItem = order!.items.find((i) => i.variantId === vendorVariantId)!;
    const houseItem = order!.items.find((i) => i.variantId === houseVariantId)!;
    assertEq(vendorItem.vendorId, vendorId, "vendor line attribution snapshot");
    assertEq(vendorItem.vendorCommissionBpsSnapshot, 1000, "vendor line bps snapshot");
    assertEq(vendorItem.merchandiseBasePoisha, 600_000, "vendor line merchandise base");
    assertEq(houseItem.vendorId, null, "house line has no vendor");
    assertEq(houseItem.merchandiseBasePoisha, 400_000, "house line merchandise base");
    const subs = await prisma.vendorSubOrder.findMany({ where: { orderId: order1Id }, orderBy: { subOrderNo: "asc" } });
    assertEq(subs.length, 2, "persisted sub-orders");
    const vendorSub = subs.find((s) => s.vendorId === vendorId)!;
    const houseSub = subs.find((s) => s.vendorId === null)!;
    vendorSubOrderId = vendorSub.id;
    houseSubOrderId = houseSub.id;
    assertEq(vendorSub.subtotalPoisha, 600_000, "vendor slice subtotal");
    assertEq(vendorSub.shippingPoisha, 6_000, "vendor slice shipping (own parcel)");
    assertEq(vendorSub.totalPoisha, 606_000, "vendor slice total");
    assertEq(houseSub.subtotalPoisha, 400_000, "house slice subtotal");
    assertEq(houseSub.shippingPoisha, 6_000, "house slice shipping (own parcel)");
    assertEq(houseSub.totalPoisha, 406_000, "house slice total");
    assertEq(vendorSub.totalPoisha + houseSub.totalPoisha, 1_012_000, "slices sum to order total");
    const customer = await prisma.customer.findUnique({ where: { id: customerAId } });
    referralCodeA = customer?.referralCode ?? "";
    assertTrue(referralCodeA, "customer A referral code minted at creation");
    return `order=${created.orderNo} total=1012000 vendorSlice=606000 houseSlice=406000 shipping=6000+6000 bpsSnapshot=1000`;
  });

  await step("2-mixed-order", "vendor accept -> parent confirm -> pack -> ship-manual; house split shipment", async () => {
    const accept = await vendorSubOrderAction({ vendorId, subOrderId: vendorSubOrderId, action: "accept" });
    assertEq(accept.status, "CONFIRMED", "sub-order after accept");
    const confirmed = await applyOrderTransition(order1Id, "CONFIRMED", adminId, "pilot confirm");
    assertEq(confirmed.kind, "ok", `parent confirm (${JSON.stringify(confirmed)})`);
    const pack = await vendorSubOrderAction({ vendorId, subOrderId: vendorSubOrderId, action: "pack" });
    assertEq(pack.status, "PACKED", "sub-order after pack");
    const ship = await vendorSubOrderAction({
      vendorId,
      subOrderId: vendorSubOrderId,
      action: "ship-manual",
      manualProvider: "Pilot Courier",
      trackingId: "PILOT-TRACK-1",
    });
    assertEq(ship.status, "SHIPPED", "sub-order after ship-manual");
    assertTrue(ship.shipment, "vendor shipment created");
    assertEq(ship.shipment!.codAmountPoisha, 606_000, "vendor parcel COD = slice total");
    (globalThis as Record<string, unknown>).__pilotVendorShipmentId = ship.shipment!.id;
    // House slice ships as a staff split shipment.
    const houseItem = await prisma.orderItem.findFirst({ where: { orderId: order1Id, variantId: houseVariantId } });
    const split = await createSplitShipment(order1Id, {
      items: [{ orderItemId: houseItem!.id, quantity: 1 }],
      provider: "steadfast",
      note: "pilot house parcel",
    });
    assertTrue(split.ok, `house split shipment: ${split.ok ? "" : split.error}`);
    if (!split.ok) throw new Error("unreachable");
    (globalThis as Record<string, unknown>).__pilotHouseShipmentId = split.value.id;
    return `vendor parcel=${ship.shipment!.id} COD=606000 tracking=PILOT-TRACK-1; house parcel=${split.value.id} COD(goods)=${split.value.codAmountPoisha}`;
  });

  await step("2-mixed-order", "parcels delivered + COD collected -> parent DELIVERED/PAID, commission line", async () => {
    const vendorShipmentId = (globalThis as Record<string, unknown>).__pilotVendorShipmentId as string;
    const houseShipmentId = (globalThis as Record<string, unknown>).__pilotHouseShipmentId as string;
    // Courier/staff marks the vendor parcel delivered, then the sync
    // seam stamps parcel COD and credits this vendor only.
    await applyShipmentStatus(vendorShipmentId, "DELIVERED", {
      eventIdempotencyKey: `programme-pilot-vendor-delivered-${vendorShipmentId}`,
      providerRawStatus: "delivered (pilot)",
    });
    const sync = await syncVendorSubOrderFromShipment(vendorShipmentId, {
      codCollectedPoisha: 606_000,
      source: "programme-pilot",
    });
    assertEq(sync.status, "DELIVERED", `vendor sub-order sync (${JSON.stringify(sync)})`);
    const vendorSub = await prisma.vendorSubOrder.findUnique({ where: { id: vendorSubOrderId } });
    assertEq(vendorSub?.status, "DELIVERED", "vendor sub-order status");
    assertEq(vendorSub?.codCollectedPoisha, 606_000, "vendor slice COD collected");
    // House parcel delivered with its slice total collected (goods +
    // its shipping share), settling the parent.
    const houseDone = await completeSplitShipmentDelivery(houseShipmentId, { codCollectedPoisha: 406_000 });
    assertTrue(houseDone.ok, `house delivery: ${houseDone.ok ? "" : houseDone.error}`);
    if (!houseDone.ok) throw new Error("unreachable");
    assertEq(houseDone.value.fullyDelivered, true, "order fully delivered");
    const order = await prisma.order.findUnique({ where: { id: order1Id } });
    assertEq(order?.status, "DELIVERED", "parent order status");
    assertEq(order?.paymentStatus, "PAID", "parent payment status");
    const paidAgg = await prisma.payment.aggregate({ where: { orderId: order1Id, deletedAt: null }, _sum: { paidPoisha: true } });
    assertEq(paidAgg._sum.paidPoisha, 1_012_000, "collected COD rows sum to order total");
    const houseSub = await prisma.vendorSubOrder.findUnique({ where: { id: houseSubOrderId } });
    assertEq(houseSub?.status, "DELIVERED", "house sub-order status");
    assertEq(houseSub?.codCollectedPoisha, 406_000, "house slice COD collected");
    const line = await prisma.vendorCommissionLine.findUnique({ where: { subOrderId: vendorSubOrderId } });
    assertTrue(line, "vendor commission line exists");
    assertEq(line!.basePoisha, 600_000, "commission base");
    assertEq(line!.commissionBps, 1000, "commission bps");
    assertEq(line!.commissionPoisha, 60_000, "commission poisha (10% of 600000)");
    assertEq(line!.vendorEarningPoisha, 540_000, "vendor earning (600000-60000)");
    assertEq(line!.status, "PENDING", "commission status before maturation");
    assertTrue(line!.payableAt && line!.payableAt.getTime() > Date.now(), "payableAt in future (return window)");
    assertEq(line!.codCollectedPoisha, 606_000, "line COD collected stamp");
    return `parent DELIVERED/PAID collected=1012000; commission base=600000 commission=60000 earning=540000 status=PENDING payableAt=${line!.payableAt!.toISOString()}`;
  });

  await step("3-loyalty", "earn on collected order 1 -> balance 200 points", async () => {
    const balance = await getPointsBalance(customerAId);
    assertEq(balance.available, 200, "A available points");
    assertEq(balance.held, 0, "A held points");
    const entries = await prisma.pointsLedgerEntry.findMany({ where: { customerId: customerAId, orderId: order1Id } });
    assertEq(entries.length, 1, "one ledger entry for order 1");
    assertEq(entries[0]!.kind, "EARN", "entry kind");
    assertEq(entries[0]!.points, 200, "earned points floor(1000000*100bps/50)");
    return "A available=200 held=0 (EARN 200 on base 1000000)";
  });

  await step("2-mixed-order", "sweep maturation (payableAt forced past) -> PAYABLE, available 540000", async () => {
    await prisma.vendorCommissionLine.updateMany({
      where: { subOrderId: vendorSubOrderId },
      data: { payableAt: new Date(Date.now() - 60_000) },
    });
    const summary = await processProgrammeSweeps(new Date());
    assertTrue(summary.vendorMaturation.matured >= 1, `sweep vendor matured=${summary.vendorMaturation.matured}`);
    const line = await prisma.vendorCommissionLine.findUnique({ where: { subOrderId: vendorSubOrderId } });
    assertEq(line?.status, "PAYABLE", "commission status after sweep");
    const money = await getVendorMoneySummaryDb(vendorId);
    assertEq(money.availablePoisha, 540_000, "vendor available poisha");
    return `sweep vendorMaturation.matured=${summary.vendorMaturation.matured}; line PAYABLE available=540000`;
  });

  await step("2-mixed-order", "vendor payout request -> approve -> mark paid (540000)", async () => {
    const created = await createVendorPayoutRequestDb({
      vendorId,
      amountPoisha: 540_000,
      method: "BKASH",
      accountNote: "bKash personal pilot account",
    });
    assertTrue(created.ok, `payout create: ${created.ok ? "" : created.error}`);
    if (!created.ok) throw new Error("unreachable");
    assertEq(created.request.status, "PENDING", "payout status");
    const approved = await decideVendorPayoutRequestDb(created.request.id, { action: "APPROVED", decidedById: adminId });
    assertTrue(approved.ok, `payout approve: ${approved.ok ? "" : approved.error}`);
    if (!approved.ok) throw new Error("unreachable");
    assertEq(approved.request.status, "APPROVED", "payout after approve");
    const paid = await decideVendorPayoutRequestDb(created.request.id, { action: "PAID", decidedById: adminId });
    assertTrue(paid.ok, `payout paid: ${paid.ok ? "" : paid.error}`);
    if (!paid.ok) throw new Error("unreachable");
    assertEq(paid.request.status, "PAID", "payout after mark paid");
    assertTrue(paid.request.paidAt, "paidAt stamped");
    assertEq(paid.settledLineIds.length, 1, "settled commission lines");
    const line = await prisma.vendorCommissionLine.findUnique({ where: { subOrderId: vendorSubOrderId } });
    assertEq(line?.status, "PAID", "commission line settled");
    assertEq(line?.payoutRequestId, created.request.id, "line payout link");
    const money = await getVendorMoneySummaryDb(vendorId);
    assertEq(money.availablePoisha, 0, "vendor available after payout");
    return `payout=${created.request.id} 540000 PENDING->APPROVED->PAID; line PAID; available=0`;
  });

  /* ---- Journey 3: redeem + partial return ---- */
  let order2Id = "";
  await step("3-loyalty", "redeem 200 points on order 2 (house x2), delivered+collected, earn 158", async () => {
    const config = await getProgrammeConfig();
    const balance = await getPointsBalance(customerAId);
    const sized = sizeLoyaltyRedemption({
      requestedPoints: 200,
      availablePoints: balance.available,
      basePoisha: 800_000,
      redeemPoishaPerPoint: config.loyalty.redeemPoishaPerPoint,
      maxRedeemBps: config.loyalty.maxRedeemBps,
      minRedeemPoints: config.loyalty.minRedeemPoints,
    });
    assertEq(sized.points, 200, "sized redemption points");
    assertEq(sized.redeemPoisha, 10_000, "sized redemption poisha (200x50)");
    const { created } = await placeOrder({
      tag: "order2",
      customerName: "Pilot Customer A",
      customerPhone: phoneA,
      lines: [
        { variantId: houseVariantId, productName: "Pilot House Product", sku: "PILOT-HOUSE-1", unitPricePoisha: HOUSE_PRICE, quantity: 2, weightGrams: 500 },
      ],
      loyaltyRedemption: { customerId: customerAId, points: sized.points, redeemPoisha: sized.redeemPoisha },
    });
    order2Id = created.orderId;
    assertEq(created.subOrderCount, 0, "house-only order mints no sub-orders");
    assertEq(created.loyaltyRedeemedPoints, 200, "redeemed points frozen");
    assertEq(created.loyaltyRedeemPoisha, 10_000, "redeemed poisha frozen");
    const order = await prisma.order.findUnique({ where: { id: order2Id } });
    assertEq(order?.subtotalPoisha, 800_000, "order2 subtotal");
    assertEq(order?.discountPoisha, 10_000, "order2 discount = points");
    assertEq(order?.shippingPoisha, 6_000, "order2 shipping (one house parcel)");
    assertEq(order?.totalPoisha, 796_000, "order2 total 800000-10000+6000");
    assertEq(order?.loyaltyEarnBasePoisha, 790_000, "order2 earn base");
    const midBalance = await getPointsBalance(customerAId);
    assertEq(midBalance.available, 0, "A available after redeem reservation");
    await confirmAndDeliver(order2Id, 796_000, adminId, "order2");
    const after = await getPointsBalance(customerAId);
    assertEq(after.available, 158, "A available after earn floor(790000*1%/50)=158");
    return "order2 total=796000 redeem=200pts/10000 earn=158 balance 200->0->158";
  });

  await step("3-loyalty", "partial return 1 of 2 units -> earn clawback 79 + redeem restore 100", async () => {
    const item = await prisma.orderItem.findFirst({ where: { orderId: order2Id } });
    const actor = { id: adminId, label: "Pilot Admin" };
    const ret = await createReturn({
      orderId: order2Id,
      items: [{ orderItemId: item!.id, quantity: 1, reason: "pilot partial return" }],
      source: "admin",
      actorLabel: "Pilot Admin",
    });
    const approved = await approveReturn(ret.returnId, actor);
    assertTrue(approved.ok, `approve return: ${approved.ok ? "" : approved.error}`);
    const received = await receiveReturn(ret.returnId, actor, {
      lineConditions: [{ orderItemId: item!.id, condition: "restockable" }],
    });
    assertTrue(received.ok, `receive return: ${received.ok ? "" : received.error}`);
    const completed = await completeReturn(ret.returnId, actor);
    assertTrue(completed.ok, `complete return: ${completed.ok ? "" : completed.error}`);
    if (!completed.ok) throw new Error("unreachable");
    assertEq(completed.value.refundAmountPoisha, 400_000, "refund amount (1 unit goods)");
    assertEq(completed.value.orderTransitionedToReturned, false, "partial return keeps order DELIVERED");
    const order = await prisma.order.findUnique({ where: { id: order2Id } });
    assertEq(order?.status, "DELIVERED", "order2 still DELIVERED");
    const entries = await prisma.pointsLedgerEntry.findMany({
      where: { customerId: customerAId, orderId: order2Id },
      orderBy: { createdAt: "asc" },
    });
    const byKind = entries.map((e) => `${e.kind}:${e.points}`).join(" ");
    const claw = entries.filter((e) => e.points === -79);
    const restore = entries.filter((e) => e.points === 100);
    assertEq(claw.length, 1, `earn clawback entry -79 (entries: ${byKind})`);
    assertEq(restore.length, 1, `redeem restore entry +100 (entries: ${byKind})`);
    const balance = await getPointsBalance(customerAId);
    assertEq(balance.available, 179, "A available 158-79+100");
    return `return=${ret.returnId} refund=400000 entries[${byKind}] balance=179`;
  });

  /* ---- Journey 4: referral ---- */
  const phoneB = normalizeBdPhone("01711000003")!;
  let customerBId = "";
  await step("4-referral", "bind via referral code on referee first order, delivered+collected -> reward held", async () => {
    const { created } = await placeOrder({
      tag: "order3",
      customerName: "Pilot Customer B",
      customerPhone: phoneB,
      lines: [
        { variantId: houseVariantId, productName: "Pilot House Product", sku: "PILOT-HOUSE-1", unitPricePoisha: HOUSE_PRICE, quantity: 1, weightGrams: 500 },
      ],
      referralCode: referralCodeA,
    });
    const order = await prisma.order.findUnique({ where: { id: created.orderId } });
    assertEq(order?.totalPoisha, 406_000, "order3 total");
    customerBId = order!.customerId;
    const referral = await prisma.referral.findUnique({ where: { refereeId: customerBId } });
    assertTrue(referral, "referral row bound at order create");
    assertEq(referral!.referrerId, customerAId, "referrer is A");
    assertEq(referral!.status, "PENDING", "referral status before delivery");
    await confirmAndDeliver(created.orderId, 406_000, adminId, "order3");
    const after = await prisma.referral.findUnique({ where: { refereeId: customerBId } });
    assertEq(after?.status, "QUALIFIED", "referral QUALIFIED (held)");
    assertEq(after?.qualifiedOrderId, created.orderId, "qualified order");
    assertEq(after?.referrerRewardPoints, 100, "referrer reward points");
    assertEq(after?.refereeRewardPoints, 50, "referee reward points");
    assertTrue(after?.holdUntil && after.holdUntil.getTime() > Date.now(), "holdUntil in future");
    const balA = await getPointsBalance(customerAId);
    assertEq(balA.available, 179, "A available while held");
    assertEq(balA.held, 100, "A held referral points");
    const balB = await getPointsBalance(customerBId);
    assertEq(balB.available, 80, "B available (earn floor(400000*1%/50)=80)");
    assertEq(balB.held, 50, "B held referral points");
    return `referral=${after!.id} QUALIFIED holdUntil=${after!.holdUntil!.toISOString()} A avail=179 held=100 B avail=80 held=50`;
  });

  await step("4-referral", "maturation sweep (hold forced past) -> REWARDED, both balances spendable", async () => {
    const past = new Date(Date.now() - 60_000);
    await prisma.referral.updateMany({ where: { refereeId: customerBId }, data: { holdUntil: past } });
    // Spendability is gated by the ledger lots' availableAt: crossing
    // the hold means those instants pass too (time travel, see header).
    await prisma.pointsLedgerEntry.updateMany({
      where: { customerId: { in: [customerAId, customerBId] }, availableAt: { gt: past } },
      data: { availableAt: past },
    });
    const summary = await processProgrammeSweeps(new Date());
    assertTrue(summary.referralMaturation.matured >= 1, `sweep referral matured=${summary.referralMaturation.matured}`);
    const referral = await prisma.referral.findUnique({ where: { refereeId: customerBId } });
    assertEq(referral?.status, "REWARDED", "referral status after sweep");
    const balA = await getPointsBalance(customerAId);
    assertEq(balA.available, 279, "A available 179+100");
    assertEq(balA.held, 0, "A held after maturation");
    const balB = await getPointsBalance(customerBId);
    assertEq(balB.available, 130, "B available 80+50");
    assertEq(balB.held, 0, "B held after maturation");
    return `sweep referralMaturation.matured=${summary.referralMaturation.matured}; A available=279 B available=130 held=0/0`;
  });

  /* ---- Journey 5: affiliate ---- */
  const affiliatePhone = normalizeBdPhone("01711000006")!;
  let partnerId = "";
  let partnerCode = "";
  await step("5-affiliate", "apply -> approve + PIN set (route writes replayed, PIN hash verified)", async () => {
    // Apply (public/affiliate/apply route logic replayed; code minted
    // the same AFF-XXXXXXXX shape, fixed suffix for determinism):
    partnerCode = "AFF-PILOT001";
    const partner = await prisma.affiliatePartner.create({
      data: {
        name: "Pilot Affiliate",
        phone: affiliatePhone,
        email: "pilot-affiliate@example.invalid",
        code: partnerCode,
        slug: partnerCode.toLowerCase(),
        commissionBps: 0, // 0 = programme default (500 bps)
        status: "PENDING",
        payoutMethod: "BKASH",
        payoutAccountNote: "bKash personal pilot account",
        applicationNote: "Source: public /affiliate/apply application (pilot)",
      },
    });
    partnerId = partner.id;
    // Approve + SET_PIN (admin/affiliates/[id] route logic replayed):
    const pin = "2468";
    assertTrue(isValidPortalPin(pin), "PIN format valid");
    const updated = await prisma.affiliatePartner.update({
      where: { id: partnerId },
      data: {
        status: "ACTIVE",
        approvedAt: new Date(),
        rejectionReason: null,
        portalPinHash: hashPortalPin(pin),
        sessionVersion: { increment: 1 },
      },
    });
    assertEq(updated.status, "ACTIVE", "partner status");
    assertTrue(updated.portalPinHash, "PIN hash stored");
    assertTrue(verifyPortalPin(updated.portalPinHash, pin), "PIN verifies against hash");
    assertEq(verifyPortalPin(updated.portalPinHash, "0000"), false, "wrong PIN rejected");
    return `partner=${partnerId} code=${partnerCode} ACTIVE commissionBps=0(default 500) PIN set+verified`;
  });

  const phoneC = normalizeBdPhone("01711000004")!;
  let affiliateCommissionId = "";
  await step("5-affiliate", "click record -> order with click -> delivered+collected -> commission PENDING 60000", async () => {
    const click = await recordAffiliateClick({ code: partnerCode, landingPath: "/pilot" });
    assertEq(click.status, "RECORDED", `click status (${JSON.stringify(click)})`);
    if (click.status !== "RECORDED") throw new Error("unreachable");
    const { created } = await placeOrder({
      tag: "order4",
      customerName: "Pilot Customer C",
      customerPhone: phoneC,
      lines: [
        { variantId: houseVariantId, productName: "Pilot House Product", sku: "PILOT-HOUSE-1", unitPricePoisha: HOUSE_PRICE, quantity: 3, weightGrams: 500 },
      ],
      affiliatePartnerId: partnerId,
      affiliateClickId: click.clickId,
    });
    assertEq(created.commissionChannel, "AFFILIATE", "commission channel");
    const order = await prisma.order.findUnique({ where: { id: created.orderId } });
    assertEq(order?.subtotalPoisha, 1_200_000, "order4 subtotal");
    assertEq(order?.totalPoisha, 1_206_000, "order4 total");
    assertEq(order?.affiliatePartnerId, partnerId, "affiliate attribution frozen");
    assertEq(order?.affiliateClickId, click.clickId, "click attribution frozen");
    assertEq(order?.affiliateCommissionBpsSnapshot, 500, "bps snapshot = programme default");
    await confirmAndDeliver(created.orderId, 1_206_000, adminId, "order4");
    const commission = await prisma.affiliateCommission.findFirst({ where: { orderId: created.orderId } });
    assertTrue(commission, "affiliate commission row exists");
    affiliateCommissionId = commission!.id;
    assertEq(commission!.partnerId, partnerId, "commission partner");
    assertEq(commission!.basePoisha, 1_200_000, "commission base");
    assertEq(commission!.commissionBpsSnapshot, 500, "commission bps snapshot");
    assertEq(commission!.amountPoisha, 60_000, "commission amount 5% of 1200000");
    assertEq(commission!.status, "PENDING", "commission status before maturation");
    assertTrue(commission!.payableAt && commission!.payableAt.getTime() > Date.now(), "payableAt in future");
    const clickRow = await prisma.affiliateClick.findUnique({ where: { id: click.clickId } });
    assertEq(clickRow?.convertedOrderId, created.orderId, "click converted to order");
    return `click=${click.clickId} order=${created.orderNo} total=1206000 commission base=1200000 bps=500 amount=60000 PENDING`;
  });

  await step("5-affiliate", "maturation sweep (payableAt forced past) -> PAYABLE", async () => {
    await prisma.affiliateCommission.update({
      where: { id: affiliateCommissionId },
      data: { payableAt: new Date(Date.now() - 60_000) },
    });
    const summary = await processProgrammeSweeps(new Date());
    assertTrue(summary.affiliateMaturation.matured >= 1, `sweep affiliate matured=${summary.affiliateMaturation.matured} held=${summary.affiliateMaturation.held}`);
    const commission = await prisma.affiliateCommission.findUnique({ where: { id: affiliateCommissionId } });
    assertEq(commission?.status, "PAYABLE", "commission status after sweep");
    return `sweep affiliateMaturation.matured=${summary.affiliateMaturation.matured}; commission PAYABLE 60000`;
  });

  await step("5-affiliate", "payout request -> approve -> paid (60000, route allocation replayed)", async () => {
    // Request (public/affiliate/payouts POST allocation replayed with
    // the domain payoutEligibility check):
    const config = await loadProgrammeConfig();
    const request = await prisma.$transaction(async (tx) => {
      const payable = await tx.affiliateCommission.findMany({
        where: { partnerId, status: "PAYABLE", payoutRequestId: null },
        select: { id: true, amountPoisha: true, adjustmentPoisha: true },
      });
      const amountPoisha = payable.reduce((s, c) => s + c.amountPoisha + c.adjustmentPoisha, 0);
      assertEq(amountPoisha, 60_000, "unallocated PAYABLE balance");
      const eligibility = payoutEligibility({ payablePoisha: amountPoisha, config });
      assertTrue(eligibility.eligible, `payout eligible (min=${config.affiliate.minPayoutPoisha})`);
      const row = await tx.affiliatePayoutRequest.create({
        data: { partnerId, amountPoisha, method: "BKASH", accountNote: "bKash personal pilot account", status: "PENDING" },
      });
      const claim = await tx.affiliateCommission.updateMany({
        where: { id: { in: payable.map((c) => c.id) }, status: "PAYABLE", payoutRequestId: null },
        data: { payoutRequestId: row.id },
      });
      assertEq(claim.count, payable.length, "allocation claim count");
      return row;
    });
    // Approve + mark paid (admin/affiliates/payouts POST replayed):
    for (const [action, to] of [["APPROVE", "APPROVED"], ["MARK_PAID", "PAID"]] as const) {
      const now = new Date();
      await prisma.$transaction(async (tx) => {
        const row = await tx.affiliatePayoutRequest.findUnique({ where: { id: request.id } });
        const allowedFrom: Record<string, string[]> = { APPROVE: ["PENDING"], MARK_PAID: ["APPROVED"] };
        assertTrue(allowedFrom[action]!.includes(row!.status), `${action} from ${row!.status}`);
        await tx.affiliatePayoutRequest.update({
          where: { id: request.id },
          data: { status: to, decidedById: adminId, decidedAt: now, ...(to === "PAID" ? { paidAt: now } : {}) },
        });
        if (to === "PAID") {
          await tx.affiliateCommission.updateMany({
            where: { payoutRequestId: request.id, status: "PAYABLE" },
            data: { status: "PAID", paidAt: now },
          });
        }
      });
    }
    const finalRequest = await prisma.affiliatePayoutRequest.findUnique({ where: { id: request.id } });
    assertEq(finalRequest?.status, "PAID", "affiliate payout status");
    assertTrue(finalRequest?.paidAt, "paidAt stamped");
    const commission = await prisma.affiliateCommission.findUnique({ where: { id: affiliateCommissionId } });
    assertEq(commission?.status, "PAID", "commission settled");
    assertEq(commission?.payoutRequestId, request.id, "commission payout link");
    return `payout=${request.id} 60000 PENDING->APPROVED->PAID; commission PAID`;
  });

  /* ---- Journey 6: flags OFF ---- */
  const phoneD = normalizeBdPhone("01711000005")!;
  await step("6-flags-off", "flags OFF order: no sub-order, no points, no commission accrual", async () => {
    // A fresh affiliate click while ON, so the OFF order carries every
    // attribution input that could accrue if gating leaked.
    const click = await recordAffiliateClick({ code: partnerCode, landingPath: "/pilot-off" });
    assertEq(click.status, "RECORDED", "pre-off click recorded");
    if (click.status !== "RECORDED") throw new Error("unreachable");
    for (const key of ["module.multi_vendor", "module.vendor_portal", "module.loyalty"]) {
      dbFeatureFlagSource.setEnabled(key, false);
    }
    await flushFeatureFlagWrites();
    await ensureDbFeatureFlags();
    for (const key of ["module.multi_vendor", "module.vendor_portal", "module.loyalty"]) {
      assertEq(isFeatureEnabled(key), false, `flag ${key} OFF`);
    }
    const { created, shipping } = await placeOrder({
      tag: "order5",
      customerName: "Pilot Customer D",
      customerPhone: phoneD,
      lines: [
        { variantId: vendorVariantId, productName: "Pilot Vendor Product", sku: "PILOT-VENDOR-1", unitPricePoisha: VENDOR_PRICE, quantity: 1, weightGrams: 500 },
        { variantId: houseVariantId, productName: "Pilot House Product", sku: "PILOT-HOUSE-1", unitPricePoisha: HOUSE_PRICE, quantity: 1, weightGrams: 500 },
      ],
      referralCode: referralCodeA,
      affiliatePartnerId: partnerId,
      affiliateClickId: click.clickId,
    });
    assertEq(shipping.perVendorApplied, false, "per-vendor shipping off");
    assertEq(shipping.shippingPoisha, 6_000, "PER_ORDER shipping while OFF");
    assertEq(created.subOrderCount, 0, "no sub-orders minted while OFF");
    const order = await prisma.order.findUnique({ where: { id: created.orderId }, include: { items: true } });
    assertEq(order?.totalPoisha, 1_006_000, "order5 total");
    assertEq(order?.loyaltyEarnBasePoisha, null, "no earn base snapshot while OFF");
    assertEq(order?.programmeConfigSnapshot, null, "no programme snapshot while OFF");
    assertEq(order?.affiliateCommissionBpsSnapshot, null, "no affiliate bps snapshot while OFF");
    for (const item of order!.items) {
      assertEq(item.vendorId, null, "no vendor attribution snapshot while OFF");
      assertEq(item.merchandiseBasePoisha, null, "no merchandise base snapshot while OFF");
    }
    await confirmAndDeliver(created.orderId, 1_006_000, adminId, "order5");
    const subCount = await prisma.vendorSubOrder.count({ where: { orderId: created.orderId } });
    assertEq(subCount, 0, "sub-order rows for OFF order");
    const vendorLines = await prisma.vendorCommissionLine.count({ where: { orderId: created.orderId } });
    assertEq(vendorLines, 0, "vendor commission lines for OFF order");
    const affiliateLines = await prisma.affiliateCommission.count({ where: { orderId: created.orderId } });
    assertEq(affiliateLines, 0, "affiliate commissions for OFF order");
    const customerD = await prisma.customer.findUnique({ where: { phone: phoneD } });
    const points = await prisma.pointsLedgerEntry.count({ where: { customerId: customerD!.id } });
    assertEq(points, 0, "points entries for OFF customer");
    const referral = await prisma.referral.findUnique({ where: { refereeId: customerD!.id } });
    assertEq(referral, null, "no referral binding while OFF");
    const balanceD = await getPointsBalance(customerD!.id);
    assertEq(balanceD.available, 0, "D available points");
    return `order=${created.orderNo} total=1006000 subOrders=0 vendorLines=0 affiliateLines=0 points=0 referral=none (legacy affiliatePartnerId stored=${order?.affiliatePartnerId === partnerId})`;
  });

  /* ---- Summary ---- */
  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== PILOT SUMMARY: ${results.length - failed.length}/${results.length} PASS, ${failed.length} FAIL ===`);
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} [${r.journey}] ${r.step} — ${r.detail}`);
  }
  if (failed.length > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error("PILOT CRASHED:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
  });
