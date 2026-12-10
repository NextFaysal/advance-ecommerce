import { NextResponse } from "next/server";
import {
  AFF_ERR,
  buildAffiliateDashboard,
  requireAffiliate,
  storeOrigin,
} from "../../../../../(store)/affiliate/_portal-lib";

// Affiliate portal "me" (Phase 6) — the signed-in partner's own
// dashboard: share link + code, clicks/converted, attributed
// orders (customer phone MASKED), commission balances net of
// adjustments, payout requests. Own-only by construction (the
// partner id comes from the session, never from input). Reads of
// existing liability stay available while module.loyalty is OFF.
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const gate = await requireAffiliate();
  if (!gate.ok) return gate.response;
  try {
    const dashboard = await buildAffiliateDashboard(gate.partner, await storeOrigin(req));
    return NextResponse.json({ data: dashboard, meta: { persistence: "database" } });
  } catch {
    return AFF_ERR.dbNotReady();
  }
}
