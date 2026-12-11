/**
 * Admin Meta channel test — POST /api/v1/admin/integrations/meta-test
 *
 * Body: { channel: "core" | "messenger" | "instagram" | "whatsapp" }
 * Returns: { data: MetaChannelHealthResult } — see
 * src/inbox/channel-health.ts for the contract. A failed check is
 * still HTTP 200 with data.ok=false (the test RAN; Meta said no) —
 * only auth/validation failures are HTTP errors.
 *
 * Replaces the old fake integrations "Test" button (setTimeout +
 * always ok:true, inbox audit 2026-12-11 Critical #1). The check
 * reads the SAVED encrypted meta.* settings server-side and calls
 * the real Graph API; a token value never leaves the server.
 *
 * Guard: settings.edit + settings.integrations — the same bar as
 * saving a credential-classified setting (settings route, RBAC H-2),
 * because this endpoint exercises stored credentials.
 *
 * Flag decision (W1 slice B): module.f_commerce is deliberately NOT
 * required. Setup and validation must work BEFORE a Developer
 * activates the paid add-on — otherwise a merchant could never prove
 * the credentials work ahead of activation. The integrations
 * permission is the gate; activation still controls the inbox itself.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import { testMetaChannel } from "@/inbox/channel-health";

function err(code: string, message: string, status: number, details?: unknown) {
  return NextResponse.json({ error: { code, message, details } }, { status });
}

/** Same guard shape as app/api/v1/admin/settings/route.ts. */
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
    return { error: err("DB_NOT_READY", "Session check needs a working database (Prisma generate + DB connection).", 503) };
  }
}

const bodySchema = z.object({
  channel: z.enum(["core", "messenger", "instagram", "whatsapp"]),
});

export async function POST(req: Request) {
  const auth = await requireAdmin(["settings.edit", "settings.integrations"]);
  if ("error" in auth) return auth.error;

  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return err(
      "VALIDATION_ERROR",
      'Body must be { channel: "core" | "messenger" | "instagram" | "whatsapp" }.',
      400,
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    );
  }

  const result = await testMetaChannel(parsed.data.channel);
  return NextResponse.json({ data: result });
}
