/**
 * Photo reviews — availability probe (ADV-16, doc 22; upload wired in
 * Wave D, 2026-12-06). Server-only.
 *
 * Photo review uploads ride the SAME storage seam as product images
 * (src/catalog/media-server.ts): the form asks the public ticket
 * endpoint (POST /api/v1/public/products/[slug]/reviews/upload) for
 * presigned PUTs, uploads straight to the store's R2/S3 bucket under
 * the `reviews/` prefix, and submits the public URLs with the review;
 * the create endpoint re-validates every URL against the store's own
 * storage prefix before persisting Review.images.
 *
 * The one remaining gate is honest: STORAGE_NOT_CONFIGURED. Until the
 * merchant configures R2/S3 in Admin Settings (storage.*) there is
 * nowhere for the bytes to live — there is no local-disk fallback —
 * so the PDP form renders the attach control DISABLED with the reason
 * below. No upload is attempted and no placeholder image URL is ever
 * rendered for a review.
 */
import { isStorageConfigured } from "@/catalog/media-server";

export interface ReviewPhotoStatus {
  /** True when storage is configured and the attach control is live. */
  available: boolean;
  code: "READY" | "STORAGE_NOT_CONFIGURED";
  /** Customer-facing Bangla explanation when photos are off. */
  reasonBn: string;
}

export async function getReviewPhotoStatus(): Promise<ReviewPhotoStatus> {
  const storageReady = await isStorageConfigured().catch(() => false);
  if (!storageReady) {
    return {
      available: false,
      code: "STORAGE_NOT_CONFIGURED",
      reasonBn:
        "ছবিসহ রিভিউ এখনো চালু হয়নি — ছবি রাখার স্টোরেজ (R2/S3) এখনো কনফিগার করা হয়নি।",
    };
  }
  return { available: true, code: "READY", reasonBn: "" };
}
