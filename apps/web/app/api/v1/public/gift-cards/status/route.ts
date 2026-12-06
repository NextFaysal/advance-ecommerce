import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { catalogCacheHeaders } from "@/lib/http-cache";

// GET /api/v1/public/gift-cards/status (ADV-18) — the ONLY public
// gift-card surface besides the checkout attempt itself. It reports
// whether the module is on so the checkout page can render the code
// field; it accepts NO code parameter and reveals nothing about any
// card. Code validation happens exclusively inside a checkout
// attempt (rate-limited per IP+phone in the orders route) — there is
// deliberately no balance oracle for arbitrary codes.
// Perf wave (2026-12-06): the response is a pure flag read —
// identical for every visitor — so it now carries the standard
// public cache headers (300s + SWR 600) instead of going uncached;
// a flag toggle reaches every visitor within ~5 minutes, and the
// checkout attempt re-validates server-side regardless.
export const dynamic = "force-dynamic";

export async function GET() {
  await ensureDbFeatureFlags().catch(() => {});
  return NextResponse.json(
    {
      data: { enabled: isFeatureEnabled("module.marketing_mechanics") },
    },
    { headers: catalogCacheHeaders(300, 600) },
  );
}
