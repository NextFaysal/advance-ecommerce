/**
 * Shared helpers for the vendor admin API (Phase 2).
 * Programme config resolution, KYC status resolution/sync between the
 * kyc-store Setting document (workflow source, note carrier) and the
 * Vendor.kycStatus/kycVerifiedAt columns (Phase 1 schema), and slug
 * allocation for vendor shop identity.
 */
import { prisma } from "@advance-ecommerce/db";
import { maskPhone } from "@/checkout/validation";
import { slugify } from "@/catalog/service";
import { getProgrammeConfig } from "@/lib/programme-config";
import {
  normalizeMarketplaceConfig,
  type MarketplaceProgrammeConfig,
} from "@/vendors/policy";
import { getVendorKyc } from "@/vendors/kyc-store";
import type { Vendor } from "@/vendors/types";

/** Marketplace programme config (defaults when settings are absent). */
export async function marketplaceConfig(): Promise<MarketplaceProgrammeConfig> {
  try {
    const config = await getProgrammeConfig();
    return normalizeMarketplaceConfig(config.marketplace as never);
  } catch {
    return normalizeMarketplaceConfig(null);
  }
}

/**
 * Effective KYC status: the kyc-store record wins when it has moved
 * past NOT_SUBMITTED (it carries the staff note + submission stamps);
 * otherwise the Vendor column. Both are kept in sync on every staff
 * decision (syncVendorKycColumn), so they only diverge for legacy
 * rows written before Phase 2.
 */
export async function resolveKycStatus(vendor: Pick<Vendor, "id" | "kycStatus">): Promise<string> {
  const record = await getVendorKyc(vendor.id).catch(() => null);
  if (record && record.status !== "NOT_SUBMITTED") return record.status;
  return vendor.kycStatus || "NOT_SUBMITTED";
}

/** Mirror a KYC decision onto the Vendor row columns. */
export async function syncVendorKycColumn(
  vendorId: string,
  status: string,
  verifiedAtIso: string | null,
): Promise<void> {
  await prisma.vendor.update({
    where: { id: vendorId },
    data: {
      kycStatus: status,
      kycVerifiedAt: status === "VERIFIED" && verifiedAtIso ? new Date(verifiedAtIso) : null,
    },
  }).catch(() => {
    // Pre-migration DB without the columns: kyc-store remains truth.
  });
}

/** Unique shop slug from the shop name (vendor-<suffix> on collision). */
export async function uniqueVendorSlug(shopName: string): Promise<string> {
  const base = slugify(shopName) || "vendor";
  let candidate = base;
  for (let i = 2; i < 100; i += 1) {
    const clash = await prisma.vendor.findFirst({
      where: { slug: candidate },
      select: { id: true },
    }).catch(() => null);
    if (!clash) return candidate;
    candidate = `${base}-${i}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Vendor shape safe for API responses: phone masked, email included. */
export function publicVendor(vendor: Vendor, email?: string | null) {
  return { ...vendor, phone: maskPhone(vendor.phone), email: email ?? null };
}

export async function vendorEmail(vendorId: string): Promise<string | null> {
  const row = await prisma.vendor.findFirst({
    where: { id: vendorId },
    select: { email: true },
  }).catch(() => null);
  return row?.email ?? null;
}
