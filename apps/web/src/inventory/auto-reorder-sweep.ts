/**
 * Scheduled auto-reorder sweep (Wave D, 2026-12-06) — the worker-side
 * caller for the ADV-20 reorder engine (src/inventory/reorder.ts
 * runAutoReorder), which until now only the admin "এখন চালান" route
 * (POST /api/v1/admin/inventory/reorder/run) could trigger.
 *
 * This module is a thin SCHEDULING wrapper, not a second engine: when
 * the gates below pass it calls the very same runAutoReorder() the
 * manual route calls, so a scheduled run and a manual run can never
 * diverge (same rules, same DRAFT-only purchase orders, same dedupe
 * against open POs — re-runs are safe).
 *
 * GATES (both must hold; anything else is an honest no-op):
 *  - inventory.auto_reorder_enabled is exactly "true" — the feature
 *    is opt-in per install (Settings catalogue default "false"),
 *    mirroring the orders.auto_cancel.enabled pattern.
 *  - module.inventory_depth is ON — the same feature flag the manual
 *    route requires; the reorder surfaces belong to that module.
 *
 * The actor label passed to the engine lands only in the DRAFT PO
 * note text (the engine stores no actor FK); the audit row is written
 * with actorId null for the same reason (AuditLog.actorId is a User
 * FK and there is no system user to attribute a 3am run to).
 */
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { getSetting } from "@/lib/settings";
import { writeAudit } from "@/lib/audit";
import { isInventoryDepthEnabled } from "./batches";
import { runAutoReorder } from "./reorder";

export const AUTO_REORDER_ENABLED_KEY = "inventory.auto_reorder_enabled";

/** Actor label recorded in the created DRAFT POs' note text. */
export const AUTO_REORDER_SYSTEM_ACTOR = "system:auto-reorder-scheduler";

export interface ScheduledAutoReorderResult {
  ran: boolean;
  /** Why the sweep no-oped, when ran is false. */
  reason?: string;
  consideredCount: number;
  createdPoCount: number;
  createdLineCount: number;
  skippedCount: number;
}

const IDLE: ScheduledAutoReorderResult = {
  ran: false,
  consideredCount: 0,
  createdPoCount: 0,
  createdLineCount: 0,
  skippedCount: 0,
};

export async function processScheduledAutoReorder(): Promise<ScheduledAutoReorderResult> {
  // The worker process may not have hydrated the DB flag source yet
  // (the web process does it in instrumentation); best-effort here,
  // exactly like the manual route.
  await ensureDbFeatureFlags().catch(() => {});

  const enabled = await getSetting(AUTO_REORDER_ENABLED_KEY).catch(() => null);
  if (enabled !== "true") {
    return {
      ...IDLE,
      reason: `${AUTO_REORDER_ENABLED_KEY} is not "true" — scheduled auto-reorder is opt-in and stays OFF until a shop enables it`,
    };
  }
  if (!isInventoryDepthEnabled()) {
    return {
      ...IDLE,
      reason: "module.inventory_depth is OFF — the reorder engine belongs to the inventory-depth module",
    };
  }

  const result = await runAutoReorder(AUTO_REORDER_SYSTEM_ACTOR);
  const summary: ScheduledAutoReorderResult = {
    ran: true,
    consideredCount: result.consideredCount,
    createdPoCount: result.createdPos.length,
    createdLineCount: result.createdPos.reduce((s, p) => s + p.lines.length, 0),
    skippedCount: result.skipped.length,
  };

  // Same audit action as the manual route, marked scheduled, so the
  // admin audit trail shows unattended runs alongside staff ones.
  // Best-effort: an audit failure must not fail the sweep (the POs
  // are already created and dedupe makes a retry safe).
  await writeAudit({
    actorId: null,
    action: "inventory.reorder.run",
    entityType: "PurchaseOrder",
    afterJson: {
      scheduled: true,
      consideredCount: summary.consideredCount,
      createdPoIds: result.createdPos.map((p) => p.purchaseOrderId),
      createdLineCount: summary.createdLineCount,
      skipped: result.skipped.map((s) => ({ variantId: s.variantId, reason: s.reason })),
    },
  }).catch(() => null);

  return summary;
}
