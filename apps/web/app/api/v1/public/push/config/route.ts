/**
 * GET /api/v1/public/push/config — the VAPID public key the browser
 * needs to create a push subscription, and whether push sending is
 * configured at all. The public key is not a secret (it ships to every
 * subscribing browser); the private key never leaves the server.
 * Keys resolve Settings-first / env-fallback (resolveVapidConfig in
 * src/platform/push-server.ts — notification.web_push.* in Admin
 * Settings, WEB_PUSH_VAPID_* in env). When push is NOT_CONFIGURED the
 * client UI says so honestly instead of offering a subscribe button
 * that could never receive anything.
 */
import { NextResponse } from "next/server";
import { resolveVapidConfig } from "@/platform/push-server";
import { catalogCacheHeaders } from "@/lib/http-cache";

export async function GET() {
  const config = await resolveVapidConfig();
  return NextResponse.json(
    {
      data: {
        configured: config !== null,
        publicKey: config?.publicKey ?? null,
      },
      meta: { source: "settings:notification.web_push.*|env:WEB_PUSH_VAPID_*" },
    },
    // Identical for every visitor and changes only when an admin
    // saves new keys or a redeploy changes env (perf wave 2B:
    // s-maxage=300 + SWR 600 — a Settings key change can take up to
    // the SWR window to reach a cached client, never longer).
    { headers: catalogCacheHeaders(300, 600) },
  );
}
