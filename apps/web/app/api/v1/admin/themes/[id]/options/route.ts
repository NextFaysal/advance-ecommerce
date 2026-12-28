/**
 * Admin Theme options API — /api/v1/admin/themes/[id]/options
 *
 * GET → { data: { packageId, schema, values, stored } } — settings.view
 *       `values` are the EFFECTIVE options (schema defaults overlaid
 *       with the instance's stored values, validated at read);
 *       `stored` is the raw persisted doc ({} when never saved).
 * PUT → body { values, reason } — settings.edit, reason MANDATORY.
 *       Values are validated against the instance's package schema
 *       (unknown keys dropped; invalid known keys → 400, nothing is
 *       persisted). Audited as themes.options.update with the stored
 *       values before/after.
 */
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { writeAudit } from "@/lib/audit";
import { getThemeById, touchTheme } from "@/lib/theme-repository";
import {
  getThemePackageOrDefault,
  overlayThemeOptions,
} from "@/themes/registry";
import {
  getThemeOptions,
  setThemeOptions,
  validateThemeOptions,
} from "@/themes/options";

function err(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

async function requireAdmin(permissions: PermissionKey[]) {
  const token = cookies().get("admin_session")?.value;
  if (!token) return { error: err("UNAUTHENTICATED", "Admin login required.", 401) };
  try {
    const session = await validateSessionToken(token);
    if (!session) return { error: err("UNAUTHENTICATED", "Session expired or revoked.", 401) };
    for (const permission of permissions) requirePermission(session.user.permissions, permission);
    return { session };
  } catch (e) {
    if (e instanceof RbacError) return { error: err("FORBIDDEN", e.message, 403) };
    return { error: err("DB_NOT_READY", "Database not ready.", 503) };
  }
}

interface RouteParams {
  params: { id: string };
}

export async function GET(_req: Request, { params }: RouteParams) {
  const auth = await requireAdmin(["settings.view"]);
  if ("error" in auth) return auth.error;

  const { id } = params;
  if (!id) return err("MISSING_ID", "Theme id is required.", 400);

  const instance = await getThemeById(id);
  if (!instance) return err("NOT_FOUND", `Theme ${id} not found`, 404);

  const pkg = getThemePackageOrDefault(instance.packageId);
  const stored = await getThemeOptions(id);
  return NextResponse.json({
    data: {
      packageId: pkg.id,
      schema: pkg.optionsSchema,
      values: overlayThemeOptions(pkg, stored),
      stored,
    },
  });
}

export async function PUT(req: Request, { params }: RouteParams) {
  const auth = await requireAdmin(["settings.edit"]);
  if ("error" in auth) return auth.error;

  const { id } = params;
  if (!id) return err("MISSING_ID", "Theme id is required.", 400);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return err("INVALID_JSON", "Request body is not valid JSON.", 400);
  }
  const payload =
    typeof body === "object" && body !== null
      ? (body as { values?: unknown; reason?: unknown })
      : {};

  if (typeof payload.reason !== "string" || payload.reason.trim() === "") {
    return err("VALIDATION_ERROR", "A reason is required for this action.", 400);
  }
  if (
    payload.values === null ||
    typeof payload.values !== "object" ||
    Array.isArray(payload.values)
  ) {
    return err("VALIDATION_ERROR", "values must be a JSON object.", 400);
  }

  const instance = await getThemeById(id);
  if (!instance) return err("NOT_FOUND", `Theme ${id} not found`, 404);

  const pkg = getThemePackageOrDefault(instance.packageId);
  const validation = validateThemeOptions(pkg, payload.values);
  if (!validation.ok) {
    return err(
      "VALIDATION_ERROR",
      "Some option values are invalid; nothing was saved.",
      400,
      validation.errors,
    );
  }

  try {
    const before = await getThemeOptions(id);
    await setThemeOptions(id, validation.values);
    // Wave I3: options live outside the catalog doc — bump the
    // instance's updatedAt so client CSS cache identity moves too.
    await touchTheme(id).catch(() => {});
    await writeAudit({
      actorId: auth.session.user.id,
      action: "themes.options.update",
      entityType: "AppTheme",
      entityId: id,
      beforeJson: { ...before },
      afterJson: { ...validation.values },
      reason: payload.reason.trim(),
    });
    // Options shape the server-rendered shell/sections — refresh
    // ISR pages now instead of at their next window (best-effort).
    try {
      revalidatePath("/", "layout");
    } catch {
      // Ignore — ISR windows remain the backstop.
    }
    return NextResponse.json({
      data: {
        packageId: pkg.id,
        schema: pkg.optionsSchema,
        values: overlayThemeOptions(pkg, validation.values),
        stored: validation.values,
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to save theme options.";
    return err("THEME_OPTIONS_SAVE_FAILED", message, 500);
  }
}
