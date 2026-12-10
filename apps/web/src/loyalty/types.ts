/**
 * Loyalty + Referral + Affiliate — types & config (Agent 36, Step 27 gap).
 *
 * Money is ALWAYS integer poisha. Percentages are basis points (bps).
 * Points are integers. The points ledger is APPEND-ONLY: a balance is
 * never stored or edited — it is always derived by folding the entries.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Program configuration
// ---------------------------------------------------------------------------

export interface LoyaltyConfig {
  /** Points earned per full 100 poisha (৳1) spent on a delivered order. */
  earnPointsPer100Poisha: number;
  /** Redemption value of 1 point, in poisha (payload edge of checkout). */
  redeemPoishaPerPoint: number;
  /** Max share of the order subtotal payable with points (bps). */
  maxRedeemBpsOfSubtotal: number;
  /** Earned points expire this many days after they are earned. */
  pointsExpiryDays: number;
  /** Referral rewards (points), paid when the referee's FIRST order is delivered. */
  referrerRewardPoints: number;
  refereeRewardPoints: number;
  /** Affiliate default commission on attributed delivered orders (bps). */
  affiliateDefaultCommissionBps: number;
  /** Affiliate attribution window (days) — realised since wave 3B by
   *  src/loyalty/attribution.ts (?aff=CODE capture -> localStorage ->
   *  Order.affiliatePartnerId). */
  affiliateCookieWindowDays: number;
  /** Referral attribution window (days) — realised since wave 4B by
   *  src/loyalty/referral-capture.ts (?referral=CODE capture ->
   *  localStorage -> checkout referralCode -> Referral row at order
   *  create). */
  referralCookieWindowDays: number;
  /** Days after delivery before affiliate commission becomes payable
   *  (fraud guard: covers the return window). */
  affiliateReturnWindowDays: number;
}

export const DEFAULT_LOYALTY_CONFIG: LoyaltyConfig = {
  // LEGACY field: the Phase-1 earn path (programme.ts) prices earn
  // from earnBps (100 = 1% back at the foundation redeem value of
  // 50 poisha/pt). This value only feeds the legacy
  // computeEarnedPoints() signature — do not price new earn with it.
  earnPointsPer100Poisha: 1,
  redeemPoishaPerPoint: 50,
  maxRedeemBpsOfSubtotal: 2000, // 20%
  pointsExpiryDays: 365,
  referrerRewardPoints: 100,
  refereeRewardPoints: 50,
  affiliateDefaultCommissionBps: 500, // 5%
  affiliateCookieWindowDays: 30,
  referralCookieWindowDays: 30,
  affiliateReturnWindowDays: 7,
};

// ---------------------------------------------------------------------------
// Points ledger (append-only)
// ---------------------------------------------------------------------------

export type PointsEntryType = "EARN" | "REDEEM" | "EXPIRE" | "ADJUST";

export interface PointsLedgerEntry {
  id: string;
  customerId: string;
  type: PointsEntryType;
  /** Signed point delta: EARN/ADJUST+ positive, REDEEM/EXPIRE/ADJUST- negative. */
  points: number;
  /** Source order for EARN/REDEEM entries; null for EXPIRE/ADJUST. */
  orderId: string | null;
  /** Required for ADJUST and EXPIRE entries; optional audit note otherwise. */
  reason: string | null;
  /** For EARN entries: when those points expire (ISO). Null otherwise. */
  expiresAt: string | null;
  createdAt: string;
  /** Phase 1: deterministic exactly-once key (programme.ts sourceKeys). */
  sourceKey?: string | null;
  /** Phase 1: hold — points are not spendable before this instant. */
  availableAt?: string | null;
  /** Phase 1: audit metadata (base, rates, shortfall, …). */
  metadata?: Record<string, unknown> | null;
}

export type LoyaltyTierId = "BRONZE" | "SILVER" | "GOLD" | "PLATINUM";

export interface LoyaltyTier {
  id: LoyaltyTierId;
  labelBn: string;
  labelEn: string;
  /** Lifetime earned points required to reach the tier. */
  minLifetimePoints: number;
}

/** Ordered ascending — the last tier whose threshold is met applies. */
export const LOYALTY_TIERS: readonly LoyaltyTier[] = [
  { id: "BRONZE", labelBn: "ব্রোঞ্জ", labelEn: "Bronze", minLifetimePoints: 0 },
  { id: "SILVER", labelBn: "সিলভার", labelEn: "Silver", minLifetimePoints: 500 },
  { id: "GOLD", labelBn: "গোল্ড", labelEn: "Gold", minLifetimePoints: 2000 },
  { id: "PLATINUM", labelBn: "প্লাটিনাম", labelEn: "Platinum", minLifetimePoints: 5000 },
];

// ---------------------------------------------------------------------------
// Referral
// ---------------------------------------------------------------------------

export type ReferralStatus = "PENDING" | "QUALIFIED" | "REWARDED" | "REJECTED" | "VOID";

export interface Referral {
  id: string;
  referrerCustomerId: string;
  refereeCustomerId: string;
  code: string;
  status: ReferralStatus;
  /** The referee's first delivered order that qualified the referral. */
  qualifyingOrderId: string | null;
  createdAt: string;
  rewardedAt: string | null;
  /** Phase 1: reward hold end (QUALIFIED until then, then REWARDED). */
  holdUntil?: string | null;
  voidReason?: string | null;
  /** Phase 1: reward amounts frozen at qualification time. */
  referrerRewardPoints?: number | null;
  refereeRewardPoints?: number | null;
}

export type ReferralValidationError =
  | "SELF_REFERRAL"
  | "SAME_PHONE"
  | "DUPLICATE_REFEREE"
  | "CODE_NOT_FOUND";

// ---------------------------------------------------------------------------
// Affiliate
// ---------------------------------------------------------------------------

/** Partner lifecycle. Only ACTIVE partners can be attributed or earn. */
export type AffiliateStatus =
  | "ACTIVE"
  | "SUSPENDED"
  | "PENDING"
  | "REJECTED"
  | "DISABLED";

export interface AffiliatePartner {
  id: string;
  name: string;
  /** Attribution code used in links, e.g. "AFF-RAHIM10". */
  code: string;
  commissionBps: number;
  status: AffiliateStatus;
  createdAt: string;
  /** Phase 1: linked customer (self-purchase guard), when known. */
  customerId?: string | null;
  phone?: string | null;
}

/** A recorded affiliate touch — the 30-day cookie window is this shape. */
export interface AffiliateAttribution {
  partnerId: string;
  visitorKey: string;
  touchedAt: string;
  /** touchedAt + cookie window; an order after this is not attributed. */
  expiresAt: string;
}

export type AffiliateCommissionStatus = "PENDING" | "PAYABLE" | "PAID" | "VOID";

export interface AffiliateCommissionEntry {
  id: string;
  partnerId: string;
  orderId: string;
  orderTotalPoisha: number;
  commissionBps: number;
  commissionPoisha: number;
  status: AffiliateCommissionStatus;
  /** When the order was delivered (ISO); payable only after the return window. */
  deliveredAt: string;
  createdAt: string;
  /** Phase 1: merchandise base + cumulative adjustment + exactly-once key. */
  basePoisha?: number | null;
  adjustmentPoisha?: number;
  sourceKey?: string | null;
  payableAt?: string | null;
  paidAt?: string | null;
}

// ---------------------------------------------------------------------------
// Zod schemas (API input)
// ---------------------------------------------------------------------------

export const adjustPointsSchema = z.object({
  customerId: z.string().min(1),
  /** Non-zero signed point adjustment. */
  points: z.number().int().refine((v) => v !== 0, "points must be non-zero"),
  /** Adjustments are sensitive actions — a reason is always required. */
  reason: z.string().trim().min(3, "reason is required for point adjustments"),
});
export type AdjustPointsInput = z.infer<typeof adjustPointsSchema>;
