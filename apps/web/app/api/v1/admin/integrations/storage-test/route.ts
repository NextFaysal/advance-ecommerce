/**
 * Admin storage (R2/S3) connection test — POST
 * /api/v1/admin/integrations/storage-test (wave H1).
 *
 * The upload path is browser -> bucket directly (presigned PUT), so a
 * server-only check can never prove the thing that actually breaks
 * for merchants: bucket CORS. This endpoint therefore does the
 * server half — resolve the SAVED config with its failure reason
 * (not configured vs secret-decrypt-failed vs invalid endpoint),
 * then mint presigned PUT/GET/DELETE URLs for one tiny test object —
 * and the browser performs the PUT/GET/public-URL steps itself,
 * reporting each step. Credentials never leave the server; the
 * client receives only presigned URLs + non-secret config facts.
 *
 * A failed config check is still HTTP 200 with data.ok=false (the
 * test RAN; storage said no) — only auth failures are HTTP errors.
 * Guard: settings.edit + settings.integrations, same as meta-test,
 * because this exercises stored credentials.
 */
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { validateSessionToken } from "@/lib/auth";
import { requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import {
  presignDeleteObject,
  presignGetObject,
  presignPutObject,
  resolveStorageConfigDetailed,
  storageConfigFailureMessage,
} from "@/catalog/media-server";

function err(code: string, message: string, status: number) {
  return NextResponse.json({ error: { code, message } }, { status });
}

/** Same guard shape as the meta-test route. */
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
    return { error: err("DB_NOT_READY", "Session check needs a working database.", 503) };
  }
}

const TEST_BODY = "advance-ecommerce storage connection test\n";
const TEST_CONTENT_TYPE = "text/plain";

export async function POST() {
  const auth = await requireAdmin(["settings.edit", "settings.integrations"]);
  if ("error" in auth) return auth.error;

  const checkedAt = new Date().toISOString();
  const resolution = await resolveStorageConfigDetailed();
  if (resolution.config === null) {
    return NextResponse.json({
      data: {
        ok: false,
        checkedAt,
        provider: resolution.provider,
        reason: resolution.reason,
        missing: resolution.missing,
        warnings: resolution.warnings,
        detail: storageConfigFailureMessage(resolution),
      },
    });
  }

  const config = resolution.config;
  const key = `media/.storage-test/${randomBytes(6).toString("hex")}.txt`;
  const sizeBytes = Buffer.byteLength(TEST_BODY, "utf8");
  let endpointHost = "";
  try {
    endpointHost = new URL(config.endpoint).host;
  } catch {
    endpointHost = "";
  }

  return NextResponse.json({
    data: {
      ok: true,
      checkedAt,
      provider: config.provider,
      reason: resolution.reason,
      missing: [],
      warnings: resolution.warnings,
      bucket: config.bucket,
      endpointHost,
      publicBaseUrl: config.publicBaseUrl,
      publicUrlIsFallback: resolution.publicUrlIsFallback,
      testObject: {
        key,
        putUrl: presignPutObject({
          config,
          key,
          contentType: TEST_CONTENT_TYPE,
          sizeBytes,
          expiresInSeconds: 300,
        }),
        getUrl: presignGetObject({ config, key, expiresInSeconds: 300 }),
        deleteUrl: presignDeleteObject({ config, key, expiresInSeconds: 300 }),
        publicUrl: `${config.publicBaseUrl}/${key}`,
        contentType: TEST_CONTENT_TYPE,
        body: TEST_BODY,
      },
    },
  });
}
