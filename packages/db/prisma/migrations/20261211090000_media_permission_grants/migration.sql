-- Media Library permissions for EXISTING installs (data-only migration).
--
-- media.view / media.manage entered the RBAC catalogue (apps/web
-- src/lib/rbac.ts) and the seed (packages/db/prisma/seed.ts) with the
-- Media Library waves on 2026-12-10. The seed only runs on fresh
-- installs, and session permissions are read from the RolePermission
-- rows in the database (apps/web src/lib/auth.ts) — so a database
-- created before 2026-12-10 has neither the Permission rows nor the
-- grants, and even its Owner sees "No permission" on /admin/media.
--
-- This migration backfills exactly that gap, idempotently:
--   * safe on a fresh database (the seed already granted everything —
--     every statement below no-ops);
--   * safe to run more than once (ON CONFLICT DO NOTHING throughout).
-- Grants mirror the seed's ROLE_PERMISSIONS map for media.* EXACTLY
-- (extended 2026-12-10, RBAC fix wave W5 / audit M-7 — the original
-- version of this migration covered only Owner + Developer, which
-- would have left every other role on an existing install without
-- Media Library access forever):
--   Owner, Developer, Manager, Content Editor → media.view + media.manage
--   Order Processor, Inventory, Support       → media.view
--   Accountant                                → (none — matches seed)
-- It deliberately does NOT grant feature_flags.activate to anyone.

-- 1) Create the Permission rows if missing (module/action match seed.ts).
INSERT INTO "Permission" ("id", "key", "module", "action")
SELECT
  substr(md5(random()::text || clock_timestamp()::text || v."key"), 1, 25),
  v."key",
  v."module",
  v."action"
FROM (
  VALUES
    ('media.view', 'media', 'view'),
    ('media.manage', 'media', 'manage')
) AS v("key", "module", "action")
ON CONFLICT ("key") DO NOTHING;

-- 2) Grant both permissions to Owner + Developer where not already granted.
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r."name" IN ('Owner', 'Developer')
  AND p."key" IN ('media.view', 'media.manage')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- 3) Converge the remaining built-in roles to the seed's media.*
--    grants (W5): manage+view for Manager and Content Editor,
--    view-only for Order Processor, Inventory and Support.
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM (
  VALUES
    ('Manager', 'media.view'),
    ('Manager', 'media.manage'),
    ('Content Editor', 'media.view'),
    ('Content Editor', 'media.manage'),
    ('Order Processor', 'media.view'),
    ('Inventory', 'media.view'),
    ('Support', 'media.view')
) AS g("roleName", "permissionKey")
JOIN "Role" r ON r."name" = g."roleName"
JOIN "Permission" p ON p."key" = g."permissionKey"
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
