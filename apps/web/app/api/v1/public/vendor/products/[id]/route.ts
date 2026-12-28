/**
 * One vendor listing (Phase 4): GET / PATCH (edit) / DELETE.
 * Own listings only — another vendor's id reads as NOT_FOUND.
 *
 * EDIT RULE for an APPROVED (possibly published) listing — decided
 * and enforced here:
 *  - MATERIAL changes (name bn/en, description, category, brand, images,
 *    SKU, price, compare-at) send the listing back to PENDING_REVIEW
 *    and unpublish the catalog product (status DRAFT) in the same
 *    transaction, mirroring admin publish.ts pulling a live listing.
 *    It sells again only after staff re-approve (which re-publishes
 *    and syncs the linked variant).
 *  - STOCK-ONLY (and weight) changes sync live: listing + linked
 *    catalog variant stock update, approval stays APPROVED.
 * REJECTED / CHANGES_REQUESTED edits resubmit automatically
 * (PENDING_REVIEW, rejection reason cleared, submittedAt stamped)
 * unless the body carries resubmit:false (save without resubmitting).
 * PENDING_REVIEW edits stay in review with fresh submittedAt.
 *
 * DELETE: soft-delete, only for non-approved listings (the schema
 * has no DRAFT approval state — PENDING_REVIEW / REJECTED /
 * CHANGES_REQUESTED are the deletable "draft" states). An APPROVED
 * listing cannot be deleted by the vendor; a material edit pulls it
 * from sale into re-review, or staff unpublish it.
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import {
  ERR, productAttrs, requireVendor, serializeVendorProducts,
  skuConflict, SKU_CONFLICT, vendorError,
} from "../../_lib";
import { parseVendorProductInput } from "../../_product-input";

export const dynamic = "force-dynamic";

async function ownListing(vendorId: string, id: string) {
  return prisma.vendorProduct.findFirst({
    where: { id, vendorId, deletedAt: null },
  });
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const row = await ownListing(gate.vendorId, params.id);
  if (!row) return ERR.notFound("পণ্যটি পাওয়া যায়নি।", "Product not found.");
  const [product] = await serializeVendorProducts([row]);
  return NextResponse.json({ data: { product }, meta: { persistence: "database" } });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const gate = await requireVendor({ money: true });
  if (!gate.ok) return gate.response;
  const row = await ownListing(gate.vendorId, params.id);
  if (!row) return ERR.notFound("পণ্যটি পাওয়া যায়নি।", "Product not found.");
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = parseVendorProductInput(body);
  if (!parsed.ok) {
    return ERR.invalid(
      "পণ্যের নাম (বাংলা ও ইংরেজি), SKU ও সঠিক দাম দিন।",
      "Provide the product name (Bangla and English), SKU and a valid price.",
      parsed.issues,
    );
  }
  const input = parsed.data;
  if (input.categoryId) {
    const category = await prisma.category.findFirst({
      where: { id: input.categoryId, isActive: true, deletedAt: null },
      select: { id: true },
    });
    if (!category) {
      return ERR.invalid("নির্বাচিত ক্যাটাগরি পাওয়া যায়নি।", "The selected category does not exist.");
    }
  }
  if (input.sku !== row.sku && (await skuConflict(input.sku, row.id, row.variantId))) {
    return SKU_CONFLICT();
  }

  const attrs = productAttrs(row.attributes);
  // Brand: absent in body = unchanged; null/"" = explicitly no brand.
  const existingBrand =
    typeof attrs.brandName === "string" && attrs.brandName.trim() ? attrs.brandName : null;
  const brandName =
    input.brandName === undefined ? existingBrand : input.brandName?.trim() || null;
  const material =
    input.nameBn !== (attrs.nameBn ?? row.productName) ||
    input.nameEn !== (attrs.nameEn ?? row.productName) ||
    (input.descriptionBn ?? null) !== row.descriptionBn ||
    (input.descriptionEn ?? null) !== row.descriptionEn ||
    (input.categoryId ?? null) !== row.categoryId ||
    brandName !== existingBrand ||
    input.sku !== row.sku ||
    input.pricePoisha !== row.pricePoisha ||
    (input.compareAtPoisha ?? null) !== row.compareAtPoisha ||
    JSON.stringify(input.imageUrls) !== JSON.stringify(row.imageUrls ?? []);

  const now = new Date();
  const resubmit = body.resubmit !== false;
  let approval = row.approval;
  let rejectionReason = row.rejectionReason;
  let submittedAt = row.submittedAt;
  let pulledFromSale = false;
  if (row.approval === "APPROVED" && material) {
    approval = "PENDING_REVIEW";
    rejectionReason = null;
    submittedAt = now;
    pulledFromSale = Boolean(row.productId);
  } else if (
    (row.approval === "REJECTED" || row.approval === "CHANGES_REQUESTED") && resubmit
  ) {
    approval = "PENDING_REVIEW";
    rejectionReason = null;
    submittedAt = now;
  } else if (row.approval === "PENDING_REVIEW") {
    submittedAt = now;
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (pulledFromSale && row.productId) {
      await tx.product.update({ where: { id: row.productId }, data: { status: "DRAFT" } });
    }
    const next = await tx.vendorProduct.update({
      where: { id: row.id },
      data: {
        productName: input.nameBn,
        sku: input.sku,
        pricePoisha: input.pricePoisha,
        compareAtPoisha: input.compareAtPoisha ?? null,
        stock: input.stock,
        weightGrams: input.weightGrams ?? null,
        descriptionBn: input.descriptionBn ?? null,
        descriptionEn: input.descriptionEn ?? null,
        categoryId: input.categoryId ?? null,
        imageUrls: input.imageUrls,
        attributes: { ...attrs, nameBn: input.nameBn, nameEn: input.nameEn, brandName },
        approval,
        rejectionReason,
        submittedAt,
      },
    });
    // Stock-only live sync for a still-approved published listing.
    if (row.approval === "APPROVED" && !material && row.variantId) {
      await tx.productVariant.update({
        where: { id: row.variantId },
        data: { stock: input.stock },
      });
      if (row.productId && input.weightGrams != null) {
        await tx.product.update({
          where: { id: row.productId },
          data: { weightGrams: input.weightGrams },
        });
      }
    }
    return next;
  });

  const [product] = await serializeVendorProducts([updated]);
  return NextResponse.json({
    data: { product, materialChange: material, pulledFromSale },
    meta: { persistence: "database" },
  });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const gate = await requireVendor({ money: true });
  if (!gate.ok) return gate.response;
  const row = await ownListing(gate.vendorId, params.id);
  if (!row) return ERR.notFound("পণ্যটি পাওয়া যায়নি।", "Product not found.");
  if (row.approval === "APPROVED") {
    return vendorError(
      "APPROVED_NOT_DELETABLE",
      "অনুমোদিত পণ্য মুছে ফেলা যায় না — দাম/নাম বদলালে তা আবার রিভিউতে যাবে, অথবা স্টোরের সাথে যোগাযোগ করুন।",
      "An approved listing cannot be deleted — a material edit sends it back to review, or contact the store.",
      409,
    );
  }
  await prisma.vendorProduct.update({
    where: { id: row.id },
    data: { deletedAt: new Date() },
  });
  return NextResponse.json({ data: { deleted: true }, meta: { persistence: "database" } });
}
