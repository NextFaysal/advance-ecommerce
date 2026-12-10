/**
 * POST /api/v1/public/checkout/loyalty-quote — authoritative loyalty
 * points redemption quote for the checkout page (programme Phase 3).
 *
 * The checkout UI never computes points value itself: it sends the
 * cart lines + the entered phone/coupon and this route re-derives
 * everything the order-create route will derive, in the same order:
 * server variant prices -> coupon (evaluateOrderCoupon) -> membership
 * tier discount -> merchandise base -> sizeLoyaltyRedemption caps
 * (balance, maxRedeemBps of the post-coupon/tier base, minimum
 * floor). Points therefore never pay for shipping, COD fee or tax,
 * and the quoted discount is exactly what create will apply unless
 * the balance/base moves between quote and submit (the page
 * re-quotes at submit; meta.loyalty reports the final outcome).
 *
 * PRIVACY: a balance is revealed ONLY to an authenticated customer
 * whose account phone matches the entered checkout phone — the same
 * ownership rule order create enforces. Guests and mismatched phones
 * get a reason code and the public programme terms (rate/min/cap),
 * never a balance, base or max. Flag OFF returns { enabled: false }
 * and nothing else, so the checkout hides the section entirely.
 *
 * Read-only: quoting never reserves or spends points. The
 * reservation happens inside createOrderRecord under the customer
 * row lock.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import { requireCustomer } from "@/customer-auth/http";
import { getProgrammeConfig } from "@/lib/programme-config";
import { getPointsBalance } from "@/loyalty/money-db";
import { sizeLoyaltyRedemption } from "@/checkout/programme-allocation";
import { evaluateOrderCoupon } from "@/checkout/order-enrichment";
import { quoteCheckoutShipping } from "@/checkout/vendor-shipping";
import { normalizeBdPhone } from "@/checkout/phone";
import { getVariantSnapshots, listOrdersByPhoneSlim } from "@/orders/repository";
import { isFeatureEnabled } from "@/lib/feature-flags";
import {
  deriveMembershipTier,
  lifetimeDeliveredSpendPoisha,
  loadMembershipTierConfig,
  tierDiscountForBasePoisha,
} from "@/marketing/membership-tiers";
import { lineTotalPoisha, qtyToMilli, QTY_MILLI, roundHalfUpDiv } from "@/lib/quantity";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const quoteBodySchema = z.object({
  /** Raw entered phone; normalized here. Absent/invalid = not entered yet. */
  phone: z.string().max(20).optional(),
  items: z
    .array(
      z.object({
        variantId: z.string().min(1).max(64),
        quantity: z.number().positive().max(100_000),
      }),
    )
    .min(1)
    .max(100),
  couponCode: z.string().max(64).optional(),
  district: z.string().max(64).optional(),
  shippingMethod: z.enum(["inside_dhaka", "outside_dhaka", "pickup"]).optional(),
  requestedPoints: z.number().int().min(0).max(1_000_000).optional(),
});

export type LoyaltyQuoteReason =
  | "MODULE_OFF"
  | "LOGIN_REQUIRED"
  | "PHONE_REQUIRED"
  | "PHONE_MISMATCH"
  | "NO_POINTS_AVAILABLE"
  | "BELOW_MIN"
  | "BALANCE"
  | "BASE_CAP"
  | null;

function json(data: Record<string, unknown>, status = 200) {
  return NextResponse.json({ data }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "unknown";
  const limit = await checkRateLimit(`loyalty-quote:${ip}`, 120, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "Too many quote requests." } },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  if (!(await isLoyaltyEnabled())) {
    return json({ enabled: false, eligible: false, reason: "MODULE_OFF" });
  }

  const parsed = quoteBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid quote request." } },
      { status: 400 },
    );
  }
  const body = parsed.data;
  const programme = await getProgrammeConfig();
  // Public programme terms — safe for guests (they are the offer).
  const terms = {
    redeemPoishaPerPoint: programme.loyalty.redeemPoishaPerPoint,
    minRedeemPoints: programme.loyalty.minRedeemPoints,
    maxRedeemBps: programme.loyalty.maxRedeemBps,
  };

  const sessionCustomer = await requireCustomer().catch(() => null);
  if (!sessionCustomer) {
    return json({ enabled: true, eligible: false, reason: "LOGIN_REQUIRED", ...terms });
  }
  const phone = body.phone ? normalizeBdPhone(body.phone) : null;
  if (!phone) {
    return json({ enabled: true, eligible: false, reason: "PHONE_REQUIRED", ...terms });
  }
  if (sessionCustomer.phone !== phone) {
    return json({ enabled: true, eligible: false, reason: "PHONE_MISMATCH", ...terms });
  }

  // Merchandise base, derived exactly as order create derives it:
  // server prices, then coupon, then tier. Unknown variants price as
  // 0 here (quote only — create still refuses them); the quote can
  // only ever understate, never overstate, the redeemable base.
  const snapshots = await getVariantSnapshots(body.items.map((i) => i.variantId));
  let subtotalPoisha = 0;
  const shippingLines = [];
  for (const item of body.items) {
    const server = snapshots.get(item.variantId);
    if (!server) continue;
    const lineSubtotalPoisha = lineTotalPoisha(server.unitPricePoisha, item.quantity);
    subtotalPoisha += lineSubtotalPoisha;
    shippingLines.push({
      variantId: item.variantId,
      subtotalPoisha: lineSubtotalPoisha,
      weightGrams: roundHalfUpDiv(server.weightGrams * qtyToMilli(item.quantity), QTY_MILLI),
    });
  }
  // Phase 5: same per-vendor quote order create runs, so a
  // free-shipping coupon evaluates against the real (summed parcel)
  // base here too. PER_ORDER / flag OFF is the legacy single quote.
  const shipping = await quoteCheckoutShipping({
    district: body.district ?? "",
    shippingMethod: body.shippingMethod ?? "outside_dhaka",
    lines: shippingLines,
  });
  const priorOrders = await listOrdersByPhoneSlim(phone).catch(() => []);
  const coupon = evaluateOrderCoupon({
    code: body.couponCode,
    subtotalPoisha,
    shippingPoisha: shipping.shippingPoisha,
    userKey: phone,
    isFirstOrder: priorOrders.length === 0,
  });
  let tierDiscountPoisha = 0;
  if (isFeatureEnabled("module.marketing_mechanics")) {
    const tierState = deriveMembershipTier(
      lifetimeDeliveredSpendPoisha(priorOrders),
      await loadMembershipTierConfig(),
    );
    tierDiscountPoisha = tierDiscountForBasePoisha(
      Math.max(0, subtotalPoisha - coupon.discountPoisha),
      tierState.tier,
    );
  }
  const basePoisha = Math.max(0, subtotalPoisha - coupon.discountPoisha - tierDiscountPoisha);

  const availablePoints = await getPointsBalance(sessionCustomer.id)
    .then((balance) => balance.available)
    .catch(() => 0);
  const { redeemPoishaPerPoint, maxRedeemBps, minRedeemPoints } = programme.loyalty;
  const capPoisha = Math.floor((basePoisha * Math.max(0, maxRedeemBps)) / 10_000);
  const maxPointsByCap =
    redeemPoishaPerPoint > 0
      ? Math.floor(Math.min(capPoisha, basePoisha) / redeemPoishaPerPoint)
      : 0;
  const maxPoints = Math.min(availablePoints, maxPointsByCap);

  const requestedPoints = body.requestedPoints ?? maxPoints;
  const sized = sizeLoyaltyRedemption({
    requestedPoints,
    availablePoints,
    basePoisha,
    redeemPoishaPerPoint,
    maxRedeemBps,
    minRedeemPoints,
  });

  const eligible = maxPoints > 0 && maxPoints >= minRedeemPoints;
  const reason: LoyaltyQuoteReason = eligible
    ? sized.cappedBy
    : availablePoints <= 0
      ? "NO_POINTS_AVAILABLE"
      : "BELOW_MIN";

  return json({
    enabled: true,
    eligible,
    reason,
    ...terms,
    availablePoints,
    availableValuePoisha: availablePoints * redeemPoishaPerPoint,
    maxPoints,
    basePoisha,
    subtotalPoisha,
    couponDiscountPoisha: coupon.discountPoisha,
    tierDiscountPoisha,
    quote: {
      requestedPoints,
      points: sized.points,
      redeemPoisha: sized.redeemPoisha,
      cappedBy: sized.cappedBy,
    },
  });
}
