/**
 * Store-credit pure math — CRM W7 (2026-12-11).
 *
 * All money is integer poisha. These helpers are the ONLY sizing
 * rules for store credit; the DB service (store-credit.ts), the
 * checkout quote route and the reversal hooks all call them so the
 * numbers can never drift between surfaces. Pure + unit-tested
 * (store-credit.test.ts).
 */

/** Largest single admin adjustment accepted (poisha) — sanity cap. */
export const MAX_STORE_CREDIT_ADJUST_POISHA = 100_000_000; // ৳10,00,000

export type StoreCreditAdjustValidation =
  | { ok: true; deltaPoisha: number; reason: string }
  | { ok: false; code: string; message: string };

/**
 * Validate an admin grant/adjust: signed non-zero integer delta
 * within the sanity cap, reason mandatory (money action — the
 * ledger + audit both carry it).
 */
export function validateStoreCreditAdjust(input: {
  deltaPoisha: unknown;
  reason: unknown;
}): StoreCreditAdjustValidation {
  const { deltaPoisha } = input;
  if (
    typeof deltaPoisha !== "number" ||
    !Number.isInteger(deltaPoisha) ||
    deltaPoisha === 0 ||
    Math.abs(deltaPoisha) > MAX_STORE_CREDIT_ADJUST_POISHA
  ) {
    return {
      ok: false,
      code: "INVALID_DELTA",
      message: `deltaPoisha must be a non-zero integer within ±${MAX_STORE_CREDIT_ADJUST_POISHA} poisha.`,
    };
  }
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 3 || reason.length > 500) {
    return {
      ok: false,
      code: "REASON_REQUIRED",
      message: "A reason (3-500 characters) is required for a store-credit adjustment.",
    };
  }
  return { ok: true, deltaPoisha, reason };
}

export interface StoreCreditSizing {
  /** Poisha actually applied (0 = nothing). */
  appliedPoisha: number;
  /** Why it was capped, when it was: BALANCE | ORDER_TOTAL | null. */
  cappedBy: "BALANCE" | "ORDER_TOTAL" | null;
}

/**
 * Size a checkout application: the customer asks for
 * `requestedPoisha` (or "use max" = null), capped at their balance
 * and at the order total still due. Never negative, never above
 * either cap — store credit is a tender, it cannot make the amount
 * due negative or create change.
 */
export function sizeStoreCreditApplication(input: {
  requestedPoisha: number | null;
  balancePoisha: number;
  orderTotalPoisha: number;
}): StoreCreditSizing {
  const balance = Math.max(0, Math.floor(input.balancePoisha));
  const total = Math.max(0, Math.floor(input.orderTotalPoisha));
  const requested =
    input.requestedPoisha === null
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Math.floor(input.requestedPoisha));
  const applied = Math.min(requested, balance, total);
  let cappedBy: StoreCreditSizing["cappedBy"] = null;
  if (applied < requested) {
    cappedBy = balance <= total ? "BALANCE" : "ORDER_TOTAL";
  }
  return { appliedPoisha: applied, cappedBy };
}

/**
 * Cumulative restore target for a cancelled/refunded/returned
 * order — the reversal-hooks convergence rule (same shape as
 * redeemed-points restore): full applied amount on a full
 * reversal, otherwise proportional to the cumulative returned
 * merchandise base. The caller moves only (target − already
 * restored), so replays/double-fires are no-ops.
 */
export function storeCreditRestoreTarget(input: {
  appliedPoisha: number;
  full: boolean;
  cumulativeReturnedPoisha: number;
  earnBasePoisha: number;
}): number {
  const applied = Math.max(0, Math.floor(input.appliedPoisha));
  if (applied === 0) return 0;
  if (input.full) return applied;
  const base = Math.floor(input.earnBasePoisha);
  if (base <= 0) return 0;
  const returned = Math.min(base, Math.max(0, Math.floor(input.cumulativeReturnedPoisha)));
  return Math.min(applied, Math.floor((applied * returned) / base));
}
