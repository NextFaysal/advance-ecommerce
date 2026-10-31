-- Wishlist server sync (audit doc 36 item A1, 2026-10-31):
-- WishlistItem — the server-side wishlist for logged-in customers.
-- Until now the wishlist lived only in browser localStorage
-- (apps/web/src/catalog/wishlist.ts), so it was lost on device/browser
-- change; customer auth (Step 13) has existed for a while, so the owed
-- server table (see SCHEMA-ADDITIONS.md note in that file's history)
-- lands here. variantId is nullable: the storefront wishlist works at
-- product level today (NULL), and the column lets a variant-level
-- wishlist arrive later without another migration. No price columns —
-- prices resolve from Product/ProductVariant at read time.
-- Hand-written in the house style (parent integrates/migrates serially).
--
-- Caveat: Postgres treats NULLs as distinct in unique indexes, so the
-- (customerId, productId, variantId) unique index alone cannot stop two
-- variantId=NULL rows for the same product; the wishlist API route
-- de-dupes those in application code (findFirst before create).

-- CreateTable
CREATE TABLE "WishlistItem" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WishlistItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WishlistItem_customerId_idx" ON "WishlistItem"("customerId");

-- CreateIndex
CREATE INDEX "WishlistItem_productId_idx" ON "WishlistItem"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "WishlistItem_customerId_productId_variantId_key" ON "WishlistItem"("customerId", "productId", "variantId");

-- AddForeignKey
ALTER TABLE "WishlistItem" ADD CONSTRAINT "WishlistItem_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WishlistItem" ADD CONSTRAINT "WishlistItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WishlistItem" ADD CONSTRAINT "WishlistItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
