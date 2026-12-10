/**
 * POST /api/v1/public/account/password — set or change the signed-in
 * customer's password (E1, 2026-12-10).
 *
 * Body: { newPassword, currentPassword? }.
 *   - No password yet (OTP / Google account): the live session is
 *     the proof — this SETS the first password.
 *   - Password exists: currentPassword must match, or the request
 *     fails with the same generic proof error the account-deletion
 *     route uses.
 *
 * Guard is the cookie session ONLY (requireCustomerSession): a
 * bearer API token must never be able to rotate the account's
 * password — the same class of surface as token management itself.
 * Attempts are capped per account (5 / 15 min, mirroring the
 * account-deletion route) on top of the service's own checks.
 *
 * On success every OTHER session is revoked (this device stays
 * signed in) and the response carries the refreshed public profile,
 * whose hasPassword flag is now true.
 */
import { NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  changeCustomerPassword,
  customerPasswordChangeSchema,
} from "@/customer-auth/password";
import {
  customerSessionToken,
  errorResponse,
  methodNotAllowed,
  requestMeta,
  requireCustomerSession,
  unauthorized,
} from "@/customer-auth/http";
import { getRequestLocale } from "@/i18n/server";
import { pickBilingual } from "@/i18n/public-error";

export async function POST(req: Request) {
  const customer = await requireCustomerSession();
  if (customer === null) return unauthorized();
  const locale = await getRequestLocale();

  const limit = await checkRateLimit(`account-password:${customer.id}`, 5, 15 * 60 * 1000);
  if (!limit.allowed) {
    return errorResponse(
      "RATE_LIMITED",
      pickBilingual(locale, {
        bn: "অনেকবার চেষ্টা করা হয়েছে — কিছুক্ষণ পর আবার চেষ্টা করুন।",
        en: "Too many attempts — please try again in a little while.",
      }),
      429,
    );
  }

  const parsed = customerPasswordChangeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    // The only realistic failure is the new-password policy (min 8
    // chars — the registration policy); the client form checks the
    // same rule before submitting.
    return errorResponse(
      "INVALID_INPUT",
      pickBilingual(locale, {
        bn: "নতুন পাসওয়ার্ড অন্তত ৮ অক্ষরের হতে হবে।",
        en: "The new password must be at least 8 characters.",
      }),
      400,
    );
  }

  const { ip, userAgent } = requestMeta(req);
  const result = await changeCustomerPassword({
    customerId: customer.id,
    currentPassword: parsed.data.currentPassword,
    newPassword: parsed.data.newPassword,
    currentSessionToken: await customerSessionToken(),
    ip,
    userAgent,
  });
  if (result.status === "failed") {
    return errorResponse(
      "INVALID_PROOF",
      pickBilingual(locale, {
        bn: "বর্তমান পাসওয়ার্ড মিলেনি — আবার চেষ্টা করুন।",
        en: "The current password didn't match — please try again.",
      }),
      403,
    );
  }

  return NextResponse.json({
    data: { customer: result.customer, otherSessionsRevoked: result.otherSessionsRevoked },
    meta: { db: "PRISMA" },
  });
}

export function GET() {
  return methodNotAllowed();
}
