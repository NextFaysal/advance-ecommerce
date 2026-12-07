-- Audit F5 (2026-12-07): expected delivery-OTP hash on RiderDelivery.
-- Stores ONLY the SHA-256 hash of the OTP issued to the customer at
-- assignment; the DELIVERED transition verifies the submitted proof
-- against it (previously the submitted proof was stored unverified).
-- Nullable: deliveries assigned before this migration carry no
-- expected hash and keep the legacy unverified-proof behaviour.
ALTER TABLE "RiderDelivery" ADD COLUMN "expectedProofOtpHash" TEXT;
