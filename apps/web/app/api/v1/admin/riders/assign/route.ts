import { NextResponse } from "next/server";
import { requireRiderAdmin, riderGuardError } from "@/riders/guard";
import { chooseRider } from "@/riders/assignment";
import { toRiderView } from "@/riders/service";
import { riderStore } from "@/riders/db-store";
import { generateDeliveryOtpCode, hashDeliveryOtp } from "@/riders/proof";
import { RiderDuplicateLiveDeliveryError, RiderOrderNotFoundError } from "@/riders/store";
import { assignDeliverySchema, type RiderDelivery } from "@/riders/types";

// Auto-assignment — Agent 18 (E3). Picks the best rider with the pure
// scoring in src/riders/assignment.ts (nearest stub-zone distance, then
// lowest current load). INACTIVE / SUSPENDED riders and unreachable zones
// are excluded there. 422 when nobody is eligible — staff then assign
// manually outside this endpoint. DB-backed (Prisma) since 2026-10-24.
//
// Audit F5: assignment also issues the delivery OTP. Only its SHA-256
// hash is stored (RiderDelivery.expectedProofOtpHash); the plain code
// is returned ONCE in this response (data.deliveryOtpCode) so staff
// can relay it to the customer — the DELIVERED transition verifies the
// customer's code against the stored hash. addDelivery refuses
// unknown orders (404) and orders that already have a live delivery
// (409), so a duplicate assign can no longer double-pay a rider or
// double-record COD.

export async function POST(req: Request) {
  const guard = await requireRiderAdmin("riders.manage");
  if (!guard.ok) return NextResponse.json(riderGuardError(guard), { status: guard.status });
  const body = await req.json().catch(() => ({}));
  const parsed = assignDeliverySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid assignment.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const riders = await riderStore.listRiders();
  const deliveries = await riderStore.listDeliveries();
  const candidate = chooseRider(riders, deliveries, parsed.data.zoneId);
  if (!candidate) {
    return NextResponse.json(
      { error: { code: "NO_RIDER_AVAILABLE", message: "No eligible rider for this zone. Assign manually or activate a rider in the zone." } },
      { status: 422 },
    );
  }
  const rider = riders.find((r) => r.id === candidate.riderId);
  if (!rider) {
    return NextResponse.json(
      { error: { code: "NO_RIDER_AVAILABLE", message: "Chosen rider no longer exists." } },
      { status: 422 },
    );
  }
  const now = new Date().toISOString();
  const deliveryOtpCode = generateDeliveryOtpCode();
  const delivery: RiderDelivery = {
    id: `rdlv_${Date.now()}`,
    orderId: parsed.data.orderId,
    riderId: rider.id,
    zoneId: parsed.data.zoneId,
    status: "ASSIGNED",
    codAmountPoisha: parsed.data.codAmountPoisha,
    assignedAt: now,
    expectedOtpHash: hashDeliveryOtp(deliveryOtpCode),
  };
  let savedDelivery: RiderDelivery;
  try {
    savedDelivery = await riderStore.addDelivery(delivery);
  } catch (err) {
    if (err instanceof RiderOrderNotFoundError) {
      return NextResponse.json(
        { error: { code: "ORDER_NOT_FOUND", message: err.message } },
        { status: 404 },
      );
    }
    if (err instanceof RiderDuplicateLiveDeliveryError) {
      return NextResponse.json(
        { error: { code: "DUPLICATE_LIVE_DELIVERY", message: err.message } },
        { status: 409 },
      );
    }
    throw err;
  }
  if (rider.status === "ACTIVE") await riderStore.replaceRider({ ...rider, status: "ON_DELIVERY" });
  return NextResponse.json({
    data: {
      delivery: savedDelivery,
      // Plain OTP code, returned once for staff to relay to the
      // customer (phone/message). Never stored, never logged, and not
      // present on any later read of the delivery (hash only).
      deliveryOtpCode,
      rider: toRiderView(rider),
      match: { distanceKm: candidate.distanceKm, activeLoad: candidate.activeLoad, score: candidate.score },
    },
    meta: { persistence: "database" },
  }, { status: 201 });
}
