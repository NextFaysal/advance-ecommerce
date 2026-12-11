/**
 * Server loader for the customer tier ladder — CRM W7.
 *
 * Reads `loyalty.tier_thresholds` through getSetting (in-process
 * memo + shared cache, so repeat reads are cheap) and returns the
 * effective ladder. EVERY server consumer of the customer tier —
 * segment engine, admin wallet/profile, admin loyalty members,
 * account loyalty model — reads through here so they can never
 * disagree about which tier a customer is in. A settings read
 * failure falls back to the shipped defaults rather than breaking
 * the surface (same fail-soft discipline as programme config).
 */
import { getSetting } from "@/lib/settings";
import {
  TIER_THRESHOLDS_SETTING_KEY,
  parseTierThresholds,
  tierLadderFromThresholds,
  type TierThresholds,
} from "./tier-config";
import type { LoyaltyTier } from "./types";

export async function loadTierThresholds(): Promise<TierThresholds> {
  const raw = await getSetting(TIER_THRESHOLDS_SETTING_KEY).catch(() => null);
  return parseTierThresholds(raw);
}

export async function loadCustomerTierLadder(): Promise<LoyaltyTier[]> {
  return tierLadderFromThresholds(await loadTierThresholds());
}
