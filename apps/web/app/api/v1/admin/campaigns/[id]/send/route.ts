import { NextResponse } from "next/server";
import { z } from "zod";
import { processCampaign } from "@/marketing/bulk-send";
import { campaignError, requireBulkSend } from "@/marketing/campaign-http";
import { writeAudit } from "@/lib/audit";

/**
 * Dispatch one bounded batch of a campaign (marketing.bulk_send).
 * Resumable: queued remainder stays queued (campaign returns to
 * SCHEDULED due-now) and the next call / cron sweep continues —
 * already-sent recipients are never re-sent. Consent is re-checked
 * per batch inside the engine.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  batchSize: z.number().int().min(1).max(1000).optional(),
});

export async function POST(
  req: Request,
  { params }: { params: { id: string } },
) {
  const auth = await requireBulkSend();
  if (!auth.ok) return auth.response;
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "Invalid send options." } },
      { status: 400 },
    );
  }
  try {
    const result = await processCampaign(params.id, {
      batchSize: parsed.data.batchSize,
    });
    await writeAudit({
      actorId: auth.userId,
      action: "marketing.campaign.send",
      entityType: "Campaign",
      entityId: params.id,
      afterJson: {
        attempted: result.attempted,
        alreadySending: result.alreadySending,
        status: result.campaign.status,
        sentCount: result.campaign.sentCount,
        failedCount: result.campaign.failedCount,
        queuedCount: result.campaign.queuedCount,
        providerConfigured: result.providerConfigured,
      },
    });
    return NextResponse.json({
      data: {
        campaign: result.campaign,
        attempted: result.attempted,
        alreadySending: result.alreadySending,
        providerConfigured: result.providerConfigured,
        providerReason: result.providerReason,
      },
    });
  } catch (error) {
    return campaignError(error);
  }
}
