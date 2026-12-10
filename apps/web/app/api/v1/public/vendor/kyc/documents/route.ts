/**
 * KYC self-upload, step 2 (Phase 4): link a PRIVATE media asset the
 * vendor just uploaded (POST+PUT /vendor/media, purpose "kyc") as a
 * VendorDocument (PENDING). recordUploadedVendorDocument fail-closes
 * on non-private assets; here we additionally require the asset to
 * sit in THIS vendor's KYC folder, so nobody can attach another
 * vendor's document. Kinds are the schema vocabulary
 * (TRADE_LICENSE | NID | TIN | OTHER); a bank document is OTHER with
 * a note until the kind list grows a BANK value.
 *
 * Uploading while KYC is NOT_SUBMITTED / DOCUMENTS_REQUESTED /
 * REJECTED also moves KYC to PENDING (submit-on-upload, same sync as
 * /kyc/submit). Uploading while VERIFIED/PENDING adds the document
 * for staff review without downgrading the KYC state.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { recordUploadedVendorDocument, VENDOR_DOCUMENT_KINDS } from "@/vendors/documents";
import { canVendorSubmitKyc } from "@/vendors/kyc";
import { getVendorKyc, setVendorKyc } from "@/vendors/kyc-store";
import { ERR, requireVendor, vendorError } from "../../_lib";

export const dynamic = "force-dynamic";

const schema = z.object({
  kind: z.enum(VENDOR_DOCUMENT_KINDS),
  mediaAssetId: z.string().trim().min(1).max(64),
  note: z.string().trim().max(500).optional().nullable(),
});

export async function POST(req: Request) {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return ERR.invalid("কাগজপত্রের ধরন ও আপলোড করা ফাইল দিন।", "Provide the document kind and the uploaded file.", parsed.error.issues);
  }
  const asset = await prisma.mediaAsset.findFirst({
    where: { id: parsed.data.mediaAssetId, deletedAt: null },
    select: { id: true, folder: true, visibility: true },
  });
  if (!asset || asset.folder !== `vendor-kyc-${gate.vendorId}` || asset.visibility !== "private") {
    return vendorError(
      "DOCUMENT_NOT_OWNED",
      "এই ফাইলটি আপনার KYC আপলোড নয় — আবার আপলোড করুন।",
      "This file is not one of your KYC uploads — upload it again.",
      403,
    );
  }
  let document;
  try {
    document = await recordUploadedVendorDocument(gate.vendorId, {
      kind: parsed.data.kind,
      mediaAssetId: parsed.data.mediaAssetId,
      note: parsed.data.note ?? null,
    });
  } catch {
    return vendorError(
      "DOCUMENT_LINK_FAILED",
      "কাগজপত্রটি যুক্ত করা যায়নি — আবার চেষ্টা করুন।",
      "The document could not be attached — try again.",
      422,
    );
  }

  const current = await getVendorKyc(gate.vendorId);
  const effectiveStatus =
    gate.vendor.kycStatus && gate.vendor.kycStatus !== "NOT_SUBMITTED"
      ? gate.vendor.kycStatus
      : current.status;
  let kycStatus = effectiveStatus;
  if (canVendorSubmitKyc(effectiveStatus as typeof current.status)) {
    const now = new Date().toISOString();
    await setVendorKyc(
      { ...current, status: "PENDING", submittedAt: now, updatedAt: now, updatedById: null },
      gate.vendorId,
    );
    await prisma.vendor.update({
      where: { id: gate.vendorId },
      data: { kycStatus: "PENDING", kycVerifiedAt: null },
    });
    kycStatus = "PENDING";
  }

  return NextResponse.json(
    {
      data: {
        document: {
          id: document.id,
          kind: document.kind,
          fileName: document.fileName,
          status: document.status,
          note: document.note,
          createdAt: document.createdAt,
          downloadUrl: document.mediaAssetId
            ? `/api/v1/media/private/${document.mediaAssetId}`
            : null,
        },
        kycStatus,
      },
      meta: { persistence: "database" },
    },
    { status: 201 },
  );
}
