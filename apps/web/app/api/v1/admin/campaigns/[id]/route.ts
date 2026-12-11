import { NextResponse } from "next/server";
import { getCampaignView, listCampaignRecipients } from "@/marketing/bulk-send";
import { campaignError, requireCampaignView } from "@/marketing/campaign-http";

/**
 * Campaign detail — CRM W5. GET returns the campaign with recipient-
 * fold counters plus a page of per-recipient rows (destination
 * MASKED, status/providerRef/error verbatim). View permission:
 * marketing.campaign OR marketing.bulk_send.
 */
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: { id: string } },
) {
  const auth = await requireCampaignView();
  if (!auth.ok) return auth.response;
  const url = new URL(req.url);
  const status = url.searchParams.get("status") ?? undefined;
  const limit = Number.parseInt(url.searchParams.get("limit") ?? "100", 10);
  const offset = Number.parseInt(url.searchParams.get("offset") ?? "0", 10);
  try {
    const campaign = await getCampaignView(params.id);
    if (!campaign) {
      return NextResponse.json(
        { error: { code: "CAMPAIGN_NOT_FOUND", message: "Campaign not found." } },
        { status: 404 },
      );
    }
    const { recipients, total } = await listCampaignRecipients(params.id, {
      status,
      limit: Number.isFinite(limit) ? limit : 100,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    return NextResponse.json({
      data: { campaign, recipients },
      meta: { recipientsTotal: total },
    });
  } catch (error) {
    return campaignError(error);
  }
}
