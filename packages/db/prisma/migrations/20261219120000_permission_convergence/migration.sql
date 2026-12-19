-- Permission convergence for EXISTING installs (data-only, idempotent).
--
-- Live incident 2026-12-19 (bice/demo): signed in as Owner, yet
-- /admin/returns answered 403 (returns.view) and settings saves were
-- refused, while the staff page showed catalogue=69 but Owner role
-- holding 71 grants. Session permissions come from RolePermission
-- rows (apps/web src/lib/auth.ts); the seed only runs on fresh
-- installs, and per-wave backfill migrations only covered the keys
-- each wave added — so an older database drifts: stale grants for
-- retired keys accumulate and catalogue keys can be missing.
--
-- This migration converges every built-in role to the canonical map
-- (apps/web src/lib/rbac.ts PERMISSIONS + DEFAULT_ROLE_PERMISSIONS,
-- mirrored in packages/db/prisma/seed.ts):
--   * creates any missing Permission rows for the 69-key catalogue;
--   * Owner     -> every catalogue key EXCEPT feature_flags.activate
--                  (developer-only by product rule — also REMOVES that
--                  grant from Owner if drift ever added it);
--   * Developer -> the full catalogue;
--   * Manager / Order Processor / Inventory / Support / Accountant /
--     Content Editor -> exactly their seed-map grants (additive);
--   * deletes RolePermission grants whose key is no longer in the
--     catalogue (retired dead keys — nothing checks them; this fixes
--     the staff-page count inconsistency). Permission rows themselves
--     are kept.
-- Idempotent: ON CONFLICT DO NOTHING throughout; safe to re-run and
-- safe on a fresh seeded database (everything no-ops).

-- 1) Permission rows for the full catalogue.
INSERT INTO "Permission" ("id", "key", "module", "action")
SELECT
  substr(md5(random()::text || clock_timestamp()::text || v."key"), 1, 25),
  v."key", v."module", v."action"
FROM (
  VALUES
    ('orders.view', 'orders', 'view'),
    ('orders.create', 'orders', 'create'),
    ('orders.update_status', 'orders', 'update_status'),
    ('orders.edit', 'orders', 'edit'),
    ('orders.export', 'orders', 'export'),
    ('orders.print', 'orders', 'print'),
    ('orders.override_advance', 'orders', 'override_advance'),
    ('returns.view', 'returns', 'view'),
    ('returns.manage', 'returns', 'manage'),
    ('products.view', 'products', 'view'),
    ('products.create', 'products', 'create'),
    ('products.edit', 'products', 'edit'),
    ('products.delete', 'products', 'delete'),
    ('products.edit_cost_price', 'products', 'edit_cost_price'),
    ('products.import', 'products', 'import'),
    ('products.export', 'products', 'export'),
    ('media.view', 'media', 'view'),
    ('media.manage', 'media', 'manage'),
    ('customers.view', 'customers', 'view'),
    ('customers.edit', 'customers', 'edit'),
    ('customers.view_full_phone', 'customers', 'view_full_phone'),
    ('customers.block', 'customers', 'block'),
    ('customers.export', 'customers', 'export'),
    ('customers.import', 'customers', 'import'),
    ('customers.merge', 'customers', 'merge'),
    ('inventory.view', 'inventory', 'view'),
    ('inventory.adjust', 'inventory', 'adjust'),
    ('inventory.purchase_order', 'inventory', 'purchase_order'),
    ('payments.view', 'payments', 'view'),
    ('payments.verify_manual', 'payments', 'verify_manual'),
    ('payments.refund', 'payments', 'refund'),
    ('payments.remit', 'payments', 'remit'),
    ('shipments.view', 'shipments', 'view'),
    ('shipments.book', 'shipments', 'book'),
    ('shipments.cancel', 'shipments', 'cancel'),
    ('marketing.coupon', 'marketing', 'coupon'),
    ('marketing.campaign', 'marketing', 'campaign'),
    ('marketing.bulk_send', 'marketing', 'bulk_send'),
    ('loyalty.view', 'loyalty', 'view'),
    ('loyalty.manage', 'loyalty', 'manage'),
    ('content.page', 'content', 'page'),
    ('reports.view', 'reports', 'view'),
    ('reports.export', 'reports', 'export'),
    ('reports.manage', 'reports', 'manage'),
    ('reports.accounting', 'reports', 'accounting'),
    ('staff.view', 'staff', 'view'),
    ('staff.manage', 'staff', 'manage'),
    ('audit.view', 'audit', 'view'),
    ('audit.manage', 'audit', 'manage'),
    ('settings.view', 'settings', 'view'),
    ('settings.edit', 'settings', 'edit'),
    ('settings.integrations', 'settings', 'integrations'),
    ('feature_flags.manage', 'feature_flags', 'manage'),
    ('feature_flags.activate', 'feature_flags', 'activate'),
    ('automation.view', 'automation', 'view'),
    ('automation.manage', 'automation', 'manage'),
    ('fraud.view', 'fraud', 'view'),
    ('fraud.manage', 'fraud', 'manage'),
    ('b2b.view', 'b2b', 'view'),
    ('b2b.manage', 'b2b', 'manage'),
    ('vendors.view', 'vendors', 'view'),
    ('vendors.manage', 'vendors', 'manage'),
    ('riders.view', 'riders', 'view'),
    ('riders.manage', 'riders', 'manage'),
    ('resellers.view', 'resellers', 'view'),
    ('resellers.manage', 'resellers', 'manage'),
    ('pos.view', 'pos', 'view'),
    ('pos.manage', 'pos', 'manage'),
    ('callcenter.export', 'callcenter', 'export')
) AS v("key", "module", "action")
ON CONFLICT ("key") DO NOTHING;

-- 2) Owner: catalogue minus developer-only; Developer: full catalogue.
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r CROSS JOIN "Permission" p
WHERE r."name" = 'Developer'
  AND p."key" IN ('orders.view', 'orders.create', 'orders.update_status', 'orders.edit', 'orders.export', 'orders.print', 'orders.override_advance', 'returns.view', 'returns.manage', 'products.view', 'products.create', 'products.edit', 'products.delete', 'products.edit_cost_price', 'products.import', 'products.export', 'media.view', 'media.manage', 'customers.view', 'customers.edit', 'customers.view_full_phone', 'customers.block', 'customers.export', 'customers.import', 'customers.merge', 'inventory.view', 'inventory.adjust', 'inventory.purchase_order', 'payments.view', 'payments.verify_manual', 'payments.refund', 'payments.remit', 'shipments.view', 'shipments.book', 'shipments.cancel', 'marketing.coupon', 'marketing.campaign', 'marketing.bulk_send', 'loyalty.view', 'loyalty.manage', 'content.page', 'reports.view', 'reports.export', 'reports.manage', 'reports.accounting', 'staff.view', 'staff.manage', 'audit.view', 'audit.manage', 'settings.view', 'settings.edit', 'settings.integrations', 'feature_flags.manage', 'feature_flags.activate', 'automation.view', 'automation.manage', 'fraud.view', 'fraud.manage', 'b2b.view', 'b2b.manage', 'vendors.view', 'vendors.manage', 'riders.view', 'riders.manage', 'resellers.view', 'resellers.manage', 'pos.view', 'pos.manage', 'callcenter.export')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r CROSS JOIN "Permission" p
WHERE r."name" = 'Owner'
  AND p."key" IN ('orders.view', 'orders.create', 'orders.update_status', 'orders.edit', 'orders.export', 'orders.print', 'orders.override_advance', 'returns.view', 'returns.manage', 'products.view', 'products.create', 'products.edit', 'products.delete', 'products.edit_cost_price', 'products.import', 'products.export', 'media.view', 'media.manage', 'customers.view', 'customers.edit', 'customers.view_full_phone', 'customers.block', 'customers.export', 'customers.import', 'customers.merge', 'inventory.view', 'inventory.adjust', 'inventory.purchase_order', 'payments.view', 'payments.verify_manual', 'payments.refund', 'payments.remit', 'shipments.view', 'shipments.book', 'shipments.cancel', 'marketing.coupon', 'marketing.campaign', 'marketing.bulk_send', 'loyalty.view', 'loyalty.manage', 'content.page', 'reports.view', 'reports.export', 'reports.manage', 'reports.accounting', 'staff.view', 'staff.manage', 'audit.view', 'audit.manage', 'settings.view', 'settings.edit', 'settings.integrations', 'feature_flags.manage', 'feature_flags.activate', 'automation.view', 'automation.manage', 'fraud.view', 'fraud.manage', 'b2b.view', 'b2b.manage', 'vendors.view', 'vendors.manage', 'riders.view', 'riders.manage', 'resellers.view', 'resellers.manage', 'pos.view', 'pos.manage', 'callcenter.export')
  AND p."key" <> 'feature_flags.activate'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- Owner must NEVER hold the developer-only activation key.
DELETE FROM "RolePermission" rp
USING "Role" r, "Permission" p
WHERE rp."roleId" = r."id" AND rp."permissionId" = p."id"
  AND r."name" = 'Owner' AND p."key" = 'feature_flags.activate';

-- 3) Remaining built-in roles: seed-map grants (additive).
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM (
  VALUES
    ('Manager', 'orders.view'),
    ('Manager', 'orders.create'),
    ('Manager', 'orders.update_status'),
    ('Manager', 'orders.edit'),
    ('Manager', 'orders.export'),
    ('Manager', 'orders.print'),
    ('Manager', 'orders.override_advance'),
    ('Manager', 'returns.view'),
    ('Manager', 'returns.manage'),
    ('Manager', 'products.view'),
    ('Manager', 'products.create'),
    ('Manager', 'products.edit'),
    ('Manager', 'products.import'),
    ('Manager', 'products.export'),
    ('Manager', 'media.view'),
    ('Manager', 'media.manage'),
    ('Manager', 'customers.view'),
    ('Manager', 'customers.edit'),
    ('Manager', 'customers.view_full_phone'),
    ('Manager', 'customers.export'),
    ('Manager', 'customers.import'),
    ('Manager', 'customers.merge'),
    ('Manager', 'inventory.view'),
    ('Manager', 'inventory.adjust'),
    ('Manager', 'inventory.purchase_order'),
    ('Manager', 'payments.view'),
    ('Manager', 'payments.verify_manual'),
    ('Manager', 'payments.remit'),
    ('Manager', 'shipments.view'),
    ('Manager', 'shipments.book'),
    ('Manager', 'shipments.cancel'),
    ('Manager', 'marketing.coupon'),
    ('Manager', 'marketing.campaign'),
    ('Manager', 'marketing.bulk_send'),
    ('Manager', 'loyalty.view'),
    ('Manager', 'loyalty.manage'),
    ('Manager', 'content.page'),
    ('Manager', 'reports.view'),
    ('Manager', 'reports.export'),
    ('Manager', 'reports.manage'),
    ('Manager', 'staff.view'),
    ('Manager', 'audit.view'),
    ('Manager', 'audit.manage'),
    ('Manager', 'settings.view'),
    ('Manager', 'automation.view'),
    ('Manager', 'automation.manage'),
    ('Manager', 'fraud.view'),
    ('Manager', 'fraud.manage'),
    ('Manager', 'pos.view'),
    ('Manager', 'pos.manage'),
    ('Manager', 'callcenter.export'),
    ('Manager', 'b2b.view'),
    ('Order Processor', 'orders.view'),
    ('Order Processor', 'orders.create'),
    ('Order Processor', 'orders.update_status'),
    ('Order Processor', 'orders.print'),
    ('Order Processor', 'orders.export'),
    ('Order Processor', 'returns.view'),
    ('Order Processor', 'returns.manage'),
    ('Order Processor', 'products.view'),
    ('Order Processor', 'media.view'),
    ('Order Processor', 'customers.view'),
    ('Order Processor', 'payments.view'),
    ('Order Processor', 'shipments.view'),
    ('Order Processor', 'shipments.book'),
    ('Order Processor', 'pos.view'),
    ('Order Processor', 'pos.manage'),
    ('Order Processor', 'callcenter.export'),
    ('Inventory', 'products.view'),
    ('Inventory', 'media.view'),
    ('Inventory', 'inventory.view'),
    ('Inventory', 'inventory.adjust'),
    ('Inventory', 'inventory.purchase_order'),
    ('Inventory', 'orders.view'),
    ('Support', 'orders.view'),
    ('Support', 'customers.view'),
    ('Support', 'media.view'),
    ('Support', 'returns.view'),
    ('Support', 'content.page'),
    ('Accountant', 'orders.view'),
    ('Accountant', 'orders.export'),
    ('Accountant', 'returns.view'),
    ('Accountant', 'payments.view'),
    ('Accountant', 'payments.refund'),
    ('Accountant', 'payments.remit'),
    ('Accountant', 'shipments.view'),
    ('Accountant', 'loyalty.view'),
    ('Accountant', 'reports.view'),
    ('Accountant', 'reports.export'),
    ('Accountant', 'reports.accounting'),
    ('Content Editor', 'products.view'),
    ('Content Editor', 'products.create'),
    ('Content Editor', 'products.edit'),
    ('Content Editor', 'media.view'),
    ('Content Editor', 'media.manage'),
    ('Content Editor', 'content.page')
) AS g("roleName", "permissionKey")
JOIN "Role" r ON r."name" = g."roleName"
JOIN "Permission" p ON p."key" = g."permissionKey"
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- 4) Drop grants for retired keys no longer in the catalogue.
DELETE FROM "RolePermission" rp
USING "Permission" p
WHERE rp."permissionId" = p."id"
  AND p."key" NOT IN ('orders.view', 'orders.create', 'orders.update_status', 'orders.edit', 'orders.export', 'orders.print', 'orders.override_advance', 'returns.view', 'returns.manage', 'products.view', 'products.create', 'products.edit', 'products.delete', 'products.edit_cost_price', 'products.import', 'products.export', 'media.view', 'media.manage', 'customers.view', 'customers.edit', 'customers.view_full_phone', 'customers.block', 'customers.export', 'customers.import', 'customers.merge', 'inventory.view', 'inventory.adjust', 'inventory.purchase_order', 'payments.view', 'payments.verify_manual', 'payments.refund', 'payments.remit', 'shipments.view', 'shipments.book', 'shipments.cancel', 'marketing.coupon', 'marketing.campaign', 'marketing.bulk_send', 'loyalty.view', 'loyalty.manage', 'content.page', 'reports.view', 'reports.export', 'reports.manage', 'reports.accounting', 'staff.view', 'staff.manage', 'audit.view', 'audit.manage', 'settings.view', 'settings.edit', 'settings.integrations', 'feature_flags.manage', 'feature_flags.activate', 'automation.view', 'automation.manage', 'fraud.view', 'fraud.manage', 'b2b.view', 'b2b.manage', 'vendors.view', 'vendors.manage', 'riders.view', 'riders.manage', 'resellers.view', 'resellers.manage', 'pos.view', 'pos.manage', 'callcenter.export');
