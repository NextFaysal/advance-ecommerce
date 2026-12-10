/**
 * Vendor KYC documents — metadata store (schema wave 2).
 *
 * VendorDocument rows record documents the store has RECEIVED —
 * in person, by email, however they arrived — with the staff member
 * recording what it is (kind + file name) and later verifying or
 * rejecting it. No file bytes are stored here and there is still no
 * vendor self-upload: the portal shows the recorded documents and
 * keeps its upload control disabled (see portal.ts
 * getVendorDocumentStatus). A document's storageKey stays null until
 * a real uploaded object exists — never invented.
 *
 * Wave M9: the real upload path now exists, staff-side. Staff
 * upload the received file into the media library as a PRIVATE
 * asset (visibility "private", `private/` storage prefix) and link
 * it here via recordUploadedVendorDocument — the document's
 * storageKey becomes the private asset's key and its mediaAssetId
 * resolves for display. Downloads never use a bucket URL: they go
 * through GET /api/v1/media/private/<assetId>, which authorizes
 * per request (staff media.view, or this vendor's own portal
 * session matched against the document → key chain).
 */
import { prisma } from "@advance-ecommerce/db";
import { z } from "zod";
import { pick, type Locale } from "../i18n/locale";

export const VENDOR_DOCUMENT_KINDS = ["TRADE_LICENSE", "NID", "TIN", "OTHER"] as const;
export type VendorDocumentKind = (typeof VENDOR_DOCUMENT_KINDS)[number];

export const VENDOR_DOCUMENT_STATUSES = ["PENDING", "VERIFIED", "REJECTED"] as const;
export type VendorDocumentStatusValue = (typeof VENDOR_DOCUMENT_STATUSES)[number];

/**
 * Doc 30: kind + status labels are display copy — bn/en pairs (the
 * en set mirrors the admin vendors dictionary exactly). The kind /
 * status KEYS never localize. The *_BN exports stay as the bn halves
 * for existing imports.
 */
export const VENDOR_DOCUMENT_KIND_LABELS: Record<Locale, Record<VendorDocumentKind, string>> = {
  bn: {
    TRADE_LICENSE: "ট্রেড লাইসেন্স",
    NID: "জাতীয় পরিচয়পত্র (NID)",
    TIN: "টিআইএন (TIN)",
    OTHER: "অন্যান্য",
  },
  en: {
    TRADE_LICENSE: "Trade licence",
    NID: "National ID (NID)",
    TIN: "TIN",
    OTHER: "Other",
  },
};

export const VENDOR_DOCUMENT_KIND_BN: Record<VendorDocumentKind, string> = VENDOR_DOCUMENT_KIND_LABELS.bn;

export function vendorDocumentKindLabel(kind: VendorDocumentKind, locale: Locale): string {
  return pick(locale, VENDOR_DOCUMENT_KIND_LABELS)[kind];
}

export const VENDOR_DOCUMENT_STATUS_LABELS: Record<Locale, Record<VendorDocumentStatusValue, string>> = {
  bn: {
    PENDING: "যাচাইয়ের অপেক্ষায়",
    VERIFIED: "যাচাই সম্পন্ন",
    REJECTED: "প্রত্যাখ্যাত",
  },
  en: {
    PENDING: "Awaiting verification",
    VERIFIED: "Verified",
    REJECTED: "Rejected",
  },
};

export const VENDOR_DOCUMENT_STATUS_BN: Record<VendorDocumentStatusValue, string> = VENDOR_DOCUMENT_STATUS_LABELS.bn;

export function vendorDocumentStatusLabel(status: VendorDocumentStatusValue, locale: Locale): string {
  return pick(locale, VENDOR_DOCUMENT_STATUS_LABELS)[status];
}

export interface VendorDocumentView {
  id: string;
  vendorId: string;
  kind: VendorDocumentKind;
  fileName: string;
  storageKey: string | null;
  /** Wave M9: the private MediaAsset behind storageKey, resolved
   *  for display/download links — the download itself goes through
   *  /api/v1/media/private/<mediaAssetId> and is authorized there
   *  per request. Null for metadata-only records (no upload). */
  mediaAssetId: string | null;
  status: VendorDocumentStatusValue;
  note: string | null;
  createdAt: string;
}

type VendorDocumentRow = NonNullable<Awaited<ReturnType<typeof prisma.vendorDocument.findUnique>>>;

export function rowToVendorDocument(
  row: VendorDocumentRow,
  mediaAssetId: string | null = null,
): VendorDocumentView {
  return {
    id: row.id,
    vendorId: row.vendorId,
    kind: row.kind as VendorDocumentKind,
    fileName: row.fileName,
    storageKey: row.storageKey,
    mediaAssetId,
    status: row.status as VendorDocumentStatusValue,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listVendorDocuments(vendorId: string): Promise<VendorDocumentView[]> {
  const rows = await prisma.vendorDocument.findMany({
    where: { vendorId },
    orderBy: { createdAt: "asc" },
  });
  // Wave M9: resolve each uploaded document's media asset in ONE
  // batched lookup by storageKey (metadata-only rows have no key).
  const keys = [...new Set(rows.map((r) => r.storageKey).filter((k): k is string => Boolean(k)))];
  const assetIdByKey = new Map<string, string>();
  if (keys.length > 0) {
    const assets = await prisma.mediaAsset.findMany({
      where: { storageKey: { in: keys } },
      select: { id: true, storageKey: true },
    });
    for (const asset of assets) assetIdByKey.set(asset.storageKey, asset.id);
  }
  return rows.map((row) =>
    rowToVendorDocument(row, row.storageKey ? (assetIdByKey.get(row.storageKey) ?? null) : null),
  );
}

/**
 * True when this vendor owns a document whose storageKey is `key`
 * — the owner-context check behind the private media route's
 * vendor-self authorization (wave M9). Any document status counts:
 * the vendor may always download their own submitted KYC file;
 * verification state is a staff workflow, not an access gate.
 */
export async function vendorHasDocumentForStorageKey(
  vendorId: string,
  storageKey: string,
): Promise<boolean> {
  if (!vendorId || !storageKey) return false;
  const row = await prisma.vendorDocument.findFirst({
    where: { vendorId, storageKey },
    select: { id: true },
  });
  return row !== null;
}

export const recordUploadedVendorDocumentSchema = z.object({
  kind: z.enum(VENDOR_DOCUMENT_KINDS),
  mediaAssetId: z.string().trim().min(1, "আপলোড করা ফাইল আবশ্যক"),
  note: z.string().trim().max(500).optional().nullable(),
});

export type RecordUploadedVendorDocumentInput = z.infer<typeof recordUploadedVendorDocumentSchema>;

/**
 * Link a staff-uploaded PRIVATE media asset as a vendor KYC
 * document (wave M9). Fail-closed: the asset must exist, be live
 * (not trashed) and be visibility "private" — a KYC file must
 * never hang off a public asset whose bucket URL anyone can open.
 * The document inherits the asset's filename + storageKey; the
 * bytes stay in the library, the document is the reference.
 */
export async function recordUploadedVendorDocument(
  vendorId: string,
  input: RecordUploadedVendorDocumentInput,
): Promise<VendorDocumentView> {
  const asset = await prisma.mediaAsset.findFirst({
    where: { id: input.mediaAssetId, deletedAt: null },
  });
  if (asset === null) {
    throw new Error("UPLOADED_FILE_NOT_FOUND");
  }
  if (asset.visibility !== "private") {
    throw new Error("UPLOADED_FILE_NOT_PRIVATE");
  }
  const row = await prisma.vendorDocument.create({
    data: {
      vendorId,
      kind: input.kind,
      fileName: asset.filename,
      storageKey: asset.storageKey,
      status: "PENDING",
      note: input.note ?? null,
    },
  });
  return rowToVendorDocument(row, asset.id);
}

export const recordVendorDocumentSchema = z.object({
  kind: z.enum(VENDOR_DOCUMENT_KINDS),
  fileName: z.string().trim().min(1, "ফাইলের নাম দিন").max(200),
  note: z.string().trim().max(500).optional().nullable(),
});

export type RecordVendorDocumentInput = z.infer<typeof recordVendorDocumentSchema>;

/**
 * Record a received document (staff-side). storageKey is always
 * null here — no upload exists yet; the column is filled only by a
 * future real upload path.
 */
export async function recordVendorDocument(
  vendorId: string,
  input: RecordVendorDocumentInput,
): Promise<VendorDocumentView> {
  const row = await prisma.vendorDocument.create({
    data: {
      vendorId,
      kind: input.kind,
      fileName: input.fileName,
      storageKey: null,
      status: "PENDING",
      note: input.note ?? null,
    },
  });
  return rowToVendorDocument(row);
}

export const vendorDocumentDecisionSchema = z.object({
  status: z.enum(VENDOR_DOCUMENT_STATUSES),
  note: z.string().trim().max(500).optional().nullable(),
});

/** Verify / reject / re-open a recorded document. */
export async function decideVendorDocument(
  documentId: string,
  input: { status: VendorDocumentStatusValue; note?: string | null },
): Promise<VendorDocumentView | null> {
  const existing = await prisma.vendorDocument.findUnique({ where: { id: documentId } });
  if (existing === null) return null;
  const row = await prisma.vendorDocument.update({
    where: { id: documentId },
    data: {
      status: input.status,
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  });
  return rowToVendorDocument(row);
}
