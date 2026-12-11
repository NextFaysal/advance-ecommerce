/**
 * GET /api/v1/public/account/store-credit — the signed-in
 * customer's own store-credit balance + recent ledger history
 * (CRM W7). Own record only; there is no id parameter.
 */
import { NextResponse } from "next/server";
import { errorResponse, requireCustomer } from "@/customer-auth/http";
import { getStoreCreditView } from "@/customers/store-credit";

export const dynamic = "force-dynamic";

export async function GET() {
  const customer = await requireCustomer();
  if (!customer) return errorResponse("UNAUTHENTICATED", "Sign in required.", 401);
  const view = await getStoreCreditView(customer.id, 50);
  if (!view) return errorResponse("NOT_FOUND", "Customer not found.", 404);
  return NextResponse.json(
    { data: view, meta: { db: "PRISMA" } },
    { headers: { "Cache-Control": "no-store" } },
  );
}
