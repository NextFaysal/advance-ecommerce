/**
 * Prisma-backed ERP store — DB-backed since 2026-10-24.
 *
 * Server-only (imports the Prisma client): the ERP journal API route
 * imports this file directly; src/erp/store.ts stays Prisma-free.
 *
 * INVARIANTS PRESERVED: entries are append-only here too (no update /
 * delete path exists); appendEntry re-verifies the balance and the
 * period lock against the DB before writing, so a caller that skipped
 * ledger.ts's builders still cannot land an unbalanced entry or post
 * into a locked period. The default chart of accounts is upserted by
 * code on first use (ErpJournalLine.accountId is a real FK).
 *
 * SCHEMA DRIFT (reported, worked around — schema.prisma NOT changed):
 *  - ErpAccount has no parentCode / isActive columns: reads return
 *    parentCode null and isActive true (the default chart's values).
 *  - ErpJournalLine has no memo column: line memos are accepted on
 *    write and absent on read-back.
 *  - ErpJournalEntry has no reversesEntryId column: a reversal's link
 *    survives as sourceKind "reversal" + sourceId = original id, and
 *    reads reconstruct reversesEntryId from exactly that pair.
 *  - ErpPeriod has no lockedById column: reads return lockedById null.
 *    Period startsOn / endsOn are derived from the "YYYY-MM" code.
 *  - Entry status is a free String column; TS values (draft / posted /
 *    reversed) are stored verbatim.
 *  - Local builder ids ("je-demo-N") are NOT used as row ids (the
 *    counter resets per process and would collide): rows get cuids
 *    and appendEntry returns the stored record.
 */
import { prisma } from "@advance-ecommerce/db";
import { DEFAULT_CHART_OF_ACCOUNTS } from "./accounts";
import { PeriodLockedError, UnbalancedEntryError, periodOf, validateJournalLines } from "./ledger";
import { UnknownAccountError, type ErpStore } from "./store";
import type { Account, AccountBalance, AccountingPeriod, JournalEntry, VatRow } from "./types";

type EntryRow = Awaited<ReturnType<typeof prisma.erpJournalEntry.findMany>>[number];
type EntryRowWithLines = EntryRow & {
  lines: Array<{ account: { code: string }; debitPoisha: number; creditPoisha: number }>;
};
type PeriodRow = Awaited<ReturnType<typeof prisma.erpPeriod.findMany>>[number];

function rowToPeriod(row: PeriodRow): AccountingPeriod {
  return {
    period: row.code,
    isLocked: row.lockedAt !== null,
    lockedAt: row.lockedAt?.toISOString() ?? null,
    lockedById: null, // not persisted — see header
  };
}

function rowToEntry(row: EntryRowWithLines): JournalEntry {
  return {
    id: row.id,
    date: row.entryDate.toISOString().slice(0, 10),
    description: row.memo ?? "",
    lines: row.lines.map((l) => ({
      accountCode: l.account.code,
      debitPoisha: l.debitPoisha,
      creditPoisha: l.creditPoisha,
    })),
    status: (["draft", "posted", "reversed"].includes(row.status)
      ? row.status
      : "draft") as JournalEntry["status"],
    sourceKind: row.sourceKind ?? "manual",
    sourceId: row.sourceId,
    reversesEntryId: row.sourceKind === "reversal" ? row.sourceId : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export class PrismaErpStore implements ErpStore {
  private accountsReady: Promise<void> | null = null;

  /** Upsert the default chart once per process (codes are unique).
   *  Perf S2: the ~20 upserts run in parallel (Promise.all) instead
   *  of serially — independent rows, same end state. */
  private ensureAccounts(): Promise<void> {
    if (!this.accountsReady) {
      this.accountsReady = (async () => {
        await Promise.all(
          DEFAULT_CHART_OF_ACCOUNTS.map((account) =>
            prisma.erpAccount.upsert({
              where: { code: account.code },
              update: {},
              create: { code: account.code, nameBn: account.nameBn, nameEn: account.nameEn, type: account.type },
            }),
          ),
        );
      })();
    }
    return this.accountsReady;
  }

  async listAccounts(): Promise<Account[]> {
    await this.ensureAccounts();
    const rows = await prisma.erpAccount.findMany({ orderBy: { code: "asc" } });
    return rows.map((r) => ({
      code: r.code,
      nameEn: r.nameEn,
      nameBn: r.nameBn,
      type: r.type as Account["type"],
      parentCode: null,
      isActive: true,
    }));
  }

  async listEntries(opts?: { take?: number; skip?: number }): Promise<JournalEntry[]> {
    const rows = await prisma.erpJournalEntry.findMany({
      orderBy: { createdAt: "asc" },
      ...(opts?.skip !== undefined ? { skip: opts.skip } : {}),
      ...(opts?.take !== undefined ? { take: opts.take } : {}),
      include: { lines: { include: { account: { select: { code: true } } } } },
    });
    return rows.map(rowToEntry);
  }

  async appendEntry(entry: JournalEntry): Promise<JournalEntry> {
    // Same line validation as buildJournalEntry (integer, non-negative,
    // one-sided lines, positive totals) — not just the balance check,
    // so a balanced pair of NEGATIVE lines can no longer land here.
    const { totalDebit, totalCredit } = validateJournalLines(entry.lines);
    if (totalDebit !== totalCredit) {
      throw new UnbalancedEntryError(
        `Unbalanced entry: debits ${totalDebit} poisha ≠ credits ${totalCredit} poisha.`,
      );
    }
    const periodCode = periodOf(entry.date);

    await this.ensureAccounts();
    const codes = [...new Set(entry.lines.map((l) => l.accountCode))];
    const accounts = await prisma.erpAccount.findMany({ where: { code: { in: codes } } });
    const idByCode = new Map(accounts.map((a) => [a.code, a.id]));
    for (const code of codes) {
      if (!idByCode.has(code)) throw new UnknownAccountError(code);
    }

    const row = await prisma.$transaction(async (tx) => {
      // Period-lock check INSIDE the transaction (it used to run
      // before it — TOCTOU: a period locked between the check and the
      // create still accepted the entry). Throwing here rolls the
      // whole append back.
      const period = await tx.erpPeriod.findUnique({ where: { code: periodCode } });
      if (period?.lockedAt) throw new PeriodLockedError(periodCode);
      const created = await tx.erpJournalEntry.create({
        data: {
          entryDate: new Date(entry.date),
          memo: entry.description,
          sourceKind: entry.sourceKind,
          sourceId: entry.sourceId,
          status: entry.status,
          periodCode,
        },
      });
      for (const line of entry.lines) {
        await tx.erpJournalLine.create({
          data: {
            entryId: created.id,
            accountId: idByCode.get(line.accountCode) as string,
            debitPoisha: line.debitPoisha,
            creditPoisha: line.creditPoisha,
          },
        });
      }
      return tx.erpJournalEntry.findUniqueOrThrow({
        where: { id: created.id },
        include: { lines: { include: { account: { select: { code: true } } } } },
      });
    });
    return rowToEntry(row);
  }

  async listPeriods(): Promise<AccountingPeriod[]> {
    const rows = await prisma.erpPeriod.findMany({ orderBy: { code: "asc" } });
    return rows.map(rowToPeriod);
  }

  async lockPeriod(period: string, _lockedById: string, now: Date): Promise<AccountingPeriod> {
    const [year, month] = period.split("-").map(Number);
    const startsOn = new Date(Date.UTC(year as number, (month as number) - 1, 1));
    const endsOn = new Date(Date.UTC(year as number, month as number, 0));
    const row = await prisma.erpPeriod.upsert({
      where: { code: period },
      update: { lockedAt: now },
      create: { code: period, startsOn, endsOn, lockedAt: now },
    });
    return rowToPeriod(row);
  }
}

/** Shared Prisma instance used by the ERP journal API route. */
export const erpStore: ErpStore = new PrismaErpStore();

/* ------------------------------------------------------------------ */
/* Journal aggregates (perf S2)                                        */
/* ------------------------------------------------------------------ */

/**
 * accountBalances (ledger.ts) computed in SQL (perf S2): Σ debit /
 * credit per account over POSTED entries' lines, grouped by account.
 * Identical output to the JS fold: only accounts with at least one
 * posted line appear (a groupBy group exists only for such lines),
 * balancePoisha = debit − credit, sorted by account code ascending
 * (same localeCompare order for the ASCII chart codes).
 */
export async function fetchAccountBalances(): Promise<AccountBalance[]> {
  const groups = await prisma.erpJournalLine.groupBy({
    by: ["accountId"],
    where: { entry: { status: "posted" } },
    _sum: { debitPoisha: true, creditPoisha: true },
  });
  if (groups.length === 0) return [];
  const accounts = await prisma.erpAccount.findMany({
    where: { id: { in: groups.map((g) => g.accountId) } },
    select: { id: true, code: true },
  });
  const codeById = new Map(accounts.map((a) => [a.id, a.code]));
  return groups
    .map((g) => {
      const debitPoisha = g._sum.debitPoisha ?? 0;
      const creditPoisha = g._sum.creditPoisha ?? 0;
      return {
        accountCode: codeById.get(g.accountId) ?? "",
        debitPoisha,
        creditPoisha,
        balancePoisha: debitPoisha - creditPoisha,
      };
    })
    .sort((a, b) => a.accountCode.localeCompare(b.accountCode));
}

/** Journal entry counts by stored status (perf S2) — the admin
 *  page's total / posted / draft stats without loading the journal.
 *  `total` counts every entry row, matching entries.length before. */
export async function fetchJournalEntryCounts(): Promise<{
  total: number;
  byStatus: Record<string, number>;
}> {
  const groups = await prisma.erpJournalEntry.groupBy({
    by: ["status"],
    _count: { _all: true },
  });
  const byStatus: Record<string, number> = {};
  let total = 0;
  for (const g of groups) {
    byStatus[g.status] = g._count._all;
    total += g._count._all;
  }
  return { total, byStatus };
}

/* ------------------------------------------------------------------ */
/* Sales VAT rows (wave 7)                                             */
/* ------------------------------------------------------------------ */

/** "YYYY-MM-DD" on the Asia/Dhaka calendar for a stored timestamp. */
function dhakaDateOf(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * Sales-side VAT rows for buildVatReport: orders that carry a RECORDED
 * VAT split (Order.vatPoisha / vatRateBps, written at create time only
 * when a rate was configured in Settings — see src/orders/repository).
 * Orders without a recorded split contribute NOTHING here: the split
 * is never reconstructed after the fact. Cancelled and soft-deleted
 * orders are excluded (the dashboard's sales convention). Purchase
 * rows do not exist — there is no purchase/invoice ledger yet — so the
 * report built from these rows is sales-VAT only.
 */
export async function listSalesVatRows(fromDate: string, toDate: string): Promise<VatRow[]> {
  // Coarse UTC window around the Dhaka date range (Dhaka is UTC+6, so
  // ±2 days always covers it); buildVatReport applies the exact
  // Dhaka-date filter to the mapped rows.
  const from = new Date(`${fromDate}T00:00:00.000Z`);
  from.setUTCDate(from.getUTCDate() - 2);
  const to = new Date(`${toDate}T00:00:00.000Z`);
  to.setUTCDate(to.getUTCDate() + 2);
  const rows = await prisma.order.findMany({
    where: {
      vatPoisha: { not: null },
      vatRateBps: { not: null },
      deletedAt: null,
      status: { not: "CANCELLED" },
      createdAt: { gte: from, lt: to },
    },
    select: { createdAt: true, totalPoisha: true, vatPoisha: true, vatRateBps: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({
    date: dhakaDateOf(r.createdAt),
    kind: "sale" as const,
    netPoisha: r.totalPoisha - (r.vatPoisha ?? 0),
    vatPoisha: r.vatPoisha ?? 0,
    vatRateBps: r.vatRateBps ?? 0,
  }));
}
