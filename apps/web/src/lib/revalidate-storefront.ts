import { revalidatePath } from "next/cache";
import { evictPublicReadCache } from "@/catalog/server-read";
import { evictCached } from "@/lib/ttl-cache";

/**
 * Wave I2 (2026-12-29): flush storefront ISR + in-process catalog
 * caches after an admin mutation that changes public content
 * (categories, products, brands, pages, vendors, reviews, media…).
 *
 * Cache stays for speed — this only marks pages stale at the moment
 * the merchant changes something, so the next visitor regenerates
 * with fresh data instead of waiting out the ISR window (was up to
 * 5 min per page, independently). Layout scope because header/footer
 * (category menu, store identity) render on every page.
 *
 * Safe to call at handler start: revalidation only marks stale;
 * regeneration happens on a later visitor request, after the
 * mutation in this request has committed. A failed mutation costs
 * one unnecessary regeneration, nothing more.
 */
export function revalidateStorefront(): void {
  try {
    revalidatePath("/", "layout");
  } catch {
    // Outside a request context (scripts/tests) — nothing to flush.
  }
  evictPublicReadCache();
  evictCached("catalog:sales-rank");
}
