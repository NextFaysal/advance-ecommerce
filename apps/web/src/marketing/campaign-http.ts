/**
 * HTTP permission helpers for bulk campaigns (CRM W5).
 *
 * DECISION: viewing campaigns needs marketing.campaign OR
 * marketing.bulk_send (a bulk sender must see what they sent);
 * creating / sending / retrying / test-sending needs
 * marketing.bulk_send specifically (Owner/Developer/Manager) — it
 * spends money and messages customers, so it never rides on the
 * broader marketing.campaign key.
 */
import { NextResponse } from "next/server";
import { guardError, requireAdmin } from "@/reports/guard";
import { BulkSendError } from "./bulk-send";

export type CampaignAuth =
  | { ok: true; userId: string; permissions: string[] }
  | { ok: false; response: NextResponse };

export async function requireBulkSend(): Promise<CampaignAuth> {
  const guard = await requireAdmin("marketing.bulk_send");
  if (!guard.ok) {
    return {
      ok: false,
      response: NextResponse.json(guardError(guard), { status: guard.status }),
    };
  }
  return { ok: true, userId: guard.userId, permissions: guard.permissions };
}

export async function requireCampaignView(): Promise<CampaignAuth> {
  const guard = await requireAdmin("marketing.campaign");
  if (guard.ok) {
    return { ok: true, userId: guard.userId, permissions: guard.permissions };
  }
  if (guard.status === 403) {
    const bulk = await requireAdmin("marketing.bulk_send");
    if (bulk.ok) {
      return { ok: true, userId: bulk.userId, permissions: bulk.permissions };
    }
  }
  return {
    ok: false,
    response: NextResponse.json(guardError(guard), { status: guard.status }),
  };
}

export function campaignError(error: unknown): NextResponse {
  if (error instanceof BulkSendError) {
    const status = error.code.endsWith("_NOT_FOUND") ? 404 : 400;
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status },
    );
  }
  return NextResponse.json(
    {
      error: {
        code: "DB_NOT_READY",
        message: "Campaigns need a working database.",
      },
    },
    { status: 503 },
  );
}
