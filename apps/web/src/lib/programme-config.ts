/**
 * Programme config — typed, clamped resolver for the marketplace +
 * loyalty programme settings (foundation 2026-12-11).
 *
 * Settings keys live in SETTING_DEFAULTS (src/lib/settings.ts) with the
 * same defaults as PROGRAMME_DEFAULTS below — keep the two in sync.
 * Every value is parsed defensively: a missing, unparsable or
 * out-of-range stored value falls back / clamps instead of breaking
 * checkout, commission or payout math. The resolved config is what
 * order creation freezes into Order.programmeConfigSnapshot, so later
 * settings edits never rewrite an existing order's economics.
 *
 * LIABILITY NOTE: loyalty.earn_bps defaults to 100 (1% of the
 * merchandise base earned back) while one point redeems for
 * loyalty.redeem_poisha_per_point = 50 poisha. A ৳1,000 order
 * (100000 poisha base) therefore earns 20 points worth ৳10 — a 1%
 * earn VALUE. That is deliberate: the point keeps a stable,
 * easy-to-communicate 50-poisha value and the earn RATE carries the
 * liability decision. Raising earn_bps raises liability linearly;
 * changing redeem_poisha_per_point revalues every outstanding point.
 *
 * Credit basis COLLECTED (both loyalty and marketplace) means points /
 * commission credit only on money actually collected — COD orders
 * that are refused or returned never credit. Stacking policy
 * RESELLER_WINS means an order attributed to both a reseller and an
 * affiliate pays the reseller channel only (Order.commissionChannel
 * records which channel won).
 */
import { getSetting } from "./settings";

/** When loyalty points / affiliate commission become creditable. */
export type LoyaltyCreditBasis = "COLLECTED" | "DELIVERED";
/** When vendor commission becomes creditable. */
export type MarketplaceCreditBasis = "COLLECTED" | "DELIVERED";
/** How shipping is charged on a multi-vendor order. */
export type MarketplaceShippingMode = "PER_VENDOR" | "PER_ORDER";
/** Which commission channel wins when reseller + affiliate both attribute. */
export type ProgrammeStackingPolicy = "RESELLER_WINS" | "AFFILIATE_WINS" | "STACK";

export interface ProgrammeConfig {
  loyalty: {
    /** Basis points of merchandise base earned back as points (100 = 1%). */
    earnBps: number;
    /** Poisha value of one point at redemption. */
    redeemPoishaPerPoint: number;
    /** Max share of an order payable with points, in bps (2000 = 20%). */
    maxRedeemBps: number;
    /** Minimum points per redemption. */
    minRedeemPoints: number;
    /** Days until earned points expire; 0 = points never expire. */
    expiryDays: number;
    creditBasis: LoyaltyCreditBasis;
  };
  referral: {
    referrerPoints: number;
    refereePoints: number;
    /** Referee's qualifying order must reach this merchandise total. */
    minOrderPoisha: number;
    /** Max rewarded referrals per referrer per month; 0 = no cap. */
    monthlyCap: number;
    /** Days rewards stay unspendable after qualification. */
    holdDays: number;
  };
  affiliate: {
    /** Default commission rate for a newly approved partner. */
    defaultBps: number;
    /** Click attribution window, in days. */
    windowDays: number;
    /** Days after delivery before commission becomes payable. */
    returnWindowDays: number;
    minPayoutPoisha: number;
  };
  marketplace: {
    creditBasis: MarketplaceCreditBasis;
    shippingMode: MarketplaceShippingMode;
    /** Default commission rate for a newly approved vendor. */
    vendorDefaultCommissionBps: number;
    kycRequiredForPayout: boolean;
    kycRequiredForListing: boolean;
  };
  stackingPolicy: ProgrammeStackingPolicy;
}

/** Built-in defaults — MUST match SETTING_DEFAULTS in settings.ts. */
export const PROGRAMME_DEFAULTS: ProgrammeConfig = {
  loyalty: {
    earnBps: 100,
    redeemPoishaPerPoint: 50,
    maxRedeemBps: 2000,
    minRedeemPoints: 20,
    expiryDays: 365,
    creditBasis: "COLLECTED",
  },
  referral: {
    referrerPoints: 100,
    refereePoints: 50,
    minOrderPoisha: 50000,
    monthlyCap: 20,
    holdDays: 7,
  },
  affiliate: {
    defaultBps: 500,
    windowDays: 30,
    returnWindowDays: 7,
    minPayoutPoisha: 50000,
  },
  marketplace: {
    creditBasis: "COLLECTED",
    shippingMode: "PER_VENDOR",
    vendorDefaultCommissionBps: 1000,
    kycRequiredForPayout: true,
    kycRequiredForListing: false,
  },
  stackingPolicy: "RESELLER_WINS",
};

/** Every setting key this resolver reads, in resolution order. */
export const PROGRAMME_SETTING_KEYS = [
  "loyalty.earn_bps",
  "loyalty.redeem_poisha_per_point",
  "loyalty.max_redeem_bps",
  "loyalty.min_redeem_points",
  "loyalty.expiry_days",
  "loyalty.referral_referrer_points",
  "loyalty.referral_referee_points",
  "loyalty.referral_min_order_poisha",
  "loyalty.referral_monthly_cap",
  "loyalty.referral_hold_days",
  "loyalty.affiliate_default_bps",
  "loyalty.affiliate_window_days",
  "loyalty.affiliate_return_window_days",
  "loyalty.affiliate_min_payout_poisha",
  "loyalty.credit_basis",
  "marketplace.credit_basis",
  "marketplace.shipping_mode",
  "marketplace.vendor_default_commission_bps",
  "marketplace.kyc_required_for_payout",
  "marketplace.kyc_required_for_listing",
  "programme.stacking_policy",
] as const;

export type ProgrammeSettingKey = (typeof PROGRAMME_SETTING_KEYS)[number];

/* ------------------------------------------------------------------ */
/* Pure parse / clamp helpers (exported for tests + admin previews).  */
/* ------------------------------------------------------------------ */

/** Clamp a finite number into [min, max], truncating toward zero. */
export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * Parse a stored integer setting: null/empty/unparsable -> fallback,
 * otherwise clamped into [min, max]. Accepts "100", " 100 ", "100.9"
 * (truncated); rejects anything Number() cannot read whole.
 */
export function parseClampedInt(
  raw: string | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === null || raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return clampInt(parsed, min, max);
}

/** Parse a stored boolean setting ("true"/"false", case-insensitive). */
export function parseBoolSetting(
  raw: string | null | undefined,
  fallback: boolean,
): boolean {
  if (raw === null || raw === undefined) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return fallback;
}

/** Parse an enum setting against its allowed values, else fallback. */
export function parseEnumSetting<T extends string>(
  raw: string | null | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  if (raw === null || raw === undefined) return fallback;
  const normalized = raw.trim().toUpperCase() as T;
  return allowed.includes(normalized) ? normalized : fallback;
}

/**
 * Pure assembly: raw setting strings (keyed by PROGRAMME_SETTING_KEYS)
 * -> clamped ProgrammeConfig. Missing keys use PROGRAMME_DEFAULTS.
 * This is the exact shape frozen into Order.programmeConfigSnapshot.
 */
export function parseProgrammeConfig(
  raw: Partial<Record<ProgrammeSettingKey, string | null | undefined>>,
): ProgrammeConfig {
  const d = PROGRAMME_DEFAULTS;
  return {
    loyalty: {
      earnBps: parseClampedInt(raw["loyalty.earn_bps"], d.loyalty.earnBps, 0, 5000),
      redeemPoishaPerPoint: parseClampedInt(
        raw["loyalty.redeem_poisha_per_point"],
        d.loyalty.redeemPoishaPerPoint,
        1,
        10000,
      ),
      maxRedeemBps: parseClampedInt(raw["loyalty.max_redeem_bps"], d.loyalty.maxRedeemBps, 0, 10000),
      minRedeemPoints: parseClampedInt(raw["loyalty.min_redeem_points"], d.loyalty.minRedeemPoints, 0, 100000),
      expiryDays: parseClampedInt(raw["loyalty.expiry_days"], d.loyalty.expiryDays, 0, 3650),
      creditBasis: parseEnumSetting(raw["loyalty.credit_basis"], ["COLLECTED", "DELIVERED"], d.loyalty.creditBasis),
    },
    referral: {
      referrerPoints: parseClampedInt(raw["loyalty.referral_referrer_points"], d.referral.referrerPoints, 0, 100000),
      refereePoints: parseClampedInt(raw["loyalty.referral_referee_points"], d.referral.refereePoints, 0, 100000),
      minOrderPoisha: parseClampedInt(raw["loyalty.referral_min_order_poisha"], d.referral.minOrderPoisha, 0, 100000000),
      monthlyCap: parseClampedInt(raw["loyalty.referral_monthly_cap"], d.referral.monthlyCap, 0, 10000),
      holdDays: parseClampedInt(raw["loyalty.referral_hold_days"], d.referral.holdDays, 0, 365),
    },
    affiliate: {
      defaultBps: parseClampedInt(raw["loyalty.affiliate_default_bps"], d.affiliate.defaultBps, 0, 10000),
      windowDays: parseClampedInt(raw["loyalty.affiliate_window_days"], d.affiliate.windowDays, 1, 365),
      returnWindowDays: parseClampedInt(
        raw["loyalty.affiliate_return_window_days"],
        d.affiliate.returnWindowDays,
        0,
        365,
      ),
      minPayoutPoisha: parseClampedInt(raw["loyalty.affiliate_min_payout_poisha"], d.affiliate.minPayoutPoisha, 0, 100000000),
    },
    marketplace: {
      creditBasis: parseEnumSetting(
        raw["marketplace.credit_basis"],
        ["COLLECTED", "DELIVERED"],
        d.marketplace.creditBasis,
      ),
      shippingMode: parseEnumSetting(
        raw["marketplace.shipping_mode"],
        ["PER_VENDOR", "PER_ORDER"],
        d.marketplace.shippingMode,
      ),
      vendorDefaultCommissionBps: parseClampedInt(
        raw["marketplace.vendor_default_commission_bps"],
        d.marketplace.vendorDefaultCommissionBps,
        0,
        10000,
      ),
      kycRequiredForPayout: parseBoolSetting(
        raw["marketplace.kyc_required_for_payout"],
        d.marketplace.kycRequiredForPayout,
      ),
      kycRequiredForListing: parseBoolSetting(
        raw["marketplace.kyc_required_for_listing"],
        d.marketplace.kycRequiredForListing,
      ),
    },
    stackingPolicy: parseEnumSetting(
      raw["programme.stacking_policy"],
      ["RESELLER_WINS", "AFFILIATE_WINS", "STACK"],
      d.stackingPolicy,
    ),
  };
}

/**
 * Resolve the live programme config from Settings (DB override -> env
 * -> built-in default, via getSetting). Never throws: any settings
 * failure resolves to PROGRAMME_DEFAULTS so checkout/commission paths
 * keep working on the documented defaults.
 */
export async function getProgrammeConfig(): Promise<ProgrammeConfig> {
  try {
    const values = await Promise.all(PROGRAMME_SETTING_KEYS.map((key) => getSetting(key)));
    const raw: Partial<Record<ProgrammeSettingKey, string | null>> = {};
    PROGRAMME_SETTING_KEYS.forEach((key, i) => {
      raw[key] = values[i] ?? null;
    });
    return parseProgrammeConfig(raw);
  } catch {
    return PROGRAMME_DEFAULTS;
  }
}
