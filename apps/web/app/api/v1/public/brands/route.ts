import { NextResponse } from "next/server";
import { handleServiceError } from "@/catalog/api";
import { listPublicBrands } from "@/catalog/public-brands";
import { catalogCacheHeaders } from "@/lib/http-cache";

// Speed wave: no build-time prerendering; the CDN may cache the
// response (300s fresh + 900s SWR since the 2026-12-06 perf wave —
// brand edits show within ~5 minutes; display data only).

// GET /api/v1/public/brands — every non-deleted brand (empty brands
// included, productCount 0; the /shop sidebar filters those out):
// { name, slug, logoUrl, description, productCount } (logoUrl /
// description added 2026-12-09 for the brand experience wave — the
// fields are additive; name/slug/productCount are unchanged). The
// /shop sidebar facet reads the same helper server-side; this route
// is the public contract for any other consumer (mobile app,
// headless storefront).
export async function GET() {
  try {
    const brands = await listPublicBrands({ includeEmpty: true });
    return NextResponse.json({ data: brands }, { headers: catalogCacheHeaders(60, 300) });
  } catch (error) {
    return handleServiceError(error);
  }
}
