/**
 * EMI configuration admin — /api/v1/admin/payments/emi (Real EMI W1).
 *
 * GET -> the full `payments.emi.config` doc (seed defaults when no
 *        doc is saved yet), settings.view.
 * PUT -> replace the whole doc { config, reason }, settings.edit.
 *        Total validation (validateEmiConfig): any problem rejects
 *        the WHOLE write with every problem listed. Reason required;
 *        audited settings.update with before/after (nothing here is
 *        secret — banks/rates are storefront-published terms).
 *
 * Both verbs require the `module.emi` flag: while the add-on is OFF
 * the API answers 403 FEATURE_LOCKED and the settings page renders
 * its lock panel (the marketing-mechanics pattern). Activation is
 * developer-only on the Feature Flags page; this route never flips
 * the flag.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { writeAudit } from "@/lib/audit";
import { validateEmiConfig } from "@/payments/emi/engine";
import {
  EMI_CONFIG_SETTING_KEY,
  EMI_FLAG,
  emiModuleEnabled,
  loadEmiConfigV2,
  saveEmiConfigV2,
} from "@/payments/emi/config";

export const dynamic = "force-dynamic";

function err(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

async function requireAdmin(permission: PermissionKey) {
  const token = cookies().get("admin_session")?.value;
  if (!token) return { error: err("UNAUTHENTICATED", "Admin login required.", 401) };
  try {
    const session = await validateSessionToken(token);
    if (!session) return { error: err("UNAUTHENTICATED", "Session expired or revoked.", 401) };
    requirePermission(session.user.permissions, permission);
    return { session };
  } catch (e) {
    if (e instanceof RbacError) return { error: err("FORBIDDEN", e.message, 403) };
    return {
      error: err("DB_NOT_READY", "Session check needs a working database.", 503),
    };
  }
}

async function guard(permission: PermissionKey) {
  await ensureDbFeatureFlags().catch(() => {});
  const auth = await requireAdmin(permission);
  if (auth.error) return auth;
  if (!emiModuleEnabled()) {
    return {
      error: err(
        "FEATURE_LOCKED",
        `EMI is locked: the ${EMI_FLAG} add-on is off. A developer account activates it on the Feature Flags page.`,
        403,
      ),
    };
  }
  return auth;
}

export async function GET() {
  const auth = await guard("settings.view");
  if (auth.error) return auth.error;
  const config = await loadEmiConfigV2();
  return NextResponse.json({
    data: { config },
    meta: { persistence: "database", settingKey: EMI_CONFIG_SETTING_KEY, flag: EMI_FLAG },
  });
}

const putSchema = z.object({
  config: z.unknown(),
  reason: z.string().trim().min(1, "Reason is required for an EMI terms change."),
});

export async function PUT(req: Request) {
  const auth = await guard("settings.edit");
  if (auth.error) return auth.error;

  const body = await req.json().catch(() => null);
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) {
    return err(
      "VALIDATION_ERROR",
      "EMI config input invalid — nothing was saved.",
      400,
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    );
  }
  const validation = validateEmiConfig(parsed.data.config);
  if (!validation.ok) {
    return err(
      "VALIDATION_ERROR",
      "EMI config invalid — nothing was saved.",
      400,
      validation.problems,
    );
  }

  const previous = await loadEmiConfigV2().catch(() => null);
  let saved;
  try {
    saved = await saveEmiConfigV2(validation.config, auth.session.user.id);
  } catch {
    return err("SETTINGS_SAVE_FAILED", "EMI config could not be saved — database unavailable.", 503);
  }
  await writeAudit({
    actorId: auth.session.user.id,
    action: "settings.update",
    entityType: "Setting",
    entityId: EMI_CONFIG_SETTING_KEY,
    beforeJson: previous ? { config: previous as unknown as Record<string, unknown> } : null,
    afterJson: { config: saved as unknown as Record<string, unknown> },
    reason: parsed.data.reason,
  });
  return NextResponse.json({
    data: { config: saved },
    meta: { saved: true, persistence: "database", settingKey: EMI_CONFIG_SETTING_KEY },
  });
}
