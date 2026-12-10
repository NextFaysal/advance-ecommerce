/**
 * GET /api/v1/public/account/loyalty — the signed-in customer's own
 * loyalty state (programme Phase 3): available/held points + taka
 * value at the live rate, lifetime-points tier + progress, soonest
 * expiry, history ledger (latest 50), earn/redeem rules from live
 * programme config.
 *
 * Auth-scoped to the session/token customer only — there is no
 * customer-id parameter to tamper with. Flag OFF still returns the
 * existing balance/history with `enabled: false` (earned liability
 * stays visible; see loyalty-model.ts header for the decision).
 */
import { NextResponse } from "next/server";
import { methodNotAllowed, requireCustomer, unauthorized } from "@/customer-auth/http";
// Shared read model lives with the account surface it feeds; the
// relative path crosses from app/api to app/(store) deliberately so
// page and API share ONE derivation.
import { getAccountLoyalty } from "../../../../../(store)/account/loyalty-model";

export const dynamic = "force-dynamic";

export async function GET() {
  const customer = await requireCustomer();
  if (customer === null) return unauthorized();
  const loyalty = await getAccountLoyalty(customer.id);
  return NextResponse.json({ data: { loyalty }, meta: { db: "PRISMA" } });
}

export function POST() {
  return methodNotAllowed();
}
