/**
 * Affiliate attribution resolution — server half (Wave 3B).
 *
 * Mirrors src/reseller/store.resolveResellerAttribution exactly: a
 * submitted ?aff= code attributes the order ONLY when it names an
 * ACTIVE affiliate partner. A partner suspended after attribution is
 * still refused at credit time (the delivered hook re-checks status),
 * so capture-time ACTIVE-only is the same money guard, applied early:
 * attributing an order to a partner who could never be credited
 * would be a false promise.
 *
 * Kept in its own module (importing only prisma + the client-safe
 * normalization) so any order-create seam can import it without
 * pulling in src/loyalty/db-store.ts — which imports the orders
 * repository and would close an import cycle.
 *
 * NEVER throws and NEVER fails the order: unknown, malformed,
 * ineligible or unreadable codes all resolve to null = no
 * attribution.
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeAffiliateCode } from "./attribution";

export async function resolveAffiliateAttribution(
  rawCode: string | undefined | null,
): Promise<{ id: string } | null> {
  const code = normalizeAffiliateCode(rawCode);
  if (!code) return null;
  try {
    const row = await prisma.affiliatePartner.findUnique({
      where: { code },
      select: { id: true, status: true },
    });
    if (!row || row.status !== "ACTIVE") return null;
    return { id: row.id };
  } catch {
    return null;
  }
}
