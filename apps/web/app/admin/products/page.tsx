import Link from "next/link";
// Aliased: this module also exports the `dynamic` route segment
// config below, so the next/dynamic loader takes a distinct name.
import dynamicImport from "next/dynamic";
import { cookies } from "next/headers";
import { validateSessionToken } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { PageHeader } from "@/admin-shell/PageHeader";
import { ADMIN_STRINGS } from "@/admin/strings";
import { ProductsExportButton } from "./export-button";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { PRODUCTS_STRINGS } from "./strings";
import { listBrandsAdmin } from "@/catalog/taxonomy-admin";

// Admin product list — staff view of the real catalog DB, ALL statuses
// (admins legitimately see DRAFT/ARCHIVED here; the public read path
// stays ACTIVE-only). Since Wave 13-3 the list is SERVER-paginated:
// this page only resolves the viewer's capability flags and renders
// the interactive ProductsTable (client), which fetches one page at a
// time from GET /api/v1/admin/products and carries the power tools
// (bulk actions, duplicate, quick edit). The APIs enforce the same
// permissions server-side regardless of what renders here; cost price
// is never shown in the list (field-level products.edit_cost_price is
// gated in the products API itself).
export const dynamic = "force-dynamic";

/* Perf (speed wave S3): the interactive table is one of the heaviest
 * client islands in admin — it loads as its own chunk via
 * next/dynamic (the manual-order-builder pattern in the orders
 * page) instead of riding the list page's First Load. SSR stays on
 * (the next/dynamic default), so the rendered output is identical. */
const ProductsTable = dynamicImport(
  () => import("./products-table").then((m) => m.ProductsTable),
);

async function viewerPermissions(): Promise<string[]> {
  try {
    const token = cookies().get("admin_session")?.value;
    if (!token) return [];
    const session = await validateSessionToken(token);
    return session ? session.user.permissions : [];
  } catch {
    return [];
  }
}

export default async function AdminProductsPage() {
  // Speed wave S5: locale and viewer permissions are independent —
  // they used to be two sequential awaits (a settings resolution
  // chained in front of a session validation). Run them together;
  // both helpers are fail-soft exactly as before ([] permissions /
  // fallback locale), so the rendered flags are unchanged.
  const [locale, permissions, brandsRaw] = await Promise.all([
    getRequestLocale(),
    viewerPermissions(),
    // Bulk brand assign: existing brands for the bulk-bar select,
    // slimmed like the editor pages. Fail-soft — a taxonomy outage
    // degrades to "new brand / remove brand" only, never blocks the list.
    listBrandsAdmin().catch(() => []),
  ]);
  const brands = brandsRaw.map((b) => ({ name: b.name, slug: b.slug, logoUrl: b.logoUrl }));
  const s = pick(locale, PRODUCTS_STRINGS);
  const canDelete = hasPermission(permissions, "products.delete");
  const canEdit = hasPermission(permissions, "products.edit");
  const canCreate = hasPermission(permissions, "products.create");
  const canExport = hasPermission(permissions, "products.view");
  return (
    <main className="min-w-0">
      <PageHeader
        breadcrumbs={[{ label: s.listEyebrow }, { label: s.listTitle }]}
        breadcrumbLabel={pick(locale, ADMIN_STRINGS).breadcrumb}
        title={s.listTitle}
        subtitle={s.listDesc}
        actions={
          <>
            {canExport ? <ProductsExportButton status="ALL" /> : null}
            <Link
              href="/admin/products/import"
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-4 text-sm font-semibold shadow-xs transition duration-fast ease-smooth hover:border-primary hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                <path d="M12 3v11" />
                <path d="m8 10 4 4 4-4" />
                <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
              </svg>
              {s.listImport}
            </Link>
            <Link
              href="/admin/products/new"
              className="brand-gradient inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-semibold text-white shadow-md transition duration-fast ease-smooth hover:shadow-lift hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="h-4 w-4">
                <path d="M12 5v14M5 12h14" />
              </svg>
              {s.listNew}
            </Link>
          </>
        }
      />

      <ProductsTable canDelete={canDelete} canEdit={canEdit} canCreate={canCreate} brands={brands} />
      <p className="mt-4 rounded-2xl border border-border/60 bg-surface-2/60 px-4 py-3 text-caption leading-relaxed text-text-subtle">
        {s.listFooter}
      </p>
    </main>
  );
}
