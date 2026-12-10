/**
 * Feature-flag store — Agent 16 (Multi-vendor), migrated to the unified
 * reader by Agent 62. Phase 1: coherent two-flag policy (policy.ts):
 * `module.multi_vendor` controls marketplace/admin/commission/money;
 * `module.vendor_portal` controls portal access only, and portal
 * money/product actions require BOTH flags.
 *
 * Thin adapter over the ONE unified flag store in
 * src/lib/feature-flags.ts — the same store the feature-flags API
 * PATCHes. READ-ONLY: the only write path is the developer-gated
 * feature-flags API (`feature_flags.activate`).
 */
import { featureFlags } from "../lib/feature-flags";
import {
  resolveVendorCapabilities,
  type VendorCapabilities, type VendorFlagState,
} from "./policy";

export type VendorFlagKey = "module.multi_vendor" | "module.vendor_portal";

export interface VendorFlagStore {
  isEnabled(key: VendorFlagKey): boolean;
  list(): Record<VendorFlagKey, boolean>;
}

export class InMemoryVendorFlagStore implements VendorFlagStore {
  isEnabled(key: VendorFlagKey): boolean { return featureFlags.isFeatureEnabled(key); }
  list(): Record<VendorFlagKey, boolean> {
    return {
      "module.multi_vendor": featureFlags.isFeatureEnabled("module.multi_vendor"),
      "module.vendor_portal": featureFlags.isFeatureEnabled("module.vendor_portal"),
    };
  }
}

export const demoVendorFlags: VendorFlagStore = new InMemoryVendorFlagStore();

export class VendorModuleLockedError extends Error {
  readonly code = "FEATURE_LOCKED";
  constructor(flag: VendorFlagKey = "module.multi_vendor") {
    super(`Module is locked: ${flag} is off. It is a paid add-on — enable the feature flag to use it.`);
  }
}

export function vendorFlagState(store: VendorFlagStore = demoVendorFlags): VendorFlagState {
  return {
    multiVendor: store.isEnabled("module.multi_vendor"),
    vendorPortal: store.isEnabled("module.vendor_portal"),
  };
}

export function vendorCapabilities(store: VendorFlagStore = demoVendorFlags): VendorCapabilities {
  return resolveVendorCapabilities(vendorFlagState(store));
}

/** Marketplace/admin/commission/money gate (module.multi_vendor). */
export function assertVendorEnabled(store: VendorFlagStore = demoVendorFlags): void {
  if (!store.isEnabled("module.multi_vendor")) throw new VendorModuleLockedError("module.multi_vendor");
}

/** Portal access gate (module.vendor_portal only — read/onboarding). */
export function assertVendorPortalEnabled(store: VendorFlagStore = demoVendorFlags): void {
  if (!store.isEnabled("module.vendor_portal")) throw new VendorModuleLockedError("module.vendor_portal");
}

/**
 * Portal MONEY/PRODUCT action gate: payout requests and product
 * writes need the portal flag AND the marketplace flag. A portal-only
 * install can onboard/KYC but can never create a payable or listing.
 */
export function assertVendorPortalMoneyEnabled(store: VendorFlagStore = demoVendorFlags): void {
  assertVendorPortalEnabled(store);
  assertVendorEnabled(store);
}
