/**
 * Orders + customers repository — DB-backed persistence (Prisma).
 *
 * This module replaces the TEMPORARY in-memory order store (the public
 * create route's module-level array) and the src/orders/mock.ts reads in
 * the admin order/customer routes and the public track route. The mock
 * module itself stays: client components still run against browser-side
 * mock copies, which is a separate UI-wiring slice.
 *
 * CONTRACTS PRESERVED:
 * - Same TS domain shapes (src/orders/types.ts Order / Customer) in and
 *   out — routes keep their response shapes, only the storage changed.
 * - The state machine (src/orders/state-machine.ts) stays the single
 *   authority for transitions: applyOrderTransition() loads the order,
 *   runs transitionOrder(), and only then persists status + history.
 *   Nothing here writes Order.status directly.
 * - Money is integer poisha everywhere; the pricing pipeline lives in
 *   the create route (src/checkout/pricing.ts) and its breakdown is
 *   stored verbatim on the Order row.
 *
 * SCHEMA DRIFT (reported, worked around — schema.prisma NOT changed):
 * - EnrichedOrder's fraud/coupon outcome fields (fraudAction,
 *   couponStatus, rejected-coupon reason) have NO columns on Order.
 *   At create time the route builds the exact EnrichedOrder from the
 *   live assessment and returns it; this module persists what the
 *   schema supports (riskScore, discountPoisha, a CouponUsage row
 *   when the coupon exists in the DB) and can RECONSTRUCT the
 *   enrichment for a stored order: riskBand from riskLevel(riskScore),
 *   fraudAction from the scorer's documented bands (>=70
 *   require_advance, 40-69 manual_review, <40 auto_confirm — "block"
 *   never reaches storage, it is a 422), coupon outcome from the
 *   CouponUsage row. A coupon that was REJECTED at create leaves no
 *   DB trace, so a reconstructed replay reports couponStatus "none"
 *   — the create route keeps an in-process enrichment cache so
 *   same-process replays return the exact original outcome.
 * - WAVE 21 (doc 17 batch O3) closed the advance/OTP part of this
 *   drift: advanceRequired / requiresOtp are now REAL columns
 *   (migration 20261025190000_order_advance_otp) written at create
 *   from the caller's computed requirement, and orderRowToEnriched
 *   reads them back from the row — no more band reconstruction for
 *   those two fields.
 * - OrderStatusHistory.changedBy / OrderNote.author are free-text
 *   strings in the TS types but FK columns (changedById / authorId) in
 *   the schema. A changedBy that is a real User id persists exactly;
 *   anything else ("customer", "system", staff display names) is stored
 *   as NULL and reads back as "system".
 * - TS PaymentMethod is narrower than the DB enum: checkout values map
 *   1:1 (cod->COD, ...). "card" (POS-only) has NO DB value and is never
 *   written through this module. DB-only values (ROCKET, UPAY, STRIPE,
 *   PAYPAL, MANUAL_MOBILE_BANKING) read back lowercased via a cast —
 *   the runtime string is truthful, the TS union is narrower than the
 *   schema (see SCHEMA-ADDITIONS drift notes).
 *
 * Coupon usage bookkeeping: the checkout coupon itself is still
 * evaluated by the marketing module (demo records / in-memory store —
 * that module's DB swap is a separate slice) and recordCouponUse()
 * remains the caller's bookkeeping. When the applied coupon ALSO
 * exists as a DB Coupon row, createOrderRecord writes a CouponUsage row
 * in the same transaction; the schema's @@unique([couponId, orderId])
 * is the backstop that makes a second usage row for one order
 * impossible.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  BundleStockError,
  deductBundleComponents,
  productTypesEnabledInDb,
  restoreBundleComponentsForOrder,
  runDigitalFulfilmentForOrder,
  validateProductTypeRules,
  type ProductTypesTx,
} from "../catalog/product-types";
import { computeBundleAvailability } from "../catalog/types";
import { getSetting } from "../lib/settings";
import { notifyVendorNewSubOrder } from "../vendors/notifications";
import { resolveListingCommissionBps } from "../vendors/money-core";
import {
  serviceDateInstant,
  slotConflicts,
  type ServiceBookingWriteSpec,
} from "../services/selection";
import { rentalDateInstant, type RentalWriteSpec } from "../rental/selection";
import { stageTagWhere } from "./stages";
import { advanceConfirmBlock, type AdvanceBlockCode } from "./advance";
import { discountApprovalConfirmBlock } from "./approvals";
import { orderSearchOr, type OrderListSort } from "./list-v2";
import { riskLevel } from "./customer";
import { runCollectionOrderHooks, runDeliveredOrderHooks } from "./delivered-hooks";
import { runProgrammeReversalHooks, runReversalHooks } from "./reversal-hooks";
import { publishPaymentSucceeded } from "./event-bus";
import { emitAutomationEvent } from "../automation/producers";
import { dispatchWebhookEvent } from "../webhooks/dispatch";
import { redeemGiftCardInTx } from "../marketing/gift-cards";
import { pickReferralCodeInTx } from "../loyalty/referral-code";
import { bindReferralInTx } from "../loyalty/referral-binding";
import { postOrderPaidErp } from "../erp/auto-posting";
import {
  assertTransition,
  InvalidOrderTransitionError,
  transitionOrder,
  type TransitionResult,
} from "./state-machine";
import type {
  Customer,
  Order,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from "./types";
import {
  addQty,
  lineTotalPoisha,
  qtyNumber,
  qtyToDecimalString,
  stockClaimUnits,
} from "../lib/quantity";
import { isFeatureEnabled } from "../lib/feature-flags";
import { ensureDbFeatureFlags } from "../lib/feature-flags-db";
import { getProgrammeConfig, type ProgrammeConfig } from "../lib/programme-config";
import { allocatePoisha } from "../checkout/programme-allocation";
import { redeemPointsInTx } from "../loyalty/money-db";
import { debitStoreCreditInTx, StoreCreditError } from "../customers/store-credit";

export { StoreCreditError };
import { normalizeLocale, type Locale } from "../i18n/locale";
import { loadCustomerPreferences } from "../customer-auth/preferences";
import { customerWhere, type CustomerFilters } from "../customers/admin-core";
import type { BdAddress } from "../checkout/validation";
import type { EnrichedOrder } from "../checkout/order-enrichment";

/* ------------------------------------------------------------------ */
/* Enum mapping (TS domain <-> Prisma schema)                          */
/* ------------------------------------------------------------------ */

const PAYMENT_METHOD_TO_DB: Record<string, string> = {
  cod: "COD",
  bkash: "BKASH",
  nagad: "NAGAD",
  sslcommerz: "SSLCOMMERZ",
  aamarpay: "AAMARPAY",
  shurjopay: "SHURJOPAY",
};

const PAYMENT_METHOD_FROM_DB: Record<string, PaymentMethod> = {
  COD: "cod",
  BKASH: "bkash",
  NAGAD: "nagad",
  SSLCOMMERZ: "sslcommerz",
  AAMARPAY: "aamarpay",
  SHURJOPAY: "shurjopay",
};

function paymentMethodToDb(method: PaymentMethod): string {
  const mapped = PAYMENT_METHOD_TO_DB[method];
  if (!mapped) {
    // "card" (POS-only) and any future TS-only value: no schema enum
    // value exists, so persisting would require inventing one. Fail
    // loudly instead of writing a false method to the DB.
    throw new Error(`Payment method "${method}" has no DB enum value.`);
  }
  return mapped;
}

function paymentMethodFromDb(method: string): PaymentMethod {
  // DB-only values fall back to the lowercased runtime string (cast:
  // the TS union is narrower than the schema enum — see header drift).
  return PAYMENT_METHOD_FROM_DB[method] ?? (method.toLowerCase() as PaymentMethod);
}

/* ------------------------------------------------------------------ */
/* Row loading + mapping                                               */
/* ------------------------------------------------------------------ */

const ORDER_INCLUDE = {
  items: true,
  history: { orderBy: { createdAt: "asc" as const } },
  notes: { orderBy: { createdAt: "asc" as const } },
  tags: true,
  couponUsages: { include: { coupon: { select: { code: true } } } },
};

/**
 * Slim include for the ADMIN LIST read (2026-10-29 orders speed
 * wave). The full ORDER_INCLUDE loads an order's ENTIRE status
 * history and EVERY note for each of the 25 rows on a page — both
 * grow unboundedly over an order's life, and the list surface uses
 * almost none of it:
 *  - history: only the preview drawer's timeline head (newest 4,
 *    see timelineHead in app/admin/orders/list-helpers.ts);
 *  - notes: only the pickup badge's existence check for a
 *    "[pickup:" note (app/admin/orders/page.tsx).
 * The slim read therefore fetches the newest 4 history rows
 * (re-ascending in listOrders before mapping, so the mapped
 * Order.history is exactly what the preview renders) and only
 * pickup notes (the badge's some() verdict is unchanged). Items,
 * tags and coupon usages ride in full, exactly as before. The
 * order DETAIL read keeps ORDER_INCLUDE — full history and notes
 * still load there. Contract note: list-row `history`/`notes`
 * arrays are intentionally partial (newest-4 / pickup-only); any
 * future list consumer needing more must use the detail endpoint.
 */
const ORDER_LIST_INCLUDE = {
  // Perf (2026-12-06): items carry a select limited to exactly the
  // fields orderRowToOrder's item mapper keeps (variantId,
  // productName, sku, unitPricePoisha, quantity) — the item id /
  // orderId / createdAt columns no longer cross the wire per row.
  // `history` (newest 4) STAYS: app/admin/orders/order-preview.tsx
  // renders the timeline head from LIST rows' history, so it is a
  // real list consumer, not dead weight.
  items: {
    select: {
      variantId: true,
      productName: true,
      sku: true,
      unitPricePoisha: true,
      quantity: true,
      // Programme Phase 1 snapshot fields (mapper keeps them).
      vendorId: true,
      vendorProductId: true,
      vendorCommissionBpsSnapshot: true,
      discountPoisha: true,
      merchandiseBasePoisha: true,
      subOrderId: true,
    },
  },
  history: { orderBy: { createdAt: "desc" as const }, take: 4 },
  notes: {
    where: { text: { contains: "[pickup:" } },
    orderBy: { createdAt: "asc" as const },
  },
  tags: true,
  couponUsages: { include: { coupon: { select: { code: true } } } },
};

async function findOrderRowByIdOrNo(idOrNo: string) {
  return prisma.order.findFirst({
    where: { deletedAt: null, OR: [{ id: idOrNo }, { orderNo: idOrNo }] },
    include: ORDER_INCLUDE,
  });
}

type OrderRow = NonNullable<Awaited<ReturnType<typeof findOrderRowByIdOrNo>>>;

function orderRowToOrder(row: OrderRow): Order {
  const address: BdAddress = {
    division: row.division,
    district: row.district,
    upazila: row.upazila,
    ...(row.union ? { union: row.union } : {}),
    addressLine: row.addressLine,
  };
  return {
    id: row.id,
    orderNo: row.orderNo,
    customerId: row.customerId,
    ...(row.source ? { source: row.source } : {}),
    ...(row.resellerId ? { resellerId: row.resellerId } : {}),
    // Programme Phase 1 snapshot (null/0 on pre-programme orders).
    commissionChannel: row.commissionChannel,
    affiliatePartnerId: row.affiliatePartnerId,
    affiliateCommissionBpsSnapshot: row.affiliateCommissionBpsSnapshot,
    affiliateClickId: row.affiliateClickId,
    loyaltyRedeemedPoints: row.loyaltyRedeemedPoints,
    loyaltyRedeemPoisha: row.loyaltyRedeemPoisha,
    loyaltyEarnBasePoisha: row.loyaltyEarnBasePoisha,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    address,
    items: row.items.map((i) => ({
      variantId: i.variantId,
      productName: i.productName,
      sku: i.sku,
      unitPricePoisha: i.unitPricePoisha,
      // Wave 59: Prisma Decimal -> milli-exact app number at this seam.
      quantity: qtyNumber(i.quantity),
      vendorId: i.vendorId,
      vendorProductId: i.vendorProductId,
      vendorCommissionBpsSnapshot: i.vendorCommissionBpsSnapshot,
      discountPoisha: i.discountPoisha,
      merchandiseBasePoisha: i.merchandiseBasePoisha,
      subOrderId: i.subOrderId,
    })),
    totalPoisha: row.totalPoisha,
    // Doc 18 (F1): the persisted money split rides the detail view so
    // the invoice print centre can render real shipping/discount lines
    // (it previously had to net them into one adjustment figure).
    shippingPoisha: row.shippingPoisha,
    discountPoisha: row.discountPoisha,
    paymentMethod: paymentMethodFromDb(row.paymentMethod),
    paymentStatus: row.paymentStatus as PaymentStatus,
    status: row.status as OrderStatus,
    ...(row.courier ? { courier: row.courier } : {}),
    ...(row.trackingId ? { trackingId: row.trackingId } : {}),
    riskScore: row.riskScore,
    advanceRequiredPoisha: row.advanceRequiredPoisha,
    advanceReason: row.advanceReason,
    advanceSatisfiedAt: row.advanceSatisfiedAt ? row.advanceSatisfiedAt.toISOString() : null,
    // Wave 27 (doc 17 O9-2): persisted slot id + gift message. The
    // gift key is present whenever the column is non-NULL so "" (gift
    // requested, no message) stays distinguishable from no-gift.
    ...(row.deliverySlot ? { deliverySlot: row.deliverySlot } : {}),
    ...(row.giftMessage !== null && row.giftMessage !== undefined
      ? { giftMessage: row.giftMessage }
      : {}),
    requiresOtp: row.requiresOtp,
    otpVerifiedAt: row.otpVerifiedAt ? row.otpVerifiedAt.toISOString() : null,
    tags: row.tags.map((t) => t.tag),
    ...(row.assigneeId ? { assignee: row.assigneeId } : {}),
    history: row.history.map((h) => ({
      from: (h.from as OrderStatus | null) ?? null,
      to: h.to as OrderStatus,
      // Only real User ids persist (FK column); anything else reads
      // back as "system" — see header drift note.
      changedBy: h.changedById ?? "system",
      ...(h.reason ? { reason: h.reason } : {}),
      changedAt: h.createdAt.toISOString(),
    })),
    notes: row.notes.map((n) => ({
      id: n.id,
      author: n.authorId ?? "system",
      text: n.text,
      createdAt: n.createdAt.toISOString(),
    })),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Rebuilds the EnrichedOrder view of a stored order (see header for
 *  exactly what is persisted vs reconstructed). */
export function orderRowToEnriched(row: OrderRow): EnrichedOrder {
  const base = orderRowToOrder(row);
  const usage = row.couponUsages[0] ?? null;
  const score = row.riskScore;
  const fraudAction: EnrichedOrder["fraudAction"] =
    score >= 70 ? "require_advance" : score >= 40 ? "manual_review" : "auto_confirm";
  return {
    ...base,
    riskBand: riskLevel(score),
    fraudAction,
    // Wave 21: persisted truth (migration order_advance_otp) — an order
    // requires an advance iff a positive requirement was recorded at
    // create, whatever its source rule was.
    advanceRequired: row.advanceRequiredPoisha > 0,
    requiresOtp: row.requiresOtp,
    couponCode: usage ? usage.coupon.code : null,
    couponStatus: usage ? "applied" : "none",
    couponDiscountPoisha: usage ? row.discountPoisha : 0,
    couponReasonBn: null,
    couponReasonEn: null,
  };
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

export async function getOrderByIdOrNo(idOrNo: string): Promise<Order | null> {
  const row = await findOrderRowByIdOrNo(idOrNo);
  return row ? orderRowToOrder(row) : null;
}

export async function findOrderByIdempotencyKey(key: string): Promise<OrderRow | null> {
  return prisma.order.findUnique({
    where: { idempotencyKey: key },
    include: ORDER_INCLUDE,
  });
}

export async function getOrderByOrderNo(orderNo: string): Promise<Order | null> {
  const row = await prisma.order.findUnique({
    where: { orderNo },
    include: ORDER_INCLUDE,
  });
  return row && row.deletedAt === null ? orderRowToOrder(row) : null;
}

/** All orders for one normalized phone, oldest first — the fraud
 *  scorer's prior-order history and the coupon first-order check. */
export async function listOrdersByPhone(phone: string): Promise<Order[]> {
  const rows = await prisma.order.findMany({
    where: { customerPhone: phone, deletedAt: null },
    orderBy: { createdAt: "asc" },
    include: ORDER_INCLUDE,
  });
  return rows.map(orderRowToOrder);
}

/**
 * Slim phone history (perf wave O1): the same rows, oldest first, but
 * WITHOUT the unbounded relations the full read drags in (entire
 * status history + every note + tags). The fraud/coupon callers —
 * public checkout, manual create, funnel amend, abandoned recovery —
 * read only ids, status, totals, address, item variant ids and the
 * coupon usage from prior orders (fraud input assembly, first-order
 * check, lifetime delivered spend), so they use this read; the
 * mapped Orders carry EMPTY history/notes/tags arrays, and any
 * consumer needing those must stay on listOrdersByPhone. Items keep
 * the admin-list select (the fields the item mapper keeps) and the
 * coupon usage code still rides along for outcome reconstruction.
 * Backed by the Order (customerPhone, createdAt) index.
 */
const ORDER_PHONE_SLIM_SELECT = {
  id: true,
  orderNo: true,
  customerId: true,
  source: true,
  resellerId: true,
  customerName: true,
  customerPhone: true,
  division: true,
  district: true,
  upazila: true,
  union: true,
  addressLine: true,
  totalPoisha: true,
  shippingPoisha: true,
  discountPoisha: true,
  paymentMethod: true,
  paymentStatus: true,
  status: true,
  courier: true,
  trackingId: true,
  riskScore: true,
  advanceRequiredPoisha: true,
  advanceReason: true,
  advanceSatisfiedAt: true,
  deliverySlot: true,
  giftMessage: true,
  requiresOtp: true,
  otpVerifiedAt: true,
  assigneeId: true,
  createdAt: true,
  items: {
    select: {
      variantId: true,
      productName: true,
      sku: true,
      unitPricePoisha: true,
      quantity: true,
    },
  },
  couponUsages: { select: { coupon: { select: { code: true } } } },
} as const;

async function findPhoneRowsSlim(phone: string) {
  return prisma.order.findMany({
    where: { customerPhone: phone, deletedAt: null },
    orderBy: { createdAt: "asc" },
    select: ORDER_PHONE_SLIM_SELECT,
  });
}

type PhoneSlimOrderRow = Awaited<ReturnType<typeof findPhoneRowsSlim>>[number];

/** orderRowToOrder for the slim row: identical for every selected
 *  field; history/notes/tags are the documented empty arrays. */
function phoneSlimRowToOrder(row: PhoneSlimOrderRow): Order {
  const address: BdAddress = {
    division: row.division,
    district: row.district,
    upazila: row.upazila,
    ...(row.union ? { union: row.union } : {}),
    addressLine: row.addressLine,
  };
  return {
    id: row.id,
    orderNo: row.orderNo,
    customerId: row.customerId,
    ...(row.source ? { source: row.source } : {}),
    ...(row.resellerId ? { resellerId: row.resellerId } : {}),
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    address,
    items: row.items.map((i) => ({
      variantId: i.variantId,
      productName: i.productName,
      sku: i.sku,
      unitPricePoisha: i.unitPricePoisha,
      quantity: qtyNumber(i.quantity),
    })),
    totalPoisha: row.totalPoisha,
    shippingPoisha: row.shippingPoisha,
    discountPoisha: row.discountPoisha,
    paymentMethod: paymentMethodFromDb(row.paymentMethod),
    paymentStatus: row.paymentStatus as PaymentStatus,
    status: row.status as OrderStatus,
    ...(row.courier ? { courier: row.courier } : {}),
    ...(row.trackingId ? { trackingId: row.trackingId } : {}),
    riskScore: row.riskScore,
    advanceRequiredPoisha: row.advanceRequiredPoisha,
    advanceReason: row.advanceReason,
    advanceSatisfiedAt: row.advanceSatisfiedAt ? row.advanceSatisfiedAt.toISOString() : null,
    ...(row.deliverySlot ? { deliverySlot: row.deliverySlot } : {}),
    ...(row.giftMessage !== null && row.giftMessage !== undefined
      ? { giftMessage: row.giftMessage }
      : {}),
    requiresOtp: row.requiresOtp,
    otpVerifiedAt: row.otpVerifiedAt ? row.otpVerifiedAt.toISOString() : null,
    tags: [],
    ...(row.assigneeId ? { assignee: row.assigneeId } : {}),
    history: [],
    notes: [],
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listOrdersByPhoneSlim(phone: string): Promise<Order[]> {
  const rows = await findPhoneRowsSlim(phone);
  return rows.map(phoneSlimRowToOrder);
}

export interface OrderListFilters {
  status?: string;
  paymentStatus?: string;
  /** TS-domain payment method (lowercase); unmapped values match nothing. */
  paymentMethod?: string;
  courier?: string;
  search?: string;
  /** ADV-26 (BUILD-LITE): workflow-stage filter — orders carrying the
   *  `stage:<stageId>` tag (src/orders/stages.ts). A SQL tag condition,
   *  never a post-filter, so totals/counts stay truthful. */
  stageId?: string;
  /** List v2 (doc 17 O6-2): sort key from src/orders/list-v2. Absent =
   *  the historical createdAt-desc order every existing consumer sees. */
  sort?: OrderListSort;
  page: number;
  pageSize: number;
}

const ORDER_LIST_ORDER_BY: Record<OrderListSort, Record<string, string>[]> = {
  createdAt_desc: [{ createdAt: "desc" }],
  createdAt_asc: [{ createdAt: "asc" }],
  totalPoisha_desc: [{ totalPoisha: "desc" }, { createdAt: "desc" }],
  totalPoisha_asc: [{ totalPoisha: "asc" }, { createdAt: "desc" }],
  // Enum order in the schema follows the fulfilment lifecycle, so a
  // status sort groups orders the way the kanban reads.
  status_asc: [{ status: "asc" }, { createdAt: "desc" }],
  status_desc: [{ status: "desc" }, { createdAt: "desc" }],
};

export async function listOrders(
  filters: OrderListFilters,
  opts?: {
    /**
     * Admin-list read (see ORDER_LIST_INCLUDE): newest-4 history +
     * pickup-only notes instead of the full relations. Opt-in —
     * the default read (detail-style consumers, sms-ingest) keeps
     * the complete ORDER_INCLUDE.
     */
    slim?: boolean;
  },
): Promise<{ rows: Order[]; total: number }> {
  const where: Record<string, unknown> = { deletedAt: null };
  if (filters.status) where.status = filters.status;
  if (filters.paymentStatus) where.paymentStatus = filters.paymentStatus;
  if (filters.paymentMethod) {
    const dbMethod = PAYMENT_METHOD_TO_DB[filters.paymentMethod];
    if (!dbMethod) return { rows: [], total: 0 };
    where.paymentMethod = dbMethod;
  }
  if (filters.courier) where.courier = filters.courier;
  if (filters.stageId) Object.assign(where, stageTagWhere(filters.stageId));
  if (filters.search) {
    // List v2 (O6-2): the shared search OR (adds district +
    // phone-suffix matching) lives in src/orders/list-v2 so the rows
    // and the status counts can never disagree about a search.
    where.OR = orderSearchOr(filters.search);
  }
  const orderBy = (filters.sort ? ORDER_LIST_ORDER_BY[filters.sort] : [{ createdAt: "desc" }]) as never;
  const page = {
    skip: (filters.page - 1) * filters.pageSize,
    take: filters.pageSize,
  };
  if (opts?.slim) {
    const [total, slimRows] = await Promise.all([
      prisma.order.count({ where: where as never }),
      prisma.order.findMany({
        where: where as never,
        orderBy,
        ...page,
        include: ORDER_LIST_INCLUDE,
      }),
    ]);
    return {
      rows: slimRows.map((r) =>
        // The slim include returns history newest-first; restore
        // the ascending order orderRowToOrder (and every consumer)
        // expects before mapping.
        orderRowToOrder({ ...r, history: [...r.history].reverse() } as unknown as OrderRow),
      ),
      total,
    };
  }
  const [total, rows] = await Promise.all([
    prisma.order.count({ where: where as never }),
    prisma.order.findMany({
      where: where as never,
      orderBy,
      ...page,
      include: ORDER_INCLUDE,
    }),
  ]);
  return { rows: rows.map(orderRowToOrder), total };
}

/* ------------------------------------------------------------------ */
/* Variant price source (public checkout)                              */
/* ------------------------------------------------------------------ */

export interface ServerVariantSnapshot {
  variantId: string;
  productName: string;
  sku: string;
  unitPricePoisha: number;
  stock: number;
  /** Wave 15: the owning product's type + component-derived bundle
   *  availability (null for non-bundles / component-less bundles).
   *  Checkout pre-checks use the bundle number when the product-types
   *  flag is ON — a bundle variant's own stock cache is not the
   *  sellable count. */
  productType: string;
  bundleAvailability: number | null;
  /** Wave 20: the owning product's per-unit weight (Product.weightGrams,
   *  0 when unset) — the create route sums weight x qty into the
   *  shipping engine's totalWeightGrams. */
  weightGrams: number;
  /** Wave 20: the owning product's category slug — the create route's
   *  COD rules (orders.rules.cod_disabled_categories) match on it. */
  categorySlug: string;
  /** Wave 21: the owning product's preorder deposit percent
   *  (Product.preorderDepositPercent, wave-15 terms of record), or
   *  null when the product carries no preorder deposit term. The
   *  create routes price the preorder-deposit advance candidate from
   *  it for PREORDER lines. */
  preorderDepositPercent: number | null;
}

/**
 * Server-side price/SKU/name/stock source for checkout — a Prisma
 * ProductVariant query (the route's documented replacement for the
 * TEMPORARY catalog mock map). Prices are purchase-time snapshotted
 * onto OrderItems by the caller; stock is the variant's denormalized
 * cache (the stock_movements ledger stays the inventory module's
 * source of truth, unchanged by this swap).
 */
export async function getVariantSnapshots(
  variantIds: string[],
): Promise<Map<string, ServerVariantSnapshot>> {
  const variants = await prisma.productVariant.findMany({
    where: { id: { in: variantIds }, deletedAt: null },
    include: {
      product: {
        select: {
          titleEn: true,
          type: true,
          weightGrams: true,
          preorderDepositPercent: true,
          category: { select: { slug: true } },
          bundleComponents: {
            select: { quantity: true, componentVariant: { select: { stock: true } } },
          },
        },
      },
    },
  });
  const map = new Map<string, ServerVariantSnapshot>();
  for (const v of variants) {
    const components = v.product.bundleComponents ?? [];
    map.set(v.id, {
      variantId: v.id,
      productName: v.product.titleEn,
      sku: v.sku,
      unitPricePoisha: v.pricePoisha,
      stock: v.stock,
      productType: v.product.type,
      weightGrams: v.product.weightGrams ?? 0,
      categorySlug: v.product.category.slug,
      preorderDepositPercent: v.product.preorderDepositPercent ?? null,
      bundleAvailability:
        v.product.type === "BUNDLE" && components.length > 0
          ? computeBundleAvailability(
              components.map((c) => ({ quantity: c.quantity, componentStock: c.componentVariant.stock })),
            )
          : null,
    });
  }
  return map;
}

/* ------------------------------------------------------------------ */
/* Stock reservation for order lines (wave 19, plan 17 batch O1)       */
/* ------------------------------------------------------------------ */

/**
 * Reserve EVERY ordinary order line through the stock ledger, inside
 * the create transaction — the generalisation of the wave-15 bundle
 * component seam (src/catalog/product-types.ts) to all items:
 *
 *  - Quantities are aggregated per variant (duplicate lines claim
 *    once) and claimed in sorted variant-id order, so concurrent
 *    creates take variant row locks in the same sequence.
 *  - The claim is a GUARDED decrement (UPDATE ... WHERE stock >= qty):
 *    the row lock + predicate re-check make oversell impossible under
 *    concurrency. A failed claim throws BundleStockError — the typed
 *    INSUFFICIENT_STOCK error both create routes already map to a 400 —
 *    and the whole create transaction rolls back: no order, no partial
 *    reserves, nothing.
 *  - Each claimed line writes the same ledger shape as the bundle
 *    seam: a SALE_RESERVE StockMovement (referenceType "ORDER",
 *    referenceId = order id) against the default warehouse, and an
 *    InventoryItem upsert whose quantityOnHand mirrors the variant
 *    cache with quantityReserved incremented. If no warehouse exists,
 *    the cache still moves and the movement is skipped with a warning
 *    (the bundle seam's ledgerPending precedent).
 *  - BUNDLE line variants are SKIPPED while the product-types flag is
 *    ON (validateProductTypeRules reports them): the bundle variant is
 *    a pricing shell — deductBundleComponents reserves its components
 *    instead, and claiming the shell too would double-claim. While the
 *    flag is OFF the set is empty and a bundle variant's own cache is
 *    claimed like any other line, matching the routes' pre-check.
 *  - SIMPLE, PREORDER and DIGITAL lines all reserve. PREORDER: the
 *    routes already gate preorder lines on the variant cache (the cap
 *    in validateProductTypeRules is an ADDITIONAL gate), so claiming
 *    keeps create semantics identical — a preorder unit now also holds
 *    its stock. DIGITAL: delivery is by grant, but the routes check
 *    the same cache, so claiming keeps one uniform stock truth.
 *
 * There is NO commit step at DELIVERED: this codebase never
 * implemented reserve->commit for any item (the wave-15 header
 * documents SALE_RESERVE as the terminal ledger state for bundle
 * components), so ordinary reservations are likewise terminal at
 * delivery. RETURNED orders are NOT auto-restocked here — restocking
 * is the RMA/QC decision (plan 17, batch O7).
 */
async function reserveOrderLineItems(
  tx: ProductTypesTx,
  items: Order["items"],
  bundleVariantIds: ReadonlySet<string>,
  orderId: string,
  orderNo: string,
): Promise<void> {
  const wantedRaw = new Map<string, number>();
  for (const item of items) {
    if (bundleVariantIds.has(item.variantId)) continue;
    wantedRaw.set(item.variantId, addQty(wantedRaw.get(item.variantId) ?? 0, item.quantity));
  }
  // Wave 59: stock columns are whole units — the claim per variant is
  // stockClaimUnits of the AGGREGATED quantity (ceil for a fractional
  // total; identity for integer lines). Order-edit deltas use the same
  // aggregate-then-claim rule, and releases recompute from these same
  // movements, so claims, edits and releases stay symmetric.
  const wanted = new Map<string, number>();
  for (const [variantId, total] of wantedRaw) {
    wanted.set(variantId, stockClaimUnits(total));
  }
  if (wanted.size === 0) return;
  const warehouse = await tx.warehouse.findFirst({
    where: { deletedAt: null, isActive: true },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  for (const variantId of [...wanted.keys()].sort()) {
    const qty = wanted.get(variantId) ?? 0;
    const variant = await tx.productVariant.findUnique({
      where: { id: variantId },
      select: { stock: true, sku: true },
    });
    if (!variant) {
      throw new BundleStockError(`Variant ${variantId} vanished during order create.`, {
        variantId,
        sku: "",
        available: 0,
        required: qty,
      });
    }
    // The atomic claim: guarded decrement. count 0 means another
    // transaction took the stock first (or it never sufficed) — fail
    // the whole order rather than oversell.
    const claimed = await tx.productVariant.updateMany({
      where: { id: variantId, deletedAt: null, stock: { gte: qty } },
      data: { stock: { decrement: qty } },
    });
    if (claimed.count !== 1) {
      throw new BundleStockError(`Insufficient stock for ${variant.sku}.`, {
        variantId,
        sku: variant.sku,
        available: variant.stock,
        required: qty,
      });
    }
    if (!warehouse) {
      console.warn(
        `[orders] stock reserve for order ${orderNo}: no warehouse to book the ledger movement against (variant ${variantId}, qty ${qty}) — stock cache moved, movement skipped.`,
      );
      continue;
    }
    // Re-read after the claim so the movement's before/after are the
    // committed figures even when a concurrent claim landed first.
    const afterRow = await tx.productVariant.findUnique({
      where: { id: variantId },
      select: { stock: true },
    });
    const after = afterRow?.stock ?? variant.stock - qty;
    const before = after + qty;
    await tx.stockMovement.create({
      data: {
        variantId,
        warehouseId: warehouse.id,
        type: "SALE_RESERVE",
        quantityDelta: -qty,
        quantityBefore: before,
        quantityAfter: after,
        referenceType: "ORDER",
        referenceId: orderId,
        reason: `Stock reserve for order ${orderNo}`,
        actorId: null,
      },
    });
    await tx.inventoryItem.upsert({
      where: { variantId_warehouseId: { variantId, warehouseId: warehouse.id } },
      create: {
        variantId,
        warehouseId: warehouse.id,
        quantityOnHand: after,
        quantityReserved: qty,
      },
      update: {
        quantityOnHand: after,
        quantityReserved: { increment: qty },
      },
    });
  }
}

/**
 * Release every unreleased SALE_RESERVE an order holds (ordinary
 * lines AND bundle components), restoring the variant caches. Runs on
 * CANCELLED from both status funnels, right after the wave-15 bundle
 * release; unlike that function this one is NOT gated by the
 * product-types flag, so a reserve written while the flag was ON is
 * still released if the flag has since been turned OFF.
 *
 * Ledger-idempotent, grouped per (variant, warehouse): released
 * quantity is recomputed from the persisted SALE_RELEASE movements on
 * every call, so a second run (or a run after the bundle release
 * already freed everything) is a strict no-op. Never throws — callers
 * run it after the status commit (delivered-hooks discipline).
 */
export async function releaseOrderStockReservations(orderId: string): Promise<void> {
  try {
    const reserves = await prisma.stockMovement.findMany({
      where: { referenceType: "ORDER", referenceId: orderId, type: "SALE_RESERVE" },
      select: { variantId: true, warehouseId: true, quantityDelta: true },
    });
    if (reserves.length === 0) return;
    const releases = await prisma.stockMovement.findMany({
      where: { referenceType: "ORDER", referenceId: orderId, type: "SALE_RELEASE" },
      select: { variantId: true, warehouseId: true, quantityDelta: true },
    });
    const keyOf = (variantId: string, warehouseId: string) => `${variantId}|${warehouseId}`;
    const reservedByKey = new Map<string, { variantId: string; warehouseId: string; qty: number }>();
    for (const r of reserves) {
      const key = keyOf(r.variantId, r.warehouseId);
      const entry = reservedByKey.get(key) ?? { variantId: r.variantId, warehouseId: r.warehouseId, qty: 0 };
      entry.qty += -r.quantityDelta;
      reservedByKey.set(key, entry);
    }
    const releasedByKey = new Map<string, number>();
    for (const r of releases) {
      const key = keyOf(r.variantId, r.warehouseId);
      releasedByKey.set(key, (releasedByKey.get(key) ?? 0) + r.quantityDelta);
    }
    for (const { variantId, warehouseId, qty } of reservedByKey.values()) {
      const outstanding = qty - (releasedByKey.get(keyOf(variantId, warehouseId)) ?? 0);
      if (outstanding <= 0) continue;
      await prisma.$transaction(async (tx) => {
        // Recompute inside the transaction: a concurrent release run
        // for the same order may have freed some (or all) of this
        // group since the outer scan — release only what is still
        // outstanding so two runs can never double-restore.
        const releasedNow = await tx.stockMovement.aggregate({
          where: {
            referenceType: "ORDER",
            referenceId: orderId,
            type: "SALE_RELEASE",
            variantId,
            warehouseId,
          },
          _sum: { quantityDelta: true },
        });
        const toRelease = qty - (releasedNow._sum.quantityDelta ?? 0);
        if (toRelease <= 0) return;
        // Guarded increment back, then re-read so the movement's
        // before/after are the committed figures.
        const restored = await tx.productVariant.updateMany({
          where: { id: variantId },
          data: { stock: { increment: toRelease } },
        });
        if (restored.count !== 1) return;
        const row = await tx.productVariant.findUnique({
          where: { id: variantId },
          select: { stock: true },
        });
        if (!row) return;
        const after = row.stock;
        const before = after - toRelease;
        await tx.stockMovement.create({
          data: {
            variantId,
            warehouseId,
            type: "SALE_RELEASE",
            quantityDelta: toRelease,
            quantityBefore: before,
            quantityAfter: after,
            referenceType: "ORDER",
            referenceId: orderId,
            reason: "Order stock reservation released (order cancelled)",
            actorId: null,
          },
        });
        await tx.inventoryItem.upsert({
          where: { variantId_warehouseId: { variantId, warehouseId } },
          create: {
            variantId,
            warehouseId,
            quantityOnHand: after,
            quantityReserved: 0,
          },
          update: {
            quantityOnHand: after,
            quantityReserved: { decrement: toRelease },
          },
        });
      });
    }
    // W0 follow-up (doc 21 G3-9): a release that restores stock can
    // revive a sold-out variant — offer the released variants to the
    // back-in-stock producer, which re-checks stock + pending signups
    // and dedupes by job id, so nobody is notified twice.
    const releasedVariantIds = [
      ...new Set([...reservedByKey.values()].map((r) => r.variantId)),
    ];
    if (releasedVariantIds.length > 0) {
      void import("../storefront-ux/back-in-stock-notify")
        .then((m) => {
          for (const variantId of releasedVariantIds) {
            void m.notifyBackInStockForVariant(variantId);
          }
        })
        .catch(() => {});
    }
  } catch (err) {
    console.error(`[orders] stock reservation release failed for order ${orderId}:`, err);
  }
}

/* ------------------------------------------------------------------ */
/* Create (public checkout)                                            */
/* ------------------------------------------------------------------ */

export interface CreateOrderRecordInput {
  incompleteSessionKey?: string;
  idempotencyKey: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  /** CRM W2: id of the LOGGED-IN customer placing this order, when the
   *  caller authenticated one AND their account phone matches
   *  customerPhone. Only then may the order refresh the stored
   *  name/email; a guest order never renames an existing record
   *  (anyone can type someone else's number at guest checkout). */
  authenticatedCustomerId?: string;
  address: BdAddress;
  items: Order["items"];
  pricing: {
    subtotalPoisha: number;
    discountPoisha: number;
    shippingPoisha: number;
    codFeePoisha: number;
    taxPoisha: number;
    totalPoisha: number;
  };
  paymentMethod: PaymentMethod;
  riskScore: number;
  /** CRM W3: frozen fraud assessment snapshot (src/fraud/reasons.ts
   *  fraudReasonsSnapshot) persisted on Order.fraudReasons so the
   *  score is explainable later. Callers that ran scoreFraud pass it;
   *  unscored paths omit it and the column stays NULL ("reasons not
   *  stored" — never reconstructed after the fact). */
  fraudReasons?: import("../fraud/reasons").FraudReasonsSnapshot | null;
  /** Applied coupon (code + pipeline discount), or null. A CouponUsage
   *  row is written only when this code exists as a DB Coupon row. */
  appliedCoupon: { code: string; discountPoisha: number } | null;
  note?: string;
  /** Create channel stored on Order.source. Defaults to "website"
   *  (public checkout); the admin manual-create route passes "manual". */
  source?: string;
  /** Checkout language (language wave L1, audit 03 F4): the locale
   *  the visitor was shopping in, persisted on Order.locale and used
   *  to refresh Customer.locale. The public checkout route passes the
   *  client-sent active locale (falling back to the request locale);
   *  manual create passes the store default. Omitted/invalid values
   *  fall back inside the create to the customer's saved account
   *  preference, then their stored Customer.locale, then "bn" — so a
   *  path with no session signal (abandoned-checkout conversion)
   *  still addresses the customer in their known language. */
  locale?: string;
  /** Reseller attribution stored on Order.resellerId (wave 6): the
   *  public checkout route and the admin manual-create route resolve
   *  the submitted ?ref= code via resolveResellerAttribution (ACTIVE
   *  resellers only) and pass the id here, so attribution is recorded
   *  at create instead of patched later. */
  resellerId?: string;
  /** Affiliate attribution stored on Order.affiliatePartnerId
   *  (wave 3B): the public checkout route resolves the submitted
   *  ?aff= code via resolveAffiliateAttribution (ACTIVE partners
   *  only) and passes the id here, so attribution is recorded at
   *  create instead of patched later — the delivered-order hook
   *  reads it to record the partner's commission. */
  affiliatePartnerId?: string;
  /** Affiliate click id (programme Phase 1): when present it is
   *  validated inside the create transaction (partner match, window
   *  open, not already converted) and frozen on
   *  Order.affiliateClickId; an invalid click drops the affiliate
   *  attribution. Stacking/self-purchase/ACTIVE re-validation of
   *  affiliatePartnerId also happens in the transaction regardless
   *  of what the caller resolved — see the programme snapshot block
   *  in createOrderRecord. */
  affiliateClickId?: string;
  /** Loyalty redemption (programme Phase 1): the caller (public
   *  checkout) authenticated the customer, sized the redemption
   *  against their balance + programme caps, and already folded
   *  redeemPoisha into pricing.discountPoisha / totalPoisha. The
   *  REDEEM ledger entry + Order snapshot columns are written HERE
   *  inside the create transaction under the customer row lock,
   *  with balance/caps re-validated — a race throws
   *  LoyaltyRedemptionError and rolls the whole create back (the
   *  gift-card precedent). customerId must be the order's customer
   *  (resolved by phone in the transaction). Null/omitted = no
   *  redemption; ignored unless module.loyalty is ON (a redemption
   *  priced while the flag was ON but submitted after it flipped
   *  OFF fails loudly rather than silently keeping the discount). */
  loyaltyRedemption?: { customerId: string; points: number; redeemPoisha: number } | null;
  /** Loyalty referral code (wave 4B): the optional ?referral= code
   *  captured client-side (src/loyalty/referral-capture.ts). Unlike
   *  reseller/affiliate attribution there is no Order column for it —
   *  the binding target is the Referral row, and it can only be
   *  resolved once the referee Customer exists, so the RAW code rides
   *  in and bindReferralInTx resolves + binds it inside the create
   *  transaction, in the same region where the upserted customer's
   *  identity is known. An unknown/ineligible code binds nothing and
   *  never fails the order. */
  referralCode?: string;
  /** Per-vendor parcel shipping (programme Phase 5): the ACTUAL
   *  parcel quote per slice key (vendorId, or "__house__"), from
   *  src/checkout/vendor-shipping quoteCheckoutShipping. Passed only
   *  when module.multi_vendor is ON, marketplace.shippingMode is
   *  PER_VENDOR, and the order is not pickup. The create transaction
   *  freezes these verbatim on VendorSubOrder.shippingPoisha ONLY
   *  when they cover every minted slice and sum exactly to
   *  pricing.shippingPoisha; any mismatch (a free-shipping coupon /
   *  tier waiver zeroed the charged total, or attribution moved
   *  between quote and transaction) falls back to the Phase-1
   *  allocation, so slice shipping always sums to the charged
   *  order shipping and the customer total never changes here. */
  parcelShippingPoisha?: Record<string, number>;
  /** Advance requirement (wave 21, doc 17 batch O3): the winning
   *  amount from the caller's MAX computation over the rules
   *  threshold, the fraud band, prepaid-full-total, preorder deposits
   *  and staff-set amounts (src/orders/advance.pickAdvanceRequirement).
   *  Persisted on the Order row; a positive value also writes an order
   *  note in the create transaction so the requirement is visible on
   *  the order timeline from birth. 0/omitted = no advance. */
  advanceRequiredPoisha?: number;
  /** Bilingual winning-rule label (src/orders/advance
   *  ADVANCE_REASON_LABELS); stored verbatim on Order.advanceReason. */
  advanceReason?: string;
  /** Persisted on Order.requiresOtp (the fraud band's OTP flag). The
   *  OTP challenge itself is issued/verified by the O3-2 service. */
  requiresOtp?: boolean;
  /** Delivery slot ID (wave 27, doc 17 batch O9-2): callers resolve
   *  the customer's/staff's submitted id against the configured set
   *  (src/checkout/delivery-slots) and pass the canonical id here;
   *  persisted verbatim on Order.deliverySlot. */
  deliverySlot?: string;
  /** Gift message (wave 27): persisted verbatim on Order.giftMessage
   *  ("" = gift requested with no message); omit for no gift. */
  giftMessage?: string;
  /** Gift-card redemption (ADV-18): the checkout route resolved +
   *  read-only validated the code; the redemption itself is written
   *  HERE, inside the create transaction, by
   *  src/marketing/gift-cards.redeemGiftCardInTx (card row locked,
   *  balance re-derived from the ledger under the lock). A failure
   *  throws GiftCardRedemptionError and rolls the whole create back —
   *  an order is never born claiming gift-card coverage it did not
   *  record. pricing.totalPoisha is already net of the redemption. */
  giftCardRedemption?: { cardId: string; amountPoisha: number; codeLast4: string } | null;
  /** Store-credit redemption (CRM W7): the caller (public checkout)
   *  authenticated the customer (account phone = checkout phone),
   *  sized the amount against balance + amount due, and already
   *  folded it into pricing.totalPoisha. The debit itself is a
   *  conditional update + ledger entry HERE in the create
   *  transaction (src/customers/store-credit.debitStoreCreditInTx);
   *  a raced/insufficient balance throws StoreCreditError and rolls
   *  the whole create back. customerId must be the order's customer
   *  (resolved by phone in the transaction). No feature flag —
   *  store credit is a core tender. Null/omitted = none. */
  storeCreditRedemption?: { customerId: string; amountPoisha: number } | null;
  /** Restaurant kitchen ticket (ADV-23, wave 56): the callers (the
   *  public orders route and createManualOrder) validated the
   *  submitted `restaurant` selection against the effective
   *  restaurant.config while module.restaurant is ON
   *  (src/restaurant/tickets.prepareKitchenTicket) and pass the
   *  validated spec here; the KitchenTicket row is written INSIDE
   *  this create transaction (the gift-card precedent above), so an
   *  order is never born claiming a kitchen ticket it did not record
   *  — and a rolled-back create leaves no orphan ticket. Null/omitted
   *  = not a restaurant order. */
  kitchenTicket?: { fulfilmentType: "DINE_IN" | "TAKEAWAY"; tableLabel: string | null } | null;
  /** Service booking (ADV-23 vertical 2, wave 56): the callers (the
   *  public orders route and createManualOrder) validated the
   *  submitted `booking` selection against services.config while
   *  module.services is ON (src/services/bookings.prepareServiceBooking)
   *  and pass the validated write spec here; the ServiceBooking row
   *  is written INSIDE this create transaction, and CAPACITY is
   *  enforced here — the BOOKED rows conflicting with the slot
   *  (buffer included) are counted in-transaction and a full slot
   *  throws ServiceBookingCapacityError, rolling the whole create
   *  back: an order is never born claiming a booking it did not
   *  record, and a slot is never oversold by a stale availability
   *  read. Null/omitted = not a booking order. */
  serviceBooking?: ServiceBookingWriteSpec | null;
  /** Rental booking (ADV-23 vertical 3, wave 56): the callers (the
   *  public orders route and createManualOrder) validated the
   *  submitted `rental` selection against rental.config while
   *  module.rental is ON (src/rental/bookings.prepareRentalBooking)
   *  and pass the validated spec here — dates, inclusive day count
   *  and the deposit frozen from the config + the line's price. The
   *  RentalBooking row is written INSIDE this create transaction,
   *  and AVAILABILITY is enforced here: the live rentals (stored
   *  ACTIVE or OVERDUE — an overdue unit is still physically out)
   *  overlapping the requested window are counted in-transaction
   *  against the variant's ProductVariant.stock, and a fully
   *  booked window throws RentalCapacityError, rolling the whole
   *  create back. The rental line is also EXCLUDED from the
   *  generic SALE_RESERVE stock claim below (see
   *  reserveOrderLineItems call): the variant's stock is the
   *  physical fleet size and the overlap count is the rental
   *  line's stock control — claiming the unit through the sale
   *  ledger too would double-count it and never return it
   *  (SALE_RESERVE is terminal at delivery). The deposit money
   *  itself never passes through here: the callers already folded
   *  spec.depositPoisha into pricing.totalPoisha via the pricing
   *  pipeline's rentalDepositPoisha line. Null/omitted = not a
   *  rental order. */
  rentalBooking?: RentalWriteSpec | null;
  /** Real EMI snapshot (EMI W3): the caller (public checkout)
   *  re-validated the customer's {bankId, months} selection against
   *  the FINAL total via src/payments/emi/order.validateEmiSelection
   *  and passes the SERVER-quote snapshot here; it is frozen on the
   *  Order.emi* columns in this transaction with emiStatus
   *  "pending". pricing.totalPoisha stays the principal (gateway
   *  charges customer-borne interest on top). Null/omitted = no EMI,
   *  byte-identical create. */
  emiSnapshot?: import("../payments/emi/order").EmiOrderSnapshot | null;
}

/**
 * Raised inside the create transaction when a service booking's
 * slot is full (see CreateOrderRecordInput.serviceBooking). The
 * create seams translate it to 409 BOOKING_SLOT_FULL — the
 * GiftCardRedemptionError pattern of a domain error the caller
 * maps, never a 500.
 */
export class ServiceBookingCapacityError extends Error {
  readonly code = "BOOKING_SLOT_FULL";
  constructor(message: string) {
    super(message);
    this.name = "ServiceBookingCapacityError";
  }
}

/**
 * Raised inside the create transaction when a rental window is
 * fully booked (see CreateOrderRecordInput.rentalBooking). The
 * create seams translate it to 409 RENTAL_NOT_AVAILABLE — the same
 * domain-error pattern as ServiceBookingCapacityError above.
 */
export class RentalCapacityError extends Error {
  readonly code = "RENTAL_NOT_AVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "RentalCapacityError";
  }
}

/**
 * Raised inside the create transaction when the applied coupon's
 * usage limits were exhausted between the caller's snapshot
 * evaluation (evaluateOrderCoupon reads the marketing snapshot)
 * and this create (audit F2b). The Coupon row is locked FOR UPDATE
 * and usages are re-counted inside the transaction, so concurrent
 * creates can never all pass a limit-1 coupon on a stale snapshot.
 * The create seams translate it to 409 COUPON_LIMIT_REACHED;
 * `reason` carries the applyCoupon reason code
 * ("usage_limit_reached" | "per_user_limit_reached") so surfaces
 * can reuse the existing coupon-reason copy.
 */
export class CouponLimitError extends Error {
  readonly code = "COUPON_LIMIT_REACHED";
  constructor(
    readonly reason: "usage_limit_reached" | "per_user_limit_reached",
    message: string,
  ) {
    super(message);
    this.name = "CouponLimitError";
  }
}

/**
 * Raised inside the create transaction when a loyalty redemption
 * fails re-validation (balance raced down, caps no longer met,
 * customer mismatch, flag flipped OFF after pricing). The create
 * seams translate it to 422 LOYALTY_REDEMPTION_REJECTED — the
 * GiftCardRedemptionError pattern.
 */
export class LoyaltyRedemptionError extends Error {
  readonly code = "LOYALTY_REDEMPTION_REJECTED";
  constructor(message: string) {
    super(message);
    this.name = "LoyaltyRedemptionError";
  }
}

export type CreateOrderRecordResult =
  | {
      replayed: false;
      orderId: string;
      orderNo: string;
      createdAt: string;
      /** DB id of the checkout note row, when a note was supplied. */
      noteId: string | null;
      /** Gift-card balance (poisha) after this order's redemption,
       *  derived from the ledger inside the create transaction;
       *  null when the order redeemed no gift card. */
      giftCardBalanceAfterPoisha: number | null;
      /** Store-credit balance (poisha) after this order's debit;
       *  null when the order applied no store credit. */
      storeCreditBalanceAfterPoisha: number | null;
      /** Programme Phase 1 outcome frozen on the order: winning
       *  commission channel, loyalty redemption actually taken, and
       *  how many VendorSubOrder slices were minted (0 when
       *  multi-vendor is OFF or no line resolved to a vendor). */
      commissionChannel: "RESELLER" | "AFFILIATE" | "NONE";
      loyaltyRedeemedPoints: number;
      loyaltyRedeemPoisha: number;
      subOrderCount: number;
    }
  | { replayed: true; existing: OrderRow };

/* ------------------------------------------------------------------ */
/* VAT split recording (wave 7)                                        */
/* ------------------------------------------------------------------ */

/**
 * Split a VAT-INCLUSIVE total into its VAT portion at a rate in basis
 * points: vat = round(total * rate / (10000 + rate)); the remainder is
 * the net. Pure — the ERP sales-VAT report's rows are derived from
 * exactly these recorded figures (net = totalPoisha − vatPoisha).
 */
export function computeVatInclusiveSplit(
  totalPoisha: number,
  vatRateBps: number,
): { vatPoisha: number; netPoisha: number } {
  const vatPoisha = Math.round((totalPoisha * vatRateBps) / (10000 + vatRateBps));
  return { vatPoisha, netPoisha: totalPoisha - vatPoisha };
}

/**
 * The configured VAT rate (Settings key `accounting.vat_rate_bps`,
 * basis points), or null when not configured. There is NO default
 * rate: an unset/blank/invalid value means order creation records no
 * VAT split. A settings-read failure also resolves to null — VAT
 * bookkeeping must never break checkout.
 */
async function readConfiguredVatRateBps(): Promise<number | null> {
  try {
    const raw = await getSetting("accounting.vat_rate_bps");
    if (raw === null || raw.trim() === "") return null;
    const rate = Number.parseInt(raw, 10);
    if (!Number.isInteger(rate) || rate <= 0 || rate > 10000) return null;
    return rate;
  } catch {
    return null;
  }
}

function isUniqueViolation(e: unknown, field?: string): boolean {
  if (typeof e !== "object" || e === null || !("code" in e)) return false;
  const err = e as { code?: string; meta?: { target?: unknown } };
  if (err.code !== "P2002") return false;
  if (!field) return true;
  const target = err.meta?.target;
  return Array.isArray(target) ? target.includes(field) : String(target ?? "").includes(field);
}

/** Asia/Dhaka calendar day as YYYYMMDD — order numbers are sequenced
 *  per LOCAL day (the shop's day), not per UTC day. */
function dhakaDayStamp(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}${part("month")}${part("day")}`;
}

/**
 * Human order numbers (wave 20, plan 17 batch O2): ORD-YYYYMMDD-NNNN,
 * sequenced per Asia/Dhaka day from the OrderSequence counter INSIDE
 * the create transaction. The INSERT ... ON CONFLICT DO UPDATE ...
 * RETURNING increment is atomic, so concurrent creates can never draw
 * the same sequence (and a rolled-back create simply skips a number —
 * gaps are acceptable, duplicates are not). NNNN is zero-padded to 4
 * and grows past 9999 naturally. This replaces the old ORD-<epoch-ms>
 * scheme (timestamp-based: guessable, leaked volume); existing orders
 * keep their historical numbers — nothing renumbers history. The
 * orderNo @unique constraint remains as the backstop.
 */
export async function nextOrderNoTx(tx: ProductTypesTx): Promise<string> {
  const day = dhakaDayStamp();
  const rows = await tx.$queryRaw<{ lastSeq: number }[]>`
    INSERT INTO "OrderSequence" ("day", "lastSeq")
    VALUES (${day}, 1)
    ON CONFLICT ("day") DO UPDATE
    SET "lastSeq" = "OrderSequence"."lastSeq" + 1
    RETURNING "lastSeq"`;
  const seq = rows[0]?.lastSeq ?? 1;
  return `ORD-${day}-${String(seq).padStart(4, "0")}`;
}

/* ------------------------------------------------------------------ */
/* Programme snapshot (marketplace/loyalty Phase 1)                    */
/* ------------------------------------------------------------------ */

/**
 * Order-create programme foundations, all inside createOrderRecord's
 * transaction so every create path (public checkout, manual, funnel
 * fallback, abandoned conversion, exchange) snapshots identically:
 *
 *  - Vendor attribution (module.multi_vendor ON only): each line
 *    resolves through an APPROVED VendorProduct of an ACTIVE vendor;
 *    vendorId / vendorProductId / commission bps, the line's
 *    allocated discount share and merchandise base freeze on
 *    OrderItem, and one VendorSubOrder per vendor (plus a house
 *    slice, vendorId NULL, when house lines mix with vendor lines —
 *    so slice money sums to the order money) is minted in the same
 *    transaction. Flag OFF: no resolution, no sub-orders, item
 *    snapshot columns keep their defaults — checkout is unchanged.
 *  - Commission stacking: reseller XOR affiliate, reseller wins. A
 *    suppressed affiliate is NOT stored (affiliatePartnerId stays
 *    NULL) and commissionChannel records the winner. Affiliate
 *    attribution is re-validated here (partner ACTIVE, not a
 *    self-purchase — partner phone !== customer phone, click window
 *    when a click id was provided); the rate/click snapshot is
 *    written only while module.loyalty is ON, matching the flag
 *    that gates the programme. Legacy code-only affiliate
 *    attribution (flag OFF, no reseller) keeps its pre-programme
 *    behaviour of storing affiliatePartnerId.
 *  - Loyalty: earn base (merchandise after discounts, excluding
 *    shipping/COD/tax) and the resolved programme config freeze on
 *    the Order while module.loyalty (or multi-vendor, for the
 *    config) is ON; a redemption is reserved by appending the
 *    REDEEM ledger entry under the customer row lock.
 *  - Shipping: the customer total is NEVER recomputed here. Phase 5
 *    quotes true per-vendor parcels at checkout
 *    (src/checkout/vendor-shipping); when the caller passes that
 *    parcel map (input.parcelShippingPoisha) and it still sums to
 *    the charged shipping, each slice freezes its ACTUAL parcel
 *    quote. Otherwise the already-priced shipping is ALLOCATED
 *    across slices (PER_VENDOR fallback: proportional to
 *    merchandise base; PER_ORDER: the whole charge sits on the
 *    house slice, or the largest vendor slice when there is no
 *    house slice). COD/tax remain allocated either way (COD is
 *    order-level by decision).
 */

interface VendorLineSnapshot {
  vendorId: string;
  vendorProductId: string;
  commissionBps: number;
}

/** variantId -> vendor snapshot for APPROVED listings of ACTIVE
 *  vendors. Deterministic when several approved listings claim one
 *  variant: earliest createdAt, then id — the first approved
 *  listing owns the line until staff un-approves it. */
async function resolveVendorSnapshotsTx(
  tx: ProductTypesTx,
  variantIds: string[],
): Promise<Map<string, VendorLineSnapshot>> {
  const map = new Map<string, VendorLineSnapshot>();
  if (variantIds.length === 0) return map;
  const listings = await tx.vendorProduct.findMany({
    where: {
      variantId: { in: variantIds },
      approval: "APPROVED",
      deletedAt: null,
      vendor: { status: "ACTIVE", deletedAt: null },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      variantId: true,
      vendorId: true,
      commissionBps: true,
      vendor: { select: { commissionBps: true } },
    },
  });
  for (const listing of listings) {
    if (!listing.variantId || map.has(listing.variantId)) continue;
    map.set(listing.variantId, {
      vendorId: listing.vendorId,
      vendorProductId: listing.id,
      commissionBps: resolveListingCommissionBps({ listingCommissionBps: listing.commissionBps, vendorCommissionBps: listing.vendor.commissionBps }),
    });
  }
  return map;
}

/**
 * The documented create transaction (formerly createOrderTransactionSteps
 * in the public route — now implemented):
 *   1. customer find-or-create by normalized phone (+ default Address)
 *   2. Order + OrderItems with purchase-time snapshots
 *   3. OrderStatusHistory (null -> PENDING)
 *   4. Payment row (UNPAID until a gateway verifies)
 *   5. CouponUsage row when the applied coupon exists in the DB
 *      (@@unique([couponId, orderId]) backstop) — with the coupon's
 *      usage limits re-checked under the Coupon row lock first
 *      (audit F2b: the caller's snapshot verdict is not trusted for
 *      limits; see CouponLimitError)
 * Idempotency: the caller checks findOrderByIdempotencyKey first; the
 * UNIQUE idempotencyKey column is the backstop — a P2002 on it is
 * converted here into { replayed: true } with the winning row.
 * Order numbers (wave 20): ORD-YYYYMMDD-NNNN, minted inside this
 * transaction from the per-day OrderSequence counter — every caller
 * of this funnel (public checkout, admin manual create, ...) gets
 * the human format with no per-route work.
 * Stock reservation (WAVE 19, plan 17 batch O1): inside this same
 * transaction, reserveOrderLineItems claims EVERY ordinary line
 * through the stock ledger (guarded variant-cache decrement +
 * SALE_RESERVE movement + InventoryItem upsert), so a reservation can
 * never exist without its order and concurrent creates cannot
 * oversell. The claim sits after the idempotency gates (the caller's
 * replay check and the UNIQUE backstop below), so a replayed create
 * never double-reserves. CANCELLED releases via
 * releaseOrderStockReservations (both status funnels).
 * WAVE 15 (product types, module.product_types flag): inside this
 * same transaction, validateProductTypeRules enforces PREORDER
 * unit caps and BUNDLE component availability, and
 * deductBundleComponents then reserves the components through the
 * stock ledger (SALE_RESERVE) — see src/catalog/product-types.ts for
 * the exact seam behaviour. Typed failures (BundleStockError /
 * PreorderCapError) roll the whole create back.
 */
export async function createOrderRecord(
  input: CreateOrderRecordInput,
): Promise<CreateOrderRecordResult> {
  const dbCoupon = input.appliedCoupon
    ? await prisma.coupon.findUnique({
        where: { code: input.appliedCoupon.code },
        select: { id: true },
      })
    : null;
  // VAT split: recorded only when a rate is configured in Settings —
  // computed from the VAT-inclusive total and stored on the Order row
  // in the create transaction below (NULL when unconfigured).
  const vatRateBps = await readConfiguredVatRateBps();
  const vatSplit =
    vatRateBps !== null ? computeVatInclusiveSplit(input.pricing.totalPoisha, vatRateBps) : null;
  // Language wave L1 (audit 03 F4): resolve the order's locale and
  // the customer's standing locale BEFORE the transaction.
  //   Order.locale    = the caller-supplied session locale, else the
  //                     customer's saved account preference, else
  //                     their stored Customer.locale, else "bn".
  //   Customer.locale = the saved account preference when one exists
  //                     (an explicit choice outranks a single
  //                     session), else the order's locale — i.e. the
  //                     latest order refreshes it.
  // The lookups are read-only and FAIL-SAFE: a locale must never be
  // the reason an order cannot be placed.
  const requestedLocale = normalizeLocale(input.locale);
  let preferenceLocale: Locale | null = null;
  let storedCustomerLocale: Locale | null = null;
  try {
    const existingCustomer = await prisma.customer.findUnique({
      where: { phone: input.customerPhone },
      select: { id: true, locale: true },
    });
    if (existingCustomer !== null) {
      storedCustomerLocale = normalizeLocale(existingCustomer.locale);
      preferenceLocale = (await loadCustomerPreferences(existingCustomer.id)).locale;
    }
  } catch {
    // Keep both null — the "bn" fallback below applies.
  }
  const orderLocale: Locale = requestedLocale ?? preferenceLocale ?? storedCustomerLocale ?? "bn";
  const customerLocale: Locale = preferenceLocale ?? orderLocale;
  // Programme Phase 1: flags + resolved config are read BEFORE the
  // transaction (flag hydration awaited so a cold process does not
  // read catalogue defaults for a flipped flag). Config resolves
  // only when a programme module is ON — with both OFF the order
  // carries no snapshot and create behaviour is byte-identical to
  // pre-programme, apart from the stacking/self-purchase guards and
  // the commissionChannel stamp (new column, no money effect).
  await ensureDbFeatureFlags().catch(() => {});
  const loyaltyOn = isFeatureEnabled("module.loyalty");
  const multiVendorOn = isFeatureEnabled("module.multi_vendor");
  const programmeConfig: ProgrammeConfig | null =
    loyaltyOn || multiVendorOn ? await getProgrammeConfig() : null;
  if (input.loyaltyRedemption && !loyaltyOn) {
    // Priced with a points discount, but the programme is OFF at
    // persist time: keeping the discount without reserving points
    // would fake it. Fail before any write; the caller maps this
    // to a retryable 422.
    throw new LoyaltyRedemptionError(
      "লয়্যালটি পয়েন্ট এখন ব্যবহার করা যাচ্ছে না — অর্ডারটি তৈরি হয়নি, অনুগ্রহ করে আবার চেষ্টা করুন। / Loyalty points cannot be redeemed right now — the order was not created, please try again.",
    );
  }
  let noteId: string | null = null;
  let giftCardBalanceAfterPoisha: number | null = null;
  let storeCreditBalanceAfterPoisha: number | null = null;
  const vendorSubOrderNotices: { vendorId: string; subOrderId: string; subOrderNo: string; amountPoisha: number; orderId: string }[] = [];
  let programmeOutcome = {
    commissionChannel: "NONE" as "RESELLER" | "AFFILIATE" | "NONE",
    loyaltyRedeemedPoints: 0,
    loyaltyRedeemPoisha: 0,
    subOrderCount: 0,
  };
  try {
    const created = await prisma.$transaction(async (tx) => {
      const existingIncomplete = input.incompleteSessionKey
        ? await tx.order.findUnique({
            where: { idempotencyKey: `inc_${input.incompleteSessionKey}` },
          })
        : null;
      const isReusingIncomplete = existingIncomplete && existingIncomplete.status === "INCOMPLETE";
      // Lifecycle assert (OOP pilot P2): the reuse branch below writes
      // status PENDING directly onto this EXISTING order inside the
      // create transaction (no history row — the order is being
      // completed, not moved through the transition funnel). The pair
      // is INCOMPLETE -> PENDING by construction here; assert it
      // against the state machine so this direct write stays a legal
      // lifecycle move if the table ever changes.
      if (isReusingIncomplete) {
        assertTransition(existingIncomplete.status as OrderStatus, "PENDING");
      }

      const orderNo = isReusingIncomplete ? existingIncomplete.orderNo : await nextOrderNoTx(tx);
      const { componentNeeds, bundleVariantIds } = await validateProductTypeRules(tx, input.items);
      // CRM W2 (audit §1 silent overwrite): an order must NOT rename
      // an existing customer record. Guest checkout needs no
      // phone-ownership proof, so the old upsert let anyone ordering
      // with your number overwrite your name/email, unaudited. Now:
      // name/email are only FILLED when the stored value is empty
      // (or a system placeholder label), or refreshed when the order
      // comes from the logged-in same customer
      // (authenticatedCustomerId). The Order row keeps its own
      // customerName/customerPhone snapshot either way. Locale
      // refresh is unchanged. A real profile change is audited in
      // this same transaction.
      const existingCustomerRow = await tx.customer.findUnique({
        where: { phone: input.customerPhone },
      });
      const PLACEHOLDER_NAMES = new Set(["", "গ্রাহক", "Customer", "Pre-order customer"]);
      const isSelf =
        existingCustomerRow !== null &&
        input.authenticatedCustomerId !== undefined &&
        input.authenticatedCustomerId === existingCustomerRow.id;
      const nextName =
        existingCustomerRow === null ||
        (input.customerName.trim() !== "" &&
          (isSelf || PLACEHOLDER_NAMES.has(existingCustomerRow.name.trim())))
          ? input.customerName
          : existingCustomerRow.name;
      const nextEmail =
        existingCustomerRow === null
          ? input.customerEmail || null
          : input.customerEmail && (isSelf || !existingCustomerRow.email)
            ? input.customerEmail
            : existingCustomerRow.email;
      // Wave 4B: every NEW customer gets their loyalty referral code
      // at creation (picked inside this transaction; the upsert's
      // update branch leaves an existing customer's code untouched).
      // The upsert itself stays: find+create would race two
      // simultaneous first orders for one phone into a P2002.
      const newCustomerReferralCode = await pickReferralCodeInTx(tx);
      const customer = await tx.customer.upsert({
        where: { phone: input.customerPhone },
        create: {
          name: input.customerName,
          phone: input.customerPhone,
          email: input.customerEmail || null,
          referralCode: newCustomerReferralCode,
          locale: customerLocale,
        },
        update: { name: nextName, email: nextEmail, locale: customerLocale },
      });
      if (
        existingCustomerRow !== null &&
        (nextName !== existingCustomerRow.name || nextEmail !== existingCustomerRow.email)
      ) {
        await tx.auditLog.create({
          data: {
            actorId: null,
            action: "customer.profile_updated",
            entityType: "Customer",
            entityId: existingCustomerRow.id,
            beforeJson: {
              name: existingCustomerRow.name,
              email: existingCustomerRow.email,
            },
            afterJson: { name: nextName, email: nextEmail, source: "order" },
            reason: isSelf
              ? "Profile refreshed by the logged-in customer's own order"
              : "Empty profile fields filled from an order",
          },
        });
      }
      const addressCount = await tx.address.count({ where: { customerId: customer.id } });
      if (addressCount === 0) {
        await tx.address.create({
          data: {
            customerId: customer.id,
            division: input.address.division,
            district: input.address.district,
            upazila: input.address.upazila,
            union: input.address.union ?? null,
            addressLine: input.address.addressLine,
            isDefault: true,
          },
        });
      }
      // Wave 4B: loyalty referral binding — the referee Customer now
      // exists (just upserted), so a submitted ?referral= code can
      // resolve to its owner and write the Referral row in THIS
      // transaction (src/loyalty/referral-binding.ts: exactly once
      // per referee, self/same-phone refused, never fails the order).
      // Programme Phase 1: referral binding is a loyalty-programme
      // act — only while module.loyalty is ON. (The referral CODE
      // minted for every new customer above stays unconditional:
      // it is inert data until the programme runs.)
      if (loyaltyOn) {
        await bindReferralInTx(tx, {
          rawCode: input.referralCode,
          referee: { id: customer.id, phone: customer.phone },
        });
      }
      if (isReusingIncomplete) {
        await tx.orderItem.deleteMany({ where: { orderId: existingIncomplete.id } });
        // Programme Phase 1: a reused incomplete order re-mints its
        // sub-order slices from the completed cart, and any points
        // reservation from an earlier completion attempt is replaced
        // (the REDEEM sourceKey is per-order, so exactly one stands).
        await tx.vendorSubOrder.deleteMany({ where: { orderId: existingIncomplete.id } });
        await tx.pointsLedgerEntry.deleteMany({
          where: { orderId: existingIncomplete.id, kind: "REDEEM" },
        });
      }

      /* Programme Phase 1 snapshot resolution (see the block header
         above resolveVendorSnapshotsTx). Everything below runs in
         this transaction; a thrown LoyaltyRedemptionError rolls the
         whole create back. */
      const now = new Date();
      // -- Affiliate re-validation + stacking (reseller XOR affiliate,
      //    reseller wins). The caller's resolution is never trusted
      //    for money: partner must still be ACTIVE, must not be the
      //    customer themselves (phone match), and a provided click
      //    must belong to the partner, be inside its window, and not
      //    already converted to another order.
      let affiliatePartnerId: string | null = null;
      let affiliateBpsSnapshot: number | null = null;
      let affiliateClickId: string | null = null;
      if (input.affiliatePartnerId && !input.resellerId) {
        const partner = await tx.affiliatePartner.findUnique({
          where: { id: input.affiliatePartnerId },
          select: { id: true, status: true, phone: true, commissionBps: true, deletedAt: true },
        });
        const selfPurchase =
          partner !== null &&
          partner.phone.replace(/\D/g, "").endsWith(input.customerPhone.replace(/\D/g, "").slice(-11));
        if (partner && partner.status === "ACTIVE" && !partner.deletedAt && !selfPurchase) {
          let clickOk = true;
          if (input.affiliateClickId) {
            const click = await tx.affiliateClick.findUnique({
              where: { id: input.affiliateClickId },
              select: { id: true, partnerId: true, expiresAt: true, convertedOrderId: true },
            });
            clickOk = Boolean(
              click !== null &&
                click.partnerId === partner.id &&
                click.expiresAt.getTime() > now.getTime() &&
                (click.convertedOrderId === null ||
                  (isReusingIncomplete && click.convertedOrderId === existingIncomplete.id)),
            );
            if (clickOk && loyaltyOn) affiliateClickId = input.affiliateClickId;
          }
          if (clickOk) {
            affiliatePartnerId = partner.id;
            if (loyaltyOn && programmeConfig) {
              affiliateBpsSnapshot =
                partner.commissionBps > 0
                  ? Math.min(10000, partner.commissionBps)
                  : programmeConfig.affiliate.defaultBps;
            }
          }
        }
      }
      const commissionChannel: "RESELLER" | "AFFILIATE" | "NONE" = input.resellerId
        ? "RESELLER"
        : affiliatePartnerId
          ? "AFFILIATE"
          : "NONE";

      // -- Loyalty redemption reservation. The discount is already in
      //    pricing; here the points are actually taken, under the
      //    customer row lock, with every cap re-checked against the
      //    resolved config. Any mismatch fails the create rather
      //    than keeping an unreserved discount.
      let loyaltyRedeemedPoints = 0;
      let loyaltyRedeemPoisha = 0;
      if (input.loyaltyRedemption && programmeConfig) {
        const redemption = input.loyaltyRedemption;
        const cfg = programmeConfig.loyalty;
        // Cheap identity/amount checks now; balance + caps are
        // re-validated by the loyalty domain (redeemPointsInTx)
        // after the order row exists, under its advisory lock.
        const valid =
          redemption.customerId === customer.id &&
          Number.isInteger(redemption.points) &&
          redemption.points >= Math.max(1, cfg.minRedeemPoints) &&
          redemption.redeemPoisha === redemption.points * cfg.redeemPoishaPerPoint &&
          redemption.redeemPoisha <= input.pricing.discountPoisha;
        if (!valid) {
          throw new LoyaltyRedemptionError(
            "লয়্যালটি পয়েন্ট ব্যবহার করা যায়নি — অর্ডারটি তৈরি হয়নি, অনুগ্রহ করে আবার চেষ্টা করুন। / Loyalty points could not be redeemed — the order was not created, please try again.",
          );
        }
        loyaltyRedeemedPoints = redemption.points;
        loyaltyRedeemPoisha = redemption.redeemPoisha;
      }
      // -- Store credit (CRM W7): identity/amount checks now; the
      //    conditional debit + ledger entry happen after the order
      //    row exists (below, beside the gift-card redemption).
      const storeCreditAppliedPoisha = input.storeCreditRedemption?.amountPoisha ?? 0;
      if (input.storeCreditRedemption) {
        const valid =
          input.storeCreditRedemption.customerId === customer.id &&
          Number.isInteger(storeCreditAppliedPoisha) &&
          storeCreditAppliedPoisha > 0;
        if (!valid) {
          throw new StoreCreditError(
            "স্টোর ক্রেডিট ব্যবহার করা যায়নি — অর্ডারটি তৈরি হয়নি, অনুগ্রহ করে আবার চেষ্টা করুন। / Store credit could not be applied — the order was not created, please try again.",
          );
        }
      }
      // Earn base: merchandise after ALL merchandise discounts
      // (coupon/tier/loyalty/subscription — pricing.discountPoisha),
      // excluding shipping, COD fee and tax. Snapshot only while the
      // loyalty programme runs.
      const loyaltyEarnBasePoisha = loyaltyOn
        ? Math.max(0, input.pricing.subtotalPoisha - input.pricing.discountPoisha)
        : null;

      // -- Vendor line snapshots + discount allocation (multi-vendor
      //    ON only). Discount shares are proportional to line totals,
      //    largest-remainder, exact sum (programme-allocation).
      const vendorByVariant = multiVendorOn
        ? await resolveVendorSnapshotsTx(tx, [...new Set(input.items.map((i) => i.variantId))])
        : new Map<string, VendorLineSnapshot>();
      const lineTotalsPoisha = input.items.map((i) =>
        lineTotalPoisha(i.unitPricePoisha, i.quantity),
      );
      const lineDiscountShares = multiVendorOn
        ? allocatePoisha(input.pricing.discountPoisha, lineTotalsPoisha, {
            capAtWeightSum: true,
          })
        : input.items.map(() => 0);
      const lineSnapshots = input.items.map((item, index) => {
        const vendor = vendorByVariant.get(item.variantId) ?? null;
        const discountShare = lineDiscountShares[index] ?? 0;
        return {
          vendor,
          discountPoisha: discountShare,
          merchandiseBasePoisha: multiVendorOn
            ? Math.max(0, (lineTotalsPoisha[index] ?? 0) - discountShare)
            : null,
        };
      });
      const hasVendorLines = lineSnapshots.some((line) => line.vendor !== null);

      const orderData = {
        customerId: customer.id,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        division: input.address.division,
        district: input.address.district,
        upazila: input.address.upazila,
        union: input.address.union ?? null,
        addressLine: input.address.addressLine,
        status: "PENDING" as const,
        paymentMethod: paymentMethodToDb(input.paymentMethod) as never,
        paymentStatus: "UNPAID" as const,
        subtotalPoisha: input.pricing.subtotalPoisha,
        discountPoisha: input.pricing.discountPoisha,
        shippingPoisha: input.pricing.shippingPoisha,
        codFeePoisha: input.pricing.codFeePoisha,
        taxPoisha: input.pricing.taxPoisha,
        vatPoisha: vatSplit ? vatSplit.vatPoisha : null,
        vatRateBps: vatSplit ? vatRateBps : null,
        totalPoisha: input.pricing.totalPoisha,
        riskScore: input.riskScore,
        fraudReasons: input.fraudReasons
          ? (input.fraudReasons as unknown as object)
          : undefined,
        advanceRequiredPoisha: input.advanceRequiredPoisha ?? 0,
        advanceReason: input.advanceRequiredPoisha ? (input.advanceReason ?? null) : null,
        requiresOtp: input.requiresOtp ?? false,
        deliverySlot: input.deliverySlot ?? null,
        giftMessage: input.giftMessage ?? null,
        locale: orderLocale,
        source: input.source ?? "website",
        resellerId: input.resellerId ?? null,
        affiliatePartnerId,
        commissionChannel,
        affiliateCommissionBpsSnapshot: affiliateBpsSnapshot,
        affiliateClickId,
        loyaltyRedeemedPoints,
        loyaltyRedeemPoisha,
        storeCreditAppliedPoisha,
        loyaltyEarnBasePoisha,
        programmeConfigSnapshot: programmeConfig
          ? (programmeConfig as unknown as object)
          : undefined,
        // EMI W3: frozen snapshot + pending status; gateway evidence
        // columns start NULL and only validation fills them. On
        // incomplete-order reuse a non-EMI completion clears any
        // earlier EMI snapshot (the customer changed their mind).
        emiBankId: input.emiSnapshot?.bankId ?? null,
        emiBankName: input.emiSnapshot?.bankName ?? null,
        emiMonths: input.emiSnapshot?.months ?? null,
        emiRateBps: input.emiSnapshot?.rateBps ?? null,
        emiMonthlyPoisha: input.emiSnapshot?.monthlyPoisha ?? null,
        emiInterestPoisha: input.emiSnapshot?.interestPoisha ?? null,
        emiBearer: input.emiSnapshot?.bearer ?? null,
        emiTotalPayablePoisha: input.emiSnapshot?.totalPayablePoisha ?? null,
        emiMerchantCostPoisha: input.emiSnapshot?.merchantCostPoisha ?? null,
        emiSchedulePoisha: (input.emiSnapshot
          ? input.emiSnapshot.schedulePoisha
          : null) as never,
        emiStatus: input.emiSnapshot ? "pending" : "none",
        emiGatewayInstalment: null,
        emiGatewayChargePoisha: null,
        emiCardIssuer: null,
        idempotencyKey: input.idempotencyKey,
      };
      const order = isReusingIncomplete
        ? await tx.order.update({ where: { id: existingIncomplete.id }, data: orderData })
        : await tx.order.create({ data: { orderNo, ...orderData } });

      // -- Vendor sub-orders: one slice per vendor, plus a house
      //    slice (vendorId NULL) only when house lines mix with
      //    vendor lines, so slice money sums to order money. An
      //    all-house order mints none (identical to pre-programme).
      //    Shipping: Phase 5 freezes the ACTUAL per-parcel quote
      //    (input.parcelShippingPoisha) when it covers these slices
      //    and sums to the charged total; otherwise shipping is
      //    ALLOCATED from the already-priced order figure (PER_VENDOR
      //    fallback spreads by merchandise base; PER_ORDER parks the
      //    whole charge on the house slice, or the largest vendor
      //    slice when there is no house slice). COD/tax are always
      //    allocated. The customer total never changes here.
      //    Gift-card tender / rental deposit / print fee are order-
      //    level and deliberately NOT allocated to slices, so slice
      //    totals sum to the order total only when those are absent.
      const subOrderIdByVendorKey = new Map<string, string>();
      let subOrderCount = 0;
      if (multiVendorOn && hasVendorLines && programmeConfig) {
        interface Slice {
          key: string;
          vendorId: string | null;
          subtotalPoisha: number;
          discountPoisha: number;
          basePoisha: number;
        }
        const slicesByKey = new Map<string, Slice>();
        input.items.forEach((item, index) => {
          const line = lineSnapshots[index];
          const vendorId = line?.vendor?.vendorId ?? null;
          const key = vendorId ?? "__house__";
          const slice =
            slicesByKey.get(key) ??
            { key, vendorId, subtotalPoisha: 0, discountPoisha: 0, basePoisha: 0 };
          slice.subtotalPoisha += lineTotalsPoisha[index] ?? 0;
          slice.discountPoisha += line?.discountPoisha ?? 0;
          slice.basePoisha += line?.merchandiseBasePoisha ?? 0;
          slicesByKey.set(key, slice);
        });
        // Deterministic slice order: vendors by id, house last.
        const slices = [...slicesByKey.values()].sort((a, b) =>
          a.vendorId === null ? 1 : b.vendorId === null ? -1 : a.vendorId.localeCompare(b.vendorId),
        );
        const weights = slices.map((slice) => slice.basePoisha);
        const codShares = allocatePoisha(input.pricing.codFeePoisha, weights);
        const taxShares = allocatePoisha(input.pricing.taxPoisha, weights);
        let shippingShares: number[];
        // Phase 5: the actual per-parcel quote the customer paid,
        // frozen verbatim per slice — but only when it still
        // describes THIS transaction's slices and sums to the
        // charged shipping. A waiver (free-shipping coupon/tier)
        // or an attribution move between quote and create makes
        // the sums disagree, and the Phase-1 allocation below
        // takes over so slices always sum to the order charge.
        const parcelQuote = input.parcelShippingPoisha;
        const parcelQuoteUsable =
          programmeConfig.marketplace.shippingMode === "PER_VENDOR" &&
          parcelQuote !== undefined &&
          slices.every(
            (slice) =>
              Number.isInteger(parcelQuote[slice.key]) && (parcelQuote[slice.key] ?? -1) >= 0,
          ) &&
          slices.reduce((sum, slice) => sum + (parcelQuote[slice.key] ?? 0), 0) ===
            input.pricing.shippingPoisha;
        if (parcelQuoteUsable && parcelQuote) {
          shippingShares = slices.map((slice) => parcelQuote[slice.key] ?? 0);
        } else if (programmeConfig.marketplace.shippingMode === "PER_ORDER") {
          shippingShares = slices.map(() => 0);
          const houseIndex = slices.findIndex((slice) => slice.vendorId === null);
          const targetIndex =
            houseIndex >= 0
              ? houseIndex
              : weights.indexOf(Math.max(...weights));
          shippingShares[targetIndex] = input.pricing.shippingPoisha;
        } else {
          shippingShares = allocatePoisha(input.pricing.shippingPoisha, weights);
        }
        for (const [index, slice] of slices.entries()) {
          const shippingPoisha = shippingShares[index] ?? 0;
          const codFeePoisha = codShares[index] ?? 0;
          const taxPoisha = taxShares[index] ?? 0;
          const subOrder = await tx.vendorSubOrder.create({
            data: {
              orderId: order.id,
              vendorId: slice.vendorId,
              subOrderNo: `${orderNo}-${index + 1}`,
              status: "PENDING",
              subtotalPoisha: slice.subtotalPoisha,
              discountPoisha: slice.discountPoisha,
              shippingPoisha,
              codFeePoisha,
              taxPoisha,
              totalPoisha:
                slice.subtotalPoisha -
                slice.discountPoisha +
                shippingPoisha +
                codFeePoisha +
                taxPoisha,
            },
            select: { id: true },
          });
          subOrderIdByVendorKey.set(slice.key, subOrder.id);
          subOrderCount += 1;
          if (slice.vendorId) {
            vendorSubOrderNotices.push({
              vendorId: slice.vendorId,
              subOrderId: subOrder.id,
              subOrderNo: `${orderNo}-${index + 1}`,
              amountPoisha: slice.subtotalPoisha - slice.discountPoisha + shippingPoisha + codFeePoisha + taxPoisha,
              orderId: order.id,
            });
          }
        }
      }

      await tx.orderItem.createMany({
        data: input.items.map((item, index) => {
          const line = lineSnapshots[index];
          const vendorKey = line?.vendor?.vendorId ?? "__house__";
          return {
            orderId: order.id,
            variantId: item.variantId,
            productName: item.productName,
            sku: item.sku,
            unitPricePoisha: item.unitPricePoisha,
            quantity: qtyToDecimalString(item.quantity),
            vendorId: line?.vendor?.vendorId ?? null,
            vendorProductId: line?.vendor?.vendorProductId ?? null,
            vendorCommissionBpsSnapshot: line?.vendor?.commissionBps ?? null,
            discountPoisha: line?.discountPoisha ?? 0,
            merchandiseBasePoisha: line?.merchandiseBasePoisha ?? null,
            subOrderId: subOrderIdByVendorKey.get(vendorKey) ?? null,
          };
        }),
      });

      // -- Loyalty REDEEM reservation via the loyalty domain
      //    (src/loyalty/money-db.redeemPointsInTx): advisory-locked
      //    per customer, balance/caps re-validated, exactly-once
      //    sourceKey per order — a replay never re-enters this
      //    transaction (the idempotencyKey UNIQUE converts it), so
      //    points can never double-spend. A refusal throws and
      //    rolls the whole create back: the priced discount is
      //    never kept without the reservation behind it.
      if (loyaltyRedeemedPoints > 0) {
        const redeemed = await redeemPointsInTx(tx, {
          customerId: customer.id,
          orderId: order.id,
          points: loyaltyRedeemedPoints,
          merchandiseSubtotalPoisha: input.pricing.subtotalPoisha,
          couponDiscountPoisha: Math.max(
            0,
            input.pricing.discountPoisha - loyaltyRedeemPoisha,
          ),
          config: programmeConfig,
        });
        if (
          !redeemed.ok ||
          redeemed.pointsUsed !== loyaltyRedeemedPoints ||
          redeemed.discountPoisha !== loyaltyRedeemPoisha
        ) {
          throw new LoyaltyRedemptionError(
            "লয়্যালটি পয়েন্ট ব্যবহার করা যায়নি — অর্ডারটি তৈরি হয়নি, অনুগ্রহ করে আবার চেষ্টা করুন। / Loyalty points could not be redeemed — the order was not created, please try again.",
          );
        }
        await tx.orderNote.create({
          data: {
            orderId: order.id,
            authorId: null,
            text: `লয়্যালটি পয়েন্ট ব্যবহার হয়েছে: ${loyaltyRedeemedPoints} পয়েন্ট = ${loyaltyRedeemPoisha} পয়সা ছাড়। / Loyalty points redeemed: ${loyaltyRedeemedPoints} points = ${loyaltyRedeemPoisha} poisha discount.`,
          },
        });
      }
      // Stamp the affiliate click converted (guarded: only an
      // unconverted click for this partner moves).
      if (affiliateClickId && affiliatePartnerId) {
        await tx.affiliateClick.updateMany({
          where: { id: affiliateClickId, partnerId: affiliatePartnerId, convertedOrderId: null },
          data: { convertedOrderId: order.id },
        });
      }
      programmeOutcome = {
        commissionChannel,
        loyaltyRedeemedPoints,
        loyaltyRedeemPoisha,
        subOrderCount,
      };
      // Wave 15: reserve bundle components through the stock ledger
      // (no-op for non-bundle orders / flag OFF — the needs map is
      // empty in both cases).
      await deductBundleComponents(tx, componentNeeds, order.id, orderNo);
      // Wave 19 (plan 17, O1): reserve every ordinary line the same
      // way — guarded claim inside this transaction, so the order and
      // its reservations commit or roll back together.
      // ADV-23 rental (wave 56): the rental line's variant joins the
      // skip set — its stock is controlled by the RentalBooking
      // overlap count in this same transaction (see
      // CreateOrderRecordInput.rentalBooking), not by the sale
      // ledger. prepareRentalBooking guaranteed the variant's total
      // quantity in this order is exactly 1, so skipping every line
      // of that variant skips exactly the rental unit.
      const reserveSkipVariantIds = input.rentalBooking
        ? new Set<string>([...bundleVariantIds, input.rentalBooking.variantId])
        : bundleVariantIds;
      await reserveOrderLineItems(tx, input.items, reserveSkipVariantIds, order.id, orderNo);
      if (isReusingIncomplete) {
        await tx.orderStatusHistory.create({
          data: { orderId: order.id, from: "INCOMPLETE", to: "PENDING", changedById: null, reason: "অর্ডার সাবমিট করা হয়েছে (Checkout completed)" },
        });
        await tx.payment.updateMany({
          where: { orderId: order.id },
          data: {
            method: paymentMethodToDb(input.paymentMethod) as never,
            amountPoisha: input.pricing.totalPoisha,
            paidPoisha: 0,
            status: "UNPAID",
          },
        });
      } else {
        await tx.orderStatusHistory.create({
          data: { orderId: order.id, from: null, to: "PENDING", changedById: null },
        });
        await tx.payment.create({
          data: {
            orderId: order.id,
            method: paymentMethodToDb(input.paymentMethod) as never,
            amountPoisha: input.pricing.totalPoisha,
            paidPoisha: 0,
            status: "UNPAID",
          },
        });
      }
      if (input.note) {
        const note = await tx.orderNote.create({
          data: { orderId: order.id, authorId: null, text: input.note },
        });
        noteId = note.id;
      }
      if (input.advanceRequiredPoisha && input.advanceRequiredPoisha > 0) {
        await tx.orderNote.create({
          data: {
            orderId: order.id,
            authorId: null,
            text: `অগ্রিম পেমেন্ট প্রয়োজন: ${input.advanceRequiredPoisha} পয়সা (${input.advanceReason ?? "advance"}) — অগ্রিম পরিশোধ না হলে এই অর্ডার নিশ্চিত করা যাবে না। / Advance payment required: ${input.advanceRequiredPoisha} poisha (${input.advanceReason ?? "advance"}) — this order cannot be confirmed until the advance is paid.`,
          },
        });
      }
      if (input.emiSnapshot) {
        const e = input.emiSnapshot;
        await tx.orderNote.create({
          data: {
            orderId: order.id,
            authorId: null,
            text: `EMI অর্ডার: ${e.bankNameBn ?? e.bankName}, ${e.months} মাস, মাসিক ${e.monthlyPoisha} পয়সা, মোট পরিশোধযোগ্য ${e.totalPayablePoisha} পয়সা (সুদ বহনকারী: ${e.bearer})। গেটওয়ে যাচাইয়ের পর EMI অবস্থা হালনাগাদ হবে; ব্যাংকের রূপান্তর ৫–৭ কর্মদিবস লাগতে পারে। / EMI order: ${e.bankName}, ${e.months} months, ${e.monthlyPoisha} poisha/month, total payable ${e.totalPayablePoisha} poisha (interest bearer: ${e.bearer}). EMI status updates after gateway validation; bank conversion can take 5-7 working days.`,
          },
        });
      }
      if (dbCoupon && input.appliedCoupon) {
        // Audit F2b: usage limits are enforced HERE, under the
        // Coupon row lock — the caller's eligibility verdict came
        // from the marketing snapshot (evaluateOrderCoupon), which
        // concurrent creates can all pass simultaneously for a
        // limit-1 coupon. Locking the Coupon row serializes every
        // create that spends this coupon (the gift-card row-lock
        // idiom), and the counts below are read inside this
        // transaction, so the check and the CouponUsage insert are
        // atomic. A refusal throws CouponLimitError and rolls the
        // whole create back — no order, no usage row.
        const lockedCoupon = await tx.$queryRaw<
          { usageLimit: number | null; perUserLimit: number | null }[]
        >`SELECT "usageLimit", "perUserLimit" FROM "Coupon" WHERE "id" = ${dbCoupon.id} FOR UPDATE`;
        const limits = lockedCoupon[0];
        if (limits?.usageLimit !== null && limits?.usageLimit !== undefined) {
          const totalUses = await tx.couponUsage.count({
            where: { couponId: dbCoupon.id },
          });
          if (totalUses >= limits.usageLimit) {
            throw new CouponLimitError(
              "usage_limit_reached",
              "এই কুপনটির ব্যবহারের সীমা শেষ হয়ে গেছে — অর্ডারটি তৈরি হয়নি। / This coupon's usage limit has been reached — the order was not created.",
            );
          }
        }
        if (limits?.perUserLimit !== null && limits?.perUserLimit !== undefined) {
          const customerUses = await tx.couponUsage.count({
            where: { couponId: dbCoupon.id, customerId: customer.id },
          });
          if (customerUses >= limits.perUserLimit) {
            throw new CouponLimitError(
              "per_user_limit_reached",
              "আপনি এই কুপনটি সর্বোচ্চ যতবার ব্যবহার করা যায় ততবার ব্যবহার করেছেন — অর্ডারটি তৈরি হয়নি। / You have already used this coupon the maximum number of times — the order was not created.",
            );
          }
        }
        await tx.couponUsage.create({
          data: {
            couponId: dbCoupon.id,
            orderId: order.id,
            customerId: customer.id,
            discountPoisha: input.appliedCoupon.discountPoisha,
          },
        });
      }
      // ADV-18 gift card: the redemption write lives in the SAME
      // transaction as the order + payment + coupon usage, after the
      // Payment row (whose amountPoisha is the post-gift-card total —
      // the amount actually due). redeemGiftCardInTx locks the card
      // row and re-derives the balance under the lock, so a balance
      // race since the route's read-only validation fails the whole
      // create instead of overdrawing the card. The covering note
      // makes the tender visible on the order timeline (the Payment
      // row alone cannot show it: there is no GIFT_CARD method and
      // the card coverage is not collected money).
      if (input.giftCardRedemption) {
        const redeemed = await redeemGiftCardInTx(tx, {
          cardId: input.giftCardRedemption.cardId,
          orderId: order.id,
          amountPoisha: input.giftCardRedemption.amountPoisha,
        });
        giftCardBalanceAfterPoisha = redeemed.balanceAfterPoisha;
        await tx.orderNote.create({
          data: {
            orderId: order.id,
            authorId: null,
            text: `গিফট কার্ড (…${input.giftCardRedemption.codeLast4}) দিয়ে ${input.giftCardRedemption.amountPoisha} পয়সা পরিশোধ হয়েছে — অবশিষ্ট ব্যালেন্স ${redeemed.balanceAfterPoisha} পয়সা। / Gift card (…${input.giftCardRedemption.codeLast4}) covered ${input.giftCardRedemption.amountPoisha} poisha — remaining balance ${redeemed.balanceAfterPoisha} poisha.`,
          },
        });
      }
      // CRM W7 store credit: conditional debit + ledger entry in
      // this same transaction (double-spend safe — see
      // debitStoreCreditInTx). The covering note makes the tender
      // visible on the order timeline, gift-card precedent. An
      // existing order_spend entry (incomplete-order reuse after a
      // debit somehow landed) is never debited twice.
      if (input.storeCreditRedemption && storeCreditAppliedPoisha > 0) {
        const alreadyDebited = await tx.storeCreditLedgerEntry.findFirst({
          where: { reason: "order_spend", refType: "order", refId: order.id },
          select: { balanceAfterPoisha: true },
        });
        if (alreadyDebited) {
          storeCreditBalanceAfterPoisha = alreadyDebited.balanceAfterPoisha;
        } else {
          const debited = await debitStoreCreditInTx(tx, {
            customerId: customer.id,
            orderId: order.id,
            amountPoisha: storeCreditAppliedPoisha,
          });
          storeCreditBalanceAfterPoisha = debited.balanceAfterPoisha;
          await tx.orderNote.create({
            data: {
              orderId: order.id,
              authorId: null,
              text: `স্টোর ক্রেডিট দিয়ে ${storeCreditAppliedPoisha} পয়সা পরিশোধ হয়েছে — অবশিষ্ট ব্যালেন্স ${debited.balanceAfterPoisha} পয়সা। / Store credit covered ${storeCreditAppliedPoisha} poisha — remaining balance ${debited.balanceAfterPoisha} poisha.`,
            },
          });
        }
      }
      // ADV-23 restaurant (wave 56): the kitchen ticket joins the
      // same transaction (see CreateOrderRecordInput.kitchenTicket) —
      // validated by the caller against restaurant.config while the
      // module flag is ON; this write is the durable half of that
      // validation, so the KDS board can never show a ticket for an
      // order that rolled back, nor miss one that committed.
      if (input.kitchenTicket) {
        await tx.kitchenTicket.create({
          data: {
            orderId: order.id,
            fulfilmentType: input.kitchenTicket.fulfilmentType,
            tableLabel: input.kitchenTicket.tableLabel,
          },
        });
      }
      // ADV-23 services (wave 56): the booking joins the same
      // transaction, and its CAPACITY is counted here — the existing
      // BOOKED rows for this variant + Dhaka day whose occupied
      // window (slot + turnaround buffer, both directions) overlaps
      // the requested slot. A full slot throws and rolls the whole
      // create back, so the availability the customer saw can never
      // be oversold by a stale read. (Residual write-skew race
      // under ReadCommitted is documented in
      // src/services/bookings.ts — small, not zero.)
      if (input.serviceBooking) {
        const spec = input.serviceBooking;
        const serviceDate = serviceDateInstant(spec.date);
        const bookedRows = await tx.serviceBooking.findMany({
          where: { variantId: spec.variantId, serviceDate, status: "BOOKED" },
          select: { slotStart: true, slotEnd: true },
        });
        const conflicts = bookedRows.filter((b) =>
          slotConflicts(b, spec, spec.bufferMinutes),
        ).length;
        if (conflicts >= spec.capacityPerSlot) {
          throw new ServiceBookingCapacityError(
            "এই সময়ের স্লটটি ইতিমধ্যে পূর্ণ হয়ে গেছে — অনুগ্রহ করে অন্য সময় বেছে নিন। / This time slot is already fully booked — please choose another time.",
          );
        }
        await tx.serviceBooking.create({
          data: {
            orderId: order.id,
            variantId: spec.variantId,
            serviceDate,
            slotStart: spec.slotStart,
            slotEnd: spec.slotEnd,
            staffLabel: spec.staffLabel,
          },
        });
      }
      // ADV-23 rental (wave 56): the rental joins the same
      // transaction, and its AVAILABILITY is counted here — the
      // live rentals (stored ACTIVE or OVERDUE; an overdue unit is
      // still physically out) whose [startDate, endDate] window
      // overlaps the requested one, against the variant's stock
      // read in-transaction (the fleet size at commit time). A
      // fully booked window throws and rolls the whole create
      // back, so the availability the customer saw can never be
      // oversold by a stale read. (Residual write-skew race under
      // ReadCommitted is documented in src/rental/bookings.ts —
      // small, not zero.) The deposit was already folded into the
      // order total by the caller's pricing; only the frozen
      // figure is recorded here.
      if (input.rentalBooking) {
        const spec = input.rentalBooking;
        const startDate = rentalDateInstant(spec.startDate);
        const endDate = rentalDateInstant(spec.endDate);
        const variant = await tx.productVariant.findUnique({
          where: { id: spec.variantId },
          select: { stock: true },
        });
        const totalUnits = variant?.stock ?? 0;
        const overlapping = await tx.rentalBooking.count({
          where: {
            variantId: spec.variantId,
            status: { in: ["ACTIVE", "OVERDUE"] },
            startDate: { lte: endDate },
            endDate: { gte: startDate },
          },
        });
        if (overlapping >= totalUnits) {
          throw new RentalCapacityError(
            "এই তারিখের জন্য সব ইউনিট ইতিমধ্যে ভাড়া হয়ে গেছে — অনুগ্রহ করে অন্য তারিখ বেছে নিন। / All units are already rented for these dates — please choose other dates.",
          );
        }
        await tx.rentalBooking.create({
          data: {
            orderId: order.id,
            variantId: spec.variantId,
            startDate,
            endDate,
            days: spec.days,
            depositPoisha: spec.depositPoisha,
          },
        });
      }
      return order;
    });
    // Automation lifecycle (ADV-7): order.created fires post-commit so
    // enabled automation rules can evaluate this order. The producer
    // is flag-gated and never throws — automation can never fail an
    // order create. Replays return above and never reach here.
    await emitAutomationEvent("order.created", created.id);
    // Webhooks (ADV-26): same emit seam — subscribed endpoints get a
    // durable delivery row + queue job. Never throws.
    await dispatchWebhookEvent("order.created", created.id);
    // Vendor new-sub-order notices (Phase 3): post-commit, deduped per
    // sub-order, never throws into order creation.
    for (const notice of vendorSubOrderNotices) {
      await notifyVendorNewSubOrder(notice).catch(() => {});
    }
    return {
      replayed: false,
      orderId: created.id,
      orderNo: created.orderNo,
      createdAt: created.createdAt.toISOString(),
      noteId,
      giftCardBalanceAfterPoisha,
      storeCreditBalanceAfterPoisha,
      ...programmeOutcome,
    };
  } catch (e) {
    if (isUniqueViolation(e, "idempotencyKey")) {
      const existing = await findOrderByIdempotencyKey(input.idempotencyKey);
      if (existing) return { replayed: true, existing };
    }
    throw e;
  }
}

/* ------------------------------------------------------------------ */
/* Transitions (state machine persists through here)                   */
/* ------------------------------------------------------------------ */

/** Resolves a changedBy label to a User id when it is one; the schema
 *  history column is an FK, so free-text actors persist as NULL. */
async function resolveUserId(label: string): Promise<string | null> {
  if (!label) return null;
  const user = await prisma.user.findUnique({ where: { id: label }, select: { id: true } });
  return user?.id ?? null;
}

export type ApplyTransitionResult =
  | { kind: "ok"; order: Order; from: OrderStatus }
  | { kind: "not_found" }
  | { kind: "invalid"; error: string }
  | { kind: "blocked"; code: AdvanceBlockCode | "APPROVAL_REQUIRED" | "RX_NOT_APPROVED" | "PICKUP_OTP_INVALID"; error: string };

/**
 * Lifecycle email seam — SHARED by both transition funnels
 * (applyOrderTransition below and saveOrder, the bulk-actions path),
 * so a bulk status move queues exactly the same customer email as a
 * single-order move, under exactly the same idempotencyKey.
 *
 * A committed transition INTO SHIPPED / DELIVERED / CANCELLED queues
 * the matching customer email (order_shipped / order_delivered /
 * order_cancelled) on the email-send queue. The worker resolves the
 * recipient from the order's customer and SKIPs honestly when the
 * customer has no email address, so the enqueue here is
 * unconditional. Fire-and-forget: the floating promise is fully
 * self-caught, so a queue failure can never fail or roll back the
 * committed transition — failures only log (order id + template key,
 * nothing sensitive). The idempotencyKey doubles as the BullMQ
 * jobId, so repeat transitions and producer retries re-enqueue the
 * SAME job instead of a duplicate — a customer can never be emailed
 * twice for one transition into a status.
 */
function enqueueLifecycleStatusEmail(orderId: string, to: OrderStatus): void {
  if (to !== "SHIPPED" && to !== "DELIVERED" && to !== "CANCELLED") return;
  const templateKey = `order_${to.toLowerCase()}`;
  void (async () => {
    try {
      const emailSend = await import("../email/send");
      const outcome = await emailSend.enqueueEmailJob(
        {
          orderId,
          templateKey,
          recipientRef: orderId,
          idempotencyKey: `order-${templateKey}-${orderId}`,
        },
        "order-lifecycle-email",
      );
      if (outcome.email === "not_queued") {
        console.error(
          `lifecycle email not queued (order ${orderId}, template ${templateKey}): ${outcome.reason}`,
        );
      }
    } catch (error) {
      console.error(
        `lifecycle email enqueue failed (order ${orderId}, template ${templateKey}):`,
        error instanceof Error ? error.name : "unknown-error",
      );
    }
  })();
}

/**
 * Lifecycle Web Push seam (wave 3A) — the push twin of the email
 * seam above, called from the same ok-exit in applyOrderTransition
 * for the SAME status set (SHIPPED / DELIVERED / CANCELLED).
 *
 * A committed transition queues a push job
 * (src/platform/push-lifecycle.ts) for the ORDER'S CUSTOMER; the
 * worker builds the Bangla-first payload at send time and delivers
 * it to the customer's stored browser subscriptions via the real
 * VAPID sender (src/platform/push-server.ts). Fire-and-forget with
 * the identical discipline as the email seam: the floating promise
 * is fully self-caught, so a queue failure can never fail or roll
 * back the committed transition — failures only log (order id +
 * status, nothing sensitive). The job's idempotencyKey
 * (`push-<template>-<orderId>`) doubles as the BullMQ jobId, so a
 * customer can never be pushed twice for one transition into a
 * status. Unconfigured VAPID / a customer with no subscriptions are
 * honest SKIPs at send time, never fake sends.
 */
function enqueueLifecycleStatusPush(orderId: string, customerId: string, to: OrderStatus): void {
  if (to !== "SHIPPED" && to !== "DELIVERED" && to !== "CANCELLED") return;
  void (async () => {
    try {
      const pushLifecycle = await import("../platform/push-lifecycle");
      const outcome = await pushLifecycle.enqueueOrderStatusPush({
        orderId,
        customerId,
        status: to,
      });
      if (outcome.push === "not_queued") {
        console.error(
          `lifecycle push not queued (order ${orderId}, status ${to}): ${outcome.reason}`,
        );
      }
    } catch (error) {
      console.error(
        `lifecycle push enqueue failed (order ${orderId}, status ${to}):`,
        error instanceof Error ? error.name : "unknown-error",
      );
    }
  })();
}

export interface ApplyTransitionOptions {
  /**
   * Advance-gate override (wave 21, doc 17 batch O3): honoured ONLY
   * for an ADVANCE_NOT_PAID block and ONLY when actorPermissions
   * includes `orders.override_advance`. The override is recorded on
   * the order timeline (note with actor + reason) and the API route
   * mirrors it into the audit log. An OTP block is NEVER overridable
   * through this channel.
   */
  advanceOverride?: { reason: string };
  /** The acting user's permission keys (session), for the override. */
  actorPermissions?: readonly string[];
}

/**
 * Loads the order, decides the transition with the state machine (the
 * single authority — it also publishes order.status_changed on its
 * success branch), then persists status + the appended history row in
 * one transaction. An invalid transition writes NOTHING.
 *
 * CONFIRM GATE (wave 21, doc 17 batch O3): PENDING -> CONFIRMED is
 * additionally refused ({ kind: "blocked" }, nothing written) while
 * the order's persisted advance is unsatisfied or its OTP is
 * unverified — src/orders/advance.advanceConfirmBlock decides, this
 * funnel enforces it for every caller (admin PATCH, call-center
 * outcomes, ...). Cancellation is never gated.
 *
 * APPROVAL GATE (ADV-27, doc 22): the same PENDING -> CONFIRMED move
 * is refused with code APPROVAL_REQUIRED when approval workflows are
 * enabled (Settings orders.approvals.enabled) and the order's
 * recorded discount share reaches the configured threshold without a
 * covering manager approval — src/orders/approvals decides and
 * records the request; this funnel (and the bulk-actions runner)
 * enforce it. Disabled = fail-open, exactly like the module's other
 * gates. Cancellation is never gated.
 */
export async function applyOrderTransition(
  idOrNo: string,
  to: OrderStatus,
  changedBy: string,
  reason?: string,
  opts?: ApplyTransitionOptions,
): Promise<ApplyTransitionResult> {
  const row = await findOrderRowByIdOrNo(idOrNo);
  if (!row) return { kind: "not_found" };
  const order = orderRowToOrder(row);
  // The gate runs before the state machine so a blocked confirm emits
  // no status_changed event and writes nothing.
  let advanceOverridden = false;
  if (to === "CONFIRMED" && row.status === "PENDING") {
    const block = advanceConfirmBlock({
      advanceRequiredPoisha: row.advanceRequiredPoisha,
      advanceSatisfiedAt: row.advanceSatisfiedAt,
      requiresOtp: row.requiresOtp,
      otpVerifiedAt: row.otpVerifiedAt,
    });
    if (block) {
      const override = opts?.advanceOverride;
      const permitted =
        block.code === "ADVANCE_NOT_PAID" &&
        !!override?.reason?.trim() &&
        (opts?.actorPermissions ?? []).includes("orders.override_advance");
      if (!permitted) return { kind: "blocked", code: block.code, error: block.message };
      advanceOverridden = true;
    }
    // Approval gate (ADV-27): runs after the advance gate (an
    // overridden advance does NOT waive the approval — different
    // concern, different approver). The guard records the approval
    // request itself when it blocks.
    const approvalBlock = await discountApprovalConfirmBlock(
      {
        id: row.id,
        orderNo: row.orderNo,
        subtotalPoisha: row.subtotalPoisha,
        discountPoisha: row.discountPoisha,
      },
      changedBy,
    );
    if (approvalBlock) {
      return { kind: "blocked", code: approvalBlock.code, error: approvalBlock.message };
    }
    // Pharmacy gate (ADV-22): an order carrying prescription-required
    // items whose pharmacist review is still PENDING (or was REJECTED)
    // cannot be confirmed — same funnel, same { kind: "blocked" }
    // contract, code RX_NOT_APPROVED. Neither the advance override nor
    // a discount approval bypasses it. rxConfirmBlock exits cheaply
    // when the pharmacy pack is off or review is not required.
    const { rxConfirmBlock } = await import("../business-modules/pharmacy-orders");
    const rxBlock = await rxConfirmBlock(row.id);
    if (rxBlock) return { kind: "blocked", code: rxBlock.code, error: rxBlock.message };
  }
  // Pickup gate (ADV-19 remainder): a click & collect order with an
  // issued-but-unverified pickup OTP cannot be marked DELIVERED —
  // the handover completes only after staff verify the customer's
  // code (src/orders/pickup-otp.ts). Same funnel, same blocked
  // contract, code PICKUP_OTP_INVALID. Orders with no code ever
  // issued (non-pickup orders, pre-feature pickup orders) pass.
  if (to === "DELIVERED") {
    const { pickupDeliveryBlock } = await import("./pickup-otp");
    const pickupBlock = await pickupDeliveryBlock(row.id);
    if (pickupBlock) return { kind: "blocked", code: pickupBlock.code, error: pickupBlock.message };
  }
  const result: TransitionResult = transitionOrder(order, to, changedBy, reason);
  if (!result.ok) return { kind: "invalid", error: result.error };
  const changedById = await resolveUserId(changedBy);
  // F2a race guard: the state-machine decision above was made against
  // the status read at the top of this funnel, which a concurrent
  // transition may have moved since. The persisting write therefore
  // carries that read status as a predicate (guarded updateMany): if
  // another transition committed first, the flip matches zero rows,
  // the transaction rolls back (no history row), the typed
  // InvalidOrderTransitionError surfaces as { kind: "invalid" } — the
  // same contract a state-machine rejection produces — and NONE of
  // the post-commit seams below (delivered fan-out, pickup-OTP issue,
  // stock release / reversal hooks, automation / webhook / email /
  // push) run for the losing write.
  try {
    await prisma.$transaction(async (tx) => {
      const flipped = await tx.order.updateMany({
        where: { id: row.id, status: row.status },
        data: { status: to },
      });
      if (flipped.count !== 1) {
        throw new InvalidOrderTransitionError(row.status as OrderStatus, to);
      }
      await tx.orderStatusHistory.create({
        data: {
          orderId: row.id,
          from: order.status,
          to,
          changedById,
          reason: reason ?? null,
        },
      });
    });
  } catch (err) {
    if (err instanceof InvalidOrderTransitionError) {
      return { kind: "invalid", error: err.message };
    }
    throw err;
  }
  // Advance override (wave 21): the override is part of the order's
  // permanent timeline — actor + reason on a note, written only after
  // the confirm committed (a failed transition records no override).
  // The API route additionally mirrors it into the audit log.
  if (advanceOverridden && opts?.advanceOverride) {
    await prisma.orderNote.create({
      data: {
        orderId: row.id,
        authorId: changedById,
        text: `অগ্রিম পেমেন্ট ছাড়াই অর্ডার নিশ্চিত করা হয়েছে (override) — কারণ: ${opts.advanceOverride.reason} / Order confirmed without the advance payment (override) — reason: ${opts.advanceOverride.reason}`,
      },
    });
  }
  // Delivered-order fan-out (loyalty EARN + referral reward, reseller
  // wallet credit, vendor commission lines) — only on the transition
  // INTO DELIVERED, after the status commit. The hook never throws, so
  // a credit failure can never fail the delivery itself; every credit
  // is idempotent per order (see src/orders/delivered-hooks.ts).
  if (to === "DELIVERED") {
    await runDeliveredOrderHooks(row.id);
  }
  // Pickup OTP issue (ADV-19 remainder): after a CONFIRMED commit, a
  // pickup order gets its handover code issued + SMS queued. The
  // helper never throws and no-ops for non-pickup orders, so the
  // confirm path is unaffected when the feature is idle.
  if (to === "CONFIRMED") {
    const { ensurePickupOtpForConfirmedOrder } = await import("./pickup-otp");
    await ensurePickupOtpForConfirmedOrder(row.id);
  }
  // Wave 15: cancelling releases any bundle component reserves this
  // order holds (ledger-idempotent, never throws — see product-types).
  // Wave 19 (plan 17, O1): the general release then frees every
  // remaining unreleased reserve (ordinary lines; also bundle
  // components when the product-types flag is OFF at cancel time and
  // the wave-15 release skipped). Sequentially idempotent.
  if (to === "CANCELLED") {
    await restoreBundleComponentsForOrder(row.id);
    await releaseOrderStockReservations(row.id);
    // ADV-23 restaurant (wave 56): a cancelled order's kitchen
    // ticket is cancelled with it — the kitchen must never keep
    // cooking an order that no longer exists. Same never-throws,
    // dynamic-import discipline as the pickup-OTP seam above.
    const { cancelKitchenTicketForOrder } = await import("../restaurant/tickets");
    await cancelKitchenTicketForOrder(row.id);
    // ADV-23 services (wave 56): same discipline — a cancelled
    // order's booking is cancelled with it, freeing the slot.
    const { cancelServiceBookingForOrder } = await import("../services/bookings");
    await cancelServiceBookingForOrder(row.id);
    // ADV-23 rental (wave 56): same discipline — a cancelled
    // order's live rental is cancelled with it, freeing the unit
    // for its window. The deposit settles manually (v1); this
    // seam never moves money.
    const { cancelRentalBookingForOrder } = await import("../rental/bookings");
    await cancelRentalBookingForOrder(row.id);
    // EMI W4: cancelling never cancels a bank EMI plan — leave the
    // honest timeline warning (refund through the gateway to the
    // card; the bank cancels the plan). Never throws, no-op non-EMI.
    const { noteEmiOrderCancelled } = await import("../payments/emi/order-db");
    await noteEmiOrderCancelled(row.id);
  }
  // Wave 18 (plan 17, O0): reversal engine — cancelling restores the
  // coupon usage; RETURNED / REFUNDED claw back the delivered-order
  // credits (loyalty, reseller wallet, vendor commission). The hook
  // never throws and every reversal is exactly-once (see
  // src/orders/reversal-hooks.ts).
  if (to === "CANCELLED" || to === "RETURNED" || to === "REFUNDED") {
    await runReversalHooks(row.id);
  }
  // ADV-26 (BUILD-LITE): workflow-stage reconcile — if this order
  // carries a merchant stage whose anchor no longer matches the new
  // canonical status, the stage clears. Same dynamic-import /
  // never-throws discipline as the vertical hooks above; the helper
  // itself no-ops while module.workflow_stages is OFF.
  {
    const { reconcileOrderStageAfterTransition } = await import("./stages");
    await reconcileOrderStageAfterTransition(row.id, to);
  }
  // Automation lifecycle (ADV-7): every committed transition emits
  // order.status_changed; DELIVERED / CANCELLED automations match on
  // this event's orderStatus condition (the engine has no separate
  // delivered/cancelled triggers). The dedupe suffix carries the
  // target status so a re-delivered event for a different transition
  // is not swallowed by BullMQ jobId dedupe. Never throws.
  await emitAutomationEvent("order.status_changed", row.id, { dedupeSuffix: to });
  // Webhooks (ADV-26): same emit seam. Never throws.
  await dispatchWebhookEvent("order.status_changed", row.id);
  // Lifecycle email (notifications wave): shared seam above — the
  // bulk-actions path (saveOrder) calls the same helper, so both
  // funnels queue the same email under the same idempotencyKey.
  enqueueLifecycleStatusEmail(row.id, to);
  // Lifecycle Web Push (wave 3A): push twin of the email seam above,
  // same ok-exit, same status set — queues a push for the order's
  // customer (worker delivers via the real VAPID sender; honest
  // SKIP when unconfigured or the customer has no subscriptions).
  enqueueLifecycleStatusPush(row.id, row.customerId, to);
  return { kind: "ok", order: result.order, from: order.status };
}

/**
 * Persists a mutated Order back (the bulk-actions store contract):
 * scalar fields the bulk actions touch (status/courier/trackingId),
 * any history entries appended beyond what the DB already holds, and
 * tag additions/removals. Callers obtain the mutated order from the
 * state machine (transitionOrder) or from a booking/tag mutation —
 * this function never decides a status itself. When the save moves
 * the stored status, it also runs the same post-transition seams as
 * applyOrderTransition (delivered fan-out, cancel release, reversal,
 * stage reconcile, pickup-OTP issue, automation + webhook
 * order.status_changed, lifecycle email) — each guarded on the
 * stored status actually changing, so non-status saves fire none.
 */
export async function saveOrder(order: Order): Promise<void> {
  const row = await prisma.order.findUnique({
    where: { id: order.id },
    include: { history: { orderBy: { createdAt: "asc" } }, tags: true },
  });
  if (!row) throw new Error(`saveOrder: order not found: ${order.id}`);
  // Lifecycle backstop (OOP pilot P2): callers are expected to decide
  // status moves through transitionOrder (the bulk executor does), but
  // this funnel persists whatever status the in-memory order carries.
  // Assert any actual move against the state machine so no present or
  // future caller can write an illegal transition through here. A
  // same-status save (tag / booking / courier-field mutations) is a
  // no-op persist, not a transition, and is deliberately not asserted.
  // Throws InvalidOrderTransitionError before anything is written.
  if (row.status !== order.status) {
    assertTransition(row.status as OrderStatus, order.status);
  }
  await prisma.$transaction(async (tx) => {
    const data = {
      status: order.status,
      courier: order.courier ?? null,
      trackingId: order.trackingId ?? null,
      paymentStatus: order.paymentStatus,
      riskScore: order.riskScore,
    };
    if (row.status !== order.status) {
      // F2a race guard (same discipline as applyOrderTransition): a
      // status-moving save carries the stored status read above as a
      // predicate. If a concurrent transition committed first, the
      // flip matches zero rows and the whole save rolls back with
      // the typed InvalidOrderTransitionError — no history rows, no
      // tag writes, and none of the post-commit seams below run for
      // the losing write. A same-status save is not a transition and
      // keeps the plain update.
      const flipped = await tx.order.updateMany({
        where: { id: order.id, status: row.status },
        data,
      });
      if (flipped.count !== 1) {
        throw new InvalidOrderTransitionError(row.status as OrderStatus, order.status);
      }
    } else {
      await tx.order.update({ where: { id: order.id }, data });
    }
    const newEntries = order.history.slice(row.history.length);
    for (const entry of newEntries) {
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          from: entry.from,
          to: entry.to,
          changedById: await resolveUserId(entry.changedBy),
          reason: entry.reason ?? null,
        },
      });
    }
    const existingTags = new Set(row.tags.map((t) => t.tag));
    for (const tag of order.tags) {
      if (!existingTags.has(tag)) {
        await tx.orderTag.create({ data: { orderId: order.id, tag } });
      }
    }
    const wantedTags = new Set(order.tags);
    for (const t of row.tags) {
      if (!wantedTags.has(t.tag)) {
        await tx.orderTag.delete({ where: { id: t.id } });
      }
    }
  });
  // Bulk actions persist through here, not applyOrderTransition: when
  // THIS save moved the stored status INTO DELIVERED, run the same
  // delivered-order fan-out (exactly-once is enforced inside the
  // credit functions; see src/orders/delivered-hooks.ts).
  if (row.status !== "DELIVERED" && order.status === "DELIVERED") {
    await runDeliveredOrderHooks(order.id);
  }
  // Wave 15: same bundle-reserve release on the bulk-actions path.
  // Wave 19 (plan 17, O1): same general release as the single-order
  // funnel — one release path for both funnels.
  if (row.status !== "CANCELLED" && order.status === "CANCELLED") {
    await restoreBundleComponentsForOrder(order.id);
    await releaseOrderStockReservations(order.id);
    // ADV-23 restaurant (wave 56): same kitchen-ticket cancel as the
    // single-order funnel above, on the bulk-actions path.
    const { cancelKitchenTicketForOrder } = await import("../restaurant/tickets");
    await cancelKitchenTicketForOrder(order.id);
    // ADV-23 services (wave 56): same booking cancel on this path.
    const { cancelServiceBookingForOrder } = await import("../services/bookings");
    await cancelServiceBookingForOrder(order.id);
    // ADV-23 rental (wave 56): same rental cancel on this path.
    const { cancelRentalBookingForOrder } = await import("../rental/bookings");
    await cancelRentalBookingForOrder(order.id);
    // EMI W4: same bank-plan warning note on the bulk cancel path.
    const { noteEmiOrderCancelled } = await import("../payments/emi/order-db");
    await noteEmiOrderCancelled(order.id);
  }
  // Wave 18 (plan 17, O0): same reversal engine on the bulk-actions
  // path — only when THIS save moved the stored status INTO a reversal
  // state (the hook itself is idempotent, the guard keeps unrelated
  // saves from re-entering it).
  if (
    row.status !== order.status &&
    (order.status === "CANCELLED" || order.status === "RETURNED" || order.status === "REFUNDED")
  ) {
    await runReversalHooks(order.id);
  }
  // ADV-26 (BUILD-LITE): same workflow-stage reconcile as the
  // single-order funnel — only when THIS save actually moved the
  // stored status (the guard keeps unrelated saves from touching
  // stage state). Never throws.
  if (row.status !== order.status) {
    const { reconcileOrderStageAfterTransition } = await import("./stages");
    await reconcileOrderStageAfterTransition(order.id, order.status);
  }
  // Doc 36 A11 (wave 3C): the remaining single-funnel seams, on the
  // same "this save actually moved the stored status" guard — a
  // courier-booking or tag save (status unchanged) fires none of
  // these, and a per-order FAILED bulk transition never reaches
  // save() at all, so no side effect can fire for a failed move.
  // Together with the delivered / cancel / reversal / stage blocks
  // above, a bulk status move now produces the same post-transition
  // effects as applyOrderTransition: pickup-OTP issue on CONFIRMED,
  // the automation order.status_changed event, the webhook dispatch,
  // and the lifecycle email (shared helper, same idempotencyKey —
  // a bulk retry or a later single-path transition into the same
  // status re-enqueues the SAME BullMQ job, never a duplicate).
  // The SSE order feed needs no seam here: transitionOrder already
  // published it on its success branch, which the bulk executor
  // also goes through.
  if (row.status !== order.status) {
    if (order.status === "CONFIRMED") {
      const { ensurePickupOtpForConfirmedOrder } = await import("./pickup-otp");
      await ensurePickupOtpForConfirmedOrder(order.id);
    }
    await emitAutomationEvent("order.status_changed", order.id, { dedupeSuffix: order.status });
    await dispatchWebhookEvent("order.status_changed", order.id);
    enqueueLifecycleStatusEmail(order.id, order.status);
    // Wave 3A parity (added by parent after both waves landed): the
    // bulk path enqueues the same order-status web push as
    // applyOrderTransition — same helper, same idempotencyKey. The
    // in-memory order shape allows a missing customerId; a push needs
    // a customer, so it is skipped when there is none.
    if (order.customerId) enqueueLifecycleStatusPush(order.id, order.customerId, order.status);
  }
}

/* ------------------------------------------------------------------ */
/* Order-paid funnel (payment status)                                  */
/* ------------------------------------------------------------------ */

/** Where a payment confirmation came from. Recorded for tracing only;
 *  it never influences the computed status. */
export type OrderPaymentSource =
  | "manual_trx_review"
  | "gateway_verify"
  | "payment_webhook"
  | "gateway_refund"
  | "refund_workbench"
  // Doc 17 O7-2: the returned-goods credit recorded as a Payment on
  // an exchange replacement order (src/orders/exchange.ts).
  | "exchange_credit"
  // Doc 17 O9-1: the already-paid preorder deposit recorded as a
  // credit Payment on the fulfilment order (src/orders/convert.ts).
  | "preorder_deposit"
  // Wave 3D (doc 36 A12): a partial payment staff recorded directly
  // against the order from the Advanced Orders panel — the Payment
  // row is persisted first by src/advanced-orders/record-payment.ts,
  // then this funnel recomputes the status from rows as always.
  | "staff_recorded";

export interface MarkOrderPaymentInput {
  /**
   * The caller's claim about the outcome — accepted for signature
   * compatibility with the confirmation points, but NEVER trusted:
   * the persisted status is always recomputed from the rows below.
   */
  paymentStatus?: PaymentStatus;
  source: OrderPaymentSource;
  /** Submission id / payment-attempt id / webhook idempotency key. */
  reference?: string;
}

export interface MarkOrderPaymentResult {
  orderId: string;
  orderNo: string;
  previousPaymentStatus: PaymentStatus;
  paymentStatus: PaymentStatus;
  /** Net paid (gross paid minus refunded), integer poisha. */
  paidPoisha: number;
  refundedPoisha: number;
  totalPoisha: number;
  /** True when the recomputed status equalled the stored one — the
   *  call changed nothing (idempotent replay / duplicate confirm). */
  alreadyApplied: boolean;
  /** True only when THIS call moved the order into PAID (and the
   *  payment.succeeded event was published). */
  transitionedToPaid: boolean;
  /** Advance state after this call (wave 21): true when the order's
   *  advance requirement is satisfied (stamped earlier or by this
   *  call); false when no requirement exists or it is still short. */
  advanceSatisfied: boolean;
}

/**
 * THE order-paid funnel — the only function that derives and writes
 * Order.paymentStatus from payment facts. Every confirmation point
 * (manual TrxID review approve, gateway verify, verified payment
 * webhook, gateway refund) persists its payment side FIRST, then
 * calls this; the status is recomputed here from persisted rows:
 *
 *   grossPaid = SUM(Payment.paidPoisha for the order)
 *             + SUM(APPROVED ManualTrxSubmission.amountPoisha)
 *   refunded  = SUM(Refund.amountPoisha for the order)
 *
 * (The two paid sources are disjoint by construction: gateway money
 * lands in Payment.paidPoisha via applyAttemptStatus, manual-TrxID
 * money exists only as APPROVED submission rows — the review never
 * copies it into a Payment row. ONE deliberate exception: a Rocket
 * submission is created LINKED to a PaymentAttempt (paymentId set),
 * and its approval flips that attempt via applyAttemptStatus — so
 * the submission aggregate above excludes payment-linked rows
 * (paymentId: null) and the money is counted exactly once, on the
 * Payment. The Refund sum matches how the
 * payments module itself derives refunded totals in db-store.ts.)
 *
 * Derivation (existing PaymentStatus semantics):
 *   refunded >= grossPaid (and grossPaid > 0) -> REFUNDED
 *   refunded > 0                              -> PARTIALLY_REFUNDED
 *   netPaid >= totalPoisha                    -> PAID
 *   netPaid > 0                               -> PARTIAL
 *   otherwise                                 -> UNPAID
 *
 * IDEMPOTENT: a second call with the same persisted facts recomputes
 * the same status, writes nothing (the write is guarded on the
 * previously-read status), and reports alreadyApplied: true.
 * Order.status (fulfilment) is NEVER touched here — the state machine
 * owns it. payment.succeeded is published AFTER the transaction
 * commits, only on the transition into PAID.
 *
 * ADVANCE (wave 21, doc 17 batch O3): this funnel is also where the
 * persisted advance requirement is satisfied — the first call whose
 * recomputed grossPaid reaches Order.advanceRequiredPoisha stamps
 * Order.advanceSatisfiedAt (+ timeline note) in the same transaction,
 * guarded so it happens exactly once. That stamp is what unlocks the
 * CONFIRMED gate in applyOrderTransition.
 *
 * Returns null when the order does not exist (callers have already
 * resolved the order through the payments layer, so this is a
 * defensive path, not an expected one).
 */
export async function markOrderPayment(
  orderId: string,
  input: MarkOrderPaymentInput,
): Promise<MarkOrderPaymentResult | null> {
  void input; // claim/source/reference are tracing context, never inputs to the math
  const order = await prisma.order.findFirst({
    where: { deletedAt: null, OR: [{ id: orderId }, { orderNo: orderId }] },
    select: {
      id: true,
      orderNo: true,
      paymentStatus: true,
      totalPoisha: true,
      advanceRequiredPoisha: true,
      advanceSatisfiedAt: true,
    },
  });
  if (!order) return null;
  const previous = order.paymentStatus as PaymentStatus;

  const outcome = await prisma.$transaction(async (tx) => {
    const [paymentAgg, manualAgg, refundAgg] = await Promise.all([
      tx.payment.aggregate({
        where: { orderId: order.id, deletedAt: null },
        _sum: { paidPoisha: true },
      }),
      tx.manualTrxSubmission.aggregate({
        // paymentId: null — a submission LINKED to a Payment (Rocket)
        // carries its money on that Payment's paidPoisha; counting it
        // here as well would double-count the same money.
        where: { orderId: order.id, status: "APPROVED", paymentId: null },
        _sum: { amountPoisha: true },
      }),
      tx.refund.aggregate({
        // Only money-moved refunds count: workbench rows still PENDING (or
        // CANCELLED) must not read as refunded money. The sandbox gateway's
        // COMPLETED rows are money-moved. Mirrored in reversal-hooks.ts.
        where: { orderId: order.id, status: { in: ["SENT", "CONFIRMED", "COMPLETED"] } },
        _sum: { amountPoisha: true },
      }),
    ]);
    const grossPaid = (paymentAgg._sum.paidPoisha ?? 0) + (manualAgg._sum.amountPoisha ?? 0);
    const refunded = refundAgg._sum.amountPoisha ?? 0;
    const netPaid = grossPaid - refunded;
    const derived: PaymentStatus =
      grossPaid > 0 && refunded >= grossPaid
        ? "REFUNDED"
        : refunded > 0
          ? "PARTIALLY_REFUNDED"
          : order.totalPoisha > 0 && netPaid >= order.totalPoisha
            ? "PAID"
            : netPaid > 0
              ? "PARTIAL"
              : "UNPAID";
    let wrote = false;
    if (derived !== previous) {
      // Guarded on the status we read: a concurrent funnel call that
      // already applied the same derivation wins, this one becomes
      // the idempotent replay (count 0, no write, no event).
      const res = await tx.order.updateMany({
        where: { id: order.id, paymentStatus: order.paymentStatus },
        data: { paymentStatus: derived },
      });
      wrote = res.count === 1;
    }
    // Advance satisfaction (wave 21, doc 17 batch O3): the first time
    // cumulative paid money (grossPaid — the same Σ Payment.paidPoisha
    // + Σ APPROVED manual-Trx definition the refund workbench uses)
    // reaches the persisted requirement, stamp advanceSatisfiedAt and
    // leave a timeline note, in this same transaction. The update is
    // guarded on advanceSatisfiedAt still being null, so replays and
    // later payments never re-stamp or duplicate the note.
    let advanceSatisfiedNow = false;
    if (
      order.advanceRequiredPoisha > 0 &&
      !order.advanceSatisfiedAt &&
      grossPaid >= order.advanceRequiredPoisha
    ) {
      const res = await tx.order.updateMany({
        where: { id: order.id, advanceSatisfiedAt: null },
        data: { advanceSatisfiedAt: new Date() },
      });
      advanceSatisfiedNow = res.count === 1;
      if (advanceSatisfiedNow) {
        await tx.orderNote.create({
          data: {
            orderId: order.id,
            authorId: null,
            text: `অগ্রিম পেমেন্ট সম্পূর্ণ হয়েছে: প্রয়োজনীয় ${order.advanceRequiredPoisha} পয়সার বিপরীতে মোট ${grossPaid} পয়সা পরিশোধিত — অর্ডার এখন নিশ্চিত করা যাবে। / Advance payment satisfied: ${grossPaid} poisha paid against the required ${order.advanceRequiredPoisha} poisha — the order can now be confirmed.`,
          },
        });
      }
    }
    return { derived, grossPaid, refunded, netPaid, wrote, advanceSatisfiedNow };
  });

  const transitionedToPaid = outcome.wrote && previous !== "PAID" && outcome.derived === "PAID";
  if (transitionedToPaid) {
    publishPaymentSucceeded({
      id: order.id,
      orderNo: order.orderNo,
      paidPoisha: outcome.netPaid,
      totalPoisha: order.totalPoisha,
    });
    // Digital fulfilment (wave 15, module.product_types): download
    // grants + license keys are issued on PAID — digital goods
    // deliver on payment, not on the physical DELIVERED transition.
    // The fulfilment function is flag-gated and never throws, so a
    // fulfilment failure can never fail the payment itself.
    await runDigitalFulfilmentForOrder(order.id);
    // Automation lifecycle (ADV-7): payment.succeeded rules (e.g. the
    // high-value-paid example rule) evaluate on the transition INTO
    // PAID only — the same seam as the event-bus publish above.
    // Never throws.
    await emitAutomationEvent("payment.succeeded", order.id);
    // Webhooks (ADV-26): same emit seam. Never throws.
    await dispatchWebhookEvent("payment.succeeded", order.id);
    // ERP auto-posting (ADV-11): the revenue + delivery + recorded-VAT
    // journal entry posts on this same exactly-once transition, gated
    // on module.erp_lite inside the service. Never throws.
    await postOrderPaidErp(order.id);
  }
  // Phase 1 programme money lifecycle: this funnel is the collection
  // event. COLLECTED-basis credits (loyalty / referral / affiliate /
  // reseller / vendor) release here when actual collected rows reach
  // the order total — courier COD collection lands in this funnel via
  // recordCourierCodCollection, so an unpaid COD delivery credits
  // nothing and the later collection credits exactly once. A
  // money-moved refund observed here (workbench SENT, gateway refund)
  // then runs the cumulative programme reversal. Both hooks
  // never-throw and are exactly-once, so replays converge.
  if (outcome.grossPaid > 0) {
    await runCollectionOrderHooks(order.id);
  }
  if (outcome.refunded > 0) {
    await runProgrammeReversalHooks(order.id, "payment-funnel-refund");
  }
  return {
    orderId: order.id,
    orderNo: order.orderNo,
    previousPaymentStatus: previous,
    paymentStatus: outcome.derived,
    paidPoisha: outcome.netPaid,
    refundedPoisha: outcome.refunded,
    totalPoisha: order.totalPoisha,
    alreadyApplied: !outcome.wrote,
    transitionedToPaid,
    advanceSatisfied:
      order.advanceRequiredPoisha > 0 &&
      (order.advanceSatisfiedAt !== null || outcome.advanceSatisfiedNow),
  };
}

/* ------------------------------------------------------------------ */
/* Customers                                                           */
/* ------------------------------------------------------------------ */

interface CustomerAggregate {
  totalOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  returnedOrders: number;
  lifetimeValuePoisha: number;
  lastOrderAt?: string;
}

async function aggregatesForCustomers(
  customerIds: string[],
): Promise<Map<string, CustomerAggregate>> {
  const result = new Map<string, CustomerAggregate>();
  if (customerIds.length === 0) return result;
  for (const id of customerIds) {
    result.set(id, {
      totalOrders: 0,
      deliveredOrders: 0,
      cancelledOrders: 0,
      returnedOrders: 0,
      lifetimeValuePoisha: 0,
    });
  }
  // Perf (wave O1): the three aggregates are independent reads over
  // the same id set — run them concurrently instead of sequentially.
  const [byStatus, deliveredValue, lastOrder] = await Promise.all([
    prisma.order.groupBy({
      by: ["customerId", "status"],
      where: { customerId: { in: customerIds }, deletedAt: null },
      _count: { _all: true },
    }),
    prisma.order.groupBy({
      by: ["customerId"],
      where: { customerId: { in: customerIds }, deletedAt: null, status: "DELIVERED" },
      _sum: { totalPoisha: true },
    }),
    prisma.order.groupBy({
      by: ["customerId"],
      where: { customerId: { in: customerIds }, deletedAt: null },
      _max: { createdAt: true },
    }),
  ]);
  for (const g of byStatus) {
    const agg = result.get(g.customerId);
    if (!agg) continue;
    agg.totalOrders += g._count._all;
    if (g.status === "DELIVERED") agg.deliveredOrders = g._count._all;
    if (g.status === "CANCELLED") agg.cancelledOrders = g._count._all;
    if (g.status === "RETURNED") agg.returnedOrders = g._count._all;
  }
  for (const g of deliveredValue) {
    const agg = result.get(g.customerId);
    if (agg) agg.lifetimeValuePoisha = g._sum.totalPoisha ?? 0;
  }
  for (const g of lastOrder) {
    const agg = result.get(g.customerId);
    if (agg && g._max.createdAt) agg.lastOrderAt = g._max.createdAt.toISOString();
  }
  return result;
}

type CustomerRow = Awaited<ReturnType<typeof prisma.customer.findFirst>>;

function customerRowToCustomer(
  row: NonNullable<CustomerRow>,
  agg: CustomerAggregate,
): Customer {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    ...(row.email ? { email: row.email } : {}),
    totalOrders: agg.totalOrders,
    deliveredOrders: agg.deliveredOrders,
    cancelledOrders: agg.cancelledOrders,
    returnedOrders: agg.returnedOrders,
    lifetimeValuePoisha: agg.lifetimeValuePoisha,
    ...(agg.lastOrderAt ? { lastOrderAt: agg.lastOrderAt } : {}),
    tags: row.tags,
    blocked: row.blocked,
  };
}

export interface CustomerListFilters extends CustomerFilters {
  page: number;
  pageSize: number;
}

export async function listCustomers(
  filters: CustomerListFilters,
): Promise<{ rows: Customer[]; total: number }> {
  // CRM W2: one shared filter builder (search name/phone/email/tag,
  // tag, blocked, hasOrders, created range, min delivered spend,
  // district via address/order) — the export route uses the same
  // builder, so export == the filtered list.
  const where = await customerWhere(filters);
  const [total, rows] = await Promise.all([
    prisma.customer.count({ where: where as never }),
    prisma.customer.findMany({
      where: where as never,
      orderBy: { createdAt: "desc" },
      skip: (filters.page - 1) * filters.pageSize,
      take: filters.pageSize,
    }),
  ]);
  const aggregates = await aggregatesForCustomers(rows.map((r) => r.id));
  return {
    rows: rows.map((r) =>
      customerRowToCustomer(
        r,
        aggregates.get(r.id) ?? {
          totalOrders: 0,
          deliveredOrders: 0,
          cancelledOrders: 0,
          returnedOrders: 0,
          lifetimeValuePoisha: 0,
        },
      ),
    ),
    total,
  };
}

/**
 * Include for the customer-detail order read (perf S2): ORDER_INCLUDE
 * minus the order NOTES. The only consumer (admin customer detail,
 * app/admin/customers) renders orderNo / status / total / date from
 * these orders — order notes are never rendered there (the profile
 * Notes tab reads the separate /profile extras), and a note list
 * grows unboundedly over an order's life. Mapped orders therefore
 * carry `notes: []` (the same documented-empty-array convention as
 * the slim list read); every other relation rides in full.
 */
const CUSTOMER_DETAIL_ORDER_INCLUDE = {
  items: true,
  history: { orderBy: { createdAt: "asc" as const } },
  tags: true,
  couponUsages: { include: { coupon: { select: { code: true } } } },
};

/** Most-recent orders loaded for the customer detail (perf S2). The
 *  UI renders 20; 50 leaves headroom without an unbounded history
 *  load. `totalOrders` carries the full count so callers can tell
 *  the window apart from the whole history. */
const CUSTOMER_DETAIL_ORDER_TAKE = 50;

export async function getCustomerWithOrders(
  id: string,
): Promise<{ customer: Customer; orders: Order[]; totalOrders: number } | null> {
  const row = await prisma.customer.findFirst({ where: { id, deletedAt: null } });
  if (!row) return null;
  const aggregates = await aggregatesForCustomers([row.id]);
  const [orderRows, totalOrders] = await Promise.all([
    prisma.order.findMany({
      where: { customerId: row.id, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: CUSTOMER_DETAIL_ORDER_TAKE,
      include: CUSTOMER_DETAIL_ORDER_INCLUDE,
    }),
    prisma.order.count({ where: { customerId: row.id, deletedAt: null } }),
  ]);
  return {
    customer: customerRowToCustomer(
      row,
      aggregates.get(row.id) ?? {
        totalOrders: 0,
        deliveredOrders: 0,
        cancelledOrders: 0,
        returnedOrders: 0,
        lifetimeValuePoisha: 0,
      },
    ),
    orders: orderRows.map((r) => orderRowToOrder({ ...r, notes: [] })),
    totalOrders,
  };
}
