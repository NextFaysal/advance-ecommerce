/**
 * DB-backed verify-side TrxID claim registry — doc 21 G3-8 (W0-D).
 * Server-only (imports the Prisma client) — API routes import this
 * file directly; src/bd/sms-autoverify.ts stays Prisma-free because
 * its parser/matcher are pure.
 *
 * WHAT THIS REPLACES: the admin BD routes (sms-verify, sms-ingest)
 * used to share `demoTrxRegistry`, an in-process Map from
 * sms-autoverify.ts. Claims reset on every restart/redeploy, so the
 * same (provider, TrxID) could be verified once per process lifetime
 * — double-counted money waiting for a busy day. Claims now live in
 * the SmsTrxClaim table behind @@unique([method, trxId]): the claim
 * insert IS the atomic test-and-set, and a P2002 conflict is the
 * duplicate signal. Nothing here holds state in memory, so a fresh
 * process (or a second instance) sees every prior claim.
 *
 * NOT the same mechanism as the SmsIngestion table (src/bd/
 * sms-ingestion.ts): that dedupes ingestion RECORDS (which SMS
 * arrived, UNIQUE(provider, trxId) on the record). This registry
 * records VERIFICATION CLAIMS (which order a TrxID's money was
 * verified for). An SMS can be ingested without being verified;
 * ingestion consults this registry read-only to flag TrxIDs whose
 * money is already spoken for.
 *
 * The parser and matcher are NOT re-implemented here: autoVerifySmsDb
 * runs the untouched parseMerchantSms + matchSmsToOrder from
 * sms-autoverify.ts, seeding a one-shot InMemoryTrxRegistry with the
 * persisted claim so the matcher's duplicate logic executes exactly
 * as before, then persists a fresh claim atomically on a match.
 *
 * Audit F5-7: a claim already held by the SAME order is an idempotent
 * replay (not a duplicate), and a caller can pass `afterClaim` work
 * whose failure releases the fresh claim — a TrxID is no longer
 * burned forever when the caller fails after claiming.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  InMemoryTrxRegistry,
  matchSmsToOrder,
  normalizeTrxId,
  parseMerchantSms,
  type ExpectedOrderPayment,
  type MerchantProvider,
  type ParseMerchantSmsResult,
  type SmsMatchResult,
} from "./sms-autoverify";

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && "code" in e && (e as { code?: string }).code === "P2002";
}

export class DbTrxRegistry {
  /** The orderId this (method, trxId) was verified for, or null. */
  async lookup(provider: MerchantProvider, trxId: string): Promise<string | null> {
    const row = await prisma.smsTrxClaim.findUnique({
      where: { method_trxId: { method: provider, trxId: normalizeTrxId(trxId) } },
      select: { orderId: true },
    });
    return row?.orderId ?? null;
  }

  async has(provider: MerchantProvider, trxId: string): Promise<boolean> {
    return (await this.lookup(provider, trxId)) !== null;
  }

  /**
   * Atomically claim (method, trxId) for an order. Returns false when
   * the pair was already claimed (by any process, at any time) — the
   * UNIQUE index is the arbiter, so concurrent claims cannot both win.
   */
  async claim(provider: MerchantProvider, trxId: string, orderId: string): Promise<boolean> {
    try {
      await prisma.smsTrxClaim.create({
        data: { method: provider, trxId: normalizeTrxId(trxId), orderId },
      });
      return true;
    } catch (e) {
      if (isUniqueViolation(e)) return false;
      throw e;
    }
  }

  /**
   * Release a claim — ONLY the claim held by `orderId` (audit F5-7).
   * Scoped by orderId so one order can never free another order's
   * TrxID. Returns true when a row was deleted. This is the
   * release-on-failure path: a caller whose post-claim work (e.g. a
   * payment update) failed releases the claim so the same TrxID can
   * be verified again instead of being burned forever.
   */
  async release(provider: MerchantProvider, trxId: string, orderId: string): Promise<boolean> {
    const res = await prisma.smsTrxClaim.deleteMany({
      where: { method: provider, trxId: normalizeTrxId(trxId), orderId },
    });
    return res.count > 0;
  }
}

/** Shared DB-backed registry for the admin BD routes. */
export const dbTrxRegistry = new DbTrxRegistry();

/**
 * Async twin of autoVerifySms (sms-autoverify.ts) against the DB
 * registry: parse + match + claim, with identical result shapes and
 * identical match reasons. The only behavioural difference from the
 * in-memory version is durability — and one race the memory version
 * could not have: if a concurrent request claims the pair between
 * this call's lookup and its claim insert, the claim returns false
 * and the result is honestly re-reported as a duplicate of the
 * winning order instead of a verification.
 */
export interface AutoVerifySmsDbOptions {
  /**
   * Post-claim work the caller must complete for the verification to
   * stand (e.g. its payment update). Run only when THIS call created
   * a fresh claim; if it throws, the fresh claim is RELEASED
   * (DbTrxRegistry.release, scoped to this order) and the error is
   * rethrown — so a failed caller never burns the TrxID forever
   * (audit F5-7). Not run on a same-order replay (below), where the
   * claim predates this call and is not this call's to release.
   *
   * Why release/re-claim instead of threading a transaction client
   * through: the sole caller (POST /api/v1/admin/bd/sms-verify) has
   * NO transaction and no payment update of its own — it returns the
   * verification result and the payment is confirmed later through
   * the separate manual-TrxID flow. There is no caller transaction
   * to move the claim into without inventing one.
   */
  afterClaim?: () => Promise<void>;
}

export async function autoVerifySmsDb(
  rawSms: string,
  expected: ExpectedOrderPayment,
  hint?: MerchantProvider,
  opts?: AutoVerifySmsDbOptions,
): Promise<{ parse: ParseMerchantSmsResult; match: SmsMatchResult | null }> {
  const parse = parseMerchantSms(rawSms, hint);
  if (!parse.ok) return { parse, match: null };

  const existing = await dbTrxRegistry.lookup(parse.sms.provider, parse.sms.trxId);
  // Same-order re-claim (audit F5-7): a claim already held BY THIS
  // ORDER is an idempotent replay, not a duplicate — e.g. a prior
  // verification succeeded in claiming but the caller's follow-up
  // failed, and staff retry the same SMS for the same order. The
  // matcher runs against an EMPTY registry so amount / provider /
  // phone are still checked on their merits; a claim held by a
  // DIFFERENT order stays a duplicate, exactly as before.
  const sameOrderClaim = existing !== null && existing === expected.orderId;
  const registry = new InMemoryTrxRegistry();
  if (existing !== null && !sameOrderClaim) {
    registry.register(parse.sms.provider, parse.sms.trxId, existing);
  }

  const match = matchSmsToOrder(parse.sms, expected, registry);
  if (!match.matched) return { parse, match };
  // Replay of this order's own claim: already persisted, nothing to
  // claim (and afterClaim is not re-run — see its doc above).
  if (sameOrderClaim) return { parse, match };

  const claimed = await dbTrxRegistry.claim(parse.sms.provider, parse.sms.trxId, expected.orderId);
  if (!claimed) {
    const winner = await dbTrxRegistry.lookup(parse.sms.provider, parse.sms.trxId);
    // Concurrent same-order claim won the race: that is this order's
    // own verification landing first, not a duplicate.
    if (winner !== null && winner === expected.orderId) return { parse, match };
    return {
      parse,
      match: {
        matched: false,
        orderId: null,
        reasons: [`duplicate_trxid_already_verified_for_order:${winner ?? "unknown"}`],
        duplicate: true,
        duplicateOfOrderId: winner,
      },
    };
  }

  if (opts?.afterClaim) {
    try {
      await opts.afterClaim();
    } catch (err) {
      // Release-on-failure: free the fresh claim so the TrxID can be
      // verified again (for this same order) once the caller recovers.
      await dbTrxRegistry.release(parse.sms.provider, parse.sms.trxId, expected.orderId);
      throw err;
    }
  }
  return { parse, match };
}
