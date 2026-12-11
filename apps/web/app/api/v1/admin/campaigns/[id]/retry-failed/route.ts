import { NextResponse } from "next/server";
import { retryFailedRecipients } from "@/marketing/bulk-send";
import { campaignError, requireBulkSend } from "@/marketing/campaign-http";
import { writeAudit } from "@/lib/audit";

/**
 * Requeue FAILED recipients and dispatch one batch
 * (marketing.bulk_send) — e.g. after configuring the provider that
 * was missing. Skipped rows (no consent / unreachable) are never
 * retried: consent is not a transient failure.
 */
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: { id: string } },
) {
  const auth = await requireBulkSend();
  if (!auth.ok) return auth.response;
  try {
    const result = await retryFailedRecipients(params.id);
    await writeAudit({
      actorId: auth.userId,
      action: "marketing.campaign.retry_failed",
      entityType: "Campaign",
      entityId: params.id,
      afterJson: {
        requeued: result.requeued,
        attempted: result.attempted,
        status: result.campaign.status,
        sentCount: result.campaign.sentCount,
        failedCount: result.campaign.failedCount,
      },
    });
    return NextResponse.json({
      data: {
        campaign: result.campaign,
        requeued: result.requeued,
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
