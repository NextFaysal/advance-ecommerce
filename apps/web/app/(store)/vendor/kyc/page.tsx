/** /vendor/kyc — KYC state, documents, self-upload (Phase 4). */
import type { Metadata } from "next";
import { getVendorKyc } from "@/vendors/kyc-store";
import { listVendorDocuments } from "@/vendors/documents";
import { requireVendorPage } from "../_gate";
import { VendorLockedCard, VendorShell } from "../_shell";
import VendorKycClient from "./kyc-client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "KYC যাচাই — ভেন্ডর পোর্টাল",
  robots: { index: false, follow: false },
};

export default async function VendorKycPage() {
  const gate = await requireVendorPage();
  if (gate.locked) return <VendorLockedCard locale={gate.locale} />;
  const { locale, vendor, vendorId } = gate.ctx;
  const [record, documents] = await Promise.all([
    getVendorKyc(vendorId),
    listVendorDocuments(vendorId),
  ]);
  const status =
    vendor.kycStatus && vendor.kycStatus !== "NOT_SUBMITTED" ? vendor.kycStatus : record.status;
  return (
    <VendorShell locale={locale} active="kyc" shopName={vendor.name}>
      <VendorKycClient
        status={status}
        note={record.note}
        submittedAt={record.submittedAt}
        documents={documents.map((d) => ({
          id: d.id, kind: d.kind, fileName: d.fileName, status: d.status,
          note: d.note, createdAt: d.createdAt,
          downloadUrl: d.mediaAssetId ? `/api/v1/media/private/${d.mediaAssetId}` : null,
        }))}
      />
    </VendorShell>
  );
}
