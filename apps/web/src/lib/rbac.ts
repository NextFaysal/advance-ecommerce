/**
 * RBAC — server-side only.
 *
 * Permission strings are always `module.action`. Every admin API route and
 * every Server Action must call requirePermission() (or hasPermission() for
 * UI gating) — client-side hiding is never a security boundary.
 *
 * This catalogue must stay in sync with packages/db/prisma/seed.ts, which
 * seeds the same strings into the Permission table. If you add a permission
 * here, add it to the seed catalogue too.
 *
 * Wave C (permission alignment, 2026-12-10): dead keys removed from the
 * catalogue — orders.delete, payments.export, roles.manage,
 * settings.branding, content.blog, content.media, marketing.banner.
 * (customers.export was in that list; the CRM programme W2
 * 2026-12-11 re-added it WITH a real export surface, plus
 * customers.import / customers.merge / marketing.bulk_send — grants
 * for Owner/Developer/Manager ride migration
 * 20261211160000_crm_programme_foundation.) No route or surface ever
 * checked the still-removed keys; some survive ONLY as audit-action
 * name strings in src/lib/audit.ts SENSITIVE_ACTIONS (audit action
 * names are plain strings and keep working). Stale RolePermission
 * rows for a removed key are inert: session loading maps whatever
 * rows exist, and nothing checks a key that is not in this catalogue.
 * Do not re-add a key without a surface that checks it.
 */
import { maskPhone } from "@advance-ecommerce/validators";

export const PERMISSIONS = [
  // Orders
  "orders.view",
  "orders.create",
  "orders.update_status",
  "orders.edit",
  "orders.export",
  "orders.print",
  // Advance override (wave 21, doc 17 O3): confirm an order whose
  // required advance is unpaid (or OTP pending) with a recorded reason.
  "orders.override_advance",
  // Returns / RMA (wave 25, doc 17 O7): dedicated pair — the returns
  // flow previously borrowed nothing because it did not exist; the POS
  // precedent is to give a real workflow its own permissions.
  "returns.view",
  "returns.manage",
  // Products / catalog
  "products.view",
  "products.create",
  "products.edit",
  "products.delete",
  "products.edit_cost_price",
  "products.import",
  "products.export",
  // Media library (wave W1)
  "media.view",
  "media.manage",
  // Customers / CRM
  "customers.view",
  "customers.edit",
  "customers.view_full_phone",
  "customers.block",
  // CRM programme W2/W5 (2026-12-11): PII export, bulk import,
  // duplicate merge, and bulk marketing sends each get their own
  // key — none of them ride on customers.edit/marketing.campaign.
  // Owner/Developer get them via the catalogue rules; Manager is
  // granted explicitly below (mirrors the foundation migration).
  "customers.export",
  "customers.import",
  "customers.merge",
  // Inventory
  "inventory.view",
  "inventory.adjust",
  "inventory.purchase_order",
  // Payments / refunds
  "payments.view",
  "payments.verify_manual",
  "payments.refund",
  "payments.remit",
  // Shipments / courier
  "shipments.view",
  "shipments.book",
  "shipments.cancel",
  // Marketing
  "marketing.coupon",
  "marketing.campaign",
  "marketing.bulk_send",
  // Loyalty/referral/affiliate programme (2026-12-10): dedicated pair —
  // money actions no longer ride on marketing.coupon.
  "loyalty.view",
  "loyalty.manage",
  // Content
  "content.page",
  // Reports
  "reports.view",
  "reports.export",
  // Wave C (permission alignment): saved report definitions,
  // delivery schedules and the run-due trigger are WRITE surfaces —
  // they gate on reports.manage, not on the export key, so an
  // export-only holder can no longer alter scheduled report jobs.
  "reports.manage",
  "reports.accounting",
  // Team / audit
  "staff.view",
  "staff.manage",
  "audit.view",
  // Wave C: audit-log bulk export + security-alert acknowledgement
  // are writes and gate on audit.manage; audit.view stays read-only
  // (list/detail reads only).
  "audit.manage",
  // Settings / integrations
  "settings.view",
  "settings.edit",
  "settings.integrations",
  "feature_flags.manage",
  // Developer-only (2026-12-06, client Lite installs): enabling a
  // module.* feature flag requires this permission, which is held ONLY
  // by the Developer role (the platform owner, Nazmul) — never by the
  // client's Owner or any other built-in role. See
  // DEVELOPER_ONLY_PERMISSIONS below; do NOT "fix" the Owner exclusion
  // by granting it — the exclusion is the product rule.
  "feature_flags.activate",
  // Automation / fraud (v2 add-on modules)
  "automation.view",
  "automation.manage",
  "fraud.view",
  "fraud.manage",
  // B2B / vendors (v2 add-on modules)
  "b2b.view",
  "b2b.manage",
  "vendors.view",
  "vendors.manage",
  // Riders (v2 add-on module)
  "riders.view",
  "riders.manage",
  // Resellers (v2 add-on module, added 2026-10-24 per AGENT14-REVIEW G2)
  "resellers.view",
  "resellers.manage",
  // POS (v2 add-on module, dedicated pair — POS previously borrowed orders.*)
  "pos.view",
  "pos.manage",
  // Call center (v2 add-on module, wave C): the family starts with
  // the report-export key — the call-center queue itself still guards
  // on orders.view (see src/admin-nav/config.ts), but the per-agent
  // report CSV no longer rides on a generic orders read.
  "callcenter.export",
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number];

/**
 * Permissions reserved for the platform Developer role ONLY.
 *
 * `feature_flags.activate` gates ENABLING a paid add-on module on a
 * client install. The client's Owner (and every other built-in role)
 * must NEVER hold it: `permissionsForRole("Owner")` deliberately
 * filters these out of the Owner's "all permissions", and the seed
 * (packages/db/prisma/seed.ts) grants them only to the Developer role.
 * This is intentional — a future agent must not "fix" it by adding
 * these keys to Owner. Nazmul holds a Developer staff account on each
 * client install and is the only person who can activate modules.
 */
export const DEVELOPER_ONLY_PERMISSIONS: readonly PermissionKey[] = [
  "feature_flags.activate",
];

export function isDeveloperOnlyPermission(key: string): boolean {
  return (DEVELOPER_ONLY_PERMISSIONS as readonly string[]).includes(key);
}

export function isPermissionKey(value: string): value is PermissionKey {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/** Default role -> permissions. Owner is handled as "all EXCEPT the
 *  developer-only permissions" and Developer as "all" (see below). */
export const DEFAULT_ROLE_PERMISSIONS: Record<string, readonly PermissionKey[]> = {
  // Platform developer (Nazmul) ONLY: the full catalogue INCLUDING
  // the developer-only permissions. Never assign this role to client
  // staff — it is how Nazmul activates modules on a client install.
  Developer: PERMISSIONS,
  Manager: [
    "orders.view", "orders.create", "orders.update_status", "orders.edit", "orders.export", "orders.print", "orders.override_advance",
    "returns.view", "returns.manage",
    "products.view", "products.create", "products.edit", "products.import", "products.export",
    "media.view", "media.manage",
    "customers.view", "customers.edit", "customers.view_full_phone",
    "customers.export", "customers.import", "customers.merge",
    "inventory.view", "inventory.adjust", "inventory.purchase_order",
    "payments.view", "payments.verify_manual", "payments.remit",
    "shipments.view", "shipments.book", "shipments.cancel",
    "marketing.coupon", "marketing.campaign", "marketing.bulk_send", "loyalty.view", "loyalty.manage",
    "content.page",
    "reports.view", "reports.export", "reports.manage",
    "staff.view", "audit.view", "audit.manage",
    "settings.view",
    "automation.view", "automation.manage", "fraud.view", "fraud.manage",
    "pos.view", "pos.manage",
    "callcenter.export",
    // W8 (audit Low): Manager gets b2b.view only — see RFQs, aging
    // and credit state and escalate. b2b.manage (credit limits,
    // quotation pricing, recording due payments) stays Owner-level,
    // like vendors.*/resellers.* which Manager also does not hold.
    "b2b.view",
  ],
  "Order Processor": [
    // orders.export (wave C): the bulk CSV export in the order list
    // is now actually gated on this key; Order Processors run the
    // courier-entry export daily, so they hold it explicitly.
    "orders.view", "orders.create", "orders.update_status", "orders.print", "orders.export",
    "returns.view", "returns.manage",
    "products.view",
    "media.view",
    "customers.view",
    "payments.view",
    "shipments.view", "shipments.book",
    "pos.view", "pos.manage",
    "callcenter.export",
  ],
  Inventory: [
    "products.view",
    "media.view",
    "inventory.view", "inventory.adjust", "inventory.purchase_order",
    "orders.view",
  ],
  Support: [
    "orders.view",
    "customers.view",
    "media.view",
    "returns.view",
    "content.page",
  ],
  Accountant: [
    "orders.view", "orders.export",
    "returns.view",
    "payments.view", "payments.refund", "payments.remit",
    "shipments.view", "loyalty.view",
    // Wave C: reports.manage deliberately NOT granted — scheduled
    // report jobs (recipients + cadence + run-due email) are a
    // Manager function; the Accountant keeps view/export/accounting.
    "reports.view", "reports.export", "reports.accounting",
  ],
  "Content Editor": [
    "products.view", "products.create", "products.edit",
    "media.view", "media.manage",
    "content.page",
  ],
};

export function permissionsForRole(roleName: string): readonly PermissionKey[] {
  if (roleName === "Owner") {
    // Owner = the full catalogue EXCEPT the developer-only
    // permissions (see DEVELOPER_ONLY_PERMISSIONS). Deliberate: the
    // client's Owner can run the whole shop but cannot activate paid
    // add-on modules — only the Developer's account can.
    return PERMISSIONS.filter((key) => !isDeveloperOnlyPermission(key));
  }
  return DEFAULT_ROLE_PERMISSIONS[roleName] ?? [];
}

export function hasPermission(userPermissions: readonly string[], key: PermissionKey): boolean {
  return userPermissions.includes(key);
}

export class RbacError extends Error {
  readonly code = "FORBIDDEN";
  constructor(permission: string) {
    super(`Missing permission: ${permission}`);
    this.name = "RbacError";
  }
}

/** Throw RbacError if the user lacks the permission. Use in API routes / Server Actions. */
export function requirePermission(userPermissions: readonly string[], key: PermissionKey): void {
  if (!hasPermission(userPermissions, key)) throw new RbacError(key);
}

/* ------------------------------------------------------------------ */
/* Field-level permissions                                             */
/* ------------------------------------------------------------------ */

/** Full phone only with customers.view_full_phone; otherwise masked. */
export function phoneForViewer(phone: string | null, userPermissions: readonly string[]): string | null {
  if (phone === null) return null;
  return hasPermission(userPermissions, "customers.view_full_phone") ? phone : maskPhone(phone);
}

/** Cost price only with products.edit_cost_price; otherwise null (never 0, which would look like free). */
export function costPriceForViewer(
  costPoisha: number | null,
  userPermissions: readonly string[],
): number | null {
  if (costPoisha === null) return null;
  return hasPermission(userPermissions, "products.edit_cost_price") ? costPoisha : null;
}

/** Strip cost price from a product-like object for a viewer without permission. */
export function stripCostPrice<T extends { costPoisha?: number | null }>(
  product: T,
  userPermissions: readonly string[],
): T {
  if (hasPermission(userPermissions, "products.edit_cost_price")) return product;
  const { costPoisha: _removed, ...rest } = product;
  return rest as T;
}
