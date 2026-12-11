/**
 * Staff quotation rules — B2B full-ready programme W3 (2026-12-11,
 * audit §3 High #4 + #7). Pure: no Prisma, no Next — the route, the
 * server ops (quotation-admin.ts) and the smoke script all share
 * these definitions so the matrix below is the ONE staff matrix.
 *
 * Staff transition matrix (PATCH /api/v1/admin/b2b/quotations):
 *
 *   DRAFT    -> SENT      send the offer; validUntil is RESET to
 *                         today + validityDays (default 7) so a
 *                         slow-reviewed RFQ never sends expired.
 *   DRAFT    -> REJECTED  decline an RFQ / cancel a staff draft.
 *   DRAFT    -> EXPIRED   retire a stale draft.
 *   SENT     -> DRAFT     recall: the ONLY way to re-price a sent
 *                         offer. The buyer must never see prices
 *                         change under a live SENT quotation, so
 *                         re-pricing is DRAFT-only and recall is
 *                         how a SENT quote gets back to DRAFT.
 *   SENT     -> REJECTED  withdraw the offer.
 *   SENT     -> EXPIRED   expire the offer early.
 *   ACCEPTED -> (none)    staff cannot move an accepted quote; the
 *                         convert endpoint is the only way forward.
 *   REJECTED / EXPIRED / CONVERTED -> (none, terminal)
 *
 * ACCEPTED is buyer-only (portal accept) and CONVERTED is
 * convert-endpoint-only (real order + credit check + due booking).
 * Staff setting either via PATCH was the audit #7 bypass and is
 * refused 422 here. The buyer-side matrix stays in
 * src/b2b/service.ts quotationTransition() (SENT->ACCEPTED etc.) —
 * deliberately a different table: what the BUYER may do is not what
 * STAFF may do.
 */
import { formatBdt } from "@advance-ecommerce/validators";
import type { QuotationLine, QuotationStatus } from "@/b2b/types";

export const QUOTATION_STATUSES: readonly QuotationStatus[] = [
  "DRAFT",
  "SENT",
  "ACCEPTED",
  "REJECTED",
  "EXPIRED",
  "CONVERTED",
];

export const STAFF_QUOTATION_TRANSITIONS: Record<
  QuotationStatus,
  readonly QuotationStatus[]
> = {
  DRAFT: ["SENT", "REJECTED", "EXPIRED"],
  SENT: ["DRAFT", "REJECTED", "EXPIRED"],
  ACCEPTED: [],
  REJECTED: [],
  EXPIRED: [],
  CONVERTED: [],
};

export function staffQuotationTransition(
  from: QuotationStatus,
  to: QuotationStatus,
): boolean {
  return STAFF_QUOTATION_TRANSITIONS[from].includes(to);
}

/** Targets staff may never set directly, whatever the from-state. */
export function isBuyerOrSystemOnlyStatus(to: QuotationStatus): boolean {
  return to === "ACCEPTED" || to === "CONVERTED";
}

export const DEFAULT_VALIDITY_DAYS = 7;
export const MAX_VALIDITY_DAYS = 90;

/** Prisma Quotation.totalPoisha is a 32-bit Int column. */
export const MAX_QUOTATION_TOTAL_POISHA = 2_147_483_647;
export const MAX_LINE_QUANTITY = 1_000_000;
export const MAX_QUOTATION_LINES = 100;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Strict yyyy-mm-dd that is also a real calendar date. */
export function isIsoDateString(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * validUntil for a send: today + validityDays. Returns null when
 * validityDays is not an integer in 1..MAX_VALIDITY_DAYS.
 */
export function validityDateFrom(today: string, validityDays: number): string | null {
  if (!isIsoDateString(today)) return null;
  if (
    !Number.isInteger(validityDays) ||
    validityDays < 1 ||
    validityDays > MAX_VALIDITY_DAYS
  ) {
    return null;
  }
  const date = new Date(`${today}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + validityDays);
  return date.toISOString().slice(0, 10);
}

export interface QuotationLineInput {
  variantId: string;
  quantity: number;
  /** Integer poisha, strictly positive — a 0-price line is refused. */
  unitPricePoisha: number;
}

export type LineValidation =
  | { ok: true; lines: QuotationLineInput[] }
  | { ok: false; problems: string[] };

/**
 * Shape validation for staff-supplied lines (create + re-price).
 * Variant EXISTENCE is a DB check in quotation-admin.ts; sku and
 * productName are never taken from the client — they are snapshotted
 * from the variant row server-side.
 */
export function validateQuotationLineInputs(raw: unknown): LineValidation {
  const problems: string[] = [];
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, problems: ["lines must be a non-empty array."] };
  }
  if (raw.length > MAX_QUOTATION_LINES) {
    problems.push(`lines may contain at most ${MAX_QUOTATION_LINES} entries.`);
  }
  const seen = new Set<string>();
  const lines: QuotationLineInput[] = [];
  raw.forEach((entry, index) => {
    const label = `lines[${index}]`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      problems.push(`${label} must be an object.`);
      return;
    }
    const { variantId, quantity, unitPricePoisha } = entry as Record<string, unknown>;
    if (typeof variantId !== "string" || variantId.trim() === "") {
      problems.push(`${label}.variantId is required.`);
      return;
    }
    if (seen.has(variantId)) {
      problems.push(`${label}.variantId duplicates an earlier line — combine the quantities.`);
      return;
    }
    seen.add(variantId);
    if (
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_LINE_QUANTITY
    ) {
      problems.push(`${label}.quantity must be an integer between 1 and ${MAX_LINE_QUANTITY}.`);
      return;
    }
    if (
      typeof unitPricePoisha !== "number" ||
      !Number.isInteger(unitPricePoisha) ||
      unitPricePoisha <= 0
    ) {
      problems.push(
        `${label}.unitPricePoisha must be a positive integer poisha (0 or negative prices are refused).`,
      );
      return;
    }
    lines.push({ variantId, quantity, unitPricePoisha });
  });
  if (problems.length > 0) return { ok: false, problems };
  const total = lines.reduce((sum, l) => sum + l.quantity * l.unitPricePoisha, 0);
  if (!Number.isSafeInteger(total) || total > MAX_QUOTATION_TOTAL_POISHA) {
    return {
      ok: false,
      problems: [`Quotation total ${formatBdt(total)} exceeds the maximum ${formatBdt(MAX_QUOTATION_TOTAL_POISHA)}.`],
    };
  }
  return { ok: true, lines };
}

/**
 * Stored lines must be sendable: an RFQ snapshots the buyer's group
 * price, which can be 0 (price-on-request / zero catalogue price).
 * Sending such a quote would offer goods free — staff must re-price
 * first. Returns one problem per offending line.
 */
export function sendableLineProblems(lines: readonly QuotationLine[]): string[] {
  if (lines.length === 0) return ["Quotation has no lines."];
  const problems: string[] = [];
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      problems.push(`Line ${line.sku || line.variantId}: quantity must be at least 1.`);
    }
    if (!Number.isInteger(line.unitPricePoisha) || line.unitPricePoisha <= 0) {
      problems.push(
        `Line ${line.sku || line.variantId}: unit price is ${formatBdt(line.unitPricePoisha)} — re-price it above ৳0 before sending.`,
      );
    }
  }
  return problems;
}

export function quotationLinesTotalPoisha(
  lines: readonly { quantity: number; unitPricePoisha: number }[],
): number {
  return lines.reduce((sum, l) => sum + l.quantity * l.unitPricePoisha, 0);
}
