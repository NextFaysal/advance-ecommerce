import { NextResponse } from "next/server";
import { z } from "zod";
import { campaignAudienceSchema } from "@/marketing/service";
import { previewAudience } from "@/marketing/bulk-send";
import { campaignError, requireCampaignView } from "@/marketing/campaign-http";

/**
 * Audience reach preview for the campaign create form (CRM W5):
 * base audience size, consented+reachable count on the channel, and
 * skip reasons — the exact classification create will record.
 * View permission (read-only; no destinations exposed).
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  channel: z.enum(["sms", "email", "whatsapp", "push"]),
  audience: campaignAudienceSchema,
});

export async function POST(req: Request) {
  const auth = await requireCampaignView();
  if (!auth.ok) return auth.response;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "INVALID_INPUT", message: "channel and audience are required." } },
      { status: 400 },
    );
  }
  try {
    const preview = await previewAudience(parsed.data.channel, parsed.data.audience);
    return NextResponse.json({ data: preview });
  } catch (error) {
    return campaignError(error);
  }
}
