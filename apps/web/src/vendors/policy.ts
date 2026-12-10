/**
 * Vendor flag + programme-config policy (Phase 1 vendor money core).
 *
 * FLAG POLICY (coherent, one place):
 *  - `module.multi_vendor` is the MARKETPLACE switch. It controls the
 *    admin vendor module, vendor product approval, commission
 *    crediting/clawback, payout administration and every other money
 *    movement. Nothing vendor-money happens while it is OFF (the one
 *    exception is REVERSAL of lines credited while it was ON — see
 *    money-core clawback; turning the flag off must not strand a live
 *    credit un-reversed, matching src/orders/reversal-hooks.ts).
 *  - `module.vendor_portal` is the PORTAL switch ONLY. It exposes
 *    vendor self-service login/pages. Portal READ/onboarding surfaces
 *    (profile, KYC submission) need only the portal flag; portal
 *    MONEY/PRODUCT actions (payout request, product create/edit/
 *    resubmit) additionally require `module.multi_vendor`, because
 *    they move money / enter the marketplace catalogue. A portal with
 *    multi_vendor OFF is therefore read/onboarding-only and can never
 *    create a payable or a sellable listing.
 *
 * PROGRAMME CONFIG: resolved by src/lib/programme-config.ts
 * (getProgrammeConfig().marketplace: creditBasis COLLECTED|DELIVERED,
 * shippingMode PER_VENDOR|PER_ORDER, vendorDefaultCommissionBps,
 * kycRequiredForPayout, kycRequiredForListing). This module defines
 * the structural shape the vendor domain consumes plus a tolerant
 * normalizer — pass the whole ProgrammeConfig or its .marketplace
 * slice through normalizeMarketplaceConfig() at the route/hook seam.
 * returnWindowDays / minPayoutPoisha / requireKycForActivation have
 * no marketplace setting keys yet: domain defaults (7d / ৳500 / off)
 * apply until the config grows them; the normalizer already reads
 * them if present.
 */

/** When a delivered sub-order's commission becomes payable. */
export type VendorCreditBasis =
  /** Payable once delivered + return window elapsed (payableAt). */
  | "DELIVERED"
  /** Payable only once COD cash for the sub-order is collected
   *  (codCollectedPoisha >= merchandise base) AND payableAt elapsed. */
  | "COD_COLLECTED";

/** How the delivery charge is structured (programme-config
 *  MarketplaceShippingMode): charged per vendor sub-order, or once
 *  per order (coordinator prorates it across sub-orders). Shipping
 *  is NEVER part of the commission merchandise base; deducting it
 *  from a vendor earning is an explicit caller decision
 *  (computeSubOrderCommission.deductShippingFromVendor), not implied
 *  by this mode. */
export type VendorShippingMode = "PER_VENDOR" | "PER_ORDER";

export interface MarketplaceProgrammeConfig {
  creditBasis: VendorCreditBasis;
  shippingMode: VendorShippingMode;
  /** Fallback commission when neither sub-order snapshot, item
   *  snapshot nor the vendor's own rate is present. Basis points. */
  defaultCommissionBps: number;
  /** Days after delivery before a line matures PENDING -> PAYABLE. */
  returnWindowDays: number;
  /** KYC gates. `requireKycForPayout`: payout requests need VERIFIED
   *  KYC. `requireKycForSelling`: product approval/publish needs
   *  VERIFIED KYC. `requireKycForActivation`: PENDING -> ACTIVE needs
   *  VERIFIED KYC. All default OFF (legacy installs keep working);
   *  the programme config turns them on per install. */
  requireKycForPayout: boolean;
  requireKycForSelling: boolean;
  requireKycForActivation: boolean;
  /** Minimum payout request, poisha. 0 = no minimum beyond positive. */
  minPayoutPoisha: number;
}

export const DEFAULT_MARKETPLACE_CONFIG: MarketplaceProgrammeConfig = {
  creditBasis: "COD_COLLECTED", // programme default COLLECTED
  shippingMode: "PER_VENDOR",
  defaultCommissionBps: 1000,
  returnWindowDays: 7,
  requireKycForPayout: true, // programme default
  requireKycForSelling: false,
  requireKycForActivation: false,
  minPayoutPoisha: 50_000,
};

/** Loose input shape: canonical fields plus the alias spellings a
 *  settings document / resolver might plausibly emit. Unknown keys
 *  are ignored; invalid values fall back to defaults (never throw on
 *  config — a bad setting must not break checkout/delivery hooks). */
export interface MarketplaceConfigInput {
  creditBasis?: unknown;
  shippingMode?: unknown;
  defaultCommissionBps?: unknown;
  vendorDefaultCommissionBps?: unknown;
  commissionBps?: unknown;
  returnWindowDays?: unknown;
  payoutHoldDays?: unknown;
  requireKycForPayout?: unknown;
  kycRequiredForPayout?: unknown;
  requireKycForSelling?: unknown;
  kycRequiredForSelling?: unknown;
  kycRequiredForListing?: unknown;
  requireKycForActivation?: unknown;
  kycRequiredForActivation?: unknown;
  minPayoutPoisha?: unknown;
  minimumPayoutPoisha?: unknown;
  [key: string]: unknown;
}

function asBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (v === "true" || v === 1) return true;
  if (v === "false" || v === 0) return false;
  return fallback;
}

function asIntInRange(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  const i = Math.trunc(n);
  return i >= min && i <= max ? i : fallback;
}

export function normalizeMarketplaceConfig(
  input?: MarketplaceConfigInput | MarketplaceProgrammeConfig | { marketplace?: MarketplaceConfigInput } | null,
): MarketplaceProgrammeConfig {
  const d = DEFAULT_MARKETPLACE_CONFIG;
  if (!input || typeof input !== "object") return { ...d };
  // Accept the whole ProgrammeConfig as well as its .marketplace slice.
  const raw: MarketplaceConfigInput =
    "marketplace" in input && input.marketplace && typeof input.marketplace === "object"
      ? (input.marketplace as MarketplaceConfigInput)
      : (input as MarketplaceConfigInput);
  const basisRaw = String(raw.creditBasis ?? "").trim().toUpperCase();
  // Fail closed: only an explicit DELIVERED releases vendor money
  // before COD cash is collected. Missing/garbage basis takes the
  // programme default (COD_COLLECTED), matching normalize(null) —
  // never silently downgrade the basis on a malformed setting.
  const creditBasis: VendorCreditBasis =
    basisRaw === "DELIVERED" ? "DELIVERED" : "COD_COLLECTED";
  const shipRaw = String(raw.shippingMode ?? "").trim().toUpperCase();
  const shippingMode: VendorShippingMode =
    shipRaw === "PER_ORDER" || shipRaw === "ORDER" ? "PER_ORDER" : "PER_VENDOR";
  return {
    creditBasis,
    shippingMode,
    defaultCommissionBps: asIntInRange(
      raw.defaultCommissionBps ?? raw.vendorDefaultCommissionBps ?? raw.commissionBps, d.defaultCommissionBps, 0, 10_000),
    returnWindowDays: asIntInRange(
      raw.returnWindowDays ?? raw.payoutHoldDays, d.returnWindowDays, 0, 365),
    requireKycForPayout: asBool(
      raw.requireKycForPayout ?? raw.kycRequiredForPayout, d.requireKycForPayout),
    requireKycForSelling: asBool(
      raw.requireKycForSelling ?? raw.kycRequiredForSelling ?? raw.kycRequiredForListing, d.requireKycForSelling),
    requireKycForActivation: asBool(
      raw.requireKycForActivation ?? raw.kycRequiredForActivation, d.requireKycForActivation),
    minPayoutPoisha: asIntInRange(
      raw.minPayoutPoisha ?? raw.minimumPayoutPoisha, d.minPayoutPoisha, 0, 1_000_000_000),
  };
}

/* ------------------------------------------------------------------ */
/* Flag capabilities                                                   */
/* ------------------------------------------------------------------ */

export interface VendorFlagState {
  multiVendor: boolean;
  vendorPortal: boolean;
}

export interface VendorCapabilities {
  /** Admin vendor module + marketplace catalogue surface. */
  marketplaceAdmin: boolean;
  /** Commission crediting, clawback, payout administration. */
  money: boolean;
  /** Vendor product approval / publish. */
  productApproval: boolean;
  /** Portal login + read/onboarding pages. */
  portalAccess: boolean;
  /** Portal payout requests (needs BOTH flags). */
  portalPayoutRequest: boolean;
  /** Portal product create/edit/resubmit (needs BOTH flags). */
  portalProductWrite: boolean;
}

export function resolveVendorCapabilities(flags: VendorFlagState): VendorCapabilities {
  const both = flags.multiVendor && flags.vendorPortal;
  return {
    marketplaceAdmin: flags.multiVendor,
    money: flags.multiVendor,
    productApproval: flags.multiVendor,
    portalAccess: flags.vendorPortal,
    portalPayoutRequest: both,
    portalProductWrite: both,
  };
}
