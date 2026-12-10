-- Marketplace + loyalty programme foundation (2026-12-11).
--
-- Additive schema for the whole programme: vendor storefront/KYC/
-- applications, per-vendor sub-orders, vendor listing depth, commission
-- lifecycle + payout linkage, loyalty points idempotency/holds, referral
-- split rewards, affiliate applications/portal/clicks/payouts, and the
-- order/order-item snapshots the economics freeze into. Settings
-- defaults live in code (SETTING_DEFAULTS + src/lib/programme-config.ts);
-- no Setting rows are seeded here — getSetting falls back to defaults.
--
-- IDEMPOTENT BY DESIGN: safe on old installs and safe to re-run
-- manually. Columns/tables/indexes use IF NOT EXISTS, foreign keys are
-- added inside DO blocks guarded on pg_constraint, and every backfill
-- only touches rows still in their pre-programme state (NULL / 0), so a
-- second run is a no-op. Nothing is dropped, renamed or retyped; the
-- only default changed is AffiliatePartner.status (new rows start
-- PENDING — existing rows keep their status). Vendor.phone is indexed
-- but deliberately NOT made unique yet (legacy duplicates may exist).


-- Order: programme columns
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "commissionChannel" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "affiliateCommissionBpsSnapshot" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "affiliateClickId" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "loyaltyRedeemedPoints" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "loyaltyRedeemPoisha" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "loyaltyEarnBasePoisha" INTEGER;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "programmeConfigSnapshot" JSONB;

-- OrderItem: programme columns
ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "vendorId" TEXT;
ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "vendorProductId" TEXT;
ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "vendorCommissionBpsSnapshot" INTEGER;
ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "discountPoisha" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "merchandiseBasePoisha" INTEGER;
ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "subOrderId" TEXT;

-- Shipment: programme columns
ALTER TABLE "Shipment" ADD COLUMN IF NOT EXISTS "subOrderId" TEXT;

-- Vendor: programme columns
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "slug" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "logoUrl" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "descriptionBn" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "descriptionEn" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "addressLine" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "district" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "division" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "kycStatus" TEXT NOT NULL DEFAULT 'NOT_SUBMITTED';
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "kycVerifiedAt" TIMESTAMP(3);
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMP(3);
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "sessionVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "payoutMethod" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "payoutAccountNote" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "applicationNote" TEXT;
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;

-- VendorProduct: programme columns
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "descriptionBn" TEXT;
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "descriptionEn" TEXT;
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "categoryId" TEXT;
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "imageUrls" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "attributes" JSONB;
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "stock" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "compareAtPoisha" INTEGER;
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "weightGrams" INTEGER;
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3);
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "reviewedById" TEXT;
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
-- (Prisma list columns are nullable at the DB level; the client
-- always writes the @default([]) value. Backfill NULLs for readers
-- that bypass the client, but do not SET NOT NULL — that would drift
-- from the schema Prisma expects.)
ALTER TABLE "VendorProduct" ALTER COLUMN "imageUrls" SET DEFAULT ARRAY[]::TEXT[];
UPDATE "VendorProduct" SET "imageUrls" = ARRAY[]::TEXT[] WHERE "imageUrls" IS NULL;

-- VendorCommissionLine: programme columns
ALTER TABLE "VendorCommissionLine" ADD COLUMN IF NOT EXISTS "subOrderId" TEXT;
ALTER TABLE "VendorCommissionLine" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'PENDING';
ALTER TABLE "VendorCommissionLine" ADD COLUMN IF NOT EXISTS "basePoisha" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "VendorCommissionLine" ADD COLUMN IF NOT EXISTS "adjustmentPoisha" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "VendorCommissionLine" ADD COLUMN IF NOT EXISTS "codCollectedPoisha" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "VendorCommissionLine" ADD COLUMN IF NOT EXISTS "payableAt" TIMESTAMP(3);
ALTER TABLE "VendorCommissionLine" ADD COLUMN IF NOT EXISTS "releasedAt" TIMESTAMP(3);
ALTER TABLE "VendorCommissionLine" ADD COLUMN IF NOT EXISTS "payoutRequestId" TEXT;

-- VendorRefund: programme columns
ALTER TABLE "VendorRefund" ADD COLUMN IF NOT EXISTS "returnId" TEXT;
ALTER TABLE "VendorRefund" ADD COLUMN IF NOT EXISTS "commissionLineId" TEXT;
ALTER TABLE "VendorRefund" ADD COLUMN IF NOT EXISTS "sourceKey" TEXT;

-- PointsLedgerEntry: programme columns
ALTER TABLE "PointsLedgerEntry" ADD COLUMN IF NOT EXISTS "sourceKey" TEXT;
ALTER TABLE "PointsLedgerEntry" ADD COLUMN IF NOT EXISTS "metadata" JSONB;
ALTER TABLE "PointsLedgerEntry" ADD COLUMN IF NOT EXISTS "availableAt" TIMESTAMP(3);

-- Referral: programme columns
ALTER TABLE "Referral" ADD COLUMN IF NOT EXISTS "qualifiedOrderId" TEXT;
ALTER TABLE "Referral" ADD COLUMN IF NOT EXISTS "referrerRewardPoints" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Referral" ADD COLUMN IF NOT EXISTS "refereeRewardPoints" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Referral" ADD COLUMN IF NOT EXISTS "holdUntil" TIMESTAMP(3);
ALTER TABLE "Referral" ADD COLUMN IF NOT EXISTS "voidReason" TEXT;
ALTER TABLE "Referral" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3);
UPDATE "Referral" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "Referral" ALTER COLUMN "updatedAt" SET NOT NULL;

-- AffiliatePartner: programme columns
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "email" TEXT;
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "slug" TEXT;
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "payoutMethod" TEXT;
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "payoutAccountNote" TEXT;
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "portalPinHash" TEXT;
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "sessionVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "applicationNote" TEXT;
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMP(3);
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "AffiliatePartner" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3);
UPDATE "AffiliatePartner" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "AffiliatePartner" ALTER COLUMN "updatedAt" SET NOT NULL;

-- New affiliate partners start PENDING (application -> approval).
-- Default only: existing rows are NOT touched.
ALTER TABLE "AffiliatePartner" ALTER COLUMN "status" SET DEFAULT 'PENDING';

-- AffiliateCommission: programme columns
ALTER TABLE "AffiliateCommission" ADD COLUMN IF NOT EXISTS "basePoisha" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AffiliateCommission" ADD COLUMN IF NOT EXISTS "commissionBpsSnapshot" INTEGER;
ALTER TABLE "AffiliateCommission" ADD COLUMN IF NOT EXISTS "adjustmentPoisha" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AffiliateCommission" ADD COLUMN IF NOT EXISTS "payoutRequestId" TEXT;
ALTER TABLE "AffiliateCommission" ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3);
ALTER TABLE "AffiliateCommission" ADD COLUMN IF NOT EXISTS "sourceKey" TEXT;

-- ---------------------------------------------------------------------
-- New tables
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "VendorApplication" (
    "id" TEXT NOT NULL,
    "shopName" TEXT NOT NULL,
    "ownerName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "addressLine" TEXT,
    "district" TEXT,
    "division" TEXT,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "vendorId" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VendorApplication_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "VendorSubOrder" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "vendorId" TEXT,
    "subOrderNo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "subtotalPoisha" INTEGER NOT NULL DEFAULT 0,
    "discountPoisha" INTEGER NOT NULL DEFAULT 0,
    "shippingPoisha" INTEGER NOT NULL DEFAULT 0,
    "codFeePoisha" INTEGER NOT NULL DEFAULT 0,
    "taxPoisha" INTEGER NOT NULL DEFAULT 0,
    "totalPoisha" INTEGER NOT NULL DEFAULT 0,
    "codCollectedPoisha" INTEGER NOT NULL DEFAULT 0,
    "courier" TEXT,
    "trackingId" TEXT,
    "shipmentId" TEXT,
    "packedAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VendorSubOrder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AffiliatePayoutRequest" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "amountPoisha" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "accountNote" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AffiliatePayoutRequest_pkey" PRIMARY KEY ("id")
);

-- Click attribution anchors. Raw IP / user-agent are NEVER stored,
-- only hashes (ipHash / userAgentHash) for abuse dedupe.
CREATE TABLE IF NOT EXISTS "AffiliateClick" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "landingPath" TEXT,
    "referrer" TEXT,
    "userAgentHash" TEXT,
    "ipHash" TEXT,
    "clickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "convertedOrderId" TEXT,
    CONSTRAINT "AffiliateClick_pkey" PRIMARY KEY ("id")
);

-- ---------------------------------------------------------------------
-- Backfills (each only touches pre-programme state; re-runs no-op)
-- ---------------------------------------------------------------------
-- OrderItem merchandise base: unit price x (possibly fractional)
-- quantity, rounded to whole poisha. Discount share is unknown for
-- legacy lines and stays 0, so this is the gross line base.
UPDATE "OrderItem"
SET "merchandiseBasePoisha" = ROUND("unitPricePoisha" * "quantity")::INTEGER
WHERE "merchandiseBasePoisha" IS NULL;

-- Vendor / affiliate slugs: full-id suffix is collision-safe by
-- construction (ids are unique); merchants can rename to a pretty
-- slug later. Only NULL slugs are filled.
UPDATE "Vendor" SET "slug" = 'vendor-' || "id" WHERE "slug" IS NULL;
UPDATE "AffiliatePartner" SET "slug" = 'affiliate-' || "id" WHERE "slug" IS NULL;

-- Legacy vendor commission lines were already earned/payable under the
-- old summary. The basePoisha=0 marker identifies only pre-programme
-- rows, so a manual re-run cannot release genuinely new PENDING lines.
UPDATE "VendorCommissionLine"
SET "status" = 'PAYABLE', "releasedAt" = COALESCE("releasedAt", "createdAt")
WHERE "status" = 'PENDING'
  AND "subOrderId" IS NULL
  AND "basePoisha" = 0
  AND "grossPoisha" <> 0;

-- Vendor commission base = the gross the legacy line already recorded.
UPDATE "VendorCommissionLine"
SET "basePoisha" = "grossPoisha"
WHERE "basePoisha" = 0 AND "grossPoisha" <> 0;

-- Affiliate commission base from the order's merchandise total
-- (subtotal - discount, floored at 0); rate snapshot from the
-- partner's current rate (the best available record for legacy rows).
UPDATE "AffiliateCommission" ac
SET "basePoisha" = GREATEST(o."subtotalPoisha" - o."discountPoisha", 0)
FROM "Order" o
WHERE o."id" = ac."orderId" AND ac."basePoisha" = 0;
UPDATE "AffiliateCommission" ac
SET "commissionBpsSnapshot" = ap."commissionBps"
FROM "AffiliatePartner" ap
WHERE ap."id" = ac."partnerId" AND ac."commissionBpsSnapshot" IS NULL;

-- Referral legacy single reward figure -> referrer side of the split.
UPDATE "Referral"
SET "referrerRewardPoints" = "rewardPoints"
WHERE "referrerRewardPoints" = 0 AND "rewardPoints" <> 0;

-- Deterministic exactly-once keys for legacy rows. The legacy: prefix
-- can never collide with keys the programme code mints for new rows,
-- and the row id makes each key unique.
UPDATE "PointsLedgerEntry" SET "sourceKey" = 'legacy:points:' || "id" WHERE "sourceKey" IS NULL;
UPDATE "VendorRefund" SET "sourceKey" = 'legacy:vendor-refund:' || "id" WHERE "sourceKey" IS NULL;
UPDATE "AffiliateCommission" SET "sourceKey" = 'legacy:affiliate-commission:' || "id" WHERE "sourceKey" IS NULL;

-- Indexes (unique ones after the slug/sourceKey backfills above)
CREATE INDEX IF NOT EXISTS "OrderItem_vendorId_idx" ON "OrderItem"("vendorId");
CREATE INDEX IF NOT EXISTS "OrderItem_subOrderId_idx" ON "OrderItem"("subOrderId");
CREATE INDEX IF NOT EXISTS "Shipment_subOrderId_idx" ON "Shipment"("subOrderId");
CREATE INDEX IF NOT EXISTS "Vendor_phone_idx" ON "Vendor"("phone");
CREATE INDEX IF NOT EXISTS "Vendor_status_idx" ON "Vendor"("status");
CREATE UNIQUE INDEX IF NOT EXISTS "Vendor_slug_key" ON "Vendor"("slug");
CREATE INDEX IF NOT EXISTS "VendorApplication_phone_idx" ON "VendorApplication"("phone");
CREATE INDEX IF NOT EXISTS "VendorApplication_status_idx" ON "VendorApplication"("status");
CREATE UNIQUE INDEX IF NOT EXISTS "VendorApplication_vendorId_key" ON "VendorApplication"("vendorId");
CREATE INDEX IF NOT EXISTS "VendorSubOrder_orderId_idx" ON "VendorSubOrder"("orderId");
CREATE UNIQUE INDEX IF NOT EXISTS "VendorSubOrder_subOrderNo_key" ON "VendorSubOrder"("subOrderNo");
CREATE UNIQUE INDEX IF NOT EXISTS "VendorCommissionLine_subOrderId_key" ON "VendorCommissionLine"("subOrderId");
CREATE INDEX IF NOT EXISTS "VendorCommissionLine_payoutRequestId_idx" ON "VendorCommissionLine"("payoutRequestId");
CREATE INDEX IF NOT EXISTS "VendorRefund_commissionLineId_idx" ON "VendorRefund"("commissionLineId");
CREATE UNIQUE INDEX IF NOT EXISTS "VendorRefund_sourceKey_key" ON "VendorRefund"("sourceKey");
CREATE INDEX IF NOT EXISTS "PointsLedgerEntry_availableAt_idx" ON "PointsLedgerEntry"("availableAt");
CREATE UNIQUE INDEX IF NOT EXISTS "PointsLedgerEntry_sourceKey_key" ON "PointsLedgerEntry"("sourceKey");
CREATE INDEX IF NOT EXISTS "AffiliatePartner_status_idx" ON "AffiliatePartner"("status");
CREATE UNIQUE INDEX IF NOT EXISTS "AffiliatePartner_slug_key" ON "AffiliatePartner"("slug");
CREATE INDEX IF NOT EXISTS "AffiliateCommission_payoutRequestId_idx" ON "AffiliateCommission"("payoutRequestId");
CREATE UNIQUE INDEX IF NOT EXISTS "AffiliateCommission_sourceKey_key" ON "AffiliateCommission"("sourceKey");
CREATE INDEX IF NOT EXISTS "AffiliateClick_code_idx" ON "AffiliateClick"("code");
CREATE INDEX IF NOT EXISTS "AffiliateClick_convertedOrderId_idx" ON "AffiliateClick"("convertedOrderId");
CREATE INDEX IF NOT EXISTS "VendorSubOrder_vendorId_status_idx" ON "VendorSubOrder"("vendorId", "status");
CREATE INDEX IF NOT EXISTS "VendorSubOrder_status_idx" ON "VendorSubOrder"("status");
CREATE INDEX IF NOT EXISTS "VendorCommissionLine_vendorId_status_idx" ON "VendorCommissionLine"("vendorId", "status");
CREATE INDEX IF NOT EXISTS "Referral_status_holdUntil_idx" ON "Referral"("status", "holdUntil");
CREATE INDEX IF NOT EXISTS "AffiliatePayoutRequest_partnerId_status_idx" ON "AffiliatePayoutRequest"("partnerId", "status");
CREATE INDEX IF NOT EXISTS "AffiliateClick_partnerId_clickedAt_idx" ON "AffiliateClick"("partnerId", "clickedAt");

-- Foreign keys (guarded so manual re-runs no-op)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OrderItem_vendorId_fkey') THEN
    ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_vendorId_fkey"
      FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OrderItem_subOrderId_fkey') THEN
    ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_subOrderId_fkey"
      FOREIGN KEY ("subOrderId") REFERENCES "VendorSubOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Shipment_subOrderId_fkey') THEN
    ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_subOrderId_fkey"
      FOREIGN KEY ("subOrderId") REFERENCES "VendorSubOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorApplication_vendorId_fkey') THEN
    ALTER TABLE "VendorApplication" ADD CONSTRAINT "VendorApplication_vendorId_fkey"
      FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorSubOrder_orderId_fkey') THEN
    ALTER TABLE "VendorSubOrder" ADD CONSTRAINT "VendorSubOrder_orderId_fkey"
      FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorSubOrder_vendorId_fkey') THEN
    ALTER TABLE "VendorSubOrder" ADD CONSTRAINT "VendorSubOrder_vendorId_fkey"
      FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorCommissionLine_subOrderId_fkey') THEN
    ALTER TABLE "VendorCommissionLine" ADD CONSTRAINT "VendorCommissionLine_subOrderId_fkey"
      FOREIGN KEY ("subOrderId") REFERENCES "VendorSubOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorCommissionLine_payoutRequestId_fkey') THEN
    ALTER TABLE "VendorCommissionLine" ADD CONSTRAINT "VendorCommissionLine_payoutRequestId_fkey"
      FOREIGN KEY ("payoutRequestId") REFERENCES "VendorPayoutRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AffiliateCommission_payoutRequestId_fkey') THEN
    ALTER TABLE "AffiliateCommission" ADD CONSTRAINT "AffiliateCommission_payoutRequestId_fkey"
      FOREIGN KEY ("payoutRequestId") REFERENCES "AffiliatePayoutRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AffiliatePayoutRequest_partnerId_fkey') THEN
    ALTER TABLE "AffiliatePayoutRequest" ADD CONSTRAINT "AffiliatePayoutRequest_partnerId_fkey"
      FOREIGN KEY ("partnerId") REFERENCES "AffiliatePartner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AffiliateClick_partnerId_fkey') THEN
    ALTER TABLE "AffiliateClick" ADD CONSTRAINT "AffiliateClick_partnerId_fkey"
      FOREIGN KEY ("partnerId") REFERENCES "AffiliatePartner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
