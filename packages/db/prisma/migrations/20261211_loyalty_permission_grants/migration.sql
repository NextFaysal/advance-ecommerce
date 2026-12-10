-- Loyalty programme permission grants for existing installs (data-only, idempotent).
-- loyalty.view/manage replace marketing.coupon for loyalty/referral/affiliate admin.
-- Owner/Developer: both. Manager: both. Accountant: view only.
INSERT INTO "Permission" ("id", "key", "module", "action")
SELECT substr(md5(random()::text || clock_timestamp()::text || v."key"), 1, 25), v."key", v."module", v."action"
FROM (VALUES ('loyalty.view','loyalty','view'), ('loyalty.manage','loyalty','manage')) AS v("key","module","action")
ON CONFLICT ("key") DO NOTHING;
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r CROSS JOIN "Permission" p
WHERE r."name" IN ('Owner','Developer','Manager') AND p."key" IN ('loyalty.view','loyalty.manage')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r JOIN "Permission" p ON p."key"='loyalty.view'
WHERE r."name"='Accountant'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
