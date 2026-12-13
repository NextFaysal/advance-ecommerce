-- Real EMI programme W3 — order EMI snapshot (2026-12-13).
--
-- Additive only, idempotent (IF NOT EXISTS throughout, the CRM
-- foundation precedent): safe on existing data, safe to re-run.
-- Nothing is dropped, renamed or backfilled; every existing order
-- reads emiStatus 'none' (no EMI was ever offered on it).
--
-- Columns, not one JSON blob: emiStatus drives the admin attention
-- scan (not_applied = customer chose EMI but paid in full at the
-- gateway), emiMerchantCostPoisha feeds cost reporting, and the
-- invoice/admin read models print the plan fields directly. Only
-- the exact instalment schedule is JSON (emiSchedulePoisha).
-- Order.totalPoisha remains the principal — customer-borne EMI
-- interest is charged by SSLCommerz on top of total_amount and
-- never enters the order total; emiTotalPayablePoisha records what
-- the customer pays across the tenure.
-- emiGatewayInstalment / emiGatewayChargePoisha / emiCardIssuer are
-- evidence from the SSLCommerz validation API (emi_instalment /
-- emi_amount / card_issuer), NULL until validation speaks. There is
-- deliberately no "bank confirmed" state: bank conversion finishes
-- 5-7 working days after payment with no callback to observe.

ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiBankId" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiBankName" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiMonths" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiRateBps" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiMonthlyPoisha" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiInterestPoisha" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiBearer" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiTotalPayablePoisha" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiMerchantCostPoisha" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiSchedulePoisha" JSONB;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiStatus" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiGatewayInstalment" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiGatewayChargePoisha" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emiCardIssuer" TEXT;

CREATE INDEX IF NOT EXISTS "Order_emiStatus_createdAt_idx" ON "Order"("emiStatus", "createdAt");
