/**
 * THE customer tier — Phase 3 tier unification.
 *
 * There is exactly ONE customer tier definition in the platform:
 * derived from LIFETIME EARNED POINTS (EARN + positive ADJUST over
 * the points ledger), ladder in LOYALTY_TIERS (src/loyalty/types.ts),
 * derivation in tierForLifetimePoints (src/loyalty/points.ts). This
 * module is the canonical import surface + display helpers; every
 * customer-facing "tier" label (account, admin customer profile,
 * admin loyalty) reads from here.
 *
 * What it is NOT: the spend-based ladder in
 * src/marketing/membership-tiers.ts is a PRICING GROUP (checkout
 * discount / free-shipping by lifetime delivered spend), renamed in
 * Phase 3 so the two concepts stop sharing the word "tier" /
 * "membership". Pricing-group behaviour (thresholds, discounts,
 * free shipping, the loyalty.tiers.config settings document) is
 * unchanged — only the name and display strings moved. Reseller
 * tiers (src/reseller/tiers.ts) are a third, separate ladder for
 * resellers and are untouched.
 */
import type { Locale } from "../i18n/locale";
import { lifetimeEarnedPoints, tierForLifetimePoints } from "./points";
import { LOYALTY_TIERS, type LoyaltyTier, type LoyaltyTierId } from "./types";
import type { PointsLedgerEntry } from "./types";

export type CustomerTier = LoyaltyTier;
export type CustomerTierId = LoyaltyTierId;

/** The one customer-tier ladder, ascending by lifetime points. */
export const CUSTOMER_TIERS: readonly CustomerTier[] = LOYALTY_TIERS;

/** Customer tier for a lifetime-earned-points total. */
export function customerTierForLifetimePoints(lifetimePoints: number): CustomerTier {
  return tierForLifetimePoints(lifetimePoints);
}

/** Customer tier straight from ledger entries. */
export function customerTierForEntries(
  entries: readonly PointsLedgerEntry[],
): { tier: CustomerTier; lifetimePoints: number } {
  const lifetimePoints = lifetimeEarnedPoints(entries);
  return { tier: tierForLifetimePoints(lifetimePoints), lifetimePoints };
}

/** Display label in the viewer's locale. */
export function customerTierLabel(tier: CustomerTier, locale: Locale): string {
  return locale === "en" ? tier.labelEn : tier.labelBn;
}

export interface CustomerTierProgress {
  tier: CustomerTier;
  lifetimePoints: number;
  /** Next tier up, or null at the top of the ladder. */
  nextTier: CustomerTier | null;
  /** Lifetime points still needed to reach nextTier (0 at top). */
  pointsToNextTier: number;
  /** Progress through the current tier's band, bps 0..10000. */
  progressBps: number;
}

/** Tier + progress-to-next for account/admin display. Pure. */
export function customerTierProgress(lifetimePoints: number): CustomerTierProgress {
  const lifetime = Math.max(0, Math.floor(lifetimePoints));
  let idx = 0;
  for (let i = 0; i < CUSTOMER_TIERS.length; i++) {
    if (lifetime >= (CUSTOMER_TIERS[i] as CustomerTier).minLifetimePoints) idx = i;
  }
  const tier = CUSTOMER_TIERS[idx] as CustomerTier;
  const nextTier = CUSTOMER_TIERS[idx + 1] ?? null;
  if (!nextTier) {
    return { tier, lifetimePoints: lifetime, nextTier: null, pointsToNextTier: 0, progressBps: 10_000 };
  }
  const band = nextTier.minLifetimePoints - tier.minLifetimePoints;
  const into = lifetime - tier.minLifetimePoints;
  return {
    tier,
    lifetimePoints: lifetime,
    nextTier,
    pointsToNextTier: Math.max(0, nextTier.minLifetimePoints - lifetime),
    progressBps: band > 0 ? Math.min(10_000, Math.floor((into * 10_000) / band)) : 10_000,
  };
}
