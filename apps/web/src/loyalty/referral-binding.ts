/**
 * Referral binding — the order-create seam (Wave 4B).
 *
 * Called from createOrderRecord (src/orders/repository.ts) INSIDE the
 * order-create transaction, right after the referee Customer row is
 * find-or-created by phone. That is the moment the referee provably
 * exists as a Customer (Referral.refereeId is a unique FK to one),
 * and binding there means the referral commits or rolls back WITH
 * the order — there is no window where an order exists but its
 * referral binding was lost, and no binding for an order that never
 * happened.
 *
 * Rules (validateReferralSignup is the authority):
 *  - the submitted code must resolve to a real Customer (the
 *    referrer) by Customer.referralCode;
 *  - self-referral (referrer === referee) and same-phone binds are
 *    refused;
 *  - a referee binds EXACTLY ONCE: the pre-check on
 *    Referral.refereeId (plus its @unique constraint as backstop)
 *    keeps the first valid bind forever — later orders carrying a
 *    different code change nothing.
 *
 * NEVER throws into the order create and NEVER fails the order:
 * unknown, malformed, ineligible or clashing codes all bind nothing
 * (the same never-fail contract as reseller/affiliate attribution
 * resolution). The stored Referral.code is the referrer's stored
 * referralCode — the exact value the referee arrived with.
 *
 * Imported by the orders repository only; imports the pure referral
 * logic + the client-safe normalizer, never db-store.ts (which
 * imports the orders repository — that cycle stays broken).
 */
import { prisma } from "@advance-ecommerce/db";
import { validateReferralSignup } from "./referral";
import { normalizeReferralCode } from "./referral-capture";
import { isLoyaltyEnabled } from "./flag";
import { loadProgrammeConfig } from "./config";
import { referralBindingVelocityVerdict } from "./programme";

type PrismaTx = Parameters<Parameters<(typeof prisma)["$transaction"]>[0]>[0];

/**
 * Bind the referee to the owner of `rawCode`, inside the caller's
 * transaction. `referee` is the just-upserted Customer row (id +
 * normalized phone). Returns the created Referral row's id, or null
 * when nothing was (or could be) bound.
 */
export async function bindReferralInTx(
  tx: PrismaTx,
  input: { rawCode: string | undefined | null; referee: { id: string; phone: string } },
): Promise<string | null> {
  const code = normalizeReferralCode(input.rawCode);
  if (!code) return null;
  // Phase 1: flag OFF = no new binding (existing referrals keep
  // their state; rewards are separately flag-gated at qualify time).
  if (!(await isLoyaltyEnabled())) return null;
  try {
    const referrer = await tx.customer.findUnique({
      where: { referralCode: code },
      select: { id: true, phone: true },
    });
    if (!referrer) return null;
    const existing = await tx.referral.findUnique({
      where: { refereeId: input.referee.id },
      select: { id: true },
    });
    if (existing) return null; // bound once, forever — first code wins
    const validation = validateReferralSignup({
      referrerCustomerId: referrer.id,
      referrerPhone: referrer.phone,
      refereeCustomerId: input.referee.id,
      refereePhone: input.referee.phone,
      existingForReferee: [],
    });
    if (!validation.ok) return null;
    // Old-customer guard: a referee who already has a DELIVERED
    // order is an existing customer, not an acquisition — binding
    // them would pay a reward for a customer the store already had.
    // (Qualify time re-checks this against the binding timestamp.)
    const priorDelivered = await tx.order.count({
      where: { customerId: input.referee.id, status: "DELIVERED", deletedAt: null },
    });
    if (priorDelivered > 0) return null;
    // Velocity guard: cap new bindings per referrer (rolling
    // 24h / 30d) so a leaked code cannot farm rewards at scale.
    const config = await loadProgrammeConfig();
    const now = Date.now();
    const [last24h, last30d] = await Promise.all([
      tx.referral.count({
        where: { referrerId: referrer.id, createdAt: { gte: new Date(now - 86_400_000) } },
      }),
      tx.referral.count({
        where: { referrerId: referrer.id, createdAt: { gte: new Date(now - 30 * 86_400_000) } },
      }),
    ]);
    if (!referralBindingVelocityVerdict({
      bindingsLast24h: last24h, bindingsLast30d: last30d, config,
    }).ok) return null;
    // The insert runs under a SAVEPOINT: a concurrent order create
    // for the same referee can still win the refereeId unique race
    // between the check above and this insert, and a bare P2002
    // would abort the whole order transaction in Postgres. Rolling
    // back to the savepoint confines the failure to the binding —
    // the winning bind is equivalent, so this order simply binds
    // nothing.
    await tx.$executeRaw`SAVEPOINT referral_bind`;
    try {
      const created = await tx.referral.create({
        data: {
          referrerId: referrer.id,
          refereeId: input.referee.id,
          code,
          status: "PENDING",
          rewardPoints: 0,
        },
        select: { id: true },
      });
      await tx.$executeRaw`RELEASE SAVEPOINT referral_bind`;
      return created.id;
    } catch {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT referral_bind`;
      return null;
    }
  } catch (e) {
    // Attribution must never fail the order (the reseller/affiliate
    // contract): log and bind nothing. Only the reads above can land
    // here — the insert has its own savepoint guard.
    console.error("[referral-binding] bind failed (order unaffected):", e);
    return null;
  }
}
