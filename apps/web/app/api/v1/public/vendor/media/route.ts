/**
 * Vendor-scoped media (Phase 4): the admin MediaPicker API is
 * staff-only, so vendors get their own narrow surface over the same
 * presigned pipeline (src/media/service.ts):
 *  - purpose "product" / "logo": PUBLIC assets in folder
 *    vendor-<vendorId> (product images + shop logo are public by
 *    nature). Product uploads are a product write (BOTH flags);
 *    logo is profile onboarding (portal flag).
 *  - purpose "kyc": PRIVATE assets in folder vendor-kyc-<vendorId>
 *    (private/ prefix, authenticated download route only — the
 *    bucket URL is never stored or returned). Portal flag.
 * GET  — own public library (picker grid; private assets NEVER list).
 * POST — mint presigned PUT tickets for one file.
 * PUT  — confirm the uploaded object into a MediaAsset row. The
 *        storage key must sit under THIS vendor's purpose folder,
 *        so a vendor cannot claim another vendor's (or staff) object.
 * Mime is restricted per purpose (images; KYC also PDF) regardless of
 * the wider library allowlist — no video/ZIP through the portal.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import {
  confirmMediaAsset, createMediaUploadTickets, MediaValidationError,
} from "@/media/service";
import { ERR, requireVendor, vendorError } from "../_lib";

export const dynamic = "force-dynamic";

const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const KYC_MIMES = new Set([...IMAGE_MIMES, "application/pdf"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_KYC_BYTES = 25 * 1024 * 1024;

type Purpose = "product" | "logo" | "kyc";

function folderFor(purpose: Purpose, vendorId: string): string {
  return purpose === "kyc" ? `vendor-kyc-${vendorId}` : `vendor-${vendorId}`;
}
function keyPrefixFor(purpose: Purpose, vendorId: string): string {
  return `${purpose === "kyc" ? "private" : "media"}/${folderFor(purpose, vendorId)}/`;
}
function mimeAllowed(purpose: Purpose, mime: string): boolean {
  return (purpose === "kyc" ? KYC_MIMES : IMAGE_MIMES).has(mime.toLowerCase());
}
function maxBytes(purpose: Purpose): number {
  return purpose === "kyc" ? MAX_KYC_BYTES : MAX_IMAGE_BYTES;
}

const purposeSchema = z.enum(["product", "logo", "kyc"]);

export async function GET() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const assets = await prisma.mediaAsset.findMany({
    where: {
      folder: folderFor("product", gate.vendorId),
      visibility: "public",
      deletedAt: null,
      mimeType: { startsWith: "image/" },
    },
    orderBy: { createdAt: "desc" },
    take: 60,
    select: { id: true, url: true, filename: true, mimeType: true, createdAt: true },
  });
  return NextResponse.json({
    data: { assets: assets.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })) },
    meta: { persistence: "database" },
  });
}

const ticketSchema = z.object({
  purpose: purposeSchema,
  filename: z.string().trim().min(1).max(200),
  contentType: z.string().trim().min(1).max(100),
  sizeBytes: z.number().int().positive(),
});

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const purpose = purposeSchema.safeParse(body.purpose);
  const gate = await requireVendor({ money: purpose.success && purpose.data === "product" });
  if (!gate.ok) return gate.response;
  const parsed = ticketSchema.safeParse(body);
  if (!parsed.success) {
    return ERR.invalid("ফাইলের তথ্য সঠিক নয়।", "Invalid file details.", parsed.error.issues);
  }
  const { filename, contentType, sizeBytes } = parsed.data;
  if (!mimeAllowed(parsed.data.purpose, contentType)) {
    return vendorError(
      "INVALID_FILE_TYPE",
      parsed.data.purpose === "kyc"
        ? "শুধু ছবি (JPEG/PNG/WebP) বা PDF আপলোড করা যাবে।"
        : "শুধু ছবি (JPEG/PNG/WebP/AVIF) আপলোড করা যাবে।",
      parsed.data.purpose === "kyc"
        ? "Only images (JPEG/PNG/WebP) or PDF can be uploaded."
        : "Only images (JPEG/PNG/WebP/AVIF) can be uploaded.",
      400,
    );
  }
  if (sizeBytes > maxBytes(parsed.data.purpose)) {
    return vendorError(
      "FILE_TOO_LARGE",
      `ফাইলটি বেশি বড় — সর্বোচ্চ ${maxBytes(parsed.data.purpose) / (1024 * 1024)} MB।`,
      `File too large — maximum ${maxBytes(parsed.data.purpose) / (1024 * 1024)} MB.`,
      400,
    );
  }
  const result = await createMediaUploadTickets({
    folder: folderFor(parsed.data.purpose, gate.vendorId),
    visibility: parsed.data.purpose === "kyc" ? "private" : "public",
    files: [{ filename, contentType, sizeBytes }],
  });
  if (!result.ok) {
    const status = result.code === "STORAGE_NOT_CONFIGURED" ? 503 : 400;
    return vendorError(
      result.code,
      result.code === "STORAGE_NOT_CONFIGURED"
        ? "ফাইল স্টোরেজ এখনো কনফিগার করা হয়নি — স্টোরের সাথে যোগাযোগ করুন।"
        : result.message,
      result.code === "STORAGE_NOT_CONFIGURED"
        ? "File storage is not configured yet — contact the store."
        : result.message,
      status,
    );
  }
  const ticket = result.uploads[0];
  return NextResponse.json({
    data: {
      uploadUrl: ticket.uploadUrl,
      storageKey: ticket.key,
      // For private (KYC) tickets the would-be bucket URL is needed
      // ONLY as the confirm proof; it is never stored or linked.
      confirmUrl: ticket.publicUrl,
      expiresInSeconds: ticket.expiresInSeconds,
    },
  });
}

const confirmSchema = z.object({
  purpose: purposeSchema,
  storageKey: z.string().trim().min(1).max(512),
  url: z.string().trim().min(1).max(2048),
  filename: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(1).max(100),
  sizeBytes: z.number().int().positive(),
  width: z.number().int().positive().max(20000).optional().nullable(),
  height: z.number().int().positive().max(20000).optional().nullable(),
});

export async function PUT(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const purpose = purposeSchema.safeParse(body.purpose);
  const gate = await requireVendor({ money: purpose.success && purpose.data === "product" });
  if (!gate.ok) return gate.response;
  const parsed = confirmSchema.safeParse(body);
  if (!parsed.success) {
    return ERR.invalid("আপলোড নিশ্চিত করা যায়নি।", "Upload could not be confirmed.", parsed.error.issues);
  }
  const input = parsed.data;
  if (!input.storageKey.startsWith(keyPrefixFor(input.purpose, gate.vendorId))) {
    return vendorError(
      "INVALID_STORAGE_KEY",
      "এই ফাইলটি আপনার অ্যাকাউন্টের আপলোড নয়।",
      "This file does not belong to your account's uploads.",
      403,
    );
  }
  if (!mimeAllowed(input.purpose, input.mimeType) || input.sizeBytes > maxBytes(input.purpose)) {
    return ERR.invalid("ফাইলের ধরন বা আকার সঠিক নয়।", "Invalid file type or size.");
  }
  try {
    const asset = await confirmMediaAsset({
      storageKey: input.storageKey,
      url: input.url,
      filename: input.filename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      width: input.width ?? null,
      height: input.height ?? null,
      folder: folderFor(input.purpose, gate.vendorId),
      visibility: input.purpose === "kyc" ? "private" : "public",
      uploadedById: null,
    });
    return NextResponse.json(
      {
        data: {
          asset: {
            id: asset.id,
            // Private asset url is the authenticated route, never a bucket URL.
            url: asset.url,
            filename: asset.filename,
            visibility: asset.visibility,
          },
        },
        meta: { persistence: "database" },
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof MediaValidationError) {
      return vendorError("UPLOAD_CONFIRM_FAILED", "আপলোড নিশ্চিত করা যায়নি — আবার চেষ্টা করুন।", err.message, 400);
    }
    throw err;
  }
}
