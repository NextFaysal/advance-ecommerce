/**
 * Vendor KYC state + own documents (Phase 4 read). Status merges the
 * Vendor.kycStatus column with the kyc-store record (staff note /
 * rejection reason lives there). Documents expose only the
 * authenticated private-download route — never a storage key or
 * bucket URL.
 */
import { NextResponse } from "next/server";
import { getVendorKyc } from "@/vendors/kyc-store";
import { listVendorDocuments } from "@/vendors/documents";
import { requireVendor } from "../_lib";

export const dynamic = "force-dynamic";

export async function GET() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const [record, documents] = await Promise.all([
    getVendorKyc(gate.vendorId),
    listVendorDocuments(gate.vendorId),
  ]);
  const status =
    gate.vendor.kycStatus && gate.vendor.kycStatus !== "NOT_SUBMITTED"
      ? gate.vendor.kycStatus
      : record.status;
  return NextResponse.json({
    data: {
      kyc: { ...record, status },
      documents: documents.map((d) => ({
        id: d.id,
        kind: d.kind,
        fileName: d.fileName,
        status: d.status,
        note: d.note,
        createdAt: d.createdAt,
        downloadUrl: d.mediaAssetId ? `/api/v1/media/private/${d.mediaAssetId}` : null,
      })),
    },
    meta: { persistence: "database" },
  });
}
