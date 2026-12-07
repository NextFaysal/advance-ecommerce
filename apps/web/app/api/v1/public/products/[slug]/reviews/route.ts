import { NextResponse } from "next/server";
import { apiError, getCatalogRepository, handleServiceError } from "@/catalog/api";
import { getPublicProductBySlug } from "@/catalog/service";
import { createReviewSchema } from "@/reviews/schema";
import {
  isReviewHoneypotTripped,
  noteReviewHoneypotDrop,
  reviewRateLimitKey,
} from "@/reviews/policy";
import { checkReviewRateLimit } from "@/reviews/rate-limit";
import { createReview, getApprovedReviewAggregate, listApprovedReviews, type ReviewLinkProof } from "@/reviews/store";
import { requireCustomer } from "@/customer-auth/http";
import { verifyAuthOtp } from "@/customer-auth/otp";
import { isStoreReviewImageUrl } from "@/catalog/media-server";
import { catalogCacheHeaders } from "@/lib/http-cache";

// Live data only: never prerender these handlers at build time.
// (The GET response itself is edge-cached briefly — see below.)
export const dynamic = "force-dynamic";

// GET /api/v1/public/products/[slug]/reviews — APPROVED reviews only,
// plus the aggregate the PDP header shows. The public view carries
// the author's NAME ONLY — Review.phone is verification data and is
// never returned here (see src/reviews/store.ts). The payload is
// identical for every visitor (approved-only, moderation-gated), so
// it carries the wave-45 catalog cache headers (perf wave 2B:
// s-maxage=60 + SWR 300) — a newly approved review can take up to
// ~60s to appear, which moderation timing already dwarfs.
export async function GET(_req: Request, { params }: { params: { slug: string } }) {
  try {
    const repo = await getCatalogRepository();
    const product = await getPublicProductBySlug(repo, params.slug);
    if (!product) return apiError("NOT_FOUND", "Product not found.", 404);
    const [reviews, aggregate] = await Promise.all([
      listApprovedReviews(product.id),
      getApprovedReviewAggregate(product.id),
    ]);
    return NextResponse.json(
      {
        data: { productId: product.id, aggregate, reviews },
        meta: { persistence: "database" },
      },
      { headers: catalogCacheHeaders(60) },
    );
  } catch (error) {
    return handleServiceError(error);
  }
}

// POST /api/v1/public/products/[slug]/reviews — submit a review.
// Public (no account needed). The review is born PENDING and becomes
// visible only after admin moderation at /admin/reviews — the success
// copy says exactly that. Spam defences mirror the newsletter
// endpoint: a `website` honeypot (bots get a plausible 201, nothing
// is stored) + a per (phone + IP) rate limit of 5/hour.
export async function POST(req: Request, { params }: { params: { slug: string } }) {
  const rawBody: unknown = await req.json().catch(() => null);

  // Honeypot first: a tripped bot gets a plausible success and leaves.
  if (isReviewHoneypotTripped(rawBody)) {
    noteReviewHoneypotDrop();
    return NextResponse.json(
      {
        data: { review: { status: "PENDING" } },
        meta: { persistence: "database" },
      },
      { status: 201 },
    );
  }

  const parsed = createReviewSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "নাম, সঠিক মোবাইল নম্বর, রেটিং ও রিভিউ লিখুন।" } },
      { status: 400 },
    );
  }

  // IP placeholder: first x-forwarded-for hop until trusted-proxy setup
  // (same convention as the newsletter/contact endpoints).
  const ip = (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0]?.trim() || "unknown";
  const limit = await checkReviewRateLimit(reviewRateLimitKey(parsed.data.phone, ip));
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

  // Photo ownership (Wave D): every submitted image URL must be a
  // public URL of THIS store's storage under the reviews/ prefix —
  // i.e. minted by the upload-ticket endpoint. Anything else (an
  // external URL, a product image, storage unconfigured) rejects the
  // whole submission; URLs are never persisted on trust.
  if (parsed.data.images && parsed.data.images.length > 0) {
    const ownership = await Promise.all(parsed.data.images.map((url) => isStoreReviewImageUrl(url)));
    if (ownership.some((ok) => !ok)) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "রিভিউয়ের ছবির ঠিকানা যাচাই করা যায়নি — ছবিগুলো আবার আপলোড করে চেষ্টা করুন।",
          },
        },
        { status: 400 },
      );
    }
  }

  // Verified-purchase proof (audit F6): the review is linked to a
  // customer (and can earn the badge) ONLY when the submitter proved
  // ownership of the submitted phone — a customer session for that
  // same phone, or an OTP code verified for this submission. A bare
  // self-claimed phone still posts a review, but UNLINKED. A failed
  // OTP never blocks the review itself; it just earns no link.
  let proof: ReviewLinkProof | undefined;
  const sessionCustomer = await requireCustomer().catch(() => null);
  if (sessionCustomer !== null && sessionCustomer.phone === parsed.data.phone) {
    proof = { customerId: sessionCustomer.id };
  } else if (parsed.data.otpCode !== undefined) {
    const verified = await verifyAuthOtp(parsed.data.phone, parsed.data.otpCode).catch(() => null);
    if (verified !== null && verified.ok) proof = { customerId: null };
  }

  try {
    const repo = await getCatalogRepository();
    const product = await getPublicProductBySlug(repo, params.slug);
    if (!product) return apiError("NOT_FOUND", "Product not found.", 404);
    await createReview(product.id, parsed.data, proof);
    return NextResponse.json(
      {
        data: { review: { status: "PENDING" } },
        meta: { persistence: "database" },
      },
      { status: 201 },
    );
  } catch (error) {
    return handleServiceError(error);
  }
}
