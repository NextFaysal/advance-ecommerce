/**
 * POST /api/v1/public/account/b2b/quotations/[id]/decline — the buyer
 * declines their quotation: SENT → REJECTED, or withdraws an
 * ACCEPTED one back to REJECTED (W5 — the exit for a conversion
 * refusal). Audited in src/b2b/portal.ts.
 */
import { NextResponse } from "next/server";
import { errorResponse, requestMeta } from "@/customer-auth/http";
import { declineB2bQuotation } from "@/b2b/portal";
import { requireB2bPortalCustomer } from "../../../guard";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const guard = await requireB2bPortalCustomer();
  if (!guard.ok) return guard.response;

  const result = await declineB2bQuotation(guard.profile, params.id, guard.customer, requestMeta(req));
  if (!result.ok) {
    return errorResponse(result.code, result.message, result.httpStatus, result.details);
  }
  return NextResponse.json({
    data: { quotation: result.quotation },
    meta: { persistence: "database" },
  });
}
