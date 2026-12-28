// Public product search — Meilisearch-first, Postgres fallback, LIVE
// 2026-10-24.
//
// Flow for a text query:
//  1. Ask Meilisearch (short timeout, ids only). It ranks, applies the
//     Banglish synonyms and the unconditional `status = "ACTIVE"`
//     filter.
//  2. HYDRATE the returned ids from Postgres and re-check status
//     there: Postgres is the source of truth, so a stale index
//     document (e.g. a product flipped to DRAFT whose delete has not
//     landed yet) can NEVER surface publicly. Hydration also supplies
//     the full public shape (variants/images, cost already stripped by
//     toPublicProduct) that index documents deliberately do not carry.
//  3. ANY Meilisearch problem (unconfigured, unreachable, timeout,
//     error) degrades to the Postgres path (repository listProducts +
//     applyProductFilter — the pre-Meilisearch behaviour).
//
// The result ALWAYS names the engine that actually answered in
// `engine` ("meilisearch" | "postgres"); routes/pages surface it in
// their meta/UI instead of pretending. Non-query list requests skip
// Meilisearch entirely and are served (and labelled) as Postgres.
//
// Before either engine sees the query, it passes through the
// deterministic Banglish expansion (src/search/banglish.ts, wave
// 57B): Romanised tokens gain their canonical Bangla + English
// forms, appended only — so both engines share the same recall
// gain and the applied mapping is reported as `banglish`.

import type { CatalogRepository } from "./service";
import { getPublicProducts } from "./service";
import type { ProductFilter } from "./search";
import { searchMeilisearchProducts } from "./indexer";
import { toPublicProduct } from "./types";
import type { PublicProduct } from "./types";
import { expandQuery } from "../search/banglish";
import type { BanglishMappedToken } from "../search/banglish";
import { getSalesRankMap } from "./sales-rank";

export type SearchEngine = "meilisearch" | "postgres";

export interface PublicSearchResult {
  products: PublicProduct[];
  total: number;
  page: number;
  pageSize: number;
  engine: SearchEngine;
  /**
   * Banglish expansion actually applied to this search (wave 57B):
   * the canonical tokens that were APPENDED to the user's query.
   * Present only when at least one token mapped; routes surface it
   * in meta and the /search page shows it as a hint. The user's own
   * tokens are never removed (see src/search/banglish.ts).
   */
  banglish?: { mapped: BanglishMappedToken[] };
}

export async function searchPublicProducts(
  repo: CatalogRepository,
  filter: ProductFilter & { page?: number; pageSize?: number },
): Promise<PublicSearchResult> {
  const page = Math.max(1, filter.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 20));
  const query = filter.query?.trim() ?? "";

  // Banglish expansion (wave 57B) happens HERE — the one seam both
  // engines pass through: the expanded query (user tokens + appended
  // canonical Bangla/English tokens) drives Meilisearch AND the
  // Postgres fallback, so both engines gain the same recall. The
  // caller's filter is left untouched; only the query handed to the
  // engines changes, and the mapping is reported on the result.
  const expansion = query ? expandQuery(query) : null;
  const effectiveQuery = expansion ? expansion.expanded : query;
  const banglishMeta =
    expansion && expansion.mappedTokens.length > 0
      ? { mapped: expansion.mappedTokens }
      : undefined;

  // Attribute filters (wave 14) live only in Postgres (the Meilisearch
  // document carries no variant attributes), so an attr-filtered
  // request goes straight to the Postgres path below.
  const hasAttributeFilters =
    filter.attributeFilters !== undefined && Object.keys(filter.attributeFilters).length > 0;

  // Best-selling sort (Wave B): the sales ranking is not a search
  // index attribute — it lives in Postgres order data and is cached
  // in-process (./sales-rank) — so a best-selling request goes
  // straight to the Postgres path below with the ranking injected,
  // exactly like attribute-filtered requests. O2 (2026-12-07): the
  // Postgres path now orders by the MATERIALIZED Product.salesRank
  // column in SQL; the injected map remains only as the repository's
  // pre-materialization fallback. The Meilisearch bypass itself is
  // unchanged — a best-selling request never reaches the index.
  const hasSalesSort = filter.sort === "best-selling";

  if (query && !hasAttributeFilters && !hasSalesSort) {
    const outcome = await searchMeilisearchProducts({ ...filter, query: effectiveQuery, page, pageSize });
    if (outcome.ok) {
      // Hydrate in Meilisearch ranking order; drop anything Postgres
      // says is missing or not ACTIVE (the stale-document gate). The
      // wave-14 publishAt gate rides the same check: a scheduled
      // product must not surface through a stale index document.
      const now = Date.now();
      const hydrated: PublicProduct[] = [];
      // Perf wave (2026-12-06): ONE batched read for the whole page
      // of ids (was one getProductById per hit — an N+1 against
      // Postgres on every search). The re-check loop below is
      // unchanged and still walks outcome.ids in Meilisearch ranking
      // order; the map only changes how the rows are fetched.
      const byId = new Map(
        (await repo.getProductsByIds(outcome.ids)).map((p) => [p.id, p] as const),
      );
      for (const id of outcome.ids) {
        const product = byId.get(id);
        if (
          product &&
          product.status === "ACTIVE" &&
          (product.publishAt === null || new Date(product.publishAt).getTime() <= now)
        ) {
          // inStockOnly alignment (doc 17 batch O1): the index's
          // `inStock` boolean is computed at reindex time, but order
          // and POS stock movements do not reindex — a variant sold
          // out since the last reindex would still pass the engine's
          // `inStock = true` clause. Hydration reads the LIVE variant
          // cache from Postgres, so re-check it here and drop what
          // checkout would refuse, exactly as applyProductFilter does
          // on the Postgres path. (The engine `total` still counts
          // every matched document, so a page can come back short —
          // same caveat the stale-status gate above already carries.)
          if (
            filter.inStockOnly &&
            !product.variants.some((v) => v.isActive && v.stock > 0)
          ) {
            continue;
          }
          // ratingMin alignment (wave 47): the engine never filters
          // by rating (its ratingAverage only feeds the rating sort),
          // and the indexed value is reindex-time besides, while
          // hydration carries the LIVE maintained column from
          // Postgres — re-check the floor here so a Meilisearch
          // answer cannot surface products the Postgres path's SQL
          // `gte` would have excluded. (The engine `total` still
          // counts every matched document, so a page can come back
          // short — same caveat the inStock re-check above carries.)
          if (
            filter.ratingMin !== undefined &&
            (product.ratingAverage ?? 0) < filter.ratingMin
          ) {
            continue;
          }
          // type alignment (F4): buildSearchFilter now asks the
          // engine for the type clause too, but an index built
          // before the `type` attribute existed (or a document
          // written before a type change) can still return a
          // wrong-type hit — re-check against the LIVE Postgres row
          // exactly like the status/inStock/rating gates above, so
          // ?type=BUNDLE with a query can never surface a non-bundle
          // the Postgres path's SQL equality would have excluded.
          if (filter.type !== undefined && product.type !== filter.type) {
            continue;
          }
          hydrated.push(toPublicProduct(product));
        }
      }
      // Wave D3 (2026-12-29): a configured-but-empty/stale index
      // answers ok with zero hits, and previously that empty answer
      // was trusted — every search on such an install returned
      // nothing even though Postgres had matches (the live "honey"
      // report class). Zero hits on page 1 — or hits that ALL fail
      // hydration's live re-checks — now fall through to the
      // Postgres path below, which is the source of truth anyway.
      // Cost: one extra query on a genuine no-results search.
      // Later pages keep the engine answer (an empty page 2 of a
      // non-empty result set is not an index-health signal).
      if (page > 1 || hydrated.length > 0) {
        return {
          products: hydrated,
          total: outcome.total,
          page,
          pageSize,
          engine: "meilisearch",
          ...(banglishMeta ? { banglish: banglishMeta } : {}),
        };
      }
    }
    // Fall through to Postgres on any Meilisearch failure — search
    // availability never depends on the search engine being up.
  }

  const fallback = await getPublicProducts(repo, {
    ...filter,
    ...(query ? { query: effectiveQuery } : {}),
    // Wave B / O2: hand the repository the cached sales ranking.
    // Since O2 it is only the fallback for the window before the
    // ranking has been materialized into Product.salesRank (the
    // repository's SQL ordering is the primary path); an empty map
    // degrades the sort to newest-first downstream.
    ...(hasSalesSort ? { salesRank: await getSalesRankMap() } : {}),
    page,
    pageSize,
  });
  return { ...fallback, engine: "postgres", ...(banglishMeta ? { banglish: banglishMeta } : {}) };
}
