/**
 * GET /api/v1/public/account/referral — the signed-in customer's own
 * referral state (programme Phase 3): own code + invite link on this
 * install's domain (request host, not NEXT_PUBLIC_APP_URL),
 * invited/pending/qualified/earned stats, own referee binding
 * status, and the live reward/min/hold rules.
 *
 * Auth-scoped to the session/token customer only. Flag OFF returns
 * stats with `enabled: false` and code/link null — no new invites
 * are handed out while the programme is paused.
 */
import { NextResponse } from "next/server";
import { methodNotAllowed, requireCustomer, unauthorized } from "@/customer-auth/http";
// Shared read model lives with the account surface it feeds (see
// ../loyalty/route.ts).
import { getAccountReferral } from "../../../../../(store)/account/loyalty-model";

export const dynamic = "force-dynamic";

export async function GET() {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const referral = await getAccountReferral(customer.id);
  return NextResponse.json({ data: { referral }, meta: { db: "PRISMA" } });
}

export function POST() {
  return methodNotAllowed();
}
