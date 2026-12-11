/**
 * POST /api/v1/public/account/me/phone/verify — finish a phone
 * change / placeholder attach (CRM W2). Body: { phone, code }.
 * The OTP (purpose "customer_phone_change", issued to the NEW
 * number) proves possession; uniqueness is re-checked at write
 * time. The current session survives; every OTHER session is
 * revoked (a phone change is a credential-grade event). Audited
 * with masked before/after. Returns a warning that phone-joined
 * B2B/reseller records may need staff to re-point them.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { maskPhone, normalizeBdPhone } from "@advance-ecommerce/validators";
import { checkRateLimit } from "@/lib/rate-limit";
import { writeAudit } from "@/lib/audit";
import { getRequestLocale } from "@/i18n/server";
import { PHONE_CHANGE_OTP_PURPOSE, verifyAuthOtp } from "@/customer-auth/otp";
import { hashCustomerSessionToken } from "@/customer-auth/auth";
import { revokeCustomerSessions } from "@/customer-auth/password";
import {
  customerSessionToken,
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
  code: z.string().regex(/^\d{6}$/),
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
        bn: "নম্বর ও ৬-সংখ্যার কোড সঠিকভাবে দিন।",
        en: "Enter the number and the 6-digit code correctly.",
      }),
      400,
    );
  }
  const { phone, code } = parsed.data;
  const { ip, userAgent } = requestMeta(req);
  const rate = await checkRateLimit(`phone-change-verify:${ip}:${phone}`, 10, 10 * 60 * 1000);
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

  const verified = await verifyAuthOtp(phone, code, PHONE_CHANGE_OTP_PURPOSE);
  if (!verified.ok) {
    return errorResponse(
      "OTP_INVALID",
      msg({
        bn: "কোডটি সঠিক নয় বা মেয়াদ শেষ। নতুন কোড চান।",
        en: "That code is wrong or expired. Request a new code.",
      }),
      400,
      { reason: verified.error, attemptsLeft: verified.attemptsLeft },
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

  const oldPhone = customer.phone;
  const attachedPlaceholder = oldPhone.startsWith("g:") || oldPhone.startsWith("fb:");
  await prisma.customer.update({
    where: { id: customer.id },
    data: { phone },
  });
  const currentToken = await customerSessionToken();
  const otherSessionsRevoked = await revokeCustomerSessions(
    customer.id,
    currentToken ? hashCustomerSessionToken(currentToken) : undefined,
  );
  await writeAudit({
    actorId: null,
    action: "customer.phone_changed",
    entityType: "Customer",
    entityId: customer.id,
    beforeJson: { phone: maskPhone(oldPhone) },
    afterJson: {
      phone: maskPhone(phone),
      source: "account-otp",
      attachedRealPhoneToSocialAccount: attachedPlaceholder,
      otherSessionsRevoked,
    },
    ip,
    userAgent,
  });

  return NextResponse.json({
    data: { phoneMasked: maskPhone(phone), otherSessionsRevoked },
    warning: msg({
      bn: "নম্বর বদলে গেছে। B2B/রিসেলার রেকর্ড নম্বর দিয়ে যুক্ত থাকে — সেগুলো থাকলে দোকানকে জানান।",
      en: "Phone changed. B2B/reseller records join by phone — tell the store if you have any so they can be re-pointed.",
    }),
  });
}

export function GET() {
  return methodNotAllowed();
}
