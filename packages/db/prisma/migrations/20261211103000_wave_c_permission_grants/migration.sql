-- Wave C permission grants for EXISTING installs (data-only migration).
--
-- audit.manage / reports.manage / callcenter.export entered the RBAC
-- catalogue (apps/web src/lib/rbac.ts) and the seed
-- (packages/db/prisma/seed.ts) with the RBAC Low-cleanup Wave C
-- (permission alignment) on 2026-12-10, and orders.export became a
-- REAL gate there (the orders bulk CSV export) with a new grant to
-- Order Processor. The seed only runs on fresh installs, and session
-- permissions are read from the RolePermission rows in the database
-- (apps/web src/lib/auth.ts) — so a database created before Wave C
-- has neither the three new Permission rows nor the new grants, and
-- after the Wave C code deploys even its Owner gets 403 on audit
-- export / alert acknowledgement, report saved-definition + schedule
-- writes, and the call-center report CSV.
--
-- This migration backfills exactly that gap, idempotently:
--   * safe on a fresh database (the seed already granted everything —
--     every statement below no-ops);
--   * safe to run more than once (ON CONFLICT DO NOTHING throughout).
-- Grants mirror the seed's ROLE_PERMISSIONS map for these four keys
-- EXACTLY:
--   Owner            → all four (Owner rule: everything except the
--                      developer-only feature_flags.activate)
--   Developer        → all four (Developer rule: the full catalogue)
--   Manager          → audit.manage, reports.manage,
--                      callcenter.export, orders.export
--   Order Processor  → callcenter.export, orders.export
--   Accountant       → orders.export (reports.manage deliberately NOT
--                      granted — scheduled report jobs are a Manager
--                      function; the Accountant keeps view / export /
--                      accounting)
--   Inventory, Support, Content Editor → (none of the four — Support
--                      deliberately does NOT get callcenter.export;
--                      it keeps the on-screen call-center report)
-- It deliberately does NOT grant feature_flags.activate to anyone,
-- and does NOT remove the retired dead catalogue keys' rows/grants
-- (roles.manage, customers.export, payments.export, orders.delete,
-- settings.branding, content.blog, content.media, marketing.banner)
-- from existing databases — those rows are inert because Wave C
-- removed the keys from the assignable catalogue; deleting them
-- would be risk without benefit.

-- 1) Create the Permission rows if missing (module/action match seed.ts).
INSERT INTO "Permission" ("id", "key", "module", "action")
SELECT
  substr(md5(random()::text || clock_timestamp()::text || v."key"), 1, 25),
  v."key",
  v."module",
  v."action"
FROM (
  VALUES
    ('audit.manage', 'audit', 'manage'),
    ('reports.manage', 'reports', 'manage'),
    ('callcenter.export', 'callcenter', 'export'),
    ('orders.export', 'orders', 'export')
) AS v("key", "module", "action")
ON CONFLICT ("key") DO NOTHING;

-- 2) Grant all four to Owner + Developer where not already granted
--    (their seed rules: Owner = catalogue minus developer-only keys,
--    Developer = full catalogue; none of these four is developer-only).
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r."name" IN ('Owner', 'Developer')
  AND p."key" IN ('audit.manage', 'reports.manage', 'callcenter.export', 'orders.export')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- 3) Converge the remaining built-in roles to the seed map for these
--    keys, pair by pair (see the header for who deliberately does
--    NOT receive reports.manage / callcenter.export).
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM (
  VALUES
    ('Manager', 'audit.manage'),
    ('Manager', 'reports.manage'),
    ('Manager', 'callcenter.export'),
    ('Manager', 'orders.export'),
    ('Order Processor', 'callcenter.export'),
    ('Order Processor', 'orders.export'),
    ('Accountant', 'orders.export')
) AS g("roleName", "permissionKey")
JOIN "Role" r ON r."name" = g."roleName"
JOIN "Permission" p ON p."key" = g."permissionKey"
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
