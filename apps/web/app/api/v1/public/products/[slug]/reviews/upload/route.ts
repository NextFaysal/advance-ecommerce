import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, getCatalogRepository, handleServiceError } from "@/catalog/api";
import { getPublicProductBySlug } from "@/catalog/service";
import { createReviewImageUploads } from "@/catalog/media-server";
import { checkRateLimit } from "@/lib/rate-limit";
import { MAX_REVIEW_PHOTOS, REVIEW_UPLOAD_RATE_LIMIT } from "@/reviews/policy";

// Live config only: never prerender these handlers at build time.
export const dynamic = "force-dynamic";

// POST /api/v1/public/products/[slug]/reviews/upload — presigned
// direct-upload tickets for REVIEW photos (Wave D). Public, like the
// review submission itself; the defences are the ones that fit an
// unauthenticated attach step:
//   - the product must exist (no tickets minted for junk slugs);
//   - a per-IP rate limit (REVIEW_UPLOAD_RATE_LIMIT) — the reviewer
//     has not identified themselves yet at attach time;
//   - the shared media seam validates type + size and signs NOTHING
//     when storage is unconfigured (503 STORAGE_NOT_CONFIGURED).
// File BYTES never pass through this route: the client PUTs each file
// straight to storage at the ticket's uploadUrl, then submits the
// returned publicUrls with the review. The create endpoint re-checks
// every submitted URL against the store's own review-photo prefix
// (isStoreReviewImageUrl), so tickets cannot be laundered into
// pointing a review at arbitrary URLs.
//
// Request  (JSON): { "files": [ { "filename", "contentType",
//   "sizeBytes" } ] } — 1..MAX_REVIEW_PHOTOS files, image types,
//   <= 5 MB each (the signed cap).
// Success 200: { "data": { "uploads": [ PresignedUploadTicket ] } }
// Errors: 404 NOT_FOUND / 400 VALIDATION_ERROR / 400 INVALID_FILE /
//   429 RATE_LIMITED / 503 STORAGE_NOT_CONFIGURED.
const uploadRequestSchema = z.object({
  files: z
    .array(
      z.object({
        filename: z.string().min(1).max(255),
        contentType: z.string().min(1).max(128),
        sizeBytes: z.number().int().min(0),
      }),
    )
    .min(1)
    .max(MAX_REVIEW_PHOTOS),
});

export async function POST(req: Request, { params }: { params: { slug: string } }) {
  // IP placeholder: first x-forwarded-for hop, same convention as the
  // sibling review-submit route.
  const ip = (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0]?.trim() || "unknown";
  const limit = await checkRateLimit(
    `review-upload:${ip}`,
    REVIEW_UPLOAD_RATE_LIMIT.maxAttempts,
    REVIEW_UPLOAD_RATE_LIMIT.windowMs,
  );
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: {
          code: "RATE_LIMITED",
          message: "অনেকবার চেষ্টা করা হয়েছে — কিছুক্ষণ পর আবার চেষ্টা করুন।",
        },
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const body: unknown = await req.json().catch(() => null);
  const parsed = uploadRequestSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "আপলোডের অনুরোধটি সঠিক নয়।" } },
      { status: 400 },
    );
  }

  try {
    const repo = await getCatalogRepository();
    const product = await getPublicProductBySlug(repo, params.slug);
    if (!product) return apiError("NOT_FOUND", "Product not found.", 404);
    const result = await createReviewImageUploads({
      productSlug: params.slug,
      files: parsed.data.files,
    });
    if (!result.ok) {
      return apiError(result.code, result.message, result.code === "STORAGE_NOT_CONFIGURED" ? 503 : 400);
    }
    return NextResponse.json({ data: { uploads: result.uploads } }, { status: 200 });
  } catch (error) {
    return handleServiceError(error);
  }
}
