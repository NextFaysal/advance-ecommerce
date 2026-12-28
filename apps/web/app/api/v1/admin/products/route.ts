import { NextResponse } from "next/server";
import {
  apiError,
  getCatalogRepository,
  handleServiceError,
  requireAdminSession,
  writeCatalogAudit,
} from "@/catalog/api";
import { hasPermission } from "@/lib/rbac";
import { canSeeCostPrices, maskCatalogProduct } from "@/lib/cost-masking";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { productInputSchema, validateCreateInput } from "@/catalog/service";
import { productTypePayloadLocked } from "@/catalog/product-types";
import { revalidateStorefront } from "@/lib/revalidate-storefront";

// GET /api/v1/admin/products — admin list. Cost price returned ONLY
// when the caller has products.edit_cost_price; otherwise variant
// costs are nulled server-side + meta.costMasked (ADV-27 masking —
// explicit nulls, never a value the browser could read).
// Status: ?status=DRAFT|ACTIVE|ARCHIVED filters; ?status=ALL — and no
// status param at all — returns every status, because an admin list
// that hides drafts by default makes them unmanageable. (The public
// storefront list is a different route and stays ACTIVE-only.)
export async function GET(req: Request) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  if (!hasPermission(session.permissions, "products.view")) {
    return apiError("FORBIDDEN", "Missing permission: products.view", 403);
  }
  try {
    const url = new URL(req.url);
    const repo = await getCatalogRepository();
    const filter = {
      query: url.searchParams.get("q") ?? undefined,
      categorySlug: url.searchParams.get("category") ?? undefined,
    };
    // Perf (2026-12-06): ?counts=1 — the products table's status
    // chips in ONE grouped count over the same q/category filters
    // (status itself excluded), replacing four pageSize=1 list reads.
    // Numbers are identical to the per-status list totals.
    if (url.searchParams.get("counts") === "1") {
      const counts = await repo.countProductsByStatus(filter);
      return NextResponse.json({ data: counts });
    }
    const canSeeCost = canSeeCostPrices(session.permissions);
    // Perf (2026-12-06): ?slim=1 — the admin products table's opt-in
    // slim projection (see listProductsSlim). Every other consumer
    // keeps the FULL default shape below. Slim rows carry no cost
    // column at all: the table displays no cost, and masking a field
    // that was never fetched is a no-op — meta.costMasked keeps its
    // exact meaning for both shapes.
    if (url.searchParams.get("slim") === "1") {
      const result = await repo.listProductsSlim({
        ...filter,
        status: url.searchParams.get("status") ?? "ALL",
        page: Number(url.searchParams.get("page") ?? "1") || 1,
        pageSize: Number(url.searchParams.get("pageSize") ?? "20") || 20,
      });
      return NextResponse.json({
        data: result.products,
        meta: { total: result.total, page: result.page, pageSize: result.pageSize, costMasked: !canSeeCost },
      });
    }
    const result = await repo.listProducts({
      ...filter,
      status: url.searchParams.get("status") ?? "ALL",
      page: Number(url.searchParams.get("page") ?? "1") || 1,
      pageSize: Number(url.searchParams.get("pageSize") ?? "20") || 20,
    });
    const products = result.products.map((p) => maskCatalogProduct(p, session.permissions));
    return NextResponse.json({
      data: products,
      meta: { total: result.total, page: result.page, pageSize: result.pageSize, costMasked: !canSeeCost },
    });
  } catch (error) {
    return handleServiceError(error);
  }
}

// POST /api/v1/admin/products — admin create.
// Zod validated. Slug unique (checked, DB unique is backstop).
// Duplicate SKUs in payload rejected. Audit written. Initial stock
// goes through ledger entries only — see service.ts. Search-index
// sync happens inside the repository (fire-and-forget, never fails
// the create) — see PrismaCatalogRepository.createProduct.
export async function POST(req: Request) {
  revalidateStorefront();
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  await ensureDbFeatureFlags();
  if (!hasPermission(session.permissions, "products.create")) {
    return apiError("FORBIDDEN", "Missing permission: products.create", 403);
  }
  const body = await req.json().catch(() => ({}));
  const parsed = productInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Product data is invalid.",
          details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
        },
      },
      { status: 400 },
    );
  }
  // Wave 15: product-type payloads require module.product_types.
  if (productTypePayloadLocked(parsed.data)) {
    return apiError(
      "FEATURE_LOCKED",
      "Product types are locked for this install (module.product_types is OFF).",
      403,
    );
  }
  const payloadErrors = validateCreateInput(parsed.data);
  if (payloadErrors.length > 0) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: payloadErrors.join("; "), details: payloadErrors } },
      { status: 400 },
    );
  }
  try {
    const repo = await getCatalogRepository();
    if (await repo.slugExists(parsed.data.slug)) {
      return apiError("SLUG_TAKEN", `Slug already in use: ${parsed.data.slug}`, 409);
    }
    const existingSkus = await repo.skusExist(parsed.data.variants.map((v) => v.sku));
    if (existingSkus.length > 0) {
      return apiError("SKU_TAKEN", `SKU already exists: ${existingSkus.join(", ")}`, 409);
    }
    const { product, ledgerEntries, ledgerPending } = await repo.createProduct(parsed.data, session.userId);
    await writeCatalogAudit({
      actorId: session.userId,
      action: "products.create",
      entityId: product.id,
      afterJson: {
        slug: product.slug,
        status: product.status,
        variantCount: product.variants.length,
        ledgerEntries: ledgerEntries.length,
        ledgerPending,
      },
      ip: req.headers.get("x-forwarded-for") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    });
    return NextResponse.json(
      { data: { product, ledgerEntries, ledgerPending } },
      { status: 201 },
    );
  } catch (error) {
    return handleServiceError(error);
  }
}
