import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { maskPhone, normalizeBdPhone } from "@/checkout/validation";
import { checkRateLimit } from "@/lib/rate-limit";
import { isVendorPortalEnabled } from "@/vendors/portal-auth";
import { beginVendorLogin, defaultVendorOtpStore, VENDOR_OTP_TTL_MS } from "@/vendors/portal-otp";

// Vendor portal login, step 1 (ADV-13) — request a one-time code.
// The Vendor record carries no password/code credential, so the code
// IS the credential check: issued hash-only by portal-otp.ts and
// delivered over the sms-send queue. "delivery: queued" means the
// SMS job sits in Redis for the worker — never "sent" (see
// portal-otp.ts header for the full delivery chain).
//
// ENUMERATION DISCIPLINE (audit wave D, item 12): unlike the
// reseller login — where status is only revealed AFTER the PIN
// credential itself matched — this endpoint runs BEFORE any
// credential exists, so its response must not reveal whether the
// phone belongs to a vendor or what that vendor's status is. Every
// outcome that depends on the phone's vendor record (unknown number,
// not a vendor, pending/suspended/rejected vendor, valid vendor)
// returns the SAME 200 + body shape; an OTP is actually issued and
// queued only in the valid case. Responses that reveal nothing about
// the number stay distinct: feature locked (install-wide), invalid
// phone format, per-phone rate limit / resend cooldown (keyed by
// the number itself, identical for vendor and non-vendor alike),
// and OTP-service unavailable.
export const dynamic = "force-dynamic";

/** The one outward response for every vendor-record-dependent
 *  outcome — byte-identical apart from the caller's own masked
 *  phone. The generic case reports delivery "queued": the field
 *  here means "request accepted — if this number belongs to an
 *  active vendor, a code has been queued for it", the standard
 *  anti-enumeration reading (the login form's copy keys off this
 *  value, so any other value would re-open the enumeration channel
 *  through the UI text as well). The one residual divergence is a
 *  VALID vendor whose enqueue genuinely fails (install-wide queue
 *  outage): that case keeps its honest "not-queued" so a real
 *  customer is told to retry — it reveals nothing except during an
 *  outage that affects every valid number at once. */
function acceptedResponse(phone: string, delivery: string, otpStoreBackend: string) {
  return NextResponse.json({
    data: {
      requested: true,
      phoneMasked: maskPhone(phone),
      expiresInSeconds: Math.floor(VENDOR_OTP_TTL_MS / 1000),
    },
    meta: {
      delivery,
      deliveryNote:
        "SMS job queued for the worker; actual delivery runs through the platform SMS adapter (simulated until a live SMS provider is connected in Admin > Settings).",
      otpStore: otpStoreBackend,
    },
  });
}

export async function POST(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  if (!isVendorPortalEnabled()) {
    return NextResponse.json(
      { error: { code: "FEATURE_LOCKED", message: "Vendor portal is locked for this install (module.vendor_portal is OFF)." } },
      { status: 403 },
    );
  }
  const body = (await req.json().catch(() => ({}))) as { phone?: unknown };
  const phone = typeof body.phone === "string" ? normalizeBdPhone(body.phone) : null;
  if (!phone) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "সঠিক মোবাইল নম্বর দিন (01[3-9]XXXXXXXX)।" } },
      { status: 400 },
    );
  }
  // The limiter bucket MUST NOT be `vendor-login-otp:<phone>`: that is
  // the OTP challenge store's own Redis key (portal-otp.ts), and
  // checkRateLimit INCRs its key verbatim — INCR on the challenge's
  // JSON value errored and silently degraded this limiter to the
  // per-process memory fallback (RBAC cleanup follow-up). Keep the
  // two namespaces separate.
  const limit = await checkRateLimit(`vendor-login-otp-rate:${phone}`, 5, 10 * 60 * 1000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "অনেকবার চেষ্টা হয়েছে — কিছুক্ষণ পরে আবার চেষ্টা করুন।" } },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }
  const result = await beginVendorLogin(phone);
  if (!result.ok) {
    switch (result.error) {
      case "VENDOR_NOT_FOUND":
      case "VENDOR_NOT_ACTIVE":
        // Generic acceptance (item 12): identical status + body to
        // the valid-vendor response; NO code was issued or queued.
        // The store backend label is the install-wide constant from
        // the default store, not a fact about this number.
        return acceptedResponse(phone, "queued", defaultVendorOtpStore().backend);
      case "COOLDOWN":
      case "RATE_LIMITED":
        return NextResponse.json(
          { error: { code: result.error, message: "কিছুক্ষণ পরে আবার কোড চান।" } },
          { status: 429, headers: { "retry-after": String(result.retryAfterSeconds) } },
        );
      case "UNAVAILABLE":
        return NextResponse.json(
          { error: { code: "OTP_UNAVAILABLE", message: "এখন কোড পাঠানো যাচ্ছে না — কিছুক্ষণ পরে আবার চেষ্টা করুন।" } },
          { status: 503 },
        );
    }
  }
  return acceptedResponse(
    phone,
    result.delivery.enqueued ? "queued" : "not-queued",
    result.otpStoreBackend,
  );
}
