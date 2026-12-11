import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { marketingMechanicsEnabled, prismaMarketingDocStore } from "@/marketing/docs";
import { sendCampaign } from "@/marketing/broadcast";
import { requireBulkSend } from "@/marketing/campaign-http";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/admin/marketing/broadcasts/[id]/send (CRM W5)
 * Dispatches one bounded batch through the bulk-send engine
 * (marketing.bulk_send + module.marketing_mechanics). Channel not
 * configured → recipients failed with provider_not_configured and
 * the broadcast reads NOT_SENT — never marked sent. Queued
 * remainder resumes on the next call / cron sweep.
 */
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  await ensureDbFeatureFlags().catch(() => {});
  const auth = await requireBulkSend();
  if (!auth.ok) return auth.response;
  if (!marketingMechanicsEnabled()) {
    return NextResponse.json(
      { error: { code: "FEATURE_LOCKED", message: "Marketing mechanics module is locked for this install." } },
      { status: 403 },
    );
  }
  const result = await sendCampaign(prismaMarketingDocStore(), params.id, auth.userId);
  if (!result.ok) {
    return NextResponse.json(
      { error: { code: result.code, message: result.message } },
      { status: result.code === "NOT_FOUND" ? 404 : 409 },
    );
  }
  await writeAudit({
    actorId: auth.userId,
    action: "marketing.broadcast.send",
    entityType: "Campaign",
    entityId: params.id,
    afterJson: {
      status: result.campaign.status,
      sentCount: result.campaign.sentCount,
      failedCount: result.campaign.failedCount,
      queuedCount: result.campaign.queuedCount,
    },
  });
  return NextResponse.json({ data: { campaign: result.campaign } });
}
