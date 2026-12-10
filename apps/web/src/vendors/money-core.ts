/**
 * Vendor money core — Phase 1. PURE (no DB, no flags read here; flag
 * enforcement lives in flags.ts/policy.ts and at the route/hook seam).
 * Integer poisha everywhere; commission bps; rounding floor for
 * commission (platform never invents poisha), largest-remainder for
 * coupon proration (shares sum EXACTLY to the coupon).
 *
 * SINGLE-COUNTING MODEL (the contract every reader must follow):
 *  - A line's net earning = vendorEarningPoisha + adjustmentPoisha.
 *  - Only PAYABLE/ADJUSTED lines count toward available balance.
 *    PENDING is reported, not withdrawable. VOID counts nowhere.
 *    PAID lines are settled and excluded from outstanding.
 *  - A clawback (VendorRefund) is applied ONCE, by exactly one of:
 *      (a) line still PENDING/PAYABLE/ADJUSTED -> reduce the line via
 *          adjustmentPoisha (status ADJUSTED, or VOID on full
 *          reversal); the refund row is the audit record and is NOT
 *          subtracted again (it carries commissionLineId), or
 *      (b) line already PAID (or no line / legacy row without
 *          commissionLineId) -> the refund row itself is subtracted,
 *          creating negative available balance = vendor DEBT that
 *          future earnings must cover. It never just disappears.
 *  - Payout requests: PENDING/APPROVED reserve (held). PAID requests
 *    are settled money; they are subtracted only to the extent they
 *    are NOT already represented by PAID lines
 *    (unsettledPaid = max(0, ΣPAID requests − ΣPAID line nets)) so
 *    legacy vendors (PAID request, lines never marked) and new
 *    vendors (lines marked PAID + linked) both count exactly once
 *    and available is never overstated.
 *  - Legacy commission rows have no status: credited under the old
 *    immediately-payable model, so absent status reads as PAYABLE.
 *    ⚠ MIGRATION: backfill existing rows to PAYABLE; a PENDING column
 *    default left on old rows would silently freeze earned money.
 *
 * EXACTLY-ONCE: one commission line per sub-order
 * (commissionLineKey = `sub:<subOrderId>`), falling back to
 * `order:<orderId>:vendor:<vendorId>` for legacy orders without
 * sub-orders. The DB unique constraints are the backstop; db-store
 * checks-then-creates on the same key.
 */
import { lineTotalPoisha } from "../lib/quantity";
import type {
  CommissionLine, VendorCommissionStatus, VendorPayoutSummary, VendorRefund,
} from "./types";
import {
  normalizeMarketplaceConfig,
  type MarketplaceConfigInput, type MarketplaceProgrammeConfig,
} from "./policy";


/* ------------------------------------------------------------------ */
/* Validation helpers                                                  */
/* ------------------------------------------------------------------ */

export function assertPoisha(value: number, label: string, opts?: { allowNegative?: boolean }): void {
  if (!Number.isInteger(value) || (!opts?.allowNegative && value < 0)) {
    throw new Error(`${label} must be a ${opts?.allowNegative ? "" : "non-negative "}integer poisha.`);
  }
}

export function assertBps(value: number, label = "Commission bps"): void {
  if (!Number.isInteger(value) || value < 0 || value > 10_000) {
    throw new Error(`${label} must be an integer between 0 and 10000.`);
  }
}

/** Commission on a base at a rate, floored to whole poisha. */
export function commissionOnBase(basePoisha: number, commissionBps: number): number {
  assertPoisha(basePoisha, "Base amount");
  assertBps(commissionBps);
  return Math.floor((basePoisha * commissionBps) / 10_000);
}

/**
 * Rate resolution at order-create (Phase 4): per-listing override
 * (VendorProduct.commissionBps) > vendor default
 * (Vendor.commissionBps) > programme default. NULL/undefined at a
 * level means "inherit"; a present-but-invalid rate is clamped into
 * 0..10000 rather than throwing inside checkout (the admin write
 * path validates strictly; this is the snapshot-time backstop).
 * The resolved value freezes on
 * OrderItem.vendorCommissionBpsSnapshot — later override edits
 * never reprice existing orders.
 */
export function resolveListingCommissionBps(input: {
  listingCommissionBps?: number | null;
  vendorCommissionBps?: number | null;
  defaultCommissionBps?: number | null;
}): number {
  const raw = input.listingCommissionBps ?? input.vendorCommissionBps
    ?? input.defaultCommissionBps ?? 0;
  if (!Number.isFinite(raw)) return 0;
  return Math.min(10_000, Math.max(0, Math.trunc(raw)));
}

/* ------------------------------------------------------------------ */
/* Merchandise base + coupon proration                                 */
/* ------------------------------------------------------------------ */

export interface VendorOrderItemInput {
  orderItemId?: string;
  vendorProductId?: string | null;
  quantity: number;
  unitPricePoisha: number;
  /** Line-level discount already applied to this item, poisha. */
  discountPoisha?: number;
  /** Precomputed merchandise base snapshot (OrderItem
   *  .merchandiseBasePoisha). When present it WINS over recomputing
   *  from price/qty/discount — the order-time snapshot is truth. */
  merchandiseBasePoisha?: number | null;
  /** OrderItem.vendorCommissionBpsSnapshot for this item, if set. */
  vendorCommissionBpsSnapshot?: number | null;
}

/** Merchandise base for one item: snapshot if present, else
 *  line total − line discount, floored at zero. Shipping/tax are
 *  never in the base. */
export function merchandiseBaseForItem(item: VendorOrderItemInput): number {
  if (item.merchandiseBasePoisha !== null && item.merchandiseBasePoisha !== undefined) {
    assertPoisha(item.merchandiseBasePoisha, "Merchandise base");
    return item.merchandiseBasePoisha;
  }
  assertPoisha(item.unitPricePoisha, "Unit price");
  const discount = item.discountPoisha ?? 0;
  assertPoisha(discount, "Line discount");
  return Math.max(0, lineTotalPoisha(item.unitPricePoisha, item.quantity) - discount);
}

/**
 * Prorate an order-level coupon/discount across vendor bases by
 * largest remainder: shares are integers, sum EXACTLY to
 * min(coupon, Σ bases), each share ≤ its base. Deterministic
 * (ties break by input order) so replays produce identical lines.
 */
export function prorateCoupon(basesPoisha: readonly number[], couponPoisha: number): number[] {
  assertPoisha(couponPoisha, "Coupon amount");
  const bases = basesPoisha.map((b) => { assertPoisha(b, "Merchandise base"); return b; });
  const total = bases.reduce((s, b) => s + b, 0);
  const effective = Math.min(couponPoisha, total);
  if (effective === 0 || total === 0) return bases.map(() => 0);
  const shares = bases.map((b) => Math.floor((effective * b) / total));
  let remainder = effective - shares.reduce((s, x) => s + x, 0);
  const byFraction = bases
    .map((b, i) => ({ i, frac: (effective * b) / total - shares[i] }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of byFraction) {
    if (remainder <= 0) break;
    if (shares[i] < bases[i]) { shares[i] += 1; remainder -= 1; }
  }
  return shares;
}

/* ------------------------------------------------------------------ */
/* Commission calculation (per sub-order)                              */
/* ------------------------------------------------------------------ */

export interface ComputeSubOrderCommissionInput {
  orderId: string;
  subOrderId?: string | null;
  vendorId: string;
  items: readonly VendorOrderItemInput[];
  /** Sub-order commission snapshot rate (wins over item/vendor/default). */
  subOrderCommissionBps?: number | null;
  /** Vendor's own configured rate. */
  vendorCommissionBps?: number | null;
  /** Order-level coupon/discount to prorate over THIS vendor's items.
   *  Callers splitting a whole-order coupon across vendors should
   *  prorate across sub-orders first (prorateCoupon) and pass this
   *  sub-order's share. */
  couponSharePoisha?: number;
  /** Delivery charge for this sub-order (never in the base). */
  shippingChargePoisha?: number;
  /** Deduct shippingChargePoisha from the vendor earning. Explicit
   *  caller decision — programme shippingMode (PER_VENDOR/PER_ORDER)
   *  describes charge structure, not who bears it. Default false. */
  deductShippingFromVendor?: boolean;
  config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null;
  deliveredAt?: string;
  codCollectedPoisha?: number;
  nowIso?: string;
}

export interface ComputedCommissionLine extends CommissionLine {
  basePoisha: number;
  status: VendorCommissionStatus;
  adjustmentPoisha: number;
  codCollectedPoisha: number;
  payableAt: string | null;
  /** Per-item base after coupon proration (audit / return proration). */
  itemBases: Array<{ orderItemId?: string; vendorProductId?: string | null; basePoisha: number; commissionBps: number }>;
  shippingDeductionPoisha: number;
  /** Exactly-once key (see commissionLineKey). */
  idempotencyKey: string;
}

export function commissionLineKey(input: {
  orderId: string; vendorId: string; subOrderId?: string | null;
}): string {
  return input.subOrderId
    ? `sub:${input.subOrderId}`
    : `order:${input.orderId}:vendor:${input.vendorId}`;
}

/**
 * Compute the ONE commission line for a vendor sub-order.
 * Rate precedence: sub-order snapshot > per-item snapshot (per item;
 * mixed snapshots compute per item and sum) > vendor rate > programme
 * default. Line commissionBps records the sub-order/vendor/default
 * rate, or the base-weighted effective rate when item snapshots mix.
 * Status starts PENDING with payableAt = deliveredAt + return window
 * (immediately PAYABLE when the window is 0 and the credit basis is
 * already satisfied). Caller persists via db-store.addCommissionLine.
 */
export function computeSubOrderCommission(
  input: ComputeSubOrderCommissionInput,
): ComputedCommissionLine {
  const config = normalizeMarketplaceConfig(input.config);
  if (input.items.length === 0) throw new Error("Sub-order has no items.");
  const rawBases = input.items.map(merchandiseBaseForItem);
  const couponShares = prorateCoupon(rawBases, input.couponSharePoisha ?? 0);
  const bases = rawBases.map((b, i) => b - couponShares[i]);
  const basePoisha = bases.reduce((s, b) => s + b, 0);
  const grossPoisha = input.items.reduce(
    (s, item) => s + lineTotalPoisha(item.unitPricePoisha, item.quantity), 0);

  const fallbackBps = input.subOrderCommissionBps ?? input.vendorCommissionBps
    ?? config.defaultCommissionBps;
  assertBps(fallbackBps);
  let commissionPoisha = 0;
  const itemBases = input.items.map((item, i) => {
    const bps = input.subOrderCommissionBps ?? item.vendorCommissionBpsSnapshot ?? fallbackBps;
    assertBps(bps, "Item commission bps");
    commissionPoisha += commissionOnBase(bases[i], bps);
    return {
      ...(item.orderItemId ? { orderItemId: item.orderItemId } : {}),
      vendorProductId: item.vendorProductId ?? null,
      basePoisha: bases[i],
      commissionBps: bps,
    };
  });
  const effectiveBps = basePoisha > 0
    ? Math.round((commissionPoisha * 10_000) / basePoisha)
    : fallbackBps;

  const shippingCharge = input.shippingChargePoisha ?? 0;
  assertPoisha(shippingCharge, "Shipping charge");
  const shippingDeductionPoisha = input.deductShippingFromVendor ? shippingCharge : 0;
  const vendorEarningPoisha = basePoisha - commissionPoisha - shippingDeductionPoisha;

  const deliveredMs = input.deliveredAt ? Date.parse(input.deliveredAt) : NaN;
  const payableAtMs = Number.isFinite(deliveredMs)
    ? deliveredMs + config.returnWindowDays * 86_400_000
    : null;
  const codCollectedPoisha = input.codCollectedPoisha ?? 0;
  assertPoisha(codCollectedPoisha, "COD collected");
  const line: ComputedCommissionLine = {
    orderId: input.orderId,
    vendorId: input.vendorId,
    subOrderId: input.subOrderId ?? null,
    grossPoisha,
    basePoisha,
    commissionBps: effectiveBps,
    commissionPoisha,
    vendorEarningPoisha,
    status: "PENDING",
    adjustmentPoisha: 0,
    codCollectedPoisha,
    payableAt: payableAtMs === null ? null : new Date(payableAtMs).toISOString(),
    releasedAt: null,
    payoutRequestId: null,
    itemBases,
    shippingDeductionPoisha,
    idempotencyKey: commissionLineKey(input),
  };
  const release = evaluateCommissionRelease(line, {
    config, nowIso: input.nowIso ?? input.deliveredAt,
  });
  if (release.releasable) line.status = "PAYABLE";
  return line;
}

/* ------------------------------------------------------------------ */
/* Status lifecycle + maturation/release                               */
/* ------------------------------------------------------------------ */

export const COMMISSION_TRANSITIONS: Record<VendorCommissionStatus, readonly VendorCommissionStatus[]> = {
  PENDING: ["PAYABLE", "ADJUSTED", "VOID"],
  PAYABLE: ["ADJUSTED", "PAID", "VOID"],
  ADJUSTED: ["PAYABLE", "PAID", "VOID"],
  PAID: [], // settled; clawback is debt, never a status flip back
  VOID: [],
};

export function commissionTransitionAllowed(
  from: VendorCommissionStatus, to: VendorCommissionStatus,
): boolean {
  return from === to || COMMISSION_TRANSITIONS[from].includes(to);
}

/** Effective status: absent (legacy) reads as PAYABLE. */
export function effectiveCommissionStatus(line: Pick<CommissionLine, "status">): VendorCommissionStatus {
  return line.status ?? "PAYABLE";
}

export function lineNetEarningPoisha(
  line: Pick<CommissionLine, "vendorEarningPoisha" | "adjustmentPoisha">,
): number {
  return line.vendorEarningPoisha + (line.adjustmentPoisha ?? 0);
}

export interface ReleaseEvaluation {
  releasable: boolean;
  /** Status the line should hold after evaluation. */
  status: VendorCommissionStatus;
  reason: "ALREADY_PAYABLE" | "MATURED" | "RETURN_WINDOW" | "COD_NOT_COLLECTED" | "TERMINAL" | "NO_PAYABLE_DATE";
  /** Net earning that would become withdrawable on release. */
  releasablePoisha: number;
}

/**
 * Maturation check for one line. PENDING -> PAYABLE requires BOTH:
 * now >= payableAt (return window; a missing payableAt means the
 * window was never stamped — NOT releasable, fail closed), and, when
 * config.creditBasis is COD_COLLECTED, codCollectedPoisha >= base
 * (full collection; partial COD keeps the line PENDING until the
 * courier reconciliation tops it up or staff adjust it). ADJUSTED
 * lines are already payable. PAID/VOID are terminal.
 */
export function evaluateCommissionRelease(
  line: CommissionLine,
  ctx: { config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null; nowIso?: string },
): ReleaseEvaluation {
  const status = effectiveCommissionStatus(line);
  const net = lineNetEarningPoisha(line);
  if (status === "PAID" || status === "VOID") {
    return { releasable: false, status, reason: "TERMINAL", releasablePoisha: 0 };
  }
  if (status === "PAYABLE" || status === "ADJUSTED") {
    return { releasable: true, status, reason: "ALREADY_PAYABLE", releasablePoisha: net };
  }
  const config = normalizeMarketplaceConfig(ctx.config);
  const nowMs = ctx.nowIso ? Date.parse(ctx.nowIso) : Date.now();
  if (!line.payableAt || !Number.isFinite(Date.parse(line.payableAt))) {
    return { releasable: false, status, reason: "NO_PAYABLE_DATE", releasablePoisha: 0 };
  }
  if (nowMs < Date.parse(line.payableAt)) {
    return { releasable: false, status, reason: "RETURN_WINDOW", releasablePoisha: 0 };
  }
  if (config.creditBasis === "COD_COLLECTED") {
    const base = line.basePoisha ?? line.grossPoisha;
    if ((line.codCollectedPoisha ?? 0) < base) {
      return { releasable: false, status, reason: "COD_NOT_COLLECTED", releasablePoisha: 0 };
    }
  }
  return { releasable: true, status: "PAYABLE", reason: "MATURED", releasablePoisha: net };
}

/** Apply maturation to a batch; returns only the lines that change
 *  (caller persists status flips — db-store.releaseMaturedLines). */
export function matureCommissionLines(
  lines: readonly CommissionLine[],
  ctx: { config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null; nowIso?: string },
): Array<{ line: CommissionLine; from: VendorCommissionStatus; to: VendorCommissionStatus }> {
  const out: Array<{ line: CommissionLine; from: VendorCommissionStatus; to: VendorCommissionStatus }> = [];
  for (const line of lines) {
    const ev = evaluateCommissionRelease(line, ctx);
    const from = effectiveCommissionStatus(line);
    if (ev.releasable && ev.status !== from) out.push({ line, from, to: ev.status });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Return / refund clawback                                            */
/* ------------------------------------------------------------------ */

/**
 * Deterministic VendorRefund.sourceKey. Same return/reversal replay
 * -> same key -> DB unique constraint makes the write exactly-once.
 * Prefer returnId; fall back to order+line for order-level reversals.
 */
export function vendorRefundSourceKey(input: {
  vendorId: string;
  returnId?: string | null;
  orderId?: string | null;
  commissionLineId?: string | null;
  subOrderId?: string | null;
}): string {
  if (input.returnId) return `vendor-refund:return:${input.returnId}:vendor:${input.vendorId}`;
  if (input.subOrderId) return `vendor-refund:sub:${input.subOrderId}:vendor:${input.vendorId}`;
  if (input.commissionLineId) return `vendor-refund:line:${input.commissionLineId}`;
  return `vendor-refund:order:${input.orderId ?? "none"}:vendor:${input.vendorId}`;
}

export interface ClawbackInput {
  line: CommissionLine;
  /** Merchandise base being returned/refunded, poisha. Omit (or pass
   *  >= line base) for a FULL reversal. */
  returnedBasePoisha?: number;
  returnId?: string | null;
  reason: string;
}

export interface ClawbackResult {
  /** VendorRefund row to persist (amount = earning clawed back). */
  refund: {
    vendorId: string;
    orderId: string;
    amountPoisha: number;
    reason: string;
    returnId: string | null;
    commissionLineId: string | null;
    sourceKey: string;
  };
  /** How the clawback is accounted (single-counting model). */
  mode: "LINE_ADJUSTMENT" | "LINE_VOID" | "DEBT";
  /** Line fields to persist when mode is LINE_ADJUSTMENT/LINE_VOID;
   *  null for DEBT (paid line is never rewritten). */
  lineUpdate: { status: VendorCommissionStatus; adjustmentPoisha: number } | null;
  /** Commission the platform gives back on the returned base. */
  commissionReversedPoisha: number;
  /** Earning removed from the vendor (refund amount). */
  earningClawedPoisha: number;
  fullReversal: boolean;
}

/**
 * Prorated clawback for a (partial) return/refund.
 * Returned base R of line base B at rate bps: commission reversed =
 * floor(R*bps/10000) (capped at line commission), earning clawed =
 * R − commissionReversed, capped at the line's remaining net earning
 * so repeated partial returns can never claw more than was credited.
 * Full reversal (R >= B) claws the entire remaining net.
 * Unpaid line -> adjustment/VOID; PAID line -> DEBT refund row.
 * VOID line -> zero clawback (already reversed; replay-safe).
 */
export function computeClawback(input: ClawbackInput): ClawbackResult {
  const { line } = input;
  const status = effectiveCommissionStatus(line);
  const base = line.basePoisha ?? line.grossPoisha;
  const remainingNet = Math.max(0, lineNetEarningPoisha(line));
  const returnedBase = input.returnedBasePoisha ?? base;
  assertPoisha(returnedBase, "Returned base");
  const fullReversal = returnedBase >= base;
  const sourceKey = vendorRefundSourceKey({
    vendorId: line.vendorId, returnId: input.returnId,
    orderId: line.orderId, commissionLineId: line.id ?? null,
    subOrderId: line.subOrderId ?? null,
  });
  const refundBase = {
    vendorId: line.vendorId, orderId: line.orderId, reason: input.reason,
    returnId: input.returnId ?? null, commissionLineId: line.id ?? null, sourceKey,
  };
  if (status === "VOID" || remainingNet === 0 || returnedBase === 0) {
    return {
      refund: { ...refundBase, amountPoisha: 0 },
      mode: status === "PAID" ? "DEBT" : "LINE_VOID",
      lineUpdate: null, commissionReversedPoisha: 0, earningClawedPoisha: 0, fullReversal,
    };
  }
  const commissionReversedPoisha = fullReversal
    ? line.commissionPoisha
    : Math.min(line.commissionPoisha, commissionOnBase(returnedBase, line.commissionBps));
  const earningClawedPoisha = fullReversal
    ? remainingNet
    : Math.min(remainingNet, Math.max(0, returnedBase - commissionReversedPoisha));
  if (status === "PAID") {
    return {
      refund: { ...refundBase, amountPoisha: earningClawedPoisha },
      mode: "DEBT", lineUpdate: null,
      commissionReversedPoisha, earningClawedPoisha, fullReversal,
    };
  }
  const newAdjustment = (line.adjustmentPoisha ?? 0) - earningClawedPoisha;
  const newNet = line.vendorEarningPoisha + newAdjustment;
  const voided = fullReversal || newNet <= 0;
  return {
    refund: { ...refundBase, amountPoisha: earningClawedPoisha },
    mode: voided ? "LINE_VOID" : "LINE_ADJUSTMENT",
    // PENDING stays PENDING (as in overrideCommission and
    // reversal-hooks): ADJUSTED reads as already-payable, so a
    // partial return must never mature a line early past its
    // return window / COD basis.
    lineUpdate: {
      status: voided ? "VOID" : status === "PENDING" ? "PENDING" : "ADJUSTED",
      adjustmentPoisha: newAdjustment,
    },
    commissionReversedPoisha, earningClawedPoisha, fullReversal,
  };
}

/* ------------------------------------------------------------------ */
/* Commission override (admin, audit-ready)                            */
/* ------------------------------------------------------------------ */

export interface CommissionOverrideInput {
  line: CommissionLine;
  /** New rate, bps. Mutually exclusive-ish with newCommissionPoisha;
   *  when both are given newCommissionPoisha wins and bps is derived. */
  newCommissionBps?: number;
  newCommissionPoisha?: number;
  actorId: string;
  reason: string;
  nowIso?: string;
}

export interface CommissionOverrideResult {
  ok: boolean;
  error?: string;
  /** Line fields to persist (status becomes ADJUSTED unless the line
   *  is still PENDING, which stays PENDING with the adjustment). */
  lineUpdate?: {
    status: VendorCommissionStatus;
    commissionBps: number;
    commissionPoisha: number;
    adjustmentPoisha: number;
  };
  /** Audit-ready record: coordinator writes this to the audit log. */
  audit?: {
    action: "vendor.commission.override";
    actorId: string;
    vendorId: string;
    orderId: string;
    subOrderId: string | null;
    commissionLineId: string | null;
    reason: string;
    at: string;
    before: { commissionBps: number; commissionPoisha: number; adjustmentPoisha: number; netEarningPoisha: number; status: VendorCommissionStatus };
    after: { commissionBps: number; commissionPoisha: number; adjustmentPoisha: number; netEarningPoisha: number; status: VendorCommissionStatus };
    deltaNetEarningPoisha: number;
  };
}

/**
 * Override a line's commission. Implemented as an adjustment delta
 * (vendorEarningPoisha itself is the credited snapshot and is never
 * rewritten), so summaries and clawback caps stay consistent.
 * PAID/VOID lines cannot be overridden — paid money is corrected via
 * a debt/credit refund row, not by rewriting history.
 */
export function overrideCommission(input: CommissionOverrideInput): CommissionOverrideResult {
  const { line } = input;
  const status = effectiveCommissionStatus(line);
  if (!input.reason?.trim()) return { ok: false, error: "Override reason is required." };
  if (status === "PAID" || status === "VOID") {
    return { ok: false, error: `Commission line is ${status} — it cannot be overridden.` };
  }
  const base = line.basePoisha ?? line.grossPoisha;
  let newCommissionPoisha: number;
  let newBps: number;
  if (input.newCommissionPoisha !== undefined) {
    if (!Number.isInteger(input.newCommissionPoisha) || input.newCommissionPoisha < 0
      || input.newCommissionPoisha > base) {
      return { ok: false, error: "New commission must be an integer between 0 and the merchandise base." };
    }
    newCommissionPoisha = input.newCommissionPoisha;
    newBps = base > 0 ? Math.round((newCommissionPoisha * 10_000) / base) : 0;
  } else if (input.newCommissionBps !== undefined) {
    if (!Number.isInteger(input.newCommissionBps) || input.newCommissionBps < 0
      || input.newCommissionBps > 10_000) {
      return { ok: false, error: "New commission bps must be an integer between 0 and 10000." };
    }
    newBps = input.newCommissionBps;
    newCommissionPoisha = commissionOnBase(base, newBps);
  } else {
    return { ok: false, error: "Provide newCommissionBps or newCommissionPoisha." };
  }
  // Earning moves opposite commission: delta = old − new commission.
  const delta = line.commissionPoisha - newCommissionPoisha;
  const newAdjustment = (line.adjustmentPoisha ?? 0) + delta;
  const newStatus: VendorCommissionStatus = status === "PENDING" ? "PENDING" : "ADJUSTED";
  const before = {
    commissionBps: line.commissionBps, commissionPoisha: line.commissionPoisha,
    adjustmentPoisha: line.adjustmentPoisha ?? 0,
    netEarningPoisha: lineNetEarningPoisha(line), status,
  };
  const after = {
    commissionBps: newBps, commissionPoisha: newCommissionPoisha,
    adjustmentPoisha: newAdjustment,
    netEarningPoisha: line.vendorEarningPoisha + newAdjustment, status: newStatus,
  };
  return {
    ok: true,
    lineUpdate: {
      status: newStatus, commissionBps: newBps,
      commissionPoisha: newCommissionPoisha, adjustmentPoisha: newAdjustment,
    },
    audit: {
      action: "vendor.commission.override",
      actorId: input.actorId, vendorId: line.vendorId, orderId: line.orderId,
      subOrderId: line.subOrderId ?? null, commissionLineId: line.id ?? null,
      reason: input.reason.trim(), at: input.nowIso ?? new Date().toISOString(),
      before, after, deltaNetEarningPoisha: after.netEarningPoisha - before.netEarningPoisha,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Payout summary (single-counting; never overstates available)        */
/* ------------------------------------------------------------------ */

export interface VendorMoneySummary extends VendorPayoutSummary {
  basePoisha: number;
  adjustmentsPoisha: number;
  pendingPoisha: number;
  payablePoisha: number;
  paidOutPoisha: number;
  heldPoisha: number;
  availablePoisha: number;
  withdrawablePoisha: number;
  debtPoisha: number;
  /** Refund rows subtracted as debt (PAID-line / legacy clawbacks). */
  debtRefundsPoisha: number;
  /** PAID requests not represented by PAID lines (legacy settlement). */
  unsettledPaidPoisha: number;
}

export function summarizeVendorMoney(input: {
  vendorId: string;
  lines: readonly CommissionLine[];
  refunds?: readonly Pick<VendorRefund, "amountPoisha" | "commissionLineId">[];
  payoutRequests?: readonly { status: string; amountPoisha: number }[];
}): VendorMoneySummary {
  const lines = input.lines.filter((l) => l.vendorId === input.vendorId);
  const lineById = new Map(lines.filter((l) => l.id).map((l) => [l.id as string, l]));
  let grossPoisha = 0, basePoisha = 0, commissionPoisha = 0;
  let pendingPoisha = 0, payablePoisha = 0, adjustmentsPoisha = 0;
  let paidLineNetPoisha = 0, orderCount = 0;
  for (const line of lines) {
    const status = effectiveCommissionStatus(line);
    if (status === "VOID") continue;
    orderCount += 1;
    grossPoisha += line.grossPoisha;
    basePoisha += line.basePoisha ?? line.grossPoisha;
    commissionPoisha += line.commissionPoisha;
    const net = lineNetEarningPoisha(line);
    if (status === "PENDING") pendingPoisha += net;
    else if (status === "PAID") paidLineNetPoisha += net;
    else { payablePoisha += net; adjustmentsPoisha += line.adjustmentPoisha ?? 0; }
  }
  // Refunds: subtract only debt-mode rows (line PAID, line unknown, or
  // legacy row without commissionLineId). Adjustment-mode rows are
  // already inside payablePoisha via adjustmentPoisha.
  let refundsPoisha = 0, debtRefundsPoisha = 0;
  for (const refund of input.refunds ?? []) {
    refundsPoisha += refund.amountPoisha;
    const line = refund.commissionLineId ? lineById.get(refund.commissionLineId) : undefined;
    const alreadyAdjusted = line !== undefined
      && effectiveCommissionStatus(line) !== "PAID";
    if (!alreadyAdjusted) debtRefundsPoisha += refund.amountPoisha;
  }
  let paidOutPoisha = 0, heldPoisha = 0;
  for (const req of input.payoutRequests ?? []) {
    if (req.status === "PAID") paidOutPoisha += req.amountPoisha;
    else if (req.status === "PENDING" || req.status === "APPROVED") heldPoisha += req.amountPoisha;
  }
  const unsettledPaidPoisha = Math.max(0, paidOutPoisha - paidLineNetPoisha);
  const availablePoisha = payablePoisha - debtRefundsPoisha - heldPoisha - unsettledPaidPoisha;
  return {
    vendorId: input.vendorId,
    orderCount,
    grossPoisha,
    basePoisha,
    commissionPoisha,
    refundsPoisha,
    adjustmentsPoisha,
    pendingPoisha,
    payablePoisha,
    paidOutPoisha,
    heldPoisha,
    debtRefundsPoisha,
    unsettledPaidPoisha,
    availablePoisha,
    withdrawablePoisha: Math.max(0, availablePoisha),
    debtPoisha: Math.max(0, -availablePoisha),
    // Legacy field: outstanding net payable (matured, after debt
    // refunds, before holds), floored at zero for old readers.
    netPayablePoisha: Math.max(0, payablePoisha - debtRefundsPoisha - unsettledPaidPoisha),
  };
}
