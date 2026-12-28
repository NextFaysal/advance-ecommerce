// Meilisearch index mapping — Step 10 contract.
// Bangla + Banglish aware, typo-tolerant. The real indexer (Step 10) must use
// exactly these searchable/filterable/sortable attributes so admin and storefront
// search behave the same.
import type { ProductType } from "./types";

/** Banglish -> Bangla synonym groups. Kept small and curated; admin can extend it. */
export const BANGLISH_SYNONYMS: Record<string, string[]> = {
  jama: ["জামা"],
  jamah: ["জামা"],
  sharee: ["শাড়ি", "শাড়ি"],
  sari: ["শাড়ি"],
  panjabi: ["পাঞ্জাবি"],
  punjabi: ["পাঞ্জাবি"],
  kurti: ["কুর্তি"],
  salwar: ["সালোয়ার"],
  hijab: ["হিজাব"],
  tshirt: ["টি-শার্ট"],
  "t-shirt": ["টি-শার্ট"],
  shirt: ["শার্ট"],
  pant: ["প্যান্ট"],
  shoes: ["জুতা"],
  juta: ["জুতা"],
  bag: ["ব্যাগ"],
  watch: ["ঘড়ি"],
  ghori: ["ঘড়ি"],
  mobile: ["মোবাইল"],
  phone: ["মোবাইল", "ফোন"],
  charger: ["চার্জার"],
  skincare: ["স্কিনকেয়ার"],
  cream: ["ক্রিম"],
};

/** Normalize a query for matching: trim, lowercase latin, collapse spaces. */
export function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Expand a Banglish query token with its Bangla synonyms for client-side hinting.
 *  Meilisearch itself gets the same synonyms via its synonyms API (see index config below).
 */
export function expandQueryTokens(query: string): string[] {
  const tokens = normalizeSearchQuery(query).split(" ").filter(Boolean);
  const expanded = new Set<string>(tokens);
  for (const token of tokens) {
    for (const synonym of BANGLISH_SYNONYMS[token] ?? []) {
      expanded.add(synonym);
    }
  }
  return [...expanded];
}

export interface MeilisearchProductDocument {
  id: string;
  slug: string;
  /** Lifecycle status — filterable so public queries can hard-require
   *  ACTIVE. Only ACTIVE products are ever written to the public index
   *  (see indexer.ts); this field is the second, query-time gate. */
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  titleBn: string;
  titleEn: string;
  descriptionBn: string;
  descriptionEn: string;
  categorySlug: string;
  brandName: string | null;
  /** Product type (wave F4, 2026-12-07): filterable so the public
   *  `type` filter (e.g. the Bazaar combo rail's ?type=BUNDLE) is
   *  enforced by the engine too — previously the document carried
   *  no type at all, so a text query silently bypassed the filter
   *  the Postgres path applies in SQL. */
  type: ProductType;
  tags: string[];
  /** Integer poisha — filterable range, never float */
  minPricePoisha: number;
  maxPricePoisha: number;
  inStock: boolean;
  ratingAverage: number | null;
  createdAt: string;
}

export const PRODUCTS_INDEX_CONFIG = {
  primaryKey: "id",
  searchableAttributes: [
    "titleBn",
    "titleEn",
    "descriptionBn",
    "descriptionEn",
    "brandName",
    "tags",
    "categorySlug",
  ],
  filterableAttributes: [
    "status",
    "categorySlug",
    "brandName",
    "type",
    "tags",
    "minPricePoisha",
    "maxPricePoisha",
    "inStock",
    "ratingAverage",
  ],
  sortableAttributes: ["minPricePoisha", "ratingAverage", "createdAt"],
  // Typo tolerance: 1 typo for short words, 2 for longer — Meilisearch default
  // typoTolerance: { enabled: true, minWordSizeForTypos: { oneTypo: 4, twoTypos: 8 } }
  // Synonyms: upload BANGLISH_SYNONYMS (flattened to Meilisearch format) via
  // POST /indexes/products/settings/synonyms when the indexer runs in Step 10.
  typoTolerance: { enabled: true, minWordSizeForTypos: { oneTypo: 4, twoTypos: 8 } },
} as const;

export type SortOption =
  | "relevance"
  | "price-asc"
  | "price-desc"
  | "rating"
  | "newest"
  | "best-selling";

export interface ProductFilter {
  query?: string;
  categorySlug?: string;
  brandName?: string;
  /**
   * Product-type equality filter (wave: Bazaar combo rail): a
   * product matches when its `type` column equals this value
   * (e.g. "BUNDLE"). Enforced in SQL by buildListWhere and
   * re-checked by applyProductFilter, like the other scalar
   * predicates.
   */
  type?: ProductType;
  minPricePoisha?: number;
  maxPricePoisha?: number;
  inStockOnly?: boolean;
  /**
   * Variant-attribute equality filters (wave 14, doc 16 P6), e.g.
   * { size: "L", color: "লাল" }. A product matches when ONE active
   * variant carries ALL of the pairs in its attributes JSON — the same
   * single-`some` semantics the Prisma list path builds in SQL. The
   * public route fills this from repeated `attr=key:value` params.
   */
  attributeFilters?: Record<string, string>;
  /**
   * Minimum average rating (wave 16 parent fix): Product.ratingAverage
   * is a maintained column (recomputed from APPROVED reviews), so the
   * Prisma list path filters it in SQL and the total stays exact.
   * Products with no approved reviews (ratingAverage null) never match.
   */
  ratingMin?: number;
  sort?: SortOption;
  /**
   * Sales ranking for the "best-selling" sort (Wave B): productId →
   * rank index (0 = best seller), built from REAL order data by
   * src/catalog/sales-rank.ts and injected by the search service —
   * the repository/applyProductFilter layer never queries orders
   * itself. Products absent from the map have no qualifying sales
   * and fall back to newest-first within the sort. Absent/empty map
   * = no signal at all: the sort degrades to newest-first outright.
   *
   * O2 (2026-12-07): the PRIMARY best-selling path no longer reads
   * this map — the repository orders by the materialized
   * Product.salesRank column in SQL (sales-rank.ts persists it on
   * every recompute). The map survives as (a) applyProductFilter's
   * comparator input for the in-memory/mock paths and (b) the
   * repository's bounded by-id fallback for the window before the
   * first refresh has materialized the columns.
   */
  salesRank?: ReadonlyMap<string, number>;
}

/** Apply filter+sort to a mock list (mirrors the Meilisearch query the real
 *  service will build). Used by shop/search pages until Step 10 wiring lands. */
export function applyProductFilter<T extends {
  id: string;
  slug: string;
  categorySlug: string;
  brandName: string | null;
  type: ProductType;
  // Wave B: accepts BOTH the admin variant shape (exact `stock`) and
  // the public shape (stock booleans, no exact count) — the in-stock
  // predicate below reads whichever the caller carries.
  variants: { pricePoisha: number; stock?: number; inStock?: boolean; isActive: boolean; attributes?: Record<string, string> }[];
  ratingAverage: number | null;
  createdAt: string;
  title: { bn: string; en: string };
  // Wave D3: optional so lean card shapes still satisfy the
  // constraint; when present they join the search haystack, mirroring
  // the SQL where + Meilisearch document fields.
  description?: { bn: string; en: string };
  tags?: string[];
}>(products: T[], filter: ProductFilter): T[] {
  let out = [...products];
  if (filter.query) {
    const terms = expandQueryTokens(filter.query);
    out = out.filter((p) => {
      const haystack =
        `${p.title.bn} ${p.title.en} ${p.description?.bn ?? ""} ${p.description?.en ?? ""} ` +
        `${p.brandName ?? ""} ${(p.tags ?? []).join(" ")} ${p.slug}`.toLowerCase();
      return terms.some((t) => haystack.includes(t.toLowerCase()));
    });
  }
  if (filter.categorySlug) out = out.filter((p) => p.categorySlug === filter.categorySlug);
  if (filter.brandName) out = out.filter((p) => p.brandName === filter.brandName);
  if (filter.type) out = out.filter((p) => p.type === filter.type);
  if (filter.ratingMin !== undefined) {
    out = out.filter((p) => (p.ratingAverage ?? 0) >= filter.ratingMin!);
  }
  if (filter.inStockOnly) {
    out = out.filter((p) =>
      p.variants.some((v) => v.isActive && (v.inStock ?? ((v.stock ?? 0) > 0))),
    );
  }
  if (filter.minPricePoisha !== undefined) {
    out = out.filter((p) =>
      p.variants.some((v) => v.isActive && v.pricePoisha >= (filter.minPricePoisha ?? 0)),
    );
  }
  if (filter.maxPricePoisha !== undefined) {
    out = out.filter((p) =>
      p.variants.some((v) => v.isActive && v.pricePoisha <= (filter.maxPricePoisha ?? 0)),
    );
  }
  const attributeEntries = filter.attributeFilters ? Object.entries(filter.attributeFilters) : [];
  if (attributeEntries.length > 0) {
    // Single-variant semantics (parity with the Prisma JSON-path
    // `some`): ONE active variant must carry every key:value pair.
    out = out.filter((p) =>
      p.variants.some(
        (v) => v.isActive && attributeEntries.every(([k, val]) => v.attributes?.[k] === val),
      ),
    );
  }
  const minPrice = (p: T): number => {
    const prices = p.variants.filter((v) => v.isActive).map((v) => v.pricePoisha);
    return prices.length ? Math.min(...prices) : 0;
  };
  switch (filter.sort) {
    case "price-asc":
      out.sort((a, b) => minPrice(a) - minPrice(b));
      break;
    case "price-desc":
      out.sort((a, b) => minPrice(b) - minPrice(a));
      break;
    case "rating":
      out.sort((a, b) => (b.ratingAverage ?? 0) - (a.ratingAverage ?? 0));
      break;
    case "newest":
      out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      break;
    case "best-selling": {
      // Ranked products first (best seller = lowest rank index);
      // products with no qualifying sales keep newest-first order
      // among themselves — the documented fallback for thin data.
      const rank = filter.salesRank;
      out.sort((a, b) => {
        const ra = rank?.get(a.id) ?? Number.POSITIVE_INFINITY;
        const rb = rank?.get(b.id) ?? Number.POSITIVE_INFINITY;
        if (ra !== rb) return ra - rb;
        return b.createdAt.localeCompare(a.createdAt);
      });
      break;
    }
    default:
      break;
  }
  return out;
}
