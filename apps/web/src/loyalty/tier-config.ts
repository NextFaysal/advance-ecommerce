/**
 * Customer tier ladder config — CRM W7 (2026-12-11).
 *
 * The ONE customer tier (lifetime earned points, src/loyalty/tier.ts)
 * used to have its thresholds hardcoded in LOYALTY_TIERS
 * (src/loyalty/types.ts: Bronze 0 / Silver 500 / Gold 2000 /
 * Platinum 5000). They are now admin-editable through ONE Settings
 * document, `loyalty.tier_thresholds` (JSON):
 *   { "SILVER": 500, "GOLD": 2000, "PLATINUM": 5000 }
 * edited on Admin > Settings > Programme (the loyalty settings
 * surface) through the standard audited Settings API.
 *
 * Tier IDS and bn/en names stay FIXED (Bronze/Silver/Gold/Platinum —
 * they are referenced by segment rules, admin filters and stored
 * snapshots); only the lifetime-points thresholds move. Bronze is
 * always 0 (the base tier always applies).
 *
 * This module is PURE (no Prisma/settings import) so the programme
 * settings form (client) and unit tests share the exact validation
 * the server loader applies. The server read lives in
 * src/loyalty/tier-server.ts (loadCustomerTierLadder).
 *
 * NOT the pricing-group ladder: src/marketing/membership-tiers.ts
 * (loyalty.tiers.config) prices checkout by lifetime DELIVERED
 * SPEND with discount %/free-shipping — a different concept that
 * Phase 3 deliberately renamed so the two stop sharing the word
 * "tier". Its thresholds/discounts are already Setting-backed and
 * stay the single source for pricing; this ladder carries no
 * discount (points tiers never price an order), so there is no
 * discount % to unify here.
 */
import { LOYALTY_TIERS, type LoyaltyTier, type LoyaltyTierId } from "./types";

/** Settings key holding the JSON threshold document. */
export const TIER_THRESHOLDS_SETTING_KEY = "loyalty.tier_thresholds";

/** Editable tiers (Bronze is pinned at 0). */
export const EDITABLE_TIER_IDS = ["SILVER", "GOLD", "PLATINUM"] as const;
export type EditableTierId = (typeof EDITABLE_TIER_IDS)[number];

export type TierThresholds = Record<EditableTierId, number>;

/** Shipped defaults — MUST match SETTING_DEFAULTS in src/lib/settings.ts. */
export const DEFAULT_TIER_THRESHOLDS: TierThresholds = {
  SILVER: 500,
  GOLD: 2000,
  PLATINUM: 5000,
};

/** Sanity ceiling per threshold (lifetime points). */
export const MAX_TIER_THRESHOLD = 10_000_000;

export type ValidateTierThresholdsResult =
  | { ok: true; thresholds: TierThresholds }
  | { ok: false; errors: string[] };

/**
 * Validate a candidate threshold set (admin input / stored JSON
 * fields). Rules: every editable tier present, integer, in
 * [1, MAX_TIER_THRESHOLD], STRICTLY ascending
 * (0 < SILVER < GOLD < PLATINUM) — equal thresholds would make a
 * tier unreachable, descending ones make derivation unpredictable.
 */
export function validateTierThresholds(input: unknown): ValidateTierThresholdsResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, errors: ["thresholds must be an object { SILVER, GOLD, PLATINUM }"] };
  }
  const raw = input as Record<string, unknown>;
  const errors: string[] = [];
  const thresholds = {} as TierThresholds;
  for (const id of EDITABLE_TIER_IDS) {
    const v = raw[id];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_TIER_THRESHOLD) {
      errors.push(`${id} must be an integer between 1 and ${MAX_TIER_THRESHOLD}`);
    } else {
      thresholds[id] = v;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  if (!(thresholds.SILVER < thresholds.GOLD && thresholds.GOLD < thresholds.PLATINUM)) {
    return {
      ok: false,
      errors: ["thresholds must be strictly ascending: SILVER < GOLD < PLATINUM"],
    };
  }
  return { ok: true, thresholds };
}

/**
 * Parse the stored Settings document. Anything missing/corrupt/
 * invalid falls back to the shipped defaults AS A WHOLE (never a
 * half-applied ladder) — the membership-tier parser's discipline.
 */
export function parseTierThresholds(raw: string | null | undefined): TierThresholds {
  if (!raw) return { ...DEFAULT_TIER_THRESHOLDS };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_TIER_THRESHOLDS };
  }
  const validated = validateTierThresholds(parsed);
  return validated.ok ? validated.thresholds : { ...DEFAULT_TIER_THRESHOLDS };
}

/** Serialise for the Settings document (stable key order). */
export function serializeTierThresholds(thresholds: TierThresholds): string {
  return JSON.stringify({
    SILVER: thresholds.SILVER,
    GOLD: thresholds.GOLD,
    PLATINUM: thresholds.PLATINUM,
  });
}

/**
 * Build the effective ladder: fixed ids/labels from LOYALTY_TIERS,
 * thresholds from config (Bronze pinned 0).
 */
export function tierLadderFromThresholds(thresholds: TierThresholds): LoyaltyTier[] {
  return LOYALTY_TIERS.map((tier) => ({
    ...tier,
    minLifetimePoints:
      tier.id === "BRONZE" ? 0 : thresholds[tier.id as EditableTierId],
  }));
}

/** Tier for a lifetime total under an explicit ladder. Pure. */
export function tierForLifetimePointsInLadder(
  lifetimePoints: number,
  ladder: readonly LoyaltyTier[],
): LoyaltyTier {
  const lifetime = Math.max(0, Math.floor(lifetimePoints));
  let current: LoyaltyTier = ladder[0] as LoyaltyTier;
  for (const tier of ladder) {
    if (lifetime >= tier.minLifetimePoints) current = tier;
  }
  return current;
}

export type { LoyaltyTier, LoyaltyTierId };
