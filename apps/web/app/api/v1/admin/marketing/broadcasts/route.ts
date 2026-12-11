import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { z } from "zod";
import { marketingMechanicsEnabled, prismaMarketingDocStore } from "@/marketing/docs";
import {
  broadcastAudienceCounts,
  createCampaign,
  getBroadcastChannelStatus,
  listBroadcasts,
} from "@/marketing/broadcast";
import { campaignError, requireBulkSend, requireCampaignView } from "@/marketing/campaign-http";
import { writeAudit } from "@/lib/audit";

/**
 * WhatsApp broadcasts — CRM W5: thin wrapper over the bulk-send
 * engine (Campaign rows, channel WHATSAPP). Audience = WhatsApp-
 * consented customers (all / segment / newsletter-matched option),
 * approved template or free-form (24h window), batched + resumable
 * dispatch, per-recipient status. Legacy doc campaigns list
 * read-only. Flag: module.marketing_mechanics (as before); view =
 * marketing.campaign OR marketing.bulk_send, create =
 * marketing.bulk_send.
 */
export const dynamic = "force-dynamic";

function locked() {
  return NextResponse.json(
    { error: { code: "FEATURE_LOCKED", message: "Marketing mechanics module is locked for this install." } },
    { status: 403 },
  );
}

const createSchema = z.object({
  title: z.string().min(1).max(120),
  message: z.string().max(4000).default(""),
  audience: z.enum(["all-consented", "newsletter", "segment"]).default("all-consented"),
  segmentId: z.string().min(1).nullable().default(null),
  templateName: z.string().max(512).nullable().default(null),
  templateLanguage: z.string().max(10).nullable().default(null),
});

/** GET — broadcasts + live audience counts + WhatsApp channel state
 *  + approved-template registry (names/status only). */
export async function GET() {
  await ensureDbFeatureFlags().catch(() => {});
  const auth = await requireCampaignView();
  if (!auth.ok) return auth.response;
  if (!marketingMechanicsEnabled()) return locked();
  try {
    const [campaigns, counts, channel, templates] = await Promise.all([
      listBroadcasts(prismaMarketingDocStore()),
      broadcastAudienceCounts(),
      getBroadcastChannelStatus(),
      import("@/inbox/templates")
        .then((m) => m.listWaTemplatesDb())
        .catch(() => []),
    ]);
    return NextResponse.json({
      data: {
        campaigns,
        audienceCount: counts.allConsented,
        audienceCounts: counts,
        channel,
        templates: templates.map((t) => ({
          name: t.name,
          language: t.language,
          category: t.category,
          status: t.status,
          variableCount: t.variableCount,
          bodyText: t.bodyText,
        })),
      },
      meta: {
        dispatch: "bulk-send",
        audienceDefinition:
          "Customers who consented on WhatsApp (marketingConsentWhatsapp), reachable, not blocked/deleted. Newsletter-matched is one audience option; WhatsApp consent still applies.",
      },
    });
  } catch (error) {
    return campaignError(error);
  }
}

/** POST — create a DRAFT broadcast (nothing is sent here). */
export async function POST(req: Request) {
  await ensureDbFeatureFlags().catch(() => {});
  const auth = await requireBulkSend();
  if (!auth.ok) return auth.response;
  if (!marketingMechanicsEnabled()) return locked();
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Title is required." } },
      { status: 400 },
    );
  }
  if (!parsed.data.templateName && parsed.data.message.trim() === "") {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "A message or an approved template is required.",
        },
      },
      { status: 400 },
    );
  }
  if (parsed.data.audience === "segment" && !parsed.data.segmentId) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "segmentId is required." } },
      { status: 400 },
    );
  }
  try {
    const campaign = await createCampaign(
      prismaMarketingDocStore(),
      parsed.data,
      auth.userId,
    );
    await writeAudit({
      actorId: auth.userId,
      action: "marketing.broadcast.create",
      entityType: "Campaign",
      entityId: campaign.id,
      afterJson: {
        title: campaign.title,
        audienceKind: campaign.audienceKind,
        templateName: campaign.templateName,
        audienceCount: campaign.audienceCount,
        queuedCount: campaign.queuedCount,
        skippedCount: campaign.skippedCount,
      },
    });
    return NextResponse.json({ data: { campaign } }, { status: 201 });
  } catch (error) {
    return campaignError(error);
  }
}
