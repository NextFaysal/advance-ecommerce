/**
 * Delivered / collected order hooks — Phase 1 programme money lifecycle
 * (loyalty earn, referral reward, affiliate commission, reseller wallet,
 * vendor commission), attempted on BOTH events that can satisfy a
 * programme's credit basis:
 *
 *  - DELIVERY: runDeliveredOrderHooks(), called by the two status
 *    funnels in src/orders/repository.ts (applyOrderTransition /
 *    saveOrder) after a transition INTO DELIVERED commits.
 *  - COLLECTION: runCollectionOrderHooks(), called by
 *    markOrderPayment() after it recomputes paymentStatus from the
 *    persisted Payment / approved manual-Trx / Refund rows. Courier COD
 *    collection (src/courier/order-sync.ts) records its Payment row and
 *    then calls markOrderPayment, so COD cash landing after delivery
 *    releases credits through this same seam — no courier-specific
 *    credit code exists or is needed.
 *
 * CREDIT BASIS (order programmeConfigSnapshot, else live settings):
 *  - loyalty.creditBasis COLLECTED (default): an unpaid COD delivery
 *    credits NOTHING (loyalty / referral / affiliate / reseller). The
 *    credit fires when net collected money (Σ Payment.paidPoisha +
 *    Σ APPROVED unlinked manual-Trx − Σ money-moved refunds, the exact
 *    markOrderPayment aggregates) reaches Order.totalPoisha. totalPoisha
 *    is already net of the loyalty-points discount and gift-card tender
 *    (src/checkout/pricing.ts), so the cash requirement is the total
 *    itself — the domain CreditContext is therefore passed with
 *    loyaltyDiscountPoisha: 0 to avoid subtracting the points discount
 *    a second time.
 *  - loyalty.creditBasis DELIVERED: credits at delivery, payment state
 *    irrelevant.
 *  - marketplace.creditBasis is the vendor twin: COLLECTED creates the
 *    commission line only once the order is collected in full;
 *    DELIVERED creates it at delivery. Either way the line starts
 *    PENDING and matures to PAYABLE at deliveredAt + return window
 *    (vendors/money-core evaluateCommissionRelease), re-evaluated on
 *    every delivery/collection attempt for the order.
 *
 * PHASE 5 (sub-order lifecycle): vendor commission is PER SLICE —
 * a slice accrues when IT is delivered and (COLLECTED basis) ITS
 * collected money covers ITS total, independent of sibling parcels
 * and of the parent status (suborder-derivation.ts basis helper).
 * Loyalty-family credits stay parent-level (parent DELIVERED), but
 * the collected-in-full test uses the EFFECTIVE total (order total
 * minus cancelled slices) so a partial cancel + refund cannot strand
 * them, and a post-credit reversal convergence run claws back the
 * cancelled/returned slice share of any credit just written. Every
 * attempt also reconciles the parent status from slice statuses
 * (suborder-lifecycle.ts) so partial delivery converges the parent
 * to SHIPPED and the last parcel to DELIVERED through the existing
 * state-machine funnel. Orders without slices: byte-identical
 * behaviour to Phase 1.
 *
 * SNAPSHOTS, never live repricing: earn/commission base is
 * Order.loyaltyEarnBasePoisha (fallback subtotal − discount), affiliate
 * rate is Order.affiliateCommissionBpsSnapshot, vendor lines are per
 * VendorSubOrder from OrderItem vendor/sub-order/merchandise-base/
 * discount snapshots (legacy orders without sub-orders fall back to
 * order+vendor grouping, resolving the vendor from the item snapshot
 * first and the APPROVED listing match second — the pre-Phase-1 rule).
 * Config comes from Order.programmeConfigSnapshot when present.
 *
 * CHANNEL XOR: Order.commissionChannel (stamped at create, reseller
 * wins) decides which commission channel may be paid; the suppressed
 * channel is never credited here even if its id is also on the order.
 * Legacy orders with no channel stamp resolve by the snapshot stacking
 * policy. BOTH (STACK) credits both.
 *
 * FLAGS OFF = no NEW accrual (module.loyalty gates earn/referral/
 * affiliate inside the domain; module.multi_vendor gates new vendor
 * lines; module.reseller gates new reseller credit). Maturation of
 * already-recorded liability (affiliate PAYABLE, referral hold,
 * vendor release) and codCollected bookkeeping still run, and
 * reversal-hooks.ts reverses existing liability regardless of flags.
 *
 * NEVER-THROW: every section is isolated in its own try/catch and logs
 * `[delivered-hooks] <section> failed for order <id>`. Every credit is
 * exactly-once (domain sourceKeys / deterministic ids, reseller
 * duplicate probe, vendor line unique per sub-order or order+vendor),
 * so delivery + collection + replay attempts converge.
 */
import { prisma } from "@advance-ecommerce/db";
import { allocatePoisha } from "../checkout/programme-allocation";
import { ensureDbFeatureFlags } from "../lib/feature-flags-db";
import { isFeatureEnabled } from "../lib/feature-flags";
import { lineTotalPoisha, qtyNumber } from "../lib/quantity";
import { getProgrammeConfig } from "../lib/programme-config";
import {
  accrueLoyaltyForOrder,
  qualifyReferralReward,
  recordAffiliateCommission,
  type CreditContext,
} from "../loyalty/money-db";
import {
  commissionChannelWinner,
  normalizeProgrammeConfig,
  type ProgrammeConfig as LoyaltyProgrammeConfig,
} from "../loyalty/programme";
import { loadTierConfig } from "../reseller/tier-config";
import { commissionForAmountPoisha } from "../reseller/tiers";
import { creditDeliveredOrderDb, getReseller, getResellerTierState } from "../reseller/store";
import { vendorStore } from "../vendors/db-store";
import { demoVendorFlags } from "../vendors/flags";
import {
  computeSubOrderCommission,
  evaluateCommissionRelease,
} from "../vendors/money-core";
import {
  normalizeMarketplaceConfig,
  type MarketplaceProgrammeConfig,
} from "../vendors/policy";
import type { CommissionLine } from "../vendors/types";
import { subOrderCommissionBasisMet } from "./suborder-derivation";

function logHookError(section: string, orderId: string, err: unknown): void {
  console.error(`[delivered-hooks] ${section} failed for order ${orderId}:`, err);
}

/* ------------------------------------------------------------------ */
/* Shared order money context (also consumed by reversal-hooks.ts)     */
/* ------------------------------------------------------------------ */

export interface OrderMoneyItem {
  id: string;
  variantId: string;
  unitPricePoisha: number;
  quantity: number;
  vendorId: string | null;
  vendorProductId: string | null;
  vendorCommissionBpsSnapshot: number | null;
  subOrderId: string | null;
  /** Merchandise base snapshot, or line total − allocated discount. */
  basePoisha: number;
  /** This line's share of the order discount (snapshot or allocated). */
  discountPoisha: number;
}

export interface OrderMoneySubOrder {
  id: string;
  vendorId: string | null;
  status: string;
  subtotalPoisha: number;
  discountPoisha: number;
  shippingPoisha: number;
  totalPoisha: number;
  codCollectedPoisha: number;
  deliveredAt: Date | null;
}

export interface OrderMoneyContext {
  order: {
    id: string;
    customerId: string;
    customerPhone: string;
    status: string;
    paymentStatus: string;
    paymentMethod: string;
    subtotalPoisha: number;
    discountPoisha: number;
    shippingPoisha: number;
    totalPoisha: number;
    resellerId: string | null;
    affiliatePartnerId: string | null;
    commissionChannel: string | null;
    affiliateCommissionBpsSnapshot: number | null;
    loyaltyRedeemedPoints: number;
    loyaltyRedeemPoisha: number;
    programmeConfigSnapshot: unknown;
    createdAt: Date;
  };
  items: OrderMoneyItem[];
  subOrders: OrderMoneySubOrder[];
  /** Merchandise earn/commission base (snapshot, else subtotal−discount). */
  earnBasePoisha: number;
  /** Order total minus CANCELLED slice totals (Phase 5): what the
   *  customer can still owe after a partial cancel. Equals
   *  order.totalPoisha when no slice is cancelled. */
  effectiveTotalPoisha: number;
  /** Actual collected money from persisted rows (markOrderPayment math). */
  grossCollectedPoisha: number;
  refundedSentPoisha: number;
  netCollectedPoisha: number;
  /** First DELIVERED history instant, when the order ever delivered. */
  deliveredAt: Date | null;
  loyaltyConfig: LoyaltyProgrammeConfig;
  marketplaceConfig: MarketplaceProgrammeConfig;
}

/**
 * Load everything the credit/reversal sections need, from persisted
 * rows only. Collected money is the markOrderPayment aggregate — never
 * assumed from the order total or the caller's claim.
 */
export async function loadOrderMoneyContext(
  orderId: string,
): Promise<OrderMoneyContext | null> {
  const row = await prisma.order.findFirst({
    where: { id: orderId, deletedAt: null },
    select: {
      id: true, customerId: true, customerPhone: true, status: true,
      paymentStatus: true, paymentMethod: true, subtotalPoisha: true,
      discountPoisha: true, shippingPoisha: true, totalPoisha: true,
      resellerId: true, affiliatePartnerId: true, commissionChannel: true,
      affiliateCommissionBpsSnapshot: true, loyaltyRedeemedPoints: true,
      loyaltyRedeemPoisha: true, loyaltyEarnBasePoisha: true,
      programmeConfigSnapshot: true, createdAt: true,
      items: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true, variantId: true, unitPricePoisha: true, quantity: true,
          vendorId: true, vendorProductId: true,
          vendorCommissionBpsSnapshot: true, discountPoisha: true,
          merchandiseBasePoisha: true, subOrderId: true,
        },
      },
      vendorSubOrders: {
        orderBy: { subOrderNo: "asc" },
        select: {
          id: true, vendorId: true, status: true, subtotalPoisha: true,
          discountPoisha: true, shippingPoisha: true, totalPoisha: true,
          codCollectedPoisha: true, deliveredAt: true,
        },
      },
    },
  });
  if (!row) return null;

  const [paymentAgg, manualAgg, refundAgg, deliveredHistory] = await Promise.all([
    prisma.payment.aggregate({
      where: { orderId: row.id, deletedAt: null },
      _sum: { paidPoisha: true },
    }),
    prisma.manualTrxSubmission.aggregate({
      // paymentId: null — payment-linked submissions carry their money
      // on the Payment row (markOrderPayment discipline).
      where: { orderId: row.id, status: "APPROVED", paymentId: null },
      _sum: { amountPoisha: true },
    }),
    prisma.refund.aggregate({
      where: { orderId: row.id, status: { in: ["SENT", "CONFIRMED", "COMPLETED"] } },
      _sum: { amountPoisha: true },
    }),
    prisma.orderStatusHistory.findFirst({
      where: { orderId: row.id, to: "DELIVERED" },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
  ]);
  const grossCollectedPoisha =
    (paymentAgg._sum.paidPoisha ?? 0) + (manualAgg._sum.amountPoisha ?? 0);
  const refundedSentPoisha = refundAgg._sum.amountPoisha ?? 0;

  // Item bases: snapshot wins; a null snapshot (legacy / programme-off
  // create) derives from line total minus this line's allocated share
  // of the order discount (largest-remainder, exact sum).
  const lineTotals = row.items.map((i) => lineTotalPoisha(i.unitPricePoisha, i.quantity));
  const discountShares = allocatePoisha(row.discountPoisha, lineTotals, {
    capAtWeightSum: true,
  });
  const items: OrderMoneyItem[] = row.items.map((item, index) => {
    const allocatedDiscount = discountShares[index] ?? 0;
    const hasSnapshot = item.merchandiseBasePoisha !== null;
    return {
      id: item.id,
      variantId: item.variantId,
      unitPricePoisha: item.unitPricePoisha,
      quantity: qtyNumber(item.quantity),
      vendorId: item.vendorId,
      vendorProductId: item.vendorProductId,
      vendorCommissionBpsSnapshot: item.vendorCommissionBpsSnapshot,
      subOrderId: item.subOrderId,
      basePoisha: hasSnapshot
        ? Math.max(0, item.merchandiseBasePoisha as number)
        : Math.max(0, (lineTotals[index] ?? 0) - allocatedDiscount),
      discountPoisha: hasSnapshot ? item.discountPoisha : allocatedDiscount,
    };
  });

  // Config: the order-time snapshot freezes economics; live settings
  // only for orders placed before the programme (no snapshot).
  const snapshot = row.programmeConfigSnapshot;
  const live = snapshot ? null : await getProgrammeConfig();
  const loyaltyConfig = normalizeProgrammeConfig(snapshot ?? live);
  const marketplaceRaw =
    snapshot && typeof snapshot === "object"
      ? (snapshot as { marketplace?: unknown }).marketplace
      : live?.marketplace;
  const marketplaceConfig = normalizeMarketplaceConfig(
    (marketplaceRaw as never) ?? null,
  );

  return {
    order: row,
    items,
    subOrders: row.vendorSubOrders,
    earnBasePoisha:
      row.loyaltyEarnBasePoisha !== null
        ? Math.max(0, row.loyaltyEarnBasePoisha)
        : Math.max(0, row.subtotalPoisha - row.discountPoisha),
    effectiveTotalPoisha: Math.max(
      0,
      row.totalPoisha -
        row.vendorSubOrders
          .filter((sub) => sub.status === "CANCELLED")
          .reduce((sum, sub) => sum + sub.totalPoisha, 0),
    ),
    grossCollectedPoisha,
    refundedSentPoisha,
    netCollectedPoisha: grossCollectedPoisha - refundedSentPoisha,
    deliveredAt: deliveredHistory?.createdAt ?? null,
    loyaltyConfig,
    marketplaceConfig,
  };
}

/** Order collected in full from actual rows (or the funnel says
 *  PAID). Phase 5: measured against the effective total — after a
 *  partial slice cancel + refund, net collected can never reach the
 *  original total again, and loyalty must not strand. */
export function isOrderCollectedInFull(ctx: OrderMoneyContext): boolean {
  return (
    ctx.order.paymentStatus === "PAID" ||
    ctx.netCollectedPoisha >= ctx.effectiveTotalPoisha
  );
}

/** Loyalty-family basis (earn / referral / affiliate / reseller). */
export function loyaltyBasisMet(ctx: OrderMoneyContext): boolean {
  if (ctx.order.status !== "DELIVERED") return false;
  if (ctx.loyaltyConfig.creditBasis === "DELIVERED") return true;
  return isOrderCollectedInFull(ctx);
}

/** Domain credit context. loyaltyDiscountPoisha is 0 on purpose:
 *  totalPoisha is already net of the points discount (see header). */
function creditContext(ctx: OrderMoneyContext): CreditContext {
  return {
    orderStatus: ctx.order.status,
    paymentStatus: ctx.order.paymentStatus,
    totalPoisha: ctx.effectiveTotalPoisha,
    collectedPoisha: ctx.netCollectedPoisha,
    loyaltyDiscountPoisha: 0,
  };
}

/**
 * Deterministic allocation of collected value across sub-orders:
 * pro-rata by slice total, largest-remainder, capped at each slice
 * total. The allocatable amount is net cash collected plus any
 * non-cash tender already embedded in the slice totals (slice totals
 * sum to order total + gift-card tender − rental/print add-ons, so a
 * positive difference is tender the shop already holds). A fully
 * collected order therefore allocates every slice its full total.
 * Phase 5: CANCELLED/RETURNED slices take no share — their money is
 * refunded or refunding, and spreading net collected over them
 * would dilute a surviving parcel below its own total and strand
 * its COLLECTED-basis commission after a partial cancel + refund.
 */
export function allocateCollectedToSubOrders(
  ctx: OrderMoneyContext,
): Map<string, number> {
  const result = new Map<string, number>();
  if (ctx.subOrders.length === 0) return result;
  const sliceTotalSum = ctx.subOrders.reduce((s, sub) => s + sub.totalPoisha, 0);
  const activeSliceTotalSum = ctx.subOrders
    .filter((sub) => sub.status !== "CANCELLED" && sub.status !== "RETURNED")
    .reduce((s, sub) => s + sub.totalPoisha, 0);
  const tenderPoisha = Math.max(0, sliceTotalSum - ctx.order.totalPoisha);
  const allocatable = Math.min(
    activeSliceTotalSum,
    Math.max(0, ctx.netCollectedPoisha) + tenderPoisha,
  );
  const shares = allocatePoisha(
    allocatable,
    ctx.subOrders.map((sub) =>
      sub.status === "CANCELLED" || sub.status === "RETURNED" ? 0 : sub.totalPoisha,
    ),
    { capAtWeightSum: true },
  );
  ctx.subOrders.forEach((sub, index) => {
    result.set(sub.id, shares[index] ?? 0);
  });
  return result;
}

/**
 * Sub-order data sync (Phase 5): every slice's codCollectedPoisha is
 * restamped from the deterministic allocation, but NEVER decreased
 * here — a parcel COD stamp written by the courier/shipping path for
 * one slice is parcel truth the pro-rata allocation must not erase
 * (refunds decrease it through reversal-hooks instead). With
 * `deliver` (parent just DELIVERED = staff/courier assertion the
 * whole order arrived) non-terminal slices also move to DELIVERED.
 * Without it (collection / sub-order event while the parent is still
 * in flight) slice statuses are left exactly as fulfilment set them.
 * The in-memory ctx rows are mutated to match, so later sections in
 * the same attempt (vendor basis) read post-sync truth.
 * Bookkeeping only — runs regardless of flags; creates no liability.
 */
export async function syncSubOrdersOnDelivery(
  ctx: OrderMoneyContext,
  deliver = true,
): Promise<void> {
  if (ctx.subOrders.length === 0) return;
  const allocation = allocateCollectedToSubOrders(ctx);
  const deliveredAt = ctx.deliveredAt ?? new Date();
  for (const sub of ctx.subOrders) {
    const collected = Math.max(
      allocation.get(sub.id) ?? 0,
      Math.min(sub.codCollectedPoisha, sub.totalPoisha),
    );
    const moveToDelivered =
      deliver &&
      ["PENDING", "CONFIRMED", "PROCESSING", "PACKED", "READY_TO_SHIP", "CANCEL_REQUESTED", "SHIPPED"].includes(sub.status);
    if (!moveToDelivered && collected === sub.codCollectedPoisha) continue;
    await prisma.vendorSubOrder.update({
      where: { id: sub.id },
      data: {
        codCollectedPoisha: collected,
        ...(moveToDelivered ? { status: "DELIVERED", deliveredAt } : {}),
      },
    });
    sub.codCollectedPoisha = collected;
    if (moveToDelivered) {
      sub.status = "DELIVERED";
      sub.deliveredAt = sub.deliveredAt ?? deliveredAt;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Loyalty earn + referral                                             */
/* ------------------------------------------------------------------ */

async function creditLoyalty(ctx: OrderMoneyContext): Promise<void> {
  // Referral maturation runs in the programme-sweeps job (the
  // notifying path); a lazy flip here would skip the rewarded notice.
  if (!loyaltyBasisMet(ctx)) return;
  const nowIso = new Date().toISOString();
  const credit = creditContext(ctx);
  await accrueLoyaltyForOrder({
    customerId: ctx.order.customerId,
    orderId: ctx.order.id,
    merchandiseBasePoisha: ctx.earnBasePoisha,
    credit,
    nowIso,
    config: ctx.loyaltyConfig,
  });
  // Atomic domain qualification: first QUALIFYING delivered order,
  // minimum base, monthly cap, hold — all decided inside money-db.
  await qualifyReferralReward({
    refereeCustomerId: ctx.order.customerId,
    orderId: ctx.order.id,
    credit,
    nowIso,
    config: ctx.loyaltyConfig,
  });
}

/* ------------------------------------------------------------------ */
/* Reseller wallet                                                     */
/* ------------------------------------------------------------------ */

async function creditReseller(ctx: OrderMoneyContext): Promise<void> {
  const resellerId = ctx.order.resellerId;
  if (!resellerId) return;
  if (!loyaltyBasisMet(ctx)) return;
  await ensureDbFeatureFlags().catch(() => {});
  if (!isFeatureEnabled("module.reseller")) return;
  const reseller = await getReseller(resellerId);
  if (!reseller) return;
  // Tier at credit time (ADV-12), priced from lifetime earned
  // commission before this credit; commission base is merchandise
  // only (earnBasePoisha = subtotal − discount, audit F5-4).
  const tierConfig = await loadTierConfig();
  const tierState = await getResellerTierState(resellerId, tierConfig);
  if (!tierState) return;
  const commissionPoisha = commissionForAmountPoisha(ctx.earnBasePoisha, tierState.rateBps);
  // Margin: markup ACTUALLY CHARGED on lines the reseller has a price
  // entry for (audit F5-4 — never the phantom entry markup).
  const priceRows = await prisma.resellerPriceEntry.findMany({
    where: { resellerId, variantId: { in: ctx.items.map((i) => i.variantId) } },
  });
  let marginPoisha = 0;
  if (priceRows.length > 0) {
    const pricedVariantIds = new Set(
      priceRows.filter((r) => r.variantId !== null).map((r) => r.variantId as string),
    );
    const variants = await prisma.productVariant.findMany({
      where: { id: { in: [...pricedVariantIds] } },
      select: { id: true, costPoisha: true, pricePoisha: true },
    });
    const baseByVariant = new Map(variants.map((v) => [v.id, v.costPoisha ?? v.pricePoisha]));
    for (const item of ctx.items) {
      if (!pricedVariantIds.has(item.variantId)) continue;
      const base = baseByVariant.get(item.variantId);
      if (base === undefined) continue;
      marginPoisha += lineTotalPoisha(
        Math.max(0, item.unitPricePoisha - base),
        item.quantity,
      );
    }
  }
  await creditDeliveredOrderDb({
    resellerId,
    orderId: ctx.order.id,
    commissionPoisha,
    marginPoisha,
    tierConfig,
  });
}

/* ------------------------------------------------------------------ */
/* Affiliate commission                                                */
/* ------------------------------------------------------------------ */

async function creditAffiliate(ctx: OrderMoneyContext): Promise<void> {
  const partnerId = ctx.order.affiliatePartnerId;
  if (!partnerId) return;
  if (loyaltyBasisMet(ctx)) {
    // Legacy guard: an order with no rate snapshot whose partner never
    // configured a rate earns nothing (pre-Phase-1 rule). Snapshot
    // orders carry the create-time rate (partner or programme default)
    // and the domain prices from it.
    if (ctx.order.affiliateCommissionBpsSnapshot === null) {
      const partner = await prisma.affiliatePartner.findUnique({
        where: { id: partnerId },
        select: { commissionBps: true },
      });
      if (!partner || partner.commissionBps <= 0) {
        console.error(
          `[delivered-hooks] affiliate: partner ${partnerId} has no configured commission rate; no commission recorded for order ${ctx.order.id}`,
        );
        return;
      }
    }
    await recordAffiliateCommission({
      partnerId,
      orderId: ctx.order.id,
      merchandiseBasePoisha: ctx.earnBasePoisha,
      commissionBpsSnapshot: ctx.order.affiliateCommissionBpsSnapshot ?? undefined,
      credit: creditContext(ctx),
      nowIso: new Date().toISOString(),
      config: ctx.loyaltyConfig,
    });
  }
  // Maturation PENDING -> PAYABLE runs in the programme-sweeps job
  // (partner/order guards + payable notice); a lazy flip here would
  // bypass both.
}

/* ------------------------------------------------------------------ */
/* Vendor commission (per sub-order, legacy order+vendor fallback)     */
/* ------------------------------------------------------------------ */

interface VendorSlice {
  vendorId: string;
  subOrderId: string | null;
  /** Slice status (legacy no-slice orders: the parent status). */
  status: string;
  /** Slice delivery instant (legacy: parent deliveredAt). Drives
   *  the commission return-window / payableAt per parcel. */
  deliveredAt: Date | null;
  sliceTotalPoisha: number;
  collectedPoisha: number;
  items: OrderMoneyItem[];
}

async function vendorSlices(ctx: OrderMoneyContext): Promise<VendorSlice[]> {
  const allocation = allocateCollectedToSubOrders(ctx);
  const vendorSubOrders = ctx.subOrders.filter((sub) => sub.vendorId !== null);
  if (vendorSubOrders.length > 0) {
    return vendorSubOrders.map((sub) => ({
      vendorId: sub.vendorId as string,
      subOrderId: sub.id,
      status: sub.status,
      deliveredAt: sub.deliveredAt,
      sliceTotalPoisha: sub.totalPoisha,
      // Parcel COD stamp wins over the pro-rata allocation when it
      // is higher: one parcel collected in full must release ITS
      // commission even while a sibling parcel is uncollected.
      collectedPoisha: Math.max(
        allocation.get(sub.id) ?? 0,
        Math.min(sub.codCollectedPoisha, sub.totalPoisha),
      ),
      items: ctx.items.filter(
        (item) => item.subOrderId === sub.id || (item.subOrderId === null && item.vendorId === sub.vendorId),
      ),
    }));
  }
  // Legacy fallback: group by the item vendor snapshot; items without
  // one resolve through the first APPROVED listing per variant
  // (deterministic by createdAt — the pre-Phase-1 rule).
  const vendorByItem = new Map<string, string>();
  for (const item of ctx.items) {
    if (item.vendorId) vendorByItem.set(item.id, item.vendorId);
  }
  const unresolved = ctx.items.filter((item) => !vendorByItem.has(item.id));
  if (unresolved.length > 0) {
    const variantIds = [...new Set(unresolved.map((i) => i.variantId))];
    const listings = await prisma.vendorProduct.findMany({
      where: { variantId: { in: variantIds }, approval: "APPROVED", deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: { variantId: true, vendorId: true },
    });
    const vendorByVariant = new Map<string, string>();
    for (const listing of listings) {
      if (listing.variantId && !vendorByVariant.has(listing.variantId)) {
        vendorByVariant.set(listing.variantId, listing.vendorId);
      }
    }
    for (const item of unresolved) {
      const vendorId = vendorByVariant.get(item.variantId);
      if (vendorId) vendorByItem.set(item.id, vendorId);
    }
  }
  const byVendor = new Map<string, OrderMoneyItem[]>();
  for (const item of ctx.items) {
    const vendorId = vendorByItem.get(item.id);
    if (!vendorId) continue;
    const list = byVendor.get(vendorId) ?? [];
    list.push(item);
    byVendor.set(vendorId, list);
  }
  return [...byVendor.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([vendorId, items]) => ({
      vendorId,
      subOrderId: null,
      status: ctx.order.status,
      deliveredAt: ctx.deliveredAt,
      sliceTotalPoisha: ctx.order.totalPoisha,
      collectedPoisha: Math.max(0, ctx.netCollectedPoisha),
      items,
    }));
}

async function creditVendors(ctx: OrderMoneyContext): Promise<void> {
  await ensureDbFeatureFlags().catch(() => {});
  const marketplaceOn = demoVendorFlags.isEnabled("module.multi_vendor");
  const slices = await vendorSlices(ctx);
  if (slices.length === 0) return;
  const nowIso = new Date().toISOString();

  for (const slice of slices) {
    if (slice.items.length === 0) continue;
    const basePoisha = slice.items.reduce((s, i) => s + i.basePoisha, 0);
    if (basePoisha <= 0) continue;

    // Existing line (either key): restamp collected + re-evaluate
    // maturation. This is existing-liability bookkeeping and runs
    // even with the marketplace flag OFF.
    const existing = slice.subOrderId
      ? await prisma.vendorCommissionLine.findUnique({
          where: { subOrderId: slice.subOrderId },
        })
      : await prisma.vendorCommissionLine.findUnique({
          where: {
            orderId_vendorId: { orderId: ctx.order.id, vendorId: slice.vendorId },
          },
        });
    if (existing) {
      const line: CommissionLine = {
        id: existing.id,
        orderId: existing.orderId,
        vendorId: existing.vendorId,
        subOrderId: existing.subOrderId,
        grossPoisha: existing.grossPoisha,
        basePoisha: existing.basePoisha > 0 ? existing.basePoisha : existing.grossPoisha,
        commissionBps: existing.commissionBps,
        commissionPoisha: existing.commissionPoisha,
        vendorEarningPoisha: existing.vendorEarningPoisha,
        status:
          existing.status === "VOIDED"
            ? "VOID"
            : existing.status === "PENDING" || existing.status === "PAID"
              ? existing.status
              : existing.adjustmentPoisha !== 0
                ? "ADJUSTED"
                : "PAYABLE",
        adjustmentPoisha: existing.adjustmentPoisha,
        codCollectedPoisha: slice.collectedPoisha,
        payableAt: existing.payableAt?.toISOString() ?? null,
        releasedAt: existing.releasedAt?.toISOString() ?? null,
        payoutRequestId: existing.payoutRequestId,
      };
      const release = evaluateCommissionRelease(line, {
        config: ctx.marketplaceConfig,
        nowIso,
      });
      const nextStatus =
        release.releasable && release.status === "PAYABLE" && line.status === "PENDING"
          ? "PAYABLE"
          : undefined;
      if (nextStatus || slice.collectedPoisha !== existing.codCollectedPoisha) {
        await vendorStore.updateCommissionLine(existing.id, {
          codCollectedPoisha: slice.collectedPoisha,
          ...(nextStatus
            ? { status: nextStatus, releasedAt: nowIso }
            : {}),
        });
      }
      continue;
    }

    // New accrual: flag ON, THIS slice's basis met (Phase 5 — the
    // slice delivered + its own collection, independent of sibling
    // parcels and the parent status; legacy slices carry the parent
    // status/total so the Phase 1 rule is preserved exactly), and
    // the vendor still ACTIVE.
    const basisMet = subOrderCommissionBasisMet({
      sliceStatus: slice.status,
      sliceTotalPoisha: slice.sliceTotalPoisha,
      sliceCollectedPoisha: slice.collectedPoisha,
      creditBasis: ctx.marketplaceConfig.creditBasis,
    });
    if (!marketplaceOn || !basisMet) continue;
    const vendor = await vendorStore.getVendor(slice.vendorId);
    if (!vendor || vendor.status !== "ACTIVE") continue;
    const computed = computeSubOrderCommission({
      orderId: ctx.order.id,
      subOrderId: slice.subOrderId,
      vendorId: slice.vendorId,
      items: slice.items.map((item) => ({
        orderItemId: item.id,
        vendorProductId: item.vendorProductId,
        quantity: item.quantity,
        unitPricePoisha: item.unitPricePoisha,
        merchandiseBasePoisha: item.basePoisha,
        vendorCommissionBpsSnapshot: item.vendorCommissionBpsSnapshot,
      })),
      vendorCommissionBps: vendor.commissionBps,
      config: ctx.marketplaceConfig,
      deliveredAt: (slice.deliveredAt ?? ctx.deliveredAt ?? new Date()).toISOString(),
      codCollectedPoisha: slice.collectedPoisha,
      nowIso,
    });
    const saved = await vendorStore.addCommissionLine(computed);
    // A line created after its return window (late collection) may
    // already be releasable; computeSubOrderCommission stamps PAYABLE
    // in that case, this covers the race where a stored line returns.
    if (saved.id && saved.status === "PENDING") {
      const release = evaluateCommissionRelease(
        { ...computed, id: saved.id },
        { config: ctx.marketplaceConfig, nowIso },
      );
      if (release.releasable && release.status === "PAYABLE") {
        await vendorStore.updateCommissionLine(saved.id, {
          status: "PAYABLE",
          releasedAt: nowIso,
        });
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Inventory depth (delivery event only)                               */
/* ------------------------------------------------------------------ */

/**
 * ADV-20 inventory depth at delivery: serials flip to SOLD and
 * batches deplete FEFO. Delivery-event only — a collection replay
 * must never re-deplete. Self-gates on module.inventory_depth.
 */
async function applyInventoryDepth(ctx: OrderMoneyContext): Promise<void> {
  const depth = await import("../inventory/batches");
  await depth.applyDeliveryDepth({
    id: ctx.order.id,
    items: ctx.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
  });
}

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */

/** Which commission channels may be paid for this order (XOR rule). */
function channelAllows(ctx: OrderMoneyContext): { reseller: boolean; affiliate: boolean } {
  const channel = ctx.order.commissionChannel;
  if (channel === "RESELLER") return { reseller: true, affiliate: false };
  if (channel === "AFFILIATE") return { reseller: false, affiliate: true };
  if (channel === "BOTH") return { reseller: true, affiliate: true };
  if (channel === "NONE") return { reseller: false, affiliate: false };
  // Legacy order, no stamp: resolve by the snapshot stacking policy.
  const winner = commissionChannelWinner({
    hasReseller: ctx.order.resellerId !== null,
    hasAffiliate: ctx.order.affiliatePartnerId !== null,
    config: ctx.loyaltyConfig,
  });
  return {
    reseller: winner === "RESELLER" || winner === "BOTH",
    affiliate: winner === "AFFILIATE" || winner === "BOTH",
  };
}

/**
 * In-flight guard: reconcile (below) can walk the parent into
 * DELIVERED through applyOrderTransition, which re-enters these
 * hooks for the same order. The nested attempt is a no-op — the
 * outer attempt's sections already cover every credit exactly once,
 * and the parent status it reconciles against is re-read fresh by
 * the reconcile itself.
 */
const attemptsInFlight = new Set<string>();

async function attemptProgrammeCredits(
  orderId: string,
  _event: "DELIVERED" | "COLLECTED" | "SUBORDER",
): Promise<void> {
  if (attemptsInFlight.has(orderId)) return;
  // Cheap pre-check: markOrderPayment fires for advance/prepaid money
  // long before delivery. Phase 5: a non-DELIVERED parent can still
  // carry delivered slices whose commission basis is met, so the
  // gate is "parent DELIVERED or slices exist" — orders with neither
  // exit here exactly as before.
  const statusRow = await prisma.order.findFirst({
    where: { id: orderId, deletedAt: null },
    select: { status: true, _count: { select: { vendorSubOrders: true } } },
  });
  if (!statusRow) return;
  const parentDelivered = statusRow.status === "DELIVERED";
  if (!parentDelivered && statusRow._count.vendorSubOrders === 0) return;
  const loaded = await loadOrderMoneyContext(orderId);
  if (!loaded) return;
  if (loaded.order.status !== "DELIVERED" && loaded.subOrders.length === 0) return;
  let ctx: OrderMoneyContext = loaded;
  attemptsInFlight.add(orderId);
  try {
    const runSection = async (section: string, run: () => Promise<void>) => {
      try {
        await run();
      } catch (err) {
        logHookError(section, orderId, err);
      }
    };
    // 1) Allocation bookkeeping (never moves slice statuses unless
    //    the parent already asserts DELIVERED).
    await runSection("sub-order-sync", () =>
      syncSubOrdersOnDelivery(ctx, parentDelivered),
    );
    // 2) Phase 5 parent reconcile BEFORE credits: derive the parent
    //    status from the slices and walk it forward through the
    //    state-machine funnel (partial -> SHIPPED, last parcel ->
    //    DELIVERED, all cancelled -> CANCELLED). The walk's own
    //    delivered-hooks re-entry is guard-blocked above, so the
    //    context is reloaded and THIS attempt runs the credits
    //    against post-reconcile truth. Dynamic import:
    //    suborder-lifecycle imports the repository funnel, which
    //    imports this module.
    if (ctx.subOrders.length > 0) {
      await runSection("parent-reconcile", async () => {
        const lifecycle = await import("./suborder-lifecycle");
        await lifecycle.reconcileParentOrderFromSubOrders(orderId, "system");
      });
      const fresh = await loadOrderMoneyContext(orderId);
      if (fresh) ctx = fresh;
      if (ctx.order.status === "DELIVERED") {
        await runSection("sub-order-sync", () => syncSubOrdersOnDelivery(ctx, true));
      }
    }
    // 3) Credits. Loyalty-family sections self-gate on parent
    //    DELIVERED (loyaltyBasisMet) — partial parcel delivery
    //    credits no loyalty until the parent completes; vendor
    //    commission is per-slice and may release earlier.
    const channels = channelAllows(ctx);
    const sections: Array<[string, () => Promise<void>]> = [
      ["loyalty", () => creditLoyalty(ctx)],
      ...(channels.reseller
        ? [["reseller", () => creditReseller(ctx)] as [string, () => Promise<void>]]
        : []),
      ...(channels.affiliate
        ? [["affiliate", () => creditAffiliate(ctx)] as [string, () => Promise<void>]]
        : []),
      ["vendors", () => creditVendors(ctx)],
      // Inventory depth is replay-safe (recorded takes / SOLD
      // serials converge), so it runs whenever the parent stands
      // DELIVERED after reconcile — including a last-parcel
      // sub-order event that completed the parent.
      ...(ctx.order.status === "DELIVERED"
        ? [["inventory-depth", () => applyInventoryDepth(ctx)] as [string, () => Promise<void>]]
        : []),
      // Phase 5 convergence: a cancelled/returned slice's share of
      // any credit written above (or earlier) claws back now, even
      // when the slice ended before the credit existed — the
      // cumulative-target reversal is exactly-once, so this is a
      // no-op when nothing was returned/cancelled. Dynamic import:
      // reversal-hooks imports this module statically.
      [
        "reversal-convergence",
        async () => {
          const parentTerminal = ["CANCELLED", "RETURNED", "REFUNDED"].includes(ctx.order.status);
          if (!parentTerminal && !ctx.subOrders.some((sub) => sub.status === "CANCELLED" || sub.status === "RETURNED")) return;
          const reversal = await import("./reversal-hooks");
          await reversal.runProgrammeReversalHooks(orderId, "suborder-convergence");
        },
      ],
    ];
    for (const [section, run] of sections) {
      await runSection(section, run);
    }
  } finally {
    attemptsInFlight.delete(orderId);
  }
}

/**
 * Run every programme credit for an order that has JUST been
 * persisted as DELIVERED. Never throws.
 */
export async function runDeliveredOrderHooks(orderId: string): Promise<void> {
  try {
    await attemptProgrammeCredits(orderId, "DELIVERED");
  } catch (err) {
    logHookError("load", orderId, err);
  }
}

/**
 * Re-attempt every programme credit after money was collected
 * (markOrderPayment funnel; courier COD collection lands here through
 * it). COLLECTED-basis credits release exactly once; DELIVERED-basis
 * credits already recorded are no-ops. Never throws.
 */
export async function runCollectionOrderHooks(orderId: string): Promise<void> {
  try {
    await attemptProgrammeCredits(orderId, "COLLECTED");
  } catch (err) {
    logHookError("load", orderId, err);
  }
}

/**
 * Phase 5 entry point for slice-level events (vendor fulfilment
 * packed/shipped/delivered a parcel, courier collected one parcel's
 * COD, staff forced a slice status): restamps slice collection,
 * releases THAT slice's commission when its basis is met, claws
 * back cancelled/returned slice shares, and reconciles the parent
 * status — all without waiting for the parent to reach DELIVERED.
 * Exactly-once via the same domain keys as the parent hooks.
 * Never throws. No slices -> strict no-op.
 */
export async function runSubOrderProgrammeHooks(orderId: string): Promise<void> {
  try {
    await attemptProgrammeCredits(orderId, "SUBORDER");
  } catch (err) {
    logHookError("load", orderId, err);
  }
}
