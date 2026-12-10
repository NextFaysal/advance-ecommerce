/**
 * Programme money allocation — pure integer-poisha splitting
 * (marketplace/loyalty foundation, Phase 1 order snapshots).
 *
 * Order-level amounts (merchandise discount, shipping, COD fee, tax)
 * must be frozen onto OrderItem / VendorSubOrder slices so vendor
 * commission and loyalty math can run per slice later. The split is
 * PROPORTIONAL to each slice's weight (line merchandise total, or
 * merchandise base for sub-orders) with the largest-remainder method:
 *
 *   share_i = floor(total * weight_i / Σweight), then the leftover
 *   poisha go one each to the largest fractional remainders, ties
 *   broken by slice order (deterministic — same cart, same split,
 *   every process, every replay).
 *
 * Guarantees: every share is an integer >= 0, no share exceeds its
 * weight when total <= Σweight (a line's discount share can never
 * exceed the line total, so merchandiseBasePoisha stays >= 0), and
 * Σshares === min(total, Σweight) EXACTLY — no poisha is created or
 * lost in the split. All-zero weights with a positive total put the
 * whole amount on the first slice (a free-shipping-coupon order can
 * have a zero merchandise base but still carry shipping to allocate);
 * callers that must not do that pass a non-zero weight.
 *
 * Pure and synchronous: no DB, no settings, no flags. The flag and
 * config decisions live in the caller (src/orders/repository.ts).
 */

/**
 * Split `totalPoisha` across `weights` proportionally, largest
 * remainder, exact sum. Negative totals/weights are clamped to 0.
 */
export function allocatePoisha(
  totalPoisha: number,
  weights: readonly number[],
  options?: { capAtWeightSum?: boolean },
): number[] {
  const shares = weights.map(() => 0);
  if (weights.length === 0) return shares;
  const total = Math.max(0, Math.trunc(totalPoisha));
  if (total === 0) return shares;
  const cleanWeights = weights.map((w) => Math.max(0, Math.trunc(w)));
  const weightSum = cleanWeights.reduce((sum, w) => sum + w, 0);
  if (weightSum === 0) {
    // Nothing to proportion against (e.g. every line discounted to
    // zero but shipping still charged): the first slice carries it
    // so the sum stays exact instead of silently dropping money.
    shares[0] = total;
    return shares;
  }
  // Never allocate more than the slices are worth in total: a
  // discount larger than the merchandise (should not happen — the
  // pricing pipeline clamps it) caps at Σweight rather than driving
  // a merchandise base negative.
  const allocatable = options?.capAtWeightSum ? Math.min(total, weightSum) : total;
  const remainders: { index: number; remainder: number }[] = [];
  let allocated = 0;
  cleanWeights.forEach((weight, index) => {
    const numerator = allocatable * weight;
    const share = Math.floor(numerator / weightSum);
    shares[index] = share;
    allocated += share;
    remainders.push({ index, remainder: numerator - share * weightSum });
  });
  // Leftover is < weights.length (each floor loses < 1 poisha), so
  // one pass of +1 to the largest remainders settles it. A share
  // that already equals its weight is skipped (can only happen when
  // allocatable === weightSum, where leftover is 0 anyway).
  remainders.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  let leftover = allocatable - allocated;
  for (const { index } of remainders) {
    if (leftover <= 0) break;
    if (options?.capAtWeightSum && (shares[index] ?? 0) >= (cleanWeights[index] ?? 0)) continue;
    shares[index] = (shares[index] ?? 0) + 1;
    leftover -= 1;
  }
  return shares;
}

/**
 * Loyalty redemption sizing (pure): how many of the requested points
 * actually redeem against a merchandise base, and their poisha
 * value. Caps, in order: the customer's available balance, then
 * maxRedeemBps of the base (the base is merchandise AFTER coupon /
 * tier discounts — points never pay for shipping, COD fee or tax),
 * then the minimum-redemption floor (a redemption that would land
 * below minRedeemPoints redeems nothing rather than a token amount).
 * The result is a whole number of points; redeemPoisha is exactly
 * points * redeemPoishaPerPoint and never exceeds the base.
 */
export function sizeLoyaltyRedemption(input: {
  requestedPoints: number;
  availablePoints: number;
  /** Merchandise base the cap applies to (post coupon/tier, pre-points). */
  basePoisha: number;
  redeemPoishaPerPoint: number;
  maxRedeemBps: number;
  minRedeemPoints: number;
}): { points: number; redeemPoisha: number; cappedBy: "BALANCE" | "BASE_CAP" | "BELOW_MIN" | null } {
  const requested = Math.max(0, Math.trunc(input.requestedPoints));
  if (requested === 0 || input.redeemPoishaPerPoint <= 0 || input.basePoisha <= 0) {
    return { points: 0, redeemPoisha: 0, cappedBy: null };
  }
  let points = Math.min(requested, Math.max(0, Math.trunc(input.availablePoints)));
  let cappedBy: "BALANCE" | "BASE_CAP" | "BELOW_MIN" | null =
    points < requested ? "BALANCE" : null;
  const capPoisha = Math.floor((input.basePoisha * Math.max(0, input.maxRedeemBps)) / 10_000);
  const maxPointsByCap = Math.floor(
    Math.min(capPoisha, input.basePoisha) / input.redeemPoishaPerPoint,
  );
  if (points > maxPointsByCap) {
    points = maxPointsByCap;
    cappedBy = "BASE_CAP";
  }
  if (points > 0 && points < Math.max(0, input.minRedeemPoints)) {
    return { points: 0, redeemPoisha: 0, cappedBy: "BELOW_MIN" };
  }
  return { points, redeemPoisha: points * input.redeemPoishaPerPoint, cappedBy };
}
