/**
 * Rich vendor-product input validation (Phase 4). Shared by create
 * (POST /products) and edit (PATCH /products/[id]).
 */
import { z } from "zod";

const imageUrl = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (v) => /^https?:\/\/\S+$/i.test(v) || (v.startsWith("/") && !v.startsWith("//")),
    "image URL must be http(s) or root-relative",
  )
  // A private-media route must never become a public listing image.
  .refine((v) => !v.includes("/api/v1/media/private/"), "private media cannot be a product image");

export const vendorProductInputSchema = z
  .object({
    nameBn: z.string().trim().min(2).max(160),
    nameEn: z.string().trim().min(2).max(160),
    descriptionBn: z.string().trim().max(5000).optional().nullable(),
    descriptionEn: z.string().trim().max(5000).optional().nullable(),
    categoryId: z.string().trim().min(1).max(64).optional().nullable(),
    // Brand has no VendorProduct column: stored as attributes.brandName
    // (catalog Brand is find-or-created by name at publish). Absent =
    // leave unchanged on PATCH; null/"" = explicitly no brand.
    brandName: z.string().trim().max(128).optional().nullable(),
    imageUrls: z.array(imageUrl).max(10).default([]),
    sku: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "SKU: letters, digits, . _ - only"),
    pricePoisha: z.number().int().positive().max(100_000_000),
    compareAtPoisha: z.number().int().positive().max(100_000_000).optional().nullable(),
    stock: z.number().int().min(0).max(1_000_000).default(0),
    weightGrams: z.number().int().positive().max(1_000_000).optional().nullable(),
  })
  .refine(
    (v) => v.compareAtPoisha == null || v.compareAtPoisha >= v.pricePoisha,
    { message: "compare-at price must not be below the selling price", path: ["compareAtPoisha"] },
  );

export type VendorProductInput = z.infer<typeof vendorProductInputSchema>;

/** Legacy minimal submit shape (pre-Phase-4 clients): name/sku/price. */
export const legacyProductInputSchema = z.object({
  productName: z.string().trim().min(2).max(160),
  sku: z.string().trim().min(1).max(64),
  pricePoisha: z.number().int().positive().max(100_000_000),
});

/** Normalize either shape to the rich input; null when neither parses. */
export function parseVendorProductInput(
  body: unknown,
): { ok: true; data: VendorProductInput } | { ok: false; issues: unknown } {
  const rich = vendorProductInputSchema.safeParse(body);
  if (rich.success) return { ok: true, data: rich.data };
  const legacy = legacyProductInputSchema.safeParse(body);
  if (legacy.success) {
    return {
      ok: true,
      data: {
        nameBn: legacy.data.productName,
        nameEn: legacy.data.productName,
        descriptionBn: null,
        descriptionEn: null,
        categoryId: null,
        imageUrls: [],
        sku: legacy.data.sku,
        pricePoisha: legacy.data.pricePoisha,
        compareAtPoisha: null,
        stock: 0,
        weightGrams: null,
      },
    };
  }
  return { ok: false, issues: rich.error.issues };
}
