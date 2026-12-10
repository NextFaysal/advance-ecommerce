import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  AFFILIATE_SESSION_COOKIE,
  AFFILIATE_SESSION_TTL_MS,
  affiliateSessionCookieOptions,
  createAffiliateSessionToken,
  hashPortalPin,
  isValidPortalPin,
  verifyPortalPin,
} from "@/loyalty/affiliate-portal-auth";
import {
  AFF_ERR,
  affiliateError,
  auditAffiliatePortal,
  requireAffiliate,
} from "../../../../../(store)/affiliate/_portal-lib";

// Affiliate portal PIN change (Phase 6) — current PIN required.
// Bumps sessionVersion so every OTHER outstanding session dies
// immediately, then reissues this session's cookie stamped with
// the new version. Audited without ever recording PIN values.
// Rate-limited per partner (current-PIN guessing).

export const dynamic = "force-dynamic";

const postSchema = z.object({
  currentPin: z.string().min(1).max(16),
  newPin: z.string().min(1).max(16),
});

export async function POST(req: Request) {
  const gate = await requireAffiliate();
  if (!gate.ok) return gate.response;
  const parsed = postSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return AFF_ERR.invalid();
  const { currentPin, newPin } = parsed.data;

  const limit = await checkRateLimit(`affiliate-pin-change:${gate.partnerId}`, 5, 10 * 60 * 1000);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: {
          code: "RATE_LIMITED",
          message: "অনেকবার চেষ্টা হয়েছে — কিছুক্ষণ পরে আবার চেষ্টা করুন।",
          messageEn: "Too many attempts — please try again later.",
        },
      },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }
  if (!verifyPortalPin(gate.partner.portalPinHash, currentPin)) {
    return affiliateError(
      "CURRENT_PIN_MISMATCH",
      "বর্তমান পিন মেলেনি।",
      "Current PIN did not match.",
      401,
    );
  }
  if (!isValidPortalPin(newPin) || newPin === currentPin) {
    return affiliateError(
      "INVALID_PIN",
      "নতুন পিন ৪–৮ সংখ্যার হতে হবে এবং বর্তমান পিন থেকে আলাদা হতে হবে।",
      "The new PIN must be 4–8 digits and different from the current PIN.",
      400,
    );
  }

  try {
    const updated = await prisma.affiliatePartner.update({
      where: { id: gate.partnerId },
      data: { portalPinHash: hashPortalPin(newPin), sessionVersion: { increment: 1 } },
      select: { sessionVersion: true },
    });
    const auditRecorded = await auditAffiliatePortal({
      action: "loyalty.affiliate.portal_pin.change",
      entityType: "AffiliatePartner",
      entityId: gate.partnerId,
      partnerId: gate.partnerId,
      before: { portalPinSet: true },
      after: { portalPinSet: true, sessionsRevoked: true },
      reason: "Affiliate partner changed their portal PIN; other portal sessions revoked.",
      req,
    });
    const res = NextResponse.json({
      data: { pinChanged: true, auditRecorded },
      meta: { persistence: "database" },
    });
    const token = await createAffiliateSessionToken(gate.partnerId, Date.now(), {
      sessionVersionOverride: updated.sessionVersion,
    });
    if (token) {
      res.cookies.set(
        AFFILIATE_SESSION_COOKIE,
        token,
        affiliateSessionCookieOptions(Math.floor(AFFILIATE_SESSION_TTL_MS / 1000)),
      );
    }
    return res;
  } catch {
    return AFF_ERR.dbNotReady();
  }
}
