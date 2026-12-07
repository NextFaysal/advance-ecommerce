-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "salesRank" INTEGER,
ADD COLUMN     "unitsSold90d" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "Product_status_deletedAt_salesRank_idx" ON "Product"("status", "deletedAt", "salesRank");
