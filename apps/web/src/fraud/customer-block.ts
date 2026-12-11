/**
 * Customer.blocked lookup for fraud scoring — W1 unified blacklist.
 *
 * Semantics (one blacklist, two doors):
 *  - Admin "Block customer" sets Customer.blocked AND mirrors a
 *    FraudListEntry (source "customer_block") for the phone; unblock
 *    clears both (only the mirror row — manual entries stay).
 *  - A manually added FraudListEntry does NOT flip Customer.blocked,
 *    but scoring treats it as a hard blacklist hit all the same.
 *  - Scoring therefore checks BOTH: this loader (Customer.blocked,
 *    the authoritative flag — catches customers blocked before the
 *    mirror existed) and the list snapshot (manual entries + mirror).
 *
 * Failure discipline: unlike the courier-history loader (fail-open,
 * optional signal), a DB failure here must NOT silently let a blocked
 * customer order — the error propagates and order creation fails
 * closed, exactly as a fraudListStore.snapshot() failure already does.
 */
import { prisma } from "@advance-ecommerce/db";

export async function loadCustomerBlockedForPhone(
  phone: string,
): Promise<{ reason: string | null } | undefined> {
  const customer = await prisma.customer.findFirst({
    where: { phone, blocked: true, deletedAt: null },
    select: { blacklistReason: true },
  });
  if (!customer) return undefined;
  return { reason: customer.blacklistReason };
}
