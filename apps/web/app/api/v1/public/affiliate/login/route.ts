import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { maskPhone, normalizeBdPhone } from "@/checkout/validation";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  AFFILIATE_SESSION_COOKIE,
  AFFILIATE_SESSION_TTL_MS,
  affiliateSessionCookieOptions,
  createAffiliateSessionToken,
  isAffiliatePortalAuthConfigured,
  verifyPortalPin,
} from "@/loyalty/affiliate-portal-auth";
import { affiliateError } from "../../../../../(store)/affiliate/_portal-lib";

// Affiliate portal login (Phase 6) — phone + portal PIN, mirroring
// the reseller login. The PIN is admin-set (Phase 2 SET_PIN); the
// public ?aff= code never authenticates; no PIN set = fail closed.
// Only ACTIVE partners sign in. NOT flag-gated: while module.loyalty
// is OFF a partner must still reach existing balances/payouts
// (flag policy in _portal-lib). Rate-limited per phone + per IP.
// Errors never reveal WHICH part failed — status is only
// distinguished once the credential itself matched.

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!isAffiliatePortalAuthConfigured()) {
    return affiliateError(
      "PORTAL_NOT_CONFIGURED",
      "পোর্টাল লগইন এই স্টোরে এখনো চালু হয়নি — স্টোরে যোগাযোগ করুন।",
      "Portal login is not configured on this install.",
      503,
    );
  }
  const body = (await req.json().catch(() => ({}))) as { phone?: unknown; pin?: unknown };
  const phone = typeof body.phone === "string" ? normalizeBdPhone(body.phone) : null;
  const pin = typeof body.pin === "string" ? body.pin : "";
  if (!phone || !pin) {
    return affiliateError(
      "INVALID_INPUT",
      "সঠিক মোবাইল নম্বর ও আপনার পোর্টাল পিন দিন।",
      "Enter a valid mobile number and your portal PIN.",
      400,
    );
  }
  const ip =
    (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0]?.trim() || "unknown";
  const [phoneLimit, ipLimit] = await Promise.all([
    checkRateLimit(`affiliate-login:${phone}`, 5, 10 * 60 * 1000),
    checkRateLimit(`affiliate-login-ip:${ip}`, 20, 10 * 60 * 1000),
  ]);
  if (!phoneLimit.allowed || !ipLimit.allowed) {
    const retryAfterSeconds = Math.max(
      phoneLimit.retryAfterSeconds ?? 0,
      ipLimit.retryAfterSeconds ?? 0,
    );
    return NextResponse.json(
      {
        error: {
          code: "RATE_LIMITED",
          message: "অনেকবার চেষ্টা হয়েছে — কিছুক্ষণ পরে আবার চেষ্টা করুন।",
          messageEn: "Too many attempts — please try again later.",
        },
      },
      { status: 429, headers: { "retry-after": String(retryAfterSeconds) } },
    );
  }

  const row = await prisma.affiliatePartner.findUnique({
    where: { phone },
    select: { id: true, name: true, phone: true, status: true, deletedAt: true, portalPinHash: true },
  }).catch(() => null);
  // verifyPortalPin fails closed on a NULL hash: no PIN set = no
  // login, indistinguishable from a wrong PIN to the caller.
  if (!row || row.deletedAt || !verifyPortalPin(row.portalPinHash, pin)) {
    return affiliateError(
      "INVALID_CREDENTIALS",
      "মোবাইল নম্বর বা পিন মেলেনি।",
      "Mobile number or PIN did not match.",
      401,
    );
  }
  if (row.status !== "ACTIVE") {
    return affiliateError(
      "PARTNER_NOT_ACTIVE",
      "আপনার অ্যাফিলিয়েট অ্যাকাউন্ট এখনো সক্রিয় নয় — স্টোরের সাথে যোগাযোগ করুন।",
      "Your affiliate account is not active yet — please contact the store.",
      403,
    );
  }
  const token = await createAffiliateSessionToken(row.id);
  if (!token) {
    return affiliateError(
      "PORTAL_NOT_CONFIGURED",
      "পোর্টাল লগইন এই স্টোরে এখনো চালু হয়নি — স্টোরে যোগাযোগ করুন।",
      "Portal login is not configured on this install.",
      503,
    );
  }
  const res = NextResponse.json({
    data: { partner: { id: row.id, name: row.name, phoneMasked: maskPhone(row.phone) } },
    meta: { persistence: "database" },
  });
  res.cookies.set(
    AFFILIATE_SESSION_COOKIE,
    token,
    affiliateSessionCookieOptions(Math.floor(AFFILIATE_SESSION_TTL_MS / 1000)),
  );
  return res;
}
