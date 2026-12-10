/**
 * POST /api/v1/public/checkout/shipping-quote — live shipping quote
 * for the checkout page (programme Phase 5).
 *
 * The page re-quotes whenever the district, delivery/pickup choice
 * or cart changes, so the summary (and the per-seller breakdown)
 * always shows what order create will charge. Everything is
 * re-derived server-side exactly as create derives it: variant
 * price/weight from DB snapshots (client prices/weights/shipping
 * are never read), vendor attribution from APPROVED listings of
 * ACTIVE vendors, zone from the district, rates from Settings.
 * With module.multi_vendor ON + marketplace.shippingMode
 * PER_VENDOR the response carries one parcel per seller (+ house)
 * and shippingPoisha is their sum; PER_ORDER / flag OFF returns
 * the historical single quote with one synthetic parcel.
 *
 * Read-only and PII-free (variant ids + district only), so no auth;
 * rate-limited per IP like the loyalty quote. Unknown variants are
 * excluded and reported in unknownVariantIds — the page must not
 * present a partial quote as the total (order create refuses such
 * a cart outright).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { quoteCheckoutShipping } from "@/checkout/vendor-shipping";
import { getVariantSnapshots } from "@/orders/repository";
import { lineTotalPoisha, qtyToMilli, QTY_MILLI, roundHalfUpDiv } from "@/lib/quantity";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const quoteBodySchema = z.object({
  items: z
    .array(
      z.object({
        variantId: z.string().min(1).max(64),
        quantity: z.number().positive().max(100_000),
      }),
    )
    .min(1)
    .max(100),
  district: z.string().max(64).optional(),
  shippingMethod: z.enum(["inside_dhaka", "outside_dhaka", "pickup"]).optional(),
});

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "unknown";
  const limit = await checkRateLimit(`shipping-quote:${ip}`, 120, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "Too many quote requests." } },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const parsed = quoteBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid quote request." } },
      { status: 400 },
    );
  }
  const body = parsed.data;

  const snapshots = await getVariantSnapshots(body.items.map((i) => i.variantId));
  const unknownVariantIds: string[] = [];
  const lines = [];
  for (const item of body.items) {
    const server = snapshots.get(item.variantId);
    if (!server) {
      unknownVariantIds.push(item.variantId);
      continue;
    }
    lines.push({
      variantId: item.variantId,
      subtotalPoisha: lineTotalPoisha(server.unitPricePoisha, item.quantity),
      // Same per-line weight rounding as order create.
      weightGrams: roundHalfUpDiv(server.weightGrams * qtyToMilli(item.quantity), QTY_MILLI),
    });
  }

  const quote = await quoteCheckoutShipping({
    district: body.district ?? "",
    shippingMethod: body.shippingMethod ?? "outside_dhaka",
    lines,
  });

  return NextResponse.json(
    {
      data: {
        mode: quote.mode,
        perVendorApplied: quote.perVendorApplied,
        shippingPoisha: quote.shippingPoisha,
        codFeePoisha: quote.codFeePoisha,
        zone: quote.zone,
        freeShippingApplied: quote.freeShippingApplied,
        parcels: quote.parcels.map((parcel) => ({
          vendorId: parcel.vendorId,
          vendorName: parcel.vendorName,
          isHouse: parcel.isHouse,
          subtotalPoisha: parcel.subtotalPoisha,
          weightGrams: parcel.weightGrams,
          shippingPoisha: parcel.shippingPoisha,
          freeShippingApplied: parcel.freeShippingApplied,
        })),
        unknownVariantIds,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
