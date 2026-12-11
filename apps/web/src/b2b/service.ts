// B2B pricing, quotation flow, credit and approval logic — Agent 16. Pure.
import { formatBdt } from "@advance-ecommerce/validators";
import type {
  B2bCustomer, CreditCheck, Quotation, QuotationStatus,
} from "./types";

// Quantity tiers (W7) live in src/b2b/group-pricing.ts with the rest
// of B2B price resolution — the old pure PriceTier/WholesalePriceList
// helpers that sat here had zero callers and no persistence.

export function quotationTotalPoisha(lines: Quotation["lines"]): number {
  return lines.reduce((s, l) => s + l.unitPricePoisha * l.quantity, 0);
}

const QUOTATION_TRANSITIONS: Record<QuotationStatus, readonly QuotationStatus[]> = {
  DRAFT: ["SENT", "EXPIRED"],
  SENT: ["ACCEPTED", "REJECTED", "EXPIRED"],
  ACCEPTED: ["CONVERTED"],
  REJECTED: [],
  EXPIRED: [],
  CONVERTED: [],
};

export function quotationTransition(from: QuotationStatus, to: QuotationStatus): boolean {
  return QUOTATION_TRANSITIONS[from].includes(to);
}

/**
 * W5/W8 (audit Medium #16): an ACCEPTED-but-not-converted quotation
 * expires 7 days AFTER its validUntil (validUntil-anchored because
 * there is no acceptedAt column; updatedAt moves on every write).
 * The grace window is for fixing whatever refused conversion before
 * the quoted prices go stale. No validUntil → updatedAt + 7 days.
 * The expiry DATE itself is still convertible; the day after is not.
 *
 * This is the ONE shared helper: src/orders/convert.ts enforces it
 * inside convertQuotation (so admin-convert and portal accept obey
 * the same rule — W5 only checked the portal path). portal.ts still
 * carries its own copy (B2B_ACCEPTED_GRACE_DAYS /
 * b2bAcceptedExpiresAt, identical arithmetic); it should import
 * these on its next edit and delete the duplicate.
 */
export const B2B_ACCEPTED_GRACE_DAYS = 7;

const DAY_MS = 86_400_000;

function addDaysIso(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00.000Z`) + days * DAY_MS)
    .toISOString().slice(0, 10);
}

/** Date-only ISO expiry for an ACCEPTED quotation (validUntil + grace). */
export function b2bAcceptedExpiresAt(validUntil: string, updatedAtIso: string): string {
  const base = validUntil || updatedAtIso.slice(0, 10);
  return addDaysIso(base, B2B_ACCEPTED_GRACE_DAYS);
}

/** True when an ACCEPTED quotation is past its grace expiry today. */
export function b2bAcceptedExpired(
  validUntil: string,
  updatedAtIso: string,
  todayIso: string,
): boolean {
  return todayIso > b2bAcceptedExpiresAt(validUntil, updatedAtIso);
}

/** A quotation past validUntil (and not yet accepted/converted) reads as EXPIRED. */
export function effectiveQuotationStatus(q: Quotation, todayIso: string): QuotationStatus {
  if ((q.status === "DRAFT" || q.status === "SENT") && q.validUntil < todayIso) return "EXPIRED";
  return q.status;
}

/**
 * Credit check for a new B2B order on account. Blocked when: customer not
 * APPROVED, any invoice overdue, or the order would exceed the credit limit.
 * availablePoisha is never negative in the report.
 *
 * W4 (2026-12-11): the overdue branch is real now — conversion stamps
 * Order.b2bDueDate (order date + paymentTermsDays) and
 * B2bCustomer.oldestDueDate is maintained order-derived
 * (src/b2b/balances.ts), so `oldestDueDate < today` genuinely means an
 * unpaid invoice is past its terms. Due TODAY is not overdue (strict
 * <); zero outstanding is never overdue, whatever a stale stored date
 * says. Overdue blocks new credit entirely until cleared (the design
 * since wave 7) — partial payment that leaves the oldest invoice
 * unpaid therefore keeps the block.
 */
export function checkCredit(customer: B2bCustomer, orderTotalPoisha: number, todayIso: string): CreditCheck {
  const reasons: string[] = [];
  const overdue = Boolean(customer.oldestDueDate && customer.oldestDueDate < todayIso && customer.outstandingPoisha > 0);
  if (customer.approvalStatus !== "APPROVED") reasons.push(`Customer is ${customer.approvalStatus}, not APPROVED.`);
  if (overdue) reasons.push("Customer has overdue dues; new credit orders are blocked until cleared.");
  const availablePoisha = Math.max(0, customer.creditLimitPoisha - customer.outstandingPoisha);
  if (orderTotalPoisha > availablePoisha) {
    reasons.push(`Order total ${formatBdt(orderTotalPoisha)} exceeds available credit ${formatBdt(availablePoisha)}.`);
  }
  return { allowed: reasons.length === 0, availablePoisha, overdue, reasons };
}

/**
 * Allocate a due payment across a customer's B2B orders, OLDEST DUE
 * FIRST (W2, 2026-12-11 — replaces the dead applyDuePayment()).
 *
 * Pure: the caller (src/b2b/balances.ts recordB2bDuePayment) supplies
 * the orders already sorted oldest-first with each order's remaining
 * due computed order-derived (total − payments + money-moved refunds,
 * the credit-enforcement formula), and persists one real Payment row
 * per allocation. Overpayment beyond the total outstanding is
 * REJECTED, never capped/clamped — the house rule (the old
 * applyDuePayment and src/advanced-orders/record-payment.ts both
 * reject): silently swallowing the excess would hide a cash
 * discrepancy and invent a customer credit balance this system has
 * no ledger for.
 */
export interface DueAllocationInput {
  orderId: string;
  /** Remaining due on this order, integer poisha (> 0 to receive). */
  remainingPoisha: number;
}

export interface DueAllocation {
  orderId: string;
  amountPoisha: number;
  /** This order's remaining due after the allocation. */
  remainingAfterPoisha: number;
}

export type AllocateDuePaymentResult =
  | {
      ok: true;
      allocations: DueAllocation[];
      outstandingBeforePoisha: number;
      outstandingAfterPoisha: number;
    }
  | {
      ok: false;
      code: "INVALID_AMOUNT" | "NOTHING_DUE" | "OVERPAYMENT";
      message: string;
      outstandingPoisha: number;
    };

export function allocateDuePayment(
  ordersOldestFirst: readonly DueAllocationInput[],
  amountPoisha: number,
): AllocateDuePaymentResult {
  const outstandingPoisha = ordersOldestFirst.reduce(
    (sum, o) => sum + Math.max(0, o.remainingPoisha),
    0,
  );
  if (!Number.isInteger(amountPoisha) || amountPoisha <= 0) {
    return {
      ok: false,
      code: "INVALID_AMOUNT",
      message: "পেমেন্টের অঙ্ক ধনাত্মক পূর্ণ পয়সা হতে হবে। / Payment must be a positive integer poisha.",
      outstandingPoisha,
    };
  }
  if (outstandingPoisha === 0) {
    return {
      ok: false,
      code: "NOTHING_DUE",
      message: "এই B2B অ্যাকাউন্টে কোনো বকেয়া নেই — পেমেন্ট রেকর্ড করার কিছু নেই। / This B2B account has no outstanding due — nothing to record.",
      outstandingPoisha,
    };
  }
  if (amountPoisha > outstandingPoisha) {
    return {
      ok: false,
      code: "OVERPAYMENT",
      message: `পেমেন্টের অঙ্ক (${formatBdt(amountPoisha)}) মোট বকেয়ার (${formatBdt(outstandingPoisha)}) বেশি — বেশি টাকা নেওয়া হলে অঙ্কটি ঠিক করে আবার দিন, সিস্টেম নিজে থেকে কমিয়ে নেবে না। / Payment of ${formatBdt(amountPoisha)} exceeds the total outstanding due of ${formatBdt(outstandingPoisha)} — correct the amount; the system will not silently cap it.`,
      outstandingPoisha,
    };
  }
  const allocations: DueAllocation[] = [];
  let left = amountPoisha;
  for (const order of ordersOldestFirst) {
    if (left === 0) break;
    const remaining = Math.max(0, order.remainingPoisha);
    if (remaining === 0) continue;
    const applied = Math.min(left, remaining);
    allocations.push({
      orderId: order.orderId,
      amountPoisha: applied,
      remainingAfterPoisha: remaining - applied,
    });
    left -= applied;
  }
  return {
    ok: true,
    allocations,
    outstandingBeforePoisha: outstandingPoisha,
    outstandingAfterPoisha: outstandingPoisha - amountPoisha,
  };
}

const APPROVAL_TRANSITIONS: Record<B2bCustomer["approvalStatus"], readonly B2bCustomer["approvalStatus"][]> = {
  PENDING: ["APPROVED", "REJECTED"],
  APPROVED: ["SUSPENDED"],
  REJECTED: ["PENDING"], // re-application
  SUSPENDED: ["APPROVED", "REJECTED"],
};

export function approvalTransition(
  from: B2bCustomer["approvalStatus"], to: B2bCustomer["approvalStatus"],
): boolean {
  return APPROVAL_TRANSITIONS[from].includes(to);
}
