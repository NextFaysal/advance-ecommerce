/**
 * POST /api/v1/public/account/me/phone/request — start a phone
 * change (or attach a real phone to a social placeholder account,
 * CRM W2). Body: { phone } — the NEW number. An OTP is issued to
 * the new number under purpose "customer_phone_change" (a login
 * code can never double as this proof) and queued for SMS exactly
 * like the login OTP; delivery honesty meta mirrors that route.
 * The number must not belong to another customer (409 — staff can
 * merge duplicates from the admin CRM).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@advance-ecommerce/validators";
import { checkRateLimit } from "@/lib/rate-limit";
import { getRequestLocale } from "@/i18n/server";
import {
  checkAuthOtpResend,
  issueAuthOtp,
  PHONE_CHANGE_OTP_PURPOSE,
  resolveAuthOtpDelivery,
  sendAuthOtpSms,
} from "@/customer-auth/otp";
import {
  errorResponse,
  methodNotAllowed,
  requestMeta,
  requireCustomerSession,
  unauthorized,
} from "@/customer-auth/http";
import { pickBilingual, type BilingualMessage } from "@/i18n/public-error";

const bodySchema = z.object({
  phone: z
    .string()
    .refine((v) => normalizeBdPhone(v) !== null, { message: "invalid phone" })
    .transform((v) => normalizeBdPhone(v) as string),
});

export async function POST(req: Request) {
  const customer = await requireCustomerSession();
  if (customer === null) return unauthorized();
  const locale = await getRequestLocale();
  const msg = (m: BilingualMessage) => pickBilingual(locale, m);

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return errorResponse(
      "VALIDATION_ERROR",
      msg({
        bn: "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (01XXXXXXXXX)।",
        en: "Enter a valid Bangladeshi mobile number (01XXXXXXXXX).",
      }),
      400,
    );
  }
  const phone = parsed.data.phone;
  if (phone === customer.phone) {
    return errorResponse(
      "SAME_PHONE",
      msg({ bn: "এটাই আপনার বর্তমান নম্বর।", en: "That is already your current number." }),
      400,
    );
  }
  const clash = await prisma.customer.findUnique({
    where: { phone },
    select: { id: true },
  });
  if (clash && clash.id !== customer.id) {
    return errorResponse(
      "PHONE_EXISTS",
      msg({
        bn: "এই নম্বরে অন্য একটি অ্যাকাউন্ট আছে। সহায়তার জন্য দোকানে যোগাযোগ করুন।",
        en: "Another account already uses this number. Contact the store for help merging.",
      }),
      409,
    );
  }

  const { ip } = requestMeta(req);
  const rate = await checkRateLimit(`phone-change-req:${ip}:${phone}`, 5, 10 * 60 * 1000);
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
  const resend = await checkAuthOtpResend(phone, new Date(), PHONE_CHANGE_OTP_PURPOSE);
  if (!resend.allowed) {
    return errorResponse(
      resend.error === "COOLDOWN" ? "TOO_SOON" : "RATE_LIMITED",
      msg({
        bn: "নতুন কোড কিছুক্ষণ পরে চাইতে পারবেন।",
        en: "You can request a new code shortly.",
      }),
      429,
      { retryAfterSeconds: resend.retryAfterSeconds },
    );
  }

  const { otpId, code } = await issueAuthOtp(phone, PHONE_CHANGE_OTP_PURPOSE);
  const sms = await sendAuthOtpSms(otpId, code, locale);
  const verdict = await resolveAuthOtpDelivery();
  return NextResponse.json({
    data: { sent: sms.enqueued, expiresInSeconds: 600 },
    meta: {
      delivery: sms.enqueued ? "queued" : "queue-unavailable",
      ...(sms.enqueued ? {} : { smsReason: sms.reason }),
      deliveryMode: verdict.mode,
      smsProvider: verdict.provider,
    },
  });
}

export function GET() {
  return methodNotAllowed();
}
