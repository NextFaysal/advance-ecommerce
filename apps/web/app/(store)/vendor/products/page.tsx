/** /vendor/products — rich product self-service (Phase 4). */
import type { Metadata } from "next";
import { prisma } from "@advance-ecommerce/db";
import { pick } from "@/i18n/locale";
import { requireVendorPage } from "../_gate";
import { VendorLockedCard, VendorShell } from "../_shell";
import { VENDOR_STRINGS } from "../_strings";
import VendorProductManager, { type VendorProductItem } from "./product-manager";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "আমার পণ্য — ভেন্ডর পোর্টাল",
  robots: { index: false, follow: false },
};

export default async function VendorProductsPage() {
  const gate = await requireVendorPage();
  if (gate.locked) return <VendorLockedCard locale={gate.locale} />;
  const { locale, vendor, vendorId, canWrite } = gate.ctx;
  const s = pick(locale, VENDOR_STRINGS);

  const [rows, categories] = await Promise.all([
    prisma.vendorProduct.findMany({
      where: { vendorId, deletedAt: null },
      orderBy: { createdAt: "desc" },
    }),
    prisma.category.findMany({
      where: { isActive: true, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { nameBn: "asc" }],
      select: { id: true, nameBn: true, nameEn: true, parentId: true },
    }),
  ]);
  const catalogIds = [...new Set(rows.map((r) => r.productId).filter((v): v is string => Boolean(v)))];
  const catalog = catalogIds.length
    ? await prisma.product.findMany({
        where: { id: { in: catalogIds } },
        select: { id: true, slug: true, status: true, brand: { select: { name: true } } },
      })
    : [];
  const catalogById = new Map(catalog.map((c) => [c.id, c]));

  const products: VendorProductItem[] = rows.map((row) => {
    const attrs =
      row.attributes && typeof row.attributes === "object" && !Array.isArray(row.attributes)
        ? (row.attributes as { nameBn?: string; nameEn?: string; brandName?: string | null })
        : {};
    const cat = row.productId ? catalogById.get(row.productId) : undefined;
    const published = row.approval === "APPROVED" && cat?.status === "ACTIVE";
    return {
      id: row.id,
      nameBn: attrs.nameBn ?? row.productName,
      nameEn: attrs.nameEn ?? row.productName,
      sku: row.sku,
      pricePoisha: row.pricePoisha,
      compareAtPoisha: row.compareAtPoisha,
      stock: row.stock,
      weightGrams: row.weightGrams,
      descriptionBn: row.descriptionBn,
      descriptionEn: row.descriptionEn,
      categoryId: row.categoryId,
      // Vendor-chosen brand; catalog brand fallback for older listings.
      brandName:
        (typeof attrs.brandName === "string" && attrs.brandName.trim() ? attrs.brandName : null)
        ?? cat?.brand?.name ?? null,
      imageUrls: row.imageUrls ?? [],
      approval: row.approval,
      rejectionReason: row.rejectionReason,
      published,
      catalogUrl: published && cat ? `/products/${cat.slug}` : null,
    };
  });

  return (
    <VendorShell locale={locale} active="products" shopName={vendor.name}>
      <h2 className="sr-only">{s.products}</h2>
      <VendorProductManager products={products} categories={categories} canWrite={canWrite} />
    </VendorShell>
  );
}
