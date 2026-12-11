/**
 * GET /api/v1/public/account/b2b/products — the B2B portal price
 * list: ACTIVE live catalogue variants priced for THIS buyer by the
 * B2B resolver (override > lowest of quantity tier / group discount
 * / catalogue, src/b2b/group-pricing.ts), each with its effective
 * quantity breaks. Behind module.b2b_portal via the shared portal
 * guard; only the session buyer's own group/tiers apply.
 *
 * W7: ?q= search (title bn/en, slug, SKU) + ?page=&pageSize=
 * pagination over products (pageSize clamped 1..100) replace the
 * old flat 100-product cap (audit Low). Response data carries
 * page/pageSize/totalProducts/totalPages.
 */
import { NextResponse } from "next/server";
import { methodNotAllowed } from "@/customer-auth/http";
import { listB2bPortalPriceList } from "@/b2b/group-pricing";
import { requireB2bPortalCustomer } from "../guard";

export async function GET(req: Request) {
  // W8: group prices are a trading surface — non-APPROVED buyers and
  // portal-without-admin installs are refused (audit Medium #10/#12).
  const guard = await requireB2bPortalCustomer({ trading: true });
  if (!guard.ok) return guard.response;
  const params = new URL(req.url).searchParams;
  const page = Number(params.get("page") ?? "1");
  const pageSize = Number(params.get("pageSize") ?? "100");
  const priceList = await listB2bPortalPriceList(guard.profile.id, {
    page: Number.isFinite(page) ? page : 1,
    pageSize: Number.isFinite(pageSize) ? pageSize : 100,
    search: params.get("q") ?? "",
  });
  return NextResponse.json({
    data: priceList,
    meta: {
      persistence: "database",
      pricing:
        "group override > lowest of quantity tier / group discountBps / catalogue price (integer poisha)",
    },
  });
}

export function POST() {
  return methodNotAllowed();
}
