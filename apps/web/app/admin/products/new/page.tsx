// Admin product CREATE page — server wrapper around the shared
// ProductEditor (client). The server loads the live category list and
// the brand list from the real catalog DB (src/catalog/taxonomy-admin)
// and hands the client component plain serializable props only.
// Saving goes through POST /api/v1/admin/products (Zod-validated,
// audit-logged, initial stock booked in the stock_movements ledger);
// on success the editor redirects to the new product's edit page.
import { listBrandsAdmin, listCategoryOptionsAdmin, listExistingTagsAdmin } from "@/catalog/taxonomy-admin";
import { listAttributeSetsAdmin, type AdminAttributeSet } from "@/catalog/attributes-admin";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { PageHeader } from "@/admin-shell/PageHeader";
import { ADMIN_STRINGS } from "@/admin/strings";
import type { AttributeSetOption, CategoryOption } from "../product-editor";
// Aliased: this module also exports the `dynamic` route segment
// config below, so the next/dynamic loader takes a distinct name.
import dynamicImport from "next/dynamic";
import { checkPagePermission } from "@/lib/page-auth";
import { NoPermissionPanel } from "@/admin-shell/NoPermissionPanel";
import { getRequestLocale } from "@/i18n/server";
import { pick } from "@/i18n/locale";
import { PRODUCTS_STRINGS } from "../strings";

export const dynamic = "force-dynamic";

/* Perf (speed wave S3): the shared editor is the heaviest client
 * island in admin (3.2k lines) — it loads as its own chunk via
 * next/dynamic (the manual-order-builder pattern in the orders
 * page) instead of riding this page's First Load. SSR stays on
 * (the next/dynamic default), so the rendered output is identical. */
const ProductEditor = dynamicImport(
  () => import("../product-editor").then((m) => m.ProductEditor),
);

export default async function NewProductPage() {
  const locale = await getRequestLocale();
  const gate = await checkPagePermission("products.view");
  if (!gate.allowed) return (<main className="min-w-0"><NoPermissionPanel permission="products.view" locale={locale} /></main>);
  const s = pick(locale, PRODUCTS_STRINGS);
  const [categories, brandsRaw, attributeSetsRaw, existingTags] = await Promise.all([
    // L1-A: ALL categories (disabled flagged) in tree order — the
    // public list hid disabled categories from the editor select.
    listCategoryOptionsAdmin().catch(() => []),
    listBrandsAdmin().catch(() => []),
    // Attribute-set library (Wave 16-1): feeds the variant editor's
    // key/value datalists. A library outage must never block product
    // creation — degrade to no suggestions.
    listAttributeSetsAdmin().catch((): AdminAttributeSet[] => []),
    // L1-A: click-to-add tag chips; degrade to none on failure.
    listExistingTagsAdmin().catch((): string[] => []),
  ]);
  const attributeSets: AttributeSetOption[] = attributeSetsRaw.map((s) => ({
    key: s.key,
    labelBn: s.labelBn,
    labelEn: s.labelEn,
    values: s.values,
  }));
  // Product types (wave 15, doc 16 §P7): the editor shows the type
  // selector + per-type panels only when the module flag is on.
  const productTypesEnabled = isFeatureEnabled("module.product_types");
  const categoryOptions: CategoryOption[] = categories;
  return (
    <main className="min-w-0">
      <PageHeader
        title={s.newTitle}
        subtitle={s.newDesc}
        breadcrumbs={s.newBreadcrumb.split(" / ").map((label) => ({ label }))}
        breadcrumbLabel={pick(locale, ADMIN_STRINGS).breadcrumb}
      />
      <ProductEditor
        mode="create"
        categories={categoryOptions}
        brands={brandsRaw.map((b) => ({ name: b.name, slug: b.slug, logoUrl: b.logoUrl }))}
        attributeSets={attributeSets}
        existingTags={existingTags}
        initial={null}
        productTypesEnabled={productTypesEnabled}
      />
    </main>
  );
}
