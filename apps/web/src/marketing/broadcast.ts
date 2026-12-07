/**
 * WhatsApp broadcast — ADV-18B (doc 22).
 *
 * Consent reality (verified on disk): there is NO marketing-consent
 * field on Customer and no phone on NewsletterSubscriber. The only
 * recorded marketing opt-in in this codebase is a newsletter
 * subscription (status "subscribed"). The broadcast audience is
 * therefore EXACTLY: newsletter subscribers whose email matches a
 * customer record that has a phone, is not blocked and not deleted.
 * The admin UI states this definition verbatim — nobody outside it
 * is ever messaged, and the matched count is shown before sending.
 *
 * Sending rides the ADV-6 Meta adapter (src/inbox/send.ts):
 * - Channel not configured (no Meta app / WhatsApp token / phone
 *   number id in Settings) -> the campaign is saved with status
 *   NOT_SENT and a reason naming the missing Settings keys. It is
 *   NEVER marked sent.
 * - Configured -> the campaign is CLAIMED first (audit F3b): a
 *   compare-and-swap flip to SENDING on the doc store, so two
 *   concurrent send calls can never both send. A capped
 *   SYNCHRONOUS batch (BROADCAST_BATCH_CAP) of the UNSENT remainder
 *   is attempted; there is no broadcast queue producer in this
 *   codebase (queues are consumer-only for outbound messaging), so
 *   the cap is stated in the UI. Per-recipient results are recorded
 *   ONLY for sends actually attempted, keyed by customerId — a
 *   later send run resumes exactly where the previous one stopped
 *   (PARTIALLY_SENT is resumable, never a dead end), and the
 *   campaign is SENT only when every recipient has a result.
 * - Meta caveat (also shown in the UI): free-form text outside a
 *   customer's 24-hour window is rejected by Meta — production
 *   broadcasts should use approved templates; per-recipient Meta
 *   errors are recorded here verbatim when they happen.
 *
 * Campaign records live in the Setting doc `marketing.broadcasts`.
 */
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  readMarketingDoc,
  writeMarketingDoc,
  prismaMarketingDocStore,
  type MarketingDocStore,
} from "./docs";
import { maskPhone, normalizeBdPhone } from "@/checkout/validation";

export const BROADCASTS_KEY = "marketing.broadcasts";
export const BROADCAST_BATCH_CAP = 50;

export const broadcastRecipientResultSchema = z.object({
  phoneMasked: z.string(),
  status: z.enum(["sent", "failed"]),
  platformMessageId: z.string().optional(),
  error: z.string().optional(),
  /** The audience customer this result belongs to (audit F3b) — the
   *  resume key: a later send run skips every recipient who already
   *  has a result row. Optional because pre-F3b stored rows lack it;
   *  such rows simply do not suppress a re-send. */
  customerId: z.string().optional(),
});

export const broadcastCampaignSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(120),
  message: z.string().min(1).max(2000),
  // SENDING = a send run holds the claim (audit F3b); PARTIALLY_SENT
  // is a RESUMABLE state (some recipients done, remainder pending),
  // not a terminal one. SENT is reached only when every audience
  // recipient has a result row.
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

export async function loadBroadcastsDoc(
  store: MarketingDocStore = prismaMarketingDocStore(),
): Promise<BroadcastsDoc> {
  return readMarketingDoc(store, BROADCASTS_KEY, broadcastsDocSchema, EMPTY_BROADCASTS_DOC);
}

async function saveBroadcastsDoc(store: MarketingDocStore, doc: BroadcastsDoc, actorId: string): Promise<void> {
  await writeMarketingDoc(store, BROADCASTS_KEY, doc, actorId);
}

/* ------------------------------------------------------------------ */
/* Audience                                                            */
/* ------------------------------------------------------------------ */

export interface BroadcastRecipient {
  customerId: string;
  /** Normalised +8801XXXXXXXXX. */
  phone: string;
  /** WhatsApp wa_id (digits only). */
  waId: string;
}

/** The consent-defined audience (see header). Pure DB reads. */
export async function computeBroadcastAudience(): Promise<BroadcastRecipient[]> {
  const { prisma } = await import("@advance-ecommerce/db");
  const subscribers = await prisma.newsletterSubscriber.findMany({
    where: { status: "subscribed" },
    select: { email: true },
  });
  if (subscribers.length === 0) return [];
  const subscribedEmails = new Set(subscribers.map((s) => s.email.toLowerCase()));
  const customers = await prisma.customer.findMany({
    where: { email: { not: null }, blocked: false, deletedAt: null },
    select: { id: true, phone: true, email: true },
  });
  const recipients: BroadcastRecipient[] = [];
  const seenPhones = new Set<string>();
  for (const customer of customers) {
    if (customer.email === null || !subscribedEmails.has(customer.email.toLowerCase())) continue;
    const phone = normalizeBdPhone(customer.phone);
    if (phone === null || seenPhones.has(phone)) continue;
    seenPhones.add(phone);
    recipients.push({ customerId: customer.id, phone, waId: phone.replace(/\D/g, "") });
  }
  return recipients;
}

/* ------------------------------------------------------------------ */
/* Campaign lifecycle                                                  */
/* ------------------------------------------------------------------ */

export async function createCampaign(
  store: MarketingDocStore,
  input: { title: string; message: string },
  actorId: string,
  now: Date = new Date(),
): Promise<BroadcastCampaign> {
  const audience = await computeBroadcastAudience();
  const campaign: BroadcastCampaign = {
    id: randomUUID(),
    title: input.title,
    message: input.message,
    status: "DRAFT",
    audienceCount: audience.length,
    attemptedCount: 0,
    results: [],
    createdAt: now.toISOString(),
    createdById: actorId,
  };
  const doc = await loadBroadcastsDoc(store);
  await saveBroadcastsDoc(store, { version: 1, campaigns: [campaign, ...doc.campaigns].slice(0, 100) }, actorId);
  return campaign;
}

export interface BroadcastChannelStatus {
  configured: boolean;
  /** Missing Settings keys (names only), e.g. meta.whatsapp_access_token. */
  missingSettings: string[];
}

export async function getBroadcastChannelStatus(): Promise<BroadcastChannelStatus> {
  const { resolveMetaChannel } = await import("@/inbox/send");
  const resolved = await resolveMetaChannel("WHATSAPP");
  return {
    configured: resolved.configured,
    // missingFields already carry full Setting key names
    // (e.g. "meta.whatsapp_access_token").
    missingSettings: [...resolved.missingFields],
  };
}

export type SendCampaignResult =
  | { ok: true; campaign: BroadcastCampaign }
  | { ok: false; code: "NOT_FOUND" | "ALREADY_SENT" | "ALREADY_SENDING"; message: string };

/** Load the broadcasts doc WITH its raw stored string — the send
 *  claim's compare-and-swap needs the exact bytes it read. Parse
 *  semantics mirror readMarketingDoc (any problem degrades to the
 *  empty doc). */
async function loadBroadcastsDocRaw(
  store: MarketingDocStore,
): Promise<{ doc: BroadcastsDoc; raw: string | null }> {
  const raw = await store.read(BROADCASTS_KEY);
  if (raw === null || raw.trim() === "") return { doc: EMPTY_BROADCASTS_DOC, raw };
  try {
    const parsed = broadcastsDocSchema.safeParse(JSON.parse(raw));
    return { doc: parsed.success ? parsed.data : EMPTY_BROADCASTS_DOC, raw };
  } catch {
    return { doc: EMPTY_BROADCASTS_DOC, raw };
  }
}

export async function sendCampaign(
  store: MarketingDocStore,
  campaignId: string,
  actorId: string,
  now: Date = new Date(),
): Promise<SendCampaignResult> {
  const { doc, raw } = await loadBroadcastsDocRaw(store);
  const campaign = doc.campaigns.find((c) => c.id === campaignId);
  if (campaign === undefined) return { ok: false, code: "NOT_FOUND", message: "ক্যাম্পেইন পাওয়া যায়নি।" };
  if (campaign.status === "SENT") {
    return { ok: false, code: "ALREADY_SENT", message: "এই ক্যাম্পেইন ইতিমধ্যে সবার কাছে পাঠানো হয়েছে — পুনরায় পাঠানো যাবে না।" };
  }
  if (campaign.status === "SENDING") {
    return { ok: false, code: "ALREADY_SENDING", message: "এই ক্যাম্পেইন এখন পাঠানো হচ্ছে — শেষ হলে আবার চেষ্টা করুন।" };
  }

  const { resolveMetaChannel, sendMetaTextMessage } = await import("@/inbox/send");
  const resolved = await resolveMetaChannel("WHATSAPP");

  const persist = async (updated: BroadcastCampaign): Promise<BroadcastCampaign> => {
    const fresh = await loadBroadcastsDoc(store);
    await saveBroadcastsDoc(
      store,
      { version: 1, campaigns: fresh.campaigns.map((c) => (c.id === updated.id ? updated : c)) },
      actorId,
    );
    return updated;
  };

  if (!resolved.configured) {
    // Honest NOT_SENT: nothing was attempted, nothing is claimed.
    // Prior partial progress (results from an earlier configured
    // run) is preserved and keeps the campaign resumable instead of
    // being wiped back to a virgin NOT_SENT.
    const hasProgress = campaign.results.length > 0;
    const updated: BroadcastCampaign = {
      ...campaign,
      status: hasProgress ? "PARTIALLY_SENT" : "NOT_SENT",
      notSentReason: `WhatsApp চ্যানেল কনফিগার করা নেই — Settings-এ এই কীগুলো দিন: ${resolved.missingFields.join(", ")}`,
      attemptedCount: hasProgress ? campaign.attemptedCount : 0,
      results: hasProgress ? campaign.results : [],
      sentAt: hasProgress ? campaign.sentAt : undefined,
    };
    return { ok: true, campaign: await persist(updated) };
  }

  // CLAIM (audit F3b): flip the campaign to SENDING with a
  // compare-and-swap on the raw doc, so a concurrent send call —
  // in this or any other process — loses here instead of
  // double-sending. Stores without CAS (single-process test seams)
  // fall back to a plain write; the Prisma store always has CAS.
  const claimed: BroadcastCampaign = { ...campaign, status: "SENDING" };
  const claimedDoc: BroadcastsDoc = {
    version: 1,
    campaigns: doc.campaigns.map((c) => (c.id === campaign.id ? claimed : c)),
  };
  if (store.writeIfCurrent !== undefined) {
    const landed = await store.writeIfCurrent(BROADCASTS_KEY, raw, JSON.stringify(claimedDoc), actorId);
    if (!landed) {
      // Someone else touched the doc between our read and claim:
      // re-read once and report the campaign's true state.
      const fresh = await loadBroadcastsDoc(store);
      const current = fresh.campaigns.find((c) => c.id === campaignId);
      if (current?.status === "SENT") {
        return { ok: false, code: "ALREADY_SENT", message: "এই ক্যাম্পেইন ইতিমধ্যে সবার কাছে পাঠানো হয়েছে — পুনরায় পাঠানো যাবে না।" };
      }
      return { ok: false, code: "ALREADY_SENDING", message: "এই ক্যাম্পেইন এখন পাঠানো হচ্ছে — শেষ হলে আবার চেষ্টা করুন।" };
    }
  } else {
    await saveBroadcastsDoc(store, claimedDoc, actorId);
  }

  // A definite binding for the closures below — TS does not carry
  // the undefined-narrowing of `campaign` into nested functions.
  const found: BroadcastCampaign = campaign;
  try {
    return await runClaimedSend();
  } catch (error) {
    // The claim must never strand the campaign in SENDING: roll it
    // back to its pre-claim status (best-effort) and rethrow, so the
    // caller sees the failure and a later run can resume.
    try {
      await persist(found);
    } catch {
      // rollback is best-effort; the original error is the story
    }
    throw error;
  }

  async function runClaimedSend(): Promise<SendCampaignResult> {
  const audience = await computeBroadcastAudience();
  // Resume: recipients who already have a result row (from an
  // earlier partial run) are DONE and are never re-sent.
  const doneCustomerIds = new Set(
    found.results.map((r) => r.customerId).filter((id): id is string => id !== undefined),
  );
  const remaining = audience.filter((r) => !doneCustomerIds.has(r.customerId));
  const batch = remaining.slice(0, BROADCAST_BATCH_CAP);
  const newResults: BroadcastCampaign["results"] = [];
  for (const recipient of batch) {
    try {
      const sent = await sendMetaTextMessage({
        resolved,
        recipientId: recipient.waId,
        text: found.message,
      });
      newResults.push({
        phoneMasked: maskPhone(recipient.phone),
        status: "sent",
        platformMessageId: sent.platformMessageId,
        customerId: recipient.customerId,
      });
    } catch (error) {
      newResults.push({
        phoneMasked: maskPhone(recipient.phone),
        status: "failed",
        error: error instanceof Error ? error.message : "send failed",
        customerId: recipient.customerId,
      });
    }
  }
  const results = [...found.results, ...newResults];
  const sentTotal = results.filter((r) => r.status === "sent").length;
  const remainder = audience.length - results.length;
  const updated: BroadcastCampaign = {
    ...found,
    // SENT only when EVERY audience recipient has a result row;
    // a fully-attempted run with zero successes is FAILED (terminal
    // — everyone was tried); anything in between stays resumable.
    status:
      results.length === 0
        ? "NOT_SENT"
        : remainder > 0
          ? "PARTIALLY_SENT"
          : sentTotal > 0
            ? "SENT"
            : "FAILED",
    notSentReason:
      results.length === 0
        ? "অডিয়েন্সে পাঠানোর মতো কেউ নেই (সাবস্ক্রাইব করা ও ফোন-সহ কাস্টমার শূন্য)।"
        : undefined,
    note:
      remainder > 0
        ? `ব্যাচ সীমা ${BROADCAST_BATCH_CAP}: এই রানে ${batch.length} জনকে চেষ্টা করা হয়েছে; বাকি ${remainder} জনকে পাঠাতে আবার "পাঠান" চাপুন — আগের ${results.length} জনকে আবার পাঠানো হবে না।`
        : undefined,
    audienceCount: audience.length,
    attemptedCount: results.length,
    results,
    sentAt: results.length > 0 ? now.toISOString() : found.sentAt,
  };
  return { ok: true, campaign: await persist(updated) };
  }
}
