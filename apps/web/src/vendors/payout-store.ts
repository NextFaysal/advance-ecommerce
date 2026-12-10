/**
 * Vendor payout requests — Prisma persistence.
 * Creation and decision run in transactions with row locks
 * (SELECT … FOR UPDATE): Vendor row for creation (serialises the
 * available-balance check per vendor), payout row for decisions.
 *
 * Phase 1: balances come from money-core.summarizeVendorMoney
 * (single-counting: only matured PAYABLE/ADJUSTED lines count,
 * PENDING is not withdrawable, PAID requests/lines count once,
 * PENDING/APPROVED requests reserve, clawback of paid commission is
 * negative available = debt). Creation enforces vendor ACTIVE +
 * programme KYC gate + minimum + available. Marking a request PAID
 * settles whole payable lines FIFO up to the paid amount
 * (status PAID, payoutRequestId, releasedAt); any remainder stays
 * accounted as unsettledPaid in the summary, so available is never
 * overstated and lines are never split.
 *
 * Honesty: PAID means "staff recorded an external payment" —
 * nothing here moves money.
 */
import { prisma } from "@advance-ecommerce/db";
import { maskPhone } from "../checkout/validation";
import {
  notifyVendorPayoutDecision,
  notifyVendorPayoutPaid,
} from "./notifications";
import {
  decideVendorPayout, validateVendorPayoutAmount,
  type VendorPayoutBalances, type VendorPayoutDecision,
  type VendorPayoutRequest, type VendorPayoutStatus,
} from "./payouts";
import { summarizeVendorMoney, type VendorMoneySummary } from "./money-core";
import { rowToCommissionLine, storedCommissionStatus, vendorStore } from "./db-store";
import { getVendorKyc } from "./kyc-store";
import type { MarketplaceConfigInput, MarketplaceProgrammeConfig } from "./policy";

type VendorPayoutRow = NonNullable<
  Awaited<ReturnType<typeof prisma.vendorPayoutRequest.findUnique>>
>;

export function rowToVendorPayoutRequest(row: VendorPayoutRow): VendorPayoutRequest {
  return {
    id: row.id,
    vendorId: row.vendorId,
    amountPoisha: row.amountPoisha,
    method: row.method as VendorPayoutRequest["method"],
    accountNote: row.accountNote,
    status: row.status as VendorPayoutStatus,
    ...(row.decidedById ? { decidedById: row.decidedById } : {}),
    ...(row.decidedAt ? { decidedAt: row.decidedAt.toISOString() } : {}),
    ...(row.paidAt ? { paidAt: row.paidAt.toISOString() } : {}),
    ...(row.note ? { note: row.note } : {}),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listVendorPayoutRequests(vendorId?: string): Promise<VendorPayoutRequest[]> {
  const rows = await prisma.vendorPayoutRequest.findMany({
    where: vendorId ? { vendorId } : undefined,
    orderBy: { createdAt: "desc" },
  });
  return rows.map(rowToVendorPayoutRequest);
}

/** Full money summary for one vendor (lines + refunds + requests). */
export async function getVendorMoneySummaryDb(vendorId: string): Promise<VendorMoneySummary> {
  const [lines, refunds, requests] = await Promise.all([
    vendorStore.listCommissionLines(vendorId),
    vendorStore.listRefunds(vendorId),
    listVendorPayoutRequests(vendorId),
  ]);
  return summarizeVendorMoney({ vendorId, lines, refunds, payoutRequests: requests });
}

/**
 * Outstanding net payable (matured, after debt clawbacks and
 * unsettled PAID, before holds; floored at zero). Legacy readers
 * only — new code uses getVendorMoneySummaryDb().availablePoisha,
 * which also subtracts holds and exposes debt.
 */
export async function getVendorNetPayablePoisha(vendorId: string): Promise<number> {
  return (await getVendorMoneySummaryDb(vendorId)).netPayablePoisha;
}

/** Computed payout balances for one vendor (see payouts.ts). */
export async function getVendorPayoutBalancesDb(vendorId: string): Promise<VendorPayoutBalances> {
  const summary = await getVendorMoneySummaryDb(vendorId);
  return balancesFromSummary(summary);
}

export function balancesFromSummary(summary: VendorMoneySummary): VendorPayoutBalances {
  return {
    netPayablePoisha: summary.netPayablePoisha,
    paidOutPoisha: summary.paidOutPoisha,
    heldPoisha: summary.heldPoisha,
    availablePoisha: summary.availablePoisha,
    withdrawablePoisha: summary.withdrawablePoisha,
    debtPoisha: summary.debtPoisha,
  };
}

/** Resolve marketplace config: caller-supplied wins; else the
 *  programme resolver; else undefined (legacy validation defaults). */
async function resolveConfig(
  supplied?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null,
): Promise<MarketplaceConfigInput | MarketplaceProgrammeConfig | undefined> {
  if (supplied) return supplied;
  try {
    const mod = await import("../lib/programme-config");
    const config = await mod.getProgrammeConfig();
    return config.marketplace as MarketplaceConfigInput;
  } catch {
    return undefined;
  }
}

/** KYC status: Vendor.kycStatus column when present, else the
 *  kyc-store Setting document (pre-migration source of truth). */
async function resolveKycStatus(vendorId: string, columnValue: unknown): Promise<string> {
  if (typeof columnValue === "string" && columnValue && columnValue !== "NOT_SUBMITTED") {
    return columnValue;
  }
  const record = await getVendorKyc(vendorId).catch(() => null);
  if (record && record.status !== "NOT_SUBMITTED") return record.status;
  return typeof columnValue === "string" && columnValue ? columnValue : "NOT_SUBMITTED";
}

/**
 * Create a payout request (PENDING). Only ACTIVE vendors; programme
 * KYC gate + minimum + available balance enforced. The vendor row
 * lock makes balance check + insert atomic per vendor. Callers
 * should also assert the flag policy (portal: both flags; admin:
 * multi_vendor) — see flags.ts.
 */
export async function createVendorPayoutRequestDb(input: {
  vendorId: string;
  amountPoisha: number;
  method: VendorPayoutRequest["method"];
  accountNote: string;
  config?: MarketplaceConfigInput | MarketplaceProgrammeConfig | null;
  kycStatus?: string | null;
}): Promise<{ ok: true; request: VendorPayoutRequest } | { ok: false; error: string; code?: string }> {
  const config = await resolveConfig(input.config);
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM "Vendor" WHERE "id" = ${input.vendorId} FOR UPDATE
    `;
    const vendorRow = locked[0];
    if (!vendorRow) return { ok: false as const, error: "Vendor not found." };
    const [lineRows, refundRows, requestRows] = await Promise.all([
      tx.vendorCommissionLine.findMany({ where: { vendorId: input.vendorId } }),
      tx.vendorRefund.findMany({ where: { vendorId: input.vendorId } }),
      tx.vendorPayoutRequest.findMany({ where: { vendorId: input.vendorId } }),
    ]);
    const summary = summarizeVendorMoney({
      vendorId: input.vendorId,
      lines: lineRows.map((r) => rowToCommissionLine(r as Record<string, unknown>)),
      refunds: refundRows.map((r) => {
        const row = r as Record<string, unknown>;
        return {
          amountPoisha: row.amountPoisha as number,
          commissionLineId: typeof row.commissionLineId === "string" ? row.commissionLineId : null,
        };
      }),
      payoutRequests: requestRows,
    });
    const kycStatus = input.kycStatus
      ?? await resolveKycStatus(input.vendorId, vendorRow.kycStatus);
    const valid = validateVendorPayoutAmount(
      input.amountPoisha, balancesFromSummary(summary),
      { config, kycStatus, vendorStatus: String(vendorRow.status) },
    );
    if (!valid.ok) return { ok: false as const, error: valid.error, code: valid.code };
    const row = await tx.vendorPayoutRequest.create({
      data: {
        vendorId: input.vendorId,
        amountPoisha: input.amountPoisha,
        method: input.method,
        accountNote: input.accountNote,
        status: "PENDING",
      },
    });
    return { ok: true as const, request: rowToVendorPayoutRequest(row) };
  });
}

/**
 * Decide a payout request (APPROVED / PAID / REJECTED). PAID stamps
 * paidAt, records the external payment, and settles whole payable
 * commission lines FIFO up to the amount (never splitting a line;
 * the unsettled remainder remains subtracted in summaries).
 */
export async function decideVendorPayoutRequestDb(
  payoutId: string,
  input: { action: VendorPayoutDecision; decidedById: string; note?: string | null },
): Promise<
  | { ok: true; request: VendorPayoutRequest; settledLineIds: string[] }
  | { ok: false; error: string; notFound?: boolean }
> {
  const result = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "VendorPayoutRequest" WHERE "id" = ${payoutId} FOR UPDATE
    `;
    if (!locked[0]) return { ok: false as const, error: "Payout request not found.", notFound: true };
    const row = await tx.vendorPayoutRequest.findUnique({ where: { id: payoutId } });
    if (!row) return { ok: false as const, error: "Payout request not found.", notFound: true };
    const decision = decideVendorPayout(row.status as VendorPayoutStatus, input.action);
    if (!decision.ok) return { ok: false as const, error: decision.error };
    const now = new Date();
    const updated = await tx.vendorPayoutRequest.update({
      where: { id: payoutId },
      data: {
        status: decision.status,
        decidedById: input.decidedById,
        decidedAt: now,
        ...(decision.status === "PAID" ? { paidAt: now } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      },
    });
    const settledLineIds: string[] = [];
    if (decision.status === "PAID") {
      const lineRows = await tx.vendorCommissionLine.findMany({
        where: { vendorId: row.vendorId },
        orderBy: { createdAt: "asc" },
      }).catch(() => []);
      let remaining = row.amountPoisha;
      for (const lineRow of lineRows) {
        if (remaining <= 0) break;
        const line = rowToCommissionLine(lineRow as Record<string, unknown>);
        if (line.status !== "PAYABLE" && line.status !== "ADJUSTED") continue;
        const net = line.vendorEarningPoisha + (line.adjustmentPoisha ?? 0);
        if (net <= 0 || net > remaining) continue; // never split a line
        const updatedLine = await (tx.vendorCommissionLine as unknown as {
          update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
        }).update({
          where: { id: line.id as string },
          data: {
            status: storedCommissionStatus("PAID"),
            payoutRequestId: payoutId,
            releasedAt: now,
          },
        }).catch(() => null); // pre-migration columns: summary unsettledPaid covers it
        if (updatedLine) {
          settledLineIds.push(line.id as string);
          remaining -= net;
        }
      }
    }
    return { ok: true as const, request: rowToVendorPayoutRequest(updated), settledLineIds };
  });
  if (result.ok) {
    // Phase 3 vendor notice, after commit — producer never throws.
    const req = result.request;
    if (req.status === "PAID") {
      await notifyVendorPayoutPaid({
        vendorId: req.vendorId,
        payoutRequestId: req.id,
        amountPoisha: req.amountPoisha,
      });
    } else {
      await notifyVendorPayoutDecision({
        vendorId: req.vendorId,
        payoutRequestId: req.id,
        amountPoisha: req.amountPoisha,
        decision: req.status,
        reason: input.note ?? null,
      });
    }
  }
  return result;
}

/** Admin list shape: the request plus the vendor's shop name + MASKED phone. */
export interface AdminVendorPayoutRequest extends VendorPayoutRequest {
  vendorName: string;
  vendorPhoneMasked: string;
}

export async function listVendorPayoutRequestsAdmin(): Promise<AdminVendorPayoutRequest[]> {
  const rows = await prisma.vendorPayoutRequest.findMany({
    orderBy: { createdAt: "desc" },
    include: { vendor: { select: { name: true, phone: true } } },
  });
  return rows.map((row) => ({
    ...rowToVendorPayoutRequest(row),
    vendorName: row.vendor.name,
    vendorPhoneMasked: maskPhone(row.vendor.phone),
  }));
}
