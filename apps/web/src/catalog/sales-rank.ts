// Real per-product sales ranking (Wave B, 2026-12-06) — the signal
// behind the home "Top Selling" rails and the shop's "best-selling"
// sort. Before this module those rails were the newest-first product
// list wearing a bestseller label; now they are ranked by units
// actually sold.
//
// Source of truth: OrderItem rows joined to their Order (an item
// reaches its product through its variant). An item counts only
// when its order is a genuine sale — the COUNTED statuses below.
// Excluded, and why:
//   INCOMPLETE        — checkout never finished; no sale happened.
//   FAILED            — the order failed outright.
//   CANCELLED         — cancelled before fulfilment.
//   RETURN_REQUESTED / RETURNING / RETURNED — the goods came (or are
//                       coming) back; counting them would rank the
//                       products customers send back as best sellers.
//   REFUNDED          — money returned; not a kept sale.
// Soft-deleted orders (deletedAt set) never count. Quantities are
// summed per product across all of its variants over a rolling
// 90-day window; ties break on product id so the order is stable.
//
// The ranking is DISPLAY-GRADE: cached in-process for 10 minutes
// (src/lib/ttl-cache — the same memoisation style as the settings /
// theme-option caches), so it may lag reality by up to the TTL.
// Checkout never reads it. Any failure (DB package unavailable,
// query error) resolves to an EMPTY ranking and every caller falls
// back to its previous newest-first behaviour; this module never
// throws. A failure is NOT cached (F4, 2026-12-07): the loader
// throws, ttl-cache evicts the rejected promise, and only the
// failing caller sees the empty fallback — the next caller retries
// the load instead of serving a failure as an empty ranking for
// the whole TTL.
//
// O2 materialization (2026-12-07): every recompute (cache miss) also
// persists the ranking onto the Product rows it describes —
// unitsSold90d (raw units) + salesRank (0-based position) — so the
// shop's best-selling sort can ORDER BY the column in SQL instead
// of ranking the whole catalogue in memory. Persistence is
// best-effort: it writes only rows whose values actually changed,
// and any failure is swallowed (the in-memory ranking is still
// returned; the columns simply stay stale until the next successful
// refresh). F4: persistence now also runs for an EMPTY recompute —
// a store whose sales all aged out of the window gets its stale
// materialized ranks RESET (persistSalesRanking resets rows absent
// from the ranking), instead of the old behaviour where an empty
// result skipped persistence and the expired ranking sorted
// forever.

import { cached } from "@/lib/ttl-cache";
import { qtyNumber } from "@/lib/quantity";

/** Rolling window the ranking looks back over. */
export const SALES_RANK_WINDOW_DAYS = 90;

/** How long a computed ranking is served from memory. */
export const SALES_RANK_TTL_MS = 10 * 60_000;

/** Order statuses whose items count as real sales (see header). */
const COUNTED_ORDER_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "PROCESSING",
  "PACKED",
  "SHIPPED",
  "DELIVERED",
  "EXCHANGED",
] as const;

/** One ranked product: id + units sold inside the window. */
interface RankedEntry {
  productId: string;
  units: number;
}

/**
 * Persist a freshly computed ranking onto Product.unitsSold90d /
 * Product.salesRank (O2 — see the module header). Best-effort by
 * contract: callers wrap this so a write failure never breaks the
 * read path. Only rows whose stored values differ are written, and
 * products that fell OUT of the ranking are reset to the defaults
 * (units 0, rank NULL) so a product that ages out of the 90-day
 * window stops sorting as a best seller.
 */
type DbPrisma = (typeof import("@advance-ecommerce/db"))["prisma"];

async function persistSalesRanking(prisma: DbPrisma, entries: RankedEntry[]): Promise<void> {
  const rankedIds = entries.map((e) => e.productId);
  // Reset stale rows: previously ranked, absent from the new ranking.
  await prisma.product.updateMany({
    where: {
      id: { notIn: rankedIds },
      OR: [{ salesRank: { not: null } }, { unitsSold90d: { not: 0 } }],
    },
    data: { salesRank: null, unitsSold90d: 0 },
  });
  // Diff against the stored values so a steady-state refresh writes
  // nothing (and never churns Product.updatedAt on untouched rows).
  const current = await prisma.product.findMany({
    where: { id: { in: rankedIds } },
    select: { id: true, unitsSold90d: true, salesRank: true },
  });
  const currentById = new Map(current.map((p) => [p.id, p] as const));
  const writes: Array<{ productId: string; units: number; rank: number }> = [];
  entries.forEach((entry, rank) => {
    const stored = currentById.get(entry.productId);
    // A ranked id with no Product row (deleted between the groupBy
    // and now) has nothing to write to — skip it.
    if (stored && (stored.unitsSold90d !== entry.units || stored.salesRank !== rank)) {
      writes.push({ productId: entry.productId, units: entry.units, rank });
    }
  });
  // Batched updateMany inside chunked transactions: updateMany (not
  // update) so a row vanishing mid-refresh counts 0 instead of
  // aborting the batch with P2025.
  const CHUNK = 200;
  for (let i = 0; i < writes.length; i += CHUNK) {
    const slice = writes.slice(i, i + CHUNK);
    await prisma.$transaction(
      slice.map((w) =>
        prisma.product.updateMany({
          where: { id: w.productId },
          data: { unitsSold90d: w.units, salesRank: w.rank },
        }),
      ),
    );
  }
}

/**
 * The cache loader. THROWS on any load failure (DB package
 * unavailable, query error): ttl-cache evicts rejected loads, so a
 * transient failure is never cached as an empty ranking (F4) —
 * getSalesRanking converts the throw to the empty fallback for the
 * caller that hit it, and the next caller retries fresh. A
 * SUCCESSFUL load always persists its materialization, including
 * an empty ranking (the reset of stale ranks — see header).
 */
async function loadSalesRanking(): Promise<string[]> {
  // Dynamic import, mirroring getCatalogRepository: when the DB
  // package cannot load, the loader throws and the ranking reads
  // empty for that caller rather than being cached as empty.
  const { prisma } = await import("@advance-ecommerce/db");
  const since = new Date(Date.now() - SALES_RANK_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const grouped = await prisma.orderItem.groupBy({
    by: ["variantId"],
    where: {
      order: {
        status: { in: [...COUNTED_ORDER_STATUSES] },
        deletedAt: null,
        createdAt: { gte: since },
      },
    },
    _sum: { quantity: true },
  });
  const entries: RankedEntry[] = [];
  if (grouped.length > 0) {
    const variants = await prisma.productVariant.findMany({
      where: { id: { in: grouped.map((g) => g.variantId) } },
      select: { id: true, productId: true },
    });
    const productByVariant = new Map(variants.map((v) => [v.id, v.productId] as const));
    const unitsByProduct = new Map<string, number>();
    for (const g of grouped) {
      const productId = productByVariant.get(g.variantId);
      if (!productId) continue;
      unitsByProduct.set(
        productId,
        (unitsByProduct.get(productId) ?? 0) + qtyNumber(g._sum.quantity ?? 0),
      );
    }
    entries.push(
      ...[...unitsByProduct.entries()]
        .map(([productId, units]) => ({ productId, units }))
        .sort((a, b) => b.units - a.units || a.productId.localeCompare(b.productId)),
    );
  }
  // O2 + F4: materialize the ranking for the SQL best-selling sort
  // on EVERY successful recompute — an empty entries list is a real
  // result ("no qualifying sales in the window"), and persisting it
  // is what resets previously materialized ranks back to NULL/0.
  // Persistence itself stays best-effort: failures are swallowed.
  try {
    await persistSalesRanking(prisma, entries);
  } catch {
    // Columns stay stale until the next successful refresh;
    // the in-memory ranking returned below is unaffected.
  }
  return entries.map((e) => e.productId);
}

/**
 * Product ids ranked by units sold over the last
 * SALES_RANK_WINDOW_DAYS days, best seller first. Empty when the
 * store has no qualifying sales or the DB is unavailable — callers
 * treat empty as "no signal" and fall back to newest-first.
 */
export function getSalesRanking(): Promise<string[]> {
  return cached("catalog:sales-rank", SALES_RANK_TTL_MS, loadSalesRanking).catch(() => []);
}

/** The same ranking as productId → rank index (0 = best seller). */
export async function getSalesRankMap(): Promise<Map<string, number>> {
  const ids = await getSalesRanking();
  return new Map(ids.map((id, i) => [id, i] as const));
}
