-- Language wave L1 (audit 03 F4/F7): per-order, per-customer and
-- per-signup locale. Until now the only locale column in the schema
-- was on the staff User model, so customer comms could only ever use
-- the store default (general.locale). These columns record the
-- language the customer actually used: Order.locale = the checkout
-- session's locale at creation, Customer.locale = the customer's
-- account preference else their latest order's locale,
-- BackInStockSignup.locale = the browsing locale at signup.
-- Existing rows default to 'bn' — correct for the existing customer
-- base (the platform's built-in fallback locale).
-- Hand-written to these three columns ONLY (the house pattern —
-- see 20261209180453_media_assets for why migrate-dev output is
-- trimmed by hand).

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'bn';

-- AlterTable
ALTER TABLE "Order" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'bn';

-- AlterTable
ALTER TABLE "BackInStockSignup" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'bn';
