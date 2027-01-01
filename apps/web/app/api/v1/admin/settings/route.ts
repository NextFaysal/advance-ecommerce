/**
 * Admin settings API — /api/v1/admin/settings
 *
 * GET  -> { data: { publicSettings, integrations }, meta }
 *   - requires settings.view
 *   - publicSettings: getPublicSettings() — non-secret, non-encrypted only.
 *     If the DB is not reachable yet, falls back to SETTING_DEFAULTS public
 *     values and says so in meta (defaults are not presented as DB values).
 *   - integrations: per-provider { provider, enabled, configured } ONLY.
 *     configured is a boolean — a credential value is NEVER returned.
 *   - integrationValues: NON-secret provider values only (enabled,
 *     client_id, store_id, ...), so settings forms can prefill plain
 *     fields. Secret-suffixed/encrypted rows are excluded in the lib
 *     helper — a credential value is NEVER returned here either.
 *   - integrationPresence: presence booleans (row exists + non-empty)
 *     for the payment-gateway credential keys the payments page's
 *     credential cards manage — so a write-only secret field can show
 *     "set / not set" without its value ever leaving the server.
 *   - GET stays settings.view, all-or-nothing (H-2 review): it never
 *     returns a secret VALUE — publicSettings and integrationValues
 *     exclude secret-classified/encrypted rows in the lib helpers, the
 *     meta.* merge below re-checks isSecretSettingKey, and presence is
 *     exposed only for the fixed GATEWAY_CREDENTIAL_KEYS list. The
 *     credential boundary that matters is the POST write path above.
 *
 * POST { key, value, reason } -> set one setting via src/lib/settings.setSetting
 *   - requires settings.edit, plus settings.integrations when the key is
 *     credential-classified (RBAC audit H-2 fix): the key's first segment
 *     is an integration category (payment/courier/sms/email/storage) OR
 *     isSecretSettingKey(key) is true. Classification, not prefix alone —
 *     secrets also live outside the five prefixes (general.redis.url,
 *     meta.app_secret, auth.google.client_secret, connectors.* tokens,
 *     seo.ga4.api_secret, ...), and those need the integrations bar too.
 *   - key must pass isKnownSettingKey; secret keys (isSecretSettingKey) are
 *     encrypted by setSetting (AES-256-GCM) and audited as "changed" only.
 *   - reason is REQUIRED: settings.update is a sensitive audited action.
 *   - general.show_developer_credit additionally requires the
 *     developer-only feature_flags.activate permission (403
 *     DEVELOPER_ONLY_SETTING otherwise) — Admin/Owner cannot hide
 *     the footer developer credit.
 *   - response returns { key, changed: true, valueEncrypted } — never value.
 *   - if Prisma/DB is not ready, returns 503 DB_NOT_READY and does NOT
 *     claim the setting was saved.
 *
 * This route does NOT change the settings.ts contract — it only wires it.
 */
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { validateSessionToken } from "@/lib/auth";
import { hasPermission, requirePermission, RbacError, type PermissionKey } from "@/lib/rbac";
import {
  COURIER_PROVIDERS,
  EMAIL_PROVIDERS,
  PAYMENT_PROVIDERS,
  SETTING_DEFAULTS,
  SMS_PROVIDERS,
  STORAGE_PROVIDERS,
  getIntegrationPlainValues,
  getIntegrationStatus,
  getPublicSettings,
  isKnownSettingKey,
  isSecretSettingKey,
  setSetting,
  type IntegrationStatus,
} from "@/lib/settings";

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
    return { error: err("DB_NOT_READY", "Session check needs a working database (Prisma generate + DB connection).", 503) };
  }
}

const INTEGRATION_CATEGORIES = ["payment", "courier", "sms", "email", "storage"] as const;

/** Credential keys whose PRESENCE (never value) the payments page's
 *  gateway credential cards display — exactly the fields the ADV-4
 *  resolvers read (src/integrations/bkash/resolver.ts BKASH_REQUIRED_FIELDS
 *  + src/payments/live-gateways.ts LIVE_PAYMENT_REQUIRED_FIELDS). */
const GATEWAY_CREDENTIAL_KEYS = [
  "payment.bkash.username",
  "payment.bkash.password",
  "payment.bkash.app_key",
  "payment.bkash.app_secret",
  "payment.nagad.merchant_id",
  "payment.nagad.account_number",
  "payment.nagad.merchant_private_key",
  "payment.nagad.nagad_public_key",
  "payment.sslcommerz.store_id",
  "payment.sslcommerz.store_password",
  // Wave H1: R2 secret presence for the integrations card indicator
  // (boolean only, values never returned).
  "storage.r2.access_key_id",
  "storage.r2.secret_access_key",
  "storage.r2.access_key",
  "storage.r2.secret_key",
] as const;

export async function GET() {
  const auth = await requireAdmin(["settings.view"]);
  if ("error" in auth) return auth.error;

  let publicSettings: Record<string, string> = {};
  let dbReady = true;
  try {
    publicSettings = await getPublicSettings();
  } catch {
    dbReady = false;
    for (const [key, def] of Object.entries(SETTING_DEFAULTS)) {
      if (def.isPublic) publicSettings[key] = def.value;
    }
  }

  const integrations: Record<string, IntegrationStatus[]> = {};
  const integrationValues: Record<string, string> = {};
  for (const category of INTEGRATION_CATEGORIES) {
    const providers =
      category === "payment"
        ? PAYMENT_PROVIDERS
        : category === "courier"
          ? COURIER_PROVIDERS
          : category === "sms"
            ? SMS_PROVIDERS
            : category === "email"
              ? EMAIL_PROVIDERS
              : STORAGE_PROVIDERS;
    try {
      integrations[category] = await getIntegrationStatus(category, providers);
      Object.assign(integrationValues, await getIntegrationPlainValues(category, providers));
    } catch {
      dbReady = false;
      integrations[category] = providers.map((provider) => ({ provider, enabled: false, configured: false }));
    }
  }

  const integrationPresence: Record<string, boolean> = {};
  for (const key of GATEWAY_CREDENTIAL_KEYS) integrationPresence[key] = false;
  try {
    const credRows = await prisma.setting.findMany({
      where: { key: { in: [...GATEWAY_CREDENTIAL_KEYS] } },
      select: { key: true, value: true },
    });
    for (const row of credRows) integrationPresence[row.key] = row.value !== "";
  } catch {
    dbReady = false;
  }

  try {
    const metaRows = await prisma.setting.findMany({ where: { key: { startsWith: "meta." } } });
    for (const row of metaRows) {
      if (!row.valueEncrypted && !isSecretSettingKey(row.key)) {
        integrationValues[row.key] = row.value;
      }
    }
  } catch {
    // non-blocking
  }

  return NextResponse.json({
    data: { publicSettings, integrations, integrationValues, integrationPresence },
    meta: { db: dbReady ? "CONNECTED" : "NOT_WIRED", note: dbReady ? undefined : "DB not reachable — public values below are built-in defaults, integration configured=false is a fallback, not a DB read." },
  });
}

const postSchema = z.object({
  key: z.string().min(3).max(120),
  value: z.string().max(4096),
  reason: z.string().min(1, "Reason is required for a settings change."),
  isPublic: z.boolean().optional(),
});

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return err("VALIDATION_ERROR", "Settings input invalid.", 400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const category = parsed.data.key.split(".")[0] ?? "";
  // H-2: the integrations bar follows credential classification, not
  // just the key prefix — a secret-classified key requires
  // settings.integrations wherever it lives (general.*, meta.*,
  // auth.*, connectors.*, seo.*, ...), not only under the five
  // integration categories.
  const needsIntegrations =
    (INTEGRATION_CATEGORIES as readonly string[]).includes(category) || isSecretSettingKey(parsed.data.key);
  const permissions: PermissionKey[] = needsIntegrations
    ? ["settings.edit", "settings.integrations"]
    : ["settings.edit"];
  const auth = await requireAdmin(permissions);
  if ("error" in auth) return auth.error;

  if (!isKnownSettingKey(parsed.data.key)) {
    return err("UNKNOWN_SETTING_KEY", `Unknown setting key: ${parsed.data.key}`, 400);
  }
  // Developer credit toggle is Developer-only (owner 2027-01-01):
  // Admin/Owner must not hide the footer credit, not even via a
  // direct API call. Developer identified by the developer-only
  // feature_flags.activate permission (Developer role only — never
  // the client's Owner; see DEVELOPER_ONLY_PERMISSIONS in rbac.ts).
  if (
    parsed.data.key === "general.show_developer_credit" &&
    !hasPermission(auth.session.user.permissions, "feature_flags.activate")
  ) {
    return err(
      "DEVELOPER_ONLY_SETTING",
      "The developer credit setting can only be changed by the platform Developer account (feature_flags.activate permission required).",
      403,
    );
  }
  // Doc 30: the store default language only ever holds a real locale —
  // anything else would silently fall back at render time and confuse
  // the owner about which language the store is actually running in.
  if (parsed.data.key === "general.locale" && parsed.data.value !== "bn" && parsed.data.value !== "en") {
    return err("VALIDATION_ERROR", "general.locale must be \"bn\" or \"en\".", 400);
  }
  try {
    await setSetting({
      key: parsed.data.key,
      value: parsed.data.value,
      actorId: auth.session.user.id,
      reason: parsed.data.reason,
      isPublic: parsed.data.isPublic,
    });
  } catch (e) {
    // Covers missing SETTINGS_ENCRYPTION_KEY for secrets and DB-not-ready.
    // Never echo the value, and never claim the setting was saved.
    return err("SETTINGS_SAVE_FAILED", e instanceof Error ? e.message : "Settings save failed.", 503);
  }
  // Wave I1: a public-facing edit (identity/branding/menu/SEO/
  // shipping…) must reach the frontend on the NEXT request, not
  // after ISR + memo + CDN windows stack up. Same layout flush
  // the theme routes use. Scoped: secret/integration saves never
  // flush (they change no rendered page); public defaults, an
  // explicitly-public save, and the storefront-content prefixes
  // do. cms.* documents (menus/hero) are not in SETTING_DEFAULTS,
  // hence the prefix list.
  const key = parsed.data.key;
  const publicFacing =
    !isSecretSettingKey(key) &&
    (parsed.data.isPublic === true ||
      SETTING_DEFAULTS[key]?.isPublic === true ||
      /^(general|branding|social|seo|cms)\./.test(key));
  if (publicFacing) revalidatePath("/", "layout");
  return NextResponse.json({
    data: { key: parsed.data.key, changed: true, valueEncrypted: isSecretSettingKey(parsed.data.key) },
    meta: { saved: true },
  });
}
