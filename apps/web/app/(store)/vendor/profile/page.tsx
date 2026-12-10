/** /vendor/profile — shop profile self-edit (Phase 4). */
import type { Metadata } from "next";
import { requireVendorPage } from "../_gate";
import { VendorLockedCard, VendorShell } from "../_shell";
import VendorProfileForm from "./profile-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "প্রোফাইল — ভেন্ডর পোর্টাল",
  robots: { index: false, follow: false },
};

export default async function VendorProfilePage() {
  const gate = await requireVendorPage();
  if (gate.locked) return <VendorLockedCard locale={gate.locale} />;
  const { locale, vendor } = gate.ctx;
  return (
    <VendorShell locale={locale} active="profile" shopName={vendor.name}>
      <VendorProfileForm
        profile={{
          shopName: vendor.name,
          slug: vendor.slug,
          logoUrl: vendor.logoUrl,
          descriptionBn: vendor.descriptionBn,
          descriptionEn: vendor.descriptionEn,
          addressLine: vendor.addressLine,
          district: vendor.district,
          division: vendor.division,
          payoutMethod: vendor.payoutMethod,
          payoutAccountNote: vendor.payoutAccountNote,
        }}
      />
    </VendorShell>
  );
}
