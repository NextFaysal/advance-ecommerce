/**
 * POST /api/v1/public/account/referral/bind — manual invite-code
 * entry (programme Phase 3). Body: { "code": "REF-XXXX-XXXX" }.
 *
 * Binds the SIGNED-IN customer as referee of the code's owner. All
 * guards are the domain's (bindReferralInTx via bindManualReferralCode):
 * module.loyalty flag, self/same-phone, once-only binding,
 * old-customer (prior delivered order), per-referrer velocity.
 * Errors are specific + bilingual so the account form can say
 * exactly why a code was refused. Rate-limited per customer so the
 * endpoint cannot be used to probe codes at scale.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  errorResponse,
  methodNotAllowed,
  requireCustomer,
  unauthorized,
} from "@/customer-auth/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { getRequestLocale } from "@/i18n/server";
import { pickBilingual, type BilingualMessage } from "@/i18n/public-error";
// Shared bind service lives with the account surface (see
// ../../loyalty/route.ts).
import {
  bindManualReferralCode,
  type ManualBindResult,
} from "../../../../../../(store)/account/loyalty-model";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ code: z.string().trim().min(1).max(32) });

const ERRORS: Record<Exclude<ManualBindResult, { ok: true }>["code"], { status: number; message: BilingualMessage }> = {
  LOYALTY_DISABLED: {
    status: 409,
    message: {
      bn: "রেফারেল প্রোগ্রামটি আপাতত বন্ধ আছে — এখন কোড বসানো যাবে না।",
      en: "The referral programme is currently paused — codes cannot be applied right now.",
    },
  },
  INVALID_CODE: {
    status: 400,
    message: {
      bn: "কোডটি সঠিক আকারে নেই — REF-XXXX-XXXX আকারে দিন।",
      en: "That code is not in the right format — enter it as REF-XXXX-XXXX.",
    },
  },
  CODE_NOT_FOUND: {
    status: 404,
    message: {
      bn: "এই কোডটি পাওয়া যায়নি — কোডটি আবার মিলিয়ে দেখুন।",
      en: "That code was not found — please check it and try again.",
    },
  },
  SELF_REFERRAL: {
    status: 400,
    message: {
      bn: "নিজের কোড নিজে ব্যবহার করা যায় না।",
      en: "You cannot use your own invite code.",
    },
  },
  ALREADY_BOUND: {
    status: 409,
    message: {
      bn: "আপনি ইতিমধ্যে একটি আমন্ত্রণে যুক্ত আছেন — কোড একবারই বসানো যায়।",
      en: "You are already linked to an invite — a code can be applied only once.",
    },
  },
  OLD_CUSTOMER: {
    status: 409,
    message: {
      bn: "আপনার আগেই ডেলিভারি সম্পন্ন অর্ডার আছে, তাই আমন্ত্রণ কোড এখন আর বসানো যাবে না।",
      en: "You already have a delivered order, so an invite code can no longer be applied.",
    },
  },
  VELOCITY_LIMIT: {
    status: 429,
    message: {
      bn: "এই কোডে আপাতত নতুন আমন্ত্রণ নেওয়া হচ্ছে না — কিছুদিন পর আবার চেষ্টা করুন।",
      en: "This code is not accepting new invites right now — please try again later.",
    },
  },
  BIND_FAILED: {
    status: 409,
    message: {
      bn: "কোডটি বসানো যায়নি — আবার চেষ্টা করুন।",
      en: "The code could not be applied — please try again.",
    },
  },
};

export async function POST(req: Request) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const locale = await getRequestLocale();
  const msg = (m: BilingualMessage) => pickBilingual(locale, m);

  const limit = await checkRateLimit(`referral-bind:${customer.id}`, 10, 3_600_000);
  if (!limit.allowed) {
    return errorResponse(
      "RATE_LIMITED",
      msg({
        bn: "অনেকবার চেষ্টা করা হয়েছে — কিছুক্ষণ পর আবার চেষ্টা করুন।",
        en: "Too many attempts — please try again in a little while.",
      }),
      429,
    );
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return errorResponse("INVALID_INPUT", msg(ERRORS.INVALID_CODE.message), 400);
  }

  const result = await bindManualReferralCode(
    { id: customer.id, phone: customer.phone },
    parsed.data.code,
  );
  if (!result.ok) {
    const err = ERRORS[result.code];
    return errorResponse(result.code, msg(err.message), err.status);
  }
  return NextResponse.json(
    { data: { bound: true }, meta: { db: "PRISMA" } },
    { status: 201 },
  );
}

export function GET() {
  return methodNotAllowed();
}
