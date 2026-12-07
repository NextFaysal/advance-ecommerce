// Order state machine — the ONLY place transitions are decided.
// Invalid transitions are REJECTED, never silently coerced.
//   PENDING -> CONFIRMED -> PROCESSING -> PACKED -> SHIPPED -> DELIVERED
//   Cancellable from: PENDING, CONFIRMED, PROCESSING, PACKED
//   SHIPPED -> FAILED -> RETURNING -> RETURNED
//   DELIVERED -> RETURN_REQUESTED -> RETURNING -> RETURNED -> REFUNDED | EXCHANGED
//
// LIFECYCLE AUTHORITY (OOP pilot P2, 2026-12-07): ORDER_TRANSITIONS is
// the single declarative transition table for the whole platform. It
// was re-derived from a full map of every status-writing flow, and
// every pair below is produced by at least one real flow:
//   - forward chain + cancels: admin single PATCH, bulk actions,
//     one-click flow (all via transitionOrder, funnels below)
//   - -> CONFIRMED: call-center outcomes, automation confirm_order
//   - -> CANCELLED from INCOMPLETE/PENDING: auto-cancel sweep (PENDING),
//     order merge (PENDING/CONFIRMED sources), call-center (PENDING)
//   - courier/riders webhook sync walks BFS paths over this table to
//     SHIPPED / DELIVERED / RETURNED (SHIPPED -> FAILED -> RETURNING
//     is the courier-return path; DELIVERED enters the RMA path)
//   - RMA completion walk: DELIVERED -> RETURN_REQUESTED -> RETURNING
//     -> RETURNED (src/orders/returns.ts)
//   - RETURNED -> REFUNDED | EXCHANGED: admin PATCH from the order page
//   - INCOMPLETE -> PENDING: checkout completion reusing an incomplete
//     order (asserted in createOrderRecord, src/orders/repository.ts)
// Enforcement points: transitionOrder() here (used by BOTH persistence
// funnels — applyOrderTransition and the bulk-actions executor), plus
// a defence-in-depth assertTransition() backstop inside saveOrder()
// and at the create-reuse write. Same-status is NOT a transition: no
// flow relies on it (courier sync and the automation engine pre-check
// equality themselves), so the table has no self-loops on purpose —
// a same-status persist (tag/booking saves via saveOrder) is a no-op
// write, not a lifecycle move, and is not asserted.
import { publishOrderStatusChanged } from "./event-bus";
import type { Order, OrderStatus } from "./types";

export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  INCOMPLETE: ["PENDING", "CONFIRMED", "CANCELLED"],
  PENDING: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["PROCESSING", "CANCELLED"],
  PROCESSING: ["PACKED", "CANCELLED"],
  PACKED: ["SHIPPED", "CANCELLED"],
  SHIPPED: ["DELIVERED", "FAILED"],
  DELIVERED: ["RETURN_REQUESTED"],
  FAILED: ["RETURNING"],
  RETURN_REQUESTED: ["RETURNING"],
  RETURNING: ["RETURNED"],
  RETURNED: ["REFUNDED", "EXCHANGED"],
  CANCELLED: [],
  REFUNDED: [],
  EXCHANGED: [],
};

export const CANCELLABLE_STATUSES: OrderStatus[] = [
  "INCOMPLETE",
  "PENDING",
  "CONFIRMED",
  "PROCESSING",
  "PACKED",
];

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** Statuses with no outgoing transitions — the lifecycle ends here.
 *  Derived from the table (never hand-maintained): CANCELLED,
 *  REFUNDED, EXCHANGED. */
export const TERMINAL_ORDER_STATUSES: readonly OrderStatus[] = (
  Object.keys(ORDER_TRANSITIONS) as OrderStatus[]
).filter((status) => ORDER_TRANSITIONS[status].length === 0);

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return ORDER_TRANSITIONS[status].length === 0;
}

/** Typed rejection for assertTransition — carries the attempted move
 *  so guards at persistence seams can log/report exactly what was
 *  refused. `code` is the stable machine-readable identifier. */
export class InvalidOrderTransitionError extends Error {
  readonly code = "INVALID_ORDER_TRANSITION" as const;
  readonly from: OrderStatus;
  readonly to: OrderStatus;

  constructor(from: OrderStatus, to: OrderStatus) {
    super(`Invalid transition: ${from} -> ${to} is not allowed.`);
    this.name = "InvalidOrderTransitionError";
    this.from = from;
    this.to = to;
  }
}

/**
 * Guard form of canTransition for write paths that do not go through
 * transitionOrder's result-object contract (the saveOrder backstop,
 * the create-reuse write in createOrderRecord). Throws
 * InvalidOrderTransitionError on an illegal move; returns silently on
 * a legal one. Same-status is rejected like any other non-table pair —
 * callers persisting a no-op (unchanged status) must skip the assert,
 * exactly as saveOrder does.
 */
export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransition(from, to)) {
    throw new InvalidOrderTransitionError(from, to);
  }
}

export type TransitionResult =
  | { ok: true; order: Order }
  | { ok: false; error: string };

/**
 * Apply a transition, appending to history. On an invalid transition the
 * original order is returned unchanged with an error — the caller must surface
 * the error (toast + shake in kanban, per the dashboard spec), not proceed.
 * Sensitive transitions (CANCELLED, REFUNDED) should carry a reason; the API
 * layer (to be wired) must enforce reason-required, this pure function records it.
 */
export function transitionOrder(
  order: Order,
  to: OrderStatus,
  changedBy: string,
  reason?: string,
): TransitionResult {
  if (!canTransition(order.status, to)) {
    return {
      ok: false,
      error: `Invalid transition: ${order.status} -> ${to} is not allowed.`,
    };
  }
  if ((to === "CANCELLED" || to === "REFUNDED") && !reason?.trim()) {
    return {
      ok: false,
      error: `Reason is required for ${to}.`,
    };
  }
  const transitioned: Order = {
    ...order,
    status: to,
    history: [
      ...order.history,
      {
        from: order.status,
        to,
        changedBy,
        reason,
        changedAt: new Date().toISOString(),
      },
    ],
  };
  // order.status_changed is published ONLY here, on the success branch —
  // this function is the single funnel for every status change (admin
  // PATCH, bulk actions, one-click flow), and both rejection returns
  // above happen before this line, so a failed transition emits nothing.
  // The publish helper never throws (src/orders/event-bus), so event
  // delivery can never break a transition. Client-component callers run
  // it against browser-side mock copies; those publishes stay in the
  // browser's own bus instance and never reach the server feed.
  publishOrderStatusChanged(order, order.status, to);
  return { ok: true, order: transitioned };
}

/** The single primary "next step" button label for the order detail sticky bar. */
export function nextStepLabel(status: OrderStatus): string | null {
  switch (status) {
    case "PENDING":
      return "Confirm";
    case "CONFIRMED":
      return "Start Processing";
    case "PROCESSING":
      return "Mark Packed";
    case "PACKED":
      return "Ship";
    case "SHIPPED":
      return "Mark Delivered";
    case "DELIVERED":
      return "Request Return";
    default:
      return null;
  }
}

export function nextStepTarget(status: OrderStatus): OrderStatus | null {
  const label = nextStepLabel(status);
  if (!label) return null;
  const candidates: Record<string, OrderStatus> = {
    Confirm: "CONFIRMED",
    "Start Processing": "PROCESSING",
    "Mark Packed": "PACKED",
    Ship: "SHIPPED",
    "Mark Delivered": "DELIVERED",
    "Request Return": "RETURN_REQUESTED",
  };
  return candidates[label] ?? null;
}
