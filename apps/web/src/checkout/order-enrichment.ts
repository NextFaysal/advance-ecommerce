/**
 * Order enrichment — Agent 59: real coupon + real fraud scoring for the
 * public order-create route (app/api/v1/public/orders/route.ts).
 *
 * COUPON — the discount is evaluated with the REAL applyCoupon() from
 * src/marketing/service and fed into computePricing() at the coupon stage
 * of the pipeline (subtotal -> item discounts -> coupon -> shipping ->
 * COD fee -> tax -> total), never subtracted after the fact.
 * Coupon records resolve ONLY from the marketing repository's DB
 * snapshot (src/marketing/repository.ts) — real Coupon rows +
 * CouponUsage aggregates, refreshed on module load / admin writes /
 * server start. This evaluation stays synchronous (the create flow's
 * contract), so it reads the snapshot rather than awaiting a query;
 * admin-created coupons are upserted into the snapshot in the same
 * request that creates them, and usage counts reload from CouponUsage
 * after a restart. The legacy in-memory store and the hardcoded demo
 * records (WELCOME10 / SAMPLE-FIXED200) were removed (doc 21 G3-3):
 * a code now resolves only when a real Coupon row exists.
 * An ineligible or unknown code never fails the order: the outcome is
 * "rejected" with the Bangla + English reason and a 0 discount.
 *
 * FRAUD — assembles a FraudScoreInput ONLY from facts honestly available
 * at create time and scores it with the REAL scoreFraud() from src/fraud:
 *   - normalized phone, payment method, grand total, item keys: the order
 *     being placed.
 *   - shipping address: the checkout form address.
 *   - recentOrders / accountAddress / returnHistory: derived from the
 *     caller's prior orders in the in-memory order store (same phone).
 *     accountAddress is the most recent prior order's address — the
 *     customer's previous address on file; absent when there is none.
 *   - lists: fraudListStore snapshot (src/fraud/lists) — the DB-backed
 *     blacklist/whitelist (FraudListEntry table) the fraud-rules API
 *     routes manage. assembleFraudInput is async for this read.
 *   - courierHistory: supplied since ADV-7 from the customer's real
 *     Shipment history (src/fraud/courier-history.ts — booked parcels
 *     vs delivered, joined through their orders). Absent when the
 *     customer has no booked shipment yet, and absent on any loader
 *     failure — the signal fires only on real data, never an estimate.
 * The assessment's per-signal details are internal (admin fraud UI);
 * nothing here returns them to the public caller.
 */
import { COUPON_REASON_BN } from "@/cart/components/resolve";
import { loadCourierHistoryForPhone } from "@/fraud/courier-history";
import { loadCustomerBlockedForPhone } from "@/fraud/customer-block";
import { fraudListStore } from "@/fraud/lists";
import type { FraudAssessment, FraudScoreInput, RecentOrderRef } from "@/fraud/types";
import { applyCoupon, type CouponRecord } from "@/marketing/service";
import { findCouponInSnapshot } from "@/marketing/repository";
import type { RiskLevel } from "@/orders/customer";
import type { Order } from "@/orders/types";
import type { SuggestedAction } from "@/fraud/types";

/* ------------------------------------------------------------------ */
/* Enriched order record                                               */
/* ------------------------------------------------------------------ */

export type CouponOutcomeStatus = "applied" | "rejected" | "none";

/** Order as stored/returned by the public create route, with the real
 *  coupon outcome and fraud assessment fields added by this wiring. */
export interface EnrichedOrder extends Order {
  /** Fraud band from the assessment: Low <40, Medium 40-69, High >=70. */
  riskBand: RiskLevel;
  /** Suggested action enforced at create: auto_confirm / manual_review /
   *  require_advance (block never reaches storage — it is a 422). */
  fraudAction: SuggestedAction;
  /** True when fraudAction is require_advance: an advance payment is due. */
  advanceRequired: boolean;
  /** True when the fraud assessment requires an OTP challenge (>=70). */
  requiresOtp: boolean;
  /** Uppercase code the customer submitted, or null when none was sent. */
  couponCode: string | null;
  couponStatus: CouponOutcomeStatus;
  /** Discount actually applied inside the pricing pipeline, poisha. */
  couponDiscountPoisha: number;
  /** Rejection reason (Bangla / English) when couponStatus is rejected. */
  couponReasonBn: string | null;
  couponReasonEn: string | null;
}

/** The EnrichedOrder as an anonymous checkout caller may see it:
 *  the fraud internals (riskScore / riskBand / fraudAction) are
 *  stripped. RBAC audit M-3: returning the real scoreFraud() score +
 *  band + suggested action lets a fraudster calibrate probe orders
 *  until the score drops under the advance/OTP thresholds. The score
 *  stays on the internal EnrichedOrder (persisted on the Order row,
 *  carried by the order.created event, shown on staff surfaces) —
 *  only this public serialization omits it. The client-facing
 *  outcomes it legitimately needs (requiresOtp / advanceRequired)
 *  are kept. */
export type PublicEnrichedOrder = Omit<EnrichedOrder, "riskScore" | "riskBand" | "fraudAction">;

export function toPublicOrderView(order: EnrichedOrder): PublicEnrichedOrder {
  const { riskScore: _riskScore, riskBand: _riskBand, fraudAction: _fraudAction, ...publicOrder } = order;
  return publicOrder;
}

/** Minimal idempotent-replay view (Wave B data-exposure fix): what an
 *  unauthenticated caller gets when they re-present a checkout
 *  idempotency key for an order that already exists. The key is a
 *  bearer UUID the checkout client generated — knowing it must NOT
 *  unlock the full order (customerPhone, address, items, notes, risk
 *  internals), the way /track demands orderNo + matching phone for
 *  detail. This carries exactly what the legitimate duplicate-submit
 *  consumers read (checkout page: id / orderNo / totalPoisha /
 *  paymentMethod / advanceRequired / requiresOtp / couponStatus;
 *  QuickOrderForm: orderNo / totalPoisha) — the checkout page takes
 *  the phone from its own submitted form, never from this response. */
export interface IdempotentReplayOrderView {
  id: string;
  orderNo: string;
  status: EnrichedOrder["status"];
  paymentStatus: EnrichedOrder["paymentStatus"];
  paymentMethod: string;
  totalPoisha: number;
  advanceRequired: boolean;
  requiresOtp: boolean;
  couponStatus: CouponOutcomeStatus;
  createdAt: string;
}

export function toIdempotentReplayView(order: EnrichedOrder): IdempotentReplayOrderView {
  return {
    id: order.id,
    orderNo: order.orderNo,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    totalPoisha: order.totalPoisha,
    advanceRequired: order.advanceRequired,
    requiresOtp: order.requiresOtp,
    couponStatus: order.couponStatus,
    createdAt: order.createdAt,
  };
}

/* ------------------------------------------------------------------ */
/* Coupon evaluation                                                   */
/* ------------------------------------------------------------------ */

const COUPON_REASON_EN: Record<string, string> = {
  coupon_inactive: "This coupon is not active.",
  coupon_not_started: "This coupon has not started yet.",
  coupon_expired: "This coupon has expired.",
  min_cart_not_met: "The minimum cart value for this coupon is not met.",
  usage_limit_reached: "This coupon's usage limit has been reached.",
  per_user_limit_reached:
    "You have already used this coupon the maximum number of times.",
  not_first_order: "This coupon is only for first orders.",
  not_stackable: "This coupon cannot be combined with another coupon.",
  not_found: "Coupon code not found.",
};

export interface CouponOutcome {
  status: CouponOutcomeStatus;
  code: string | null;
  /** Discount for the pricing pipeline's coupon stage, integer poisha. */
  discountPoisha: number;
  /** Shipping to feed the pipeline: a free-shipping coupon zeroes it. */
  shippingPoisha: number;
  reasonBn: string | null;
  reasonEn: string | null;
  /** Internal: the matched record, so the caller can record usage after
   *  the order is actually created. Never serialize this to the client. */
  record: CouponRecord | null;
}

function rejectedOutcome(
  code: string,
  shippingPoisha: number,
  reasonCode: string,
  record: CouponRecord | null,
): CouponOutcome {
  return {
    status: "rejected",
    code,
    discountPoisha: 0,
    shippingPoisha,
    reasonBn: COUPON_REASON_BN[reasonCode] ?? "কুপনটি ব্যবহার করা যাচ্ছে না।",
    reasonEn: COUPON_REASON_EN[reasonCode] ?? "This coupon cannot be applied.",
    record,
  };
}

/** Finds the coupon record for a submitted code: ONLY the marketing
 *  repository's DB snapshot (real Coupon rows + CouponUsage
 *  aggregates). No in-memory or demo fallback — a code that is not a
 *  real Coupon row does not resolve (doc 21 G3-3). */
export function findOrderCoupon(code: string): CouponRecord | null {
  const normalized = code.trim().toUpperCase();
  if (normalized === "") return null;
  return findCouponInSnapshot(normalized);
}

export function evaluateOrderCoupon(args: {
  code: string | undefined;
  subtotalPoisha: number;
  shippingPoisha: number;
  /** Per-user usage key — the normalized customer phone at guest checkout. */
  userKey: string;
  isFirstOrder: boolean;
}): CouponOutcome {
  const code = args.code?.trim().toUpperCase() ?? "";
  if (code === "") {
    return {
      status: "none",
      code: null,
      discountPoisha: 0,
      shippingPoisha: args.shippingPoisha,
      reasonBn: null,
      reasonEn: null,
      record: null,
    };
  }
  const record = findOrderCoupon(code);
  if (!record) {
    return rejectedOutcome(code, args.shippingPoisha, "not_found", null);
  }
  const result = applyCoupon(record, {
    code,
    subtotalPoisha: args.subtotalPoisha,
    shippingPoisha: args.shippingPoisha,
    userId: args.userKey,
    isFirstOrder: args.isFirstOrder,
    alreadyAppliedCodes: [],
  });
  if (!result.eligible) {
    return rejectedOutcome(
      code,
      args.shippingPoisha,
      result.reason ?? "not_found",
      record,
    );
  }
  return {
    status: "applied",
    code,
    discountPoisha: result.discountPoisha,
    shippingPoisha: result.shippingPoisha,
    reasonBn: null,
    reasonEn: null,
    record,
  };
}

/** Records one use of an applied coupon in-process (the durable
 *  CouponUsage row is written by the orders create transaction itself —
 *  see src/orders/repository.ts — under the @@unique([couponId,
 *  orderId]) backstop; this increment keeps the snapshot record's
 *  counts consistent for later evaluations in the same process).
 *  Call ONLY after the order is created — never on a fraud block and
 *  never on an idempotent replay. */
export function recordCouponUse(record: CouponRecord, userKey: string): void {
  record.usedCount += 1;
  record.usedByUser[userKey] = (record.usedByUser[userKey] ?? 0) + 1;
}

/* ------------------------------------------------------------------ */
/* Fraud input assembly                                                */
/* ------------------------------------------------------------------ */

/**
 * Builds the FraudScoreInput for an order being created. `priorOrders` is
 * the in-memory order store BEFORE the new order is pushed, so the order
 * never scores against itself.
 */
export async function assembleFraudInput(args: {
  phone: string;
  address: { division: string; district: string; upazila: string };
  paymentMethod: string;
  totalPoisha: number;
  itemKeys: string[];
  priorOrders: readonly Order[];
  now: string;
}): Promise<FraudScoreInput> {
  const own = args.priorOrders.filter((o) => o.customerPhone === args.phone);
  const newestFirst = [...own].reverse();
  const recentOrders: RecentOrderRef[] = newestFirst.map((o) => ({
    id: o.id,
    itemKeys: o.items.map((i) => i.variantId),
    createdAt: o.createdAt,
    status: o.status,
  }));
  const previous = newestFirst[0];
  return {
    phone: args.phone,
    shippingAddress: {
      division: args.address.division,
      district: args.address.district,
      upazila: args.address.upazila,
    },
    // The customer's previous address on file = their most recent prior
    // order's address. Absent for a first-time phone (absence is not a
    // signal, per the scorer's contract).
    accountAddress: previous
      ? {
          division: previous.address.division,
          district: previous.address.district,
          upazila: previous.address.upazila,
        }
      : undefined,
    paymentMethod: args.paymentMethod,
    totalPoisha: args.totalPoisha,
    itemKeys: args.itemKeys,
    recentOrders,
    returnHistory: {
      totalOrders: own.length,
      returnedOrders: own.filter((o) => o.status === "RETURNED").length,
    },
    // ADV-7: the courier_success_rate signal finally has its data
    // source — this customer's real booked/delivered shipments.
    courierHistory: await loadCourierHistoryForPhone(args.phone),
    // W1 unified blacklist: Customer.blocked is a hard fraud block on
    // every channel that assembles input here (public checkout incl.
    // guest + logged-in, funnel, abandoned convert, inbox/manual via
    // createManualOrder — manual staff override is decided there from
    // assessment.blockKind, not by omitting this signal).
    customerBlocked: await loadCustomerBlockedForPhone(args.phone),
    lists: await fraudListStore.snapshot(),
    now: args.now,
  };
}

/** Enforcement view of an assessment for the create route. Signal details
 *  stay internal; only these outcomes cross to the public response. */
export interface FraudEnforcement {
  blocked: boolean;
  /** Why blocked (see FraudAssessment.blockKind). Only
   *  "customer_blocked" is staff-overridable, and only on the manual
   *  staff channel — every other caller treats blocked as a 422. */
  blockKind: FraudAssessment["blockKind"];
  advanceRequired: boolean;
  requiresOtp: boolean;
}

export function fraudEnforcement(assessment: FraudAssessment): FraudEnforcement {
  return {
    blocked: assessment.suggestedAction === "block",
    blockKind: assessment.blockKind,
    advanceRequired: assessment.suggestedAction === "require_advance",
    requiresOtp: assessment.requiresOtp,
  };
}
