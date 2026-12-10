-- Phase 4 schema/publish integrity (2026-12-11).
--
-- 1. VendorProduct per-listing commission override (commissionBps,
--    NULL = inherit Vendor.commissionBps), publishedAt stamp, and
--    catalogSuspendedAt — the suspend/reactivate intent marker:
--    suspension stamps listings it pulled ACTIVE -> DRAFT, and
--    reactivation restores only stamped listings, so a product staff
--    drafted by hand is never resurrected by a vendor reactivation.
-- 2. Vendor phone uniqueness. Portal login is phone+OTP, so one live
--    vendor per normalized phone (+8801XXXXXXXXX) is the identity
--    invariant. Steps, in order:
--      a. Normalize parseable legacy spellings in place
--         (01[3-9]XXXXXXXX / 8801... / +8801..., spaces/dashes
--         stripped) — this also repairs login for those rows, whose
--         stored spelling never matched the normalized lookup.
--         Unparseable values are left untouched (never invented).
--      b. Create the partial unique index
--         "Vendor_phone_live_unique" ON "Vendor"(phone)
--         WHERE "deletedAt" IS NULL — ONLY if no live duplicates
--         remain after normalization. If duplicates exist the
--         migration must NOT fail the deploy: it raises a WARNING
--         and leaves a detectable marker as the COMMENT on
--         "Vendor"."phone" naming the duplicate-group count and the
--         remedy. Dedupe the rows, then re-run this file (or create
--         the index by hand) to enforce uniqueness. Until then the
--         code guards (src/vendors/publish.ts: create/approve
--         duplicate refusal + ambiguous-login refusal) hold the line.
--    Soft-deleted vendors are excluded: a deleted vendor's phone may
--    be re-registered.
--
-- IDEMPOTENT BY DESIGN: safe on old installs and safe to re-run.
-- Columns use IF NOT EXISTS, normalization only touches rows whose
-- spelling changes, and the index block checks pg_indexes first.

-- VendorProduct: phase 4 columns
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "commissionBps" INTEGER;
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMP(3);
ALTER TABLE "VendorProduct" ADD COLUMN IF NOT EXISTS "catalogSuspendedAt" TIMESTAMP(3);

-- Vendor.phone: normalize parseable BD spellings to +8801XXXXXXXXX.
-- Mirrors normalizeBdPhone (packages/validators/src/phone.ts):
-- strip spaces/dashes, optional +88/88 prefix, 01[3-9] + 8 digits.
UPDATE "Vendor"
SET "phone" = '+880' || right(regexp_replace("phone", '[\s-]', '', 'g'), 10)
WHERE regexp_replace("phone", '[\s-]', '', 'g') ~ '^(\+?88)?01[3-9][0-9]{8}$'
  AND "phone" <> '+880' || right(regexp_replace("phone", '[\s-]', '', 'g'), 10);

-- Vendor.phone: guarded partial unique index (live vendors only).
DO $$
DECLARE
  dup_groups integer;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'Vendor_phone_live_unique'
  ) THEN
    RAISE NOTICE 'phase4: Vendor_phone_live_unique already exists; nothing to do.';
    RETURN;
  END IF;

  SELECT count(*) INTO dup_groups FROM (
    SELECT "phone" FROM "Vendor"
    WHERE "deletedAt" IS NULL
    GROUP BY "phone" HAVING count(*) > 1
  ) AS dups;

  IF dup_groups = 0 THEN
    CREATE UNIQUE INDEX "Vendor_phone_live_unique"
      ON "Vendor"("phone") WHERE "deletedAt" IS NULL;
    COMMENT ON INDEX "Vendor_phone_live_unique" IS
      'phase4: one live vendor per normalized phone (portal-login identity). Partial: soft-deleted vendors excluded.';
    COMMENT ON COLUMN "Vendor"."phone" IS
      'phase4: normalized +8801XXXXXXXXX; unique among live vendors via Vendor_phone_live_unique.';
    RAISE NOTICE 'phase4: Vendor_phone_live_unique created (no live duplicates).';
  ELSE
    EXECUTE format(
      'COMMENT ON COLUMN "Vendor"."phone" IS %L',
      'phase4 WARNING: ' || dup_groups || ' duplicate live-vendor phone group(s) exist, so Vendor_phone_live_unique was NOT created. Login refuses ambiguous duplicates and code guards refuse new ones. Dedupe live Vendor rows sharing a phone, then re-run migration 20261211120000_phase4_vendor_publish_integrity to create the unique index.'
    );
    RAISE WARNING 'phase4: % duplicate live-vendor phone group(s); Vendor_phone_live_unique NOT created. See COMMENT on "Vendor"."phone".', dup_groups;
  END IF;
END $$;
