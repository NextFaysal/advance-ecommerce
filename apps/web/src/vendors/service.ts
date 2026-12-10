// Vendor commission, payout and product-approval logic — Agent 16,
// rewired onto the Phase 1 money core (money-core.ts). Exports and
// signatures preserved for existing callers (delivered hook, admin
// pages/routes). New code should use computeSubOrderCommission /
// summarizeVendorMoney directly.
import { assertVendorEnabled } from "./flags";
import { commissionOnBase, summarizeVendorMoney } from "./money-core";
import { PRODUCT_APPROVAL_TRANSITIONS, isSellableProduct } from "./lifecycle";
import type {
  CommissionLine, Vendor, VendorPayoutSummary, VendorProduct, VendorProductApproval,
} from "./types";

/**
 * Legacy single-amount commission (gross = base, vendor rate).
 * Status is left absent (= PAYABLE under the legacy model) because
 * this entry point has no delivery/config context; the sub-order
 * hook path uses computeSubOrderCommission, which stamps
 * PENDING + payableAt under the programme credit basis.
 */
export function computeCommission(orderId: string, vendor: Vendor, grossPoisha: number): CommissionLine {
  assertVendorEnabled();
  if (!Number.isInteger(grossPoisha) || grossPoisha < 0) {
    throw new Error("Gross amount must be a non-negative integer poisha.");
  }
  const commissionPoisha = commissionOnBase(grossPoisha, vendor.commissionBps);
  return {
    orderId,
    vendorId: vendor.id,
    grossPoisha,
    basePoisha: grossPoisha,
    commissionBps: vendor.commissionBps,
    commissionPoisha,
    vendorEarningPoisha: grossPoisha - commissionPoisha,
  };
}

/**
 * Payout summary. `refundsPoisha` is the legacy aggregate (treated as
 * debt-mode clawbacks — the old reversal hook's chargebacks).
 * Prefer summarizeVendorMoney with refund ROWS so adjustment-mode
 * clawbacks are not double-counted. VOID lines no longer inflate
 * gross/commission/orderCount; PENDING lines are reported separately
 * and do not count as payable.
 */
export function summarizePayout(
  vendorId: string,
  lines: readonly CommissionLine[],
  refundsPoisha: number,
): VendorPayoutSummary {
  assertVendorEnabled();
  return summarizeVendorMoney({
    vendorId,
    lines,
    refunds: refundsPoisha > 0 ? [{ amountPoisha: refundsPoisha, commissionLineId: null }] : [],
  });
}

export function productApprovalTransition(from: VendorProductApproval, to: VendorProductApproval): boolean {
  return PRODUCT_APPROVAL_TRANSITIONS[from].includes(to);
}

/** Only APPROVED products of ACTIVE vendors may be sold on the storefront. */
export function isSellable(vendor: Vendor, product: VendorProduct): boolean {
  return isSellableProduct(vendor, product);
}
