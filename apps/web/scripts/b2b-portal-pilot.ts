/**
 * W5 pilot — B2B buyer portal completion.
 * B2B full-ready programme, 2026-12-11 (audit High #5, Medium
 * #13/#14/#15/#16 + per-order due date).
 *
 * Real-DB, real-domain-function pilot. It REFUSES to run unless
 * DATABASE_URL's database name is exactly `b2b_w5_pilot`. Never
 * point it at production/bice or the dev `advance_ecommerce` DB.
 *
 *   sudo pg_ctlcluster 16 main start
 *   sudo -u postgres dropdb --if-exists b2b_w5_pilot
 *   sudo -u postgres createdb b2b_w5_pilot
 *   cd ~/workspace/advance-ecommerce
 *   set -a; . apps/web/.env.local; set +a
 *   SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\?|$)#\1b2b_w5_pilot\2#')
 *   (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *      PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *      npx --yes prisma@5.22.0 migrate deploy)
 *   cd apps/web
 *   env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *     ./node_modules/.bin/tsx scripts/b2b-portal-pilot.ts
 *
 * Journey asserted (read back from the DB / portal read models):
 *   staff DRAFT hidden (list + single-read), buyer RFQ DRAFT visible;
 *   other company's quotation reads null (404 isolation);
 *   SENT quotation discloses shipping estimate + grand total on the
 *   saved-address basis; accept over the credit limit refuses with
 *   taka (not poisha) amounts and leaves ACCEPTED + expiry date;
 *   limit raised -> retry-convert with the address form succeeds,
 *   order shipping == estimate, order total == estimated grand;
 *   SENT decline and ACCEPTED withdraw both land REJECTED + audited;
 *   ACCEPTED past validUntil+7 reads EXPIRED and retry is refused,
 *   boundary day (validUntil+7 == today) still retryable-state;
 *   no-address buyer gets an honest shipping range, ADDRESS_REQUIRED
 *   strand then retry-with-address succeeds;
 *   portal order carries b2bDueDate, overdue badge state, invoice
 *   URL (route target + ownership + invoice data) and track URL.
 */
import { existsSync } from "node:fs";
import { prisma } from "@advance-ecommerce/db";
import {
  acceptB2bQuotation,
  b2bAcceptedExpiresAt,
  buildB2bPortalDashboard,
  declineB2bQuotation,
  estimateB2bQuotationShipping,
  getB2bPortalQuotation,
  getB2bProfileByPhone,
  listB2bPortalQuotations,
} from "../src/b2b/portal";
import { createB2bQuotationRequest } from "../src/b2b/requests";
import { buildInvoiceData } from "../src/pdf/invoice-data";
import type { PublicCustomer } from "../src/customer-auth/auth";

const dbName = (() => {
  try {
    return new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "");
  } catch {
    return "";
  }
})();
if (dbName !== "b2b_w5_pilot") {
  console.error(`REFUSING to run: DATABASE_URL database is "${dbName}", not "b2b_w5_pilot".`);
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

const PHONE = "+8801712345678";
const PHONE2 = "+8801812345678";
const PHONE3 = "+8801912345678";

async function main() {
  // --- Pure: accepted-expiry arithmetic
  check("expiry = validUntil + 7d", b2bAcceptedExpiresAt("2026-12-20", "2026-12-11T00:00:00Z"), "2026-12-27");
  check("expiry falls back to updatedAt + 7d", b2bAcceptedExpiresAt("", "2026-12-11T10:00:00Z"), "2026-12-18");

  // --- Seed catalogue + buyers
  const category = await prisma.category.create({
    data: { slug: "w5-pilot-category", nameBn: "পাইলট", nameEn: "Pilot" },
  });
  const product = await prisma.product.create({
    data: {
      slug: "w5-pilot-product", titleBn: "পাইলট পণ্য", titleEn: "Pilot Product",
      descriptionBn: "পাইলট", descriptionEn: "Pilot", categoryId: category.id,
      status: "ACTIVE", tags: [], weightGrams: 500,
      variants: {
        create: { attributes: {}, sku: "W5-PILOT-1", pricePoisha: 100_000, stock: 500, isActive: true },
      },
    },
    include: { variants: true },
  });
  const variant = product.variants[0];

  async function makeBuyer(phone: string, name: string, creditLimitPoisha: number, withAddress: boolean) {
    const customer = await prisma.customer.create({ data: { name, phone } });
    if (withAddress) {
      await prisma.address.create({
        data: {
          customerId: customer.id, division: "Dhaka", district: "Dhaka",
          upazila: "Mirpur", addressLine: "House 1, Road 2, Mirpur", isDefault: true,
        },
      });
    }
    const b2b = await prisma.b2bCustomer.create({
      data: {
        companyName: `${name} Traders`, contactName: name, phone,
        creditLimitPoisha, paymentTermsDays: 30, status: "APPROVED",
      },
    });
    const pub: PublicCustomer = {
      id: customer.id, name, phone, phoneMasked: phone,
      email: null, hasPassword: false, createdAt: customer.createdAt.toISOString(),
    };
    const profile = await getB2bProfileByPhone(phone);
    if (!profile) throw new Error(`profile missing for ${phone}`);
    return { customer, b2b, pub, profile };
  }

  const buyer = await makeBuyer(PHONE, "Pilot Buyer", 50_000, true);
  const other = await makeBuyer(PHONE2, "Other Buyer", 10_000_000, false);
  const noAddr = await makeBuyer(PHONE3, "No Address Buyer", 10_000_000, false);

  async function makeQuotation(
    b2bCustomerId: string, status: string, unitPricePoisha: number, validUntilIso: string,
  ) {
    return prisma.quotation.create({
      data: {
        b2bCustomerId,
        itemsJson: [{
          variantId: variant.id, sku: variant.sku, productName: "Pilot Product",
          quantity: 1, unitPricePoisha,
        }],
        totalPoisha: unitPricePoisha,
        status,
        validUntil: dateAt(validUntilIso),
      },
    });
  }
  const dhakaAddress = {
    division: "Dhaka", district: "Dhaka", upazila: "Mirpur",
    addressLine: "House 1, Road 2, Mirpur",
  };

  // --- Medium #13: staff DRAFT hidden, RFQ DRAFT visible, isolation
  const staffDraft = await makeQuotation(buyer.b2b.id, "DRAFT", 90_000, addDaysIso(todayIso, 7));
  const rfq = await createB2bQuotationRequest({
    customerId: buyer.customer.id, profile: buyer.profile,
    inputs: [{ rowNumber: 1, sku: "W5-PILOT-1", quantity: 2 }],
    channel: "PORTAL_FORM",
  });
  if (!rfq.ok) throw new Error(`RFQ failed: ${rfq.code} ${rfq.message}`);
  const otherSent = await makeQuotation(other.b2b.id, "SENT", 80_000, addDaysIso(todayIso, 7));

  let listed = await listB2bPortalQuotations(buyer.profile, buyer.pub);
  check("staff DRAFT hidden from list", listed.some((q) => q.id === staffDraft.id), false);
  const rfqListed = listed.find((q) => q.id === rfq.quotation.id);
  check("RFQ DRAFT visible in list", rfqListed?.status, "DRAFT");
  check("RFQ DRAFT effective DRAFT (under review)", rfqListed?.effectiveStatus, "DRAFT");
  check("staff DRAFT single-read is null (404)",
    await getB2bPortalQuotation(buyer.profile, staffDraft.id, buyer.pub), null);
  check("other company's quotation is null (404)",
    await getB2bPortalQuotation(buyer.profile, otherSent.id, buyer.pub), null);
  check("accept on staff DRAFT is 404",
    (await acceptB2bQuotation(buyer.pub, buyer.profile, staffDraft.id, { address: dhakaAddress })).httpStatus, 404);

  // --- Medium #15 + High #5: shipping disclosed, credit refusal, retry
  const sent = await makeQuotation(buyer.b2b.id, "SENT", 100_000, addDaysIso(todayIso, 7));
  const sentView = await getB2bPortalQuotation(buyer.profile, sent.id, buyer.pub);
  if (!sentView?.shippingEstimate) throw new Error("shipping estimate missing");
  check("estimate basis is saved address", sentView.shippingEstimate.basis, "saved_address");
  check("estimate district is Dhaka", sentView.shippingEstimate.district, "Dhaka");
  const estShipping = sentView.shippingEstimate.shippingPoisha;
  check("grand estimate = lines + shipping",
    sentView.shippingEstimate.grandTotalPoisha,
    sentView.linesSubtotalPoisha + (estShipping ?? -1));

  const refused = await acceptB2bQuotation(buyer.pub, buyer.profile, sent.id, {
    contactName: "Pilot Buyer", contactPhone: "01712345678", address: dhakaAddress,
  });
  check("accept over limit refused", refused.ok ? "ok" : refused.code, "CREDIT_LIMIT_EXCEEDED");
  check("refusal message uses taka sign", !refused.ok && refused.message.includes("৳"), true);
  check("refusal message has no raw poisha",
    !refused.ok && !/poisha|পয়সা/.test(refused.message), true);
  const stranded = await getB2bPortalQuotation(buyer.profile, sent.id, buyer.pub);
  check("quotation stays ACCEPTED after refusal", stranded?.status, "ACCEPTED");
  check("ACCEPTED effective status", stranded?.effectiveStatus, "ACCEPTED");
  check("accepted expiry = validUntil + 7",
    stranded?.acceptedExpiresAt, addDaysIso(todayIso, 14));
  check("retry estimate still disclosed", stranded?.shippingEstimate?.shippingPoisha, estShipping);

  await prisma.b2bCustomer.update({
    where: { id: buyer.b2b.id }, data: { creditLimitPoisha: 10_000_000 },
  });
  const profile2 = await getB2bProfileByPhone(PHONE);
  if (!profile2) throw new Error("profile2 missing");
  const retried = await acceptB2bQuotation(buyer.pub, profile2, sent.id, {
    contactName: "Pilot Buyer", contactPhone: PHONE, address: dhakaAddress,
  });
  if (!retried.ok) throw new Error(`retry failed: ${retried.code} ${retried.message}`);
  const order = await prisma.order.findUniqueOrThrow({ where: { id: retried.orderId } });
  check("order shipping == pre-accept estimate", order.shippingPoisha, estShipping);
  check("order total == estimated grand total",
    order.totalPoisha, sentView.shippingEstimate.grandTotalPoisha);
  check("order due date = today + 30 terms",
    order.b2bDueDate?.toISOString().slice(0, 10), addDaysIso(todayIso, 30));
  check("accept audited",
    await prisma.auditLog.count({ where: { action: "b2b.quotation_accept", entityId: sent.id } }), 1);

  // --- Decline SENT + withdraw ACCEPTED (audited)
  const declineSent = await makeQuotation(buyer.b2b.id, "SENT", 10_000, addDaysIso(todayIso, 7));
  const declined = await declineB2bQuotation(profile2, declineSent.id, buyer.pub);
  check("SENT decline ok", declined.ok, true);
  check("SENT decline lands REJECTED",
    (await prisma.quotation.findUniqueOrThrow({ where: { id: declineSent.id } })).status, "REJECTED");
  check("SENT decline audited",
    await prisma.auditLog.count({ where: { action: "b2b.quotation_decline", entityId: declineSent.id } }), 1);

  await prisma.b2bCustomer.update({
    where: { id: buyer.b2b.id }, data: { creditLimitPoisha: 1_000 },
  });
  const profile3 = await getB2bProfileByPhone(PHONE);
  if (!profile3) throw new Error("profile3 missing");
  const withdrawQ = await makeQuotation(buyer.b2b.id, "SENT", 100_000, addDaysIso(todayIso, 7));
  const withdrawRefused = await acceptB2bQuotation(buyer.pub, profile3, withdrawQ.id, {
    address: dhakaAddress,
  });
  check("withdraw setup: accept refused on credit",
    withdrawRefused.ok ? "ok" : withdrawRefused.code, "CREDIT_LIMIT_EXCEEDED");
  const withdrawn = await declineB2bQuotation(profile3, withdrawQ.id, buyer.pub);
  check("ACCEPTED withdraw ok", withdrawn.ok, true);
  check("ACCEPTED withdraw lands REJECTED",
    (await prisma.quotation.findUniqueOrThrow({ where: { id: withdrawQ.id } })).status, "REJECTED");
  const withdrawAudit = await prisma.auditLog.findFirst({
    where: { action: "b2b.quotation_decline", entityId: withdrawQ.id },
  });
  check("withdraw audit marks withdrawnAfterAccept",
    (withdrawAudit?.afterJson as { withdrawnAfterAccept?: boolean } | null)?.withdrawnAfterAccept, true);
  await prisma.b2bCustomer.update({
    where: { id: buyer.b2b.id }, data: { creditLimitPoisha: 10_000_000 },
  });

  // --- Medium #16: ACCEPTED expiry (past grace refused, boundary ok)
  const expiredQ = await makeQuotation(buyer.b2b.id, "ACCEPTED", 10_000, addDaysIso(todayIso, -8));
  const expiredView = await getB2bPortalQuotation(profile2, expiredQ.id, buyer.pub);
  check("ACCEPTED past grace reads EXPIRED", expiredView?.effectiveStatus, "EXPIRED");
  check("expired acceptedExpiresAt shown", expiredView?.acceptedExpiresAt, addDaysIso(todayIso, -1));
  const expiredRetry = await acceptB2bQuotation(buyer.pub, profile2, expiredQ.id, {
    address: dhakaAddress,
  });
  check("expired retry refused", expiredRetry.ok ? "ok" : expiredRetry.code, "QUOTATION_EXPIRED");
  check("expired quotation not converted",
    (await prisma.quotation.findUniqueOrThrow({ where: { id: expiredQ.id } })).status, "ACCEPTED");
  const boundaryQ = await makeQuotation(buyer.b2b.id, "ACCEPTED", 10_000, addDaysIso(todayIso, -7));
  const boundaryView = await getB2bPortalQuotation(profile2, boundaryQ.id, buyer.pub);
  check("boundary day (expiry == today) still ACCEPTED", boundaryView?.effectiveStatus, "ACCEPTED");
  check("boundary expiry date", boundaryView?.acceptedExpiresAt, todayIso);
  await declineB2bQuotation(profile2, expiredQ.id, buyer.pub);
  await declineB2bQuotation(profile2, boundaryQ.id, buyer.pub);

  // --- No-address buyer: range estimate, ADDRESS_REQUIRED, retry
  const rangeQ = await makeQuotation(noAddr.b2b.id, "SENT", 100_000, addDaysIso(todayIso, 7));
  const rangeView = await getB2bPortalQuotation(noAddr.profile, rangeQ.id, noAddr.pub);
  check("no-address estimate basis is range",
    rangeView?.shippingEstimate?.basis, "unknown_address_range");
  check("range has no single shipping figure", rangeView?.shippingEstimate?.shippingPoisha, null);
  check("range min <= max",
    (rangeView?.shippingEstimate?.shippingMinPoisha ?? 0) <=
      (rangeView?.shippingEstimate?.shippingMaxPoisha ?? -1), true);
  const noAddrRefused = await acceptB2bQuotation(noAddr.pub, noAddr.profile, rangeQ.id, {});
  check("accept without address refused",
    noAddrRefused.ok ? "ok" : noAddrRefused.code, "ADDRESS_REQUIRED");
  check("no-address quotation stays ACCEPTED for retry",
    (await prisma.quotation.findUniqueOrThrow({ where: { id: rangeQ.id } })).status, "ACCEPTED");
  const ctgAddress = {
    division: "Chattogram", district: "Chattogram", upazila: "Kotwali",
    addressLine: "House 5, Agrabad, Chattogram",
  };
  const ctgView = await getB2bPortalQuotation(noAddr.profile, rangeQ.id, noAddr.pub);
  if (!ctgView) throw new Error("ctg view missing");
  const ctgEstimate = await estimateB2bQuotationShipping(ctgView, {
    address: ctgAddress, basis: "saved_address",
  });
  const noAddrRetry = await acceptB2bQuotation(noAddr.pub, noAddr.profile, rangeQ.id, {
    contactName: "No Address Buyer", contactPhone: PHONE3, address: ctgAddress,
  });
  if (!noAddrRetry.ok) throw new Error(`no-address retry failed: ${noAddrRetry.code} ${noAddrRetry.message}`);
  const ctgOrder = await prisma.order.findUniqueOrThrow({ where: { id: noAddrRetry.orderId } });
  check("outside-Dhaka order shipping == same-address estimate",
    ctgOrder.shippingPoisha, ctgEstimate.shippingPoisha);
  check("outside-Dhaka shipping inside disclosed range",
    ctgOrder.shippingPoisha >= (rangeView?.shippingEstimate?.shippingMinPoisha ?? 0) &&
      ctgOrder.shippingPoisha <= (rangeView?.shippingEstimate?.shippingMaxPoisha ?? 0), true);

  // --- Portal orders: due date, overdue, invoice + track links
  let dashboard = await buildB2bPortalDashboard(buyer.pub, profile2);
  const portalOrder = dashboard.orders.find((o) => o.id === order.id);
  if (!portalOrder) throw new Error("portal order missing");
  check("portal order due date", portalOrder.b2bDueDate, addDaysIso(todayIso, 30));
  check("portal order not overdue", portalOrder.overdue, false);
  check("invoice URL targets customer invoice route",
    portalOrder.invoiceUrl, `/api/v1/public/account/orders/${order.id}/invoice.pdf`);
  check("invoice route file exists",
    existsSync(new URL("../app/api/v1/public/account/orders/[id]/invoice.pdf/route.ts", import.meta.url)), true);
  check("invoice ownership: order belongs to buyer", order.customerId, buyer.customer.id);
  check("invoice ownership: not the other buyer", order.customerId === other.customer.id, false);
  const invoiceData = await buildInvoiceData(order.id, "masked");
  check("invoice data builds for the order", invoiceData?.orderNo, order.orderNo);
  check("track URL prefills order number",
    portalOrder.trackUrl, `/track?orderNo=${encodeURIComponent(order.orderNo)}`);
  check("dashboard delivery prefill name", dashboard.deliveryPrefill.name, "Pilot Buyer");
  check("dashboard delivery prefill district", dashboard.deliveryPrefill.address?.district, "Dhaka");
  check("dashboard oldest due order-derived", dashboard.company.oldestDueDate, addDaysIso(todayIso, 30));
  check("dashboard not overdue", dashboard.company.overdue, false);

  await prisma.order.update({
    where: { id: order.id }, data: { b2bDueDate: dateAt(addDaysIso(todayIso, -1)) },
  });
  dashboard = await buildB2bPortalDashboard(buyer.pub, profile2);
  const overdueOrder = dashboard.orders.find((o) => o.id === order.id);
  check("backdated order reads overdue", overdueOrder?.overdue, true);
  check("dashboard oldest due follows order", dashboard.company.oldestDueDate, addDaysIso(todayIso, -1));
  check("dashboard overdue state clear", dashboard.company.overdue, true);

  listed = await listB2bPortalQuotations(profile2, buyer.pub);
  check("converted quotation still listed",
    listed.find((q) => q.id === sent.id)?.effectiveStatus, "CONVERTED");

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
