/**
 * Vendor lifecycle domain — Phase 1. Pure transition/validation
 * helpers for vendor status (incl. suspend session revocation),
 * vendor product approval + publish readiness, and KYC gates.
 * Persistence (db-store) and routes/admin UI apply the results;
 * catalog publish integration consumes validatePublishReady later.
 */
import type { Vendor, VendorProduct, VendorProductApproval, VendorStatus } from "./types";
import type { VendorKycStatus } from "./kyc";
import {
  normalizeMarketplaceConfig,
  type MarketplaceConfigInput, type MarketplaceProgrammeConfig,
} from "./policy";

/* ------------------------------------------------------------------ */
/* Vendor status                                                       */
/* ------------------------------------------------------------------ */

/**
 * Allowed vendor status transitions. REJECTED is terminal for the
 * record (a fresh application creates a new vendor — VendorApplication
 * flow); SUSPENDED can only return to ACTIVE (reactivation) — never
 * silently back to PENDING, which would reopen onboarding gates.
 */
export const VENDOR_STATUS_TRANSITIONS: Record<VendorStatus, readonly VendorStatus[]> = {
  PENDING: ["ACTIVE", "REJECTED", "SUSPENDED"],
  ACTIVE: ["SUSPENDED", "REJECTED"],
  SUSPENDED: ["ACTIVE", "REJECTED"],
  REJECTED: [],
};

export function vendorStatusTransitionAllowed(from: VendorStatus, to: VendorStatus): boolean {
  return VENDOR_STATUS_TRANSITIONS[from].includes(to);
}

export interface VendorStatusChange {
  ok: boolean;
  error?: string;
  /** Fields to persist on the Vendor row. */
  update?: {
    status: VendorStatus;
    suspendedAt: string | null;
    /** Present when sessions must be revoked: persist as the new
     *  sessionVersion. Bumped on SUSPEND and REJECT; deliberately NOT
     *  reset on reactivate, so tokens issued before suspension stay
     *  dead after reactivation (portal-auth checks the version). */
    sessionVersion?: number;
  };
  /** True when all outstanding portal sessions die with this change. */
  revokeSessions: boolean;
  audit?: {
    action: "vendor.status.change";
    vendorId: string;
    from: VendorStatus;
    to: VendorStatus;
    actorId: string;
    reason: string | null;
    at: string;
    revokeSessions: boolean;
  };
}

export function planVendorStatusChange(input: {
  vendor: Pick<Vendor, "id" | "status" | "sessionVersion" | "kycStatus">;
  to: VendorStatus;
  actorId: string;
  reason?: string;
  /** Current KYC state when it lives outside the Vendor row
   *  (kyc-store); falls back to vendor.kycStatus. */
  kycStatus?: VendorKycStatus | string | null;
  config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null;
  nowIso?: string;
}): VendorStatusChange {
  const { vendor, to } = input;
  const nowIso = input.nowIso ?? new Date().toISOString();
  if (vendor.status === to) {
    return { ok: false, error: `Vendor is already ${to}.`, revokeSessions: false };
  }
  if (!vendorStatusTransitionAllowed(vendor.status, to)) {
    return {
      ok: false,
      error: `Vendor status cannot move ${vendor.status} -> ${to}.`,
      revokeSessions: false,
    };
  }
  const config = normalizeMarketplaceConfig(input.config);
  if (to === "ACTIVE" && vendor.status === "PENDING" && config.requireKycForActivation) {
    const kyc = input.kycStatus ?? vendor.kycStatus ?? null;
    if (kyc !== "VERIFIED") {
      return {
        ok: false,
        error: "KYC must be VERIFIED before this vendor can be activated.",
        revokeSessions: false,
      };
    }
  }
  const revokeSessions = to === "SUSPENDED" || to === "REJECTED";
  return {
    ok: true,
    revokeSessions,
    update: {
      status: to,
      suspendedAt: to === "SUSPENDED" ? nowIso : null,
      ...(revokeSessions
        ? { sessionVersion: (vendor.sessionVersion ?? 0) + 1 }
        : {}),
    },
    audit: {
      action: "vendor.status.change",
      vendorId: vendor.id, from: vendor.status, to,
      actorId: input.actorId, reason: input.reason?.trim() || null,
      at: nowIso, revokeSessions,
    },
  };
}

/* ------------------------------------------------------------------ */
/* KYC gates                                                           */
/* ------------------------------------------------------------------ */

export type KycGateAction = "PAYOUT" | "SELLING" | "ACTIVATION";

export function kycGateSatisfied(
  action: KycGateAction,
  kycStatus: VendorKycStatus | string | null | undefined,
  config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null,
): { ok: boolean; required: boolean; error?: string } {
  const cfg = normalizeMarketplaceConfig(config);
  const required = action === "PAYOUT" ? cfg.requireKycForPayout
    : action === "SELLING" ? cfg.requireKycForSelling
      : cfg.requireKycForActivation;
  if (!required) return { ok: true, required: false };
  if (kycStatus === "VERIFIED") return { ok: true, required: true };
  return {
    ok: false, required: true,
    error: `KYC verification is required before ${action.toLowerCase()} (current: ${kycStatus ?? "NOT_SUBMITTED"}).`,
  };
}

/* ------------------------------------------------------------------ */
/* Vendor product approval + publish readiness                         */
/* ------------------------------------------------------------------ */

export const PRODUCT_APPROVAL_TRANSITIONS: Record<VendorProductApproval, readonly VendorProductApproval[]> = {
  PENDING_REVIEW: ["APPROVED", "REJECTED", "CHANGES_REQUESTED"],
  CHANGES_REQUESTED: ["PENDING_REVIEW"], // vendor edits and resubmits
  APPROVED: ["PENDING_REVIEW", "CHANGES_REQUESTED"], // edit/unpublish sends back
  REJECTED: ["PENDING_REVIEW"], // resubmission after fixing the reason
};

export interface ProductApprovalDecision {
  ok: boolean;
  error?: string;
  update?: { approval: VendorProductApproval; rejectionReason: string | null };
  audit?: {
    action: "vendor.product.approval";
    vendorId: string;
    vendorProductId: string;
    from: VendorProductApproval;
    to: VendorProductApproval;
    actorId: string;
    reason: string | null;
    at: string;
  };
}

/**
 * Staff approval decision. REJECTED / CHANGES_REQUESTED require a
 * reason the vendor can act on; APPROVED is blocked unless the
 * listing is publish-ready (validatePublishReady) and, when config
 * requires it, the vendor's KYC is VERIFIED and the vendor ACTIVE.
 */
export function decideProductApproval(input: {
  vendor: Pick<Vendor, "id" | "status" | "kycStatus">;
  product: VendorProduct;
  to: VendorProductApproval;
  actorId: string;
  reason?: string;
  kycStatus?: VendorKycStatus | string | null;
  config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null;
  nowIso?: string;
}): ProductApprovalDecision {
  const { product, to } = input;
  const reason = input.reason?.trim() || null;
  if (!PRODUCT_APPROVAL_TRANSITIONS[product.approval].includes(to)) {
    return { ok: false, error: `Product approval cannot move ${product.approval} -> ${to}.` };
  }
  if ((to === "REJECTED" || to === "CHANGES_REQUESTED") && !reason) {
    return { ok: false, error: `A reason is required to move a product to ${to}.` };
  }
  if (to === "APPROVED") {
    if (input.vendor.status !== "ACTIVE") {
      return { ok: false, error: `Vendor is ${input.vendor.status} — products can only be approved for ACTIVE vendors.` };
    }
    const gate = kycGateSatisfied("SELLING", input.kycStatus ?? input.vendor.kycStatus, input.config);
    if (!gate.ok) return { ok: false, error: gate.error };
    const ready = validatePublishReady(product);
    if (!ready.ok) {
      return { ok: false, error: `Product is not publish-ready: ${ready.issues.join("; ")}` };
    }
  }
  return {
    ok: true,
    update: {
      approval: to,
      rejectionReason: to === "REJECTED" || to === "CHANGES_REQUESTED" ? reason : null,
    },
    audit: {
      action: "vendor.product.approval",
      vendorId: product.vendorId, vendorProductId: product.id,
      from: product.approval, to, actorId: input.actorId, reason,
      at: input.nowIso ?? new Date().toISOString(),
    },
  };
}

export interface PublishReadyResult {
  ok: boolean;
  /** Human-readable blockers; empty when ok. */
  issues: string[];
  /** Non-blocking gaps (rich fields absent on legacy listings). */
  warnings: string[];
}

/**
 * Publish-ready validation for catalog integration: hard blockers are
 * the fields every sellable listing needs today (name, SKU, positive
 * price, sane compare-at/commission when present). Rich Phase 1
 * fields (image, description, category, stock) are warnings until
 * the catalog publish wave makes them mandatory — legacy free-standing
 * listings must not become un-approvable overnight.
 */
export function validatePublishReady(product: VendorProduct): PublishReadyResult {
  const issues: string[] = [];
  const warnings: string[] = [];
  if (!product.productName?.trim()) issues.push("product name is required");
  if (!product.sku?.trim()) issues.push("SKU is required");
  if (!Number.isInteger(product.pricePoisha) || product.pricePoisha <= 0) {
    issues.push("price must be a positive integer poisha");
  }
  if (product.compareAtPoisha !== null && product.compareAtPoisha !== undefined
    && product.compareAtPoisha < product.pricePoisha) {
    issues.push("compare-at price must not be below the selling price");
  }
  if (product.commissionBps !== null && product.commissionBps !== undefined
    && (!Number.isInteger(product.commissionBps)
      || product.commissionBps < 0 || product.commissionBps > 10_000)) {
    issues.push("listing commission bps must be between 0 and 10000");
  }
  if (product.stock !== null && product.stock !== undefined && product.stock < 0) {
    issues.push("stock quantity must not be negative");
  }
  if (!product.imageUrls?.length) warnings.push("no product image");
  if (!product.descriptionBn && !product.descriptionEn) warnings.push("no description");
  if (!product.categoryId) warnings.push("no category");
  if (!product.productId && !product.variantId) warnings.push("not linked to a catalog product/variant");
  return { ok: issues.length === 0, issues, warnings };
}

/** Only APPROVED, publish-ready products of ACTIVE vendors sell. */
export function isSellableProduct(
  vendor: Pick<Vendor, "id" | "status">,
  product: VendorProduct,
): boolean {
  return vendor.status === "ACTIVE"
    && product.approval === "APPROVED"
    && product.vendorId === vendor.id
    && validatePublishReady(product).ok;
}
