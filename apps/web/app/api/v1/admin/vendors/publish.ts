/**
 * Vendor product review decision + catalog publish (Phase 2 admin).
 *
 * Approval is decided by the domain state machine
 * (src/vendors/lifecycle.decideProductApproval: transition legality,
 * reason-required, ACTIVE vendor, KYC selling gate, publish-ready).
 * On APPROVED this module also PUBLISHES to the core catalog when
 * feasible, in one transaction with the approval write:
 *   - listing already linked (productId): catalog Product -> ACTIVE,
 *     linked variant price/stock synced + isActive.
 *   - unlinked but categoryId present: creates Product (ACTIVE) +
 *     ProductVariant (listing SKU/price/stock) + ProductImage rows,
 *     links VendorProduct.productId/variantId. The variant link is
 *     what order-create snapshots vendor attribution through.
 *   - unlinked and no category: Product.categoryId is a required FK,
 *     so publishing is impossible without inventing a category. The
 *     approval still stands and the result exposes
 *     published:false + blocker — publish-ready, never fake-published.
 * REJECTED / CHANGES_REQUESTED on a previously approved+published
 * listing unpublishes the catalog Product (status DRAFT) in the same
 * transaction, so a pulled listing stops selling immediately.
 */
import { prisma } from "@advance-ecommerce/db";
import { slugify } from "@/catalog/service";
import { writeAudit } from "@/lib/audit";
import { decideProductApproval, validatePublishReady } from "@/vendors/lifecycle";
import { vendorStore } from "@/vendors/db-store";
import { notifyVendorProductDecision } from "@/vendors/notifications";
import { clearListingRestoreIntent, markListingPublished } from "@/vendors/publish";
import type { VendorProduct, VendorProductApproval } from "@/vendors/types";
import { marketplaceConfig, resolveKycStatus } from "./admin-helpers";

export interface PublishOutcome {
  published: boolean;
  productId: string | null;
  variantId: string | null;
  slug: string | null;
  /** Why it is approved-but-not-published, when published is false. */
  blocker: string | null;
  publishReady: boolean;
  warnings: string[];
}

export type ProductDecisionResult =
  | { ok: true; product: VendorProduct; publish: PublishOutcome }
  | { ok: false; status: number; code: string; message: string };

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Find-or-create the catalog Brand for a vendor-chosen brandName,
 * mirroring catalog service resolveBrandId (name, then slug). One
 * deliberate difference: soft-deleted rows are matched and restored
 * instead of filtered out — Brand.name/slug are unique, so filtering
 * would make the create below crash the approval transaction when a
 * previously deleted brand shares the name/slug. The vendor picking
 * (or typing) the name is the intent to sell under it again.
 */
async function resolveBrandId(tx: Tx, brandName: string): Promise<string> {
  const byName = await tx.brand.findFirst({
    where: { name: brandName },
    select: { id: true, deletedAt: true },
  });
  const slug = slugify(brandName) || "brand";
  const hit = byName ?? await tx.brand.findFirst({
    where: { slug },
    select: { id: true, deletedAt: true },
  });
  if (hit) {
    if (hit.deletedAt) {
      await tx.brand.update({ where: { id: hit.id }, data: { deletedAt: null } });
    }
    return hit.id;
  }
  const created = await tx.brand.create({
    data: { name: brandName, slug },
    select: { id: true },
  });
  return created.id;
}

async function uniqueProductSlug(name: string): Promise<string> {
  const base = slugify(name) || "vendor-product";
  let candidate = base;
  for (let i = 2; i < 100; i += 1) {
    const clash = await prisma.product.findFirst({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!clash) return candidate;
    candidate = `${base}-${i}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export async function decideVendorProduct(input: {
  vendorProductId: string;
  to: VendorProductApproval;
  reason?: string;
  actorId: string;
}): Promise<ProductDecisionResult> {
  const product = await vendorStore.getProduct(input.vendorProductId);
  if (!product) {
    return { ok: false, status: 404, code: "NOT_FOUND", message: "Vendor product not found." };
  }
  const vendor = await vendorStore.getVendor(product.vendorId);
  if (!vendor) {
    return { ok: false, status: 404, code: "NOT_FOUND", message: "Vendor not found." };
  }
  const [config, kycStatus] = await Promise.all([
    marketplaceConfig(),
    resolveKycStatus(vendor),
  ]);
  const decision = decideProductApproval({
    vendor,
    product,
    to: input.to,
    actorId: input.actorId,
    reason: input.reason,
    kycStatus,
    config,
  });
  if (!decision.ok || !decision.update) {
    return {
      ok: false, status: 422, code: "DECISION_REJECTED",
      message: decision.error ?? "Product decision rejected.",
    };
  }

  const ready = validatePublishReady(product);
  const now = new Date();
  let publish: PublishOutcome = {
    published: false,
    productId: product.productId ?? null,
    variantId: product.variantId ?? null,
    slug: null,
    blocker: null,
    publishReady: ready.ok,
    warnings: ready.warnings,
  };

  if (input.to === "APPROVED") {
    // SKU collision with another catalog variant is a hard blocker:
    // publishing would steal/merge a stranger's variant.
    if (!product.variantId) {
      const skuClash = await prisma.productVariant.findFirst({
        where: { sku: product.sku, deletedAt: null },
        select: { id: true, productId: true },
      });
      if (skuClash && skuClash.productId !== product.productId) {
        return {
          ok: false, status: 422, code: "SKU_CONFLICT",
          message: `SKU ${product.sku} already belongs to another catalog product. Ask the vendor to change the SKU, then approve again.`,
        };
      }
    }
    if (!product.productId && product.categoryId) {
      const category = await prisma.category.findFirst({
        where: { id: product.categoryId },
        select: { id: true },
      });
      if (!category) {
        return {
          ok: false, status: 422, code: "CATEGORY_NOT_FOUND",
          message: "The listing's category no longer exists. Assign a valid category before approving.",
        };
      }
    }
    if (!product.productId && !product.categoryId) {
      publish.blocker =
        "Approved and publish-ready, but not published: the listing has no category, and a catalog product requires one. Assign a category to publish.";
    }
  }

  const slugForCreate =
    input.to === "APPROVED" && !product.productId && product.categoryId
      ? await uniqueProductSlug(product.productName)
      : null;

  const updated = await prisma.$transaction(async (tx) => {
    let productId = product.productId ?? null;
    let variantId = product.variantId ?? null;
    let slug: string | null = null;
    let published = false;

    if (input.to === "APPROVED") {
      // Vendor brand: undefined = never chosen, leave catalog brand
      // alone; null = explicitly no brand, clear it; string =
      // find-or-create. Resolved inside the approval transaction.
      const brandId =
        product.brandName === undefined
          ? undefined
          : product.brandName
            ? await resolveBrandId(tx, product.brandName)
            : null;
      if (productId) {
        const catalog = await tx.product.update({
          where: { id: productId },
          data: { status: "ACTIVE", deletedAt: null, brandId },
          select: { slug: true },
        });
        slug = catalog.slug;
        if (variantId) {
          await tx.productVariant.update({
            where: { id: variantId },
            data: {
              pricePoisha: product.pricePoisha,
              compareAtPoisha: product.compareAtPoisha ?? null,
              stock: product.stock ?? 0,
              isActive: true,
              deletedAt: null,
            },
          });
        } else {
          const variant = await tx.productVariant.create({
            data: {
              productId,
              attributes: {},
              sku: product.sku,
              pricePoisha: product.pricePoisha,
              compareAtPoisha: product.compareAtPoisha ?? null,
              stock: product.stock ?? 0,
              imageUrl: product.imageUrls?.[0] ?? null,
              isActive: true,
            },
            select: { id: true },
          });
          variantId = variant.id;
        }
        published = true;
      } else if (product.categoryId && slugForCreate) {
        const catalog = await tx.product.create({
          data: {
            slug: slugForCreate,
            titleBn: product.productName,
            titleEn: product.productName,
            descriptionBn: product.descriptionBn ?? product.productName,
            descriptionEn: product.descriptionEn ?? product.productName,
            categoryId: product.categoryId,
            brandId: brandId ?? null,
            status: "ACTIVE",
            tags: [],
            weightGrams: product.weightGrams ?? null,
            ogImage: product.imageUrls?.[0] ?? null,
          },
          select: { id: true, slug: true },
        });
        productId = catalog.id;
        slug = catalog.slug;
        const variant = await tx.productVariant.create({
          data: {
            productId,
            attributes: {},
            sku: product.sku,
            pricePoisha: product.pricePoisha,
            compareAtPoisha: product.compareAtPoisha ?? null,
            stock: product.stock ?? 0,
            imageUrl: product.imageUrls?.[0] ?? null,
            isActive: true,
          },
          select: { id: true },
        });
        variantId = variant.id;
        for (const [index, url] of (product.imageUrls ?? []).entries()) {
          await tx.productImage.create({
            data: {
              productId,
              url,
              altBn: product.productName,
              altEn: product.productName,
              sortOrder: index,
            },
          });
        }
        published = true;
      }
    } else if (
      (input.to === "REJECTED" || input.to === "CHANGES_REQUESTED") &&
      product.approval === "APPROVED" &&
      productId
    ) {
      // Pull a live listing: catalog product back to DRAFT.
      await tx.product.update({
        where: { id: productId },
        data: { status: "DRAFT" },
      });
    }

    const row = await tx.vendorProduct.update({
      where: { id: product.id },
      data: {
        approval: decision.update!.approval,
        rejectionReason: decision.update!.rejectionReason,
        reviewedById: input.actorId,
        reviewedAt: now,
        productId,
        variantId,
      },
    });
    if (input.to === "APPROVED" && published) {
      await markListingPublished(product.id, { client: tx });
    }
    if (input.to === "REJECTED" || input.to === "CHANGES_REQUESTED") {
      await clearListingRestoreIntent(product.id, { client: tx });
    }
    publish = { ...publish, published, productId, variantId, slug };
    return row;
  });

  await writeAudit({
    actorId: input.actorId,
    action: "vendors.product.decide",
    entityType: "VendorProduct",
    entityId: product.id,
    beforeJson: { approval: product.approval, productId: product.productId ?? null },
    afterJson: {
      approval: input.to,
      vendorId: product.vendorId,
      published: publish.published,
      catalogProductId: publish.productId,
      catalogVariantId: publish.variantId,
      publishBlocker: publish.blocker,
    },
    reason:
      input.reason?.trim() ||
      (input.to === "APPROVED"
        ? publish.published
          ? `Product approved and published to catalog (${publish.slug ?? publish.productId}).`
          : `Product approved; publish pending: ${publish.blocker}`
        : `Product ${input.to.toLowerCase().replace("_", " ")} by staff.`),
  });

  await notifyVendorProductDecision({
    vendorId: product.vendorId,
    vendorProductId: product.id,
    productName: product.productName,
    decision: input.to,
    reason: input.reason ?? null,
    decidedAtIso: now.toISOString(),
  }).catch(() => {});
  const refreshed = await vendorStore.getProduct(updated.id);
  return { ok: true, product: refreshed ?? product, publish };
}
