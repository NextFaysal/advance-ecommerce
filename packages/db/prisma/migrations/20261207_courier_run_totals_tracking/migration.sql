-- AlterTable
ALTER TABLE "CourierInvoiceRun" ADD COLUMN     "expectedTotalPoisha" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "importedTrackingIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "invoicedTotalPoisha" INTEGER NOT NULL DEFAULT 0;
