import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";
import { CATALOG_SEARCH_LIMIT, searchCatalogVariants } from "@/inbox/media-profile";

// Catalog picker search for the inbox product-card composer — W6.
// Guard: customers.view (read-only picker) + module.f_commerce
// (OFF -> 403 FEATURE_LOCKED).
//
// GET ?q=<text> -> {data:{items:[{variantId, productTitle,
// variantTitle, pricePoisha, imageUrl, sku}]}} — sellable variants
// only (variant active, product ACTIVE), title/slug/SKU contains
// match, limit 20. Empty/absent q returns the newest sellable
// variants so the picker opens populated. The chosen variantId is
// posted to .../conversations/[id]/product-card, which re-resolves
// everything server-side — picker values are display-only.
function locked() {
  return NextResponse.json(
    {
      error: {
        code: "FEATURE_LOCKED",
        message:
          "F-commerce inbox is locked for this install (module.f_commerce is OFF). / F-commerce ইনবক্স বন্ধ আছে (module.f_commerce OFF)।",
      },
    },
    { status: 403 },
  );
}

export async function GET(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  if (!isInboxEnabled(demoInboxFlags)) return locked();

  const q = new URL(req.url).searchParams.get("q") ?? "";
  try {
    const items = await searchCatalogVariants(q);
    return NextResponse.json({
      data: { items },
      meta: {
        persistence: "database",
        module: "module.f_commerce",
        limit: CATALOG_SEARCH_LIMIT,
        query: q.trim().slice(0, 100),
      },
    });
  } catch {
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Catalog database is not available." } },
      { status: 503 },
    );
  }
}
