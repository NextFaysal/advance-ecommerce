/**
 * Store credit — CRM W7 (2026-12-11). REAL money movement on the
 * foundation schema (Customer.storeCreditBalancePoisha +
 * StoreCreditLedgerEntry + Order.storeCreditAppliedPoisha).
 *
 * DECISIONS (W7):
 *  - Core feature, NO feature flag: a balance a customer holds must
 *    always be spendable/restorable (the loyalty flag rule — OFF
 *    blocks new liability, never strands existing money — applied
 *    to a core tender means no flag at all).
 *  - Admin adjust permission: customers.edit (it is a customer
 *    money action, not a loyalty-programme action; loyalty.manage
 *    stays points-only). Enforced in the admin route; this service
 *    takes the actor id for ledger + audit.
 *  - Checkout: logged-in customer only, account phone must match
 *    the checkout phone (the loyalty redemption ownership rule).
 *    Guest checkout gets NO credit — labelled in the UI.
 *  - Tender, not discount: applied AFTER tax at the gift-card
 *    stage of the pricing pipeline (src/checkout/pricing.ts),
 *    capped at the amount due; it never reduces the taxable/
 *    merchandise base and never covers the rental deposit.
 *
 * DOUBLE-SPEND SAFETY: every debit is a CONDITIONAL update
 * (UPDATE Customer SET balance = balance - X WHERE id = ? AND
 * balance >= X) inside the caller's transaction; 0 rows updated =
 * insufficient/raced balance and the whole order create rolls back
 * (StoreCreditError, gift-card precedent). The ledger entry with
 * balanceAfter is written in the SAME transaction, reading the
 * post-update balance under the row lock the UPDATE took.
 * Balance can never go negative through any path here.
 *
 * Ledger reasons (free String column, house style):
 *   admin_adjust  — staff grant/deduct (reason text in audit;
 *                   ledger reason carries the staff reason verbatim)
 *   order_spend   — checkout debit (refType "order")
 *   order_refund  — cancel/refund/return restore (refType "order")
 *   customer_merge / account_deletion — written by merge/anonymise.
 */
import { prisma } from "@advance-ecommerce/db";
import { writeAudit } from "@/lib/audit";
import {
  storeCreditRestoreTarget,
  validateStoreCreditAdjust,
} from "./store-credit-math";

type Tx = Parameters<Parameters<(typeof prisma)["$transaction"]>[0]>[0];

export class StoreCreditError extends Error {
  readonly code = "STORE_CREDIT_REJECTED";
  constructor(message: string) {
    super(message);
    this.name = "StoreCreditError";
  }
}

export interface StoreCreditEntryView {
  id: string;
  deltaPoisha: number;
  balanceAfterPoisha: number;
  reason: string;
  refType: string | null;
  refId: string | null;
  createdAt: string;
}

/** Balance + recent history for account/admin display. */
export async function getStoreCreditView(
  customerId: string,
  historyLimit = 50,
): Promise<{ balancePoisha: number; entries: StoreCreditEntryView[] } | null> {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { storeCreditBalancePoisha: true, deletedAt: true },
  });
  if (!customer || customer.deletedAt !== null) return null;
  const rows = await prisma.storeCreditLedgerEntry.findMany({
    where: { customerId },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(historyLimit, 1), 200),
  });
  return {
    balancePoisha: customer.storeCreditBalancePoisha,
    entries: rows.map((r) => ({
      id: r.id,
      deltaPoisha: r.deltaPoisha,
      balanceAfterPoisha: r.balanceAfterPoisha,
      reason: r.reason,
      refType: r.refType,
      refId: r.refId,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

export type AdjustStoreCreditResult =
  | { ok: true; balanceAfterPoisha: number; entryId: string }
  | { ok: false; code: string; message: string; status: number };

/**
 * Admin grant/deduct. Reason required; balance never negative (a
 * deduct larger than the balance is refused whole, never clamped —
 * staff must see the refusal, not a silent partial). Ledger +
 * balance move atomically; the audit row carries before/after.
 */
export async function adjustStoreCredit(input: {
  customerId: string;
  deltaPoisha: unknown;
  reason: unknown;
  actorId: string;
  ip?: string;
  userAgent?: string;
}): Promise<AdjustStoreCreditResult> {
  const validated = validateStoreCreditAdjust(input);
  if (!validated.ok) {
    return { ok: false, code: validated.code, message: validated.message, status: 400 };
  }
  const { deltaPoisha, reason } = validated;

  const result = await prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { id: true, deletedAt: true, mergedIntoId: true, storeCreditBalancePoisha: true },
    });
    if (!customer || customer.deletedAt !== null || customer.mergedIntoId !== null) {
      return { ok: false as const, code: "NOT_FOUND", message: "Customer not found.", status: 404 };
    }
    // Conditional update: the balance>= guard is evaluated by the
    // database under the row lock, so concurrent adjusts/spends
    // serialise and can never drive the balance negative.
    const updated =
      deltaPoisha > 0
        ? await tx.customer.updateMany({
            where: { id: input.customerId, deletedAt: null },
            data: { storeCreditBalancePoisha: { increment: deltaPoisha } },
          })
        : await tx.customer.updateMany({
            where: {
              id: input.customerId,
              deletedAt: null,
              storeCreditBalancePoisha: { gte: -deltaPoisha },
            },
            data: { storeCreditBalancePoisha: { decrement: -deltaPoisha } },
          });
    if (updated.count === 0) {
      return {
        ok: false as const,
        code: "INSUFFICIENT_BALANCE",
        message: "Deduction exceeds the customer's store-credit balance.",
        status: 422,
      };
    }
    const after = await tx.customer.findUniqueOrThrow({
      where: { id: input.customerId },
      select: { storeCreditBalancePoisha: true },
    });
    const entry = await tx.storeCreditLedgerEntry.create({
      data: {
        customerId: input.customerId,
        deltaPoisha,
        balanceAfterPoisha: after.storeCreditBalancePoisha,
        reason,
        refType: "admin_adjust",
        refId: null,
        createdById: input.actorId,
      },
    });
    return {
      ok: true as const,
      balanceAfterPoisha: after.storeCreditBalancePoisha,
      entryId: entry.id,
      balanceBeforePoisha: customer.storeCreditBalancePoisha,
    };
  });

  if (!result.ok) return result;
  await writeAudit({
    actorId: input.actorId,
    action: "customers.store_credit_adjust",
    entityType: "Customer",
    entityId: input.customerId,
    beforeJson: { storeCreditBalancePoisha: result.balanceBeforePoisha },
    afterJson: {
      storeCreditBalancePoisha: result.balanceAfterPoisha,
      deltaPoisha,
      ledgerEntryId: result.entryId,
    },
    reason,
    ip: input.ip,
    userAgent: input.userAgent,
  });
  return { ok: true, balanceAfterPoisha: result.balanceAfterPoisha, entryId: result.entryId };
}

/**
 * Checkout debit INSIDE the order-create transaction
 * (createOrderRecord). Conditional update = double-spend safe: a
 * concurrent spend that drained the balance makes this update hit
 * 0 rows, StoreCreditError rolls the whole create back, and the
 * customer retries — never an order claiming credit it did not
 * debit. Caller has already sized the amount (balance + total
 * caps) and folded it into pricing.totalPoisha.
 */
export async function debitStoreCreditInTx(
  tx: Tx,
  input: { customerId: string; orderId: string; amountPoisha: number },
): Promise<{ balanceAfterPoisha: number }> {
  if (!Number.isInteger(input.amountPoisha) || input.amountPoisha <= 0) {
    throw new StoreCreditError("Store-credit amount must be a positive integer.");
  }
  const updated = await tx.customer.updateMany({
    where: {
      id: input.customerId,
      deletedAt: null,
      storeCreditBalancePoisha: { gte: input.amountPoisha },
    },
    data: { storeCreditBalancePoisha: { decrement: input.amountPoisha } },
  });
  if (updated.count === 0) {
    throw new StoreCreditError(
      "স্টোর ক্রেডিট ব্যবহার করা যায়নি — অর্ডারটি তৈরি হয়নি, অনুগ্রহ করে আবার চেষ্টা করুন। / Store credit could not be applied — the order was not created, please try again.",
    );
  }
  const after = await tx.customer.findUniqueOrThrow({
    where: { id: input.customerId },
    select: { storeCreditBalancePoisha: true },
  });
  await tx.storeCreditLedgerEntry.create({
    data: {
      customerId: input.customerId,
      deltaPoisha: -input.amountPoisha,
      balanceAfterPoisha: after.storeCreditBalancePoisha,
      reason: "order_spend",
      refType: "order",
      refId: input.orderId,
    },
  });
  return { balanceAfterPoisha: after.storeCreditBalancePoisha };
}

/**
 * Cancel/refund/return restore — cumulative-target, exactly-once
 * (reversal-hooks convergence rule): recomputes how much of the
 * order's applied credit SHOULD be back by now and moves only the
 * delta past what prior order_refund entries already restored.
 * Serialised on the customer row lock inside one transaction, so
 * double-fires (cancel + refund SENT + RETURNED) converge.
 * Never throws for a missing/zero application; returns the amount
 * restored by THIS call.
 */
export async function restoreStoreCreditForOrder(input: {
  orderId: string;
  customerId: string;
  appliedPoisha: number;
  full: boolean;
  cumulativeReturnedPoisha: number;
  earnBasePoisha: number;
}): Promise<number> {
  const target = storeCreditRestoreTarget(input);
  if (target <= 0) return 0;
  return prisma.$transaction(async (tx) => {
    // Row lock serialises concurrent restores for this customer.
    await tx.$queryRaw`SELECT "id" FROM "Customer" WHERE "id" = ${input.customerId} FOR UPDATE`;
    const alreadyAgg = await tx.storeCreditLedgerEntry.aggregate({
      where: {
        customerId: input.customerId,
        reason: "order_refund",
        refType: "order",
        refId: input.orderId,
      },
      _sum: { deltaPoisha: true },
    });
    const alreadyRestored = Math.max(0, alreadyAgg._sum.deltaPoisha ?? 0);
    const delta = target - alreadyRestored;
    if (delta <= 0) return 0;
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { storeCreditBalancePoisha: true },
    });
    if (!customer) return 0;
    const balanceAfter = customer.storeCreditBalancePoisha + delta;
    await tx.customer.update({
      where: { id: input.customerId },
      data: { storeCreditBalancePoisha: balanceAfter },
    });
    await tx.storeCreditLedgerEntry.create({
      data: {
        customerId: input.customerId,
        deltaPoisha: delta,
        balanceAfterPoisha: balanceAfter,
        reason: "order_refund",
        refType: "order",
        refId: input.orderId,
      },
    });
    return delta;
  });
}
