/**
 * GET|POST /api/v1/public/pay/[token] — public payment link. Agent 19.
 *
 * The token in the path is the ONLY credential and the ONLY lookup key:
 * it is hashed and looked up by hash (resolvePayLink). A link id is never
 * accepted here, and neither the token nor its hash ever appears in a
 * response.
 *
 * POST dispatches through initiateLinkPay (wave 2C): when the payer's
 * chosen gateway is configured + LIVE in Settings, this starts a REAL
 * payment on that gateway for exactly the link's amount — the response
 * says so (data.live === true, meta.sandbox === false) and carries the
 * gateway's own hosted-checkout URL. When the gateway is not
 * configured/live, POST keeps the SANDBOX simulation (Agent 9 gateway)
 * and the response is labelled unmistakably (data.sandbox === true +
 * a bn/en warning). This route NEVER marks the link paid: paid state
 * arrives only via settlePaymentLinkForAttempt() after the gateway's
 * server-side verification (src/bd/payment-link-settle.ts). Expired /
 * cancelled / already-paid links refuse initiation (409 below, via
 * isPayable + the active-status re-check inside initiateLinkPay).
 *
 * Persistence is the DB-backed payment_links table (DB swap 2026-10-24;
 * meta.source says "database").
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeBdPhone } from "@advance-ecommerce/validators";
import {
  ensureDemoPaymentLink,
  initiateLinkPay,
  listLiveLinkMethods,
  resolvePayLink,
} from "@/storefront-ux/pay-link-view";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { PAY_LINK_STRINGS } from "@/storefront-ux/pay-link-strings";

// Live data only: never prerender/cache this GET at build time.
export const dynamic = "force-dynamic";

const payBodySchema = z.object({
  method: z.enum(["bkash", "nagad", "sslcommerz"]),
  phone: z.string().min(11).max(15),
});

export async function GET(_req: Request, { params }: { params: { token: string } }) {
  await ensureDemoPaymentLink();
  // Doc 30: the view's labels follow the request locale (cookie
  // override, else store default) — same resolution as the pay page.
  const locale = await getRequestLocale();
  const resolved = await resolvePayLink(params.token, new Date(), locale);
  if (!resolved.ok) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: pick(locale, PAY_LINK_STRINGS).payApiNotFound } },
      { status: 404 },
    );
  }
  // meta.sandbox describes what a POST would do right now: sandbox
  // simulation only while NO payable method is live (wave 2C).
  const liveMethods = await listLiveLinkMethods().catch(() => []);
  return NextResponse.json({
    data: { link: resolved.view, liveMethods },
    meta: { source: "database", sandbox: liveMethods.length === 0 },
  });
}

export async function POST(req: Request, { params }: { params: { token: string } }) {
  await ensureDemoPaymentLink();
  const locale = await getRequestLocale();
  const s = pick(locale, PAY_LINK_STRINGS);
  const resolved = await resolvePayLink(params.token, new Date(), locale);
  if (!resolved.ok) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: s.payApiNotFound } },
      { status: 404 },
    );
  }
  if (!resolved.view.isPayable) {
    return NextResponse.json(
      { error: { code: "LINK_NOT_PAYABLE", message: resolved.view.statusLabelBn } },
      { status: 409 },
    );
  }
  const parsed = payBodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: s.payApiMethodPhone, details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const phone = normalizeBdPhone(parsed.data.phone);
  if (!phone) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: s.payApiPhoneInvalid } },
      { status: 400 },
    );
  }
  try {
    const result = await initiateLinkPay(
      resolved.record,
      {
        method: parsed.data.method,
        customerPhone: phone,
        baseUrl: new URL(req.url).origin,
      },
      locale,
    );
    if (!result.ok) {
      // not_payable = the link's state changed under us (expired /
      // cancelled / paid between resolve and initiation) -> 409.
      // gateway = the live gateway refused or failed -> 502.
      if (result.reason === "not_payable") {
        return NextResponse.json({ error: { code: "LINK_NOT_PAYABLE", message: result.error } }, { status: 409 });
      }
      return NextResponse.json({ error: { code: "PAYMENT_INIT_FAILED", message: result.error } }, { status: 502 });
    }
    return NextResponse.json({
      data: result,
      meta: { source: "database", sandbox: result.sandbox, live: result.live },
    });
  } catch {
    return NextResponse.json(
      { error: { code: "PAYMENT_INIT_FAILED", message: s.payApiStartFailed } },
      { status: 502 },
    );
  }
}
