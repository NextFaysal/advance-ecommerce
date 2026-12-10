import { NextResponse } from "next/server";
import { getPublicVendorShop } from "@/vendors/public-presence";

// Public vendor shop read (Phase 4) — JSON twin of
// /vendor-shop/[slug]. module.multi_vendor OFF, unknown slug, or a
// PENDING/REJECTED vendor = 404. A SUSPENDED vendor answers
// { state: "paused" } with NO products. The projection never
// carries phone/email/address/payout/commission/KYC fields
// (see src/vendors/public-presence.ts).

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const result = await getPublicVendorShop(decodeURIComponent(slug));
  if (result.state === "not_found") {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Vendor shop not found." } },
      { status: 404 },
    );
  }
  return NextResponse.json(
    { data: result, meta: { persistence: "database" } },
    { headers: { "Cache-Control": "public, max-age=60" } },
  );
}
