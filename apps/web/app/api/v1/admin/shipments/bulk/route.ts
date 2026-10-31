// Admin BULK shipment booking — Wave 4C (doc 36), Steadfast bulk wiring.
// POST /api/v1/admin/shipments/bulk (shipments.book)
// Body: { shipments: CreateShipmentInput[] } — 1..500 items, ALL with
// provider "steadfast" (the only provider whose API has a bulk
// endpoint; other providers book via the single route or the orders
// bulk action).
//
// Why this endpoint exists instead of wiring the bulk call into the
// orders bulk-actions executor (src/jobs/bulk-actions.ts): that
// executor is SANDBOX-ONLY by contract — its courier dep resolves
// sandbox adapters only, its results are labelled SANDBOX, and it
// persists nothing but the order's tracking id. Live resolution does
// not belong inside it. This route instead mirrors the single-booking
// route (app/api/v1/admin/shipments/route.ts) exactly — same
// permission, same Settings-driven live resolver — and adds the bulk
// dispatch on top:
//
//  - Live Steadfast configured AND N > 1 → the adapter's real bulk
//    endpoint (POST /create_order/bulk-order, chunked at the API's
//    500-per-call max inside the adapter) via createBulkShipments().
//    Per-item results map back per order; per-item failures are
//    reported, never fabricated into bookings.
//  - Live AND N = 1 → the ordinary single createShipment path.
//  - Not configured → the SANDBOX Steadfast adapter, booked one by
//    one (the sandbox has no bulk endpoint): the existing sandbox
//    behaviour, SBX-prefixed tracking ids, meta.sandbox stays true
//    and meta.bulk false — no real courier is contacted.
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminPermission } from "@/integrations/sandbox/admin-auth";
import { createSandboxCourierProvider } from "@/integrations/sandbox/courier-provider";
import type { CreateShipmentInput, CreateShipmentResult } from "@/integrations/courier";
import { resolveSteadfastCourier } from "@/integrations/steadfast-resolver";
import type { SteadfastBulkCreateItemResult } from "@/integrations/steadfast";
import { getIntegrationConfigWithSecrets, getSetting } from "@/lib/settings";

/** The single per-order result shape this route returns in every mode. */
interface BulkBookingItemResult {
  orderId: string;
  ok: boolean;
  shipmentId: string | null;
  trackingId: string | null;
  status: string | null;
  replayed: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

const shipmentSchema = z.object({
  orderId: z.string().min(1),
  provider: z.literal("steadfast"),
  address: z.object({
    recipientName: z.string().min(1),
    recipientPhone: z.string().min(11).max(15),
    division: z.string().min(1),
    district: z.string().min(1),
    upazila: z.string().min(1),
    union: z.string().nullable(),
    addressLine: z.string().min(1),
  }),
  codAmountPoisha: z.number().int().nonnegative(),
  weightGrams: z.number().int().positive(),
  itemCount: z.number().int().positive(),
  note: z.string().nullable(),
  idempotencyKey: z.string().min(1),
});

const bodySchema = z.object({
  shipments: z.array(shipmentSchema).min(1).max(500),
});

function fromSingleResult(orderId: string, result: CreateShipmentResult): BulkBookingItemResult {
  return {
    orderId,
    ok: true,
    shipmentId: result.shipmentId,
    trackingId: result.trackingId,
    status: result.status,
    replayed: false,
    errorCode: null,
    errorMessage: null,
  };
}

function fromBulkResult(item: SteadfastBulkCreateItemResult): BulkBookingItemResult {
  return {
    orderId: item.orderId,
    ok: item.ok,
    shipmentId: item.shipmentId,
    trackingId: item.trackingId,
    status: item.status,
    replayed: item.replayed,
    errorCode: item.errorCode,
    errorMessage: item.errorMessage,
  };
}

export async function POST(req: Request) {
  const guard = await requireAdminPermission("shipments.book");
  if (!guard.ok) {
    return NextResponse.json(
      { error: { code: guard.code, message: guard.message } },
      { status: guard.httpStatus },
    );
  }
  const body = await req.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_INPUT",
          message:
            "Invalid bulk booking input — 1..500 shipments, every item provider \"steadfast\" with the single-booking fields. Bulk booking exists only for Steadfast (its API has a bulk endpoint); other providers book via the single route.",
        },
      },
      { status: 400 },
    );
  }
  const inputs = parsed.data.shipments as CreateShipmentInput[];
  try {
    const reader = {
      getSetting: (key: string) => getSetting(key),
      getProviderSecrets: (name: string) => getIntegrationConfigWithSecrets("courier", name),
    };
    const resolved = await resolveSteadfastCourier(reader).catch(() => null);
    if (resolved !== null) {
      // LIVE path.
      if (inputs.length === 1) {
        const input = inputs[0] as CreateShipmentInput;
        const result = await resolved.provider.createShipment(input);
        return NextResponse.json({
          data: [fromSingleResult(input.orderId, result)],
          meta: { sandbox: false, live: true, bulk: false, provider: "steadfast" },
        });
      }
      const results = await resolved.provider.createBulkShipments(inputs);
      return NextResponse.json({
        data: results.map(fromBulkResult),
        meta: { sandbox: false, live: true, bulk: true, provider: "steadfast" },
      });
    }
    // SANDBOX fallback — the sandbox adapter has no bulk endpoint, so
    // items book one by one; per-item failures are reported per item.
    const sandbox = createSandboxCourierProvider("steadfast");
    const results: BulkBookingItemResult[] = [];
    for (const input of inputs) {
      try {
        const result = await sandbox.createShipment(input);
        results.push(fromSingleResult(input.orderId, result));
      } catch (error) {
        results.push({
          orderId: input.orderId,
          ok: false,
          shipmentId: null,
          trackingId: null,
          status: null,
          replayed: false,
          errorCode: "SANDBOX_BOOKING_FAILED",
          errorMessage: error instanceof Error ? error.message : "Sandbox booking failed.",
        });
      }
    }
    return NextResponse.json({
      data: results,
      meta: { sandbox: true, live: false, bulk: false, provider: "steadfast" },
    });
  } catch (error) {
    return NextResponse.json(
      { error: { code: "BOOKING_FAILED", message: error instanceof Error ? error.message : "Bulk booking failed." } },
      { status: 409 },
    );
  }
}
