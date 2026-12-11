// Marketing service — Agent 10, Steps 25-26.
// Coupon + campaign logic in integer poisha, on top of Agent 5 types.
// No sends happen here: campaign creation only computes cost and status;
// actual SMS/email dispatch is a BullMQ job owner (Step 26), not this file.
import { z } from "zod";
import { calculateDiscount, couponSchema, type CouponInput } from "./coupon";

export interface CouponRecord extends CouponInput {
  id: string;
  usedCount: number;
  usedByUser: Record<string, number>;
}
export const applyCouponSchema = z.object({
  code: z.string().min(1),
  subtotalPoisha: z.number().int().min(0),
  shippingPoisha: z.number().int().min(0).default(0),
  userId: z.string().optional(),
  isFirstOrder: z.boolean().default(false),
  alreadyAppliedCodes: z.array(z.string()).default([]),
});
export type ApplyCouponInput = z.infer<typeof applyCouponSchema>;

/**
 * Customer binding (audit F3b): a coupon whose customerGroup is
 * `customer:<normalizedPhone>` is bound to that one customer — the
 * coupon system's per-user identity is the normalized phone on
 * every evaluation path (guest checkout, manual create, order
 * edit), so the binding compares against applyCoupon's userId.
 * Birthday coupons are issued in this form so the predictable
 * BDAY- code alone is not redeemable by anyone else. Any other
 * customerGroup value remains an unenforced label, as before.
 */
export const CUSTOMER_BOUND_GROUP_PREFIX = "customer:";

export function customerBoundGroup(normalizedPhone: string): string {
  return `${CUSTOMER_BOUND_GROUP_PREFIX}${normalizedPhone}`;
}

export function applyCoupon(coupon: CouponRecord, input: ApplyCouponInput): { discountPoisha: number; shippingPoisha: number; eligible: boolean; reason: string | null } {
  // Audit F3b: the validity window compares PARSED instants, not
  // ISO strings — lexicographic comparison mis-orders any stored
  // value that is not canonical UTC (e.g. a +06:00 offset form).
  // An unparseable bound parses to NaN and every comparison against
  // NaN is false, i.e. the bound is ignored rather than misjudged.
  const nowMs = Date.now();
  if (!coupon.isActive) return { discountPoisha: 0, shippingPoisha: input.shippingPoisha, eligible: false, reason: "coupon_inactive" };
  if (coupon.startsAt && nowMs < Date.parse(coupon.startsAt)) return { discountPoisha: 0, shippingPoisha: input.shippingPoisha, eligible: false, reason: "coupon_not_started" };
  if (coupon.endsAt && nowMs > Date.parse(coupon.endsAt)) return { discountPoisha: 0, shippingPoisha: input.shippingPoisha, eligible: false, reason: "coupon_expired" };
  if (coupon.customerGroup !== null && coupon.customerGroup.startsWith(CUSTOMER_BOUND_GROUP_PREFIX)) {
    const boundPhone = coupon.customerGroup.slice(CUSTOMER_BOUND_GROUP_PREFIX.length);
    if (input.userId === undefined || input.userId !== boundPhone) {
      return { discountPoisha: 0, shippingPoisha: input.shippingPoisha, eligible: false, reason: "coupon_customer_restricted" };
    }
  }
  if (coupon.minCartPoisha !== null && input.subtotalPoisha < coupon.minCartPoisha) return { discountPoisha: 0, shippingPoisha: input.shippingPoisha, eligible: false, reason: "min_cart_not_met" };
  if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) return { discountPoisha: 0, shippingPoisha: input.shippingPoisha, eligible: false, reason: "usage_limit_reached" };
  if (coupon.perUserLimit !== null && input.userId && (coupon.usedByUser[input.userId] ?? 0) >= coupon.perUserLimit) return { discountPoisha: 0, shippingPoisha: input.shippingPoisha, eligible: false, reason: "per_user_limit_reached" };
  if (coupon.type === "first_order" && !input.isFirstOrder) return { discountPoisha: 0, shippingPoisha: input.shippingPoisha, eligible: false, reason: "not_first_order" };
  // Stackable rule: a non-stackable coupon cannot combine with any other coupon.
  if (!coupon.stackable && input.alreadyAppliedCodes.length > 0) return { discountPoisha: 0, shippingPoisha: input.shippingPoisha, eligible: false, reason: "not_stackable" };
  if (coupon.type === "free_shipping") return { discountPoisha: 0, shippingPoisha: 0, eligible: true, reason: null };
  const discountPoisha = calculateDiscount(coupon, input.subtotalPoisha);
  return { discountPoisha, shippingPoisha: input.shippingPoisha, eligible: true, reason: null };
}

export function applyCoupons(coupons: CouponRecord[], input: Omit<ApplyCouponInput, "alreadyAppliedCodes">): { discountPoisha: number; shippingPoisha: number; applied: string[]; rejected: { code: string; reason: string | null }[] } {
  let discountPoisha = 0;
  let shippingPoisha = input.shippingPoisha;
  const applied: string[] = [];
  const rejected: { code: string; reason: string | null }[] = [];
  for (const c of coupons) {
    // Audit F3b: each coupon is evaluated against the RUNNING
    // shipping value, not the original input — previously a later
    // non-free-shipping coupon returned the ORIGINAL shipping from
    // applyCoupon and silently restored the full charge that an
    // earlier free_shipping coupon had zeroed.
    const r = applyCoupon(c, { ...input, shippingPoisha, alreadyAppliedCodes: applied });
    if (r.eligible) { discountPoisha += r.discountPoisha; shippingPoisha = r.shippingPoisha; applied.push(c.code); }
    else rejected.push({ code: c.code, reason: r.reason });
  }
  return { discountPoisha: Math.min(discountPoisha, input.subtotalPoisha), shippingPoisha, applied, rejected };
}

export const createCouponSchema = couponSchema;
export function createCouponRecord(input: CouponInput): CouponRecord {
  return { ...input, id: `cpn_${Date.now()}`, usedCount: 0, usedByUser: {} };
}
/** Shared in-memory coupon store for API routes (stub persistence, demo only). */
export const couponStoreInMemory: CouponRecord[] = [];

// Campaign cost estimate helpers (isUnicodeMessage / smsSegments /
// estimateCampaignCost) live in ./campaign-cost — a schema-free
// module the admin campaign UI can import without pulling zod into
// the browser bundle. Re-exported here so server callers of this
// module (campaigns API route, SMS providers) are unchanged.
export { estimateCampaignCost, isUnicodeMessage, smsSegments } from "./campaign-cost";
/**
 * Bulk campaign create (CRM W5) — the real dispatch shape consumed
 * by POST /api/v1/admin/campaigns → src/marketing/bulk-send.ts.
 * recipientCount is NOT an input any more: it is computed from the
 * resolved, consent-filtered audience. `sendNow` dispatches one
 * bounded batch immediately after create.
 */
export const campaignAudienceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("segment"), segmentId: z.string().min(1) }),
  z.object({
    kind: z.literal("customerIds"),
    customerIds: z.array(z.string().min(1)).min(1).max(5000),
  }),
  z.object({ kind: z.literal("all-consented") }),
  z.object({ kind: z.literal("newsletter") }),
]);
export const createCampaignSchema = z.object({
  channel: z.enum(["sms", "email", "whatsapp", "push"]),
  audience: campaignAudienceSchema,
  messageText: z.string().max(4000).default(""),
  /** Email subject / push title / WhatsApp template name. */
  templateRef: z.string().max(300).nullable().default(null),
  templateLanguage: z.string().max(10).nullable().default(null),
  pricePerSegmentPoisha: z.number().int().min(0).nullable().default(null),
  scheduledAt: z.string().nullable().default(null),
  sendNow: z.boolean().default(false),
});
export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;

// Abandoned-cart follow-up — stub state machine (no sends here).
export type FollowUpStatus = "pending" | "sent" | "recovered" | "expired";
export interface AbandonedFollowUp { checkoutId: string; customerPhone: string; channel: "sms" | "email"; attempt: number; status: FollowUpStatus; }
export function nextFollowUp(f: AbandonedFollowUp, outcome: "sent" | "recovered" | "expired"): AbandonedFollowUp {
  if (f.status === "recovered" || f.status === "expired") throw new Error("follow-up is terminal");
  return { ...f, attempt: outcome === "sent" ? f.attempt + 1 : f.attempt, status: outcome };
}
