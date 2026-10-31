/**
 * Split-plan EXECUTION — wave 3D (doc 36, item A12). Server-only.
 *
 * The planner (./split.ts allocateOrderItems) is a pure preview keyed
 * by VARIANT across warehouses. The persisted shipment model
 * (src/shipments/split-shipments.ts) books Shipment rows keyed by
 * ORDER LINE (Shipment.lineItemsJson = [{ orderItemId, quantity }]).
 * This module is the honest bridge between the two:
 *
 *  - Each planner group becomes ONE call to createSplitShipment() —
 *    the same staff booking seam the order workspace uses — with the
 *    group's warehouse recorded in the booking's timeline note (the
 *    Shipment row has no warehouse column; no schema was invented).
 *  - Variant quantities are distributed over the order's lines of
 *    that variant in order, respecting each line's REMAINING
 *    (ordered − already allocated) quantity from
 *    getOrderShipmentCoverage().
 *
 * IDEMPOTENCY (keyed by order + group lines, not by a stored key):
 * a group whose quantities are already fully allocated to live
 * bookings reports "already_booked" and creates nothing; a group
 * that is only PARTIALLY covered by earlier bookings fails loudly
 * (staff re-run the planner against current coverage) instead of
 * silently booking a different split than the one on screen.
 * createSplitShipment's own over-allocation guard is the backstop.
 */
import {
  createSplitShipment,
  getOrderShipmentCoverage,
  type ShipmentLineCoverage,
} from "@/shipments/split-shipments";
import { addQty, cmpQty, subQty } from "@/lib/quantity";

export interface SplitExecutionGroupInput {
  /** Planner key, e.g. "SHP-1-<warehouseId>" — recorded in the note. */
  key: string;
  warehouseId: string;
  warehouseName?: string;
  provider?: string;
  lines: { variantId: string; quantity: number }[];
}

export type SplitGroupOutcome =
  | {
      key: string;
      warehouseId: string;
      status: "created";
      shipmentId: string;
      trackingId: string | null;
    }
  | { key: string; warehouseId: string; status: "already_booked" }
  | { key: string; warehouseId: string; status: "failed"; error: string };

export interface SplitExecutionResult {
  orderId: string;
  results: SplitGroupOutcome[];
}

type GroupPlan =
  | { kind: "book"; items: { orderItemId: string; quantity: number }[] }
  | { kind: "already" }
  | { kind: "fail"; error: string };

/**
 * Decide what one group can do against current coverage:
 *  - every variant's demand fits inside its lines' remaining → book
 *  - every variant's demand is already fully allocated (remaining 0,
 *    demand ≤ ordered) → already booked
 *  - anything else (demand beyond the order, or a partial overlap
 *    with earlier bookings) → fail with the reason.
 */
function planGroup(
  group: SplitExecutionGroupInput,
  linesByVariant: Map<string, ShipmentLineCoverage[]>,
): GroupPlan {
  const items: { orderItemId: string; quantity: number }[] = [];
  let sawFits = false;
  let sawAlready = false;
  for (const want of group.lines) {
    const variantLines = linesByVariant.get(want.variantId) ?? [];
    const ordered = variantLines.reduce((s, l) => addQty(s, l.quantity), 0);
    const remaining = variantLines.reduce((s, l) => addQty(s, l.remainingQuantity), 0);
    if (cmpQty(want.quantity, ordered) > 0) {
      return {
        kind: "fail",
        error: `Plan asks ${want.quantity} of variant ${want.variantId}, but the order holds only ${ordered}. Re-run the planner. / প্ল্যানে অর্ডারের চেয়ে বেশি পরিমাণ চাওয়া হয়েছে — প্ল্যানার আবার চালান।`,
      };
    }
    if (cmpQty(want.quantity, remaining) > 0) {
      if (remaining > 0) {
        return {
          kind: "fail",
          error: `Variant ${want.variantId} is partially booked already (${remaining} of ${ordered} left) — this group's split no longer matches current bookings. Re-run the planner. / এই ভ্যারিয়েন্ট আংশিকভাবে আগেই বুক হয়েছে — প্ল্যানার আবার চালান।`,
        };
      }
      sawAlready = true; // this variant's demand is fully allocated already
      continue;
    }
    sawFits = true;
    // Distribute the demand over the variant's lines in order.
    let left = want.quantity;
    for (const line of variantLines) {
      if (left <= 0) break;
      if (line.remainingQuantity <= 0) continue;
      const take = cmpQty(left, line.remainingQuantity) <= 0 ? left : line.remainingQuantity;
      items.push({ orderItemId: line.orderItemId, quantity: take });
      left = subQty(left, take);
    }
  }
  if (sawAlready && !sawFits) return { kind: "already" };
  if (sawAlready && sawFits) {
    // Part of this group already lives in other bookings while the
    // rest is still free — booking the remainder under this group's
    // key would misrepresent the split. Fail loudly instead.
    return {
      kind: "fail",
      error: "Part of this group is already booked under other shipments while the rest is not — the split no longer matches current bookings. Re-run the planner. / এই গ্রুপের অংশ আগেই অন্য শিপমেন্টে বুক হয়েছে — প্ল্যানার আবার চালান।",
    };
  }
  if (items.length === 0) {
    return { kind: "fail", error: "Group has no bookable lines. / এই গ্রুপে বুক করার মতো লাইন নেই।" };
  }
  return { kind: "book", items };
}

export async function executeSplitPlan(
  orderId: string,
  groups: SplitExecutionGroupInput[],
): Promise<SplitExecutionResult | null> {
  const coverage = await getOrderShipmentCoverage(orderId);
  if (!coverage) return null;

  const linesByVariant = new Map<string, ShipmentLineCoverage[]>();
  for (const line of coverage.lines) {
    const list = linesByVariant.get(line.variantId) ?? [];
    list.push(line);
    linesByVariant.set(line.variantId, list);
  }

  const results: SplitGroupOutcome[] = [];
  // Coverage mutates as groups book (each booking allocates), so the
  // working copy of remaining quantities is updated locally per group
  // instead of re-reading the DB after every booking.
  const remainingByItem = new Map(coverage.lines.map((l) => [l.orderItemId, l.remainingQuantity]));

  for (const group of groups) {
    const liveLinesByVariant = new Map<string, ShipmentLineCoverage[]>();
    for (const [variantId, lines] of linesByVariant) {
      liveLinesByVariant.set(
        variantId,
        lines.map((l) => ({ ...l, remainingQuantity: remainingByItem.get(l.orderItemId) ?? 0 })),
      );
    }
    const plan = planGroup(group, liveLinesByVariant);
    if (plan.kind === "already") {
      results.push({ key: group.key, warehouseId: group.warehouseId, status: "already_booked" });
      continue;
    }
    if (plan.kind === "fail") {
      results.push({ key: group.key, warehouseId: group.warehouseId, status: "failed", error: plan.error });
      continue;
    }
    const warehouseLabel = group.warehouseName ?? group.warehouseId;
    const booked = await createSplitShipment(orderId, {
      items: plan.items,
      ...(group.provider ? { provider: group.provider } : {}),
      note: `অ্যাডভান্সড অর্ডার স্প্লিট বুকিং ${group.key} — গুদাম: ${warehouseLabel} / Advanced-orders split booking ${group.key} — warehouse: ${warehouseLabel}`,
    });
    if (!booked.ok) {
      results.push({ key: group.key, warehouseId: group.warehouseId, status: "failed", error: booked.error });
      continue;
    }
    for (const item of plan.items) {
      remainingByItem.set(item.orderItemId, subQty(remainingByItem.get(item.orderItemId) ?? 0, item.quantity));
    }
    results.push({
      key: group.key,
      warehouseId: group.warehouseId,
      status: "created",
      shipmentId: booked.value.id,
      trackingId: booked.value.trackingId,
    });
  }
  return { orderId, results };
}
