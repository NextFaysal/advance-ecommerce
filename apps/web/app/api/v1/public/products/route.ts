import { NextResponse } from "next/server";
import { getCatalogRepository, handleServiceError } from "@/catalog/api";
import { searchPublicProducts } from "@/catalog/search-service";
import { PRODUCT_TYPES } from "@/catalog/service";
import type { ProductType } from "@/catalog/types";
import { catalogCacheHeaders } from "@/lib/http-cache";
import { attachSoldByToProducts } from "@/vendors/public-presence";

// GET /api/v1/public/products — public list + search. With ?q= the
// search service answers Meilisearch-first and degrades to Postgres;
// meta.engine names the engine that ACTUALLY answered ("meilisearch"
// or "postgres") — never a pretended source. Cost price is stripped
// by toPublicProduct inside the service, never by the client.
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const page = Number(url.searchParams.get("page") ?? "1");
    const pageSize = Number(url.searchParams.get("pageSize") ?? "20");
    const min = url.searchParams.get("minPricePoisha");
    const max = url.searchParams.get("maxPricePoisha");
    const sortParam = url.searchParams.get("sort");
    // Rating floor (wave 47): only the two thresholds the shop UI
    // offers are honoured — anything else means no rating filter,
    // mirroring the shop page's parseRating contract. ratingMin is
    // enforced in SQL on the Postgres path and re-checked during
    // Meilisearch hydration (see search-service).
    const ratingParam = url.searchParams.get("rating");
    const ratingMin = ratingParam === "4" ? 4 : ratingParam === "3" ? 3 : undefined;
    // Product-type filter (Bazaar combo wave follow-up): the shop's
    // ?type= param, validated against the catalogue's type enum —
    // anything else means no type filter, mirroring the rating
    // contract above. ProductFilter.type is enforced in SQL on the
    // Postgres path and re-checked during Meilisearch hydration.
    const typeParam = url.searchParams.get("type");
    const type: ProductType | undefined = (PRODUCT_TYPES as readonly string[]).includes(
      typeParam ?? "",
    )
      ? (typeParam as ProductType)
      : undefined;
    // Wave 14: repeated `attr=key:value` params (split on the FIRST
    // colon — values may themselves contain colons). Malformed pairs
    // (no colon, empty key or value) are ignored, never fatal.
    const attributeFilters: Record<string, string> = {};
    for (const raw of url.searchParams.getAll("attr")) {
      const sep = raw.indexOf(":");
      if (sep <= 0 || sep === raw.length - 1) continue;
      attributeFilters[raw.slice(0, sep)] = raw.slice(sep + 1);
    }
    const repo = await getCatalogRepository();
    const result = await searchPublicProducts(repo, {
      query: url.searchParams.get("q") ?? undefined,
      categorySlug: url.searchParams.get("category") ?? undefined,
      brandName: url.searchParams.get("brand") ?? undefined,
      attributeFilters: Object.keys(attributeFilters).length > 0 ? attributeFilters : undefined,
      minPricePoisha: min !== null ? Number(min) : undefined,
      maxPricePoisha: max !== null ? Number(max) : undefined,
      inStockOnly: url.searchParams.get("inStock") === "true",
      ratingMin,
      type,
      sort:
        sortParam === "price-asc" ||
        sortParam === "price-desc" ||
        sortParam === "rating" ||
        sortParam === "newest" ||
        sortParam === "best-selling"
          ? sortParam
          : "relevance",
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 20,
    });
    // Phase 7: sold-by attribution on the list payload — present
    // only when module.multi_vendor is ON and the product is
    // vendor-published; otherwise the payload is unchanged.
    const products = await attachSoldByToProducts(result.products);
    return NextResponse.json(
      {
        data: products,
        meta: {
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
          engine: result.engine,
          // Wave 57B: the Banglish canonical tokens the search
          // service appended to the query (only when any mapped) —
          // the /search page renders them as its "খুঁজছেন:" hint.
          ...(result.banglish ? { banglish: result.banglish } : {}),
        },
      },
      // Speed wave: identical for every visitor — let the CDN serve
      // it. 300s fresh + 900s SWR (raised from 60s on 2026-10-29):
      // a cold origin generation of the pageSize=100 variant takes
      // ~5s on Neon, so the fresh window is kept wide; the data is
      // display-only and checkout re-validates price/stock live.
      { headers: catalogCacheHeaders(300, 900) },
    );
  } catch (error) {
    return handleServiceError(error);
  }
}
