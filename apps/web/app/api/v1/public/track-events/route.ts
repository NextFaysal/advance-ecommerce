/**
 * POST /api/v1/public/track-events — server-side tracking intake. Agent 24.
 *
 * Flow: Zod validate -> consent gate -> build event (shared eventId dedup
 * with the browser pixel) -> dedup check -> channel dispatch:
 *   - Meta CAPI (dispatches real HTTPS requests to graph.facebook.com for
 *     configured Meta Primary & Backup tokens, or sandbox fallback if
 *     unconfigured),
 *   - GA4 Measurement Protocol + TikTok Events API (real HTTPS sends when
 *     configured in Admin > Settings > Tracking; "skipped" when not).
 * All channel sends are failure-isolated: a failed/skipped channel is
 * recorded in the response and never fails the intake.
 *
 * Plain phone/email are accepted only as builder input and are
 * hashed inside the payload builder — they are never logged, stored, or
 * echoed in the response.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { buildTrackingEvent, demoDedupStore } from "@/tracking/events";
import { trackingEventInputSchema } from "@/tracking/events-server";
import { buildMetaCapiPayload, dispatchMetaCapi } from "@/tracking/capi";
import { dispatchGa4Event, dispatchTikTokEvent } from "@/tracking/channels";
import { evaluateTrackingConsent, CONSENT_STATES, type TrackingConsentState } from "@/tracking/consent";
import { utmParamsSchema } from "@/tracking/attribution-server";
import { resolveMetaCapi } from "@/tracking/resolve";
import type { TrackingUserInput } from "@/tracking/types";

const bodySchema = trackingEventInputSchema.extend({
  consent: z.enum(CONSENT_STATES as unknown as [TrackingConsentState, ...TrackingConsentState[]]).default("unknown"),
  user: z
    .object({
      phone: z.string().max(20).optional(),
      email: z.string().max(200).optional(),
      externalId: z.string().max(128).optional(),
      fbp: z.string().max(200).optional(),
      fbc: z.string().max(500).optional(),
    })
    .optional(),
  utm: utmParamsSchema.optional(),
  /** Browser GA4 client id (from the `_ga` cookie), passed by the pixel
   *  client so server GA4 events join the same GA4 client. Optional —
   *  server-only events fall back to the shared eventId. */
  gaClientId: z.string().max(64).optional(),
  /** TikTok click id from the landing URL, passed by the pixel client. */
  ttclid: z.string().max(256).optional(),
});

export async function POST(req: Request) {
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "সঠিক ট্র্যাকিং ইভেন্ট ডেটা দিন।", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const body = parsed.data;

  const decision = evaluateTrackingConsent(body.consent, { strictlyNecessary: body.strictlyNecessary });
  const event = buildTrackingEvent({
    eventName: body.eventName,
    eventId: body.eventId,
    orderId: body.orderId ?? null,
    valuePoisha: body.valuePoisha ?? null,
    items: body.items,
    eventSourceUrl: body.eventSourceUrl ?? null,
    occurredAt: body.occurredAt,
    strictlyNecessary: body.strictlyNecessary ?? false,
  });

  if (!decision.allowed) {
    return NextResponse.json({
      data: { eventId: event.dedup.eventId, accepted: false, dropped: decision.reason },
      meta: { sender: "none", consentMode: decision.mode },
    });
  }

  const dedup = demoDedupStore.check(event.dedup.eventId);
  if (!dedup.accepted) {
    return NextResponse.json({
      data: { eventId: event.dedup.eventId, accepted: false, duplicate: true },
      meta: { sender: "none", consentMode: decision.mode, note: "Same eventId already recorded — pixel/CAPI dedup." },
    });
  }

  // Wave 38 (ADV-8 follow-through): persist the event for the
  // analytics funnel — ids + event name + order ref + timestamp ONLY,
  // no PII. Awaited but failure-isolated: a store error (or a replay
  // racing the in-memory dedup) never fails the intake; the unique
  // eventId is the durable backstop.
  try {
    const { prisma } = await import("@advance-ecommerce/db");
    await prisma.trackingEvent.create({
      data: {
        eventId: event.dedup.eventId,
        eventName: event.eventName,
        orderId: event.dedup.orderId,
        occurredAt: new Date(event.dedup.occurredAt),
      },
    });
  } catch {
    // duplicate (P2002) or store unavailable — intake proceeds.
  }

  // IP/UA come from the request (server-observed), never from the body.
  const user: TrackingUserInput | undefined =
    decision.mode === "full" && body.user
      ? {
          ...body.user,
          clientIpAddress: (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || null,
          clientUserAgent: req.headers.get("user-agent"),
        }
      : undefined;

  // Test event code resolves DB-first (seo.meta.test_event_code) with the
  // META_TEST_EVENT_CODE env var as fallback — see @/tracking/resolve.
  const { testEventCode } = await resolveMetaCapi();

  const payload = buildMetaCapiPayload(event, user, {
    includeUserData: decision.mode === "full",
    testEventCode,
  });

  // Dispatches to real Meta Graph API when a pixel + token resolve (Admin
  // Settings DB first, env fallback), or sandbox fallback when unconfigured.
  // GA4 + TikTok go through the exact same consent gate + dedup above and
  // dispatch alongside CAPI; each returns "skipped" when its channel is
  // unconfigured and records HTTP failures instead of throwing, so no
  // channel can fail the intake.
  const [capiResults, ga4Result, tiktokResult] = await Promise.all([
    dispatchMetaCapi(payload),
    dispatchGa4Event(event, { clientId: body.gaClientId ?? null }),
    dispatchTikTokEvent(event, user, {
      includeUserData: decision.mode === "full",
      ttclid: body.ttclid ?? null,
    }),
  ]);

  const hasSent = capiResults.some((r) => r.status === "sent");
  const anyLive = hasSent || ga4Result.status === "sent" || tiktokResult.status === "sent";

  return NextResponse.json({
    data: {
      eventId: event.dedup.eventId,
      accepted: true,
      duplicate: false,
      consentMode: decision.mode,
      capiDispatches: capiResults,
      ga4Dispatch: ga4Result,
      tiktokDispatch: tiktokResult,
    },
    meta: {
      source: "SERVER_SIDE_INTAKE",
      sender: hasSent ? "live_meta_capi" : "sandbox_simulated",
      channels: {
        meta: hasSent ? "sent" : "sandbox_simulated",
        ga4: ga4Result.status,
        tiktok: tiktokResult.status,
      },
      note: anyLive
        ? "Delivered over HTTPS to every configured channel (see data.*Dispatch). Unconfigured channels report status \"skipped\" — nothing is simulated for GA4/TikTok."
        : "Simulated/skipped. Configure channel credentials in Admin > Settings > Tracking (Meta pixel + access token, GA4 measurement id + API secret, TikTok pixel + access token) or the matching env vars to dispatch live.",
    },
  });
}

export function GET() {
  return NextResponse.json({ error: { code: "METHOD_NOT_ALLOWED", message: "POST only." } }, { status: 405 });
}
