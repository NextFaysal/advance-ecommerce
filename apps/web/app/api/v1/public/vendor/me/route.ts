/**
 * Vendor portal "me" — dashboard read model (portal flag) plus
 * Phase 4 capabilities: canWrite (both flags: product/money writes)
 * and the now-live KYC self-upload availability (private media).
 * Suspended/rejected vendors fail session verification (status +
 * sessionVersion re-checked per request).
 */
import { NextResponse } from "next/server";
import { isStorageConfigured } from "@/catalog/media-server";
import { buildVendorPortalDashboard } from "@/vendors/portal";
import { isVendorPortalMoneyEnabled } from "@/vendors/portal-auth";
import { ERR, requireVendor } from "../_lib";

export const dynamic = "force-dynamic";

export async function GET() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const dashboard = await buildVendorPortalDashboard(gate.vendorId);
  if (!dashboard) return ERR.unauthorized();
  const storageReady = await isStorageConfigured().catch(() => false);
  return NextResponse.json({
    data: {
      ...dashboard,
      canWrite: isVendorPortalMoneyEnabled(),
      documentUpload: storageReady
        ? {
            available: true,
            code: "SELF_UPLOAD_READY",
            reasonBn: "কাগজপত্র নিজে আপলোড করা যাবে — ফাইল private হিসেবে থাকে।",
            reasonEn: "You can upload documents yourself — files stay private.",
          }
        : {
            available: false,
            code: "STORAGE_NOT_CONFIGURED",
            reasonBn: "ফাইল স্টোরেজ এখনো কনফিগার করা হয়নি — স্টোরের সাথে যোগাযোগ করুন।",
            reasonEn: "File storage is not configured yet — contact the store.",
          },
      profile: {
        slug: gate.vendor.slug,
        logoUrl: gate.vendor.logoUrl,
        descriptionBn: gate.vendor.descriptionBn,
        descriptionEn: gate.vendor.descriptionEn,
        addressLine: gate.vendor.addressLine,
        district: gate.vendor.district,
        division: gate.vendor.division,
        payoutMethod: gate.vendor.payoutMethod,
        payoutAccountNote: gate.vendor.payoutAccountNote,
      },
    },
    meta: { persistence: "database" },
  });
}
