// Multi-vendor types — Agent 16, Step 48 (A12); Phase 1 money core
// extensions are all OPTIONAL fields so existing constructors/callers
// keep compiling and legacy rows (pre-sub-order schema) stay valid.
// Money integer poisha; commission rates in basis points (10000 bps = 100%).
export type VendorStatus = "PENDING" | "ACTIVE" | "SUSPENDED" | "REJECTED";

export interface Vendor {
  id: string;
  shopName: string;
  ownerName: string;
  /** Normalized +8801XXXXXXXXX; display masked unless customers.view_full_phone. */
  phone: string;
  status: VendorStatus;
  /** Default commission for this vendor, basis points. */
  commissionBps: number;
  createdAt: string;
  /* Phase 1 profile/KYC/session fields (schema contract; absent on
   * legacy rows and until the migration lands). */
  slug?: string | null;
  logoUrl?: string | null;
  descriptionBn?: string | null;
  descriptionEn?: string | null;
  addressLine?: string | null;
  district?: string | null;
  division?: string | null;
  /** KYC workflow state (see kyc.ts VendorKycStatus values). */
  kycStatus?: string | null;
  kycVerifiedAt?: string | null;
  suspendedAt?: string | null;
  /** Bumped on suspend/revoke; portal tokens carry the version at
   *  issuance and die when it moves (reactivation never revives them). */
  sessionVersion?: number;
  payoutMethod?: string | null;
  payoutAccountNote?: string | null;
}

export type VendorProductApproval = "PENDING_REVIEW" | "APPROVED" | "REJECTED" | "CHANGES_REQUESTED";

export interface VendorProduct {
  id: string;
  vendorId: string;
  productName: string;
  sku: string;
  pricePoisha: number;
  approval: VendorProductApproval;
  rejectionReason?: string;
  /** Catalog links (VendorProduct.productId / variantId columns):
   *  set when the listing is tied to a core Product / ProductVariant.
   *  The delivered-order commission hook matches order items through
   *  variantId. Absent for free-standing listings. */
  productId?: string;
  variantId?: string;
  /* Phase 1 rich listing fields (optional; publish-readiness in
   * lifecycle.ts reads them when present). */
  slug?: string | null;
  descriptionBn?: string | null;
  descriptionEn?: string | null;
  stock?: number;
  imageUrls?: string[];
  categoryId?: string | null;
  /** Vendor-chosen brand name, from VendorProduct.attributes.brandName
   *  (no column). Undefined = never set (publish leaves the catalog
   *  product's brand alone); null = explicitly no brand (publish
   *  clears it); string = find-or-create that catalog Brand. */
  brandName?: string | null;
  compareAtPoisha?: number | null;
  weightGrams?: number | null;
  submittedAt?: string | null;
  /** Per-listing commission override snapshot source, bps.
   *  Null/absent = inherit Vendor.commissionBps (Phase 4 column). */
  commissionBps?: number | null;
  publishedAt?: string | null;
  /** Set when vendor suspension pulled this listing's catalog
   *  product ACTIVE -> DRAFT; reactivation restores only stamped
   *  listings (see publish.ts). Null = no restore intent. */
  catalogSuspendedAt?: string | null;
}

/**
 * Commission line lifecycle:
 *  PENDING  credited at delivery, not yet matured (return window /
 *           COD collection outstanding) — NOT withdrawable.
 *  PAYABLE  matured — counts toward available balance.
 *  ADJUSTED payable with a signed adjustmentPoisha applied
 *           (partial clawback / override) — still withdrawable at
 *           vendorEarningPoisha + adjustmentPoisha.
 *  PAID     settled by a payout request (payoutRequestId) — excluded
 *           from outstanding; a later clawback becomes vendor DEBT.
 *  VOID     fully reversed before payment — excluded everywhere.
 *           Stored as "VOIDED" (schema spelling); ADJUSTED is stored
 *           as PAYABLE + non-zero adjustmentPoisha. db-store maps
 *           both directions — domain code only sees these values.
 * Legacy rows have no status: they were credited under the old
 * immediately-payable model, so summaries treat absent status as
 * PAYABLE (the migration must backfill them to PAYABLE, NOT leave a
 * PENDING default — see money-core header).
 */
export type VendorCommissionStatus = "PENDING" | "PAYABLE" | "PAID" | "VOID" | "ADJUSTED";

export type CommissionLine = {
  /** Row id when persisted; absent for a freshly computed line. */
  id?: string;
  orderId: string;
  vendorId: string;
  /** Exactly-once key when sub-orders exist; null/absent = legacy
   *  exactly-once per (orderId, vendorId). */
  subOrderId?: string | null;
  grossPoisha: number;
  /** Merchandise base commission was charged on (after line discount
   *  and coupon proration; shipping excluded). Absent on legacy rows
   *  where grossPoisha WAS the base. */
  basePoisha?: number;
  commissionBps: number;
  commissionPoisha: number;
  vendorEarningPoisha: number;
  status?: VendorCommissionStatus;
  /** Signed delta on top of vendorEarningPoisha (clawback negative,
   *  override/manual correction either sign). Default 0. */
  adjustmentPoisha?: number;
  /** COD cash collected for this sub-order so far, poisha. */
  codCollectedPoisha?: number;
  /** When the line matures PENDING -> PAYABLE (ISO). */
  payableAt?: string | null;
  /** When the line was settled PAID (ISO). */
  releasedAt?: string | null;
  /** Payout request that settled this line, when PAID. */
  payoutRequestId?: string | null;
  createdAt?: string;
};

/** A refund charged back to a vendor (VendorRefund row). Payout
 *  summaries subtract the SUM of these for the vendor — subject to
 *  the single-counting rules in money-core.summarizeVendorMoney
 *  (a clawback already applied as a line adjustment is not
 *  subtracted twice; a clawback on a PAID line is vendor debt). */
export interface VendorRefund {
  id: string;
  vendorId: string;
  /** The refunded order, when the chargeback is tied to one. */
  orderId: string | null;
  amountPoisha: number;
  reason: string;
  createdAt: string;
  /** Return that caused the clawback, when return-driven. */
  returnId?: string | null;
  /** Commission line clawed back, when known. */
  commissionLineId?: string | null;
  /** Deterministic idempotency key (money-core.vendorRefundSourceKey);
   *  unique in DB so a replayed return/reversal writes one row. */
  sourceKey?: string | null;
}

export type VendorPayoutSummary = {
  vendorId: string;
  orderCount: number;
  grossPoisha: number;
  commissionPoisha: number;
  /** Refunds reduce the payout; never below zero. */
  refundsPoisha: number;
  netPayablePoisha: number;
  /* Phase 1 detail (present when computed by summarizeVendorMoney /
   * the updated summarizePayout). */
  /** Merchandise base total (non-VOID lines). */
  basePoisha?: number;
  /** Σ signed line adjustments on payable lines. */
  adjustmentsPoisha?: number;
  /** Earnings credited but not yet matured (PENDING lines). */
  pendingPoisha?: number;
  /** Matured, unsettled earnings (PAYABLE/ADJUSTED net). */
  payablePoisha?: number;
  /** Σ PAID payout requests (recorded external payments). */
  paidOutPoisha?: number;
  /** Σ PENDING + APPROVED payout requests (reserved). */
  heldPoisha?: number;
  /** Signed available balance; negative means the vendor owes the
   *  platform (paid commission later clawed back). */
  availablePoisha?: number;
  /** max(0, availablePoisha) — what a new request may draw on. */
  withdrawablePoisha?: number;
  /** max(0, -availablePoisha) — clawback debt carried forward. */
  debtPoisha?: number;
};
