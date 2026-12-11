/**
 * CRM pilot — Customers/CRM programme proof (W7, 2026-12-11).
 *
 * WHAT THIS IS
 *   A real-DB, real-domain-function pilot of the CRM journeys the
 *   programme shipped (W1–W7). Every step prints PASS/FAIL with the
 *   amounts asserted; exit code is non-zero when any step fails.
 *   This script fixes nothing; a FAIL is evidence for the
 *   coordinator.
 *     a. Blocked customer: fraud input hard-blocks guest checkout;
 *        staff manual order overrides WITH a warning.
 *     b. Fraud-check honesty: no courier history / unconfigured
 *        providers => no fabricated numbers (signal absent, score
 *        from real signals only).
 *     c. Merge moves orders + points + store credit; source is a
 *        tombstone (mergedIntoId, soft-deleted, zero balance).
 *     d. Segment counts (spend / tag / inactive) + consent channel
 *        filtering.
 *     e. Bulk campaign consent enforcement: non-consented =>
 *        skipped rows; provider unconfigured => failed, never sent.
 *     f. Import dedupe: dry-run counts == commit counts; in-file
 *        duplicates and existing-phone updates classified honestly.
 *     g. Store credit: admin grant -> checkout apply (debit +
 *        snapshot) -> cancel restore; double-spend refused.
 *     h. Phone normalization: 01… and +8801… are ONE customer.
 *     i. Guest checkout rename does not clobber the profile;
 *        authenticated same-customer order may refresh it.
 *
 * HOW IT RUNS (fresh scratch DB every run — idempotent by rebuild)
 *   The script REFUSES to run unless DATABASE_URL's database name
 *   is exactly `crm_pilot`. Never point it at production/bice or
 *   the dev `advance_ecommerce` DB.
 *
 *     # 1. local stack up (Postgres + Redis)
 *     # 2. fresh scratch DB + migrations:
 *     sudo -u postgres dropdb --if-exists crm_pilot
 *     sudo -u postgres createdb crm_pilot
 *     cd ~/workspace/advance-ecommerce
 *     set -a; . apps/web/.env.local; set +a
 *     SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\?|$)#\1crm_pilot\2#')
 *     (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *        PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *        npx --yes prisma@5.22.0 migrate deploy)
 *     # 3. run (REDIS_URL unset: settings cache stays in-process and
 *     #    no real SMS/email can queue; POSTGRES_PRISMA_URL unset so
 *     #    it cannot win over DATABASE_URL in packages/db):
 *     cd apps/web
 *     env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *       ./node_modules/.bin/tsx scripts/crm-pilot.ts
 *
 *   Minimal seed (admin user, category, product) is created by the
 *   script itself. No SMS/email/courier provider is configured in
 *   the scratch DB — journey (e) asserts that honesty. Run it
 *   twice from a fresh DB; both runs must be all-PASS.
 *
 * DOMAIN vs ROUTE-LOGIC REPLICATION
 *   Domain functions are imported and called directly
 *   (assembleFraudInput/scoreFraud/fraudEnforcement — the exact
 *   seam the public orders route 422s on; createManualOrder;
 *   mergeCustomers; resolveSegmentCustomerIds; createBulkCampaign/
 *   processCampaign; dryRun/commitCustomerImport; adjustStoreCredit;
 *   createOrderRecord with storeCreditRedemption;
 *   applyOrderTransition CANCELLED for the restore hooks). HTTP +
 *   auth are out of scope (programme-pilot precedent).
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "../src/checkout/validation";
import { computePricing } from "../src/checkout/pricing";
import { assembleFraudInput, fraudEnforcement } from "../src/checkout/order-enrichment";
import { scoreFraud } from "../src/fraud/scoring";
import { createManualOrder } from "../src/orders/manual-create";
import { applyOrderTransition, createOrderRecord } from "../src/orders/repository";
import { mergeCustomers } from "../src/customers/merge";
import { resolveSegmentCustomerIds } from "../src/customers/segments";
import { commitCustomerImport, dryRunCustomerImport } from "../src/customers/import";
import { adjustStoreCredit, getStoreCreditView } from "../src/customers/store-credit";
import { createBulkCampaign, processCampaign } from "../src/marketing/bulk-send";

/* ------------------------------------------------------------------ */
/* Harness (programme-pilot pattern)                                   */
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
  return `crm-pilot-${tag}-${idemSeq}`;
}

/** Create an order the way public checkout does (pricing -> createOrderRecord). */
async function placeOrder(input: {
  tag: string;
  customerName: string;
  customerPhone: string;
  variantId: string;
  unitPricePoisha: number;
  authenticatedCustomerId?: string;
  storeCreditRedemption?: { customerId: string; amountPoisha: number } | null;
}) {
  const pricing = computePricing({
    itemsSubtotalPoisha: input.unitPricePoisha,
    couponDiscountPoisha: 0,
    shippingPoisha: 6000,
    codFeePoisha: 0,
    taxBps: 0,
    storeCreditAppliedPoisha: input.storeCreditRedemption?.amountPoisha ?? 0,
  });
  const created = await createOrderRecord({
    idempotencyKey: idem(input.tag),
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    address: ADDRESS,
    items: [
      {
        variantId: input.variantId,
        productName: "CRM Pilot Product",
        sku: "CRM-PILOT-1",
        unitPricePoisha: input.unitPricePoisha,
        quantity: 1,
      },
    ],
    pricing: {
      subtotalPoisha: pricing.subtotalPoisha,
      discountPoisha: 0,
      shippingPoisha: pricing.shippingPoisha,
      codFeePoisha: 0,
      taxPoisha: 0,
      totalPoisha: pricing.grandTotalPoisha,
    },
    paymentMethod: "cod",
    riskScore: 0,
    appliedCoupon: null,
    source: "website",
    locale: "en",
    ...(input.authenticatedCustomerId
      ? { authenticatedCustomerId: input.authenticatedCustomerId }
      : {}),
    ...(input.storeCreditRedemption
      ? { storeCreditRedemption: input.storeCreditRedemption }
      : {}),
  });
  if (created.replayed) throw new Error(`order ${input.tag} unexpectedly replayed`);
  return { created, pricing };
}

async function main(): Promise<void> {
  const dbUrl = process.env.DATABASE_URL ?? "";
  const dbName = dbUrl.split("/").pop()?.split("?")[0] ?? "";
  if (dbName !== "crm_pilot") {
    console.error(
      `REFUSING TO RUN: DATABASE_URL database is "${dbName}", not "crm_pilot". ` +
        "See the header of scripts/crm-pilot.ts for the scratch-DB recipe.",
    );
    process.exitCode = 2;
    return;
  }

  /* ---- Setup: minimal seed ---- */
  let adminId = "";
  let variantId = "";
  const PRICE = 100_000; // ৳1,000

  await step("setup", "minimal seed (admin, category, product)", async () => {
    const admin = await prisma.user.create({
      data: { email: "crm-pilot-admin@example.invalid", name: "CRM Pilot Admin", passwordHash: "pilot-not-a-real-hash" },
    });
    adminId = admin.id;
    const category = await prisma.category.create({
      data: { slug: "crm-pilot-category", nameBn: "পাইলট", nameEn: "Pilot" },
    });
    const product = await prisma.product.create({
      data: {
        slug: "crm-pilot-product",
        titleBn: "পাইলট পণ্য",
        titleEn: "CRM Pilot Product",
        descriptionBn: "পাইলট",
        descriptionEn: "Pilot",
        categoryId: category.id,
        status: "ACTIVE",
        tags: [],
        weightGrams: 500,
        variants: {
          create: { attributes: {}, sku: "CRM-PILOT-1", pricePoisha: PRICE, stock: 100, isActive: true },
        },
      },
      include: { variants: true },
    });
    variantId = product.variants[0]!.id;
    return `admin=${adminId} variant=${variantId} price=${PRICE}`;
  });

  /* ---- (a) Blocked customer ---- */
  const blockedPhone = normalizeBdPhone("01711000101")!;
  await step("a-blocked", "blocked customer hard-blocks guest checkout fraud input", async () => {
    await prisma.customer.create({
      data: { name: "Blocked Buyer", phone: blockedPhone, blocked: true, blacklistReason: "pilot block" },
    });
    const assessment = scoreFraud(
      await assembleFraudInput({
        phone: blockedPhone,
        address: ADDRESS,
        paymentMethod: "cod",
        totalPoisha: PRICE + 6000,
        itemKeys: [variantId],
        priorOrders: [],
        now: new Date().toISOString(),
      }),
    );
    const enforcement = fraudEnforcement(assessment);
    assertEq(enforcement.blocked, true, "guest checkout blocked");
    assertEq(enforcement.blockKind, "customer_blocked", "block kind");
    return `blocked=true blockKind=customer_blocked score=${assessment.score}`;
  });

  await step("a-blocked", "staff manual order overrides with warning", async () => {
    const result = await createManualOrder(
      {
        phone: blockedPhone,
        customerName: "Blocked Buyer",
        address: ADDRESS,
        items: [{ variantId, quantity: 1, unitPricePoisha: PRICE }],
        paymentMethod: "cod",
        shippingMethod: "inside_dhaka",
      },
      { id: adminId, permissions: ["orders.create"] },
    );
    assertEq(result.ok, true, "manual order created");
    if (!result.ok) throw new Error(result.message);
    assertTrue(
      result.warnings.some((w) => w.code === "CUSTOMER_BLOCKED_OVERRIDE"),
      "override warning present",
    );
    return `order=${result.orderNo} warnings=${result.warnings.map((w) => w.code).join(",")}`;
  });

  /* ---- (b) Fraud honesty ---- */
  await step("b-fraud-honesty", "no history => no fabricated courier signal/numbers", async () => {
    const freshPhone = normalizeBdPhone("01711000102")!;
    const input = await assembleFraudInput({
      phone: freshPhone,
      address: ADDRESS,
      paymentMethod: "cod",
      totalPoisha: PRICE + 6000,
      itemKeys: [variantId],
      priorOrders: [],
      now: new Date().toISOString(),
    });
    assertEq(input.courierHistory, undefined, "courierHistory absent without shipments");
    assertTrue(!input.customerBlocked, "not blocked (absent/false)");
    const assessment = scoreFraud(input);
    assertTrue(
      !assessment.signals.some((s) => s.key === "courier_success_rate" && s.points !== 0),
      "no courier_success_rate points invented",
    );
    assertEq(fraudEnforcement(assessment).blocked, false, "fresh phone not blocked");
    return `courierHistory=undefined score=${assessment.score} signals=${assessment.signals.map((s) => s.key).join(",") || "none"}`;
  });

  /* ---- (h) Phone normalization (early: later journeys reuse rows) ---- */
  const normPhoneLocal = "01711000103";
  const normPhoneIntl = normalizeBdPhone(normPhoneLocal)!;
  await step("h-phone-norm", "01… and +8801… resolve to one customer", async () => {
    assertEq(normalizeBdPhone("+8801711000103"), normPhoneIntl, "intl form normalizes");
    assertEq(normalizeBdPhone("8801711000103"), normPhoneIntl, "bare country form normalizes");
    await placeOrder({ tag: "norm1", customerName: "Norm Buyer", customerPhone: normPhoneIntl, variantId, unitPricePoisha: PRICE });
    await placeOrder({ tag: "norm2", customerName: "Norm Buyer", customerPhone: normalizeBdPhone(normPhoneLocal)!, variantId, unitPricePoisha: PRICE });
    const rows = await prisma.customer.findMany({ where: { phone: normPhoneIntl } });
    assertEq(rows.length, 1, "exactly one customer row");
    const orders = await prisma.order.count({ where: { customerId: rows[0]!.id } });
    assertEq(orders, 2, "both orders on the one customer");
    return `phone=${normPhoneIntl} customers=1 orders=2`;
  });

  /* ---- (i) Guest rename does not clobber ---- */
  await step("i-guest-rename", "guest order name does not overwrite profile", async () => {
    const before = await prisma.customer.findUniqueOrThrow({ where: { phone: normPhoneIntl } });
    assertEq(before.name, "Norm Buyer", "profile name before");
    await placeOrder({ tag: "rename-guest", customerName: "Attacker Name", customerPhone: normPhoneIntl, variantId, unitPricePoisha: PRICE });
    const afterGuest = await prisma.customer.findUniqueOrThrow({ where: { phone: normPhoneIntl } });
    assertEq(afterGuest.name, "Norm Buyer", "guest order did not rename");
    await placeOrder({
      tag: "rename-self",
      customerName: "Norm Buyer Updated",
      customerPhone: normPhoneIntl,
      variantId,
      unitPricePoisha: PRICE,
      authenticatedCustomerId: before.id,
    });
    const afterSelf = await prisma.customer.findUniqueOrThrow({ where: { phone: normPhoneIntl } });
    assertEq(afterSelf.name, "Norm Buyer Updated", "authenticated self order may refresh");
    return "guest=kept self=refreshed";
  });

  /* ---- (g) Store credit ---- */
  const creditPhone = normalizeBdPhone("01711000104")!;
  let creditCustomerId = "";
  await step("g-store-credit", "admin grant lands in balance + ledger + audit", async () => {
    const customer = await prisma.customer.create({
      data: { name: "Credit Buyer", phone: creditPhone },
    });
    creditCustomerId = customer.id;
    const granted = await adjustStoreCredit({
      customerId: creditCustomerId,
      deltaPoisha: 30_000,
      reason: "Pilot goodwill grant",
      actorId: adminId,
    });
    assertEq(granted.ok, true, "grant ok");
    if (!granted.ok) throw new Error(granted.message);
    assertEq(granted.balanceAfterPoisha, 30_000, "balance after grant");
    const view = await getStoreCreditView(creditCustomerId);
    assertEq(view?.balancePoisha, 30_000, "view balance");
    assertEq(view?.entries.length, 1, "one ledger entry");
    const audit = await prisma.auditLog.count({
      where: { entityId: creditCustomerId, action: "customers.store_credit_adjust" },
    });
    assertEq(audit, 1, "audit row written");
    // Over-deduct refused whole, never clamped/negative.
    const refused = await adjustStoreCredit({
      customerId: creditCustomerId,
      deltaPoisha: -30_001,
      reason: "Pilot over-deduct",
      actorId: adminId,
    });
    assertEq(refused.ok, false, "over-deduct refused");
    return "balance=30000 ledger=1 audit=1 overDeduct=refused";
  });

  let creditOrderId = "";
  await step("g-store-credit", "checkout apply debits + snapshots; cancel restores", async () => {
    const { created, pricing } = await placeOrder({
      tag: "credit-apply",
      customerName: "Credit Buyer",
      customerPhone: creditPhone,
      variantId,
      unitPricePoisha: PRICE,
      authenticatedCustomerId: creditCustomerId,
      storeCreditRedemption: { customerId: creditCustomerId, amountPoisha: 30_000 },
    });
    creditOrderId = created.orderId;
    assertEq(pricing.grandTotalPoisha, PRICE + 6000 - 30_000, "total net of credit");
    assertEq(created.storeCreditBalanceAfterPoisha, 0, "balance after debit");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: creditOrderId } });
    assertEq(order.storeCreditAppliedPoisha, 30_000, "order snapshot");
    assertEq(order.totalPoisha, PRICE + 6000 - 30_000, "persisted total");

    // Double-spend: balance is 0, a second application must roll back.
    let doubleSpendRefused = false;
    try {
      await placeOrder({
        tag: "credit-double",
        customerName: "Credit Buyer",
        customerPhone: creditPhone,
        variantId,
        unitPricePoisha: PRICE,
        authenticatedCustomerId: creditCustomerId,
        storeCreditRedemption: { customerId: creditCustomerId, amountPoisha: 1 },
      });
    } catch {
      doubleSpendRefused = true;
    }
    assertEq(doubleSpendRefused, true, "double-spend refused");

    const cancelled = await applyOrderTransition(creditOrderId, "CANCELLED", adminId, "pilot cancel");
    assertEq(cancelled.kind, "ok", "cancel transition");
    const view = await getStoreCreditView(creditCustomerId);
    assertEq(view?.balancePoisha, 30_000, "balance restored after cancel");
    const restores = await prisma.storeCreditLedgerEntry.count({
      where: { customerId: creditCustomerId, reason: "order_refund", refId: creditOrderId },
    });
    assertEq(restores, 1, "exactly one restore entry");
    return "applied=30000 balance 30000->0->30000 doubleSpend=refused restores=1";
  });

  /* ---- (c) Merge ---- */
  await step("c-merge", "merge moves orders/points/credit, tombstones source", async () => {
    const sourcePhone = normalizeBdPhone("01711000105")!;
    const targetPhone = normalizeBdPhone("01711000106")!;
    const source = await prisma.customer.create({ data: { name: "Merge Source", phone: sourcePhone } });
    const target = await prisma.customer.create({ data: { name: "Merge Target", phone: targetPhone } });
    await placeOrder({ tag: "merge-src", customerName: "Merge Source", customerPhone: sourcePhone, variantId, unitPricePoisha: PRICE });
    await prisma.pointsLedgerEntry.create({
      data: { customerId: source.id, kind: "EARN", points: 120, balanceAfter: 120, reason: "pilot" },
    });
    const grant = await adjustStoreCredit({
      customerId: source.id, deltaPoisha: 5_000, reason: "Pilot merge credit", actorId: adminId,
    });
    assertEq(grant.ok, true, "source grant");

    const merged = await mergeCustomers({ sourceId: source.id, targetId: target.id, actorId: adminId });
    assertEq(merged.ok, true, "merge ok");
    if (!merged.ok) throw new Error(merged.message);

    const targetOrders = await prisma.order.count({ where: { customerId: target.id } });
    assertEq(targetOrders, 1, "order moved");
    const targetPoints = await prisma.pointsLedgerEntry.aggregate({
      where: { customerId: target.id }, _sum: { points: true },
    });
    assertEq(targetPoints._sum.points, 120, "points moved");
    const targetAfter = await prisma.customer.findUniqueOrThrow({ where: { id: target.id } });
    assertEq(targetAfter.storeCreditBalancePoisha, 5_000, "credit moved");
    const sourceAfter = await prisma.customer.findUniqueOrThrow({ where: { id: source.id } });
    assertEq(sourceAfter.mergedIntoId, target.id, "tombstone mergedIntoId");
    assertTrue(sourceAfter.deletedAt !== null, "tombstone soft-deleted");
    assertEq(sourceAfter.storeCreditBalancePoisha, 0, "source balance zero");
    return "orders=1 points=120 credit=5000 tombstone=yes";
  });

  /* ---- (d) Segments + consent filtering ---- */
  await step("d-segments", "spend/tag/inactive counts + consent channel filter", async () => {
    // Segment fixtures: spender (delivered order), tagged, inactive.
    const spenderPhone = normalizeBdPhone("01711000107")!;
    const spender = await prisma.customer.create({
      data: { name: "Spender", phone: spenderPhone, tags: ["vip"], marketingConsentSms: true },
    });
    const { created } = await placeOrder({
      tag: "seg-spend", customerName: "Spender", customerPhone: spenderPhone, variantId, unitPricePoisha: PRICE,
    });
    await prisma.order.update({ where: { id: created.orderId }, data: { status: "DELIVERED" } });
    const tagged = await prisma.customer.create({
      data: { name: "Tagged No Consent", phone: normalizeBdPhone("01711000108")!, tags: ["vip"] },
    });
    const inactive = await prisma.customer.create({
      data: { name: "Inactive", phone: normalizeBdPhone("01711000109")!, createdAt: new Date(Date.now() - 200 * 24 * 3600 * 1000) },
    });
    void inactive;

    const spendIds = await resolveSegmentCustomerIds({
      match: "all",
      conditions: [{ field: "totalSpendPoisha", op: "gte", value: PRICE }],
    });
    assertTrue(spendIds.includes(spender.id), "spender in spend segment");
    assertTrue(!spendIds.includes(tagged.id), "non-spender out of spend segment");

    const tagIds = await resolveSegmentCustomerIds({
      match: "all",
      conditions: [{ field: "tag", op: "has", value: "vip" }],
    });
    assertTrue(tagIds.includes(spender.id) && tagIds.includes(tagged.id), "both vip in tag segment");

    const tagSmsIds = await resolveSegmentCustomerIds(
      { match: "all", conditions: [{ field: "tag", op: "has", value: "vip" }] },
      { channel: "sms" },
    );
    assertTrue(tagSmsIds.includes(spender.id), "consented stays in sms segment");
    assertTrue(!tagSmsIds.includes(tagged.id), "non-consented filtered from sms segment");

    const inactiveIds = await resolveSegmentCustomerIds({
      match: "all",
      conditions: [{ field: "lastOrderWithinDays", op: "gte", value: 90 }],
    });
    assertTrue(inactiveIds.includes(inactive.id), "never-ordered counts inactive");
    assertTrue(!inactiveIds.includes(spender.id), "recent spender not inactive");
    return `spend=${spendIds.length} tag=${tagIds.length} tagSms=${tagSmsIds.length} inactive=${inactiveIds.length}`;
  });

  /* ---- (e) Bulk campaign consent + provider honesty ---- */
  await step("e-bulk", "non-consented skipped; unconfigured provider fails, never sends", async () => {
    const consented = await prisma.customer.findFirstOrThrow({ where: { phone: normalizeBdPhone("01711000107")! } });
    const notConsented = await prisma.customer.findFirstOrThrow({ where: { phone: normalizeBdPhone("01711000108")! } });
    const { campaign } = await createBulkCampaign({
      channel: "sms",
      audience: { kind: "customerIds", customerIds: [consented.id, notConsented.id] },
      messageText: "CRM pilot offer",
      createdById: adminId,
    });
    const skipped = await prisma.campaignRecipient.count({
      where: { campaignId: campaign.id, status: "skipped" },
    });
    assertEq(skipped, 1, "non-consented recipient skipped");
    const processed = await processCampaign(campaign.id);
    const sent = await prisma.campaignRecipient.count({
      where: { campaignId: campaign.id, status: "sent" },
    });
    const failed = await prisma.campaignRecipient.count({
      where: { campaignId: campaign.id, status: "failed" },
    });
    assertEq(sent, 0, "nothing sent without a provider");
    assertEq(failed, 1, "consented recipient failed (provider unconfigured)");
    return `skipped=1 sent=0 failed=1 providerConfigured=${String(processed.providerConfigured)}`;
  });

  /* ---- (f) Import dedupe ---- */
  await step("f-import", "dry-run counts match commit; dupes/updates honest", async () => {
    const existingPhone = normalizeBdPhone("01711000107")!; // Spender exists
    const csv = [
      "name,phone,email",
      "Import New One,01711000110,one@example.invalid",
      "Import Dupe,01711000110,dupe@example.invalid",
      `Import Existing,${existingPhone},spender@example.invalid`,
      "Import Bad,12345,bad@example.invalid",
    ].join("\n");
    const dry = await dryRunCustomerImport(csv);
    assertEq(dry.ok, true, "dry run ok");
    if (!dry.ok) throw new Error(dry.error);
    assertEq(dry.analysis.willCreate, 1, "dry willCreate");
    assertEq(dry.analysis.duplicatesInFile, 1, "dry duplicatesInFile");
    assertEq(dry.analysis.willUpdate, 1, "dry willUpdate");
    assertEq(dry.analysis.invalid, 1, "dry invalid");
    // Dry run writes nothing.
    const beforeCommit = await prisma.customer.count({ where: { phone: normalizeBdPhone("01711000110")! } });
    assertEq(beforeCommit, 0, "dry run created nothing");

    const commit = await commitCustomerImport(csv);
    assertEq(commit.ok, true, "commit ok");
    if (!commit.ok) throw new Error(commit.error);
    assertEq(commit.result.created, dry.analysis.willCreate, "commit created == dry willCreate");
    assertEq(commit.result.updated, dry.analysis.willUpdate, "commit updated == dry willUpdate");
    const imported = await prisma.customer.findMany({ where: { phone: normalizeBdPhone("01711000110")! } });
    assertEq(imported.length, 1, "exactly one imported row (dupe collapsed)");
    return `create=1 dupe=1 update=1 invalid=1 dry==commit`;
  });

  /* ---- Summary ---- */
  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== CRM PILOT SUMMARY: ${results.length - failed.length}/${results.length} PASS, ${failed.length} FAIL ===`);
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} [${r.journey}] ${r.step} — ${r.detail}`);
  }
  if (failed.length > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error("CRM PILOT CRASHED:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
  });
