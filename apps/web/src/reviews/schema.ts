import { z } from "zod";
import { BD_PHONE_REGEX, normalizeBdPhone } from "@/checkout/validation";
import { MAX_REVIEW_PHOTOS } from "./policy";

/**
 * Public review submission (POST /api/v1/public/products/[slug]/reviews).
 *
 * The phone is validated as a BD mobile and normalized to
 * +8801XXXXXXXXX — the same contract checkout uses. It is stored for
 * verification only and NEVER returned on public reads (see store.ts).
 * Rating is a JSON number, an integer 1–5 — validated here at the API
 * boundary, per the Review model contract.
 */
// Wave L5: the user-facing messages below are locale-neutral
// codes (src/reviews/messages.ts), localized by the route at the
// response boundary in the request locale.
export const createReviewSchema = z.object({
  authorName: z.string().trim().min(2, "review.nameRequired").max(80),
  phone: z
    .string()
    .refine((v) => BD_PHONE_REGEX.test(v.replace(/[\s-]/g, "")), {
      message: "review.phoneInvalid",
    })
    .transform((v) => normalizeBdPhone(v) as string),
  rating: z.number().int().min(1).max(5),
  // Optional phone-ownership proof for the verified-purchase link
  // (audit F6): a 6-digit customer-login OTP code for the SAME phone,
  // verified (and consumed) by the route via verifyAuthOtp. A
  // logged-in customer session for the same phone is the other
  // accepted proof. Without either, the review is stored UNLINKED —
  // a bare self-claimed phone never earns the badge.
  otpCode: z
    .string()
    .regex(/^\d{6}$/, "review.otpCodeInvalid")
    .optional(),
  title: z.string().trim().max(120).optional(),
  body: z.string().trim().min(3, "review.bodyRequired").max(2000),
  // Photo URLs (Wave D): minted by the review upload-ticket endpoint
  // (public URLs under the store storage's `reviews/` prefix). Shape
  // is checked here; OWNERSHIP is checked in the route against the
  // resolved storage config (isStoreReviewImageUrl) before anything
  // is persisted — a URL alone proves nothing.
  images: z.array(z.string().url().max(2048)).max(MAX_REVIEW_PHOTOS).optional(),
});

export type CreateReviewInput = z.infer<typeof createReviewSchema>;

export const REVIEW_STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const setReviewStatusSchema = z.object({
  status: z.enum(REVIEW_STATUSES),
});
