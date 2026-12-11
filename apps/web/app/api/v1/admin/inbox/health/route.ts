/**
 * Admin inbox channel health — GET /api/v1/admin/inbox/health (W7).
 *
 * Staff-visible per-channel status for the inbox surface: is each
 * Meta channel configured, and did Meta accept its credential on the
 * last check? Reuses channel-health.ts testMetaChannel() through
 * delivery.ts getChannelHealth(), cached 5 minutes in-process
 * (concurrent callers share one check; no refresh parameter, so this
 * endpoint cannot be used to hammer the Graph API).
 *
 * Guard decision: customers.view — the same bar as reading the inbox
 * itself (app/api/v1/admin/inbox/route.ts). This is deliberately
 * LOWER than the integrations meta-test route
 * (settings.edit + settings.integrations): that endpoint is the
 * credential-management surface, this one only reports status to the
 * staff already answering customers, so they can see "WhatsApp token
 * rejected" instead of silently failing replies. Nothing secret
 * crosses: booleans, missing field NAMES, and channel-health's
 * scrubbed bilingual detail only — never a token, never identity ids.
 *
 * Flag decision: module.f_commerce is reported (flagOn) but does NOT
 * gate the check — setup validation must work before a Developer
 * activates the add-on (same reasoning as meta-test, W1 slice B).
 *
 * Response: { data: { channels: [{ channel, configured, ok, detail:
 * { bn, en }, checkedAt }], flagOn }, meta: {...} }. A failed channel
 * check is still HTTP 200 with ok:false (the check RAN); only auth /
 * infrastructure failures are HTTP errors.
 */
import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { getChannelHealth } from "@/inbox/delivery";
import { demoInboxFlags, isInboxEnabled } from "@/inbox/flags";

export const dynamic = "force-dynamic";

export async function GET() {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("customers.view");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });

  try {
    const channels = await getChannelHealth();
    return NextResponse.json({
      data: { channels, flagOn: isInboxEnabled(demoInboxFlags) },
      meta: { module: "module.f_commerce", cacheTtlSeconds: 300 },
    });
  } catch {
    // Settings/DB unreachable: honest 503, never a fake all-ok.
    return NextResponse.json(
      {
        error: {
          code: "HEALTH_CHECK_FAILED",
          message: "Channel health could not be checked (settings store unavailable).",
        },
      },
      { status: 503 },
    );
  }
}
