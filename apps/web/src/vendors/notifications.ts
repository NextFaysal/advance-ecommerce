/**
 * Vendor notifications — Phase 3 (pulled forward from Phase 7).
 *
 * Typed producers over the programme-notice engine
 * (src/jobs/programme-notice.ts): bilingual SMS + email, merchant
 * channel toggles, dedupe keys per logical event, honest outcomes,
 * never throws into the operation that triggered the notice.
 *
 * Wired call sites (domain, this phase):
 *  - payout decision + paid: payout-store decideVendorPayoutRequestDb
 *    after its transaction commits (APPROVED/REJECTED ⇒ decision
 *    notice, PAID ⇒ paid notice);
 *  - KYC decision: kyc-store setVendorKyc when the persisted status
 *    is a staff target (VERIFIED / REJECTED / DOCUMENTS_REQUESTED) —
 *    vendor submissions (PENDING) never notify the vendor about
 *    their own submission.
 *
 * Pending call sites (coordinator — surfaces this phase does not own):
 *  - new sub-order: orders/repository.ts vendorSubOrder.create inside
 *    order creation (checkout-owned) ⇒ notifyVendorNewSubOrder;
 *  - product decision: app/api/v1/admin/vendors/publish.ts
 *    decideVendorProduct success path (admin-owned) ⇒
 *    notifyVendorProductDecision with the product name + reason.
 */
import {
  enqueueProgrammeNotice,
  type ProgrammeNoticeResult,
} from "../jobs/programme-notice";

export type { ProgrammeNoticeResult };

/** A new sub-order landed for this vendor (dedupe: one per sub-order). */
export async function notifyVendorNewSubOrder(input: {
  vendorId: string;
  subOrderId: string;
  subOrderNo: string;
  amountPoisha: number;
  orderId?: string;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "vendor_new_sub_order",
    recipientType: "vendor",
    recipientId: input.vendorId,
    dedupeKey: `suborder:${input.subOrderId}`,
    orderId: input.orderId,
    vars: { subOrderNo: input.subOrderNo, amountPoisha: input.amountPoisha },
  });
}

/** Staff decided on a vendor product listing. `decision` is the
 *  VendorProductApproval value (APPROVED / REJECTED /
 *  CHANGES_REQUESTED); `decidedAtIso` makes a later re-decision a
 *  new notice while retries of the same decision dedupe. */
export async function notifyVendorProductDecision(input: {
  vendorId: string;
  vendorProductId: string;
  productName: string;
  decision: string;
  reason?: string | null;
  decidedAtIso: string;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "vendor_product_decision",
    recipientType: "vendor",
    recipientId: input.vendorId,
    dedupeKey: `product:${input.vendorProductId}:${input.decision}:${input.decidedAtIso}`,
    vars: {
      productName: input.productName,
      decision: input.decision,
      reason: (input.reason ?? "").slice(0, 300),
    },
  });
}

/** Staff KYC decision (VERIFIED / REJECTED / DOCUMENTS_REQUESTED). */
export async function notifyVendorKycDecision(input: {
  vendorId: string;
  decision: string;
  reason?: string | null;
  decidedAtIso: string;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "vendor_kyc_decision",
    recipientType: "vendor",
    recipientId: input.vendorId,
    dedupeKey: `kyc:${input.vendorId}:${input.decision}:${input.decidedAtIso}`,
    vars: { decision: input.decision, reason: (input.reason ?? "").slice(0, 300) },
  });
}

/** Payout request approved/rejected (dedupe: one per request+decision). */
export async function notifyVendorPayoutDecision(input: {
  vendorId: string;
  payoutRequestId: string;
  amountPoisha: number;
  decision: string;
  reason?: string | null;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "vendor_payout_decision",
    recipientType: "vendor",
    recipientId: input.vendorId,
    dedupeKey: `payout:${input.payoutRequestId}:${input.decision}`,
    vars: {
      amountPoisha: input.amountPoisha,
      decision: input.decision,
      reason: (input.reason ?? "").slice(0, 300),
    },
  });
}

/** Payout actually paid (dedupe: one per request). */
export async function notifyVendorPayoutPaid(input: {
  vendorId: string;
  payoutRequestId: string;
  amountPoisha: number;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "vendor_payout_paid",
    recipientType: "vendor",
    recipientId: input.vendorId,
    dedupeKey: `payout:${input.payoutRequestId}:PAID`,
    vars: { amountPoisha: input.amountPoisha },
  });
}

/* ------------------------------------------------------------------ */
/* Phase 6 (Phase 5 gap): parcel shipped / cancel-request lifecycle    */
/* ------------------------------------------------------------------ */

/** A vendor parcel shipped — notice goes to the CUSTOMER (dedupe:
 *  one per sub-order; ship replays converge on the same notice). */
export async function notifyCustomerVendorParcelShipped(input: {
  customerId: string;
  subOrderId: string;
  subOrderNo: string;
  orderId?: string;
  orderNo?: string;
  provider?: string | null;
  trackingId?: string | null;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "vendor_parcel_shipped",
    recipientType: "customer",
    recipientId: input.customerId,
    dedupeKey: `suborder:${input.subOrderId}:shipped`,
    orderId: input.orderId,
    vars: {
      subOrderNo: input.subOrderNo,
      orderNo: input.orderNo ?? "",
      provider: input.provider ?? "",
      trackingId: input.trackingId ?? "",
    },
  });
}

/** Staff decided a vendor cancel request (APPROVED / REJECTED).
 *  `decidedAtIso` makes a re-request + re-decision a new notice. */
export async function notifyVendorCancelDecision(input: {
  vendorId: string;
  subOrderId: string;
  subOrderNo: string;
  decision: "APPROVED" | "REJECTED";
  reason?: string | null;
  orderId?: string;
  decidedAtIso: string;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "vendor_cancel_decision",
    recipientType: "vendor",
    recipientId: input.vendorId,
    dedupeKey: `suborder:${input.subOrderId}:cancel-decision:${input.decision}:${input.decidedAtIso}`,
    orderId: input.orderId,
    vars: {
      subOrderNo: input.subOrderNo,
      decision: input.decision,
      reason: (input.reason ?? "").slice(0, 300),
    },
  });
}

/**
 * Staff alert: a vendor requested parcel cancellation and a decision
 * is needed. Recipient is the store support contact ("admin"
 * recipient — SMS only when a support phone is configured, email
 * otherwise; both missing ⇒ honest not_queued, never faked).
 * `requestedAtIso` makes a re-request after withdraw/reject alert
 * again while the transition guard prevents duplicate applies.
 */
export async function notifyAdminVendorCancelRequest(input: {
  subOrderId: string;
  subOrderNo: string;
  vendorName?: string | null;
  reason?: string | null;
  orderId?: string;
  orderNo?: string;
  requestedAtIso: string;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "admin_cancel_request_alert",
    recipientType: "admin",
    recipientId: "store",
    dedupeKey: `suborder:${input.subOrderId}:cancel-request:${input.requestedAtIso}`,
    orderId: input.orderId,
    vars: {
      subOrderNo: input.subOrderNo,
      vendorName: input.vendorName ?? "",
      orderNo: input.orderNo ?? "",
      reason: (input.reason ?? "").slice(0, 300),
    },
  });
}
