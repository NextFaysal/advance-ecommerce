/**
 * Sub-order (per-seller parcel) lifecycle derivation — Phase 5.
 *
 * PURE module (no DB, no imports beyond types): the single place that
 * decides what a set of VendorSubOrder slice statuses means for the
 * parent order, for display, and for per-slice commission release.
 * The DB orchestration (walking the parent through the existing
 * state-machine funnel, staff intervention, read models) lives in
 * src/orders/suborder-lifecycle.ts; money hooks consume the basis
 * helper from src/orders/delivered-hooks.ts.
 *
 * DERIVATION RULES (slices = VendorSubOrder rows; vendorId NULL is
 * the house slice — it counts exactly like a vendor slice):
 *  - No slices -> null. Flags OFF / legacy orders have no slices and
 *    every surface must behave exactly as before.
 *  - "Active" slices are those not CANCELLED / RETURNED. Cancelled
 *    and returned slices never hold the parent back.
 *  - All slices CANCELLED -> parent target CANCELLED.
 *  - All slices terminal and at least one RETURNED -> RETURNED
 *    (goods physically came back; a cancelled sibling does not turn
 *    a return into a cancellation).
 *  - Every active slice DELIVERED -> DELIVERED (even when a sibling
 *    was cancelled/returned — the display kind still names that).
 *  - Some active DELIVERED, some not -> parent target SHIPPED,
 *    display "partially_delivered" (the stored parent status stays
 *    a real OrderStatus; partial is a display derivation only, so
 *    reporting/state machine are untouched).
 *  - Any active SHIPPED (or FAILED/RETURNING parcel) -> SHIPPED.
 *  - Every active slice PACKED-or-beyond (PACKED / READY_TO_SHIP)
 *    -> PACKED; some packed, or every active slice accepted
 *    (CONFIRMED/PROCESSING) -> PROCESSING (parent PACKED means ALL
 *    parcels packed). CANCEL_REQUESTED counts as not-started: the
 *    parcel is in limbo until staff decide, so it never advances
 *    the parent.
 *  - Otherwise (some slice still PENDING) -> no target:
 *    derivation never auto-confirms (advance/OTP/approval gates on
 *    PENDING -> CONFIRMED stay staff/funnel decisions) and never
 *    moves a parent backwards. `target` is the furthest status the
 *    slices justify; the reconcile walk only moves forward to it.
 *
 * Display kinds (priority order): partially_delivered >
 * partially_returned > partially_cancelled > plain target. A plain
 * single-slice order derives displayKind "plain" so customer/admin
 * surfaces can stay byte-identical to the pre-marketplace view.
 */
import type { Locale } from "../i18n/locale";
import type { OrderStatus } from "./types";

export const SUB_ORDER_STATUSES = [
  "PENDING",
  "PACKED",
  "SHIPPED",
  "DELIVERED",
  "CANCELLED",
  "RETURNED",
] as const;
export type SubOrderStatus = (typeof SUB_ORDER_STATUSES)[number];

/** Slice statuses staff intervention may force (CANCELLED goes
 *  through the cancel-slice path so stock/money reversal runs). */
export const FORCEABLE_SUB_ORDER_STATUSES = [
  "PENDING",
  "PACKED",
  "SHIPPED",
  "DELIVERED",
  "RETURNED",
] as const;

export type SubOrderDisplayKind =
  | "plain"
  | "partially_delivered"
  | "partially_returned"
  | "partially_cancelled"
  | "all_cancelled"
  | "all_returned";

export interface SubOrderDerivation {
  /** Furthest parent OrderStatus the slices justify, or null when
   *  the slices justify nothing beyond the parent's own progress
   *  (all slices still PENDING). Never a backwards move — the
   *  reconcile walk compares against the stored status. */
  target: OrderStatus | null;
  displayKind: SubOrderDisplayKind;
  total: number;
  active: number;
  pending: number;
  confirmed: number;
  packed: number;
  shipped: number;
  delivered: number;
  cancelled: number;
  returned: number;
}

const TERMINAL_SLICE = new Set(["CANCELLED", "RETURNED"]);
const SHIPPED_LIKE = new Set(["SHIPPED", "FAILED", "RETURNING", "OUT_FOR_DELIVERY", "IN_TRANSIT"]);
const PACKED_LIKE = new Set(["PACKED", "READY_TO_SHIP"]);
const CONFIRMED_LIKE = new Set(["CONFIRMED", "PROCESSING"]);

export function deriveParentFromSubOrders(
  statuses: readonly string[],
): SubOrderDerivation | null {
  if (statuses.length === 0) return null;
  const counts = {
    total: statuses.length,
    active: 0,
    pending: 0,
    confirmed: 0,
    packed: 0,
    shipped: 0,
    delivered: 0,
    cancelled: 0,
    returned: 0,
  };
  for (const status of statuses) {
    if (status === "CANCELLED") counts.cancelled += 1;
    else if (status === "RETURNED") counts.returned += 1;
    else if (status === "DELIVERED") counts.delivered += 1;
    else if (SHIPPED_LIKE.has(status)) counts.shipped += 1;
    else if (PACKED_LIKE.has(status)) counts.packed += 1;
    else if (CONFIRMED_LIKE.has(status)) counts.confirmed += 1;
    else counts.pending += 1; // PENDING / CANCEL_REQUESTED / unknown = not started
  }
  counts.active = counts.total - counts.cancelled - counts.returned;

  let target: OrderStatus | null = null;
  let displayKind: SubOrderDisplayKind = "plain";
  if (counts.active === 0) {
    if (counts.returned > 0) {
      target = "RETURNED";
      displayKind = "all_returned";
    } else {
      target = "CANCELLED";
      displayKind = "all_cancelled";
    }
  } else if (counts.delivered === counts.active) {
    target = "DELIVERED";
    if (counts.returned > 0) displayKind = "partially_returned";
    else if (counts.cancelled > 0) displayKind = "partially_cancelled";
  } else if (counts.delivered > 0) {
    target = "SHIPPED";
    displayKind = "partially_delivered";
  } else if (counts.shipped > 0) {
    target = "SHIPPED";
    if (counts.returned > 0) displayKind = "partially_returned";
    else if (counts.cancelled > 0) displayKind = "partially_cancelled";
  } else if (counts.packed === counts.active) {
    target = "PACKED";
    if (counts.cancelled > 0) displayKind = "partially_cancelled";
  } else if (counts.packed > 0 || counts.confirmed === counts.active) {
    target = "PROCESSING";
    if (counts.cancelled > 0) displayKind = "partially_cancelled";
  } else if (counts.cancelled > 0 || counts.returned > 0) {
    // Nothing active has started, but a sibling already ended.
    displayKind = counts.returned > 0 ? "partially_returned" : "partially_cancelled";
  }
  // A lone slice needs no partial language — its own status IS the
  // order story (zero-change surface for single-parcel orders).
  if (counts.total === 1) displayKind = "plain";
  return { target, displayKind, ...counts };
}

export function isTerminalSubOrderStatus(status: string): boolean {
  return TERMINAL_SLICE.has(status);
}

/* ------------------------------------------------------------------ */
/* Labels (bn + en)                                                    */
/* ------------------------------------------------------------------ */

export const SUB_ORDER_STATUS_LABELS: Record<Locale, Record<string, string>> = {
  bn: {
    PENDING: "প্রস্তুতি বাকি",
    CONFIRMED: "নিশ্চিত",
    PROCESSING: "প্রসেসিং হচ্ছে",
    PACKED: "প্যাক করা হয়েছে",
    SHIPPED: "পাঠানো হয়েছে",
    DELIVERED: "ডেলিভারি সম্পন্ন",
    CANCELLED: "বাতিল",
    RETURNED: "ফেরত এসেছে",
    FAILED: "ডেলিভারি ব্যর্থ",
    RETURNING: "ফেরত আসছে",
    READY_TO_SHIP: "পাঠানোর জন্য প্রস্তুত",
    CANCEL_REQUESTED: "বাতিলের অনুরোধ এসেছে",
  },
  en: {
    PENDING: "Preparing",
    CONFIRMED: "Confirmed",
    PROCESSING: "Processing",
    PACKED: "Packed",
    SHIPPED: "Shipped",
    DELIVERED: "Delivered",
    CANCELLED: "Cancelled",
    RETURNED: "Returned",
    FAILED: "Delivery failed",
    RETURNING: "Returning",
    READY_TO_SHIP: "Ready to ship",
    CANCEL_REQUESTED: "Cancellation requested",
  },
};

export function subOrderStatusLabel(status: string, locale: Locale): string {
  return SUB_ORDER_STATUS_LABELS[locale][status] ?? status;
}

/** Customer/admin headline for a mixed-parcel order. Null for plain
 *  derivations — callers then show the ordinary order status. */
export function subOrderDisplayLabel(
  derivation: SubOrderDerivation | null,
  locale: Locale,
): string | null {
  if (!derivation || derivation.displayKind === "plain") return null;
  const d = derivation;
  const bn = locale === "bn";
  switch (d.displayKind) {
    case "partially_delivered":
      return bn
        ? `আংশিক ডেলিভারি — ${d.delivered}/${d.active}টি পার্সেল পৌঁছেছে`
        : `Partially delivered — ${d.delivered} of ${d.active} parcels arrived`;
    case "partially_returned":
      return bn
        ? `আংশিক ফেরত — ${d.returned}টি পার্সেল ফেরত এসেছে`
        : `Partially returned — ${d.returned} parcel(s) came back`;
    case "partially_cancelled":
      return bn
        ? `আংশিক বাতিল — ${d.cancelled}টি পার্সেল বাতিল হয়েছে`
        : `Partially cancelled — ${d.cancelled} parcel(s) cancelled`;
    case "all_cancelled":
      return bn ? "সব পার্সেল বাতিল" : "All parcels cancelled";
    case "all_returned":
      return bn ? "সব পার্সেল ফেরত এসেছে" : "All parcels returned";
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/* Per-slice commission basis                                          */
/* ------------------------------------------------------------------ */

/**
 * Whether ONE vendor slice may accrue commission, independent of
 * sibling parcels and of the parent status:
 *  - the slice itself must be DELIVERED (legacy orders without
 *    slices pass sliceStatus = parent status, preserving the old
 *    parent-DELIVERED rule exactly);
 *  - DELIVERED credit basis: delivery alone suffices;
 *  - COLLECTED credit basis: this slice's collected money (parcel
 *    COD stamp or its allocation share — the caller resolves the
 *    figure) must cover this slice's total. A sibling parcel still
 *    in transit or uncollected never blocks this slice.
 */
export function subOrderCommissionBasisMet(input: {
  sliceStatus: string;
  sliceTotalPoisha: number;
  sliceCollectedPoisha: number;
  creditBasis: string;
}): boolean {
  if (input.sliceStatus !== "DELIVERED") return false;
  if (input.creditBasis === "DELIVERED") return true;
  return input.sliceCollectedPoisha >= input.sliceTotalPoisha;
}
