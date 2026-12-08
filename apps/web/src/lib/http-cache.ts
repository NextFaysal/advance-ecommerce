/**
 * Cache-Control helpers for public read endpoints (speed wave,
 * 2026-10-26).
 *
 * Public catalog data (product lists, product detail, categories,
 * brands, site content) is identical for every visitor, so the CDN
 * may serve it from the edge: `s-maxage` seconds of freshness, then
 * stale-while-revalidate while one origin request refreshes it.
 * Prices/stock can therefore lag up to the s-maxage window — checkout
 * always re-validates price and stock against the live DB, so a
 * stale card can never sell at a wrong price or oversell.
 *
 * NEVER use these headers on account, cart, checkout, payment, admin
 * or any per-user response.
 *
 * S4 (2026-12-08) — why THREE headers carry the same value:
 * the plain `Cache-Control` alone was NOT retaining entries on
 * Vercel's CDN for dynamic (non-prerendered) routes: live probes of
 * /api/v1/public/products showed the client-visible header reduced
 * to just "public" and x-vercel-cache HITs expiring after ~1–2s
 * instead of the declared s-maxage. Two documented Vercel behaviours
 * explain the visible half: (1) when Cache-Control is the only cache
 * header, Vercel CONSUMES the s-maxage / stale-while-revalidate /
 * stale-if-error directives for its CDN and forwards only the
 * remainder ("public") to the browser; (2) the targeted headers
 * below take priority over Cache-Control for the CDN —
 * `Vercel-CDN-Cache-Control` first (Vercel-only, consumed, never
 * forwarded), then `CDN-Cache-Control` (RFC 9213; forwarded, so any
 * downstream CDN honours the same TTL). Emitting all three makes
 * the CDN TTL explicit and non-negotiable on Vercel, keeps the exact
 * same semantics on any other RFC 9213 CDN, and is inert on a plain
 * self-hosted origin (browsers ignore both targeted headers, and
 * Cache-Control itself is unchanged, byte for byte). Prerendered
 * routes (categories, brands) were never affected — they are served
 * from Next's prerender store, a different pipeline.
 */
export function catalogCacheHeaders(
  sMaxAgeSeconds = 60,
  staleWhileRevalidateSeconds = 300,
): Record<string, string> {
  const shared = `public, s-maxage=${sMaxAgeSeconds}, stale-while-revalidate=${staleWhileRevalidateSeconds}`;
  return {
    "Cache-Control": shared,
    "CDN-Cache-Control": shared,
    "Vercel-CDN-Cache-Control": shared,
  };
}
