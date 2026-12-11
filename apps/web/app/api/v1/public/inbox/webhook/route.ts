/**
 * RETIRED legacy webhook — /api/v1/public/inbox/webhook (W1, inbox
 * audit 2026-12-11).
 *
 * This was a duplicate Meta receiver beside the canonical ADV-6
 * endpoint. Its GET handshake accepted a hardcoded fallback verify
 * token and its parser dropped media/names, so a Meta app pointed
 * here was both a security hole and a silent data-loss path. Both
 * verbs now answer 410 Gone and NOTHING is verified, parsed, or
 * ingested here — no token (hardcoded or otherwise) is accepted.
 *
 * Canonical receiver: /api/v1/public/meta/webhook
 * (src/inbox/meta-channels.ts; credentials from encrypted Admin
 * Settings meta.*). Point the Meta app's webhook subscription there.
 */
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

function retired(): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "RETIRED",
        message:
          "এই webhook ঠিকানাটি বন্ধ হয়ে গেছে — Meta অ্যাপে /api/v1/public/meta/webhook ব্যবহার করুন। / This webhook endpoint is retired — point the Meta app at /api/v1/public/meta/webhook instead.",
      },
    },
    { status: 410 },
  );
}

export async function GET() {
  return retired();
}

export async function POST() {
  return retired();
}
