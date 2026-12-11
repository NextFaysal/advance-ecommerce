import { NextResponse } from "next/server";
import { ensureDbFeatureFlags } from "@/lib/feature-flags-db";
import { guardError, requireAdmin } from "@/reports/guard";
import { getBirthdayStatus } from "@/marketing/birthday";

/**
 * Birthday offers status (CRM W5) — enabled (module flag), window,
 * discount, last run with notification outcomes, total issued.
 * nextRunAt is null until the W6 cron is wired — stated, not faked.
 * marketing.campaign.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  await ensureDbFeatureFlags().catch(() => {});
  const guard = await requireAdmin("marketing.campaign");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  try {
    const status = await getBirthdayStatus();
    return NextResponse.json({ data: status });
  } catch {
    return NextResponse.json(
      { error: { code: "DB_NOT_READY", message: "Birthday status needs a working database." } },
      { status: 503 },
    );
  }
}
