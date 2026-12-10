/**
 * POST /api/v1/public/account/auth/password/reset — set a new
 * password with an OTP (E1, 2026-12-10), the forgot-password flow.
 *
 * Body: { phone, code, newPassword }. The code comes from the
 * EXISTING login-OTP request endpoint (auth/otp/request) and is
 * verified by the same verifyAuthOtp the login verify route uses —
 * same OtpCode rows, same durable 5-attempt cap, same
 * consume-on-success. This route adds its own per-IP+phone limiter
 * (10 / 10 min, mirroring the verify route's) on top.
 *
 * On success the password is set on the phone's existing Customer
 * row (whether or not it had one), ALL prior sessions are revoked,
 * and a fresh session is minted with the same cookie the login
 * routes set — proving phone control logs you in, exactly like OTP
 * login itself.
 *
 * Failures mirror the OTP verify route exactly: a wrong code, an
 * expired code and a blocked/missing account are indistinguishable
 * in shape from the login flow's failures, and nothing here reveals
 * whether the phone is registered.
 */
import { NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import { createCustomerSession } from "@/customer-auth/auth";
import {
  customerPasswordResetSchema,
  resetCustomerPasswordWithOtp,
} from "@/customer-auth/password";
import { errorResponse, methodNotAllowed, requestMeta, withSessionCookie } from "@/customer-auth/http";
import { getRequestLocale } from "@/i18n/server";
import { pickBilingual, type BilingualMessage } from "@/i18n/public-error";

const RESET_LIMIT_PER_10_MIN = 10;

export async function POST(req: Request) {
  const locale = await getRequestLocale();
  const msg = (m: BilingualMessage) => pickBilingual(locale, m);
  const invalidCode = {
    bn: "কোডটি সঠিক নয়। আবার চেষ্টা করুন।",
    en: "That code isn't right. Please try again.",
  };

  const parsed = customerPasswordResetSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    // A malformed body (including a too-short new password) gets
    // the same generic failure as a wrong code — no input oracle.
    // The client form enforces the 8-char policy before submitting.
    return errorResponse("INVALID_CODE", msg(invalidCode), 401);
  }
  const { phone, code, newPassword } = parsed.data;
  const { ip, userAgent } = requestMeta(req);

  const rate = await checkRateLimit(`auth-password-reset:${ip}:${phone}`, RESET_LIMIT_PER_10_MIN, 10 * 60 * 1000);
  if (!rate.allowed) {
    return errorResponse(
      "RATE_LIMITED",
      msg({
        bn: "অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।",
        en: "Too many attempts. Please try again in a little while.",
      }),
      429,
      { retryAfterSeconds: rate.retryAfterSeconds },
    );
  }

  const result = await resetCustomerPasswordWithOtp({ phone, code, newPassword, ip, userAgent });
  if (result.status === "otp_error") {
    switch (result.otp.error) {
      case "MISMATCH":
        return errorResponse("INVALID_CODE", msg(invalidCode), 401, {
          attemptsLeft: result.otp.attemptsLeft,
        });
      case "EXPIRED":
        return errorResponse(
          "CODE_EXPIRED",
          msg({
            bn: "কোডটির মেয়াদ শেষ হয়ে গেছে। নতুন কোড নিন।",
            en: "That code has expired. Please request a new code.",
          }),
          401,
        );
      case "TOO_MANY_ATTEMPTS":
        return errorResponse(
          "CODE_LOCKED",
          msg({
            bn: "অনেকবার ভুল কোড দেওয়া হয়েছে — এই কোডটি বন্ধ হয়ে গেছে। নতুন কোড নিন।",
            en: "The wrong code was entered too many times — this code has been locked. Please request a new code.",
          }),
          401,
        );
      default:
        return errorResponse("INVALID_CODE", msg(invalidCode), 401);
    }
  }
  if (result.status === "failed") {
    // No live account row for the verified phone (missing / blocked
    // / deleted) — generic, like OTP login's blocked-account path.
    return errorResponse(
      "INVALID_CODE",
      msg({
        bn: "পাসওয়ার্ড সেট করা যায়নি। সহায়তার জন্য যোগাযোগ করুন।",
        en: "Couldn't set the password. Please contact support for help.",
      }),
      401,
    );
  }

  const { token } = await createCustomerSession({ customerId: result.customer.id, ip, userAgent });
  const res = NextResponse.json({
    data: { customer: result.customer },
    meta: { db: "PRISMA", method: "password-reset" },
  });
  return withSessionCookie(res, token);
}

export function GET() {
  return methodNotAllowed();
}
