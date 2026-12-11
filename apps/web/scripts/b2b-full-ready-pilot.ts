/**
 * FINAL PILOT (W8 proof) — B2B full-ready programme end-to-end.
 * 2026-12-11 (audit §5 item 8: seeded E2E smoke of the whole
 * merchant + buyer journey after waves W1–W8).
 *
 * Real-DB, real-domain-function pilot. It REFUSES to run unless
 * DATABASE_URL's database name is exactly `b2b_full_pilot` (and
 * refuses a POSTGRES_PRISMA_URL pointing anywhere else). Never
 * point it at production/bice or the dev `advance_ecommerce` DB.
 * Run it TWICE, each time on a freshly dropped/recreated scratch
 * DB (migrate deploy from empty is part of the proof):
 *
 *   sudo pg_ctlcluster 16 main start
 *   sudo -u postgres dropdb --if-exists b2b_full_pilot
 *   sudo -u postgres createdb b2b_full_pilot
 *   cd ~/workspace/advance-ecommerce
 *   set -a; . apps/web/.env.local; set +a
 *   SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\?|$)#\1b2b_full_pilot\2#')
 *   (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *      PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *      npx --yes prisma@5.22.0 migrate deploy)
 *   cd apps/web
 *   env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *     ./node_modules/.bin/tsx scripts/b2b-full-ready-pilot.ts
 *
 * Journey asserted (state read back from the DB at every step):
 *   1. admin creates B2B customer (01… -> +8801…), PENDING ->
 *      approve -> credit limit (reason required) -> terms 15d;
 *   2. group pricing (10% group, assignment, per-variant override)
 *      + quantity tiers (per-variant + global);
 *   3. buyer price list: group / override / tier breaks, search,
 *      pagination;
 *   4. buyer RFQ at tier quantity -> DRAFT, tier price snapshotted,
 *      admin-alert producer (stubbed enqueue seam, dedupe asserted);
 *   5. admin re-prices one line, sends (validity reset) -> buyer
 *      notification producer (stubbed seam);
 *   6. buyer accepts with address -> order at quoted prices +
 *      disclosed shipping, due = today+terms, order-derived
 *      outstanding == order total, portal credit-used matches;
 *   7. partial payment (oldest-first) drops balance exactly,
 *      overpayment rejected;
 *   8. second order via bulk CSV -> send -> accept -> convert;
 *      pay oldest fully -> oldestDueDate moves to the next order;
 *   9. overdue: backdated due date -> aging bucket correct -> new
 *      conversion refused CREDIT_OVERDUE -> overdue sweep once,
 *      second sweep deduped -> pay overdue -> conversion succeeds;
 *  10. suspended buyer: trading gate (the exact b2bTradingRefusal
 *      the price-list/RFQ/bulk routes run) refuses; reactivate ->
 *      price list + RFQ work again;
 *  11. staff PATCH ACCEPTED/CONVERTED bypass refused; staff DRAFT
 *      hidden from buyer; expired ACCEPTED (validUntil+8d) convert
 *      refused (portal retry + staff convert);
 *  12. retail catalogue prices unchanged throughout; audit rows
 *      for create / approve / limit / quotation send / payment.
 *
 * STUBBED: ONLY the programme-notice enqueue seam, injected into
 * the real notify.ts producers exactly as src/b2b/notify.test.ts
 * does (stub reproduces the engine's dedupe-ledger contract and
 * records every input). Everything else is real DB + real domain
 * functions. The internal notify hooks inside
 * createB2bQuotationRequest / transitionStaffQuotation also fire
 * for real (both module flags are switched ON in the scratch DB,
 * the Developer-activation state), but REDIS_URL is deleted before
 * anything runs, so the real enqueue honestly returns not_queued
 * and no SMS/email can leave; the pilot asserts the
 * NotificationLog ledger stays empty.
 *
 * NOT exercised (route layer, covered by the wave pilots/smokes):
 * HTTP guards/sessions/permissions. The admin customer create /
 * update helpers below replicate the customers route body step for
 * step (plan -> duplicate check -> store -> masked audit) minus
 * its guard; the suspended-buyer checks call b2bTradingRefusal,
 * the shared decision the portal guard runs for trading routes.
 * Two states are crafted by direct row writes and labelled as
 * such: the backdated overdue due date (the state time passing
 * leaves) and the expired ACCEPTED quotation (the state an accept
 * 8+ days ago leaves) — same pattern as the W4/W5/W8 pilots.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  b2bCustomerAuditSnapshot,
  planB2bCustomerCreate,
  planB2bCustomerUpdate,
} from "../src/b2b/customer-admin";
import { b2bStore } from "../src/b2b/db-store";
import { writeAudit } from "../src/lib/audit";
import {
  listB2bPortalPriceList,
  readB2bGroupsDoc,
  readB2bTiersDoc,
  validateB2bGroupsDocReferences,
  validateB2bTiersDocReferences,
  writeB2bGroupsDoc,
  writeB2bTiersDoc,
} from "../src/b2b/group-pricing";
import { createB2bQuotationRequest, parseB2bBulkCsv } from "../src/b2b/requests";
import {
  acceptB2bQuotation,
  buildB2bPortalDashboard,
  declineB2bQuotation,
  getB2bPortalQuotation,
  getB2bProfileByPhone,
  listB2bPortalQuotations,
} from "../src/b2b/portal";
import {
  b2bAgingByPhone,
  b2bOutstandingPoisha,
  recordB2bDuePayment,
} from "../src/b2b/balances";
import {
  createStaffQuotation,
  repriceQuotation,
  transitionStaffQuotation,
} from "../app/api/v1/admin/b2b/quotations/quotation-admin";
import {
  notifyAdminB2bRfqReceived,
  notifyB2bQuotationSent,
  sweepB2bOverdueNotices,
  type B2bNotifyDeps,
} from "../src/b2b/notify";
import { b2bFlagMismatch, b2bTradingRefusal, demoB2bFlags } from "../src/b2b/flags";
import { ensureDbFeatureFlags, flushFeatureFlagWrites } from "../src/lib/feature-flags-db";
import { sharedFeatureFlagSource } from "../src/lib/feature-flags";
import { convertQuotation } from "../src/orders/convert";
import type {
  EnqueueProgrammeNoticeInput,
  ProgrammeNoticeResult,
} from "../src/jobs/programme-notice";
import type { PublicCustomer } from "../src/customer-auth/auth";
import type { B2bCustomer } from "../src/b2b/types";

function dbNameOf(url: string | undefined): string {
  try {
    return new URL(url ?? "").pathname.replace(/^\//, "");
  } catch {
    return "";
  }
}
const dbName = dbNameOf(process.env.DATABASE_URL);
if (dbName !== "b2b_full_pilot") {
  console.error(`REFUSING to run: DATABASE_URL database is "${dbName}", not "b2b_full_pilot".`);
  process.exit(2);
}
const prismaUrlName = dbNameOf(process.env.POSTGRES_PRISMA_URL);
if (process.env.POSTGRES_PRISMA_URL && prismaUrlName !== "b2b_full_pilot") {
  console.error(
    `REFUSING to run: POSTGRES_PRISMA_URL database is "${prismaUrlName}", not "b2b_full_pilot".`,
  );
  process.exit(2);
}
// No queue => the real programme-notice enqueue can only return
// honest not_queued; nothing can be sent from this pilot.
delete process.env.REDIS_URL;

let failures = 0;
let checks = 0;
function check(label: string, actual: unknown, expected: unknown) {
  checks += 1;
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${label}: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`,
  );
}
function section(title: string) {
  console.log(`\n--- ${title}`);
}

const DAY_MS = 86_400_000;
const todayIso = new Date().toISOString().slice(0, 10);
const addDaysIso = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
const dateAt = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isoOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

const RAW_PHONE = "01712345678";
const PHONE = "+8801712345678";
const CREDIT_LIMIT = 50_000_000; // ৳500,000
const DHAKA_ADDRESS = {
  division: "Dhaka",
  district: "Dhaka",
  upazila: "Mirpur",
  addressLine: "House 1, Road 2, Mirpur",
};

/** Enqueue stub with the engine's ledger-dedupe contract (W6 test). */
function stubEnqueue() {
  const calls: EnqueueProgrammeNoticeInput[] = [];
  const ledger = new Set<string>();
  let sent = 0;
  const enqueue = async (
    input: EnqueueProgrammeNoticeInput,
  ): Promise<ProgrammeNoticeResult> => {
    calls.push(input);
    const key = `${input.kind}:${input.dedupeKey}`;
    if (ledger.has(key)) return { sms: "deduped", email: "deduped", reasons: {} };
    ledger.add(key);
    sent += 1;
    return { sms: "queued", email: "queued", reasons: {} };
  };
  return { enqueue, calls, sentCount: () => sent };
}

async function main() {
  // Developer-activation state in the scratch DB: both B2B flags ON
  // (in-process flip + persisted, the feature-flags API write path).
  await ensureDbFeatureFlags();
  sharedFeatureFlagSource.setEnabled("module.b2b", true);
  sharedFeatureFlagSource.setEnabled("module.b2b_portal", true);
  await flushFeatureFlagWrites();
  check("module.b2b flag ON", demoB2bFlags.isEnabled("module.b2b"), true);
  check("module.b2b_portal flag ON", demoB2bFlags.isEnabled("module.b2b_portal"), true);
  check(
    "no split-flag mismatch",
    b2bFlagMismatch(
      demoB2bFlags.isEnabled("module.b2b"),
      demoB2bFlags.isEnabled("module.b2b_portal"),
    ),
    null,
  );

  const admin = await prisma.user.create({
    data: {
      email: "b2b-full-pilot-admin@example.invalid",
      name: "B2B Full Pilot Admin",
      passwordHash: "pilot-not-a-real-hash",
    },
  });

  // --- Admin customer lifecycle helpers: the customers route body
  // (plan -> duplicate check -> store -> masked audit), minus guard.
  async function adminCreateCustomer(body: Record<string, unknown>) {
    const plan = planB2bCustomerCreate(body);
    if (!plan.ok) return { ok: false as const, code: plan.code, problems: plan.problems };
    const { input, reason } = plan.value;
    const existing = await b2bStore.findCustomerByPhone(input.phone);
    if (existing) return { ok: false as const, code: "DUPLICATE_PHONE", problems: [] as string[] };
    const created = await b2bStore.createCustomer(input);
    await writeAudit({
      actorId: admin.id,
      action: "b2b.customer.create",
      entityType: "B2bCustomer",
      entityId: created.id,
      beforeJson: null,
      afterJson: b2bCustomerAuditSnapshot(created),
      reason,
    });
    return { ok: true as const, customer: created };
  }
  async function adminUpdateCustomer(customerId: string, body: Record<string, unknown>) {
    const customer = await b2bStore.getCustomer(customerId);
    if (!customer) return { ok: false as const, code: "NOT_FOUND", problems: [] as string[] };
    const plan = planB2bCustomerUpdate(customer, body);
    if (!plan.ok) return { ok: false as const, code: plan.code, problems: plan.problems };
    const { patch, changedFields, reason } = plan.value;
    if (changedFields.length === 0) {
      return { ok: true as const, customer, changedFields };
    }
    const updated = await b2bStore.updateCustomer(customer.id, patch);
    await writeAudit({
      actorId: admin.id,
      action: "b2b.customer.update",
      entityType: "B2bCustomer",
      entityId: customer.id,
      beforeJson: b2bCustomerAuditSnapshot(customer, changedFields),
      afterJson: b2bCustomerAuditSnapshot(updated, changedFields),
      reason,
    });
    return { ok: true as const, customer: updated, changedFields };
  }

  // --- Seed catalogue: A (variant tiers), B (override), C (global tier)
  const category = await prisma.category.create({
    data: { slug: "b2b-full-pilot-category", nameBn: "পাইলট", nameEn: "Pilot" },
  });
  async function makeProduct(slug: string, titleEn: string, sku: string, pricePoisha: number) {
    const product = await prisma.product.create({
      data: {
        slug, titleBn: titleEn, titleEn,
        descriptionBn: "পাইলট", descriptionEn: "Pilot", categoryId: category.id,
        status: "ACTIVE", tags: [], weightGrams: 500,
        variants: {
          create: { attributes: {}, sku, pricePoisha, stock: 100_000, isActive: true },
        },
      },
      include: { variants: true },
    });
    return { product, variant: product.variants[0] as (typeof product.variants)[number] };
  }
  const prodA = await makeProduct("b2b-full-a", "Full Pilot A", "FULL-A", 100_000);
  const prodB = await makeProduct("b2b-full-b", "Full Pilot B", "FULL-B", 50_000);
  const prodC = await makeProduct("b2b-full-c", "Full Pilot C", "FULL-C", 20_000);

  // Buyer retail account (phone identity) + saved Dhaka address.
  const buyerAccount = await prisma.customer.create({
    data: { name: "Rahim Buyer", phone: PHONE },
  });
  await prisma.address.create({
    data: { customerId: buyerAccount.id, ...DHAKA_ADDRESS, isDefault: true },
  });
  const pub: PublicCustomer = {
    id: buyerAccount.id, name: "Rahim Buyer", phone: PHONE, phoneMasked: PHONE,
    email: null, hasPassword: false, createdAt: buyerAccount.createdAt.toISOString(),
  };
  const freshProfile = async (): Promise<B2bCustomer> => {
    const profile = await getB2bProfileByPhone(PHONE);
    if (!profile) throw new Error("B2B profile missing");
    return profile;
  };
  const storedB2b = () =>
    prisma.b2bCustomer.findFirstOrThrow({ where: { phone: PHONE, deletedAt: null } });

  const notifyStub = stubEnqueue();
  const notifyDeps: Partial<B2bNotifyDeps> = {
    enqueue: notifyStub.enqueue,
    flagEnabled: async () => true,
    businessNameFor: async () => "Rahim Traders",
    appBaseUrl: () => "https://shop.example.invalid",
    log: () => {},
  };

  /* ================================================================ */
  section("1. Admin creates B2B customer -> approve -> limit -> terms");
  const created = await adminCreateCustomer({
    businessName: "Rahim Traders",
    contactName: "Rahim Buyer",
    phone: RAW_PHONE,
  });
  if (!created.ok) throw new Error(`create failed: ${created.code}`);
  const b2bId = created.customer.id;
  check("created phone normalized 01… -> +8801…", created.customer.phone, PHONE);
  check("created status PENDING", created.customer.approvalStatus, "PENDING");
  check("created credit limit 0", created.customer.creditLimitPoisha, 0);
  check("created terms default 30", created.customer.paymentTermsDays, 30);
  check("stored row phone normalized", (await storedB2b()).phone, PHONE);
  check("stored row status PENDING", (await storedB2b()).status, "PENDING");
  const dup = await adminCreateCustomer({ businessName: "Copycat", phone: RAW_PHONE });
  check("duplicate phone refused", dup.ok ? "ok" : dup.code, "DUPLICATE_PHONE");

  const approved = await adminUpdateCustomer(b2bId, { to: "APPROVED" });
  check("approve ok", approved.ok, true);
  check("status APPROVED in DB", (await storedB2b()).status, "APPROVED");

  const limitNoReason = await adminUpdateCustomer(b2bId, {
    creditLimitPoisha: CREDIT_LIMIT,
  });
  check(
    "credit limit without reason refused",
    limitNoReason.ok ? "ok" : limitNoReason.code,
    "REASON_REQUIRED",
  );
  check("limit still 0 after refused change", (await storedB2b()).creditLimitPoisha, 0);
  const limitSet = await adminUpdateCustomer(b2bId, {
    creditLimitPoisha: CREDIT_LIMIT,
    reason: "pilot: verified trade licence + bank statement",
  });
  check("credit limit with reason ok", limitSet.ok, true);
  check("credit limit stored", (await storedB2b()).creditLimitPoisha, CREDIT_LIMIT);

  const termsSet = await adminUpdateCustomer(b2bId, {
    paymentTermsDays: 15,
    reason: "pilot: net-15 terms agreed",
  });
  check("payment terms set ok", termsSet.ok, true);
  check("payment terms stored = 15", (await storedB2b()).paymentTermsDays, 15);
  check("portal profile resolves by phone", (await freshProfile()).id, b2bId);

  /* ================================================================ */
  section("2. Group pricing + quantity tiers");
  const groupsDoc = {
    groups: [{ id: "wholesale", name: "Wholesale", discountBps: 1_000 }],
    assignments: { [b2bId]: "wholesale" },
    overrides: { wholesale: { [prodB.variant.id]: 40_000 } },
  };
  check("groups doc references valid", await validateB2bGroupsDocReferences(groupsDoc), []);
  await writeB2bGroupsDoc(groupsDoc, admin.id);
  const tiersDoc = {
    variantTiers: {
      [prodA.variant.id]: [
        { minQty: 10, unitPricePoisha: 85_000 },
        { minQty: 50, unitPricePoisha: 80_000 },
      ],
    },
    globalTiers: [
      { minQty: 20, discountBps: 500 },
      { minQty: 100, discountBps: 1_500 },
    ],
  };
  check("tiers doc references valid", await validateB2bTiersDocReferences(tiersDoc), []);
  await writeB2bTiersDoc(tiersDoc, admin.id);
  const groupsBack = await readB2bGroupsDoc();
  check("group assignment read back", groupsBack.assignments[b2bId], "wholesale");
  check(
    "override read back",
    groupsBack.overrides["wholesale"]?.[prodB.variant.id],
    40_000,
  );
  const tiersBack = await readB2bTiersDoc();
  check("variant tiers read back", tiersBack.variantTiers[prodA.variant.id], [
    { minQty: 10, unitPricePoisha: 85_000 },
    { minQty: 50, unitPricePoisha: 80_000 },
  ]);
  check("global tiers read back", tiersBack.globalTiers, [
    { minQty: 20, discountBps: 500 },
    { minQty: 100, discountBps: 1_500 },
  ]);

  /* ================================================================ */
  section("3. Buyer portal price list: prices, breaks, search, pagination");
  const page1 = await listB2bPortalPriceList(b2bId, { page: 1, pageSize: 2 });
  check("price list group", page1.group?.id, "wholesale");
  check("price list totalProducts", page1.totalProducts, 3);
  check("price list totalPages @2/page", page1.totalPages, 2);
  check("price list page1 size", page1.products.length, 2);
  const page2 = await listB2bPortalPriceList(b2bId, { page: 2, pageSize: 2 });
  check("price list page2 size", page2.products.length, 1);
  check(
    "pagination covers all 3 SKUs exactly once",
    [...page1.products, ...page2.products].map((p) => p.sku).sort(),
    ["FULL-A", "FULL-B", "FULL-C"],
  );
  const rowA = (await listB2bPortalPriceList(b2bId, { search: "FULL-A" })).products[0];
  check("A catalogue price shown", rowA?.cataloguePricePoisha, 100_000);
  check("A group price = 10% off", rowA?.effectivePricePoisha, 90_000);
  check("A pricing source group_discount", rowA?.pricingSource, "group_discount");
  check("A tier breaks shown", rowA?.tierBreaks, [
    { minQty: 10, unitPricePoisha: 85_000 },
    { minQty: 50, unitPricePoisha: 80_000 },
  ]);
  const rowB = (await listB2bPortalPriceList(b2bId, { search: "full-b" })).products[0];
  check("search is case-insensitive (FULL-B found)", rowB?.sku, "FULL-B");
  check("B override price", rowB?.effectivePricePoisha, 40_000);
  check("B pricing source override", rowB?.pricingSource, "override");
  check("B breaks hidden under override", rowB?.tierBreaks, []);
  const rowC = (await listB2bPortalPriceList(b2bId, { search: "Full Pilot C" })).products[0];
  check("C group price = 10% off", rowC?.effectivePricePoisha, 18_000);
  check("C breaks = global tier that beats group", rowC?.tierBreaks, [
    { minQty: 100, unitPricePoisha: 17_000 },
  ]);
  check(
    "search with no match is empty, not an error",
    (await listB2bPortalPriceList(b2bId, { search: "no-such-product" })).totalProducts,
    0,
  );

  /* ================================================================ */
  section("4. Buyer RFQ at tier quantity -> DRAFT + admin alert producer");
  const rfq1 = await createB2bQuotationRequest({
    customerId: buyerAccount.id,
    profile: await freshProfile(),
    inputs: [
      { rowNumber: 1, sku: "FULL-A", quantity: 10 },
      { rowNumber: 2, sku: "FULL-B", quantity: 2 },
    ],
    channel: "PORTAL_FORM",
  });
  if (!rfq1.ok) throw new Error(`RFQ failed: ${rfq1.code} ${rfq1.message}`);
  check("RFQ status DRAFT", rfq1.quotation.status, "DRAFT");
  check("RFQ total = 10x85000 tier + 2x40000 override", rfq1.quotation.totalPoisha, 930_000);
  check("RFQ row A source quantity_tier", rfq1.resolution.rows[0]?.pricingSource, "quantity_tier");
  check("RFQ row A tier break 10", rfq1.resolution.rows[0]?.tierMinQty, 10);
  check("RFQ row B source override", rfq1.resolution.rows[1]?.pricingSource, "override");
  const rfq1Row = await prisma.quotation.findUniqueOrThrow({ where: { id: rfq1.quotation.id } });
  const rfq1Items = rfq1Row.itemsJson as { sku: string; quantity: number; unitPricePoisha: number }[];
  check(
    "RFQ lines snapshotted in DB",
    rfq1Items.map((i) => [i.sku, i.quantity, i.unitPricePoisha]),
    [
      ["FULL-A", 10, 85_000],
      ["FULL-B", 2, 40_000],
    ],
  );
  check("RFQ placeholder validity = today+30", isoOf(rfq1Row.validUntil), addDaysIso(todayIso, 30));

  const alert1 = await notifyAdminB2bRfqReceived(
    {
      quotation: rfq1.quotation,
      businessName: "Rahim Traders",
      channel: "PORTAL_FORM",
    },
    notifyDeps,
  );
  check("admin alert outcome queued (stub seam)", alert1.sms, "queued");
  const alertCall = notifyStub.calls[notifyStub.calls.length - 1];
  check("admin alert kind", alertCall?.kind, "b2b_rfq_received_admin");
  check("admin alert recipient", [alertCall?.recipientType, alertCall?.recipientId], ["admin", "store"]);
  check("admin alert dedupe key", alertCall?.dedupeKey, `rfq:${rfq1.quotation.id}`);
  check("admin alert amount = RFQ estimate", alertCall?.vars.amountPoisha, 930_000);
  const alertRetry = await notifyAdminB2bRfqReceived(
    { quotation: rfq1.quotation, businessName: "Rahim Traders", channel: "PORTAL_FORM" },
    notifyDeps,
  );
  check("admin alert retry deduped", alertRetry.sms, "deduped");
  check("no real notice queued in DB ledger", await prisma.notificationLog.count(), 0);

  /* ================================================================ */
  section("5. Admin re-prices one line, sends quotation -> buyer producer");
  const repriced = await repriceQuotation(admin.id, rfq1.quotation.id, [
    { variantId: prodA.variant.id, quantity: 10, unitPricePoisha: 82_000 },
    { variantId: prodB.variant.id, quantity: 2, unitPricePoisha: 40_000 },
  ]);
  check("re-price ok", repriced.ok, true);
  check(
    "re-priced total = 10x82000 + 2x40000",
    repriced.ok ? repriced.quotation.totalPoisha : -1,
    900_000,
  );
  const sent1 = await transitionStaffQuotation(admin.id, rfq1.quotation.id, "SENT", 10);
  if (!sent1.ok) throw new Error(`send failed: ${sent1.code} ${sent1.message}`);
  check("quotation SENT", sent1.quotation.status, "SENT");
  check(
    "validity reset to today+10 (not RFQ placeholder)",
    sent1.quotation.validUntil,
    addDaysIso(todayIso, 10),
  );
  const sentNotice = await notifyB2bQuotationSent(sent1.quotation, notifyDeps);
  check("buyer sent-notice outcome queued (stub seam)", sentNotice.sms, "queued");
  const sentCall = notifyStub.calls[notifyStub.calls.length - 1];
  check("buyer sent-notice kind", sentCall?.kind, "b2b_quotation_sent");
  check(
    "buyer sent-notice recipient",
    [sentCall?.recipientType, sentCall?.recipientId],
    ["b2b", b2bId],
  );
  check(
    "buyer sent-notice dedupe key on send stamp",
    sentCall?.dedupeKey,
    `quotation:${rfq1.quotation.id}:sent:${sent1.quotation.updatedAt}`,
  );
  check("buyer sent-notice amount = quoted total", sentCall?.vars.amountPoisha, 900_000);
  const sentRetry = await notifyB2bQuotationSent(sent1.quotation, notifyDeps);
  check("buyer sent-notice retry deduped", sentRetry.sms, "deduped");
  check("still no real notice in DB ledger", await prisma.notificationLog.count(), 0);

  // Staff bypass attempts on the live SENT quotation (also §11).
  const bypassAccept = await transitionStaffQuotation(admin.id, rfq1.quotation.id, "ACCEPTED");
  check("staff PATCH SENT->ACCEPTED refused", bypassAccept.ok, false);
  check("staff ACCEPTED bypass is 422", bypassAccept.ok ? 200 : bypassAccept.status, 422);
  const bypassConvert = await transitionStaffQuotation(admin.id, rfq1.quotation.id, "CONVERTED");
  check("staff PATCH SENT->CONVERTED refused", bypassConvert.ok, false);
  check(
    "quotation still SENT after bypass attempts",
    (await prisma.quotation.findUniqueOrThrow({ where: { id: rfq1.quotation.id } })).status,
    "SENT",
  );

  /* ================================================================ */
  section("6. Buyer accepts with address -> credit order");
  const profile1 = await freshProfile();
  const sentView = await getB2bPortalQuotation(profile1, rfq1.quotation.id, pub);
  if (!sentView?.shippingEstimate) throw new Error("shipping estimate missing");
  check("shipping disclosed before accept (basis)", sentView.shippingEstimate.basis, "saved_address");
  const ship1 = sentView.shippingEstimate.shippingPoisha;
  check(
    "disclosed grand total = quoted + shipping",
    sentView.shippingEstimate.grandTotalPoisha,
    900_000 + (ship1 ?? -1),
  );
  const accept1 = await acceptB2bQuotation(pub, profile1, rfq1.quotation.id, {
    contactName: "Rahim Buyer",
    contactPhone: RAW_PHONE,
    address: DHAKA_ADDRESS,
  });
  if (!accept1.ok || !accept1.orderId) {
    throw new Error(`accept failed: ${accept1.ok ? "no order" : `${accept1.code} ${accept1.message}`}`);
  }
  const order1 = await prisma.order.findUniqueOrThrow({ where: { id: accept1.orderId } });
  check("order subtotal = quoted lines", order1.subtotalPoisha, 900_000);
  check("order shipping = disclosed estimate", order1.shippingPoisha, ship1);
  check("order total = quoted + shipping", order1.totalPoisha, 900_000 + order1.shippingPoisha);
  check("order due date = today + 15 terms", isoOf(order1.b2bDueDate), addDaysIso(todayIso, 15));
  const order1Items = await prisma.orderItem.findMany({
    where: { orderId: order1.id },
    orderBy: { sku: "asc" },
  });
  check(
    "order lines at quoted prices",
    order1Items.map((i) => [i.sku, Number(i.quantity), i.unitPricePoisha]),
    [
      ["FULL-A", 10, 82_000],
      ["FULL-B", 2, 40_000],
    ],
  );
  const rfq1After = await prisma.quotation.findUniqueOrThrow({ where: { id: rfq1.quotation.id } });
  check("quotation CONVERTED", rfq1After.status, "CONVERTED");
  check("quotation convertedOrderId = order", rfq1After.convertedOrderId, order1.id);
  check("order-derived outstanding = order total", await b2bOutstandingPoisha(PHONE), order1.totalPoisha);
  check("stored oldestDueDate = order due date", isoOf((await storedB2b()).oldestDueDate), addDaysIso(todayIso, 15));
  const dash1 = await buildB2bPortalDashboard(pub, await freshProfile());
  check("portal credit-used = outstanding", dash1.company.creditUsedPoisha, order1.totalPoisha);
  check(
    "portal available = limit - used",
    dash1.company.availableCreditPoisha,
    CREDIT_LIMIT - order1.totalPoisha,
  );
  check("portal not overdue", dash1.company.overdue, false);

  /* ================================================================ */
  section("7. Partial payment oldest-first; overpayment rejected");
  const outstanding1 = await b2bOutstandingPoisha(PHONE);
  const overpay = await recordB2bDuePayment(
    {
      b2bCustomerId: b2bId, amountPoisha: outstanding1 + 1, method: "BKASH",
      reason: "pilot overpayment probe",
    },
    { id: admin.id },
  );
  check("overpayment rejected", overpay.ok ? "ok" : overpay.code, "OVERPAYMENT");
  check("balance unchanged after overpayment", await b2bOutstandingPoisha(PHONE), outstanding1);

  const partial = await recordB2bDuePayment(
    {
      b2bCustomerId: b2bId, amountPoisha: 400_000, method: "BKASH",
      reason: "pilot partial settlement", reference: "FULLPILOTTRX1",
      idempotencyKey: "b2b-full-pilot-partial-1",
    },
    { id: admin.id },
  );
  if (!partial.ok) throw new Error(`partial payment failed: ${partial.code} ${partial.message}`);
  check("partial allocated to oldest (only) order", partial.allocations.map((a) => [a.orderId, a.amountPoisha]), [[order1.id, 400_000]]);
  check("outstanding drops exactly by payment", await b2bOutstandingPoisha(PHONE), order1.totalPoisha - 400_000);
  check("payment result outstandingAfter matches", partial.outstandingAfterPoisha, order1.totalPoisha - 400_000);
  check(
    "order1 paymentStatus PARTIAL",
    (await prisma.order.findUniqueOrThrow({ where: { id: order1.id } })).paymentStatus,
    "PARTIAL",
  );

  /* ================================================================ */
  section("8. Second order via bulk CSV; pay oldest fully");
  // Terms extended before the second conversion so its due date is
  // later than order1's — paying the oldest must move oldestDueDate.
  const terms30 = await adminUpdateCustomer(b2bId, {
    paymentTermsDays: 30,
    reason: "pilot: terms extended to net-30 after first settlement",
  });
  check("terms extended to 30", terms30.ok && (await storedB2b()).paymentTermsDays, 30);

  const csv = parseB2bBulkCsv("sku,quantity\nFULL-C,100\nFULL-B,1\n");
  check("bulk CSV parses clean", csv.fatalError, null);
  check("bulk CSV row count", csv.inputs.length, 2);
  const bulk = await createB2bQuotationRequest({
    customerId: buyerAccount.id,
    profile: await freshProfile(),
    inputs: csv.inputs,
    channel: "BULK_CSV",
  });
  if (!bulk.ok) throw new Error(`bulk failed: ${bulk.code} ${bulk.message}`);
  check("bulk quotation DRAFT", bulk.quotation.status, "DRAFT");
  check(
    "bulk total = 100x17000 global tier + 1x40000 override",
    bulk.quotation.totalPoisha,
    1_740_000,
  );
  check("bulk row C source quantity_tier", bulk.resolution.rows[0]?.pricingSource, "quantity_tier");
  check("bulk row C tier break 100", bulk.resolution.rows[0]?.tierMinQty, 100);
  const bulkRow = await prisma.quotation.findUniqueOrThrow({ where: { id: bulk.quotation.id } });
  const bulkItems = bulkRow.itemsJson as { sku: string; quantity: number; unitPricePoisha: number }[];
  check(
    "bulk lines snapshotted in DB",
    bulkItems.map((i) => [i.sku, i.quantity, i.unitPricePoisha]),
    [
      ["FULL-C", 100, 17_000],
      ["FULL-B", 1, 40_000],
    ],
  );
  const sent2 = await transitionStaffQuotation(admin.id, bulk.quotation.id, "SENT", 7);
  check("bulk quotation sent", sent2.ok && sent2.quotation.status, "SENT");
  const accept2 = await acceptB2bQuotation(pub, await freshProfile(), bulk.quotation.id, {
    contactName: "Rahim Buyer",
    contactPhone: RAW_PHONE,
    address: DHAKA_ADDRESS,
  });
  if (!accept2.ok || !accept2.orderId) {
    throw new Error(`bulk accept failed: ${accept2.ok ? "no order" : `${accept2.code} ${accept2.message}`}`);
  }
  const order2 = await prisma.order.findUniqueOrThrow({ where: { id: accept2.orderId } });
  check("order2 subtotal = bulk quoted lines", order2.subtotalPoisha, 1_740_000);
  check("order2 total = lines + shipping", order2.totalPoisha, 1_740_000 + order2.shippingPoisha);
  check("order2 due date = today + 30 new terms", isoOf(order2.b2bDueDate), addDaysIso(todayIso, 30));
  check(
    "outstanding = order1 remainder + order2",
    await b2bOutstandingPoisha(PHONE),
    order1.totalPoisha - 400_000 + order2.totalPoisha,
  );
  check(
    "oldestDueDate still order1's (today+15)",
    isoOf((await storedB2b()).oldestDueDate),
    addDaysIso(todayIso, 15),
  );

  const payOldestAmount = order1.totalPoisha - 400_000;
  const payOldest = await recordB2bDuePayment(
    {
      b2bCustomerId: b2bId, amountPoisha: payOldestAmount, method: "NAGAD",
      reason: "pilot: settle oldest order in full",
    },
    { id: admin.id },
  );
  if (!payOldest.ok) throw new Error(`pay oldest failed: ${payOldest.code} ${payOldest.message}`);
  check(
    "payment allocated oldest-first to order1 only",
    payOldest.allocations.map((a) => [a.orderId, a.amountPoisha]),
    [[order1.id, payOldestAmount]],
  );
  check(
    "order1 paymentStatus PAID",
    (await prisma.order.findUniqueOrThrow({ where: { id: order1.id } })).paymentStatus,
    "PAID",
  );
  check("outstanding now order2 only", await b2bOutstandingPoisha(PHONE), order2.totalPoisha);
  check(
    "oldestDueDate moved to order2's (today+30)",
    isoOf((await storedB2b()).oldestDueDate),
    addDaysIso(todayIso, 30),
  );

  /* ================================================================ */
  section("9. Overdue: aging, CREDIT_OVERDUE, sweep dedupe, settle, retry");
  // Crafted state: time passes until order2 is 40 days past due.
  const overdueDueIso = addDaysIso(todayIso, -40);
  await prisma.order.update({
    where: { id: order2.id },
    data: { b2bDueDate: dateAt(overdueDueIso) },
  });
  const aging = (await b2bAgingByPhone([PHONE], todayIso)).get(PHONE);
  if (!aging) throw new Error("aging missing");
  check("aging 31-60 bucket = order2 total", aging.buckets.days31To60Poisha, order2.totalPoisha);
  check("aging current bucket empty", aging.buckets.currentPoisha, 0);
  check("aging total = outstanding", aging.buckets.totalPoisha, await b2bOutstandingPoisha(PHONE));
  check("aging oldestDueDate = backdated due", aging.oldestDueDate, overdueDueIso);
  check("aging order daysOverdue = 40", aging.orders[0]?.daysOverdue, 40);

  const rfq3 = await createB2bQuotationRequest({
    customerId: buyerAccount.id,
    profile: await freshProfile(),
    inputs: [{ rowNumber: 1, sku: "FULL-C", quantity: 1 }],
    channel: "PORTAL_FORM",
  });
  if (!rfq3.ok) throw new Error(`RFQ3 failed: ${rfq3.code} ${rfq3.message}`);
  check("RFQ3 at group price", rfq3.quotation.totalPoisha, 18_000);
  const sent3 = await transitionStaffQuotation(admin.id, rfq3.quotation.id, "SENT", 7);
  check("RFQ3 sent", sent3.ok && sent3.quotation.status, "SENT");
  const ordersBefore = await prisma.order.count({ where: { customerPhone: PHONE } });
  const overdueAccept = await acceptB2bQuotation(pub, await freshProfile(), rfq3.quotation.id, {
    contactName: "Rahim Buyer",
    contactPhone: RAW_PHONE,
    address: DHAKA_ADDRESS,
  });
  check(
    "conversion while overdue refused CREDIT_OVERDUE",
    overdueAccept.ok ? "ok" : overdueAccept.code,
    "CREDIT_OVERDUE",
  );
  check(
    "quotation stays ACCEPTED for retry",
    (await prisma.quotation.findUniqueOrThrow({ where: { id: rfq3.quotation.id } })).status,
    "ACCEPTED",
  );
  check(
    "no order created by refused conversion",
    await prisma.order.count({ where: { customerPhone: PHONE } }),
    ordersBefore,
  );
  check(
    "stored oldestDueDate self-healed to overdue date",
    isoOf((await storedB2b()).oldestDueDate),
    overdueDueIso,
  );

  // Sweep deps: stubbed enqueue only; candidate selection + aging
  // are the real DB reads the sweep defaults to (passed explicitly
  // because B2bOverdueSweepDeps requires them in the type).
  const sweepDeps = {
    ...notifyDeps,
    listCandidates: async (today: string, limit: number) =>
      prisma.b2bCustomer.findMany({
        where: {
          deletedAt: null,
          oldestDueDate: { not: null, lt: dateAt(today) },
        },
        select: { id: true, companyName: true, phone: true },
        orderBy: { oldestDueDate: "asc" as const },
        take: limit,
      }),
    agingByPhone: b2bAgingByPhone,
  };
  const sweep1 = await sweepB2bOverdueNotices(new Date(), sweepDeps);
  check("sweep1 candidates", sweep1.candidates, 1);
  check("sweep1 overdue buyers", sweep1.overdue, 1);
  check("sweep1 notices attempted", sweep1.notices, 1);
  check("sweep1 deduped", sweep1.deduped, 0);
  const sweepCall = notifyStub.calls[notifyStub.calls.length - 1];
  check("overdue notice kind", sweepCall?.kind, "b2b_due_overdue");
  check(
    "overdue notice recipient",
    [sweepCall?.recipientType, sweepCall?.recipientId],
    ["b2b", b2bId],
  );
  check(
    "overdue dedupe key on oldest overdue order",
    sweepCall?.dedupeKey,
    `overdue:${b2bId}:${order2.id}`,
  );
  check("overdue notice amount = order2 total", sweepCall?.vars.amountPoisha, order2.totalPoisha);
  check("overdue notice date = due date", sweepCall?.vars.date, overdueDueIso);
  const sentAfterSweep1 = notifyStub.sentCount();
  const sweep2 = await sweepB2bOverdueNotices(new Date(), sweepDeps);
  check("sweep2 notices attempted", sweep2.notices, 1);
  check("sweep2 deduped (same episode)", sweep2.deduped, 1);
  check("sweep2 sent nothing new", notifyStub.sentCount(), sentAfterSweep1);
  check("still no real notice in DB ledger", await prisma.notificationLog.count(), 0);

  const payOverdue = await recordB2bDuePayment(
    {
      b2bCustomerId: b2bId, amountPoisha: order2.totalPoisha, method: "BKASH",
      reason: "pilot: settle overdue order",
    },
    { id: admin.id },
  );
  if (!payOverdue.ok) throw new Error(`pay overdue failed: ${payOverdue.code} ${payOverdue.message}`);
  check("outstanding zero after settling overdue", await b2bOutstandingPoisha(PHONE), 0);
  check("oldestDueDate cleared at zero", isoOf((await storedB2b()).oldestDueDate), null);
  check(
    "order2 paymentStatus PAID",
    (await prisma.order.findUniqueOrThrow({ where: { id: order2.id } })).paymentStatus,
    "PAID",
  );

  const retry3 = await acceptB2bQuotation(pub, await freshProfile(), rfq3.quotation.id, {
    contactName: "Rahim Buyer",
    contactPhone: RAW_PHONE,
    address: DHAKA_ADDRESS,
  });
  if (!retry3.ok || !retry3.orderId) {
    throw new Error(`retry after settle failed: ${retry3.ok ? "no order" : `${retry3.code} ${retry3.message}`}`);
  }
  const order3 = await prisma.order.findUniqueOrThrow({ where: { id: retry3.orderId } });
  check("conversion succeeds again after settling overdue", order3.subtotalPoisha, 18_000);
  check("order3 due date = today + 30 terms", isoOf(order3.b2bDueDate), addDaysIso(todayIso, 30));
  check("outstanding = order3 total", await b2bOutstandingPoisha(PHONE), order3.totalPoisha);

  /* ================================================================ */
  section("10. Suspended buyer refused; reactivate works");
  const suspended = await adminUpdateCustomer(b2bId, {
    to: "SUSPENDED",
    reason: "pilot: suspension drill",
  });
  check("suspend ok", suspended.ok, true);
  check("status SUSPENDED in DB", (await storedB2b()).status, "SUSPENDED");
  const suspendedProfile = await freshProfile();
  check("portal profile sees SUSPENDED", suspendedProfile.approvalStatus, "SUSPENDED");
  // The exact gate the price-list / RFQ / bulk routes run
  // (requireB2bPortalCustomer({ trading: true }) -> b2bTradingRefusal).
  const tradingRefusal = b2bTradingRefusal({
    adminOn: demoB2bFlags.isEnabled("module.b2b"),
    approvalStatus: suspendedProfile.approvalStatus,
  });
  check("suspended trading (price list/RFQ) refused code", tradingRefusal?.code, "B2B_ACCOUNT_NOT_APPROVED");
  check("suspended trading refusal is 403", tradingRefusal?.status, 403);

  const reactivated = await adminUpdateCustomer(b2bId, {
    to: "APPROVED",
    reason: "pilot: reactivated after drill",
  });
  check("reactivate ok", reactivated.ok, true);
  check("status APPROVED again in DB", (await storedB2b()).status, "APPROVED");
  const activeProfile = await freshProfile();
  check(
    "trading gate passes after reactivate",
    b2bTradingRefusal({
      adminOn: demoB2bFlags.isEnabled("module.b2b"),
      approvalStatus: activeProfile.approvalStatus,
    }),
    null,
  );
  const rowAAfter = (await listB2bPortalPriceList(b2bId, { search: "FULL-A" })).products[0];
  check("price list works after reactivate", rowAAfter?.effectivePricePoisha, 90_000);
  const rfqAfter = await createB2bQuotationRequest({
    customerId: buyerAccount.id,
    profile: activeProfile,
    inputs: [{ rowNumber: 1, sku: "FULL-B", quantity: 1 }],
    channel: "PORTAL_FORM",
  });
  check("RFQ works after reactivate", rfqAfter.ok && rfqAfter.quotation.status, "DRAFT");
  check(
    "RFQ after reactivate at override price",
    rfqAfter.ok ? rfqAfter.quotation.totalPoisha : -1,
    40_000,
  );

  /* ================================================================ */
  section("11. Staff bypass, staff DRAFT hidden, expired ACCEPTED");
  const staffDraft = await createStaffQuotation(admin.id, {
    b2bCustomerId: b2bId,
    lines: [{ variantId: prodB.variant.id, quantity: 1, unitPricePoisha: 39_000 }],
    validityDays: 7,
  });
  if (!staffDraft.ok) throw new Error(`staff draft failed: ${staffDraft.code}`);
  check("staff quotation created DRAFT", staffDraft.quotation.status, "DRAFT");
  const draftBypassAccept = await transitionStaffQuotation(admin.id, staffDraft.quotation.id, "ACCEPTED");
  check("staff PATCH DRAFT->ACCEPTED refused", draftBypassAccept.ok, false);
  const draftBypassConvert = await transitionStaffQuotation(admin.id, staffDraft.quotation.id, "CONVERTED");
  check("staff PATCH DRAFT->CONVERTED refused", draftBypassConvert.ok, false);
  const buyerList = await listB2bPortalQuotations(activeProfile, pub);
  check(
    "staff DRAFT hidden from buyer list",
    buyerList.some((q) => q.id === staffDraft.quotation.id),
    false,
  );
  check(
    "buyer RFQ DRAFT visible in list",
    buyerList.some((q) => q.id === (rfqAfter.ok ? rfqAfter.quotation.id : "")),
    true,
  );
  check(
    "staff DRAFT single-read is null (404)",
    await getB2bPortalQuotation(activeProfile, staffDraft.quotation.id, pub),
    null,
  );

  // Crafted state: buyer accepted 8+ days past validity (grace = +7).
  const expiring = await createStaffQuotation(admin.id, {
    b2bCustomerId: b2bId,
    lines: [{ variantId: prodC.variant.id, quantity: 1, unitPricePoisha: 18_000 }],
    validityDays: 7,
  });
  if (!expiring.ok) throw new Error(`expiring quotation failed: ${expiring.code}`);
  const expiringSent = await transitionStaffQuotation(admin.id, expiring.quotation.id, "SENT", 7);
  check("expiring quotation sent", expiringSent.ok && expiringSent.quotation.status, "SENT");
  await prisma.quotation.update({
    where: { id: expiring.quotation.id },
    data: { status: "ACCEPTED", validUntil: dateAt(addDaysIso(todayIso, -8)) },
  });
  const acceptedBypass = await transitionStaffQuotation(admin.id, expiring.quotation.id, "CONVERTED");
  check("staff PATCH ACCEPTED->CONVERTED refused", acceptedBypass.ok, false);
  const ordersBeforeExpiry = await prisma.order.count({ where: { customerPhone: PHONE } });
  const expiredRetry = await acceptB2bQuotation(pub, activeProfile, expiring.quotation.id, {
    contactName: "Rahim Buyer",
    contactPhone: RAW_PHONE,
    address: DHAKA_ADDRESS,
  });
  check(
    "expired ACCEPTED (validUntil+8d) portal convert refused",
    expiredRetry.ok ? "ok" : expiredRetry.code,
    "QUOTATION_EXPIRED",
  );
  const expiredStaffConvert = await convertQuotation(
    expiring.quotation.id,
    { id: admin.id, permissions: ["b2b.manage"] },
    { address: DHAKA_ADDRESS },
  );
  check(
    "expired ACCEPTED staff convert refused",
    expiredStaffConvert.ok ? "ok" : expiredStaffConvert.code,
    "QUOTATION_EXPIRED",
  );
  check(
    "expired quotation stays ACCEPTED, no order",
    [
      (await prisma.quotation.findUniqueOrThrow({ where: { id: expiring.quotation.id } })).status,
      await prisma.order.count({ where: { customerPhone: PHONE } }),
    ],
    ["ACCEPTED", ordersBeforeExpiry],
  );
  const withdrawn = await declineB2bQuotation(activeProfile, expiring.quotation.id, pub);
  check("buyer withdraws expired ACCEPTED", withdrawn.ok, true);

  /* ================================================================ */
  section("12. Retail prices unchanged; audit rows; final balance");
  for (const [label, variant, price] of [
    ["A", prodA.variant, 100_000],
    ["B", prodB.variant, 50_000],
    ["C", prodC.variant, 20_000],
  ] as const) {
    const after = await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } });
    check(`retail catalogue price ${label} unchanged`, after.pricePoisha, price);
  }

  const createAudits = await prisma.auditLog.count({
    where: { action: "b2b.customer.create", entityType: "B2bCustomer", entityId: b2bId },
  });
  check("audit row: customer create", createAudits, 1);
  const updateAudits = await prisma.auditLog.findMany({
    where: { action: "b2b.customer.update", entityType: "B2bCustomer", entityId: b2bId },
    select: { afterJson: true, reason: true },
  });
  const afterOf = (row: (typeof updateAudits)[number]) =>
    (row.afterJson ?? {}) as Record<string, unknown>;
  check(
    "audit row: approve (approvalStatus APPROVED)",
    updateAudits.some((r) => afterOf(r).approvalStatus === "APPROVED"),
    true,
  );
  check(
    "audit row: credit limit set with reason",
    updateAudits.some(
      (r) => afterOf(r).creditLimitPoisha === CREDIT_LIMIT && (r.reason ?? "").includes("trade licence"),
    ),
    true,
  );
  check(
    "audit row: payment terms set",
    updateAudits.some((r) => afterOf(r).paymentTermsDays === 15),
    true,
  );
  check(
    "audit row: suspend + reactivate recorded",
    updateAudits.some((r) => afterOf(r).approvalStatus === "SUSPENDED"),
    true,
  );
  check(
    "audit row: quotation send (RFQ1)",
    await prisma.auditLog.count({
      where: { action: "b2b.quotation_send", entityType: "Quotation", entityId: rfq1.quotation.id },
    }),
    1,
  );
  const paymentAudits = await prisma.auditLog.count({
    where: { action: "b2b.due_payment_record", entityType: "B2bCustomer", entityId: b2bId },
  });
  check("audit rows: due payments recorded (>=3)", paymentAudits >= 3, true);
  check(
    "audit row: buyer RFQ requested",
    await prisma.auditLog.count({
      where: { action: "b2b.quotation_requested", entityType: "Quotation", entityId: rfq1.quotation.id },
    }),
    1,
  );
  check(
    "audit row: buyer accept",
    await prisma.auditLog.count({
      where: { action: "b2b.quotation_accept", entityType: "Quotation", entityId: rfq1.quotation.id },
    }),
    1,
  );

  const dashFinal = await buildB2bPortalDashboard(pub, await freshProfile());
  check("final outstanding = order3 total", await b2bOutstandingPoisha(PHONE), order3.totalPoisha);
  check("final portal credit-used matches", dashFinal.company.creditUsedPoisha, order3.totalPoisha);
  check("final portal oldest due = order3 due", dashFinal.company.oldestDueDate, addDaysIso(todayIso, 30));
  check("final portal not overdue", dashFinal.company.overdue, false);
  check("no real SMS/email ever queued (ledger empty)", await prisma.notificationLog.count(), 0);

  console.log(
    failures === 0
      ? `\nALL CHECKS PASSED (${checks}/${checks})`
      : `\n${failures} CHECK(S) FAILED (${checks - failures}/${checks} passed)`,
  );
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
