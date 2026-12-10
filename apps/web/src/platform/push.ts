/**
 * Web Push — base types, payload builder, trigger map (Agent 37).
 *
 * The sender in THIS module is the sandbox one: it records intent in
 * memory and performs NO network call. The REAL sender (RFC 8291
 * encryption + VAPID, keys Settings-first / env fallback) and the
 * subscription persistence live in src/platform/push-server.ts
 * (2026-10-25) — use sendWebPush / sendPushToCustomer there for
 * production sends, or resolveDefaultPushSender() there for a
 * PushSender behind this module's interface (real VAPID sender when
 * configured, this sandbox ONLY as the unconfigured fallback).
 * This module stays the source of the payload templates and types
 * both senders share.
 *
 * Subscription `keys` below are the browser-issued Web Push subscription
 * keys (p256dh/auth). They identify a subscription; they are stored
 * server-side when subscriptions are persisted, and must never be logged
 * or returned to other clients.
 */
import type { Locale } from "../i18n/locale";
import type { OrderStatus } from "../orders/types";

/* ------------------------------------------------------------------ */
/* Subscription                                                        */
/* ------------------------------------------------------------------ */

export interface PushSubscriptionRecord {
  /** Push service endpoint URL issued by the browser. */
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  /** Store customer this subscription belongs to, when known. */
  customerId?: string;
  userAgent?: string;
  createdAt: string; // ISO timestamp
}

export function validatePushSubscription(input: unknown): { ok: true; value: PushSubscriptionRecord } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const obj = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const endpoint = typeof obj.endpoint === "string" ? obj.endpoint : "";
  if (!endpoint.startsWith("https://")) errors.push("endpoint must be an https URL");
  const keys = (typeof obj.keys === "object" && obj.keys !== null ? obj.keys : {}) as Record<string, unknown>;
  if (typeof keys.p256dh !== "string" || keys.p256dh.length === 0) errors.push("keys.p256dh is required");
  if (typeof keys.auth !== "string" || keys.auth.length === 0) errors.push("keys.auth is required");
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      endpoint,
      keys: { p256dh: keys.p256dh as string, auth: keys.auth as string },
      customerId: typeof obj.customerId === "string" ? obj.customerId : undefined,
      userAgent: typeof obj.userAgent === "string" ? obj.userAgent : undefined,
      createdAt: typeof obj.createdAt === "string" ? obj.createdAt : new Date().toISOString(),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Templates + payload builder (Bangla-first)                          */
/* ------------------------------------------------------------------ */

export const PUSH_TEMPLATE_KEYS = [
  "order_confirmed",
  "order_shipped",
  "order_out_for_delivery",
  "order_delivered",
  "delivery_failed",
  "order_cancelled",
  "return_requested",
  "order_refunded",
  "abandoned_cart_reminder",
  "back_in_stock",
] as const;

export type PushTemplateKey = (typeof PUSH_TEMPLATE_KEYS)[number];

interface PushTemplate {
  titleBn: string;
  bodyBn: string;
  /** Language wave L2 (audit 03 F2): English variants. Optional so
   *  any future template without them falls back to Bangla at build
   *  time instead of sending an empty string. */
  titleEn?: string;
  bodyEn?: string;
  /** Path template; {orderId} is filled from vars when present. */
  urlTemplate: string;
}

/** {placeholders} are filled from PushTemplateVars; unknown ones stay as-is. */
export const PUSH_TEMPLATES: Record<PushTemplateKey, PushTemplate> = {
  order_confirmed: {
    titleBn: "অর্ডার নিশ্চিত হয়েছে",
    bodyBn: "আপনার অর্ডার #{orderNo} নিশ্চিত হয়েছে। আমরা শীঘ্রই প্যাকিং শুরু করব।",
    titleEn: "Order confirmed",
    bodyEn: "Your order #{orderNo} has been confirmed. We will start packing soon.",
    urlTemplate: "/track",
  },
  order_shipped: {
    titleBn: "অর্ডার পাঠানো হয়েছে",
    bodyBn: "আপনার অর্ডার #{orderNo} কুরিয়ারে দেওয়া হয়েছে। ট্র্যাকিং: {trackingId}",
    titleEn: "Order shipped",
    bodyEn: "Your order #{orderNo} has been handed to the courier. Tracking: {trackingId}",
    urlTemplate: "/track",
  },
  order_out_for_delivery: {
    titleBn: "অর্ডার ডেলিভারির পথে",
    bodyBn: "আপনার অর্ডার #{orderNo} আজ ডেলিভারি হবে। অনুগ্রহ করে ফোনের কাছে থাকুন।",
    titleEn: "Order out for delivery",
    bodyEn: "Your order #{orderNo} will be delivered today. Please keep your phone nearby.",
    urlTemplate: "/track",
  },
  order_delivered: {
    titleBn: "অর্ডার ডেলিভারি সম্পন্ন",
    bodyBn: "আপনার অর্ডার #{orderNo} ডেলিভারি হয়েছে। কেনাকাটার জন্য ধন্যবাদ!",
    titleEn: "Order delivered",
    bodyEn: "Your order #{orderNo} has been delivered. Thank you for shopping with us!",
    urlTemplate: "/track",
  },
  delivery_failed: {
    titleBn: "ডেলিভারি ব্যর্থ হয়েছে",
    bodyBn: "আপনার অর্ডার #{orderNo} ডেলিভারি করা যায়নি। আমরা আবার চেষ্টা করব অথবা কল করব।",
    titleEn: "Delivery failed",
    bodyEn: "We could not deliver your order #{orderNo}. We will try again or call you.",
    urlTemplate: "/track",
  },
  order_cancelled: {
    titleBn: "অর্ডার বাতিল হয়েছে",
    bodyBn: "আপনার অর্ডার #{orderNo} বাতিল করা হয়েছে। প্রশ্ন থাকলে আমাদের সাথে যোগাযোগ করুন।",
    titleEn: "Order cancelled",
    bodyEn: "Your order #{orderNo} has been cancelled. Please contact us if you have any questions.",
    urlTemplate: "/track",
  },
  return_requested: {
    titleBn: "রিটার্ন অনুরোধ গৃহীত হয়েছে",
    bodyBn: "আপনার অর্ডার #{orderNo}-এর রিটার্ন অনুরোধ পেয়েছি। পরবর্তী ধাপ শীঘ্রই জানানো হবে।",
    titleEn: "Return request received",
    bodyEn: "We have received the return request for your order #{orderNo}. We will let you know the next steps soon.",
    urlTemplate: "/track",
  },
  order_refunded: {
    titleBn: "রিফান্ড দেওয়া হয়েছে",
    bodyBn: "আপনার অর্ডার #{orderNo}-এর রিফান্ড প্রক্রিয়া সম্পন্ন হয়েছে।",
    titleEn: "Refund issued",
    bodyEn: "The refund for your order #{orderNo} has been processed.",
    urlTemplate: "/track",
  },
  abandoned_cart_reminder: {
    titleBn: "কার্টে পণ্য অপেক্ষা করছে",
    bodyBn: "আপনি কার্টে কিছু পণ্য রেখে গেছেন। স্টক শেষ হওয়ার আগেই অর্ডার সম্পন্ন করুন।",
    titleEn: "Items waiting in your cart",
    bodyEn: "You left some items in your cart. Complete your order before stock runs out.",
    urlTemplate: "/cart",
  },
  back_in_stock: {
    titleBn: "পণ্য আবার স্টকে এসেছে",
    bodyBn: "আপনার পছন্দের পণ্য {productName} আবার স্টকে এসেছে।",
    titleEn: "Back in stock",
    bodyEn: "Your favourite item {productName} is back in stock.",
    urlTemplate: "/shop",
  },
};

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  icon: string;
  tag?: string;
}

export type PushTemplateVars = Record<string, string>;

const DEFAULT_ICON = "/icons/icon-192.png";

function fill(template: string, vars: PushTemplateVars): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => vars[key] ?? match);
}

export function buildPushPayload(
  templateKey: PushTemplateKey,
  vars: PushTemplateVars = {},
  overrides: Partial<PushPayload> = {},
  locale: Locale = "bn",
): PushPayload {
  const template = PUSH_TEMPLATES[templateKey];
  // Language wave L2 (audit 03 F2): English renders only when the
  // template carries a non-empty English variant — an empty/missing
  // one falls back to Bangla rather than pushing a blank string.
  const titleTemplate =
    locale === "en" && template.titleEn !== undefined && template.titleEn !== ""
      ? template.titleEn
      : template.titleBn;
  const bodyTemplate =
    locale === "en" && template.bodyEn !== undefined && template.bodyEn !== ""
      ? template.bodyEn
      : template.bodyBn;
  return {
    title: overrides.title ?? fill(titleTemplate, vars),
    body: overrides.body ?? fill(bodyTemplate, vars),
    url: overrides.url ?? template.urlTemplate,
    icon: overrides.icon ?? DEFAULT_ICON,
    tag: overrides.tag ?? templateKey,
  };
}

/* ------------------------------------------------------------------ */
/* Event triggers: order status -> customer push template              */
/* ------------------------------------------------------------------ */

/** Statuses with no customer push map to null (no notification). */
export const ORDER_STATUS_PUSH_TEMPLATES: Record<OrderStatus, PushTemplateKey | null> = {
  INCOMPLETE: null,
  PENDING: null,
  CONFIRMED: "order_confirmed",
  PROCESSING: null,
  PACKED: null,
  SHIPPED: "order_shipped",
  DELIVERED: "order_delivered",
  FAILED: "delivery_failed",
  RETURN_REQUESTED: "return_requested",
  RETURNING: null,
  RETURNED: null,
  CANCELLED: "order_cancelled",
  REFUNDED: "order_refunded",
  EXCHANGED: null,
};

export function pushTemplateForOrderStatus(status: OrderStatus): PushTemplateKey | null {
  return ORDER_STATUS_PUSH_TEMPLATES[status];
}

/* ------------------------------------------------------------------ */
/* Sender — sandbox / no-op only                                       */
/* ------------------------------------------------------------------ */

export interface PushSendIntent {
  endpoint: string;
  payload: PushPayload;
  recordedAt: string;
}

export interface PushSendResult {
  ok: boolean;
  /**
   * "sandbox-noop" — the in-memory fallback below (nothing sent);
   * "vapid" — the real RFC 8291/8292 sender in push-server.ts;
   * "not-configured" — the real sender with no VAPID keys (nothing
   * sent, said honestly). `delivered` is true ONLY for "vapid" sends
   * the push service accepted (2xx).
   */
  mode: "sandbox-noop" | "vapid" | "not-configured";
  delivered: boolean;
  note: string;
}

export interface PushSender {
  send(subscription: PushSubscriptionRecord, payload: PushPayload): Promise<PushSendResult>;
}

/**
 * Records send intent in memory and returns WITHOUT any network call.
 * This is ONLY the unconfigured fallback: push-server.ts's
 * resolveDefaultPushSender() returns the real VapidPushSender
 * whenever VAPID keys resolve (Settings or env), and this sandbox
 * solely when they do not — its result always says delivered: false.
 */
export class SandboxPushSender implements PushSender {
  readonly intents: PushSendIntent[] = [];

  async send(subscription: PushSubscriptionRecord, payload: PushPayload): Promise<PushSendResult> {
    this.intents.push({ endpoint: subscription.endpoint, payload, recordedAt: new Date().toISOString() });
    return {
      ok: true,
      mode: "sandbox-noop",
      delivered: false,
      note: "Sandbox sender: intent recorded in memory only; no push was sent and no network call was made.",
    };
  }
}

/** Shared sandbox instance for this process — the UNCONFIGURED
 *  fallback only (see resolveDefaultPushSender in push-server.ts,
 *  which production callers must use instead of importing this). */
export const sandboxPushSender = new SandboxPushSender();
