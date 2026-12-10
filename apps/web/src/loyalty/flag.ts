/**
 * module.loyalty flag guard — server-only.
 *
 * THE rule (Phase 1): flag OFF ⇒ no NEW liability, binding or
 * commission is created anywhere in the loyalty domain. Existing
 * balances stay readable and reversible (clawbacks, VOID, expiry,
 * maturation of already-earned liability) so turning the module off
 * never strands money.
 *
 * Reads go through the unified flag reader after hydrating the DB
 * source (ensureDbFeatureFlags), so a flip in Admin > Feature Flags
 * is honoured even in a process that started before the flip.
 * Fail-closed: any read failure means OFF for new liability.
 */
import { isFeatureEnabled } from "../lib/feature-flags";
import { ensureDbFeatureFlags } from "../lib/feature-flags-db";

export const LOYALTY_FLAG_KEY = "module.loyalty";

export class LoyaltyDisabledError extends Error {
  readonly code = "LOYALTY_DISABLED";
  constructor(action = "loyalty action") {
    super(`module.loyalty is OFF — ${action} creates new liability and is blocked.`);
    this.name = "LoyaltyDisabledError";
  }
}

/** Hydrated, fail-closed flag read for money paths. */
export async function isLoyaltyEnabled(): Promise<boolean> {
  try {
    await ensureDbFeatureFlags();
  } catch {
    return false;
  }
  return isFeatureEnabled(LOYALTY_FLAG_KEY);
}

/** Synchronous cached read — only for contexts that cannot await
 *  (render hints). Money paths must use isLoyaltyEnabled(). */
export function isLoyaltyEnabledCached(): boolean {
  return isFeatureEnabled(LOYALTY_FLAG_KEY);
}

/** Throwing guard for admin-domain writes that create liability. */
export async function assertLoyaltyEnabled(action: string): Promise<void> {
  if (!(await isLoyaltyEnabled())) throw new LoyaltyDisabledError(action);
}
