/**
 * Bulk messaging engine — CRM programme W5 (audit §3: "Bulk
 * SMS/email/push to customers do not exist; the Campaign never
 * sends"). This module is the ONE dispatch path for marketing
 * campaigns on every channel; the legacy WhatsApp broadcast
 * (src/marketing/broadcast.ts) is a thin wrapper over it, and the
 * birthday notifier (src/marketing/birthday.ts) sends through the
 * single-message seam exported at the bottom.
 *
 * HONESTY RULES (never fake a send):
 *  - Recipients are resolved through the W4 segment engine with
 *    channel consent enforcement, and consent/blocked/deleted is
 *    RE-CHECKED per batch at send time (an opt-out between create
 *    and dispatch wins). Everyone who cannot be sent to gets a
 *    CampaignRecipient row with status "skipped" and a machine
 *    reason in `error` — nobody is silently dropped.
 *  - Providers are the REAL configured resolvers only: SMS via
 *    resolveConfiguredSmsProvider (the sandbox-simulator fallback in
 *    getActiveSmsProvider is deliberately NOT used), email via
 *    loadEmailTransport (SMTP/Resend), WhatsApp via the Meta Cloud
 *    adapter (approved template, or free-form text labelled
 *    24h-window-only), push via sendPushToCustomer (real VAPID).
 *    Provider not configured → recipients "failed" with error
 *    "provider_not_configured: …" and the campaign status says so
 *    (FAILED when nothing went out). Queued is queued.
 *  - Campaign counters are folds of CampaignRecipient rows, recomputed
 *    after every batch — never hand-typed, never incremented blind.
 *
 * DISPATCH / CLAIM: processCampaign claims the campaign with a
 * compare-and-swap status flip (DRAFT/SCHEDULED/FAILED → SENDING, or
 * a stale SENDING whose lease expired), so two concurrent processors
 * can never both send (the broadcast.ts F3b pattern, on real rows).
 * Each recipient is flipped queued → sending before its provider
 * call; a crashed run's "sending" rows are reset to queued when the
 * lease is reclaimed (the one in-flight message may duplicate —
 * stated, not hidden). A bounded batch that leaves queued rows
 * behind returns the campaign to SCHEDULED due immediately, so
 * processDueCampaigns() (cron, W6) or another API call resumes it.
 * There is no BullMQ consumer for campaign jobs in this codebase, so
 * nothing is enqueued into a queue nobody drains — dispatch is
 * inline-bounded via API trigger + processDueCampaigns().
 *
 * STORAGE NOTES (schema as-is, W5 adds no migration):
 *  - messageText = exact body dispatched ({{name}}/{{store}} rendered
 *    per recipient at send time).
 *  - templateKey is channel-scoped: WhatsApp template name (template
 *    mode), email subject, push title. segmentRef keeps the legacy
 *    audience label ("segment:<name>" / "all-consented" /
 *    "newsletter" / "explicit:<n>") for read-compat; segmentId is
 *    the real FK when a saved segment was targeted.
 *  - deliveredCount stays 0: no provider here reports delivery
 *    (SMS DLR joins NotificationLog, not campaigns) — sent means
 *    provider-accepted, and the UI labels it that way.
 *
 * PERMISSIONS / FLAGS (decided in W5): the bulk core is gated by
 * permission only — marketing.bulk_send to create/send/retry/test,
 * marketing.campaign OR marketing.bulk_send to view (routes enforce;
 * this module is permission-agnostic). module.marketing_mechanics
 * still gates the legacy broadcast surface and birthday (where it
 * already did); it does NOT gate core campaigns.
 */
import { prisma } from "@advance-ecommerce/db";
import type { Campaign } from "./campaign";
import { maskPhone } from "@advance-ecommerce/validators";
import {
  ensureUnsubscribeUrl,
  hasConsent,
  type ConsentChannel,
} from "@/customers/consent";
import {
  resolveSegmentCustomerIds,
  validateRules,
  type SegmentRules,
} from "@/customers/segments";
import { displayStoreName } from "@/identity/types";
import { getSetting } from "@/lib/settings";
import {
  estimateSmsCost,
  renderMessageVariables,
  smsOptOutText,
} from "./campaign-cost";

export { estimateSmsCost, renderMessageVariables, smsOptOutText };
export type { SmsCostEstimate } from "./campaign-cost";

export type BulkChannel = ConsentChannel; // "sms" | "email" | "whatsapp" | "push"

export const BULK_CHANNELS: readonly BulkChannel[] = [
  "sms",
  "email",
  "whatsapp",
  "push",
];

const CHANNEL_TO_DB: Record<BulkChannel, string> = {
  sms: "SMS",
  email: "EMAIL",
  whatsapp: "WHATSAPP",
  push: "PUSH",
};

export function channelFromDb(value: string): BulkChannel {
  switch (value) {
    case "EMAIL":
      return "email";
    case "WHATSAPP":
      return "whatsapp";
    case "PUSH":
      return "push";
    default:
      return "sms";
  }
}

/** Recipient status values (CampaignRecipient.status, free String). */
export type RecipientStatus = "queued" | "sending" | "sent" | "failed" | "skipped";

/** Machine skip/fail reasons stored in CampaignRecipient.error. */
export const SKIP_REASONS = {
  noConsent: "no_consent",
  blocked: "blocked",
  deletedOrMerged: "deleted_or_merged",
  noPhone: "unreachable_no_phone",
  noEmail: "unreachable_no_email",
  duplicateDestination: "duplicate_destination",
  noPushSubscription: "no_push_subscription",
  customerNotFound: "customer_not_found",
} as const;

const REAL_BD_PHONE = /^\+8801[3-9]\d{8}$/;
const MAX_RECIPIENT_ROWS = 50_000;
const DEFAULT_BATCH_SIZE = 200;
const MAX_BATCH_SIZE = 1_000;
const DEFAULT_CONCURRENCY = 5;
const DEFAULT_DELAY_MS = 100;
/** A SENDING claim older than this is reclaimable (crashed run). */
const CLAIM_LEASE_MS = 15 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* Pure helpers (unit-tested)                                          */
/* ------------------------------------------------------------------ */

/** Email unsubscribe footer (appended at send time). */
export function emailUnsubscribeFooter(locale: string, unsubscribeUrl: string): string {
  return locale === "en"
    ? `\n\n—\nYou received this because you opted in to marketing messages. Unsubscribe: ${unsubscribeUrl}`
    : `\n\n—\nআপনি মার্কেটিং বার্তা পেতে সম্মতি দিয়েছেন বলে এই ইমেইল পেয়েছেন। বন্ধ করতে: ${unsubscribeUrl}`;
}

export interface RecipientCounts {
  total: number;
  queued: number;
  sending: number;
  sent: number;
  failed: number;
  skipped: number;
}

/**
 * Campaign-level verdict from recipient folds. Partial success is
 * SENT with failedCount > 0 (the UI labels it "partial"); FAILED is
 * reserved for "dispatch ran and nothing went out".
 */
export function deriveCampaignStatus(
  counts: RecipientCounts,
): "SENDING" | "SENT" | "FAILED" {
  if (counts.queued > 0 || counts.sending > 0) return "SENDING";
  if (counts.sent > 0) return "SENT";
  return "FAILED";
}

/** Why a customer cannot receive on a channel, or null if reachable.
 *  Pure — the one classification used at resolve AND send time. */
export function unreachableReason(
  customer: {
    phone: string;
    email: string | null;
    blocked: boolean;
    deletedAt: Date | null;
    mergedIntoId: string | null;
    marketingConsentSms: boolean;
    marketingConsentEmail: boolean;
    marketingConsentWhatsapp: boolean;
    marketingConsentPush: boolean;
  },
  channel: BulkChannel,
): string | null {
  if (customer.deletedAt !== null || customer.mergedIntoId !== null) {
    return SKIP_REASONS.deletedOrMerged;
  }
  if (customer.blocked) return SKIP_REASONS.blocked;
  if (!hasConsent(customer, channel)) return SKIP_REASONS.noConsent;
  if ((channel === "sms" || channel === "whatsapp") && !REAL_BD_PHONE.test(customer.phone)) {
    return SKIP_REASONS.noPhone;
  }
  if (channel === "email" && (customer.email?.trim() ?? "") === "") {
    return SKIP_REASONS.noEmail;
  }
  return null;
}

/** Mask an email for admin display: a•••@example.com. */
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "•••";
  return `${email[0]}•••${email.slice(at)}`;
}

/* ------------------------------------------------------------------ */
/* Audience resolution                                                 */
/* ------------------------------------------------------------------ */

export type AudienceSpec =
  | { kind: "segment"; segmentId: string }
  | { kind: "rules"; rules: SegmentRules }
  | { kind: "customerIds"; customerIds: string[] }
  | { kind: "all-consented" }
  | { kind: "newsletter" };

const CUSTOMER_SELECT = {
  id: true,
  name: true,
  phone: true,
  email: true,
  locale: true,
  blocked: true,
  deletedAt: true,
  mergedIntoId: true,
  marketingConsentSms: true,
  marketingConsentEmail: true,
  marketingConsentWhatsapp: true,
  marketingConsentPush: true,
} as const;

type CustomerRow = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  locale: string;
  blocked: boolean;
  deletedAt: Date | null;
  mergedIntoId: string | null;
  marketingConsentSms: boolean;
  marketingConsentEmail: boolean;
  marketingConsentWhatsapp: boolean;
  marketingConsentPush: boolean;
};

/**
 * Base audience ids BEFORE channel consent filtering (so skips can be
 * recorded with reasons). Segment/rules go through the W4 engine
 * without a channel (blocked excluded unless the rules explicitly
 * include them — those rows then skip as "blocked" here, recorded).
 */
async function baseAudienceIds(
  audience: AudienceSpec,
): Promise<{ ids: string[]; segmentId: string | null; label: string }> {
  switch (audience.kind) {
    case "segment": {
      const segment = await prisma.customerSegment.findUnique({
        where: { id: audience.segmentId },
        select: { id: true, name: true, rules: true },
      });
      if (!segment) throw new BulkSendError("SEGMENT_NOT_FOUND", "Segment not found.");
      const validated = validateRules(segment.rules);
      if (!validated.ok) {
        throw new BulkSendError(
          "SEGMENT_RULES_INVALID",
          `Segment rules invalid: ${validated.errors.join("; ")}`,
        );
      }
      const ids = await resolveSegmentCustomerIds(validated.rules);
      return { ids, segmentId: segment.id, label: `segment:${segment.name}` };
    }
    case "rules": {
      const ids = await resolveSegmentCustomerIds(audience.rules);
      return { ids, segmentId: null, label: "segment:custom-rules" };
    }
    case "customerIds": {
      const ids = [...new Set(audience.customerIds.map((id) => id.trim()).filter(Boolean))];
      return { ids, segmentId: null, label: `explicit:${ids.length}` };
    }
    case "all-consented": {
      // Every live customer is the base; consent filtering below
      // records the non-consented as skipped rows (honest count).
      const rows = await prisma.customer.findMany({
        where: { deletedAt: null, mergedIntoId: null },
        select: { id: true },
      });
      return { ids: rows.map((r) => r.id), segmentId: null, label: "all-consented" };
    }
    case "newsletter": {
      // Legacy broadcast audience, now ONE option among several:
      // newsletter subscribers whose email matches a live customer.
      // Channel consent still applies on top (a newsletter signup is
      // email consent, not WhatsApp/SMS consent).
      const subscribers = await prisma.newsletterSubscriber.findMany({
        where: { status: "subscribed" },
        select: { email: true },
      });
      const emails = new Set(subscribers.map((s) => s.email.toLowerCase()));
      if (emails.size === 0) return { ids: [], segmentId: null, label: "newsletter" };
      const customers = await prisma.customer.findMany({
        where: { email: { not: null }, deletedAt: null, mergedIntoId: null },
        select: { id: true, email: true },
      });
      const ids = customers
        .filter((c) => c.email !== null && emails.has(c.email.toLowerCase()))
        .map((c) => c.id);
      return { ids, segmentId: null, label: "newsletter" };
    }
  }
}

export class BulkSendError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "BulkSendError";
    this.code = code;
  }
}

export interface AudiencePreview {
  /** Base audience size before consent/reachability filtering. */
  audienceCount: number;
  /** Consented + reachable on the requested channel. */
  reachableCount: number;
  /** Skipped, by machine reason. */
  skippedByReason: Record<string, number>;
  label: string;
  /** Name of the first consented+reachable customer — the message
   *  preview renders {{name}} with it. Null when nobody is reachable
   *  (UI falls back to a clearly-labelled sample name). Name only,
   *  never a destination. */
  sampleName: string | null;
  /** Dynamic store name {{store}} renders with (same resolution as
   *  dispatch). */
  storeName: string;
}

/** Reach preview for the create form — same classification as create. */
export async function previewAudience(
  channel: BulkChannel,
  audience: AudienceSpec,
): Promise<AudiencePreview> {
  const { ids, label } = await baseAudienceIds(audience);
  const classified = await classifyAudience(channel, ids);
  const sample = classified.queued.find((c) => c.name?.trim());
  return {
    audienceCount: ids.length,
    reachableCount: classified.queued.length,
    skippedByReason: classified.skippedByReason,
    label,
    sampleName: sample?.name?.trim() || null,
    storeName: await resolveStoreName("bn"),
  };
}

interface ClassifiedAudience {
  queued: CustomerRow[];
  skipped: Array<{ customer: CustomerRow | null; missingId?: string; reason: string }>;
  skippedByReason: Record<string, number>;
}

async function classifyAudience(
  channel: BulkChannel,
  ids: string[],
): Promise<ClassifiedAudience> {
  const rows =
    ids.length > 0
      ? await prisma.customer.findMany({
          where: { id: { in: ids } },
          select: CUSTOMER_SELECT,
        })
      : [];
  const byId = new Map(rows.map((r) => [r.id, r as CustomerRow]));
  const queued: CustomerRow[] = [];
  const skipped: ClassifiedAudience["skipped"] = [];
  const skippedByReason: Record<string, number> = {};
  const seenDestinations = new Set<string>();
  const note = (reason: string) => {
    skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1;
  };
  for (const id of ids) {
    const customer = byId.get(id);
    if (!customer) {
      skipped.push({ customer: null, missingId: id, reason: SKIP_REASONS.customerNotFound });
      note(SKIP_REASONS.customerNotFound);
      continue;
    }
    const reason = unreachableReason(customer, channel);
    if (reason !== null) {
      skipped.push({ customer, reason });
      note(reason);
      continue;
    }
    // One message per destination even if two customer rows share it.
    const destination =
      channel === "email"
        ? (customer.email ?? "").trim().toLowerCase()
        : channel === "push"
          ? customer.id
          : customer.phone;
    if (seenDestinations.has(destination)) {
      skipped.push({ customer, reason: SKIP_REASONS.duplicateDestination });
      note(SKIP_REASONS.duplicateDestination);
      continue;
    }
    seenDestinations.add(destination);
    queued.push(customer);
  }
  return { queued, skipped, skippedByReason };
}

/* ------------------------------------------------------------------ */
/* Campaign create / read                                              */
/* ------------------------------------------------------------------ */

export interface CreateBulkCampaignInput {
  channel: BulkChannel;
  audience: AudienceSpec;
  /** Body text; {{name}}/{{store}} rendered per recipient. For
   *  WhatsApp template mode this is the admin's note/rendered body
   *  snapshot — the template itself is what Meta sends. */
  messageText: string;
  /** Email subject / push title / WhatsApp template name (see header). */
  templateRef?: string | null;
  /** WhatsApp template language (default "bn"). Stored after the
   *  template name as "name@language" in templateKey. */
  templateLanguage?: string | null;
  scheduledAt?: Date | null;
  /** SMS only; null = count-only estimate (no price setting exists). */
  pricePerSegmentPoisha?: number | null;
  createdById: string;
}

export interface CampaignView {
  id: string;
  channel: BulkChannel;
  status: string;
  /** Derived honest label: partial = SENT with failures. */
  partial: boolean;
  segmentId: string | null;
  segmentRef: string;
  templateKey: string;
  messageText: string;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  totalRecipients: number;
  queuedCount: number;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  skippedCount: number;
  costEstimatePoisha: number | null;
  createdAt: string;
}

type CampaignRow = NonNullable<Awaited<ReturnType<typeof prisma.campaign.findFirst>>>;

async function recipientCounts(campaignId: string): Promise<RecipientCounts> {
  const groups = await prisma.campaignRecipient.groupBy({
    by: ["status"],
    where: { campaignId },
    _count: { _all: true },
  });
  const counts: RecipientCounts = {
    total: 0,
    queued: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
  };
  for (const g of groups) {
    const n = g._count._all;
    counts.total += n;
    if (g.status === "queued") counts.queued += n;
    else if (g.status === "sending") counts.sending += n;
    else if (g.status === "sent") counts.sent += n;
    else if (g.status === "failed") counts.failed += n;
    else if (g.status === "skipped") counts.skipped += n;
  }
  return counts;
}

function toView(row: CampaignRow, counts: RecipientCounts): CampaignView {
  return {
    id: row.id,
    channel: channelFromDb(row.channel),
    status: row.status,
    partial: row.status === "SENT" && counts.failed > 0,
    segmentId: row.segmentId,
    segmentRef: row.segmentRef ?? "",
    templateKey: row.templateKey ?? "",
    messageText: row.messageText ?? "",
    scheduledAt: row.scheduledAt?.toISOString() ?? null,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    totalRecipients: counts.total,
    queuedCount: counts.queued + counts.sending,
    sentCount: counts.sent,
    deliveredCount: row.deliveredCount,
    failedCount: counts.failed,
    skippedCount: counts.skipped,
    costEstimatePoisha: row.costEstimatePoisha,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function getCampaignView(campaignId: string): Promise<CampaignView | null> {
  const row = await prisma.campaign.findFirst({
    where: { id: campaignId, deletedAt: null },
  });
  if (!row) return null;
  return toView(row, await recipientCounts(campaignId));
}

export async function listCampaignViews(limit = 50): Promise<CampaignView[]> {
  const rows = await prisma.campaign.findMany({
    where: { deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(limit, 1), 200),
  });
  return Promise.all(
    rows.map(async (row) => toView(row, await recipientCounts(row.id))),
  );
}

const CAMPAIGN_STATUS_FROM_DB: Record<string, Campaign["status"]> = {
  DRAFT: "draft",
  SCHEDULED: "scheduled",
  SENDING: "sending",
  SENT: "sent",
  COMPLETED: "completed",
  FAILED: "failed",
};

/**
 * Campaign list in the legacy Campaign shape for the admin marketing
 * page. Lives HERE, not in repository.ts: repository is reachable
 * from client bundles (campaign-templates), and this engine pulls
 * nodemailer (node:fs) — importing it from repository broke the
 * client webpack build.
 */
export async function listCampaignsDb(): Promise<Campaign[]> {
  const views = await listCampaignViews(50);
  return views.map((v) => ({
    id: v.id,
    channel: v.channel,
    segmentRef: v.segmentRef,
    templateKey: v.templateKey,
    messageText: v.messageText,
    scheduledAt: v.scheduledAt,
    recipientCount: v.totalRecipients,
    queuedCount: v.queuedCount,
    sentCount: v.sentCount,
    deliveredCount: v.deliveredCount,
    failedCount: v.failedCount,
    skippedCount: v.skippedCount,
    partial: v.partial,
    costEstimatePoisha: v.costEstimatePoisha,
    status: CAMPAIGN_STATUS_FROM_DB[v.status] ?? "draft",
  }));
}

/**
 * Create a campaign + recipient rows. Nothing is sent here: status
 * is SCHEDULED when scheduledAt is given, else DRAFT (the send
 * endpoint / processDueCampaigns dispatches). Recipient rows are
 * the snapshot — consent is re-checked again at dispatch.
 */
export async function createBulkCampaign(
  input: CreateBulkCampaignInput,
): Promise<{ campaign: CampaignView; preview: AudiencePreview }> {
  const messageText = input.messageText.trim();
  if (messageText === "" && input.channel !== "whatsapp") {
    throw new BulkSendError("MESSAGE_REQUIRED", "Message text is required.");
  }
  const { ids, segmentId, label } = await baseAudienceIds(input.audience);
  if (ids.length > MAX_RECIPIENT_ROWS) {
    throw new BulkSendError(
      "AUDIENCE_TOO_LARGE",
      `Audience has ${ids.length} customers; the per-campaign cap is ${MAX_RECIPIENT_ROWS}. Split it with a segment.`,
    );
  }
  const classified = await classifyAudience(input.channel, ids);

  const templateKey =
    input.channel === "whatsapp" && input.templateRef
      ? `${input.templateRef.trim()}@${(input.templateLanguage ?? "bn").trim() || "bn"}`
      : (input.templateRef?.trim() ?? "");

  let costEstimatePoisha: number | null = null;
  if (input.channel === "sms") {
    const storeName = await getSetting("general.store_name").catch(() => null);
    costEstimatePoisha = estimateSmsCost({
      messageText,
      recipientCount: classified.queued.length,
      pricePerSegmentPoisha: input.pricePerSegmentPoisha ?? null,
      storeName: storeName ?? undefined,
    }).costEstimatePoisha;
  }

  const campaign = await prisma.campaign.create({
    data: {
      channel: CHANNEL_TO_DB[input.channel] as never,
      segmentRef: label,
      segmentId,
      templateKey: templateKey === "" ? null : templateKey,
      messageText: messageText === "" ? null : messageText,
      scheduledAt: input.scheduledAt ?? null,
      status: input.scheduledAt ? "SCHEDULED" : "DRAFT",
      costEstimatePoisha,
      totalRecipients: classified.queued.length + classified.skipped.length,
      skippedCount: classified.skipped.length,
      createdById: input.createdById,
    },
  });

  const recipientRows = [
    ...classified.queued.map((c) => ({
      campaignId: campaign.id,
      customerId: c.id,
      phone: input.channel === "email" ? null : c.phone,
      email: input.channel === "email" ? c.email : null,
      status: "queued",
    })),
    ...classified.skipped.map((s) => ({
      campaignId: campaign.id,
      customerId: s.customer?.id ?? null,
      phone:
        s.customer && input.channel !== "email" && REAL_BD_PHONE.test(s.customer.phone)
          ? s.customer.phone
          : null,
      email: s.customer && input.channel === "email" ? s.customer.email : null,
      status: "skipped",
      error: s.missingId ? `${s.reason}:${s.missingId}` : s.reason,
    })),
  ];
  // Chunked createMany; @@unique([campaignId, customerId]) is the
  // dedupe backstop (ids were already de-duped above).
  for (let i = 0; i < recipientRows.length; i += 1000) {
    await prisma.campaignRecipient.createMany({
      data: recipientRows.slice(i, i + 1000),
      skipDuplicates: true,
    });
  }

  const counts = await recipientCounts(campaign.id);
  await prisma.campaign.update({
    where: { id: campaign.id },
    data: { totalRecipients: counts.total, skippedCount: counts.skipped },
  });
  const fresh = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
  return {
    campaign: toView(fresh, counts),
    preview: {
      audienceCount: ids.length,
      reachableCount: classified.queued.length,
      skippedByReason: classified.skippedByReason,
      label,
      sampleName:
        classified.queued.find((c) => c.name?.trim())?.name?.trim() || null,
      storeName: await resolveStoreName("bn"),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Provider senders (real resolvers only)                              */
/* ------------------------------------------------------------------ */

export interface SendOneInput {
  channel: BulkChannel;
  /** Null for admin test-sends (no customer, no consent gate, no
   *  unsubscribe footer — labelled test by the caller). */
  customer: { id: string; name: string; locale: string } | null;
  phone: string | null;
  email: string | null;
  messageText: string;
  /** Email subject / push title / WhatsApp "template@language"
   *  (empty = WhatsApp free-form text, 24h-window only). */
  templateRef: string;
  storeName: string;
  /** Idempotency anchor (campaign recipient id / birthday code). */
  idempotencyKey?: string;
}

export type SendOneResult =
  | { ok: true; providerRef: string }
  | { ok: false; kind: "failed" | "skipped"; error: string };

interface ChannelSender {
  configured: boolean;
  /** Why not, naming Settings keys only — never values. */
  notConfiguredReason: string | null;
  send(input: SendOneInput): Promise<SendOneResult>;
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
}

async function prepareSender(channel: BulkChannel): Promise<ChannelSender> {
  switch (channel) {
    case "sms": {
      const [{ resolveConfiguredSmsProvider }, settings] = await Promise.all([
        import("@/integrations/sms-resolver"),
        import("@/lib/settings"),
      ]);
      const resolved = await resolveConfiguredSmsProvider({
        getSetting: (key) => settings.getSetting(key),
        getProviderSecrets: (provider) =>
          settings.getIntegrationConfigWithSecrets("sms", provider),
      }).catch(() => null);
      if (!resolved) {
        return {
          configured: false,
          notConfiguredReason:
            "provider_not_configured: no SMS provider is enabled with credentials in Admin Settings (sms.*)",
          send: async () => ({
            ok: false,
            kind: "failed",
            error:
              "provider_not_configured: no SMS provider is enabled with credentials in Admin Settings (sms.*)",
          }),
        };
      }
      return {
        configured: true,
        notConfiguredReason: null,
        send: async (input) => {
          if (!input.phone) {
            return { ok: false, kind: "skipped", error: SKIP_REASONS.noPhone };
          }
          let body = renderMessageVariables(input.messageText, {
            name: input.customer?.name?.trim() || "ক্রেতা",
            store: input.storeName,
          });
          if (input.customer) {
            const url = await ensureUnsubscribeUrl(input.customer.id).catch(() => null);
            if (url) body = `${body}\n${smsOptOutText(input.customer.locale, url)}`;
          }
          try {
            const result = await resolved.provider.send({
              toPhone: input.phone,
              message: body,
              templateKey: "bulk-campaign",
              orderId: null,
            });
            if (result.status === "failed") {
              return { ok: false, kind: "failed", error: "provider reported failed" };
            }
            return { ok: true, providerRef: `${resolved.providerName}:${result.messageId}` };
          } catch (error) {
            return { ok: false, kind: "failed", error: errorText(error) };
          }
        },
      };
    }
    case "email": {
      const { loadEmailTransport } = await import("@/email/config");
      const transport = await loadEmailTransport();
      if (!transport.configured) {
        const reason = `provider_not_configured: email transport not configured (${transport.reason})`;
        return {
          configured: false,
          notConfiguredReason: reason,
          send: async () => ({ ok: false, kind: "failed", error: reason }),
        };
      }
      return {
        configured: true,
        notConfiguredReason: null,
        send: async (input) => {
          if (!input.email) {
            return { ok: false, kind: "skipped", error: SKIP_REASONS.noEmail };
          }
          const name = input.customer?.name?.trim() || "ক্রেতা";
          let body = renderMessageVariables(input.messageText, {
            name,
            store: input.storeName,
          });
          if (input.customer) {
            const url = await ensureUnsubscribeUrl(input.customer.id).catch(() => null);
            if (url) body += emailUnsubscribeFooter(input.customer.locale, url);
          }
          const subject =
            renderMessageVariables(input.templateRef, { name, store: input.storeName }).trim() ||
            input.storeName;
          try {
            const result = await transport.provider.send({
              to: input.email,
              subject,
              body,
              templateKey: "bulk-campaign",
              orderId: null,
              ...(input.idempotencyKey
                ? { idempotencyKey: `bulk-${input.idempotencyKey}` }
                : {}),
            });
            if (result.status === "failed") {
              return { ok: false, kind: "failed", error: "provider reported failed" };
            }
            return {
              ok: true,
              providerRef: `${transport.providerName}:${result.messageId}`,
            };
          } catch (error) {
            return { ok: false, kind: "failed", error: errorText(error) };
          }
        },
      };
    }
    case "whatsapp": {
      const { resolveMetaChannel } = await import("@/inbox/send");
      const resolved = await resolveMetaChannel("WHATSAPP").catch(() => null);
      if (!resolved?.configured) {
        const missing = resolved?.missingFields.join(", ") ?? "meta.whatsapp_*";
        const reason = `provider_not_configured: WhatsApp channel not configured (missing: ${missing})`;
        return {
          configured: false,
          notConfiguredReason: reason,
          send: async () => ({ ok: false, kind: "failed", error: reason }),
        };
      }
      return {
        configured: true,
        notConfiguredReason: null,
        send: async (input) => {
          if (!input.phone) {
            return { ok: false, kind: "skipped", error: SKIP_REASONS.noPhone };
          }
          const waId = input.phone.replace(/\D/g, "");
          const name = input.customer?.name?.trim() || "ক্রেতা";
          try {
            if (input.templateRef.trim() !== "") {
              // Approved-template mode: works outside the 24h window.
              // {{1}} = customer name, {{2}} = store name; further
              // variables repeat the store name (documented mapping).
              const [templateName, language] = input.templateRef.split("@");
              const { getWaTemplateDb, sendWaTemplateMessage } = await import(
                "@/inbox/templates"
              );
              const template = await getWaTemplateDb(
                (templateName ?? "").trim(),
                (language ?? "bn").trim() || "bn",
              );
              if (!template) {
                return {
                  ok: false,
                  kind: "failed",
                  error: `template_not_found: "${templateName}" (${language ?? "bn"}) is not in the template registry — sync from Meta first`,
                };
              }
              if (template.status !== "APPROVED") {
                return {
                  ok: false,
                  kind: "failed",
                  error: `template_not_approved: "${template.name}" is ${template.status}, not APPROVED`,
                };
              }
              const variables = Array.from({ length: template.variableCount }, (_, i) =>
                i === 0 ? name : input.storeName,
              );
              // Find-or-create the inbox conversation so the outbound
              // template lands in the customer's thread like any
              // staff send (unique [channel, externalThreadId]).
              const conversation = await prisma.inboxConversation.upsert({
                where: {
                  channel_externalThreadId: { channel: "WHATSAPP", externalThreadId: waId },
                },
                create: {
                  channel: "WHATSAPP",
                  externalThreadId: waId,
                  customerName: input.customer?.name ?? null,
                  customerPhoneMasked: maskPhone(input.phone),
                  customerId: input.customer?.id ?? null,
                },
                update: {},
                select: { id: true, lastInboundAt: true },
              });
              const sent = await sendWaTemplateMessage({
                conversation: {
                  id: conversation.id,
                  channel: "WHATSAPP",
                  externalThreadId: waId,
                  lastInboundAt: conversation.lastInboundAt,
                },
                templateName: template.name,
                language: template.language,
                variables,
              });
              return { ok: true, providerRef: `whatsapp:${sent.platformMessageId}` };
            }
            // Free-form text: Meta only delivers inside the customer's
            // 24h window; outside it the provider error is recorded
            // verbatim per recipient.
            const { sendMetaTextMessage } = await import("@/inbox/send");
            const sent = await sendMetaTextMessage({
              resolved,
              recipientId: waId,
              text: renderMessageVariables(input.messageText, {
                name,
                store: input.storeName,
              }),
            });
            return { ok: true, providerRef: `whatsapp:${sent.platformMessageId}` };
          } catch (error) {
            return { ok: false, kind: "failed", error: errorText(error) };
          }
        },
      };
    }
    case "push": {
      const { isPushConfigured, sendPushToCustomer } = await import(
        "@/platform/push-server"
      );
      const configured = await isPushConfigured().catch(() => false);
      if (!configured) {
        const reason =
          "provider_not_configured: web push VAPID keys not set (Admin Settings notification.web_push.*)";
        return {
          configured: false,
          notConfiguredReason: reason,
          send: async () => ({ ok: false, kind: "failed", error: reason }),
        };
      }
      return {
        configured: true,
        notConfiguredReason: null,
        send: async (input) => {
          if (!input.customer) {
            return {
              ok: false,
              kind: "skipped",
              error: "push test-send needs a customer subscription",
            };
          }
          const name = input.customer.name?.trim() || "ক্রেতা";
          const result = await sendPushToCustomer(input.customer.id, {
            title:
              renderMessageVariables(input.templateRef, {
                name,
                store: input.storeName,
              }).trim() || input.storeName,
            body: renderMessageVariables(input.messageText, {
              name,
              store: input.storeName,
            }),
            url: "/",
            icon: "/icons/icon-192.png",
            tag: "bulk-campaign",
          });
          if (result.notConfigured) {
            return {
              ok: false,
              kind: "failed",
              error:
                "provider_not_configured: web push VAPID keys not set (Admin Settings notification.web_push.*)",
            };
          }
          if (result.attempted === 0) {
            return { ok: false, kind: "skipped", error: SKIP_REASONS.noPushSubscription };
          }
          if (result.delivered === 0) {
            return {
              ok: false,
              kind: "failed",
              error: `push service rejected all ${result.attempted} subscription(s)`,
            };
          }
          return {
            ok: true,
            providerRef: `webpush:${result.delivered}/${result.attempted} devices`,
          };
        },
      };
    }
  }
}

/** Channel configuration state for the admin UI (key names only). */
export async function channelProviderStatus(): Promise<
  Record<BulkChannel, { configured: boolean; reason: string | null }>
> {
  const entries = await Promise.all(
    BULK_CHANNELS.map(async (channel) => {
      const sender = await prepareSender(channel).catch(() => null);
      return [
        channel,
        {
          configured: sender?.configured ?? false,
          reason: sender?.notConfiguredReason ?? "provider check failed",
        },
      ] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<
    BulkChannel,
    { configured: boolean; reason: string | null }
  >;
}

async function resolveStoreName(locale: string): Promise<string> {
  const raw = await getSetting("general.store_name").catch(() => null);
  return displayStoreName(raw, locale === "en" ? "en" : "bn");
}

/**
 * Single-message seam (admin test-send, birthday notification).
 * Consent is the CALLER's gate here — campaign dispatch re-checks it
 * per batch; birthday checks before calling; test-send targets the
 * admin's own address and is labelled test by the route.
 */
export async function sendSingleMessage(
  input: Omit<SendOneInput, "storeName"> & { storeName?: string },
): Promise<SendOneResult> {
  const sender = await prepareSender(input.channel);
  const storeName =
    input.storeName ?? (await resolveStoreName(input.customer?.locale ?? "bn"));
  return sender.send({ ...input, storeName });
}

/* ------------------------------------------------------------------ */
/* Dispatcher                                                          */
/* ------------------------------------------------------------------ */

export interface ProcessOptions {
  /** Max recipients attempted in this run (default 200, cap 1000). */
  batchSize?: number;
  /** Parallel provider calls (default 5, cap 20). */
  concurrency?: number;
  /** Pause between provider calls per worker (default 100ms). */
  delayMs?: number;
  now?: Date;
}

export interface ProcessResult {
  campaign: CampaignView;
  /** Recipients attempted in this run. */
  attempted: number;
  /** True when another processor holds the claim — nothing sent. */
  alreadySending: boolean;
  /** Provider state when dispatch ran (null when not attempted). */
  providerConfigured: boolean | null;
  providerReason: string | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Dispatch one bounded batch of a campaign. Idempotent + resumable:
 * sent/failed/skipped rows are never re-attempted (retry-failed is
 * the explicit requeue), and the CAS claim stops double dispatch.
 */
export async function processCampaign(
  campaignId: string,
  opts: ProcessOptions = {},
): Promise<ProcessResult> {
  const now = opts.now ?? new Date();
  const batchSize = Math.min(
    Math.max(Math.floor(opts.batchSize ?? DEFAULT_BATCH_SIZE) || DEFAULT_BATCH_SIZE, 1),
    MAX_BATCH_SIZE,
  );
  const concurrency = Math.min(
    Math.max(Math.floor(opts.concurrency ?? DEFAULT_CONCURRENCY) || DEFAULT_CONCURRENCY, 1),
    20,
  );
  const delayMs = Math.min(Math.max(opts.delayMs ?? DEFAULT_DELAY_MS, 0), 5_000);

  const existing = await prisma.campaign.findFirst({
    where: { id: campaignId, deletedAt: null },
  });
  if (!existing) throw new BulkSendError("CAMPAIGN_NOT_FOUND", "Campaign not found.");
  if (existing.status === "SENT" || existing.status === "COMPLETED") {
    return {
      campaign: toView(existing, await recipientCounts(campaignId)),
      attempted: 0,
      alreadySending: false,
      providerConfigured: null,
      providerReason: null,
    };
  }

  // CLAIM (CAS): flip to SENDING only from a dispatchable state, or
  // reclaim a stale SENDING lease (crashed run). A fresh SENDING
  // means another processor owns it — send nothing.
  const staleBefore = new Date(now.getTime() - CLAIM_LEASE_MS);
  const claimed = await prisma.campaign.updateMany({
    where: {
      id: campaignId,
      deletedAt: null,
      OR: [
        { status: { in: ["DRAFT", "SCHEDULED", "FAILED"] } },
        { status: "SENDING", startedAt: { lt: staleBefore } },
        { status: "SENDING", startedAt: null },
      ],
    },
    data: { status: "SENDING", startedAt: now, finishedAt: null },
  });
  if (claimed.count === 0) {
    const current = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
    return {
      campaign: toView(current, await recipientCounts(campaignId)),
      attempted: 0,
      alreadySending: current.status === "SENDING",
      providerConfigured: null,
      providerReason: null,
    };
  }
  // Reclaim cleanup: rows a crashed run left mid-flight go back to
  // queued (the single in-flight provider call may duplicate).
  await prisma.campaignRecipient.updateMany({
    where: { campaignId, status: "sending" },
    data: { status: "queued" },
  });

  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  const channel = channelFromDb(campaign.channel);
  const sender = await prepareSender(channel);
  const storeName = await resolveStoreName("bn");

  const batch = await prisma.campaignRecipient.findMany({
    where: { campaignId, status: "queued" },
    orderBy: { createdAt: "asc" },
    take: batchSize,
  });

  // Consent re-check at send time (per batch): an opt-out, block or
  // deletion since create flips the row to skipped with the reason.
  const customerIds = batch
    .map((r) => r.customerId)
    .filter((id): id is string => id !== null);
  const customers =
    customerIds.length > 0
      ? await prisma.customer.findMany({
          where: { id: { in: customerIds } },
          select: CUSTOMER_SELECT,
        })
      : [];
  const customerById = new Map(customers.map((c) => [c.id, c as CustomerRow]));

  let attempted = 0;
  const queue = [...batch];
  async function worker(): Promise<void> {
    for (;;) {
      const recipient = queue.shift();
      if (!recipient) return;
      const customer = recipient.customerId
        ? customerById.get(recipient.customerId)
        : undefined;
      if (recipient.customerId && !customer) {
        await prisma.campaignRecipient.updateMany({
          where: { id: recipient.id, status: "queued" },
          data: { status: "skipped", error: SKIP_REASONS.deletedOrMerged },
        });
        continue;
      }
      if (customer) {
        const reason = unreachableReason(customer, channel);
        if (reason !== null) {
          await prisma.campaignRecipient.updateMany({
            where: { id: recipient.id, status: "queued" },
            data: { status: "skipped", error: reason },
          });
          continue;
        }
      }
      // Flip to sending BEFORE the provider call (crash visibility).
      const flip = await prisma.campaignRecipient.updateMany({
        where: { id: recipient.id, status: "queued" },
        data: { status: "sending" },
      });
      if (flip.count === 0) continue; // another run took it
      attempted += 1;
      const result = await sender.send({
        channel,
        customer: customer
          ? { id: customer.id, name: customer.name, locale: customer.locale }
          : null,
        phone: recipient.phone ?? customer?.phone ?? null,
        email: recipient.email ?? customer?.email ?? null,
        messageText: campaign.messageText ?? "",
        templateRef: campaign.templateKey ?? "",
        storeName,
        idempotencyKey: recipient.id,
      });
      await prisma.campaignRecipient.update({
        where: { id: recipient.id },
        data: result.ok
          ? {
              status: "sent",
              providerRef: result.providerRef,
              error: null,
              sentAt: new Date(),
            }
          : { status: result.kind, error: result.error, providerRef: null },
      });
      if (delayMs > 0) await sleep(delayMs);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(queue.length, 1)) }, () => worker()),
  );

  // Fold counters + final status from recipient rows (source of truth).
  const counts = await recipientCounts(campaignId);
  const derived = deriveCampaignStatus(counts);
  const finished = derived !== "SENDING";
  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      // Queued remainder → SCHEDULED due now, so cron / next API call
      // resumes; never strand a campaign in SENDING after a batch.
      status: finished ? derived : "SCHEDULED",
      scheduledAt: finished ? campaign.scheduledAt : now,
      finishedAt: finished ? new Date() : null,
      totalRecipients: counts.total,
      sentCount: counts.sent,
      failedCount: counts.failed,
      skippedCount: counts.skipped,
    },
  });
  const fresh = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  return {
    campaign: toView(fresh, counts),
    attempted,
    alreadySending: false,
    providerConfigured: sender.configured,
    providerReason: sender.notConfiguredReason,
  };
}

/**
 * Cron-callable sweep (W6 wires the schedule): dispatch every due
 * SCHEDULED campaign (and reclaim stale SENDING leases), bounded.
 * Each campaign gets one bounded batch per sweep.
 */
export async function processDueCampaigns(
  opts: ProcessOptions & { maxCampaigns?: number } = {},
): Promise<{ processed: ProcessResult[] }> {
  const now = opts.now ?? new Date();
  const staleBefore = new Date(now.getTime() - CLAIM_LEASE_MS);
  const due = await prisma.campaign.findMany({
    where: {
      deletedAt: null,
      OR: [
        { status: "SCHEDULED", scheduledAt: { lte: now } },
        { status: "SCHEDULED", scheduledAt: null },
        { status: "SENDING", startedAt: { lt: staleBefore } },
      ],
    },
    orderBy: { scheduledAt: "asc" },
    take: Math.min(Math.max(opts.maxCampaigns ?? 10, 1), 50),
    select: { id: true },
  });
  const processed: ProcessResult[] = [];
  for (const row of due) {
    processed.push(await processCampaign(row.id, opts));
  }
  return { processed };
}

/** Explicit requeue of failed rows (e.g. after configuring the
 *  provider), then dispatch one batch. Skipped rows stay skipped —
 *  consent is not retryable. */
export async function retryFailedRecipients(
  campaignId: string,
  opts: ProcessOptions = {},
): Promise<ProcessResult & { requeued: number }> {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, deletedAt: null },
    select: { id: true, status: true },
  });
  if (!campaign) throw new BulkSendError("CAMPAIGN_NOT_FOUND", "Campaign not found.");
  if (campaign.status === "SENDING") {
    const view = await getCampaignView(campaignId);
    return {
      campaign: view as CampaignView,
      attempted: 0,
      alreadySending: true,
      providerConfigured: null,
      providerReason: null,
      requeued: 0,
    };
  }
  const requeued = await prisma.campaignRecipient.updateMany({
    where: { campaignId, status: "failed" },
    data: { status: "queued", error: null },
  });
  if (requeued.count > 0) {
    // SENT/FAILED → SCHEDULED so the claim in processCampaign accepts.
    await prisma.campaign.updateMany({
      where: { id: campaignId, status: { in: ["SENT", "FAILED", "COMPLETED"] } },
      data: { status: "SCHEDULED", scheduledAt: new Date(), finishedAt: null },
    });
  }
  const result = await processCampaign(campaignId, opts);
  return { ...result, requeued: requeued.count };
}

/* ------------------------------------------------------------------ */
/* Recipient detail (masked)                                           */
/* ------------------------------------------------------------------ */

export interface RecipientView {
  id: string;
  customerId: string | null;
  customerName: string | null;
  /** Masked — full phone/email never leave through this view. */
  destinationMasked: string;
  status: string;
  providerRef: string | null;
  error: string | null;
  sentAt: string | null;
}

export async function listCampaignRecipients(
  campaignId: string,
  opts: { status?: string; limit?: number; offset?: number } = {},
): Promise<{ recipients: RecipientView[]; total: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const offset = Math.max(opts.offset ?? 0, 0);
  const where = {
    campaignId,
    ...(opts.status ? { status: opts.status } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.campaignRecipient.findMany({
      where,
      orderBy: { createdAt: "asc" },
      take: limit,
      skip: offset,
    }),
    prisma.campaignRecipient.count({ where }),
  ]);
  const customerIds = rows
    .map((r) => r.customerId)
    .filter((id): id is string => id !== null);
  const names =
    customerIds.length > 0
      ? await prisma.customer.findMany({
          where: { id: { in: customerIds } },
          select: { id: true, name: true },
        })
      : [];
  const nameById = new Map(names.map((n) => [n.id, n.name]));
  return {
    total,
    recipients: rows.map((r) => ({
      id: r.id,
      customerId: r.customerId,
      customerName: r.customerId ? (nameById.get(r.customerId) ?? null) : null,
      destinationMasked: r.email
        ? maskEmail(r.email)
        : r.phone
          ? maskPhone(r.phone)
          : "—",
      status: r.status,
      providerRef: r.providerRef,
      error: r.error,
      sentAt: r.sentAt?.toISOString() ?? null,
    })),
  };
}
