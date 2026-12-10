/**
 * Language wave L5 (audit 03 F5) — the ONE convention for
 * customer-facing errors on public API routes.
 *
 * Before this module, public routes followed three inconsistent
 * conventions (locale-resolved, Bangla-only, English-only, plus dual
 * "bn / en" strings in a single message). The model implementation
 * was the order-tracking route (app/api/v1/public/track/route.ts):
 * resolve the request locale once via getRequestLocale() (visitor
 * `ae-locale` cookie → store default), then pick the message in that
 * locale. This helper generalises exactly that pattern:
 *
 *   const locale = await getRequestLocale();
 *   return publicError(locale, "VALIDATION_ERROR", {
 *     bn: "…", en: "…",
 *   }, 400, details);
 *
 * or, when the route does not otherwise need the locale:
 *
 *   return requestPublicError("NOT_FOUND", { bn: "…", en: "…" }, 404);
 *
 * The response shape is the platform's standard error envelope —
 * { error: { code, message, details? } } — identical to the local
 * errorResponse helpers it replaces, so existing clients keep
 * working; only the message language changes. New public routes
 * should use this helper for every customer-visible message, and
 * existing routes migrate incrementally (L5 migrated: public orders
 * + capture, account me / OTP request / OTP verify / tickets,
 * contact, product reviews).
 */
import { NextResponse } from "next/server";
import { getRequestLocale } from "./server";
import type { Locale } from "./locale";

/** A customer-visible message authored in both storefront languages. */
export interface BilingualMessage {
  bn: string;
  en: string;
}

/** Pick the active locale's half of a bilingual message. */
export function pickBilingual(locale: Locale, message: BilingualMessage): string {
  return locale === "bn" ? message.bn : message.en;
}

/**
 * Build a localized public error response when the caller has
 * already resolved the request locale (the track-route pattern:
 * resolve once, reuse for every message the route returns).
 */
export function publicError(
  locale: Locale,
  code: string,
  message: BilingualMessage,
  status: number,
  details?: unknown,
): NextResponse {
  return NextResponse.json(
    { error: { code, message: pickBilingual(locale, message), details } },
    { status },
  );
}

/**
 * Convenience form: resolves the request locale itself
 * (getRequestLocale — visitor cookie override → store default) and
 * returns the localized error. Use `publicError` instead when the
 * handler already holds the locale.
 */
export async function requestPublicError(
  code: string,
  message: BilingualMessage,
  status: number,
  details?: unknown,
): Promise<NextResponse> {
  const locale = await getRequestLocale();
  return publicError(locale, code, message, status, details);
}
