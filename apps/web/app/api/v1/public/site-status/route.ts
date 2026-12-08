/**
 * GET /api/v1/public/site-status — the public site-status probe.
 *
 * Exists for the maintenance gate: Next middleware runs on the edge
 * and cannot read the DB Settings store, so it polls this route
 * (short TTL cache, fail-open) to learn whether maintenance mode is
 * on and which messages to render on the 503 page. The payload is
 * exactly what the 503 page displays to everyone — no config beyond
 * the public messages ever leaves through here.
 */
import { NextResponse } from "next/server";
import { getMaintenanceConfig } from "@/privacy/maintenance";
import { getStoreDefaultLocale } from "@/i18n/server";
import { catalogCacheHeaders } from "@/lib/http-cache";

export const dynamic = "force-dynamic";

export async function GET() {
  const config = await getMaintenanceConfig();
  // SEO wave 2: the middleware also needs the store default locale
  // (to rewrite unprefixed indexable URLs to /<default>/...). Same
  // probe, same cache headers — the field is additive and the
  // maintenance consumers ignore it.
  const defaultLocale = await getStoreDefaultLocale();
  return NextResponse.json(
    {
      data: {
        maintenance: {
          enabled: config.enabled,
          messageBn: config.messageBn,
          messageEn: config.messageEn,
        },
        defaultLocale,
      },
      meta: { source: "settings:site.maintenance" },
    },
    {
      // Edge-cacheable so the middleware maintenance probe (and any
      // other poller) is served from the CDN instead of invoking this
      // function per request. Body/shape unchanged. S4 (2026-12-08):
      // via catalogCacheHeaders(120, 300) — same TTL values as the
      // hand-rolled literal it replaces, plus the targeted
      // CDN-Cache-Control / Vercel-CDN-Cache-Control headers plain
      // Cache-Control needed to actually retain on Vercel.
      headers: catalogCacheHeaders(120, 300),
    },
  );
}
