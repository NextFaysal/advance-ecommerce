/**
 * Shared guard for the /api/v1/public/account/b2b/* routes (ADV-14).
 * Check order mirrors the B2B module guard (src/b2b/guard.ts):
 *   1. module.b2b_portal flag → 403 FEATURE_LOCKED (fail-closed)
 *   2. customer_session → 401 (requireCustomer from customer-auth)
 *   3. B2B profile by the session phone → 403 NOT_B2B_ACCOUNT
 *   4. trading routes only (W8 hardening): module.b2b must also be
 *      ON and the buyer APPROVED — see b2bTradingRefusal in
 *      src/b2b/flags.ts (split-flag trap, audit Medium #10; suspended
 *      / pending buyers, Medium #12). Read-only routes (dashboard,
 *      own quotations/orders) do NOT pass trading, so a suspended
 *      buyer still sees their status and history.
 * Every route re-runs this server-side; nothing trusts the client.
 */
import { NextResponse } from "next/server";
import { errorResponse, requireCustomer, unauthorized } from "@/customer-auth/http";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { checkRateLimit } from "@/lib/rate-limit";
import type { PublicCustomer } from "@/customer-auth/auth";
import type { B2bCustomer } from "@/b2b/types";
import {
  B2B_SUBMIT_RATE_MAX,
  B2B_SUBMIT_RATE_WINDOW_MS,
  b2bTradingRefusal,
  demoB2bFlags,
} from "@/b2b/flags";
import { getB2bProfileByPhone, isB2bPortalEnabled } from "@/b2b/portal";

export type B2bPortalGuard =
  | { ok: true; customer: PublicCustomer; profile: B2bCustomer }
  | { ok: false; response: NextResponse };

export async function requireB2bPortalCustomer(
  opts: { trading?: boolean } = {},
): Promise<B2bPortalGuard> {
  await ensureDbFeatureFlags().catch(() => {});
  if (!isB2bPortalEnabled()) {
    return {
      ok: false,
      response: errorResponse(
        "FEATURE_LOCKED",
        "Module is locked: module.b2b_portal is off. It is a paid add-on — enable the feature flag to use it.",
        403,
      ),
    };
  }
  const customer = await requireCustomer();
  if (customer === null) return { ok: false, response: unauthorized() };
  const profile = await getB2bProfileByPhone(customer.phone);
  if (profile === null) {
    return {
      ok: false,
      response: errorResponse(
        "NOT_B2B_ACCOUNT",
        "এই অ্যাকাউন্টের সঙ্গে কোনো B2B (পাইকারি) প্রোফাইল যুক্ত নেই। / This account has no B2B profile.",
        403,
      ),
    };
  }
  if (opts.trading) {
    const refusal = b2bTradingRefusal({
      adminOn: demoB2bFlags.isEnabled("module.b2b"),
      approvalStatus: profile.approvalStatus,
    });
    if (refusal) {
      return {
        ok: false,
        response: errorResponse(refusal.code, refusal.message, refusal.status, {
          approvalStatus: profile.approvalStatus,
        }),
      };
    }
  }
  return { ok: true, customer, profile };
}

/**
 * W8 (audit Medium #12): RFQ + bulk submissions share one fixed
 * window per B2B profile (src/lib/rate-limit.ts — Redis-backed,
 * memory fallback). Returns a 429 response when the buyer is over
 * the limit, null when the submission may proceed. Counts every
 * attempt that passed the guard, valid rows or not — malformed
 * flooding is exactly what this stops.
 */
export async function b2bSubmitRateLimitResponse(
  profileId: string,
): Promise<NextResponse | null> {
  const rate = await checkRateLimit(
    `b2b-submit:${profileId}`,
    B2B_SUBMIT_RATE_MAX,
    B2B_SUBMIT_RATE_WINDOW_MS,
  );
  if (rate.allowed) return null;
  const minutes = Math.max(1, Math.ceil(rate.retryAfterSeconds / 60));
  return NextResponse.json(
    {
      error: {
        code: "RATE_LIMITED",
        message: `অল্প সময়ে অনেকগুলো অনুরোধ পাঠানো হয়েছে — প্রায় ${minutes} মিনিট পর আবার চেষ্টা করুন। / Too many submissions in a short time — please try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`,
        details: { retryAfterSeconds: rate.retryAfterSeconds },
      },
    },
    { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
  );
}
