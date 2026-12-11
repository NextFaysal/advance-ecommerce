/**
 * POST /api/v1/public/checkout/store-credit-quote — CRM W7.
 *
 * Read-only sizing for the checkout store-credit panel: the server
 * reports the signed-in customer's balance and caps the requested
 * amount at balance + the amount due the client previews. The
 * preview total is DISPLAY input only — order create re-sizes
 * against its own server-priced total and debits conditionally
 * inside the create transaction, so a stale/forged quote can never
 * spend credit that is not there.
 *
 * Ownership rule (loyalty precedent): only an authenticated
 * customer whose account phone matches the checkout phone sees a
 * balance. Guests / mismatched phones get an honest reason and NO
 * balance figure.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCustomer } from "@/customer-auth/http";
import { normalizeBdPhone } from "@/checkout/validation";
import { getStoreCreditView } from "@/customers/store-credit";
import { sizeStoreCreditApplication } from "@/customers/store-credit-math";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  phone: z.string().max(20).optional(),
  requestedPoisha: z.number().int().min(0).max(100_000_000).optional(),
  /** Client-previewed amount due (poisha) — display cap only. */
  duePoisha: z.number().int().min(0).max(1_000_000_000).optional(),
});

function json(data: Record<string, unknown>, status = 200) {
  return NextResponse.json({ data }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "unknown";
  const limit = await checkRateLimit(`store-credit-quote:${ip}`, 120, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "Too many quote requests." } },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid quote request." } },
      { status: 400 },
    );
  }
  const customer = await requireCustomer().catch(() => null);
  if (!customer) return json({ eligible: false, reason: "LOGIN_REQUIRED" });
  const phone = parsed.data.phone ? normalizeBdPhone(parsed.data.phone) : null;
  if (!phone) return json({ eligible: false, reason: "PHONE_REQUIRED" });
  if (customer.phone !== phone) return json({ eligible: false, reason: "PHONE_MISMATCH" });

  const view = await getStoreCreditView(customer.id, 1).catch(() => null);
  const balancePoisha = view?.balancePoisha ?? 0;
  const sized = sizeStoreCreditApplication({
    requestedPoisha: parsed.data.requestedPoisha ?? null,
    balancePoisha,
    orderTotalPoisha: parsed.data.duePoisha ?? Number.MAX_SAFE_INTEGER,
  });
  return json({
    eligible: balancePoisha > 0,
    reason: balancePoisha > 0 ? sized.cappedBy : "NO_BALANCE",
    balancePoisha,
    maxApplicablePoisha: sizeStoreCreditApplication({
      requestedPoisha: null,
      balancePoisha,
      orderTotalPoisha: parsed.data.duePoisha ?? Number.MAX_SAFE_INTEGER,
    }).appliedPoisha,
    quote: { requestedPoisha: parsed.data.requestedPoisha ?? null, appliedPoisha: sized.appliedPoisha, cappedBy: sized.cappedBy },
  });
}
