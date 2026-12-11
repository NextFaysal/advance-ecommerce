-- Customers/CRM full-ready programme — schema foundation (2026-12-11).
--
-- Additive only, idempotent (IF NOT EXISTS / DO-block guards
-- throughout, the inbox-programme precedent): safe on existing data,
-- safe to re-run. Nothing is dropped, renamed or backfilled; every
-- new column is nullable or defaulted. Legacy Setting-JSON customer
-- notes are migrated by the app wave, not here.
--
-- What lands: marketing consent (opt-in, default false) + unsubscribe
-- token + store-credit balance + merge tombstone on Customer;
-- CustomerNote / CustomerSegment / StoreCreditLedgerEntry /
-- CampaignRecipient tables; Campaign message/segment/dispatch
-- counters (+ WHATSAPP/PUSH channels, FAILED status); FraudListEntry
-- source + customer link (blacklist unification); Order
-- fraudReasons + storeCreditAppliedPoisha; CallTask / PosSale /
-- NewsletterSubscriber customer links; AutomationRule seededKey +
-- lastRunAt; permission backfill for customers.export /
-- customers.import / customers.merge / marketing.bulk_send.

-- Enum extensions (values are not used in this migration, so the
-- PG12+ in-transaction ADD VALUE is safe).
ALTER TYPE "CampaignChannel" ADD VALUE IF NOT EXISTS 'WHATSAPP';
ALTER TYPE "CampaignChannel" ADD VALUE IF NOT EXISTS 'PUSH';
ALTER TYPE "CampaignStatus" ADD VALUE IF NOT EXISTS 'FAILED';

-- Customer: consent + unsubscribe token + store credit + merge.
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "marketingConsentSms" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "marketingConsentEmail" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "marketingConsentWhatsapp" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "marketingConsentPush" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "consentUpdatedAt" TIMESTAMP(3);
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "consentSource" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "unsubscribeToken" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "storeCreditBalancePoisha" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "mergedIntoId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Customer_unsubscribeToken_key" ON "Customer"("unsubscribeToken");
CREATE INDEX IF NOT EXISTS "Customer_mergedIntoId_idx" ON "Customer"("mergedIntoId");

-- Order: persisted fraud signal reasons + store credit spent.
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "fraudReasons" JSONB;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "storeCreditAppliedPoisha" INTEGER NOT NULL DEFAULT 0;

-- Campaign: persisted message, segment link, dispatch bracket +
-- recipient counters (channel/status/scheduledAt/sentCount/
-- failedCount already existed).
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "messageText" TEXT;
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "segmentId" TEXT;
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "startedAt" TIMESTAMP(3);
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "finishedAt" TIMESTAMP(3);
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "totalRecipients" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "skippedCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "createdById" TEXT;
CREATE INDEX IF NOT EXISTS "Campaign_segmentId_idx" ON "Campaign"("segmentId");
CREATE INDEX IF NOT EXISTS "Campaign_status_scheduledAt_idx" ON "Campaign"("status", "scheduledAt");

-- AutomationRule: seeded lifecycle-rule key + last run stamp
-- (AutomationRunLog already existed — not duplicated).
ALTER TABLE "AutomationRule" ADD COLUMN IF NOT EXISTS "seededKey" TEXT;
ALTER TABLE "AutomationRule" ADD COLUMN IF NOT EXISTS "lastRunAt" TIMESTAMP(3);
CREATE UNIQUE INDEX IF NOT EXISTS "AutomationRule_seededKey_key" ON "AutomationRule"("seededKey");

-- FraudListEntry: writer source + linked customer.
ALTER TABLE "FraudListEntry" ADD COLUMN IF NOT EXISTS "source" TEXT;
ALTER TABLE "FraudListEntry" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
CREATE INDEX IF NOT EXISTS "FraudListEntry_customerId_idx" ON "FraudListEntry"("customerId");

-- PosSale: POS buyers enter the CRM.
ALTER TABLE "PosSale" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
ALTER TABLE "PosSale" ADD COLUMN IF NOT EXISTS "customerPhone" TEXT;
ALTER TABLE "PosSale" ADD COLUMN IF NOT EXISTS "customerName" TEXT;
CREATE INDEX IF NOT EXISTS "PosSale_customerId_idx" ON "PosSale"("customerId");

-- CallTask: direct customer link for the 360° profile.
ALTER TABLE "CallTask" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
CREATE INDEX IF NOT EXISTS "CallTask_customerId_idx" ON "CallTask"("customerId");

-- NewsletterSubscriber: link to the customer row when resolved.
ALTER TABLE "NewsletterSubscriber" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
CREATE INDEX IF NOT EXISTS "NewsletterSubscriber_customerId_idx" ON "NewsletterSubscriber"("customerId");

-- New tables.
CREATE TABLE IF NOT EXISTS "CustomerNote" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "authorId" TEXT,
    "authorName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomerNote_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CustomerNote_customerId_createdAt_idx" ON "CustomerNote"("customerId", "createdAt");

CREATE TABLE IF NOT EXISTS "CustomerSegment" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "rules" JSONB NOT NULL,
    "cachedCount" INTEGER,
    "cachedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomerSegment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "StoreCreditLedgerEntry" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "deltaPoisha" INTEGER NOT NULL,
    "balanceAfterPoisha" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "refType" TEXT,
    "refId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StoreCreditLedgerEntry_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "StoreCreditLedgerEntry_customerId_createdAt_idx" ON "StoreCreditLedgerEntry"("customerId", "createdAt");

-- Postgres treats NULLs as distinct in the unique index below:
-- known customers de-dupe in the database, anonymous destinations
-- (customerId NULL) de-dupe in application code.
CREATE TABLE IF NOT EXISTS "CampaignRecipient" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "customerId" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "providerRef" TEXT,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CampaignRecipient_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CampaignRecipient_campaignId_customerId_key" ON "CampaignRecipient"("campaignId", "customerId");
CREATE INDEX IF NOT EXISTS "CampaignRecipient_campaignId_status_idx" ON "CampaignRecipient"("campaignId", "status");
CREATE INDEX IF NOT EXISTS "CampaignRecipient_customerId_idx" ON "CampaignRecipient"("customerId");

-- Foreign keys (DO-block guarded, marketplace-foundation precedent).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CustomerNote_customerId_fkey') THEN
    ALTER TABLE "CustomerNote" ADD CONSTRAINT "CustomerNote_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'StoreCreditLedgerEntry_customerId_fkey') THEN
    ALTER TABLE "StoreCreditLedgerEntry" ADD CONSTRAINT "StoreCreditLedgerEntry_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Campaign_segmentId_fkey') THEN
    ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_segmentId_fkey"
      FOREIGN KEY ("segmentId") REFERENCES "CustomerSegment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CampaignRecipient_campaignId_fkey') THEN
    ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_campaignId_fkey"
      FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CampaignRecipient_customerId_fkey') THEN
    ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FraudListEntry_customerId_fkey') THEN
    ALTER TABLE "FraudListEntry" ADD CONSTRAINT "FraudListEntry_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PosSale_customerId_fkey') THEN
    ALTER TABLE "PosSale" ADD CONSTRAINT "PosSale_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CallTask_customerId_fkey') THEN
    ALTER TABLE "CallTask" ADD CONSTRAINT "CallTask_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'NewsletterSubscriber_customerId_fkey') THEN
    ALTER TABLE "NewsletterSubscriber" ADD CONSTRAINT "NewsletterSubscriber_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Permission backfill for EXISTING installs (data-only, idempotent —
-- the media/wave-C/loyalty grant precedent). customers.export /
-- customers.import / customers.merge / marketing.bulk_send enter the
-- RBAC catalogue (apps/web src/lib/rbac.ts) + seed with the CRM
-- programme app waves; session permissions are read from
-- RolePermission rows, so existing databases need the rows + grants
-- here or even Owner gets 403. (customers.export existed as a
-- retired dead key on old databases — ON CONFLICT DO NOTHING keeps
-- that row and the grants below make it real.)
--   Owner, Developer → all four (catalogue rules; none is
--                      developer-only)
--   Manager          → all four (export/import/merge + bulk send;
--                      Manager already holds customers.edit,
--                      customers.view_full_phone, marketing.campaign)
--   No "Marketing" role exists in the seed/rbac defaults, so
--   bulk_send goes no further. No other role receives any of these
--   (customer PII export/import/merge stays Owner/Manager-level).
-- It deliberately does NOT grant feature_flags.activate to anyone.
INSERT INTO "Permission" ("id", "key", "module", "action")
SELECT
  substr(md5(random()::text || clock_timestamp()::text || v."key"), 1, 25),
  v."key",
  v."module",
  v."action"
FROM (
  VALUES
    ('customers.export', 'customers', 'export'),
    ('customers.import', 'customers', 'import'),
    ('customers.merge', 'customers', 'merge'),
    ('marketing.bulk_send', 'marketing', 'bulk_send')
) AS v("key", "module", "action")
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r."name" IN ('Owner', 'Developer', 'Manager')
  AND p."key" IN ('customers.export', 'customers.import', 'customers.merge', 'marketing.bulk_send')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
