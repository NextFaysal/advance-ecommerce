/**
 * Vendor portal products (Phase 4 rich self-service).
 * GET  — own listings (rich fields, approval + rejection reason,
 *        published state + catalog link). Portal flag only (read).
 * POST — create + submit for review (PENDING_REVIEW). Money/product
 *        write: BOTH flags. SKU must be unique across live vendor
 *        listings and the catalog. Category, when given, must exist
 *        and be active (publish needs it; a bogus id is rejected
 *        here instead of failing at approval time).
 */
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import {
  ERR, requireVendor, serializeVendorProduct, serializeVendorProducts,
  skuConflict, SKU_CONFLICT,
} from "../_lib";
import { parseVendorProductInput } from "../_product-input";

export const dynamic = "force-dynamic";

export async function GET() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const rows = await prisma.vendorProduct.findMany({
    where: { vendorId: gate.vendorId, deletedAt: null },
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json({
    data: { products: await serializeVendorProducts(rows) },
    meta: { persistence: "database" },
  });
}

export async function POST(req: Request) {
  const gate = await requireVendor({ money: true });
  if (!gate.ok) return gate.response;
  const parsed = parseVendorProductInput(await req.json().catch(() => ({})));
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
  if (await skuConflict(input.sku)) return SKU_CONFLICT();
  const now = new Date();
  const row = await prisma.vendorProduct.create({
    data: {
      vendorId: gate.vendorId,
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
      attributes: {
        nameBn: input.nameBn,
        nameEn: input.nameEn,
        brandName: input.brandName?.trim() || null,
      },
      approval: "PENDING_REVIEW",
      rejectionReason: null,
      submittedAt: now,
    },
  });
  return NextResponse.json(
    { data: { product: serializeVendorProduct(row) }, meta: { persistence: "database" } },
    { status: 201 },
  );
}
