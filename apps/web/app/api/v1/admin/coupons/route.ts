import { NextResponse } from "next/server";
import { createCouponSchema } from "@/marketing/service";
import { createCouponDb, findCouponByCodeDb, listCouponsDb } from "@/marketing/repository";
import { guardError, requireAdmin } from "@/reports/guard";
import { prisma } from "@advance-ecommerce/db";
import { parseAffiliateCouponGroup } from "@/loyalty/attribution";
import { revalidateStorefront } from "@/lib/revalidate-storefront";

// Coupons — Agent 10, Step 25. RBAC: marketing.coupon.
// DB-backed (Coupon + CouponUsage tables, src/marketing/repository.ts):
// definitions persist, usage counts are aggregated from CouponUsage,
// and a created coupon is immediately evaluable at checkout via the
// repository's snapshot.

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && "code" in e && (e as { code?: string }).code === "P2002";
}

export async function GET() {
  const guard = await requireAdmin("marketing.coupon");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  try {
    const coupons = await listCouponsDb();
    return NextResponse.json({ data: { coupons }, meta: { persistence: "database" } });
  } catch {
    return NextResponse.json({ error: { code: "DB_NOT_READY", message: "Coupons need a working database." } }, { status: 503 });
  }
}

export async function POST(req: Request) {
  revalidateStorefront();
  const guard = await requireAdmin("marketing.coupon");
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const body = await req.json().catch(() => ({}));
  const parsed = createCouponSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: { code: "INVALID_INPUT", message: "Invalid coupon.", details: parsed.error.issues } }, { status: 400 });
  // Phase 6 affiliate link: customerGroup `affiliate:<CODE>` links
  // this coupon to a partner (orders using it attribute to them).
  // A marker naming no partner is a typo'd dead link — refuse it
  // here instead of silently never attributing. Any non-deleted
  // status may be linked (attribution itself is ACTIVE-only).
  const affiliateMarker = parseAffiliateCouponGroup(parsed.data.customerGroup);
  if (
    typeof parsed.data.customerGroup === "string" &&
    parsed.data.customerGroup.trim().toLowerCase().startsWith("affiliate:") &&
    !affiliateMarker
  ) {
    return NextResponse.json(
      { error: { code: "INVALID_AFFILIATE_CODE", message: "Malformed affiliate partner code in the coupon link." } },
      { status: 400 },
    );
  }
  try {
    if (affiliateMarker) {
      const partner = await prisma.affiliatePartner.findUnique({
        where: { code: affiliateMarker },
        select: { id: true, deletedAt: true },
      });
      if (!partner || partner.deletedAt) {
        return NextResponse.json(
          { error: { code: "AFFILIATE_NOT_FOUND", message: `No affiliate partner with code ${affiliateMarker}.` } },
          { status: 400 },
        );
      }
    }
    if (await findCouponByCodeDb(parsed.data.code)) {
      return NextResponse.json({ error: { code: "CODE_EXISTS", message: "Coupon code already exists." } }, { status: 409 });
    }
    const coupon = await createCouponDb(parsed.data);
    return NextResponse.json({ data: { coupon }, meta: { persistence: "database" } }, { status: 201 });
  } catch (e) {
    if (isUniqueViolation(e)) {
      return NextResponse.json({ error: { code: "CODE_EXISTS", message: "Coupon code already exists." } }, { status: 409 });
    }
    return NextResponse.json({ error: { code: "DB_NOT_READY", message: "Coupons need a working database." } }, { status: 503 });
  }
}
