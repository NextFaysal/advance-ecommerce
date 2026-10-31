-- Affiliate attribution on orders (audit doc 36 item A10, wave 3B,
-- 2026-10-31): Order.affiliatePartnerId — the missing half of the
-- affiliate chain. AffiliatePartner / AffiliateCommission tables have
-- existed since the loyalty module landed, and
-- recordAffiliateCommissionForDelivery could record a commission, but
-- orders carried NO affiliate attribution (the 30-day cookie window in
-- src/loyalty/types.ts was a type-level contract only), so the
-- delivered-order hook had no partnerId to record a commission for
-- and affiliate commission never fired.
--
-- This migration only adds the attribution column + FK + index,
-- mirroring Order.resellerId (wave 6). The capture chain around it:
-- ?aff=CODE -> localStorage (30 days) -> checkout payload
-- affiliateCode -> server resolves ACTIVE partner -> this column at
-- order create -> delivered hook records the commission at the
-- partner's own commissionBps -> reversal hook VOIDs it on
-- return/refund. NULL on every order placed without a valid affiliate
-- capture — no backfill is possible or attempted.
-- Hand-written in the house style (parent integrates/migrates serially).

-- AlterTable
ALTER TABLE "Order" ADD COLUMN "affiliatePartnerId" TEXT;

-- CreateIndex
CREATE INDEX "Order_affiliatePartnerId_idx" ON "Order"("affiliatePartnerId");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_affiliatePartnerId_fkey" FOREIGN KEY ("affiliatePartnerId") REFERENCES "AffiliatePartner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
