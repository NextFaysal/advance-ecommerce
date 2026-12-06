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
// throws.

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

async function loadSalesRanking(): Promise<string[]> {
  try {
    // Dynamic import, mirroring getCatalogRepository: when the DB
    // package cannot load, the ranking is empty rather than fatal.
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
    if (grouped.length === 0) return [];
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
    return [...unitsByProduct.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([productId]) => productId);
  } catch {
    return [];
  }
}

/**
 * Product ids ranked by units sold over the last
 * SALES_RANK_WINDOW_DAYS days, best seller first. Empty when the
 * store has no qualifying sales or the DB is unavailable — callers
 * treat empty as "no signal" and fall back to newest-first.
 */
export function getSalesRanking(): Promise<string[]> {
  return cached("catalog:sales-rank", SALES_RANK_TTL_MS, loadSalesRanking);
}

/** The same ranking as productId → rank index (0 = best seller). */
export async function getSalesRankMap(): Promise<Map<string, number>> {
  const ids = await getSalesRanking();
  return new Map(ids.map((id, i) => [id, i] as const));
}
