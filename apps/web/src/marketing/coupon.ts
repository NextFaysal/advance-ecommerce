// Coupon rule types — Agent 5, Step 25 (types + validation only).
// Money is integer poisha. Discount must never exceed the amount it applies to.
import { z } from "zod";
import { Money } from "../lib/money";

export type CouponType = "percent" | "fixed" | "free_shipping" | "first_order";

export const couponSchema = z.object({
  code: z.string().min(1).transform((s) => s.toUpperCase()),
  type: z.enum(["percent", "fixed", "free_shipping", "first_order"]),
  /** For percent: 1-100. For fixed/free_shipping/first_order: ignored, use valuePoisha. */
  valuePercent: z.number().int().min(1).max(100).nullable(),
  /** Integer poisha discount (fixed) or cap (percent). */
  valuePoisha: z.number().int().min(0).nullable(),
  minCartPoisha: z.number().int().min(0).nullable(),
  maxDiscountPoisha: z.number().int().min(0).nullable(),
  usageLimit: z.number().int().positive().nullable(),
  perUserLimit: z.number().int().positive().nullable(),
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  stackable: z.boolean(),
  isActive: z.boolean(),
  /** Customer-group restriction (schema column, previously carried
   *  but never enforced). The binding form is `customer:<phone>` —
   *  see CUSTOMER_BOUND_GROUP_PREFIX in ./service: applyCoupon then
   *  honours the coupon ONLY for that customer identity (the coupon
   *  system's per-user key is the normalized phone on every
   *  evaluation path). Any other value stays an unenforced label,
   *  exactly as before. Optional-with-default so every existing
   *  CouponInput construction stays valid. */
  customerGroup: z.string().nullable().default(null),
});

export type CouponInput = z.infer<typeof couponSchema>;

export interface CouponEvaluation {
  couponCode: string;
  /** Integer poisha discount. 0 when ineligible. */
  discountPoisha: number;
  eligible: boolean;
  reason: string | null;
}

/** Pure discount calculation: percent is capped, fixed is capped at the subtotal. */
export function calculateDiscount(
  coupon: Pick<CouponInput, "type" | "valuePercent" | "valuePoisha" | "maxDiscountPoisha">,
  subtotalPoisha: number,
): number {
  if (subtotalPoisha <= 0) return 0;
  // Money pilot P1: the caps are Money.min; the percent stage keeps
  // its legacy FLOOR rounding via percent(..., "floor") — the coupon
  // stage has always floored, unlike the half-up tax stage.
  const subtotal = Money.fromPoisha(subtotalPoisha);
  if (coupon.type === "percent") {
    const raw = subtotal.percent(coupon.valuePercent ?? 0, "floor");
    const capped =
      coupon.maxDiscountPoisha !== null ? raw.min(Money.fromPoisha(coupon.maxDiscountPoisha)) : raw;
    return capped.min(subtotal).toPoisha();
  }
  if (coupon.type === "fixed") {
    // Audit F3b: the fixed branch honours maxDiscountPoisha too —
    // previously only the percent branch did, so a fixed coupon
    // with a configured cap silently discounted past it.
    const raw = Money.fromPoisha(coupon.valuePoisha ?? 0).min(subtotal);
    const capped =
      coupon.maxDiscountPoisha !== null ? raw.min(Money.fromPoisha(coupon.maxDiscountPoisha)) : raw;
    return capped.toPoisha();
  }
  return 0; // free_shipping / first_order are handled by the shipping/first-order rules in Step 25
}
