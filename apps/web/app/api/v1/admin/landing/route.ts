import { NextResponse } from "next/server";
import { landingStore as store } from "@/landing/store";
import { landingPageInputSchema, validateLandingPage } from "@/landing/validate";
import { landingCatalogQueries, referencedProductIds, resolveLandingCollections } from "@/landing/catalog";
import { tryCatalogRepository } from "@/catalog/server-read";
import { guardError, requireAdmin } from "@/reports/guard";
import { revalidateStorefront } from "@/lib/revalidate-storefront";

// Landing pages — Agent 53. RBAC: content.page (same convention as the
// CMS Pages API — landing is a marketing-content surface, no dedicated
// landing permission exists). Pages persist in the DB (Prisma
// LandingPage); publish validation runs against the REAL catalog DB
// (ACTIVE products from the Prisma repository).

export async function GET() {
  const guard = await requireAdmin("content.page");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  return NextResponse.json(
    { data: { pages: await store.list() }, meta: { persistence: "database" } },
  );
}

export async function POST(req: Request) {
  revalidateStorefront();
  const guard = await requireAdmin("content.page");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const body = await req.json().catch(() => ({}));
  const parsed = landingPageInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid landing page.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const repo = await tryCatalogRepository();
  if (!repo) {
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Catalog database is not available." } },
      { status: 503 },
    );
  }
  // Referenced products resolve BY ID (doc 34 §3.4): validation sees
  // exactly the products this page references, however large the
  // catalog is — the old pageSize-100 list made a page referencing
  // product #101+ fail validation for catalog size alone.
  const products = await landingCatalogQueries.byIds(referencedProductIds(parsed.data));
  // L2 dynamic sources resolve LIVE for publish validation —
  // category/tag emptiness can only be judged against the real
  // catalogue, never against the section payload alone.
  const collections = await resolveLandingCollections(parsed.data, landingCatalogQueries);
  const validation = validateLandingPage(parsed.data, products, await store.otherSlugs(), collections);
  if (!validation.ok) {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "Landing page validation failed.", details: validation.errors } },
      { status: 400 },
    );
  }
  try {
    const page = await store.create(parsed.data);
    return NextResponse.json(
      { data: { page }, meta: { persistence: "database" } },
      { status: 201 },
    );
  } catch (e) {
    return NextResponse.json(
      { error: { code: "SLUG_EXISTS", message: e instanceof Error ? e.message : "Slug exists." } },
      { status: 409 },
    );
  }
}
