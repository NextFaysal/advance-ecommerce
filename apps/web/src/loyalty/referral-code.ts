/**
 * Customer referral codes — server half (Wave 4B).
 *
 * Customer.referralCode is the loyalty referral programme's LOOKUP
 * key: the value a customer's share link carries (/?referral=CODE)
 * and the value stored on the Referral row when a referee binds.
 * Codes are RANDOM (REF-XXXX-XXXX over the unambiguous alphabet in
 * referral.ts — 31^8 ≈ 8.5e11 combinations), generated:
 *  - at customer creation, on every create path (checkout find-or-
 *    create, password registration, OTP registration, Google /
 *    Facebook first sign-in, pre-order customer resolution), via
 *    createCustomerWithReferralCode / an in-transaction pick; and
 *  - lazily, for rows created before the column existed, the first
 *    time the customer actually views their code (the account
 *    referral card calls ensureCustomerReferralCode) — the atomic
 *    updateMany-on-NULL claim mirrors the reseller code backfill
 *    (src/reseller/store.ts ensureCodeForRow), so concurrent views
 *    can never mint two codes for one customer.
 *
 * The DB unique constraint is the backstop everywhere; a P2002 on
 * referralCode retries with a fresh code, any other error propagates
 * (a phone clash is the caller's real error, never masked).
 *
 * Kept apart from referral-binding.ts so customer-auth modules can
 * import code generation without pulling in the order-create seam.
 */
import { randomBytes } from "node:crypto";
import { prisma } from "@advance-ecommerce/db";
import { CODE_ALPHABET } from "./referral";

/** Generate one random REF-XXXX-XXXX code (rejection sampling — no
 *  modulo bias, same discipline as the reseller code generator). */
export function generateRandomReferralCode(): string {
  const limit = Math.floor(256 / CODE_ALPHABET.length) * CODE_ALPHABET.length;
  const body: string[] = [];
  while (body.length < 8) {
    const bytes = randomBytes(16);
    for (const b of bytes) {
      if (b >= limit) continue;
      body.push(CODE_ALPHABET[b % CODE_ALPHABET.length] as string);
      if (body.length === 8) break;
    }
  }
  return `REF-${body.slice(0, 4).join("")}-${body.slice(4).join("")}`;
}

/** True when `e` is a Prisma P2002 unique violation on
 *  Customer.referralCode (mirrors reseller/store.isCodeUniqueViolation). */
export function isReferralCodeUniqueViolation(e: unknown): boolean {
  if (typeof e !== "object" || e === null || !("code" in e)) return false;
  const err = e as { code?: string; meta?: { target?: unknown } };
  if (err.code !== "P2002") return false;
  const target = err.meta?.target;
  return Array.isArray(target)
    ? target.includes("referralCode")
    : String(target ?? "").includes("referralCode");
}

type CustomerCreateData = Parameters<typeof prisma.customer.create>[0]["data"];

/**
 * Create a customer with a freshly generated referral code, retrying
 * ONLY on a referral-code clash (a phone/googleId/facebookId clash
 * propagates untouched). Used by every standalone create path
 * (customer-auth registration + social, pre-order resolution).
 */
export async function createCustomerWithReferralCode<T extends { id: string }>(
  data: CustomerCreateData,
  run: (data: CustomerCreateData) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await run({ ...data, referralCode: generateRandomReferralCode() });
    } catch (e) {
      if (isReferralCodeUniqueViolation(e)) {
        lastError = e;
        continue;
      }
      throw e;
    }
  }
  throw lastError;
}

/**
 * Pick a referral code inside a transaction (checkout find-or-create):
 * generates candidates and read-checks each against the tx's view, so
 * the upsert's create branch carries a code that is free as far as
 * the transaction can see; the unique constraint remains the final
 * backstop. Falls back to one unchecked candidate if every read-check
 * collides (astronomically unlikely) rather than failing the order.
 */
export async function pickReferralCodeInTx(
  tx: { customer: { findUnique: typeof prisma.customer.findUnique } },
): Promise<string> {
  let candidate = generateRandomReferralCode();
  for (let attempt = 0; attempt < 5; attempt++) {
    candidate = generateRandomReferralCode();
    const clash = await tx.customer.findUnique({
      where: { referralCode: candidate },
      select: { id: true },
    });
    if (!clash) return candidate;
  }
  return candidate;
}

/**
 * Lazy backfill: return the customer's referral code, generating and
 * claiming one first when the row still has none (rows created before
 * wave 4B). The claim is an atomic updateMany guarded on
 * `referralCode: null` — a concurrent loser's update matches nothing
 * and re-reads the winner's code; a candidate that collides with
 * ANOTHER customer's code retries fresh. Returns null only when the
 * customer does not exist or every attempt collided — a missing code
 * must never fail the account read itself.
 */
export async function ensureCustomerReferralCode(customerId: string): Promise<string | null> {
  const row = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { referralCode: true },
  });
  if (!row) return null;
  if (row.referralCode) return row.referralCode;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateRandomReferralCode();
    try {
      const claimed = await prisma.customer.updateMany({
        where: { id: customerId, referralCode: null },
        data: { referralCode: code },
      });
      if (claimed.count === 1) return code;
      const fresh = await prisma.customer.findUnique({
        where: { id: customerId },
        select: { referralCode: true },
      });
      if (fresh?.referralCode) return fresh.referralCode;
      return null;
    } catch (e) {
      if (isReferralCodeUniqueViolation(e)) continue;
      throw e;
    }
  }
  return null;
}
