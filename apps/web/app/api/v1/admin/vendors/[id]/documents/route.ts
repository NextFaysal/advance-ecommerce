import { NextResponse } from "next/server";
import { z } from "zod";
import { writeAudit } from "@/lib/audit";
import { maskPhone } from "@/checkout/validation";
import {
  decideVendorDocument,
  listVendorDocuments,
  recordUploadedVendorDocument,
  recordUploadedVendorDocumentSchema,
  recordVendorDocument,
  recordVendorDocumentSchema,
  vendorDocumentDecisionSchema,
} from "@/vendors/documents";
import { requireVendorAdmin, vendorGuardError } from "../../guard";
import { getVendorKyc, setVendorKyc } from "@/vendors/kyc-store";
import { syncVendorKycColumn } from "../../admin-helpers";
import { vendorApiStore } from "../../store";

// Vendor KYC documents — admin side (schema wave 2).
// GET:  list the vendor's documents (vendors.view).
// POST: record a received document (vendors.manage, audited) —
//       either metadata-only (kind + fileName, received out-of-band)
//       or, wave M9, linked to a staff-uploaded PRIVATE media asset
//       ({ kind, mediaAssetId, note? }): the file bytes went through
//       the media library's private upload path first, and this
//       route only links the reference (storageKey is copied from
//       the asset, never invented here).
// PATCH: decide one document { documentId, status, note? }
//        (vendors.manage, audited).
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const guard = await requireVendorAdmin("vendors.view");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const vendor = await vendorApiStore.getVendor(params.id);
  if (!vendor) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Vendor not found." } }, { status: 404 });
  }
  const documents = await listVendorDocuments(params.id);
  return NextResponse.json({ data: { documents }, meta: { persistence: "database" } });
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireVendorAdmin("vendors.manage");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const vendor = await vendorApiStore.getVendor(params.id);
  if (!vendor) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Vendor not found." } }, { status: 404 });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  // Wave M9: an uploaded document links a private media asset the
  // staff member uploaded through the library's private path.
  if (typeof body.mediaAssetId === "string" && body.mediaAssetId !== "") {
    const parsedUpload = recordUploadedVendorDocumentSchema.safeParse(body);
    if (!parsedUpload.success) {
      return NextResponse.json(
        { error: { code: "INVALID_INPUT", message: "kind + mediaAssetId required.", details: parsedUpload.error.issues } },
        { status: 400 },
      );
    }
    try {
      const document = await recordUploadedVendorDocument(params.id, parsedUpload.data);
      await writeAudit({
        actorId: guard.userId,
        action: "vendors.document.record",
        entityType: "VendorDocument",
        entityId: document.id,
        afterJson: {
          vendorId: params.id,
          kind: document.kind,
          fileName: document.fileName,
          status: document.status,
          mediaAssetId: document.mediaAssetId,
          storageKey: document.storageKey,
        },
        reason: `Document uploaded for ${vendor.shopName} (${maskPhone(vendor.phone)}) — stored as a private media asset; downloads are authorized per request.`,
      });
      return NextResponse.json({ data: { document }, meta: { persistence: "database" } }, { status: 201 });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "UPLOADED_FILE_NOT_FOUND") {
        return NextResponse.json(
          { error: { code: "NOT_FOUND", message: "The uploaded file was not found in the media library." } },
          { status: 404 },
        );
      }
      if (message === "UPLOADED_FILE_NOT_PRIVATE") {
        return NextResponse.json(
          { error: { code: "INVALID_INPUT", message: "KYC files must be uploaded as private media — this file is public." } },
          { status: 400 },
        );
      }
      throw error;
    }
  }
  const parsed = recordVendorDocumentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "kind + fileName required.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const document = await recordVendorDocument(params.id, parsed.data);
  await writeAudit({
    actorId: guard.userId,
    action: "vendors.document.record",
    entityType: "VendorDocument",
    entityId: document.id,
    afterJson: { vendorId: params.id, kind: document.kind, fileName: document.fileName, status: document.status },
    reason: `Document recorded for ${vendor.shopName} (${maskPhone(vendor.phone)}) — received out-of-band; no upload.`,
  });
  return NextResponse.json({ data: { document }, meta: { persistence: "database" } }, { status: 201 });
}

const patchSchema = vendorDocumentDecisionSchema.extend({
  documentId: z.string().min(1),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireVendorAdmin("vendors.manage");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "documentId + valid status required.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const document = await decideVendorDocument(parsed.data.documentId, {
    status: parsed.data.status,
    note: parsed.data.note ?? undefined,
  });
  if (document === null || document.vendorId !== params.id) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Document not found for this vendor." } }, { status: 404 });
  }
  // KYC sync: rejecting a document of a VERIFIED vendor withdraws
  // verification (DOCUMENTS_REQUESTED) in both the kyc-store record
  // and the Vendor columns — a verified badge must not survive a
  // rejected document. Verifying documents never auto-verifies the
  // vendor; staff still make the KYC decision explicitly.
  if (document.status === "REJECTED") {
    const kyc = await getVendorKyc(params.id);
    if (kyc.status === "VERIFIED") {
      const note = `Document rejected (${document.kind}) — KYC re-verification required.`;
      await setVendorKyc(
        { ...kyc, status: "DOCUMENTS_REQUESTED", note, updatedById: guard.userId, updatedAt: new Date().toISOString() },
        guard.userId,
      );
      await syncVendorKycColumn(params.id, "DOCUMENTS_REQUESTED", null);
      await writeAudit({
        actorId: guard.userId,
        action: "vendors.kyc.update",
        entityType: "Vendor",
        entityId: params.id,
        beforeJson: { kycStatus: "VERIFIED" },
        afterJson: { kycStatus: "DOCUMENTS_REQUESTED", kycNote: note },
        reason: note,
      });
    }
  }
  await writeAudit({
    actorId: guard.userId,
    action: "vendors.document.decide",
    entityType: "VendorDocument",
    entityId: document.id,
    afterJson: { vendorId: params.id, kind: document.kind, status: document.status, note: document.note },
    reason: `Document ${document.status.toLowerCase()} by staff.`,
  });
  return NextResponse.json({ data: { document }, meta: { persistence: "database" } });
}
