-- Loyalty referral capture (audit doc 36 item A10 remainder, wave 4B,
-- 2026-10-31): Customer.referralCode — the customer's OWN shareable
-- referral code, the missing lookup key of the referral chain.
--
-- Referral / PointsLedgerEntry tables and the delivered-order reward
-- hook (qualifyReferralForDeliveredOrder, referee's FIRST delivered
-- order -> points to both sides) have existed for a long time, but no
-- code path ever created a Referral row: Referral.code was a generated
-- output with nothing to look it up by, and buildReferralLink pointed
-- at /?ref= — the RESELLER programme's param — so a loyalty link would
-- have silently attributed to the wrong programme.
--
-- The chain now: Customer.referralCode (generated at creation on every
-- create path; lazily backfilled when a logged-in customer views it)
--   -> share link <storefront>/?referral=CODE (the referral
--      programme's OWN param — ?ref= stays reseller-only, ?aff= stays
--      affiliate-only)
--   -> <ReferralCapture> stores { code, capturedAt } in localStorage
--   -> checkout payload referralCode
--   -> the order-create transaction resolves code -> referrer
--      Customer and writes the Referral row (refereeId is @unique, so
--      a customer is bound exactly once; self-referral refused)
--   -> the delivered-order hook's existing lookup by referee finds
--      the row and pays the configured rewards; the reversal hook's
--      ledger clawback already covers the reward entries (they carry
--      the qualifying order's id).
--
-- Existing customers keep NULL until they view their code (lazy
-- backfill in src/loyalty/referral-code.ts) — no data migration: a
-- bulk backfill would mint codes nobody asked to see, and the lazy
-- path covers every customer who can actually share a link.
-- Hand-written in the house style (parent integrates/migrates serially).

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN "referralCode" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Customer_referralCode_key" ON "Customer"("referralCode");
