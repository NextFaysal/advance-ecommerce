/**
 * Vendor parcel fulfilment — Phase 5.
 *
 * One VendorSubOrder = one vendor parcel. This module owns the vendor
 * side of its lifecycle and the parcel-level money sync:
 *
 *   PENDING ──accept──▶ CONFIRMED ──pack──▶ PACKED ──ready──▶ READY_TO_SHIP
 *      │                   │                  │                    │
 *      └────── cancel-request (any unshipped state) ──▶ CANCEL_REQUESTED
 *                                                          │ staff decides
 *                                     CANCELLED ◀──────────┤ (decideVendor-
 *                                     back to prior ◀──────┘  CancelRequest)
 *   PACKED / READY_TO_SHIP ──ship──▶ SHIPPED ──courier/staff──▶ DELIVERED
 *                                          └──▶ FAILED / RETURNING / RETURNED
 *
 * Decisions (Phase 5, deliberate):
 *  - Vendor CANNOT mark own parcel DELIVERED/FAILED/RETURNED: delivery
 *    releases commission, so it is courier-webhook / staff authority
 *    only (syncVendorSubOrderFromShipment). The vendor sees the status.
 *  - Vendor cannot cancel outright: cancel is a REQUEST, staff decide
 *    (money/stock/customer consequences sit with the store). Approval
 *    restores the slice's stock reservation and voids any unmatured
 *    commission line; rejection returns the slice to its prior state
 *    (recovered from the audit trail written at request time).
 *  - Accept is allowed while the parent order is still PENDING (it
 *    signals stock availability); pack/ready/ship require the parent
 *    to be confirmed — never ship an unconfirmed (advance/OTP-gated)
 *    order. The courier order-sync seam enforces the same rule.
 *  - Ship = courier booking through the SAME resolver seam as the
 *    admin booking route (live adapter when courier.<provider> is
 *    enabled + credentialed in Settings, sandbox for steadfast/
 *    pathao/redx otherwise, honest refusal for unconfigured
 *    paperfly/ecourier), or manual tracking entry for the vendor's
 *    own courier. Either way a Shipment row is linked subOrderId +
 *    lineItemsJson (split-shipment semantics: customer tracking shows
 *    the parcel, the partial-delivery guard protects the parent).
 *  - Idempotent booking: a live (non-FAILED) shipment already linked
 *    to the sub-order is returned as-is; the provider idempotency key
 *    is deterministic per (subOrder, attempt) so concurrent retries
 *    converge on ONE consignment — no double courier charge.
 *  - Parcel COD = slice totalPoisha on COD orders, 0 prepaid.
 *    Parcel collection stamps VendorSubOrder.codCollectedPoisha
 *    (never downgraded) and feeds commission release.
 *  - PARTIAL DELIVERY credits THIS vendor only:
 *    creditVendorSubOrderIfDelivered() mirrors the delivered-hooks
 *    vendor slice but keys on the SUB-ORDER being DELIVERED, not the
 *    parent. The parent-order hooks still require parent DELIVERED,
 *    so the coordinator must call runVendorSubOrderCredits(orderId)
 *    from the collection/delivery funnels (see report) — until then
 *    this module calls it itself on every parcel-delivery sync and
 *    parcel COD stamp, which covers the vendor-fulfilled path.
 *
 * Guards: own sub-order only (other vendor's id reads NOT_FOUND),
 * ACTIVE vendor for writes, both feature flags enforced at the route
 * (requireVendor({ money: true })) and re-checked here for the
 * marketplace flag on new commission accrual. Every transition writes
 * an AuditLog row (entityType VendorSubOrder; vendor is not a User so
 * actorId stays null and the vendor id rides in the JSON) plus a
 * bilingual OrderNote on the parent timeline for ship/cancel events.
 * Customer notice (Phase 6): vendor_parcel_shipped programme notice
 * on ship (never for a sandbox booking), vendor_cancel_decision to
 * the vendor on staff decision, admin_cancel_request_alert to the
 * store support contact on cancel-request — all via
 * src/vendors/notifications.ts, deduped, toggle-honouring.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  computeOrderParcelWeightGrams,
  transitionOrderForCourierEvent,
} from "../courier/order-sync";
import {
  COURIER_PROVIDERS,
  type CourierProvider,
  type CourierProviderName,
} from "../integrations/courier";
import { resolveEcourierCourier } from "../integrations/ecourier-resolver";
import { resolvePaperflyCourier } from "../integrations/paperfly-resolver";
import { resolvePathaoCourier } from "../integrations/pathao-resolver";
import { resolveRedxCourier } from "../integrations/redx-resolver";
import {
  createSandboxCourierProvider,
  SANDBOX_COURIER_PROVIDERS,
  type SandboxCourierProvider,
} from "../integrations/sandbox/courier-provider";
import { resolveSteadfastCourier } from "../integrations/steadfast-resolver";
import { ensureDbFeatureFlags } from "../lib/feature-flags-db";
import { qtyNumber, stockClaimUnits } from "../lib/quantity";
import { getIntegrationConfigWithSecrets, getIntegrationStatus, getSetting } from "../lib/settings";
import {
  allocateCollectedToSubOrders,
  loadOrderMoneyContext,
  runSubOrderProgrammeHooks,
} from "../orders/delivered-hooks";
import { isOrderFullyDelivered } from "../shipments/split-shipments";
import { vendorStore } from "./db-store";
import {
  notifyAdminVendorCancelRequest,
  notifyCustomerVendorParcelShipped,
  notifyVendorCancelDecision,
} from "./notifications";
import { demoVendorFlags } from "./flags";
import { computeSubOrderCommission, evaluateCommissionRelease } from "./money-core";
import type { CommissionLine } from "./types";

/* ------------------------------------------------------------------ */
/* Vocabulary + pure state machine                                     */
/* ------------------------------------------------------------------ */

export const SUB_ORDER_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "PROCESSING",
  "PACKED",
  "READY_TO_SHIP",
  "SHIPPED",
  "DELIVERED",
  "FAILED",
  "RETURNING",
  "RETURNED",
  "CANCEL_REQUESTED",
  "CANCELLED",
] as const;
export type VendorSubOrderStatus = (typeof SUB_ORDER_STATUSES)[number];

export const VENDOR_FULFILMENT_ACTIONS = [
  "accept",
  "pack",
  "ready",
  "ship-courier",
  "ship-manual",
  "cancel-request",
  "withdraw-cancel",
] as const;
export type VendorFulfilmentAction = (typeof VENDOR_FULFILMENT_ACTIONS)[number];

/** Statuses each vendor action may start from. PROCESSING is the
 *  staff-side synonym of CONFIRMED (delivered-hooks vocabulary), so
 *  pack/cancel accept it too. */
export const VENDOR_ACTION_FROM: Record<VendorFulfilmentAction, readonly string[]> = {
  accept: ["PENDING"],
  pack: ["CONFIRMED", "PROCESSING"],
  ready: ["PACKED"],
  "ship-courier": ["PACKED", "READY_TO_SHIP"],
  "ship-manual": ["PACKED", "READY_TO_SHIP"],
  "cancel-request": ["PENDING", "CONFIRMED", "PROCESSING", "PACKED", "READY_TO_SHIP"],
  "withdraw-cancel": ["CANCEL_REQUESTED"],
};

export const VENDOR_ACTION_TARGET: Record<VendorFulfilmentAction, VendorSubOrderStatus> = {
  accept: "CONFIRMED",
  pack: "PACKED",
  ready: "READY_TO_SHIP",
  "ship-courier": "SHIPPED",
  "ship-manual": "SHIPPED",
  "cancel-request": "CANCEL_REQUESTED",
  "withdraw-cancel": "CONFIRMED", // placeholder — real target is the pre-request status
};

export function vendorActionAllowed(status: string, action: VendorFulfilmentAction): boolean {
  return VENDOR_ACTION_FROM[action].includes(status);
}

export function availableVendorActions(status: string): VendorFulfilmentAction[] {
  return VENDOR_FULFILMENT_ACTIONS.filter((a) => vendorActionAllowed(status, a));
}

const TERMINAL_SUB_ORDER = ["DELIVERED", "RETURNED", "CANCELLED"] as const;
const PARENT_CLOSED = ["CANCELLED", "REFUNDED", "RETURNED", "EXCHANGED", "INCOMPLETE"] as const;

/* ------------------------------------------------------------------ */
/* Coded bilingual errors                                              */
/* ------------------------------------------------------------------ */

export class FulfilmentError extends Error {
  readonly code: string;
  readonly messageBn: string;
  readonly messageEn: string;
  readonly httpStatus: number;
  constructor(code: string, messageBn: string, messageEn: string, httpStatus = 422) {
    super(messageEn);
    this.code = code;
    this.messageBn = messageBn;
    this.messageEn = messageEn;
    this.httpStatus = httpStatus;
  }
}

const ERRORS = {
  notFound: () =>
    new FulfilmentError("NOT_FOUND", "অর্ডারটি পাওয়া যায়নি।", "Order not found.", 404),
  vendorNotActive: () =>
    new FulfilmentError(
      "VENDOR_NOT_ACTIVE",
      "শুধু সক্রিয় (ACTIVE) ভেন্ডররা অর্ডার প্রসেস করতে পারেন।",
      "Only ACTIVE vendors can fulfil orders.",
      403,
    ),
  invalidTransition: (status: string, action: string) =>
    new FulfilmentError(
      "INVALID_TRANSITION",
      `বর্তমান অবস্থায় (${status}) এই কাজটি (${action}) করা যাবে না।`,
      `Action "${action}" is not allowed from status ${status}.`,
      409,
    ),
  parentClosed: (status: string) =>
    new FulfilmentError(
      "ORDER_CLOSED",
      `মূল অর্ডারটি ${status} — এই পার্সেলে আর কাজ করা যাবে না।`,
      `The parent order is ${status}; this parcel can no longer be worked.`,
      409,
    ),
  parentNotConfirmed: () =>
    new FulfilmentError(
      "ORDER_NOT_CONFIRMED",
      "মূল অর্ডারটি এখনো নিশ্চিত হয়নি — নিশ্চিত হওয়ার পর প্যাক/শিপ করুন।",
      "The parent order is not confirmed yet — pack/ship after confirmation.",
      409,
    ),
  invalidProvider: (provider: string) =>
    new FulfilmentError(
      "INVALID_PROVIDER",
      "অজানা কুরিয়ার বেছে নেওয়া হয়েছে।",
      `Unknown courier provider: ${provider}.`,
      400,
    ),
  courierNotConfigured: (provider: string) =>
    new FulfilmentError(
      "COURIER_NOT_CONFIGURED",
      `${provider} কুরিয়ার এই স্টোরে কনফিগার করা নেই — অন্য কুরিয়ার বেছে নিন বা ম্যানুয়াল ট্র্যাকিং দিন।`,
      `${provider} is not configured for this store — pick another courier or enter manual tracking.`,
      422,
    ),
  bookingFailed: (detail: string) =>
    new FulfilmentError(
      "BOOKING_FAILED",
      "কুরিয়ার বুকিং ব্যর্থ হয়েছে — আবার চেষ্টা করুন।",
      `Courier booking failed: ${detail}`,
      502,
    ),
  trackingConflict: () =>
    new FulfilmentError(
      "TRACKING_CONFLICT",
      "এই ট্র্যাকিং আইডি ইতিমধ্যে অন্য পার্সেলে ব্যবহৃত হচ্ছে।",
      "This tracking id is already used by another parcel.",
      409,
    ),
  reasonRequired: () =>
    new FulfilmentError(
      "REASON_REQUIRED",
      "বাতিলের অনুরোধের কারণ লিখুন।",
      "A reason is required for a cancellation request.",
      400,
    ),
  invalidInput: (bn: string, en: string) => new FulfilmentError("VALIDATION_ERROR", bn, en, 400),
} as const;

/* ------------------------------------------------------------------ */
/* Loading + audit/notes                                               */
/* ------------------------------------------------------------------ */

type SubOrderRow = NonNullable<Awaited<ReturnType<typeof loadSubOrder>>>;

async function loadSubOrder(subOrderId: string) {
  return prisma.vendorSubOrder.findFirst({
    where: { id: subOrderId },
    include: {
      order: true,
      items: { orderBy: { createdAt: "asc" } },
      vendor: true,
      shipments: {
        where: { deletedAt: null },
        orderBy: { createdAt: "asc" },
        include: { events: { orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }] } },
      },
      commissionLine: true,
    },
  });
}

async function audit(
  sub: { id: string; orderId: string; vendorId: string | null },
  action: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  reason?: string | null,
  actorId?: string | null,
): Promise<void> {
  await prisma.auditLog
    .create({
      data: {
        actorId: actorId ?? null,
        action,
        entityType: "VendorSubOrder",
        entityId: sub.id,
        beforeJson: { ...before, orderId: sub.orderId, vendorId: sub.vendorId },
        afterJson: { ...after, orderId: sub.orderId, vendorId: sub.vendorId },
        reason: reason ?? null,
      },
    })
    .catch((err) => console.error(`[vendor-fulfilment] audit failed for ${sub.id}:`, err));
}

async function orderNote(orderId: string, text: string): Promise<void> {
  await prisma.orderNote
    .create({ data: { orderId, authorId: null, text } })
    .catch((err) => console.error(`[vendor-fulfilment] note failed for ${orderId}:`, err));
}

/** The status a CANCEL_REQUESTED slice held before the request,
 *  recovered from the audit row written at request time. */
async function preCancelStatus(subOrderId: string): Promise<string> {
  const row = await prisma.auditLog.findFirst({
    where: { entityType: "VendorSubOrder", entityId: subOrderId, action: "vendor.suborder.cancel-request" },
    orderBy: { createdAt: "desc" },
    select: { beforeJson: true },
  });
  const before = row?.beforeJson as { status?: unknown } | null;
  const status = typeof before?.status === "string" ? before.status : null;
  return status && status !== "CANCEL_REQUESTED" ? status : "PENDING";
}

/* ------------------------------------------------------------------ */
/* Courier options (configured providers for the portal picker)        */
/* ------------------------------------------------------------------ */

export interface VendorCourierOption {
  provider: CourierProviderName;
  /** live = enabled + credentialed in Settings; sandbox = simulated
   *  booking (SBX tracking, no real courier); unavailable = cannot book. */
  mode: "live" | "sandbox" | "unavailable";
}

export async function listVendorCourierOptions(): Promise<VendorCourierOption[]> {
  const statuses = await getIntegrationStatus("courier", COURIER_PROVIDERS).catch(() => []);
  const byProvider = new Map(statuses.map((s) => [s.provider, s]));
  return COURIER_PROVIDERS.map((provider) => {
    const s = byProvider.get(provider);
    if (s?.enabled && s.configured) return { provider, mode: "live" as const };
    if ((SANDBOX_COURIER_PROVIDERS as readonly string[]).includes(provider)) {
      return { provider, mode: "sandbox" as const };
    }
    return { provider, mode: "unavailable" as const };
  });
}

/** Resolve the booking provider exactly like POST /api/v1/admin/shipments:
 *  a configured live adapter wins; steadfast/pathao/redx fall back to
 *  sandbox; paperfly/ecourier unconfigured refuse honestly. */
async function resolveBookingProvider(
  provider: CourierProviderName,
): Promise<{ provider: CourierProvider; live: boolean }> {
  const reader = {
    getSetting: (key: string) => getSetting(key),
    getProviderSecrets: (name: string) => getIntegrationConfigWithSecrets("courier", name),
  };
  const liveResolvers: Record<
    CourierProviderName,
    () => Promise<{ provider: CourierProvider } | null>
  > = {
    steadfast: () => resolveSteadfastCourier(reader),
    pathao: () => resolvePathaoCourier(reader),
    redx: () => resolveRedxCourier(reader),
    paperfly: () => resolvePaperflyCourier(reader),
    ecourier: () => resolveEcourierCourier(reader),
  };
  const resolved = await liveResolvers[provider]().catch(() => null);
  if (resolved) return { provider: resolved.provider, live: true };
  if ((SANDBOX_COURIER_PROVIDERS as readonly string[]).includes(provider)) {
    return {
      provider: createSandboxCourierProvider(provider as SandboxCourierProvider),
      live: false,
    };
  }
  throw ERRORS.courierNotConfigured(provider);
}

/* ------------------------------------------------------------------ */
/* Read view (portal detail: status, parcel, timeline, actions)        */
/* ------------------------------------------------------------------ */

export interface VendorShipmentView {
  id: string;
  provider: string;
  trackingId: string | null;
  status: string;
  codAmountPoisha: number;
  chargePoisha: number;
  weightGrams: number | null;
  labelUrl: string | null;
  createdAt: string;
  events: { status: string; location: string | null; occurredAt: string }[];
}

export interface VendorFulfilmentView {
  subOrderId: string;
  status: string;
  availableActions: VendorFulfilmentAction[];
  shipments: VendorShipmentView[];
  timeline: { action: string; from: string | null; to: string | null; reason: string | null; at: string }[];
  courierOptions: VendorCourierOption[];
  /** Pickup identity that rides the booking note (adapters have no
   *  pickup-address field — see header). */
  pickup: { name: string; phone: string; addressLine: string | null; district: string | null; division: string | null };
}

function shipmentView(s: SubOrderRow["shipments"][number]): VendorShipmentView {
  return {
    id: s.id,
    provider: s.provider,
    trackingId: s.trackingId,
    status: s.status,
    codAmountPoisha: s.codAmountPoisha,
    chargePoisha: s.chargePoisha,
    weightGrams: s.weightGrams,
    labelUrl: s.labelUrl,
    createdAt: s.createdAt.toISOString(),
    events: s.events.map((e) => ({
      status: e.status,
      location: e.location,
      occurredAt: e.occurredAt.toISOString(),
    })),
  };
}

/** Own sub-order fulfilment view; another vendor's id is NOT_FOUND. */
export async function getVendorSubOrderFulfilment(
  vendorId: string,
  subOrderId: string,
): Promise<VendorFulfilmentView> {
  const sub = await loadSubOrder(subOrderId);
  if (!sub || sub.vendorId !== vendorId) throw ERRORS.notFound();
  const [timelineRows, courierOptions] = await Promise.all([
    prisma.auditLog.findMany({
      where: { entityType: "VendorSubOrder", entityId: sub.id },
      orderBy: { createdAt: "asc" },
      take: 100,
      select: { action: true, beforeJson: true, afterJson: true, reason: true, createdAt: true },
    }),
    listVendorCourierOptions(),
  ]);
  const statusOf = (json: unknown): string | null => {
    const s = (json as { status?: unknown } | null)?.status;
    return typeof s === "string" ? s : null;
  };
  return {
    subOrderId: sub.id,
    status: sub.status,
    availableActions: availableVendorActions(sub.status),
    shipments: sub.shipments.map(shipmentView),
    timeline: timelineRows.map((r) => ({
      action: r.action,
      from: statusOf(r.beforeJson),
      to: statusOf(r.afterJson),
      reason: r.reason,
      at: r.createdAt.toISOString(),
    })),
    courierOptions,
    pickup: {
      name: sub.vendor?.name ?? "",
      phone: sub.vendor?.phone ?? "",
      addressLine: sub.vendor?.addressLine ?? null,
      district: sub.vendor?.district ?? null,
      division: sub.vendor?.division ?? null,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Vendor actions                                                      */
/* ------------------------------------------------------------------ */

export interface VendorActionInput {
  vendorId: string;
  subOrderId: string;
  action: VendorFulfilmentAction;
  /** ship-courier: chosen provider. */
  provider?: string;
  /** ship-manual: vendor's own courier name + tracking id (+ label). */
  manualProvider?: string;
  trackingId?: string;
  labelUrl?: string | null;
  /** cancel-request reason (required); optional note otherwise. */
  reason?: string | null;
}

export interface VendorActionResult {
  subOrderId: string;
  status: string;
  /** True when the call replayed an already-applied action. */
  idempotent: boolean;
  shipment: VendorShipmentView | null;
  /** Booking honesty: true only when a live courier was contacted. */
  live: boolean | null;
}

function assertParentWorkable(sub: SubOrderRow, action: VendorFulfilmentAction): void {
  if ((PARENT_CLOSED as readonly string[]).includes(sub.order.status)) {
    throw ERRORS.parentClosed(sub.order.status);
  }
  if (
    sub.order.status === "PENDING" &&
    (action === "pack" || action === "ready" || action === "ship-courier" || action === "ship-manual")
  ) {
    throw ERRORS.parentNotConfirmed();
  }
}

/** Guarded status write: only from an allowed status, so two racing
 *  calls cannot both apply. Returns false when the race was lost. */
async function transitionSubOrder(
  sub: SubOrderRow,
  action: VendorFulfilmentAction,
  to: string,
  extra: Record<string, unknown> = {},
): Promise<boolean> {
  const updated = await prisma.vendorSubOrder.updateMany({
    where: { id: sub.id, status: { in: [...VENDOR_ACTION_FROM[action]] } },
    data: { status: to, ...extra },
  });
  return updated.count === 1;
}

export async function vendorSubOrderAction(input: VendorActionInput): Promise<VendorActionResult> {
  const sub = await loadSubOrder(input.subOrderId);
  if (!sub || sub.vendorId !== input.vendorId) throw ERRORS.notFound();
  if (!sub.vendor || sub.vendor.status !== "ACTIVE") throw ERRORS.vendorNotActive();
  assertParentWorkable(sub, input.action);

  const target = VENDOR_ACTION_TARGET[input.action];
  // Idempotent replay of a simple forward step (double-tap / retry).
  if (
    (input.action === "accept" || input.action === "pack" || input.action === "ready" ||
      input.action === "cancel-request") &&
    sub.status === target
  ) {
    return { subOrderId: sub.id, status: sub.status, idempotent: true, shipment: null, live: null };
  }
  if (!vendorActionAllowed(sub.status, input.action)) {
    // Ship replay: already shipped with a live parcel — return it,
    // never book (or charge) twice.
    if (
      (input.action === "ship-courier" || input.action === "ship-manual") &&
      sub.status === "SHIPPED"
    ) {
      const live = sub.shipments.find((s) => s.status !== "FAILED");
      if (live) {
        return {
          subOrderId: sub.id, status: sub.status, idempotent: true,
          shipment: shipmentView(live), live: null,
        };
      }
    }
    throw ERRORS.invalidTransition(sub.status, input.action);
  }

  switch (input.action) {
    case "accept":
    case "pack":
    case "ready": {
      const extra = input.action === "pack" ? { packedAt: new Date() } : {};
      const applied = await transitionSubOrder(sub, input.action, target, extra);
      if (!applied) throw ERRORS.invalidTransition(sub.status, input.action);
      await audit(sub, `vendor.suborder.${input.action}`, { status: sub.status }, { status: target });
      return { subOrderId: sub.id, status: target, idempotent: false, shipment: null, live: null };
    }
    case "cancel-request": {
      const reason = input.reason?.trim();
      if (!reason) throw ERRORS.reasonRequired();
      const applied = await transitionSubOrder(sub, input.action, target);
      if (!applied) throw ERRORS.invalidTransition(sub.status, input.action);
      await audit(
        sub, "vendor.suborder.cancel-request",
        { status: sub.status }, { status: target }, reason.slice(0, 500),
      );
      await orderNote(
        sub.orderId,
        `ভেন্ডর বাতিলের অনুরোধ (${sub.subOrderNo}): ${reason.slice(0, 300)} — স্টাফ সিদ্ধান্ত নেবেন। / Vendor cancellation request (${sub.subOrderNo}): ${reason.slice(0, 300)} — staff will decide.`,
      );
      // Phase 6: staff alert (store support contact; email-only when
      // no support phone is configured). Never throws into the action.
      await notifyAdminVendorCancelRequest({
        subOrderId: sub.id,
        subOrderNo: sub.subOrderNo,
        vendorName: sub.vendor?.name ?? null,
        reason,
        orderId: sub.orderId,
        orderNo: sub.order.orderNo,
        requestedAtIso: new Date().toISOString(),
      });
      return { subOrderId: sub.id, status: target, idempotent: false, shipment: null, live: null };
    }
    case "withdraw-cancel": {
      const back = await preCancelStatus(sub.id);
      const applied = await transitionSubOrder(sub, input.action, back);
      if (!applied) throw ERRORS.invalidTransition(sub.status, input.action);
      await audit(sub, "vendor.suborder.withdraw-cancel", { status: sub.status }, { status: back });
      return { subOrderId: sub.id, status: back, idempotent: false, shipment: null, live: null };
    }
    case "ship-courier":
      return shipViaCourier(sub, input.provider ?? "");
    case "ship-manual":
      return shipManual(sub, input);
  }
}

/** Parcel COD: slice total on COD orders; prepaid parcels collect 0. */
function parcelCodPoisha(sub: SubOrderRow): number {
  return sub.order.paymentMethod === "COD" ? Math.max(0, sub.totalPoisha) : 0;
}

function sliceAllocations(sub: SubOrderRow): { orderItemId: string; quantity: number }[] {
  return sub.items.map((i) => ({ orderItemId: i.id, quantity: qtyNumber(i.quantity) }));
}

/** After a booking/manual entry exists: link it to the slice, move the
 *  sub-order to SHIPPED, note the timeline, advance the parent to
 *  SHIPPED through the courier seam (split guard keeps partial
 *  delivery honest). Shared by both ship modes. */
async function finishShip(
  sub: SubOrderRow,
  shipmentId: string,
  provider: string,
  trackingId: string | null,
  live: boolean | null,
): Promise<VendorActionResult> {
  await prisma.shipment.update({
    where: { id: shipmentId },
    data: { subOrderId: sub.id, lineItemsJson: sliceAllocations(sub) },
  });
  const applied = await prisma.vendorSubOrder.updateMany({
    where: { id: sub.id, status: { in: ["PACKED", "READY_TO_SHIP", "SHIPPED"] } },
    data: {
      status: "SHIPPED",
      courier: provider,
      trackingId,
      shipmentId,
      shippedAt: sub.shippedAt ?? new Date(),
    },
  });
  if (applied.count !== 1) throw ERRORS.invalidTransition(sub.status, "ship");
  await audit(
    sub, "vendor.suborder.ship",
    { status: sub.status },
    { status: "SHIPPED", provider, trackingId, shipmentId, live },
  );
  await orderNote(
    sub.orderId,
    `ভেন্ডর পার্সেল পাঠানো হয়েছে (${sub.subOrderNo}): ${provider}${trackingId ? ` · ট্র্যাকিং ${trackingId}` : ""}${live === false ? " (স্যান্ডবক্স বুকিং — আসল কুরিয়ার নয়)" : ""}। / Vendor parcel shipped (${sub.subOrderNo}): ${provider}${trackingId ? ` · tracking ${trackingId}` : ""}${live === false ? " (sandbox booking — no real courier)" : ""}.`,
  );
  // Parent advance (never past SHIPPED here; delivery is courier/staff).
  await transitionOrderForCourierEvent(sub.orderId, "SHIPPED", {
    provider,
    eventId: `vendor-parcel:${sub.id}`,
    note: `Vendor parcel ${sub.subOrderNo} shipped.`,
  }).catch((err) => console.error(`[vendor-fulfilment] parent ship sync failed ${sub.id}:`, err));
  // Phase 6: customer parcel-shipped notice (bilingual SMS+email,
  // dedupe one per sub-order). A SANDBOX booking is not a real
  // shipment, so it never texts the customer; manual tracking
  // (live=null) is the vendor's own courier and does notify.
  if (live !== false) {
    await notifyCustomerVendorParcelShipped({
      customerId: sub.order.customerId,
      subOrderId: sub.id,
      subOrderNo: sub.subOrderNo,
      orderId: sub.orderId,
      orderNo: sub.order.orderNo,
      provider,
      trackingId,
    });
  }

  const row = await prisma.shipment.findFirst({
    where: { id: shipmentId },
    include: { events: { orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }] } },
  });
  return {
    subOrderId: sub.id,
    status: "SHIPPED",
    idempotent: false,
    shipment: row ? shipmentView(row) : null,
    live,
  };
}

async function shipViaCourier(sub: SubOrderRow, providerName: string): Promise<VendorActionResult> {
  if (!(COURIER_PROVIDERS as readonly string[]).includes(providerName)) {
    throw ERRORS.invalidProvider(providerName);
  }
  const provider = providerName as CourierProviderName;
  // Replay guard: a live parcel already linked (e.g. booking succeeded
  // but the response was lost) — return it, never re-book.
  const existing = sub.shipments.find((s) => s.status !== "FAILED");
  if (existing) {
    if (sub.status !== "SHIPPED") {
      return finishShip(sub, existing.id, existing.provider, existing.trackingId, null);
    }
    return {
      subOrderId: sub.id, status: sub.status, idempotent: true,
      shipment: shipmentView(existing), live: null,
    };
  }
  const { provider: adapter, live } = await resolveBookingProvider(provider);
  const attempt = sub.shipments.filter((s) => s.status === "FAILED").length + 1;
  const weightGrams = Math.max(
    100,
    await computeOrderParcelWeightGrams(
      sub.items.map((i) => ({ variantId: i.variantId, quantity: qtyNumber(i.quantity) })),
    ),
  );
  const pickup = [
    sub.vendor?.name,
    sub.vendor?.phone,
    sub.vendor?.addressLine,
    sub.vendor?.district,
    sub.vendor?.division,
  ].filter(Boolean).join(", ");
  let result;
  try {
    result = await adapter.createShipment({
      orderId: sub.orderId,
      provider,
      address: {
        recipientName: sub.order.customerName,
        recipientPhone: sub.order.customerPhone,
        division: sub.order.division,
        district: sub.order.district,
        upazila: sub.order.upazila,
        union: sub.order.union,
        addressLine: sub.order.addressLine,
      },
      codAmountPoisha: parcelCodPoisha(sub),
      weightGrams,
      itemCount: Math.max(1, sub.items.length),
      // Adapters expose no pickup-address field; the vendor pickup
      // identity rides the consignment note (coordinator gap).
      note: `Vendor parcel ${sub.subOrderNo}. Pickup: ${pickup}`,
      idempotencyKey: `vendor-parcel:${sub.id}:${attempt}`,
    });
  } catch (err) {
    if (err instanceof FulfilmentError) throw err;
    throw ERRORS.bookingFailed(err instanceof Error ? err.message : "unknown error");
  }
  if (result.labelUrl) {
    await prisma.shipment
      .update({ where: { id: result.shipmentId }, data: { labelUrl: result.labelUrl } })
      .catch(() => {});
  }
  return finishShip(sub, result.shipmentId, provider, result.trackingId, live);
}

async function shipManual(sub: SubOrderRow, input: VendorActionInput): Promise<VendorActionResult> {
  const provider = (input.manualProvider ?? "").trim().slice(0, 60);
  const trackingId = (input.trackingId ?? "").trim().slice(0, 120);
  if (!provider || !trackingId) {
    throw ERRORS.invalidInput(
      "কুরিয়ারের নাম ও ট্র্যাকিং আইডি দুটোই দিন।",
      "Both courier name and tracking id are required.",
    );
  }
  const labelUrl = input.labelUrl?.trim() || null;
  if (labelUrl && !/^https:\/\//i.test(labelUrl)) {
    throw ERRORS.invalidInput("লেবেল লিংক https:// দিয়ে শুরু হতে হবে।", "Label link must start with https://.");
  }
  const existing = sub.shipments.find((s) => s.status !== "FAILED");
  if (existing) {
    return {
      subOrderId: sub.id, status: sub.status, idempotent: true,
      shipment: shipmentView(existing), live: null,
    };
  }
  let row;
  try {
    row = await prisma.shipment.create({
      data: {
        orderId: sub.orderId,
        subOrderId: sub.id,
        provider,
        trackingId,
        status: "CREATED",
        codAmountPoisha: parcelCodPoisha(sub),
        chargePoisha: 0,
        labelUrl,
        lineItemsJson: sliceAllocations(sub),
        events: {
          create: {
            status: "CREATED",
            providerRawStatus: "manual tracking entered by vendor",
            idempotencyKey: `vendor-manual:${sub.id}:${trackingId}`,
          },
        },
      },
    });
  } catch (err) {
    if (typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002") {
      throw ERRORS.trackingConflict();
    }
    throw err;
  }
  return finishShip(sub, row.id, provider, trackingId, null);
}

/* ------------------------------------------------------------------ */
/* Parcel COD collection + per-vendor commission credit                */
/* ------------------------------------------------------------------ */

export interface VendorCreditResult {
  subOrderId: string;
  credited: boolean;
  reason:
    | "CREATED"
    | "EXISTING"
    | "NOT_DELIVERED"
    | "COD_NOT_COLLECTED"
    | "FLAG_OFF"
    | "VENDOR_NOT_ACTIVE"
    | "NO_ITEMS"
    | "NOT_FOUND";
  commissionLineId: string | null;
  codCollectedPoisha: number;
}

/**
 * Credit THIS vendor's slice once its parcel is DELIVERED — the
 * partial-delivery path the parent-order hooks cannot serve (they
 * require parent DELIVERED, so one delivered vendor would wait for
 * every other parcel). Mirrors delivered-hooks' vendor slice exactly:
 * same snapshots, same computeSubOrderCommission, same release
 * evaluation, unique-per-sub-order exactly-once. Basis: DELIVERED
 * credits at parcel delivery; COLLECTED (COD_COLLECTED) credits once
 * the slice's collected money (parcel stamp or deterministic
 * allocation, whichever is higher) reaches the slice total.
 * Existing lines: codCollected restamped (never downgraded) and
 * maturation re-evaluated — existing liability, runs flag-off too.
 * Never throws into the caller path that triggered it? It DOES throw
 * on DB failure; sync callers wrap it (delivered-hooks discipline).
 */
export async function creditVendorSubOrderIfDelivered(
  subOrderId: string,
): Promise<VendorCreditResult> {
  const sub = await prisma.vendorSubOrder.findFirst({
    where: { id: subOrderId },
    select: {
      id: true, orderId: true, vendorId: true, status: true,
      totalPoisha: true, codCollectedPoisha: true, deliveredAt: true,
    },
  });
  if (!sub || !sub.vendorId) {
    return { subOrderId, credited: false, reason: "NOT_FOUND", commissionLineId: null, codCollectedPoisha: 0 };
  }
  const ctx = await loadOrderMoneyContext(sub.orderId);
  if (!ctx) {
    return { subOrderId, credited: false, reason: "NOT_FOUND", commissionLineId: null, codCollectedPoisha: sub.codCollectedPoisha };
  }
  const allocation = allocateCollectedToSubOrders(ctx);
  const collected = Math.max(sub.codCollectedPoisha, allocation.get(sub.id) ?? 0);
  const items = ctx.items.filter(
    (i) => i.subOrderId === sub.id || (i.subOrderId === null && i.vendorId === sub.vendorId),
  );
  const nowIso = new Date().toISOString();

  const existing = await prisma.vendorCommissionLine.findUnique({
    where: { subOrderId: sub.id },
  });
  if (existing) {
    const line: CommissionLine = {
      id: existing.id,
      orderId: existing.orderId,
      vendorId: existing.vendorId,
      subOrderId: existing.subOrderId,
      grossPoisha: existing.grossPoisha,
      basePoisha: existing.basePoisha > 0 ? existing.basePoisha : existing.grossPoisha,
      commissionBps: existing.commissionBps,
      commissionPoisha: existing.commissionPoisha,
      vendorEarningPoisha: existing.vendorEarningPoisha,
      status:
        existing.status === "VOIDED"
          ? "VOID"
          : existing.status === "PENDING" || existing.status === "PAID"
            ? existing.status
            : existing.adjustmentPoisha !== 0
              ? "ADJUSTED"
              : "PAYABLE",
      adjustmentPoisha: existing.adjustmentPoisha,
      codCollectedPoisha: Math.max(existing.codCollectedPoisha, collected),
      payableAt: existing.payableAt?.toISOString() ?? null,
      releasedAt: existing.releasedAt?.toISOString() ?? null,
      payoutRequestId: existing.payoutRequestId,
    };
    const release = evaluateCommissionRelease(line, { config: ctx.marketplaceConfig, nowIso });
    const nextStatus =
      release.releasable && release.status === "PAYABLE" && line.status === "PENDING"
        ? "PAYABLE"
        : undefined;
    if (nextStatus || line.codCollectedPoisha !== existing.codCollectedPoisha) {
      await vendorStore.updateCommissionLine(existing.id, {
        codCollectedPoisha: line.codCollectedPoisha,
        ...(nextStatus ? { status: nextStatus, releasedAt: nowIso } : {}),
      });
    }
    if (collected > sub.codCollectedPoisha) {
      await prisma.vendorSubOrder.update({
        where: { id: sub.id },
        data: { codCollectedPoisha: collected },
      });
    }
    return {
      subOrderId, credited: true, reason: "EXISTING",
      commissionLineId: existing.id, codCollectedPoisha: collected,
    };
  }

  if (sub.status !== "DELIVERED") {
    return { subOrderId, credited: false, reason: "NOT_DELIVERED", commissionLineId: null, codCollectedPoisha: collected };
  }
  if (items.length === 0 || items.reduce((s, i) => s + i.basePoisha, 0) <= 0) {
    return { subOrderId, credited: false, reason: "NO_ITEMS", commissionLineId: null, codCollectedPoisha: collected };
  }
  if (ctx.marketplaceConfig.creditBasis !== "DELIVERED" && collected < sub.totalPoisha) {
    return { subOrderId, credited: false, reason: "COD_NOT_COLLECTED", commissionLineId: null, codCollectedPoisha: collected };
  }
  await ensureDbFeatureFlags().catch(() => {});
  if (!demoVendorFlags.isEnabled("module.multi_vendor")) {
    return { subOrderId, credited: false, reason: "FLAG_OFF", commissionLineId: null, codCollectedPoisha: collected };
  }
  const vendor = await vendorStore.getVendor(sub.vendorId);
  if (!vendor || vendor.status !== "ACTIVE") {
    return { subOrderId, credited: false, reason: "VENDOR_NOT_ACTIVE", commissionLineId: null, codCollectedPoisha: collected };
  }
  const deliveredAtIso = (sub.deliveredAt ?? new Date()).toISOString();
  const computed = computeSubOrderCommission({
    orderId: sub.orderId,
    subOrderId: sub.id,
    vendorId: sub.vendorId,
    items: items.map((item) => ({
      orderItemId: item.id,
      vendorProductId: item.vendorProductId,
      quantity: item.quantity,
      unitPricePoisha: item.unitPricePoisha,
      merchandiseBasePoisha: item.basePoisha,
      vendorCommissionBpsSnapshot: item.vendorCommissionBpsSnapshot,
    })),
    vendorCommissionBps: vendor.commissionBps,
    config: ctx.marketplaceConfig,
    deliveredAt: deliveredAtIso,
    codCollectedPoisha: collected,
    nowIso,
  });
  const saved = await vendorStore.addCommissionLine(computed);
  if (saved.id && saved.status === "PENDING") {
    const release = evaluateCommissionRelease(
      { ...computed, id: saved.id },
      { config: ctx.marketplaceConfig, nowIso },
    );
    if (release.releasable && release.status === "PAYABLE") {
      await vendorStore.updateCommissionLine(saved.id, { status: "PAYABLE", releasedAt: nowIso });
    }
  }
  return {
    subOrderId, credited: true, reason: "CREATED",
    commissionLineId: saved.id ?? null, codCollectedPoisha: collected,
  };
}

/**
 * Coordinator seam for the parent funnels: attempt every vendor
 * slice's credit for an order regardless of parent status. Call from
 * delivered-hooks attemptProgrammeCredits (before its parent-DELIVERED
 * early return) and from markOrderPayment's collection path so COD
 * landing after a partial delivery releases that vendor. Never throws.
 */
export async function runVendorSubOrderCredits(orderId: string): Promise<VendorCreditResult[]> {
  try {
    const subs = await prisma.vendorSubOrder.findMany({
      where: { orderId, vendorId: { not: null } },
      select: { id: true },
    });
    const results: VendorCreditResult[] = [];
    for (const sub of subs) {
      try {
        results.push(await creditVendorSubOrderIfDelivered(sub.id));
      } catch (err) {
        console.error(`[vendor-fulfilment] credit failed for sub-order ${sub.id}:`, err);
      }
    }
    return results;
  } catch (err) {
    console.error(`[vendor-fulfilment] runVendorSubOrderCredits failed for order ${orderId}:`, err);
    return [];
  }
}

/**
 * Stamp parcel COD actually collected for one slice (courier
 * reconciliation / staff confirmation / webhook amount). Monotonic:
 * the stamp only ever rises, capped at the slice total. Then the
 * vendor credit is re-attempted so a COLLECTED-basis line is created
 * / released by the collection itself.
 */
export async function recordVendorParcelCodCollection(
  subOrderId: string,
  collectedPoisha: number,
  source: string,
): Promise<VendorCreditResult> {
  const sub = await prisma.vendorSubOrder.findFirst({
    where: { id: subOrderId },
    select: { id: true, orderId: true, vendorId: true, status: true, totalPoisha: true, codCollectedPoisha: true },
  });
  if (!sub) throw ERRORS.notFound();
  const next = Math.min(
    Math.max(0, sub.totalPoisha),
    Math.max(sub.codCollectedPoisha, Math.trunc(collectedPoisha)),
  );
  if (next !== sub.codCollectedPoisha) {
    await prisma.vendorSubOrder.update({
      where: { id: sub.id },
      data: { codCollectedPoisha: next },
    });
    await audit(
      sub, "vendor.suborder.cod-collected",
      { status: sub.status, codCollectedPoisha: sub.codCollectedPoisha },
      { status: sub.status, codCollectedPoisha: next },
      source.slice(0, 200),
    );
  }
  return creditVendorSubOrderIfDelivered(subOrderId);
}

/* ------------------------------------------------------------------ */
/* Courier/staff shipment status → sub-order sync                      */
/* ------------------------------------------------------------------ */

const SHIPMENT_TO_SUB_ORDER: Record<string, VendorSubOrderStatus> = {
  CREATED: "SHIPPED",
  PICKED_UP: "SHIPPED",
  IN_TRANSIT: "SHIPPED",
  OUT_FOR_DELIVERY: "SHIPPED",
  DELIVERED: "DELIVERED",
  FAILED: "FAILED",
  RETURNING: "RETURNING",
  RETURNED: "RETURNED",
};

export interface ShipmentSyncResult {
  shipmentId: string;
  subOrderId: string | null;
  applied: boolean;
  reason?: string;
  status?: string;
  credit?: VendorCreditResult;
}

/**
 * THE seam the courier webhook / staff split-deliver route must call
 * after a Shipment status lands (coordinator wiring — those surfaces
 * are outside this module's ownership): mirrors the parcel status
 * onto its vendor sub-order, stamps parcel COD on delivery, credits
 * that vendor only (partial delivery), and — when every line is now
 * covered by DELIVERED bookings — settles the parent through the
 * courier order-sync seam with the parcels' total COD. Idempotent and
 * never throws: a sync failure must not fail the webhook.
 */
export async function syncVendorSubOrderFromShipment(
  shipmentId: string,
  opts?: { codCollectedPoisha?: number; source?: string },
): Promise<ShipmentSyncResult> {
  try {
    const shipment = await prisma.shipment.findFirst({
      where: { id: shipmentId, deletedAt: null },
    });
    if (!shipment) return { shipmentId, subOrderId: null, applied: false, reason: "shipment_not_found" };
    if (!shipment.subOrderId) {
      return { shipmentId, subOrderId: null, applied: false, reason: "not_a_vendor_parcel" };
    }
    const sub = await loadSubOrder(shipment.subOrderId);
    if (!sub) return { shipmentId, subOrderId: shipment.subOrderId, applied: false, reason: "suborder_not_found" };

    const target = SHIPMENT_TO_SUB_ORDER[shipment.status];
    if (!target) return { shipmentId, subOrderId: sub.id, applied: false, reason: "unmapped_status" };
    if ((TERMINAL_SUB_ORDER as readonly string[]).includes(sub.status) && sub.status !== target) {
      return { shipmentId, subOrderId: sub.id, applied: false, reason: "suborder_terminal", status: sub.status };
    }
    if (sub.status === "CANCELLED" || sub.status === "CANCEL_REQUESTED") {
      return { shipmentId, subOrderId: sub.id, applied: false, reason: "suborder_cancelled", status: sub.status };
    }

    let applied = false;
    if (sub.status !== target) {
      const now = new Date();
      const updated = await prisma.vendorSubOrder.updateMany({
        where: { id: sub.id, status: sub.status },
        data: {
          status: target,
          courier: shipment.provider,
          trackingId: shipment.trackingId,
          shipmentId: shipment.id,
          ...(target === "DELIVERED" && !sub.deliveredAt ? { deliveredAt: now } : {}),
          ...(target === "SHIPPED" && !sub.shippedAt ? { shippedAt: now } : {}),
        },
      });
      applied = updated.count === 1;
      if (applied) {
        await audit(
          sub, "vendor.suborder.shipment-sync",
          { status: sub.status },
          { status: target, shipmentId: shipment.id, provider: shipment.provider },
          (opts?.source ?? "courier").slice(0, 200),
        );
      }
    }

    let credit: VendorCreditResult | undefined;
    if (target === "DELIVERED") {
      const cod = opts?.codCollectedPoisha ?? shipment.codAmountPoisha;
      credit = await recordVendorParcelCodCollection(
        sub.id, cod, opts?.source ?? `shipment:${shipment.id}`,
      ).catch((err) => {
        console.error(`[vendor-fulfilment] parcel COD/credit failed ${sub.id}:`, err);
        return undefined;
      });
      if (applied) {
        await orderNote(
          sub.orderId,
          `ভেন্ডর পার্সেল ডেলিভার্ড (${sub.subOrderNo})। / Vendor parcel delivered (${sub.subOrderNo}).`,
        );
      }
      // Parent settlement when this was the last uncovered parcel.
      if (await isOrderFullyDelivered(sub.orderId).catch(() => false)) {
        const delivered = await prisma.shipment.findMany({
          where: { orderId: sub.orderId, deletedAt: null, status: "DELIVERED" },
          select: { codAmountPoisha: true },
        });
        await transitionOrderForCourierEvent(sub.orderId, "DELIVERED", {
          provider: shipment.provider,
          eventId: `vendor-parcel-delivered:${shipment.id}`,
          codCollectedPoisha:
            sub.order.paymentMethod === "COD"
              ? delivered.reduce((s, d) => s + d.codAmountPoisha, 0)
              : undefined,
          note: "All parcels delivered. / সব পার্সেল ডেলিভার্ড।",
        }).catch((err) =>
          console.error(`[vendor-fulfilment] parent delivery sync failed ${sub.id}:`, err),
        );
      }
    }
    // Parent reconcile + slice commission + loyalty convergence.
    await runSubOrderProgrammeHooks(sub.orderId).catch(() => {});
    return { shipmentId, subOrderId: sub.id, applied, status: target, credit };
  } catch (err) {
    console.error(`[vendor-fulfilment] shipment sync failed for ${shipmentId}:`, err);
    return { shipmentId, subOrderId: null, applied: false, reason: "sync_failed" };
  }
}

/* ------------------------------------------------------------------ */
/* Staff decision on a cancellation request                            */
/* ------------------------------------------------------------------ */

/**
 * Release THIS slice's share of the order stock reservation (mirror
 * of orders/repository releaseOrderStockReservations, capped per
 * variant at the slice quantity and at what the order ledger still
 * holds, so a later whole-order cancel release stays exact — the
 * SALE_RELEASE movements share the order reference). Ledger-idempotent.
 */
export async function releaseVendorSliceStock(subOrderId: string): Promise<void> {
  const sub = await loadSubOrder(subOrderId);
  if (!sub) return;
  const wanted = new Map<string, number>();
  for (const item of sub.items) {
    wanted.set(
      item.variantId,
      (wanted.get(item.variantId) ?? 0) + stockClaimUnits(item.quantity),
    );
  }
  for (const [variantId, sliceQty] of wanted) {
    try {
      const [reserves, releases] = await Promise.all([
        prisma.stockMovement.findMany({
          where: { referenceType: "ORDER", referenceId: sub.orderId, type: "SALE_RESERVE", variantId },
          select: { warehouseId: true, quantityDelta: true },
        }),
        prisma.stockMovement.findMany({
          where: { referenceType: "ORDER", referenceId: sub.orderId, type: "SALE_RELEASE", variantId },
          select: { quantityDelta: true },
        }),
      ]);
      const reserved = reserves.reduce((s, r) => s + -r.quantityDelta, 0);
      const released = releases.reduce((s, r) => s + r.quantityDelta, 0);
      const toRelease = Math.min(sliceQty, Math.max(0, reserved - released));
      if (toRelease <= 0) continue;
      const warehouseId = reserves[0]?.warehouseId;
      if (!warehouseId) continue;
      await prisma.$transaction(async (tx) => {
        // Recompute inside the transaction (concurrent release race).
        const releasedNow = await tx.stockMovement.aggregate({
          where: {
            referenceType: "ORDER", referenceId: sub.orderId,
            type: "SALE_RELEASE", variantId,
          },
          _sum: { quantityDelta: true },
        });
        const qty = Math.min(
          sliceQty,
          Math.max(0, reserved - (releasedNow._sum.quantityDelta ?? 0)),
        );
        if (qty <= 0) return;
        const restored = await tx.productVariant.updateMany({
          where: { id: variantId },
          data: { stock: { increment: qty } },
        });
        if (restored.count !== 1) return;
        const row = await tx.productVariant.findUnique({
          where: { id: variantId },
          select: { stock: true },
        });
        if (!row) return;
        await tx.stockMovement.create({
          data: {
            variantId,
            warehouseId,
            type: "SALE_RELEASE",
            quantityDelta: qty,
            quantityBefore: row.stock - qty,
            quantityAfter: row.stock,
            referenceType: "ORDER",
            referenceId: sub.orderId,
            reason: `Vendor slice cancelled (${sub.subOrderNo}) — stock reservation released`,
            actorId: null,
          },
        });
        await tx.inventoryItem.upsert({
          where: { variantId_warehouseId: { variantId, warehouseId } },
          create: { variantId, warehouseId, quantityOnHand: row.stock, quantityReserved: 0 },
          update: { quantityOnHand: row.stock, quantityReserved: { decrement: qty } },
        });
      });
    } catch (err) {
      console.error(`[vendor-fulfilment] slice stock release failed ${sub.id}/${variantId}:`, err);
    }
  }
}

/**
 * Staff seam (admin lifecycle surface calls this): approve a vendor
 * cancellation request → slice CANCELLED, stock restored, unmatured
 * commission voided, timeline noted; reject → slice returns to its
 * pre-request status. The parent order is NOT cancelled here — other
 * slices may still fulfil; staff handle customer refund/notice for
 * the slice through existing order tools (coordinator gap: no
 * slice-refund path exists yet).
 */
export async function decideVendorCancelRequest(input: {
  subOrderId: string;
  decision: "APPROVE" | "REJECT";
  actorId?: string | null;
  reason?: string | null;
}): Promise<{ subOrderId: string; status: string }> {
  const sub = await loadSubOrder(input.subOrderId);
  if (!sub) throw ERRORS.notFound();
  if (sub.status !== "CANCEL_REQUESTED") {
    throw ERRORS.invalidTransition(sub.status, "cancel-decision");
  }
  if (input.decision === "REJECT") {
    const back = await preCancelStatus(sub.id);
    const updated = await prisma.vendorSubOrder.updateMany({
      where: { id: sub.id, status: "CANCEL_REQUESTED" },
      data: { status: back },
    });
    if (updated.count !== 1) throw ERRORS.invalidTransition(sub.status, "cancel-decision");
    await audit(
      sub, "vendor.suborder.cancel-rejected",
      { status: "CANCEL_REQUESTED" }, { status: back },
      input.reason?.slice(0, 500) ?? null, input.actorId ?? null,
    );
    await orderNote(
      sub.orderId,
      `ভেন্ডর বাতিলের অনুরোধ প্রত্যাখ্যাত (${sub.subOrderNo}) — পার্সেল আগের অবস্থায় ফিরল। / Vendor cancellation request rejected (${sub.subOrderNo}) — parcel restored.`,
    );
    if (sub.vendorId) {
      await notifyVendorCancelDecision({
        vendorId: sub.vendorId,
        subOrderId: sub.id,
        subOrderNo: sub.subOrderNo,
        decision: "REJECTED",
        reason: input.reason ?? null,
        orderId: sub.orderId,
        decidedAtIso: new Date().toISOString(),
      });
    }
    return { subOrderId: sub.id, status: back };
  }
  const updated = await prisma.vendorSubOrder.updateMany({
    where: { id: sub.id, status: "CANCEL_REQUESTED" },
    data: { status: "CANCELLED", cancelledAt: new Date() },
  });
  if (updated.count !== 1) throw ERRORS.invalidTransition(sub.status, "cancel-decision");
  await releaseVendorSliceStock(sub.id);
  await prisma.vendorCommissionLine
    .updateMany({
      where: { subOrderId: sub.id, status: { in: ["PENDING", "PAYABLE"] } },
      data: { status: "VOIDED" },
    })
    .catch((err) => console.error(`[vendor-fulfilment] commission void failed ${sub.id}:`, err));
  await audit(
    sub, "vendor.suborder.cancel-approved",
    { status: "CANCEL_REQUESTED" }, { status: "CANCELLED" },
    input.reason?.slice(0, 500) ?? null, input.actorId ?? null,
  );
  await orderNote(
    sub.orderId,
    `ভেন্ডর পার্সেল বাতিল অনুমোদিত (${sub.subOrderNo}) — স্টক ফেরত দেওয়া হয়েছে, গ্রাহককে জানানো/রিফান্ড স্টাফের দায়িত্ব। / Vendor parcel cancellation approved (${sub.subOrderNo}) — stock restored; customer notice/refund is a staff step.`,
  );
  if (sub.vendorId) {
    await notifyVendorCancelDecision({
      vendorId: sub.vendorId,
      subOrderId: sub.id,
      subOrderNo: sub.subOrderNo,
      decision: "APPROVED",
      reason: input.reason ?? null,
      orderId: sub.orderId,
      decidedAtIso: new Date().toISOString(),
    });
  }
  return { subOrderId: sub.id, status: "CANCELLED" };
}
