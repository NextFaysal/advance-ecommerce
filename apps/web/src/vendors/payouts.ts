/**
 * Vendor payout requests — pure logic (schema wave 2). Mirrors the
 * reseller payout module (src/reseller/payouts.ts) deliberately: the
 * same balance model, the same state machine, the same honesty.
 * Integer poisha only.
 *
 * Balance model (COMPUTED, no hold-ledger entries; Phase 1
 * single-counting model in money-core.summarizeVendorMoney):
 *   available = matured payable earnings − debt clawbacks
 *               − Σ (PENDING + APPROVED) requests − unsettled PAID
 * A PENDING or APPROVED request HOLDS its amount; PAID requests are
 * settled (subtracted only when not already represented by PAID
 * commission lines); a REJECTED request frees its amount. Available
 * may be NEGATIVE: paid commission later clawed back is vendor debt
 * carried against future earnings, never silently forgiven.
 *
 * PAID is a RECORD, not a transfer: it means a staff member recorded
 * that they paid the vendor externally (bKash/Nagad/bank). No money
 * moves through this module automatically.
 */
import { z } from "zod";
import { kycGateSatisfied } from "./lifecycle";
import {
  DEFAULT_MARKETPLACE_CONFIG, normalizeMarketplaceConfig,
  type MarketplaceConfigInput, type MarketplaceProgrammeConfig,
} from "./policy";

export type VendorPayoutMethod = "BKASH" | "NAGAD" | "BANK";
export type VendorPayoutStatus = "PENDING" | "APPROVED" | "PAID" | "REJECTED";
export type VendorPayoutDecision = "APPROVED" | "PAID" | "REJECTED";

export interface VendorPayoutRequest {
  id: string;
  vendorId: string;
  amountPoisha: number;
  method: VendorPayoutMethod;
  accountNote: string;
  status: VendorPayoutStatus;
  decidedById?: string;
  decidedAt?: string;
  paidAt?: string;
  note?: string;
  createdAt: string;
}

/** Minimum payout request, poisha — same ৳500 floor as resellers. */
export const VENDOR_MIN_PAYOUT_POISHA = 50_000;

export interface VendorPayoutBalances {
  /** Outstanding net payable from the commission read model. */
  netPayablePoisha: number;
  /** Σ PAID payout requests — money staff recorded as paid out externally. */
  paidOutPoisha: number;
  /** Σ PENDING + APPROVED payout requests — committed, not yet paid. */
  heldPoisha: number;
  /** Signed available balance. Negative = vendor debt (clawback of
   *  already-paid commission); new requests are blocked until future
   *  earnings cover it. */
  availablePoisha: number;
  /** max(0, availablePoisha) — what a new request may draw on. */
  withdrawablePoisha: number;
  /** max(0, -availablePoisha). */
  debtPoisha: number;
}

export function computeVendorPayoutBalances(
  netPayablePoisha: number,
  requests: readonly Pick<VendorPayoutRequest, "status" | "amountPoisha">[],
): VendorPayoutBalances {
  let paidOutPoisha = 0;
  let heldPoisha = 0;
  for (const r of requests) {
    if (r.status === "PAID") paidOutPoisha += r.amountPoisha;
    else if (r.status === "PENDING" || r.status === "APPROVED") heldPoisha += r.amountPoisha;
  }
  const availablePoisha = netPayablePoisha - paidOutPoisha - heldPoisha;
  return {
    netPayablePoisha,
    paidOutPoisha,
    heldPoisha,
    availablePoisha,
    withdrawablePoisha: Math.max(0, availablePoisha),
    debtPoisha: Math.max(0, -availablePoisha),
  };
}

export interface VendorPayoutValidationOptions {
  /** Programme config (min payout + KYC gate). Defaults preserve the
   *  legacy ৳500 minimum and no KYC gate. */
  config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null;
  /** Vendor's current KYC status (row column or kyc-store record). */
  kycStatus?: string | null;
  vendorStatus?: string;
}

export type VendorPayoutValidation =
  | { ok: true }
  | { ok: false; error: string; code: "INVALID_AMOUNT" | "BELOW_MINIMUM" | "EXCEEDS_AVAILABLE" | "KYC_REQUIRED" | "VENDOR_NOT_ACTIVE" | "IN_DEBT" };

/** Validate a new payout request against balances + programme policy. */
export function validateVendorPayoutAmount(
  amountPoisha: number,
  balances: VendorPayoutBalances,
  options: VendorPayoutValidationOptions = {},
): VendorPayoutValidation {
  // No config supplied = legacy behaviour (no KYC gate, ৳500 floor);
  // programme defaults (KYC required) apply only when the caller
  // passes the resolved config — routes must pass it.
  const config = options.config
    ? normalizeMarketplaceConfig(options.config)
    : { ...DEFAULT_MARKETPLACE_CONFIG, requireKycForPayout: false };
  if (options.vendorStatus !== undefined && options.vendorStatus !== "ACTIVE") {
    return {
      ok: false, code: "VENDOR_NOT_ACTIVE",
      error: `Vendor status is ${options.vendorStatus}: payout requests are blocked until the vendor is ACTIVE.`,
    };
  }
  const kyc = kycGateSatisfied("PAYOUT", options.kycStatus, config);
  if (!kyc.ok) return { ok: false, code: "KYC_REQUIRED", error: kyc.error ?? "KYC verification required." };
  if (!Number.isInteger(amountPoisha) || amountPoisha <= 0) {
    return { ok: false, code: "INVALID_AMOUNT", error: "Payout amount must be a positive integer (poisha)." };
  }
  if (balances.availablePoisha < 0) {
    return {
      ok: false, code: "IN_DEBT",
      error: `Vendor has an outstanding clawback debt of ${-balances.availablePoisha} poisha; payout requests resume once future earnings cover it.`,
    };
  }
  const minPoisha = options.config ? config.minPayoutPoisha : VENDOR_MIN_PAYOUT_POISHA;
  if (amountPoisha < minPoisha) {
    return {
      ok: false, code: "BELOW_MINIMUM",
      error: `Minimum payout request is ${minPoisha} poisha.`,
    };
  }
  if (amountPoisha > balances.availablePoisha) {
    return {
      ok: false, code: "EXCEEDS_AVAILABLE",
      error: `Requested ${amountPoisha} poisha exceeds the available balance of ${balances.availablePoisha} poisha.`,
    };
  }
  return { ok: true };
}

/**
 * Decision state machine: PENDING -> APPROVED, PENDING|APPROVED ->
 * REJECTED (frees the hold), APPROVED -> PAID (records an external
 * payment made by staff). PAID and REJECTED are terminal.
 */
export function decideVendorPayout(
  current: VendorPayoutStatus,
  action: VendorPayoutDecision,
): { ok: true; status: VendorPayoutStatus } | { ok: false; error: string } {
  if (current === "PAID" || current === "REJECTED") {
    return { ok: false, error: `Payout request is already ${current} — it cannot be decided again.` };
  }
  if (action === "PAID" && current !== "APPROVED") {
    return { ok: false, error: "Payout must be APPROVED before it can be marked PAID." };
  }
  return { ok: true, status: action };
}

/** Portal payout form payload. Method accepts bkash/nagad/bank in any case. */
export const vendorPayoutRequestInputSchema = z.object({
  amountPoisha: z.number().int().positive("Amount 0 er beshi hote hobe"),
  method: z
    .string()
    .transform((v) => v.trim().toUpperCase())
    .pipe(z.enum(["BKASH", "NAGAD", "BANK"])),
  /** Where to pay, in the vendor's own words (e.g. "bKash personal 01XXX…"). */
  accountNote: z.string().trim().min(4, "কোন অ্যাকাউন্টে পাঠাতে হবে লিখুন").max(200),
});

export type VendorPayoutRequestInput = z.infer<typeof vendorPayoutRequestInputSchema>;
