// GA4 Measurement Protocol + TikTok Events API payload shapes — Agent 24.
// The builders are pure; the SENDER SEAM at the bottom of this file (Wave
// 2D, doc 36 item A7) POSTs them for real — GA4 to
// www.google-analytics.com/mp/collect and TikTok to
// business-api.tiktok.com/open_api/v1.3/event/track/ — with the
// measurement id / pixel code + secret/token resolved DB-first from
// encrypted Admin Settings (src/tracking/resolve.ts), env as fallback.
// The public track-events route dispatches through the same consent gate
// + dedup as Meta CAPI. Unconfigured channel = "skipped" (never faked);
// HTTP failures are recorded in the send result, never thrown.
import { poishaToMajorValue } from "./capi";
import { hashEmailForCapi, hashPhoneForCapi } from "./hashing";
import { resolveGa4, resolveTikTok } from "./resolve";
import type { BuiltTrackingEvent, TrackingUserInput } from "./types";

/* ------------------------------------------------------------------ */
/* GA4 Measurement Protocol (POST /mp/collect shape)                   */
/* ------------------------------------------------------------------ */

export interface Ga4Item {
  item_id: string;
  item_variant?: string;
  quantity: number;
  price: number;
}

export interface Ga4Event {
  name: string;
  params: {
    currency?: "BDT";
    value?: number;
    transaction_id?: string;
    items?: Ga4Item[];
    page_location?: string;
  };
}

export interface Ga4Payload {
  client_id: string;
  user_id?: string;
  events: Ga4Event[];
}

/** GA4 event names differ from Meta's for the same standard events. */
export const GA4_EVENT_NAME: Record<string, string> = {
  PageView: "page_view",
  ViewContent: "view_item",
  AddToCart: "add_to_cart",
  InitiateCheckout: "begin_checkout",
  Purchase: "purchase",
  Lead: "generate_lead",
  CompleteRegistration: "sign_up",
};

export function buildGa4Payload(event: BuiltTrackingEvent, clientId: string): Ga4Payload {
  const params: Ga4Event["params"] = {};
  if (event.dedup.valuePoisha !== null) {
    params.value = poishaToMajorValue(event.dedup.valuePoisha);
    params.currency = "BDT";
  }
  if (event.dedup.orderId) params.transaction_id = event.dedup.orderId;
  if (event.items.length > 0) {
    params.items = event.items.map((i) => ({
      item_id: i.productId,
      ...(i.variantId ? { item_variant: i.variantId } : {}),
      quantity: i.quantity,
      price: poishaToMajorValue(i.itemPricePoisha),
    }));
  }
  if (event.eventSourceUrl) params.page_location = event.eventSourceUrl;
  return {
    client_id: clientId,
    events: [{ name: GA4_EVENT_NAME[event.eventName] ?? "event", params }],
  };
}

/* ------------------------------------------------------------------ */
/* TikTok Events API (POST /open_api/v1.3/event/track/ shape)          */
/* ------------------------------------------------------------------ */

export interface TikTokUser {
  phone_number?: string;
  email?: string;
  ttclid?: string;
  ip?: string;
  user_agent?: string;
}

export interface TikTokContent {
  content_id: string;
  content_type: "product";
  content_name?: string;
  quantity: number;
  price: number;
}

export interface TikTokEvent {
  event: string;
  event_time: string;
  event_id: string;
  user: TikTokUser;
  page?: { url: string };
  properties?: {
    value?: number;
    currency?: "BDT";
    contents?: TikTokContent[];
    order_id?: string;
  };
}

export interface TikTokPayload {
  event_source: "web";
  /** Pixel code — public id, comes from Admin Settings, never hardcoded. */
  event_source_id: string;
  data: TikTokEvent[];
  test_event_code?: string;
}

export interface TikTokExtras {
  pixelCode: string;
  ttclid?: string | null;
  includeUserData: boolean;
  testEventCode?: string | null;
}

export function buildTikTokPayload(
  event: BuiltTrackingEvent,
  user: TrackingUserInput | undefined,
  extras: TikTokExtras,
): TikTokPayload {
  const tiktokUser: TikTokUser = {};
  if (user && extras.includeUserData) {
    if (user.phone) {
      const ph = hashPhoneForCapi(user.phone);
      if (ph) tiktokUser.phone_number = ph;
    }
    if (user.email) {
      const em = hashEmailForCapi(user.email);
      if (em) tiktokUser.email = em;
    }
    if (user.clientIpAddress) tiktokUser.ip = user.clientIpAddress;
    if (user.clientUserAgent) tiktokUser.user_agent = user.clientUserAgent;
  }
  if (extras.ttclid) tiktokUser.ttclid = extras.ttclid;

  const properties: NonNullable<TikTokEvent["properties"]> = {};
  if (event.dedup.valuePoisha !== null) {
    properties.value = poishaToMajorValue(event.dedup.valuePoisha);
    properties.currency = "BDT";
  }
  if (event.items.length > 0) {
    properties.contents = event.items.map((i) => ({
      content_id: i.productId,
      content_type: "product" as const,
      quantity: i.quantity,
      price: poishaToMajorValue(i.itemPricePoisha),
    }));
  }
  if (event.dedup.orderId) properties.order_id = event.dedup.orderId;

  return {
    event_source: "web",
    event_source_id: extras.pixelCode,
    data: [
      {
        event: event.eventName,
        event_time: event.dedup.occurredAt,
        event_id: event.dedup.eventId,
        user: tiktokUser,
        ...(event.eventSourceUrl ? { page: { url: event.eventSourceUrl } } : {}),
        ...(Object.keys(properties).length > 0 ? { properties } : {}),
      },
    ],
    ...(extras.testEventCode ? { test_event_code: extras.testEventCode } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Sender seam: real HTTP for GA4 + TikTok (Wave 2D, doc 36 A7)        */
/*                                                                     */
/* Mirrors the Meta CAPI seam in capi.ts: a send NEVER throws — every  */
/* outcome is a result record. "skipped" means the channel is not      */
/* configured (id and/or secret missing from Settings + env); nothing  */
/* is simulated for these channels. Secrets/tokens travel only in the  */
/* request (query/header) and are never copied into a result detail.   */
/* ------------------------------------------------------------------ */

export interface Ga4Target {
  measurementId: string;
  /** SECRET — Measurement Protocol api_secret. */
  apiSecret: string;
}

export interface Ga4SendResult {
  eventId: string;
  channel: "ga4";
  measurementId?: string;
  status: "sent" | "skipped" | "failed";
  detail: string;
}

export interface TikTokTarget {
  pixelId: string;
  /** SECRET — Events API access token. */
  accessToken: string;
}

export interface TikTokSendResult {
  eventId: string;
  channel: "tiktok";
  pixelId?: string;
  status: "sent" | "skipped" | "failed";
  detail: string;
  requestId?: string;
}

/**
 * POSTs a built GA4 payload to the Measurement Protocol endpoint.
 * Endpoint: POST https://www.google-analytics.com/mp/collect
 *   ?measurement_id=<id>&api_secret=<secret>
 * GA4 answers 204 (no body) for accepted posts, including most invalid
 * events — so "sent" here means "accepted by the endpoint", the same
 * honesty level as the raw protocol allows.
 */
export async function sendGa4Http(
  payload: Ga4Payload,
  target: Ga4Target,
  fetchFn: typeof fetch = globalThis.fetch,
  /** The shared dedup eventId (GA4 payloads carry no event_id of their own). */
  eventId: string = payload.events[0]?.name ?? "unknown",
): Promise<Ga4SendResult> {
  const url =
    `https://www.google-analytics.com/mp/collect` +
    `?measurement_id=${encodeURIComponent(target.measurementId)}` +
    `&api_secret=${encodeURIComponent(target.apiSecret)}`;
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      return {
        eventId,
        channel: "ga4",
        measurementId: target.measurementId,
        status: "failed",
        detail: `GA4 Measurement Protocol returned HTTP ${res.status}`,
      };
    }
    return {
      eventId,
      channel: "ga4",
      measurementId: target.measurementId,
      status: "sent",
      detail: "Successfully delivered to GA4 Measurement Protocol.",
    };
  } catch (err: any) {
    return {
      eventId,
      channel: "ga4",
      measurementId: target.measurementId,
      status: "failed",
      detail: err?.message ?? "Network error contacting Google Analytics.",
    };
  }
}

/**
 * POSTs a built TikTok payload to the Events API v1.3 track endpoint.
 * Endpoint: POST https://business-api.tiktok.com/open_api/v1.3/event/track/
 * with header `Access-Token: <token>`. TikTok signals errors in the JSON
 * body (`code !== 0`) even on HTTP 200, so both layers are checked.
 */
export async function sendTikTokHttp(
  payload: TikTokPayload,
  target: TikTokTarget,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<TikTokSendResult> {
  const eventId = payload.data[0]?.event_id ?? "unknown";
  const url = "https://business-api.tiktok.com/open_api/v1.3/event/track/";
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Access-Token": target.accessToken,
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      return {
        eventId,
        channel: "tiktok",
        pixelId: target.pixelId,
        status: "failed",
        detail: data?.message ?? `TikTok Events API returned HTTP ${res.status}`,
        requestId: data?.request_id,
      };
    }
    if (typeof data?.code === "number" && data.code !== 0) {
      return {
        eventId,
        channel: "tiktok",
        pixelId: target.pixelId,
        status: "failed",
        detail: data?.message ?? `TikTok Events API error code ${data.code}`,
        requestId: data?.request_id,
      };
    }
    return {
      eventId,
      channel: "tiktok",
      pixelId: target.pixelId,
      status: "sent",
      detail: "Successfully delivered to TikTok Events API.",
      requestId: data?.request_id,
    };
  } catch (err: any) {
    return {
      eventId,
      channel: "tiktok",
      pixelId: target.pixelId,
      status: "failed",
      detail: err?.message ?? "Network error contacting TikTok Events API.",
    };
  }
}

export interface DispatchGa4Options {
  /**
   * GA4 `client_id` for the event — the browser `_ga` id when the caller
   * has one (the pixel client passes it through the intake). Server-only
   * events fall back to the shared eventId so the post is still valid;
   * GA4 treats it as a one-off client, which is the honest shape for an
   * event with no browser identity.
   */
  clientId?: string | null;
}

/**
 * Full GA4 path for one built event: resolve target -> build -> send.
 * Unconfigured (no measurement id and/or no api_secret in Settings/env)
 * returns "skipped" — the event is dropped for this channel, never
 * simulated. Never throws.
 */
export async function dispatchGa4Event(
  event: BuiltTrackingEvent,
  options: DispatchGa4Options = {},
): Promise<Ga4SendResult> {
  const eventId = event.dedup.eventId;
  try {
    const target = await resolveGa4();
    if (target === null) {
      return {
        eventId,
        channel: "ga4",
        status: "skipped",
        detail:
          "GA4 not configured — set seo.ga4.measurement_id + seo.ga4.api_secret in Admin > Settings > Tracking (or GA4_MEASUREMENT_ID + GA4_API_SECRET in env).",
      };
    }
    const payload = buildGa4Payload(event, options.clientId ?? eventId);
    return await sendGa4Http(payload, target, globalThis.fetch, eventId);
  } catch (err: any) {
    return {
      eventId,
      channel: "ga4",
      status: "failed",
      detail: err?.message ?? "GA4 dispatch failed before send.",
    };
  }
}

export interface DispatchTikTokOptions {
  /** False in consent "anonymous" mode — user identifiers are then omitted by the builder, exactly like CAPI. */
  includeUserData: boolean;
  ttclid?: string | null;
}

/**
 * Full TikTok path for one built event: resolve target -> build -> send.
 * Unconfigured (no pixel id and/or no access token in Settings/env)
 * returns "skipped" — never simulated. Never throws.
 */
export async function dispatchTikTokEvent(
  event: BuiltTrackingEvent,
  user: TrackingUserInput | undefined,
  options: DispatchTikTokOptions,
): Promise<TikTokSendResult> {
  const eventId = event.dedup.eventId;
  try {
    const target = await resolveTikTok();
    if (target === null) {
      return {
        eventId,
        channel: "tiktok",
        status: "skipped",
        detail:
          "TikTok not configured — set seo.tiktok.pixel_id + seo.tiktok.access_token in Admin > Settings > Tracking (or TIKTOK_PIXEL_ID + TIKTOK_ACCESS_TOKEN in env).",
      };
    }
    const payload = buildTikTokPayload(event, user, {
      pixelCode: target.pixelId,
      ttclid: options.ttclid ?? null,
      includeUserData: options.includeUserData,
    });
    return await sendTikTokHttp(payload, target);
  } catch (err: any) {
    return {
      eventId,
      channel: "tiktok",
      status: "failed",
      detail: err?.message ?? "TikTok dispatch failed before send.",
    };
  }
}
