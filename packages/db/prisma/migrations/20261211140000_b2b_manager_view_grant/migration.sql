-- B2B Manager view grant for existing installs (data-only, idempotent).
-- W8 hardening (audit Low: Manager role lacked b2b permissions by default).
-- Manager gets b2b.view ONLY: see customers/quotations/aging and escalate.
-- b2b.manage (credit limits, quotation pricing, recording due payments)
-- stays Owner/Developer-level, matching vendors.*/resellers.* which
-- Manager also does not hold. Fresh installs get the same grant from
-- seed ROLE_PERMISSIONS + rbac.ts DEFAULT_ROLE_PERMISSIONS.
INSERT INTO "Permission" ("id", "key", "module", "action")
SELECT substr(md5(random()::text || clock_timestamp()::text || v."key"), 1, 25), v."key", v."module", v."action"
FROM (VALUES ('b2b.view','b2b','view'), ('b2b.manage','b2b','manage')) AS v("key","module","action")
ON CONFLICT ("key") DO NOTHING;
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r JOIN "Permission" p ON p."key"='b2b.view'
WHERE r."name"='Manager'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
