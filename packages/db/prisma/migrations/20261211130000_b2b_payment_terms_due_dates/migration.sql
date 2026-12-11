-- B2B W4 (2026-12-11, audit §3 High #3): payment terms + real overdue.
-- Until now oldestDueDate was never written by any flow, so
-- CREDIT_OVERDUE could never fire while the admin banner claimed it
-- did. This migration adds the two columns the fix needs:
--   B2bCustomer.paymentTermsDays — net terms per account (default 30,
--     so existing accounts read as net-30 without a backfill write);
--   Order.b2bDueDate — per-order due date frozen at quotation
--     conversion (order date + terms). NULL on all existing orders:
--     B2B orders booked before W4 had no recorded terms, so they
--     carry no due date and never read overdue (aging = current).
-- Additive only; no existing row is rewritten. Hand-written to these
-- changes ONLY (the house pattern — see 20261209180453_media_assets
-- for why migrate-dev output is trimmed by hand).

-- AlterTable
ALTER TABLE "B2bCustomer" ADD COLUMN "paymentTermsDays" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN "b2bDueDate" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Order_source_b2bDueDate_idx" ON "Order"("source", "b2bDueDate");
