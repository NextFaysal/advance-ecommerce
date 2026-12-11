/**
 * WhatsApp broadcast — CRM programme W5 upgrade (audit §3).
 *
 * WAS (ADV-18B): audience = newsletter subscribers whose email
 * matched a customer (no consent field existed), free-form text
 * only, synchronous 50-per-click cap, JSON doc store (max 100).
 *
 * NOW: a thin wrapper over the bulk-send engine
 * (src/marketing/bulk-send.ts) — Campaign + CampaignRecipient rows,
 * channel WHATSAPP. Audience = customers who consented on WhatsApp
 * (marketingConsentWhatsapp), via all-consented / a saved segment /
 * the newsletter-matched set (now ONE option, and WhatsApp consent
 * still applies on top of it). Approved TEMPLATE messages are the
 * production path (Meta approval required; registry from inbox W4);
 * free-form text remains available and is labelled 24h-window-only.
 * Dispatch is batched + resumable through the engine — the 50/click
 * cap is gone (one send call attempts a bounded batch of 1000;
 * queued remainder resumes on the next call or the cron sweep).
 *
 * Legacy doc-store campaigns (marketing.broadcasts) are listed
 * read-only for history; they are never re-sent through the old
 * path — create a new broadcast instead. No duplicate fake paths.
 *
 * Flag: this surface stays gated by module.marketing_mechanics
 * (routes enforce), as before. The core campaign API is
 * permission-gated only (marketing.bulk_send).
 */
import { z } from "zod";
import {
  readMarketingDoc,
  prismaMarketingDocStore,
  type MarketingDocStore,
} from "./docs";
import {
  createBulkCampaign,
  getCampaignView,
  listCampaignRecipients,
  previewAudience,
  processCampaign,
  type AudienceSpec,
  type CampaignView,
} from "./bulk-send";

export const BROADCASTS_KEY = "marketing.broadcasts";
/** @deprecated W5: dispatch batch bound, no longer a 50/click cap. */
export const BROADCAST_BATCH_CAP = 1000;

export const broadcastRecipientResultSchema = z.object({
  phoneMasked: z.string(),
  status: z.enum(["sent", "failed"]),
  platformMessageId: z.string().optional(),
  error: z.string().optional(),
  customerId: z.string().optional(),
});

export const broadcastCampaignSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(120),
  message: z.string().min(1).max(2000),
  status: z.enum(["DRAFT", "SENDING", "NOT_SENT", "SENT", "PARTIALLY_SENT", "FAILED"]),
  notSentReason: z.string().optional(),
  note: z.string().optional(),
  audienceCount: z.number().int().nonnegative(),
  attemptedCount: z.number().int().nonnegative().default(0),
  results: z.array(broadcastRecipientResultSchema).default([]),
  createdAt: z.string(),
  createdById: z.string(),
  sentAt: z.string().optional(),
});

export const broadcastsDocSchema = z.object({
  version: z.literal(1),
  campaigns: z.array(broadcastCampaignSchema).max(100),
});

export type BroadcastCampaign = z.infer<typeof broadcastCampaignSchema>;
export type BroadcastsDoc = z.infer<typeof broadcastsDocSchema>;

export const EMPTY_BROADCASTS_DOC: BroadcastsDoc = { version: 1, campaigns: [] };

/** Legacy doc campaigns — history only, read-only since W5. */
export async function loadBroadcastsDoc(
  store: MarketingDocStore = prismaMarketingDocStore(),
): Promise<BroadcastsDoc> {
  return readMarketingDoc(store, BROADCASTS_KEY, broadcastsDocSchema, EMPTY_BROADCASTS_DOC);
}

/* ------------------------------------------------------------------ */
/* Audience                                                            */
/* ------------------------------------------------------------------ */

export interface BroadcastRecipient {
  customerId: string;
  phone: string;
  waId: string;
}

/**
 * The default broadcast audience NOW: WhatsApp-consented, reachable,
 * non-blocked customers (the engine's classification). Kept for the
 * admin audience count; per-campaign audiences may be a segment or
 * the newsletter-matched set instead.
 */
export async function computeBroadcastAudience(): Promise<BroadcastRecipient[]> {
  const { prisma } = await import("@advance-ecommerce/db");
  const rows = await prisma.customer.findMany({
    where: {
      marketingConsentWhatsapp: true,
      blocked: false,
      deletedAt: null,
      mergedIntoId: null,
    },
    select: { id: true, phone: true },
  });
  return rows
    .filter((r) => /^\+8801[3-9]\d{8}$/.test(r.phone))
    .map((r) => ({ customerId: r.id, phone: r.phone, waId: r.phone.replace(/\D/g, "") }));
}

/** Reach counts for every broadcast audience option (admin UI). */
export async function broadcastAudienceCounts(): Promise<{
  allConsented: number;
  newsletterMatched: number;
}> {
  const [all, newsletter] = await Promise.all([
    previewAudience("whatsapp", { kind: "all-consented" }),
    previewAudience("whatsapp", { kind: "newsletter" }),
  ]);
  return {
    allConsented: all.reachableCount,
    newsletterMatched: newsletter.reachableCount,
  };
}

/* ------------------------------------------------------------------ */
/* Campaign lifecycle (wrapper over bulk-send)                         */
/* ------------------------------------------------------------------ */

/** segmentRef encoding for wrapper campaigns: broadcast:<kind>:<title> */
function encodeSegmentRef(kind: string, title: string): string {
  return `broadcast:${kind}:${title}`.slice(0, 200);
}

function decodeSegmentRef(segmentRef: string): { kind: string; title: string } | null {
  if (!segmentRef.startsWith("broadcast:")) return null;
  const rest = segmentRef.slice("broadcast:".length);
  const sep = rest.indexOf(":");
  if (sep < 0) return { kind: "all-consented", title: rest };
  return { kind: rest.slice(0, sep), title: rest.slice(sep + 1) };
}

export interface BroadcastView {
  id: string;
  title: string;
  message: string;
  /** DRAFT|SENDING|NOT_SENT|SENT|PARTIALLY_SENT|FAILED (legacy vocabulary) */
  status: string;
  notSentReason?: string;
  note?: string;
  audienceCount: number;
  attemptedCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  queuedCount: number;
  /** Approved template name, or null for free-form (24h window). */
  templateName: string | null;
  audienceKind: string;
  legacy: boolean;
  results: Array<{
    phoneMasked: string;
    status: string;
    platformMessageId?: string;
    error?: string;
    customerId?: string;
  }>;
  createdAt: string;
  sentAt?: string;
}

function mapStatus(view: CampaignView): string {
  switch (view.status) {
    case "SENDING":
      return "SENDING";
    case "SENT":
      return "SENT";
    case "FAILED":
      return view.sentCount === 0 && view.failedCount > 0 ? "NOT_SENT" : "FAILED";
    case "SCHEDULED":
      return view.sentCount + view.failedCount > 0 ? "PARTIALLY_SENT" : "DRAFT";
    default:
      return "DRAFT";
  }
}

async function toBroadcastView(view: CampaignView): Promise<BroadcastView> {
  const decoded = decodeSegmentRef(view.segmentRef);
  const { recipients } = await listCampaignRecipients(view.id, { limit: 200 });
  return {
    id: view.id,
    title: decoded?.title || view.segmentRef || "WhatsApp broadcast",
    message: view.messageText,
    status: mapStatus(view),
    audienceCount: view.totalRecipients,
    attemptedCount: view.sentCount + view.failedCount,
    sentCount: view.sentCount,
    failedCount: view.failedCount,
    skippedCount: view.skippedCount,
    queuedCount: view.queuedCount,
    templateName: view.templateKey ? view.templateKey.split("@")[0] : null,
    audienceKind: decoded?.kind ?? (view.segmentId ? "segment" : "all-consented"),
    legacy: false,
    results: recipients
      .filter((r) => r.status === "sent" || r.status === "failed")
      .map((r) => ({
        phoneMasked: r.destinationMasked,
        status: r.status,
        ...(r.providerRef ? { platformMessageId: r.providerRef } : {}),
        ...(r.error ? { error: r.error } : {}),
        ...(r.customerId ? { customerId: r.customerId } : {}),
      })),
    createdAt: view.createdAt,
    ...(view.finishedAt ? { sentAt: view.finishedAt } : {}),
  };
}

/** New engine broadcasts + legacy doc campaigns (read-only history). */
export async function listBroadcasts(
  store: MarketingDocStore = prismaMarketingDocStore(),
): Promise<BroadcastView[]> {
  const { listCampaignViews } = await import("./bulk-send");
  const [views, legacyDoc] = await Promise.all([
    listCampaignViews(100),
    loadBroadcastsDoc(store),
  ]);
  const current = await Promise.all(
    views
      .filter((v) => v.channel === "whatsapp" && decodeSegmentRef(v.segmentRef) !== null)
      .map(toBroadcastView),
  );
  const legacy: BroadcastView[] = legacyDoc.campaigns.map((c) => ({
    id: c.id,
    title: c.title,
    message: c.message,
    status: c.status,
    ...(c.notSentReason ? { notSentReason: c.notSentReason } : {}),
    note: "Legacy broadcast (pre-W5 doc store) — read-only history; create a new broadcast to send again.",
    audienceCount: c.audienceCount,
    attemptedCount: c.attemptedCount,
    sentCount: c.results.filter((r) => r.status === "sent").length,
    failedCount: c.results.filter((r) => r.status === "failed").length,
    skippedCount: 0,
    queuedCount: 0,
    templateName: null,
    audienceKind: "newsletter",
    legacy: true,
    results: c.results.map((r) => ({
      phoneMasked: r.phoneMasked,
      status: r.status,
      ...(r.platformMessageId ? { platformMessageId: r.platformMessageId } : {}),
      ...(r.error ? { error: r.error } : {}),
      ...(r.customerId ? { customerId: r.customerId } : {}),
    })),
    createdAt: c.createdAt,
    ...(c.sentAt ? { sentAt: c.sentAt } : {}),
  }));
  return [...current, ...legacy].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface CreateBroadcastInput {
  title: string;
  message: string;
  /** Default all-consented (WhatsApp consent). */
  audience?: "all-consented" | "newsletter" | "segment";
  segmentId?: string | null;
  /** Approved Meta template name; omit for free-form (24h window). */
  templateName?: string | null;
  templateLanguage?: string | null;
}

export async function createCampaign(
  _store: MarketingDocStore,
  input: CreateBroadcastInput,
  actorId: string,
): Promise<BroadcastView> {
  const kind = input.audience ?? "all-consented";
  const audience: AudienceSpec =
    kind === "segment" && input.segmentId
      ? { kind: "segment", segmentId: input.segmentId }
      : kind === "newsletter"
        ? { kind: "newsletter" }
        : { kind: "all-consented" };
  const { campaign } = await createBulkCampaign({
    channel: "whatsapp",
    audience,
    messageText: input.message,
    templateRef: input.templateName ?? null,
    templateLanguage: input.templateLanguage ?? null,
    createdById: actorId,
  });
  // Stamp the wrapper title/audience kind into segmentRef (the
  // engine wrote its own audience label; the wrapper's is richer).
  const { prisma } = await import("@advance-ecommerce/db");
  await prisma.campaign.update({
    where: { id: campaign.id },
    data: { segmentRef: encodeSegmentRef(kind, input.title) },
  });
  const fresh = await getCampaignView(campaign.id);
  return toBroadcastView(fresh ?? campaign);
}

export interface BroadcastChannelStatus {
  configured: boolean;
  missingSettings: string[];
}

export async function getBroadcastChannelStatus(): Promise<BroadcastChannelStatus> {
  const { resolveMetaChannel } = await import("@/inbox/send");
  const resolved = await resolveMetaChannel("WHATSAPP");
  return {
    configured: resolved.configured,
    missingSettings: [...resolved.missingFields],
  };
}

export type SendCampaignResult =
  | { ok: true; campaign: BroadcastView }
  | {
      ok: false;
      code: "NOT_FOUND" | "ALREADY_SENT" | "ALREADY_SENDING" | "LEGACY_READONLY";
      message: string;
    };

export async function sendCampaign(
  store: MarketingDocStore,
  campaignId: string,
  _actorId: string,
): Promise<SendCampaignResult> {
  const view = await getCampaignView(campaignId);
  if (!view || view.channel !== "whatsapp") {
    const legacyDoc = await loadBroadcastsDoc(store);
    if (legacyDoc.campaigns.some((c) => c.id === campaignId)) {
      return {
        ok: false,
        code: "LEGACY_READONLY",
        message:
          "এটি পুরনো (pre-W5) ব্রডকাস্ট — ইতিহাস হিসেবে শুধু দেখা যাবে। পাঠাতে নতুন ব্রডকাস্ট তৈরি করুন।",
      };
    }
    return { ok: false, code: "NOT_FOUND", message: "ক্যাম্পেইন পাওয়া যায়নি।" };
  }
  if (view.status === "SENT" && view.queuedCount === 0 && view.failedCount === 0) {
    return {
      ok: false,
      code: "ALREADY_SENT",
      message: "এই ক্যাম্পেইন ইতিমধ্যে সবার কাছে পাঠানো হয়েছে — পুনরায় পাঠানো যাবে না।",
    };
  }
  const result = await processCampaign(campaignId, { batchSize: BROADCAST_BATCH_CAP });
  if (result.alreadySending) {
    return {
      ok: false,
      code: "ALREADY_SENDING",
      message: "এই ক্যাম্পেইন এখন পাঠানো হচ্ছে — শেষ হলে আবার চেষ্টা করুন।",
    };
  }
  const broadcast = await toBroadcastView(result.campaign);
  if (result.providerConfigured === false) {
    broadcast.notSentReason = result.providerReason ?? undefined;
  }
  if (broadcast.queuedCount > 0) {
    broadcast.note = `এই রানে ${result.attempted} জনকে চেষ্টা করা হয়েছে; বাকি ${broadcast.queuedCount} জন কিউতে আছে — আবার "পাঠান" চাপুন বা cron sweep-এর জন্য অপেক্ষা করুন। আগের প্রাপকদের আবার পাঠানো হবে না।`;
  }
  return { ok: true, campaign: broadcast };
}
