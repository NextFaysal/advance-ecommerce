/**
 * Upay browser callbacks — ADV-4 remainder (doc 22).
 *
 * GET|POST /api/v1/public/payments/upay/callback?result=success|fail|cancel
 *
 * Mirrors the SSLCommerz callback contract exactly: the browser
 * parameters are NEVER trusted — on result=success the handler
 * resolves the persisted attempt by our invoice id (the attempt id,
 * carried as invoice_id / tran_id) and confirms through the
 * gateway's own verify(), which queries Upay server-side and checks
 * invoice + status + EXACT amount against the attempt. On
 * fail/cancel the browser signal alone moves NO state (audit wave
 * D, item 10): verify() is consulted server-side first and only its
 * provider-backed verdict may resolve the attempt — see the tail
 * of handle() below. Every outcome ends in a 303 redirect to /track,
 * where the customer sees the order's real persisted payment state.
 *
 * ⚠️ The callback parameter spellings follow the SSLCommerz pattern
 * + the grounded Upay facts (invoice-keyed); like every Upay wire
 * detail they are UNVERIFIED against Upay's official merchant API
 * document — see src/integrations/upay/provider-http.ts. The
 * verify() confirmation rule is what protects the money either way:
 * a callback whose parameters do not resolve to a server-side
 * gateway record confirms nothing.
 */
import { NextResponse } from "next/server";
import { buildConfiguredPaymentGatewayFromSettings } from "@/payments/live-gateways";
import { prismaLivePaymentStore } from "@/payments/live-store";
import { UpayError } from "@/integrations/upay";

export const dynamic = "force-dynamic";

function trackRedirect(req: Request, outcome: "success" | "failed" | "cancelled" | "pending") {
  const url = new URL("/track", req.url);
  url.searchParams.set("payment", outcome);
  return NextResponse.redirect(url, { status: 303 });
}

async function readParams(req: Request): Promise<URLSearchParams> {
  const params = new URLSearchParams(new URL(req.url).search);
  if (req.method === "POST") {
    const text = await req.text().catch(() => "");
    for (const [key, value] of new URLSearchParams(text)) {
      if (!params.has(key)) params.set(key, value);
    }
  }
  return params;
}

async function handle(req: Request) {
  const params = await readParams(req);
  const result = params.get("result") ?? "fail";
  const invoiceId = params.get("invoice_id") ?? params.get("tran_id") ?? params.get("invoiceId");
  if (!invoiceId) return trackRedirect(req, "failed");

  const attempt = await prismaLivePaymentStore.findAttemptById(invoiceId).catch(() => null);
  if (!attempt || attempt.method !== "upay") return trackRedirect(req, "failed");
  if (
    attempt.status === "PAID" ||
    attempt.status === "PARTIALLY_REFUNDED" ||
    attempt.status === "REFUNDED"
  ) {
    return trackRedirect(req, "success");
  }

  if (result === "success") {
    const gateway = await buildConfiguredPaymentGatewayFromSettings("upay").catch(() => null);
    if (!gateway) return trackRedirect(req, "failed");
    try {
      const verified = await gateway.verify({
        paymentAttemptId: attempt.attemptId,
        gatewayTransactionId: params.get("trx_id") ?? attempt.attemptId,
        idempotencyKey: `upay-callback:${attempt.attemptId}`,
      });
      return trackRedirect(req, verified.status === "PAID" ? "success" : "failed");
    } catch (error) {
      // A definitive provider verdict (invoice/amount mismatch)
      // reads as failed; a transient gateway/network problem reads
      // as pending — the order itself stays UNPAID and the IPN can
      // still confirm it.
      if (error instanceof UpayError && (error.code === "NETWORK" || error.code.startsWith("HTTP_"))) {
        return trackRedirect(req, "pending");
      }
      return trackRedirect(req, "failed");
    }
  }

  // fail / cancel: a BROWSER-ONLY signal (audit wave D, item 10).
  // This route is unauthenticated and the invoice id (= the attempt
  // id) is the only identifier, so the browser signal alone must
  // never kill the attempt. Per-gateway choice: Upay verify() IS a
  // safe server-side query-by-invoice — keyed by OUR invoice id,
  // never by anything the browser supplied — so ask the provider
  // before recording anything. verify() records FAILED only when
  // Upay's own record says the payment failed (and PAID when it
  // says success with the exact amount — the browser signal was
  // wrong or raced); it throws on pending/unknown/network outcomes,
  // and then the attempt stays UNPAID for a later IPN/callback to
  // resolve. Gateway not configured => no verdict exists => the
  // attempt is likewise left untouched. Either way the customer
  // still lands on the honest failed/cancelled track page; only an
  // unverified state transition is withheld.
  const failGateway = await buildConfiguredPaymentGatewayFromSettings("upay").catch(() => null);
  if (failGateway) {
    try {
      const verified = await failGateway.verify({
        paymentAttemptId: attempt.attemptId,
        gatewayTransactionId: params.get("trx_id") ?? attempt.attemptId,
        idempotencyKey: `upay-callback-fail:${attempt.attemptId}`,
      });
      if (verified.status === "PAID") return trackRedirect(req, "success");
      // verified FAILED: recorded by verify() from the provider's
      // own record — fall through to the honest outcome page.
    } catch {
      // No provider-verified failure (pending / unknown / network /
      // amount mismatch): the attempt stays UNPAID. Definitive
      // mismatch verdicts are recorded FAILED inside verify()
      // before it throws; everything else is left for the IPN.
    }
  }
  return trackRedirect(req, result === "cancel" ? "cancelled" : "failed");
}

export const GET = handle;
export const POST = handle;
