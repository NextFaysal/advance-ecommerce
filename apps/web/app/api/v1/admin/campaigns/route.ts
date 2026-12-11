import { NextResponse } from "next/server";
import { createCampaignSchema } from "@/marketing/service";
import {
  channelProviderStatus,
  createBulkCampaign,
  estimateSmsCost,
  listCampaignViews,
  processCampaign,
} from "@/marketing/bulk-send";
import { campaignError, requireBulkSend, requireCampaignView } from "@/marketing/campaign-http";
import { writeAudit } from "@/lib/audit";

/**
 * Bulk campaigns — CRM programme W5 (audit §3 closed: the campaign
 * actually sends; sends:"not-wired" is gone).
 *
 * GET  list with recipient-fold counters + per-channel provider
 *      configuration state (marketing.campaign OR marketing.bulk_send).
 * POST create (marketing.bulk_send): resolves the audience through
 *      the segment engine with channel consent enforcement, writes
 *      Campaign + CampaignRecipient rows (queued / skipped-with-
 *      reason). sendNow dispatches one bounded batch immediately;
 *      scheduledAt in the future waits for processDueCampaigns
 *      (cron) or a manual send. Nothing is claimed sent that the
 *      provider did not accept.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireCampaignView();
  if (!auth.ok) return auth.response;
  try {
    const [campaigns, providers, waTemplates] = await Promise.all([
      listCampaignViews(50),
      channelProviderStatus(),
      import("@/inbox/templates")
        .then((m) => m.listWaTemplatesDb())
        .catch(() => []),
    ]);
    // Segment picker options ride along (the segments API itself is
    // customers.view-gated; a bulk sender only needs id + name here).
    const { prisma } = await import("@advance-ecommerce/db");
    const segments = await prisma.customerSegment
      .findMany({ orderBy: { updatedAt: "desc" }, take: 100, select: { id: true, name: true } })
      .catch(() => []);
    return NextResponse.json({
      data: {
        campaigns,
        providers,
        segments,
        waTemplates: waTemplates.map((t) => ({
          name: t.name,
          language: t.language,
          category: t.category,
          status: t.status,
          variableCount: t.variableCount,
          bodyText: t.bodyText,
        })),
      },
      meta: { persistence: "database", dispatch: "bulk-send" },
    });
  } catch (error) {
    return campaignError(error);
  }
}

export async function POST(req: Request) {
  const auth = await requireBulkSend();
  if (!auth.ok) return auth.response;
  const parsed = createCampaignSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_INPUT",
          message: "Invalid campaign.",
          details: parsed.error.issues,
        },
      },
      { status: 400 },
    );
  }
  const input = parsed.data;
  if (input.channel !== "whatsapp" && input.messageText.trim() === "") {
    return NextResponse.json(
      { error: { code: "MESSAGE_REQUIRED", message: "Message text is required." } },
      { status: 400 },
    );
  }
  if (input.channel === "whatsapp" && !input.templateRef && input.messageText.trim() === "") {
    return NextResponse.json(
      {
        error: {
          code: "MESSAGE_REQUIRED",
          message: "WhatsApp needs an approved template or a free-form message.",
        },
      },
      { status: 400 },
    );
  }
  const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;
  if (scheduledAt && Number.isNaN(scheduledAt.getTime())) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "scheduledAt is not a valid date." } },
      { status: 400 },
    );
  }
  try {
    const { campaign, preview } = await createBulkCampaign({
      channel: input.channel,
      audience: input.audience,
      messageText: input.messageText,
      templateRef: input.templateRef,
      templateLanguage: input.templateLanguage,
      scheduledAt,
      pricePerSegmentPoisha: input.pricePerSegmentPoisha,
      createdById: auth.userId,
    });
    await writeAudit({
      actorId: auth.userId,
      action: "marketing.campaign.create",
      entityType: "Campaign",
      entityId: campaign.id,
      afterJson: {
        channel: campaign.channel,
        segmentRef: campaign.segmentRef,
        audienceCount: preview.audienceCount,
        reachableCount: preview.reachableCount,
        skippedByReason: preview.skippedByReason,
        scheduledAt: campaign.scheduledAt,
        sendNow: input.sendNow,
      },
    });
    let dispatch = null;
    if (input.sendNow && (!scheduledAt || scheduledAt.getTime() <= Date.now())) {
      dispatch = await processCampaign(campaign.id);
      await writeAudit({
        actorId: auth.userId,
        action: "marketing.campaign.send",
        entityType: "Campaign",
        entityId: campaign.id,
        afterJson: {
          attempted: dispatch.attempted,
          status: dispatch.campaign.status,
          sentCount: dispatch.campaign.sentCount,
          failedCount: dispatch.campaign.failedCount,
          providerConfigured: dispatch.providerConfigured,
        },
      });
    }
    const estimate =
      input.channel === "sms"
        ? estimateSmsCost({
            messageText: input.messageText,
            recipientCount: preview.reachableCount,
            pricePerSegmentPoisha: input.pricePerSegmentPoisha,
          })
        : null;
    return NextResponse.json(
      {
        data: {
          campaign: dispatch?.campaign ?? campaign,
          preview,
          estimate,
          dispatch: dispatch
            ? {
                attempted: dispatch.attempted,
                alreadySending: dispatch.alreadySending,
                providerConfigured: dispatch.providerConfigured,
                providerReason: dispatch.providerReason,
              }
            : null,
        },
        meta: { persistence: "database", dispatch: "bulk-send" },
      },
      { status: 201 },
    );
  } catch (error) {
    return campaignError(error);
  }
}
