/**
 * Abandoned-checkout capture — POST /api/v1/public/checkout/capture
 * (wave 22, doc 17 batch O4).
 *
 * The storefront checkout posts { sessionKey, phone, name?, items,
 * address? } once a valid BD phone is typed and the cart is non-empty
 * (debounced + a pagehide send). The service snapshots CATALOG prices
 * server-side and upserts one AbandonedCheckout row per session.
 *
 * Privacy by design: the response carries only the capture id + its
 * status (never the phone, never item prices), and there is NO public
 * GET for captures. Rate-limited per (phone + IP) through the shared
 * Redis-backed limiter (src/checkout/rate-limit.ts).
 */
import { NextResponse } from "next/server";
import {
  AbandonedError,
  abandonedCaptureRateKey,
  captureAbandonedCheckout,
  captureAbandonedSchema,
} from "@/checkout/abandoned";
import { checkAbandonedCaptureRateLimit } from "@/checkout/rate-limit";
import { getRequestLocale } from "@/i18n/server";
import { normalizeLocale, type Locale } from "@/i18n/locale";
import { pickBilingual } from "@/i18n/public-error";
import { formatValidationIssues } from "@/checkout/validation-messages";

function err(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);

  // Wave L5 (audit 03 F5): this route's messages follow the request
  // locale — the client-sent locale when present, else
  // getRequestLocale() (visitor cookie → store default).
  const locale: Locale =
    normalizeLocale((body as { locale?: unknown } | null)?.locale) ?? (await getRequestLocale());

  const rawPhone =
    typeof body === "object" && body !== null && typeof (body as { phone?: unknown }).phone === "string"
      ? ((body as { phone: string }).phone)
      : "";
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const limit = await checkAbandonedCaptureRateLimit(abandonedCaptureRateKey(rawPhone, ip));
  if (!limit.allowed) {
    return err(
      "RATE_LIMITED",
      pickBilingual(locale, {
        bn: "অনেকবার চেষ্টা করা হয়েছে — কিছুক্ষণ পরে আবার চেষ্টা করুন।",
        en: "Too many attempts — please retry shortly.",
      }),
      429,
      { retryAfterSeconds: limit.retryAfterSeconds },
    );
  }

  const parsed = captureAbandonedSchema.safeParse(body);
  if (!parsed.success) {
    return err(
      "VALIDATION_ERROR",
      pickBilingual(locale, { bn: "ক্যাপচারের তথ্য সঠিক নয়।", en: "Capture input invalid." }),
      400,
      formatValidationIssues(parsed.error.issues, locale),
    );
  }

  try {
    // Language wave L1: the client-sent active locale, else this
    // request's resolved locale (cookie override → store default).
    const result = await captureAbandonedCheckout({
      ...parsed.data,
      locale: parsed.data.locale ?? (await getRequestLocale()),
    });
    return NextResponse.json(
      { data: { id: result.id, status: result.status } },
      { status: 200 },
    );
  } catch (e) {
    if (e instanceof AbandonedError) {
      return err(e.code, e.message, e.status, e.details);
    }
    throw e;
  }
}

export function GET() {
  return err("METHOD_NOT_ALLOWED", "Captures are write-only from the storefront.", 405);
}
