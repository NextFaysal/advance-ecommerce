import { NextResponse } from "next/server";
import { b2bGuardError, requireB2bAdmin } from "@/b2b/guard";
import { searchQuotationVariants } from "../quotation-admin";

// GET /api/v1/admin/b2b/quotations/variant-search?q=... — variant
// picker for the staff quotation create/re-price forms (W3,
// 2026-12-11). Under the B2B guard (module.b2b -> session ->
// b2b.view) instead of the admin product search, which needs
// products.view — a B2B-only staff role may not hold it. Returns
// exactly the variants quotation create/re-price will accept:
// active variants of ACTIVE, non-deleted products.

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const guard = await requireB2bAdmin("b2b.view");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const q = new URL(req.url).searchParams.get("q") ?? "";
  const variants = await searchQuotationVariants(q);
  return NextResponse.json({ data: { variants }, meta: { persistence: "database" } });
}
