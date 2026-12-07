import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { prisma } from "@advance-ecommerce/db";
import { maskPhone, normalizeBdPhone } from "@/checkout/validation";
import { checkRateLimit } from "@/lib/rate-limit";
import { isResellerPortalEnabled } from "@/reseller/flags";
import {
  createResellerSessionToken,
  isPortalAuthConfigured,
  resellerSessionCookieOptions,
  RESELLER_SESSION_COOKIE,
  RESELLER_SESSION_TTL_MS,
  verifyPortalPin,
} from "@/reseller/portal-auth";

// Reseller portal login (ADV-12; credential replaced in audit wave
// F1b, 2026-12-07) — phone + portal PIN. The PIN exists only as a
// scrypt hash on the Reseller row (portalPinHash), set/reset by an
// admin from the resellers panel. The public attribution code NO
// LONGER authenticates: it travels in ?ref= share links, so it can
// identify a reseller but never prove identity. A reseller with no
// PIN set cannot log in (fail closed) until an admin sets one.
// Only ACTIVE resellers can sign in. Rate-limited per phone via the
// shared limiter. Errors never reveal WHICH part failed (phone vs
// PIN vs missing PIN vs status is only distinguished once the
// credential itself matched).
export const dynamic = "force-dynamic";

function locked() {
  return NextResponse.json(
    { error: { code: "FEATURE_LOCKED", message: "Reseller portal is locked for this install (module.reseller_portal is OFF)." } },
    { status: 403 },
  );
}

export async function POST(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  if (!isResellerPortalEnabled()) return locked();
  if (!isPortalAuthConfigured()) {
    return NextResponse.json(
      { error: { code: "PORTAL_NOT_CONFIGURED", message: "Portal login is not configured on this install." } },
      { status: 503 },
    );
  }
  const body = (await req.json().catch(() => ({}))) as { phone?: unknown; pin?: unknown };
  const phone = typeof body.phone === "string" ? normalizeBdPhone(body.phone) : null;
  const pin = typeof body.pin === "string" ? body.pin : "";
  if (!phone || !pin) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "সঠিক মোবাইল নম্বর ও আপনার পোর্টাল পিন দিন।" } },
      { status: 400 },
    );
  }
  const limit = await checkRateLimit(`reseller-login:${phone}`, 5, 10 * 60 * 1000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "অনেকবার চেষ্টা হয়েছে — কিছুক্ষণ পরে আবার চেষ্টা করুন।" } },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }
  const row = await prisma.reseller.findUnique({
    where: { phone },
    select: { id: true, name: true, phone: true, status: true, portalPinHash: true },
  });
  // verifyPortalPin fails closed on a NULL hash: no PIN set = no
  // login, indistinguishable from a wrong PIN to the caller.
  if (!row || !verifyPortalPin(row.portalPinHash, pin)) {
    return NextResponse.json(
      { error: { code: "INVALID_CREDENTIALS", message: "মোবাইল নম্বর বা পিন মেলেনি।" } },
      { status: 401 },
    );
  }
  if (row.status !== "ACTIVE") {
    return NextResponse.json(
      { error: { code: "RESELLER_NOT_ACTIVE", message: "আপনার রিসেলার অ্যাকাউন্ট এখনো সক্রিয় নয় — স্টোরের সাথে যোগাযোগ করুন।" } },
      { status: 403 },
    );
  }
  const token = await createResellerSessionToken(row.id);
  if (!token) {
    return NextResponse.json(
      { error: { code: "PORTAL_NOT_CONFIGURED", message: "Portal login is not configured on this install." } },
      { status: 503 },
    );
  }
  const res = NextResponse.json({
    data: { reseller: { id: row.id, name: row.name, phoneMasked: maskPhone(row.phone) } },
    meta: { persistence: "database" },
  });
  res.cookies.set(
    RESELLER_SESSION_COOKIE,
    token,
    resellerSessionCookieOptions(Math.floor(RESELLER_SESSION_TTL_MS / 1000)),
  );
  return res;
}
