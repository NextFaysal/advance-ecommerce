/**
 * Vendor KYC submission (Phase 4): NOT_SUBMITTED /
 * DOCUMENTS_REQUESTED / REJECTED -> PENDING, only once at least one
 * document is on file (self-uploaded private media or staff-recorded).
 * Syncs both KYC stores: the kyc-store Setting document (staff note
 * history) and Vendor.kycStatus (the column gates read). Portal
 * flag only — KYC is onboarding, not a money/product write.
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { canVendorSubmitKyc } from "@/vendors/kyc";
import { getVendorKyc, setVendorKyc } from "@/vendors/kyc-store";
import { requireVendor, vendorError } from "../../_lib";

export const dynamic = "force-dynamic";

export async function POST() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const current = await getVendorKyc(gate.vendorId);
  // Column may be ahead of the Setting doc (admin decisions sync
  // both, but never let a stale doc reopen a VERIFIED vendor).
  const effectiveStatus =
    gate.vendor.kycStatus && gate.vendor.kycStatus !== "NOT_SUBMITTED"
      ? gate.vendor.kycStatus
      : current.status;
  if (!canVendorSubmitKyc(effectiveStatus as typeof current.status)) {
    return vendorError(
      "KYC_NOT_SUBMITTABLE",
      "এই অবস্থায় KYC আবার জমা দেওয়া যায় না।",
      `KYC cannot be submitted from ${effectiveStatus}.`,
      409,
    );
  }
  const docCount = await prisma.vendorDocument.count({ where: { vendorId: gate.vendorId } });
  if (docCount === 0) {
    return vendorError(
      "KYC_DOCUMENTS_REQUIRED",
      "আগে অন্তত একটি কাগজপত্র (ট্রেড লাইসেন্স / NID / ব্যাংক) আপলোড করুন, তারপর জমা দিন।",
      "Upload at least one document (trade licence / NID / bank) before submitting KYC.",
      422,
    );
  }
  const now = new Date().toISOString();
  const record = await setVendorKyc(
    { ...current, status: "PENDING", submittedAt: now, updatedAt: now, updatedById: null },
    gate.vendorId,
  );
  await prisma.vendor.update({
    where: { id: gate.vendorId },
    data: { kycStatus: "PENDING", kycVerifiedAt: null },
  });
  return NextResponse.json({ data: { kyc: record }, meta: { persistence: "database" } });
}
