/**
 * Account sessions/devices — CRM W7.
 * GET  /api/v1/public/account/sessions — own active sessions
 *      (current one flagged). Cookie session only: a bearer API
 *      token must not enumerate/revoke browser sessions.
 * POST /api/v1/public/account/sessions { action: "revoke-others" }
 *      — revoke every other session; the current one stays.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  customerSessionToken,
  errorResponse,
  requireCustomerSession,
} from "@/customer-auth/http";
import {
  listAccountSessions,
  revokeOtherAccountSessions,
} from "@/customers/account-polish";

export const dynamic = "force-dynamic";

export async function GET() {
  const customer = await requireCustomerSession();
  if (!customer) return errorResponse("UNAUTHENTICATED", "Sign in required.", 401);
  const sessions = await listAccountSessions(customer.id, await customerSessionToken());
  return NextResponse.json(
    { data: { sessions }, meta: { db: "PRISMA" } },
    { headers: { "Cache-Control": "no-store" } },
  );
}

const bodySchema = z.object({ action: z.literal("revoke-others") });

export async function POST(req: Request) {
  const customer = await requireCustomerSession();
  if (!customer) return errorResponse("UNAUTHENTICATED", "Sign in required.", 401);
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return errorResponse("VALIDATION_ERROR", 'Body must be { action: "revoke-others" }.', 400);
  }
  const token = await customerSessionToken();
  if (!token) return errorResponse("UNAUTHENTICATED", "Sign in required.", 401);
  const revoked = await revokeOtherAccountSessions(customer.id, token);
  const sessions = await listAccountSessions(customer.id, token);
  return NextResponse.json(
    { data: { revoked, sessions }, meta: { db: "PRISMA" } },
    { headers: { "Cache-Control": "no-store" } },
  );
}
