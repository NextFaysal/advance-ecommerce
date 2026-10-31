/**
 * GET    /api/v1/public/account/wishlist — the logged-in customer's
 *        server wishlist (WishlistItem rows, oldest first), each item
 *        with its product resolved LIVE from the catalog (prices are
 *        read-time, never snapshotted on the wishlist row). Items whose
 *        product is no longer ACTIVE/resolvable return product: null —
 *        the row is reported honestly, not silently dropped.
 * POST   /api/v1/public/account/wishlist — add one item
 *        { productId, variantId? } or bulk-merge local ids
 *        { productIds: string[] } (the first-sync merge from the
 *        browser's localStorage wishlist; unknown ids are skipped).
 * DELETE /api/v1/public/account/wishlist — remove one item, identified
 *        by ?productId=&variantId= query params or a JSON body
 *        { productId, variantId? }.
 *
 * Guests (no customer session / API token) get 401 on every method —
 * the guest wishlist stays in localStorage (src/catalog/wishlist.ts)
 * and is never written here under a fake identity.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { getCatalogRepository } from "@/catalog/api";
import { toPublicProduct, type PublicProduct } from "@/catalog/types";
import { errorResponse, methodNotAllowed, requireCustomer, unauthorized } from "@/customer-auth/http";

interface WishlistItemView {
  id: string;
  productId: string;
  variantId: string | null;
  createdAt: string;
  product: PublicProduct | null;
}

async function resolveProduct(productId: string): Promise<PublicProduct | null> {
  try {
    const repo = await getCatalogRepository();
    const product = await repo.getProductById(productId);
    if (product === null || product.status !== "ACTIVE") return null;
    return toPublicProduct(product);
  } catch {
    return null;
  }
}

/** The customer's full wishlist view + the flat product-id list the
 *  client sync merges against. */
async function listWishlist(customerId: string) {
  const rows = await prisma.wishlistItem.findMany({
    where: { customerId },
    orderBy: { createdAt: "asc" },
  });
  const items: WishlistItemView[] = [];
  for (const row of rows) {
    items.push({
      id: row.id,
      productId: row.productId,
      variantId: row.variantId,
      createdAt: row.createdAt.toISOString(),
      product: await resolveProduct(row.productId),
    });
  }
  const productIds = [...new Set(rows.map((r) => r.productId))];
  return { items, productIds };
}

function wishlistResponse(payload: { items: WishlistItemView[]; productIds: string[] }, status = 200) {
  return NextResponse.json(
    { data: { items: payload.items, productIds: payload.productIds }, meta: { db: "PRISMA" } },
    { status },
  );
}

export async function GET() {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  return wishlistResponse(await listWishlist(customer.id));
}

const addOneSchema = z.object({
  productId: z.string().trim().min(1),
  variantId: z.string().trim().min(1).nullable().optional(),
});
const addManySchema = z.object({
  productIds: z.array(z.string().trim().min(1)).min(1).max(200),
});

/** Insert one row unless it already exists. The DB unique index cannot
 *  dedupe variantId=NULL rows (Postgres NULLs are distinct), so the
 *  existence check happens here; a P2002 from a concurrent insert is
 *  swallowed as the same "already wishlisted" outcome. */
async function addItem(customerId: string, productId: string, variantId: string | null): Promise<boolean> {
  const existing = await prisma.wishlistItem.findFirst({
    where: { customerId, productId, variantId },
  });
  if (existing !== null) return false;
  try {
    await prisma.wishlistItem.create({ data: { customerId, productId, variantId } });
    return true;
  } catch (err) {
    if (typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002") {
      return false;
    }
    throw err;
  }
}

export async function POST(req: Request) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();

  const body: unknown = await req.json().catch(() => null);

  // Bulk merge (first sync of the browser's local list): add the ids
  // that name real, non-deleted products; skip the rest silently —
  // a stale local id must not fail the whole merge.
  const many = addManySchema.safeParse(body);
  if (many.success) {
    const products = await prisma.product.findMany({
      where: { id: { in: many.data.productIds }, deletedAt: null },
      select: { id: true },
    });
    for (const p of products) {
      await addItem(customer.id, p.id, null);
    }
    return wishlistResponse(await listWishlist(customer.id));
  }

  const one = addOneSchema.safeParse(body);
  if (!one.success) {
    return errorResponse("VALIDATION_ERROR", "পণ্যের তথ্য সঠিকভাবে দিন।", 400);
  }
  const productId = one.data.productId;
  const variantId = one.data.variantId ?? null;

  const product = await prisma.product.findFirst({
    where: { id: productId, deletedAt: null },
    select: { id: true },
  });
  if (product === null) {
    return errorResponse("NOT_FOUND", "পণ্যটি পাওয়া যায়নি।", 404);
  }
  if (variantId !== null) {
    const variant = await prisma.productVariant.findFirst({
      where: { id: variantId, productId, deletedAt: null },
      select: { id: true },
    });
    if (variant === null) {
      return errorResponse("VALIDATION_ERROR", "ভ্যারিয়েন্টটি এই পণ্যের নয়।", 400);
    }
  }

  const created = await addItem(customer.id, productId, variantId);
  return wishlistResponse(await listWishlist(customer.id), created ? 201 : 200);
}

const removeSchema = z.object({
  productId: z.string().trim().min(1),
  variantId: z.string().trim().min(1).nullable().optional(),
});

export async function DELETE(req: Request) {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();

  const url = new URL(req.url);
  let productId = url.searchParams.get("productId");
  let variantId: string | null = url.searchParams.get("variantId");
  if (productId === null) {
    const body: unknown = await req.json().catch(() => null);
    const parsed = removeSchema.safeParse(body);
    if (!parsed.success) {
      return errorResponse("VALIDATION_ERROR", "পণ্যের তথ্য সঠিকভাবে দিন।", 400);
    }
    productId = parsed.data.productId;
    variantId = parsed.data.variantId ?? null;
  }

  await prisma.wishlistItem.deleteMany({
    where: { customerId: customer.id, productId, variantId },
  });
  return wishlistResponse(await listWishlist(customer.id));
}

export function PUT() {
  return methodNotAllowed();
}

export function PATCH() {
  return methodNotAllowed();
}
