/**
 * B2B buyer portal — read models + buyer actions (ADV-14, doc 22).
 *
 * Server-only (imports the Prisma client). The portal lives INSIDE the
 * customer account (customer_session, src/customer-auth): a B2B buyer
 * is a Customer whose PHONE also carries a B2bCustomer row — both
 * tables key identity by the same unique, normalized phone, and the
 * wave-27 conversion already matches B2B accounts to orders by phone.
 * There is deliberately NO separate B2B login and NO new schema.
 *
 * OWNERSHIP: every function here takes the session's PublicCustomer
 * and resolves ONLY that customer's B2B profile (by phone), their
 * quotations (by b2bCustomerId) and their orders (by customerId). A
 * quotation belonging to another B2B account is a 404, never a leak.
 *
 * MONEY: integer poisha throughout. W2 (2026-12-11): dashboard
 * credit-used is ORDER-DERIVED via src/b2b/balances.ts — the same
 * computation credit enforcement uses — never the stored
 * B2bCustomer.duePoisha (a one-way ratchet that permanently
 * overstated dues after the first payment; it survives only as a
 * reconciled cache). Available credit is computed from the derived
 * figure. Per-order dues use the same remaining formula.
 *
 * ACCEPT: the buyer's accept flips their SENT quotation to ACCEPTED
 * (the same transition the admin PATCH route allows) and then calls
 * the wave-27 conversion service convertQuotation() UNCHANGED — the
 * credit rules (409 CREDIT_LIMIT_EXCEEDED / CREDIT_OVERDUE /
 * CUSTOMER_NOT_APPROVED, ACCEPTED-only) live there and are never
 * re-implemented here.
 *
 * W5 PORTAL COMPLETION (2026-12-11, audit High #5, Medium #13-#16):
 *  - A failed accept no longer strands the buyer: an ACCEPTED
 *    quotation can be retried (accept again, with a delivery-address
 *    form in the UI) or withdrawn back to REJECTED (audited), until
 *    it expires (below). Conversion refusals are re-surfaced with
 *    taka-formatted amounts, never raw poisha.
 *  - Staff DRAFT quotations are invisible here: a DRAFT is shown only
 *    when it carries buyer-RFQ request meta (src/b2b/requests.ts) —
 *    i.e. the buyer's own request awaiting staff review. A staff
 *    DRAFT (no meta) is hidden from list AND single-read (404), so
 *    unpriced/unapproved staff work never leaks before SENT.
 *  - Shipping is disclosed before accept: SENT/ACCEPTED quotations
 *    carry an estimated shipping + grand total quoted with the SAME
 *    quoteCheckoutShipping inputs conversion uses (district-derived
 *    zone, weight 0), on the SAME address basis conversion resolves
 *    (saved default address, else last order). With no address on
 *    file the estimate is an honest inside/outside-Dhaka range.
 *  - ACCEPTED quotations expire: validUntil + 7 days grace (see
 *    B2B_ACCEPTED_GRACE_DAYS). Effective-status computation only —
 *    no cron; the portal accept/retry path refuses after expiry
 *    before calling conversion. (Residual: the staff admin-convert
 *    path calls convert.ts directly and does not check this expiry —
 *    convert.ts is outside this wave's ownership.)
 *
 * AUDIT (wave 52): the conversion is called with actorKind
 * "customer" — the buyer's id is a Customer row id, which cannot key
 * AuditLog.actorId (a staff User FK). convertQuotation therefore
 * writes its b2b.quotation_convert row (and, via the null-id actor
 * shape, the orders.create row) with actorId: null and the buyer
 * identity in the payload, and names the buyer on the order's
 * timeline note — a buyer conversion is traceable to the specific
 * B2B account afterwards.
 */
import { prisma } from "@advance-ecommerce/db";
import { isFeatureEnabled } from "@/lib/feature-flags";
import type { PublicCustomer } from "@/customer-auth/auth";
import { b2bStore } from "./db-store";
import { readB2bRequestMetaMap } from "./requests";
import { checkCredit, effectiveQuotationStatus, quotationTransition } from "./service";
import type {
  B2bCustomer,
  B2bQuotationRequestMeta,
  Quotation,
  QuotationLine,
  QuotationStatus,
} from "./types";
import { convertQuotation, type ConvertOptions } from "@/orders/convert";
import {
  b2bOutstandingPoisha,
  listB2bDueOrders,
  oldestDueDateOf,
} from "./balances";
import { quoteCheckoutShipping } from "@/checkout/vendor-shipping";
import type { BdAddress } from "@/checkout/validation";
import { lineTotalPoisha } from "@/lib/quantity";
import { writeAudit } from "@/lib/audit";
import { formatBdt } from "@advance-ecommerce/validators";

export const B2B_PORTAL_FLAG = "module.b2b_portal";

export function isB2bPortalEnabled(): boolean {
  return isFeatureEnabled(B2B_PORTAL_FLAG);
}

/* ------------------------------------------------------------------ */
/* Profile resolution                                                  */
/* ------------------------------------------------------------------ */

/**
 * The B2B profile for a phone, or null when the phone has no B2B
 * account. Resolution goes through b2bStore.getCustomer so the field
 * mapping (companyName → businessName, duePoisha → outstandingPoisha,
 * status normalisation) stays the ONE canonical mapping.
 */
export async function getB2bProfileByPhone(phone: string): Promise<B2bCustomer | null> {
  const row = await prisma.b2bCustomer.findFirst({
    where: { phone, deletedAt: null },
    select: { id: true },
  });
  if (!row) return null;
  const customer = await b2bStore.getCustomer(row.id);
  return customer ?? null;
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

export interface B2bPortalCompany {
  id: string;
  businessName: string;
  contactName: string;
  /** Masked display is the page's job; this is the account's own phone. */
  phone: string;
  tradeLicenseNo: string | null;
  approvalStatus: B2bCustomer["approvalStatus"];
  creditLimitPoisha: number;
  /** Credit used — order-derived outstanding (src/b2b/balances.ts). */
  creditUsedPoisha: number;
  /** Computed: max(0, creditLimit − creditUsed). হিসাব — not a stored figure. */
  availableCreditPoisha: number;
  oldestDueDate: string | null;
  /** Wave-7 rule (checkCredit): oldest due date in the past AND dues > 0. */
  overdue: boolean;
  memberSince: string;
}

/**
 * W5 (audit Medium #16): an ACCEPTED-but-not-converted quotation
 * expires 7 days AFTER its validUntil. Why validUntil-anchored and
 * not accept-anchored: Quotation has no acceptedAt column, and
 * updatedAt moves on every write (claim/revert included), so an
 * accept-anchored window could not be computed honestly without a
 * schema change. validUntil is the date the buyer saw when accepting;
 * the 7-day grace is the window to fix whatever refused conversion
 * (credit limit raised, dues settled, address supplied) before the
 * quoted prices go stale. A quotation with no validUntil falls back
 * to updatedAt + 7 days. Expiry is an effective-status read rule
 * (no cron, no stored-status rewrite): stored ACCEPTED past the
 * expiry date reads EXPIRED and portal retry-convert is refused.
 */
export const B2B_ACCEPTED_GRACE_DAYS = 7;

const DAY_MS = 86_400_000;

function addDaysIso(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00.000Z`) + days * DAY_MS)
    .toISOString().slice(0, 10);
}

/** Date-only ISO expiry for an ACCEPTED quotation (validUntil + grace). */
export function b2bAcceptedExpiresAt(
  validUntil: string,
  updatedAtIso: string,
): string {
  const base = validUntil || updatedAtIso.slice(0, 10);
  return addDaysIso(base, B2B_ACCEPTED_GRACE_DAYS);
}

export interface B2bPortalShippingEstimate {
  /** Exact estimate when the delivery district is known; null when
   *  only a range can honestly be shown. */
  shippingPoisha: number | null;
  /** Range bounds when no address is on file (inside/outside Dhaka). */
  shippingMinPoisha: number | null;
  shippingMaxPoisha: number | null;
  /** lines + shipping (exact), or null in range mode. */
  grandTotalPoisha: number | null;
  grandTotalMinPoisha: number | null;
  grandTotalMaxPoisha: number | null;
  /** How the district was known — mirrors conversion's resolution. */
  basis: "saved_address" | "last_order" | "unknown_address_range";
  district: string | null;
}

export interface B2bPortalQuotation {
  id: string;
  lines: QuotationLine[];
  totalPoisha: number;
  /** Σ lineTotalPoisha per line — the subtotal conversion books. */
  linesSubtotalPoisha: number;
  status: QuotationStatus;
  /** Status after the expiry read rules (past-validUntil SENT/DRAFT
   *  and past-grace ACCEPTED both read EXPIRED). */
  effectiveStatus: QuotationStatus;
  validUntil: string;
  /** For ACCEPTED: last date retry-convert is allowed (W5 grace). */
  acceptedExpiresAt: string | null;
  /** Estimated shipping + grand total for SENT/ACCEPTED (W5);
   *  null for states where no accept decision is pending. */
  shippingEstimate: B2bPortalShippingEstimate | null;
  convertedOrderId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Buyer-RFQ marker from the `b2b.rfq_requests` Setting doc
   *  (src/b2b/requests.ts); null for staff-created quotations. */
  request: B2bQuotationRequestMeta | null;
}

export interface B2bPortalOrder {
  id: string;
  orderNo: string;
  status: string;
  paymentStatus: string;
  paymentMethod: string;
  /** Order.source — "b2b" marks a quotation-converted credit order. */
  source: string | null;
  isB2bCreditOrder: boolean;
  totalPoisha: number;
  /** Σ Payment.paidPoisha over the order's real payment rows. */
  paidPoisha: number;
  /** Computed remaining: total − paid + money-moved refunds (0 for
   *  CANCELLED / REFUNDED / RETURNED orders). Same formula as the
   *  conversion / balances module. */
  duePoisha: number;
  /** Per-order credit due date frozen at conversion (W4); null on
   *  retail / pre-W4 orders. */
  b2bDueDate: string | null;
  /** duePoisha > 0 AND b2bDueDate before today (due today is not
   *  overdue — the checkCredit rule). */
  overdue: boolean;
  /** Customer invoice PDF (ownership-checked route, ADV-29). */
  invoiceUrl: string;
  /** Tracking page link, order number prefilled. The track page
   *  takes no phone param (phone is POST-only there by design). */
  trackUrl: string;
  createdAt: string;
}

/** Delivery details prefilled for the accept/retry address form. */
export interface B2bPortalDeliveryPrefill {
  name: string;
  phone: string;
  address: BdAddress | null;
  addressBasis: "saved_address" | "last_order" | null;
}

export interface B2bPortalDashboard {
  company: B2bPortalCompany;
  quotations: B2bPortalQuotation[];
  orders: B2bPortalOrder[];
  deliveryPrefill: B2bPortalDeliveryPrefill;
}

const QUOTATION_STATUSES: readonly QuotationStatus[] = [
  "DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED", "CONVERTED",
];

function toPortalQuotation(row: {
  id: string;
  itemsJson: unknown;
  totalPoisha: number;
  status: string;
  validUntil: Date | null;
  convertedOrderId: string | null;
  createdAt: Date;
  updatedAt: Date;
}, todayIso: string, request: B2bQuotationRequestMeta | null = null): B2bPortalQuotation {
  const lines = Array.isArray(row.itemsJson) ? (row.itemsJson as unknown as QuotationLine[]) : [];
  const status = QUOTATION_STATUSES.includes(row.status as QuotationStatus)
    ? (row.status as QuotationStatus)
    : "DRAFT";
  const base: Quotation = {
    id: row.id,
    b2bCustomerId: "",
    lines,
    totalPoisha: row.totalPoisha,
    status,
    validUntil: row.validUntil ? row.validUntil.toISOString().slice(0, 10) : "",
    convertedOrderId: row.convertedOrderId ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  const acceptedExpiresAt =
    status === "ACCEPTED" ? b2bAcceptedExpiresAt(base.validUntil, base.updatedAt) : null;
  // A buyer RFQ in DRAFT is a REQUEST, not an offer — its stored
  // validUntil is a placeholder (src/b2b/requests.ts), so it never
  // reads as EXPIRED while it waits for staff pricing. An ACCEPTED
  // quotation past its grace window (W5) reads EXPIRED even though
  // the stored status is untouched.
  const effectiveStatus: QuotationStatus =
    request !== null && base.status === "DRAFT"
      ? "DRAFT"
      : status === "ACCEPTED" && acceptedExpiresAt !== null && todayIso > acceptedExpiresAt
        ? "EXPIRED"
        : effectiveQuotationStatus(base, todayIso);
  return {
    id: base.id,
    lines: base.lines,
    totalPoisha: base.totalPoisha,
    linesSubtotalPoisha: lines.reduce(
      (sum, l) => sum + lineTotalPoisha(l.unitPricePoisha, l.quantity), 0),
    status: base.status,
    effectiveStatus,
    validUntil: base.validUntil,
    acceptedExpiresAt,
    shippingEstimate: null,
    convertedOrderId: base.convertedOrderId ?? null,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
    request,
  };
}

/**
 * W5 (audit Medium #13): is this quotation visible to the buyer at
 * all? Everything except a staff DRAFT is: a DRAFT with buyer-RFQ
 * meta is the buyer's own request ("received / under review"); a
 * DRAFT without meta was created by staff and not yet sent, so the
 * buyer must not see its prices or existence.
 */
function isBuyerVisible(q: B2bPortalQuotation): boolean {
  return !(q.status === "DRAFT" && q.request === null);
}

/**
 * The delivery address conversion would resolve for this buyer —
 * the same order convert.ts uses: saved Address (default first),
 * else the most recent non-cancelled order's snapshot, else null.
 * Nothing is invented.
 */
export async function resolveB2bPortalDeliveryAddress(
  customer: PublicCustomer,
  profile: B2bCustomer,
): Promise<{ address: BdAddress; basis: "saved_address" | "last_order" } | null> {
  const saved = await prisma.address.findFirst({
    where: { customerId: customer.id },
    orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
  });
  if (saved) {
    return {
      basis: "saved_address",
      address: {
        division: saved.division,
        district: saved.district,
        upazila: saved.upazila,
        ...(saved.union ? { union: saved.union } : {}),
        addressLine: saved.addressLine,
      },
    };
  }
  const lastOrder = await prisma.order.findFirst({
    where: { customerPhone: profile.phone, deletedAt: null, status: { not: "CANCELLED" } },
    orderBy: { createdAt: "desc" },
    select: { division: true, district: true, upazila: true, union: true, addressLine: true },
  });
  if (lastOrder) {
    return {
      basis: "last_order",
      address: {
        division: lastOrder.division,
        district: lastOrder.district,
        upazila: lastOrder.upazila,
        ...(lastOrder.union ? { union: lastOrder.union } : {}),
        addressLine: lastOrder.addressLine,
      },
    };
  }
  return null;
}

/**
 * W5 (audit Medium #15): estimated shipping for a quotation, quoted
 * with the exact inputs conversion feeds quoteCheckoutShipping
 * (district-derived zone, per-line subtotal, weight unknown = 0), so
 * for the same address the estimate equals the shipping conversion
 * charges. No address on file → an inside/outside-Dhaka range,
 * labelled as such, never a single invented figure.
 */
export async function estimateB2bQuotationShipping(
  quotation: B2bPortalQuotation,
  resolved: { address: BdAddress; basis: "saved_address" | "last_order" } | null,
): Promise<B2bPortalShippingEstimate> {
  const lines = quotation.lines.map((l) => ({
    variantId: l.variantId,
    subtotalPoisha: lineTotalPoisha(l.unitPricePoisha, l.quantity),
    weightGrams: 0,
  }));
  if (resolved) {
    const district = resolved.address.district;
    const method = district.trim().toLowerCase() === "dhaka"
      ? "inside_dhaka" as const
      : "outside_dhaka" as const;
    const quote = await quoteCheckoutShipping({
      district, zone: method, shippingMethod: method, lines,
    });
    return {
      shippingPoisha: quote.shippingPoisha,
      shippingMinPoisha: null,
      shippingMaxPoisha: null,
      grandTotalPoisha: quotation.linesSubtotalPoisha + quote.shippingPoisha,
      grandTotalMinPoisha: null,
      grandTotalMaxPoisha: null,
      basis: resolved.basis,
      district,
    };
  }
  const [inside, outside] = await Promise.all([
    quoteCheckoutShipping({
      district: "Dhaka", zone: "inside_dhaka", shippingMethod: "inside_dhaka", lines,
    }),
    quoteCheckoutShipping({
      district: "", zone: "outside_dhaka", shippingMethod: "outside_dhaka", lines,
    }),
  ]);
  const min = Math.min(inside.shippingPoisha, outside.shippingPoisha);
  const max = Math.max(inside.shippingPoisha, outside.shippingPoisha);
  return {
    shippingPoisha: null,
    shippingMinPoisha: min,
    shippingMaxPoisha: max,
    grandTotalPoisha: null,
    grandTotalMinPoisha: quotation.linesSubtotalPoisha + min,
    grandTotalMaxPoisha: quotation.linesSubtotalPoisha + max,
    basis: "unknown_address_range",
    district: null,
  };
}

/** Attach shipping estimates to quotations awaiting a buyer decision. */
async function withShippingEstimates(
  quotations: B2bPortalQuotation[],
  customer: PublicCustomer | undefined,
  profile: B2bCustomer,
): Promise<B2bPortalQuotation[]> {
  const actionable = quotations.filter(
    (q) => q.effectiveStatus === "SENT" || q.effectiveStatus === "ACCEPTED");
  if (actionable.length === 0 || !customer) return quotations;
  const resolved = await resolveB2bPortalDeliveryAddress(customer, profile);
  await Promise.all(actionable.map(async (q) => {
    q.shippingEstimate = await estimateB2bQuotationShipping(q, resolved);
  }));
  return quotations;
}

export async function listB2bPortalQuotations(
  profile: B2bCustomer,
  customer?: PublicCustomer,
): Promise<B2bPortalQuotation[]> {
  const todayIso = new Date().toISOString().slice(0, 10);
  const [rows, requestMeta] = await Promise.all([
    prisma.quotation.findMany({
      where: { b2bCustomerId: profile.id, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    readB2bRequestMetaMap(),
  ]);
  const visible = rows
    .map((r) => toPortalQuotation(r, todayIso, requestMeta[r.id] ?? null))
    .filter(isBuyerVisible);
  return withShippingEstimates(visible, customer, profile);
}

/** One quotation, ownership-checked: another account's id — and a
 *  staff DRAFT (W5) — reads as null. */
export async function getB2bPortalQuotation(
  profile: B2bCustomer,
  quotationId: string,
  customer?: PublicCustomer,
): Promise<B2bPortalQuotation | null> {
  const row = await prisma.quotation.findFirst({
    where: { id: quotationId, b2bCustomerId: profile.id, deletedAt: null },
  });
  if (!row) return null;
  const requestMeta = await readB2bRequestMetaMap();
  const quotation = toPortalQuotation(
    row, new Date().toISOString().slice(0, 10), requestMeta[row.id] ?? null);
  if (!isBuyerVisible(quotation)) return null;
  const [withEstimate] = await withShippingEstimates([quotation], customer, profile);
  return withEstimate;
}

export async function listB2bPortalOrders(customerId: string): Promise<B2bPortalOrder[]> {
  const orders = await prisma.order.findMany({
    where: { customerId, deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true, orderNo: true, status: true, paymentStatus: true,
      paymentMethod: true, source: true, totalPoisha: true, createdAt: true,
      b2bDueDate: true,
    },
  });
  const out: B2bPortalOrder[] = [];
  for (const order of orders) {
    const [paid, refunded] = await Promise.all([
      prisma.payment.aggregate({
        where: { orderId: order.id, deletedAt: null },
        _sum: { paidPoisha: true },
      }),
      prisma.refund.aggregate({
        where: { orderId: order.id, status: { in: ["SENT", "CONFIRMED", "COMPLETED"] } },
        _sum: { amountPoisha: true },
      }),
    ]);
    const paidPoisha = paid._sum.paidPoisha ?? 0;
    const closed =
      order.status === "CANCELLED" || order.status === "REFUNDED" || order.status === "RETURNED";
    const duePoisha = closed
      ? 0
      : Math.max(0, order.totalPoisha - paidPoisha + (refunded._sum.amountPoisha ?? 0));
    out.push({
      id: order.id,
      orderNo: order.orderNo,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      source: order.source,
      isB2bCreditOrder: order.source === "b2b",
      totalPoisha: order.totalPoisha,
      paidPoisha,
      duePoisha,
      b2bDueDate: order.b2bDueDate ? order.b2bDueDate.toISOString().slice(0, 10) : null,
      overdue: Boolean(
        order.b2bDueDate && duePoisha > 0 &&
        order.b2bDueDate.toISOString().slice(0, 10) < new Date().toISOString().slice(0, 10)),
      invoiceUrl: `/api/v1/public/account/orders/${order.id}/invoice.pdf`,
      trackUrl: `/track?orderNo=${encodeURIComponent(order.orderNo)}`,
      createdAt: order.createdAt.toISOString(),
    });
  }
  return out;
}

export async function buildB2bPortalDashboard(
  customer: PublicCustomer,
  profile: B2bCustomer,
): Promise<B2bPortalDashboard> {
  const todayIso = new Date().toISOString().slice(0, 10);
  // W2: credit used is order-derived (balances.ts), NOT the stored
  // duePoisha that profile.outstandingPoisha still carries from the
  // db-store mapping. The wave-7 credit rule is reused on the
  // derived figure — overdue-by-date and available credit for a
  // zero-size prospective order.
  const [creditUsedPoisha, quotations, orders, dueOrders, resolvedAddress] =
    await Promise.all([
      b2bOutstandingPoisha(profile.phone),
      listB2bPortalQuotations(profile, customer),
      listB2bPortalOrders(customer.id),
      listB2bDueOrders(profile.phone),
      resolveB2bPortalDeliveryAddress(customer, profile),
    ]);
  // W5/W4: oldest due is order-derived (balances.ts), never the
  // stored column — a stale stored date must not show a phantom
  // overdue (or hide a real one) on the dashboard.
  const oldestDueDate = oldestDueDateOf(dueOrders);
  const credit = checkCredit(
    { ...profile, outstandingPoisha: creditUsedPoisha, oldestDueDate: oldestDueDate ?? undefined },
    0, todayIso);
  return {
    company: {
      id: profile.id,
      businessName: profile.businessName,
      contactName: profile.contactName,
      phone: profile.phone,
      tradeLicenseNo: profile.tradeLicenseNo ?? null,
      approvalStatus: profile.approvalStatus,
      creditLimitPoisha: profile.creditLimitPoisha,
      creditUsedPoisha,
      availableCreditPoisha: credit.availablePoisha,
      oldestDueDate,
      overdue: credit.overdue,
      memberSince: profile.createdAt,
    },
    quotations,
    orders,
    deliveryPrefill: {
      name: profile.contactName || customer.name,
      phone: profile.phone,
      address: resolvedAddress?.address ?? null,
      addressBasis: resolvedAddress?.basis ?? null,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Buyer actions                                                       */
/* ------------------------------------------------------------------ */

export type B2bPortalActionResult =
  | {
      ok: true;
      httpStatus: number;
      alreadyConverted?: boolean;
      orderId?: string;
      orderNo?: string;
      quotationTotalPoisha?: number;
      outstandingPoisha?: number;
      creditLimitPoisha?: number;
      quotation?: B2bPortalQuotation;
    }
  | { ok: false; httpStatus: number; code: string; message: string; details?: unknown };

function actionFail(
  httpStatus: number, code: string, message: string, details?: unknown,
): B2bPortalActionResult {
  return { ok: false, httpStatus, code, message, details };
}

/**
 * Re-surface a conversion refusal for the buyer (W5, audit High #5):
 * convert.ts messages carry raw poisha; the portal rebuilds the
 * credit/address refusals bn+en with taka-formatted amounts from the
 * refusal's own numbers. Unknown codes pass through unchanged.
 */
function buyerFacingConvertFailure(result: {
  httpStatus: number; code: string; message: string; details?: unknown;
}): B2bPortalActionResult {
  const d = (result.details ?? {}) as Record<string, unknown>;
  const num = (key: string) => (typeof d[key] === "number" ? (d[key] as number) : null);
  const outstanding = num("outstandingPoisha");
  const booked = num("bookedTotalPoisha") ?? num("quotationTotalPoisha");
  const limit = num("creditLimitPoisha");
  const available = num("availablePoisha");
  const numbersBn =
    outstanding !== null && booked !== null && limit !== null
      ? ` বকেয়া ${formatBdt(outstanding)}, এই অর্ডারের মোট (শিপিংসহ) ${formatBdt(booked)}, ক্রেডিট সীমা ${formatBdt(limit)}${available !== null ? `, ব্যবহারযোগ্য ${formatBdt(available)}` : ""}।`
      : "";
  const numbersEn =
    outstanding !== null && booked !== null && limit !== null
      ? ` Outstanding ${formatBdt(outstanding)}, this order's total incl. shipping ${formatBdt(booked)}, credit limit ${formatBdt(limit)}${available !== null ? `, available ${formatBdt(available)}` : ""}.`
      : "";
  switch (result.code) {
    case "CREDIT_LIMIT_EXCEEDED":
      return actionFail(result.httpStatus, result.code,
        `ক্রেডিট সীমা ছাড়িয়ে যাবে — কোটেশনটি গৃহীত অবস্থায় আছে; বকেয়া পরিশোধ হলে বা সীমা বাড়লে নিচের ফর্ম থেকে আবার চেষ্টা করুন, অথবা প্রত্যাখ্যান করুন।${numbersBn} / This would exceed your credit limit — the quotation stays accepted; retry below once dues are paid or the limit is raised, or decline it.${numbersEn}`,
        result.details);
    case "CREDIT_OVERDUE": {
      const oldest = typeof d.oldestDueDate === "string" ? d.oldestDueDate : null;
      return actionFail(result.httpStatus, result.code,
        `মেয়াদোত্তীর্ণ বকেয়া আছে${oldest ? ` (সবচেয়ে পুরনো মেয়াদ-তারিখ ${oldest})` : ""} — আগে বকেয়া পরিশোধ করুন, তারপর নিচের ফর্ম থেকে আবার চেষ্টা করুন। কোটেশনটি গৃহীত অবস্থায় আছে।${numbersBn} / You have overdue dues${oldest ? ` (oldest due date ${oldest})` : ""} — clear them first, then retry below. The quotation stays accepted.${numbersEn}`,
        result.details);
    }
    case "CUSTOMER_NOT_APPROVED":
      return actionFail(result.httpStatus, result.code,
        `আপনার B2B অ্যাকাউন্ট অনুমোদিত নয় — স্টোরে যোগাযোগ করুন। কোটেশনটি গৃহীত অবস্থায় আছে।${numbersBn} / Your B2B account is not approved — contact the store. The quotation stays accepted.${numbersEn}`,
        result.details);
    case "ADDRESS_REQUIRED":
      return actionFail(result.httpStatus, result.code,
        "ডেলিভারির ঠিকানা পাওয়া যায়নি — নিচের ফর্মে ঠিকানা দিয়ে আবার চেষ্টা করুন। কোটেশনটি গৃহীত অবস্থায় আছে। / No delivery address on file — enter one in the form below and retry. The quotation stays accepted.",
        result.details);
    default:
      return actionFail(result.httpStatus, result.code, result.message, result.details);
  }
}

/**
 * Buyer accepts a quotation: SENT → ACCEPTED (the admin PATCH route's
 * own transition table), then the wave-27 convertQuotation() service
 * creates the real order and enforces the credit rules. An already-
 * ACCEPTED quotation goes straight to conversion (the W5 retry path
 * after a refusal, with the buyer's address form supplying opts); a
 * CONVERTED one replays to its order through the same service. An
 * ACCEPTED quotation past its grace expiry (W5) is refused here,
 * before conversion is called.
 */
export interface B2bPortalAcceptOptions extends ConvertOptions {
  /** Delivery contact from the address form (prefilled from the
   *  account). The phone must be the account phone — the credit
   *  account's identity — a different number is refused, never
   *  silently booked to another account. The name is recorded in
   *  the accept audit row. */
  contactName?: string;
  contactPhone?: string;
}

function normalizeBdPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.startsWith("880")) return `+${digits}`;
  if (digits.startsWith("01")) return `+88${digits}`;
  return raw.trim();
}

export async function acceptB2bQuotation(
  customer: PublicCustomer,
  profile: B2bCustomer,
  quotationId: string,
  opts: B2bPortalAcceptOptions = {},
  reqMeta: { ip?: string; userAgent?: string } = {},
): Promise<B2bPortalActionResult> {
  const owned = await getB2bPortalQuotation(profile, quotationId);
  if (!owned) {
    return actionFail(404, "QUOTATION_NOT_FOUND", "কোটেশন পাওয়া যায়নি। / Quotation not found.");
  }
  if (opts.contactPhone && normalizeBdPhone(opts.contactPhone) !== profile.phone) {
    return actionFail(
      422, "CONTACT_PHONE_MISMATCH",
      "ডেলিভারির ফোন নম্বরটি আপনার B2B অ্যাকাউন্টের নম্বর হতে হবে — ক্রেডিট অর্ডার এই নম্বরেই বুক হয়। / The delivery phone must be your B2B account number — the credit order is booked to it.",
      { status: owned.status },
    );
  }
  if (owned.effectiveStatus === "EXPIRED") {
    const expiry = owned.status === "ACCEPTED" ? owned.acceptedExpiresAt : owned.validUntil;
    return actionFail(
      409, "QUOTATION_EXPIRED",
      `কোটেশনটির মেয়াদ শেষ হয়ে গেছে${expiry ? ` (${expiry})` : ""} — নতুন কোটেশনের জন্য স্টোরে যোগাযোগ করুন। / This quotation has expired${expiry ? ` (${expiry})` : ""} — ask the store for a fresh quotation.`,
      { status: owned.status, validUntil: owned.validUntil, acceptedExpiresAt: owned.acceptedExpiresAt },
    );
  }
  if (owned.status === "SENT") {
    if (!quotationTransition("SENT", "ACCEPTED")) {
      return actionFail(422, "INVALID_TRANSITION", "Quotation cannot move SENT -> ACCEPTED.");
    }
    const stored = await b2bStore.getQuotation(quotationId);
    if (!stored) {
      return actionFail(404, "QUOTATION_NOT_FOUND", "কোটেশন পাওয়া যায়নি। / Quotation not found.");
    }
    await b2bStore.replaceQuotation({
      ...stored, status: "ACCEPTED", updatedAt: new Date().toISOString(),
    });
    await writeAudit({
      actorId: null,
      action: "b2b.quotation_accept",
      entityType: "Quotation",
      entityId: quotationId,
      beforeJson: { status: "SENT" },
      afterJson: {
        status: "ACCEPTED",
        actorKind: "customer",
        b2bCustomerId: profile.id,
        acceptedByCustomerId: customer.id,
        deliveryContactName: opts.contactName ?? null,
        deliveryDistrict: opts.address?.district ?? null,
      },
      ip: reqMeta.ip,
      userAgent: reqMeta.userAgent,
    });
  } else if (owned.status !== "ACCEPTED" && owned.status !== "CONVERTED") {
    return actionFail(
      409, "QUOTATION_NOT_ACCEPTABLE",
      `এই অবস্থায় কোটেশন গ্রহণ করা যায় না (বর্তমান অবস্থা ${owned.status}) — শুধু পাঠানো (SENT) কোটেশন গ্রহণ করা যায়। / Only a SENT quotation can be accepted — current status is ${owned.status}.`,
      { status: owned.status },
    );
  }

  const result = await convertQuotation(
    quotationId,
    // actorKind "customer": this id is the buyer's CUSTOMER row id,
    // not a staff User id — convertQuotation's audit writes key
    // actorId null and carry the buyer identity in the payload
    // (passing the Customer id as actorId made the AuditLog FK
    // reject the row and buyer conversions went unaudited).
    {
      id: customer.id,
      actorKind: "customer",
      permissions: [],
      ip: reqMeta.ip,
      userAgent: reqMeta.userAgent,
    },
    opts,
  );
  if (!result.ok) {
    return buyerFacingConvertFailure(result);
  }
  return {
    ok: true,
    httpStatus: result.alreadyConverted ? 200 : 201,
    alreadyConverted: result.alreadyConverted,
    orderId: result.orderId,
    orderNo: result.orderNo,
    quotationTotalPoisha: result.quotationTotalPoisha,
    outstandingPoisha: result.outstandingPoisha,
    creditLimitPoisha: result.creditLimitPoisha,
  };
}

/**
 * Buyer declines/withdraws a quotation: SENT → REJECTED, and (W5)
 * ACCEPTED → REJECTED for a buyer stranded by a refused conversion
 * who no longer wants the order. The ACCEPTED exit is a deliberate
 * portal-only exception to the service transition table (which
 * models staff flow and allows ACCEPTED → CONVERTED only); the
 * guarded updateMany means a conversion claim (CONVERTED) always
 * wins the race. Both paths are audited (actorId null + buyer
 * identity, the wave-42 customer-actor convention).
 */
export async function declineB2bQuotation(
  profile: B2bCustomer,
  quotationId: string,
  customer?: PublicCustomer,
  reqMeta: { ip?: string; userAgent?: string } = {},
): Promise<B2bPortalActionResult> {
  const owned = await getB2bPortalQuotation(profile, quotationId);
  if (!owned) {
    return actionFail(404, "QUOTATION_NOT_FOUND", "কোটেশন পাওয়া যায়নি। / Quotation not found.");
  }
  if (owned.status !== "SENT" && owned.status !== "ACCEPTED") {
    return actionFail(
      422, "INVALID_TRANSITION",
      `এই অবস্থায় কোটেশন প্রত্যাখ্যান করা যায় না (বর্তমান অবস্থা ${owned.status})। / Quotation cannot move ${owned.status} -> REJECTED.`,
      { status: owned.status },
    );
  }
  const flip = await prisma.quotation.updateMany({
    where: {
      id: quotationId,
      b2bCustomerId: profile.id,
      deletedAt: null,
      status: owned.status,
    },
    data: { status: "REJECTED" },
  });
  if (flip.count !== 1) {
    return actionFail(
      409, "QUOTATION_NOT_DECLINABLE",
      "কোটেশনটির অবস্থা বদলে গেছে — পেজটি রিফ্রেশ করে আবার দেখুন। / The quotation's status just changed — refresh and check again.",
      { status: owned.status },
    );
  }
  await writeAudit({
    actorId: null,
    action: "b2b.quotation_decline",
    entityType: "Quotation",
    entityId: quotationId,
    beforeJson: { status: owned.status },
    afterJson: {
      status: "REJECTED",
      actorKind: "customer",
      b2bCustomerId: profile.id,
      declinedByCustomerId: customer?.id ?? null,
      withdrawnAfterAccept: owned.status === "ACCEPTED",
    },
    ip: reqMeta.ip,
    userAgent: reqMeta.userAgent,
  });
  const updated = await getB2bPortalQuotation(profile, quotationId, customer);
  return { ok: true, httpStatus: 200, quotation: updated ?? owned };
}
