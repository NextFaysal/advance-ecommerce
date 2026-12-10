import { NextResponse } from "next/server";
import { getVendorMoneySummaryDb } from "@/vendors/payout-store";
import { requireVendorAdmin, vendorGuardError } from "../../guard";
import { vendorApiStore } from "../../store";

// Vendor money summary (Phase 2): money-core summarizeVendorMoney
// via payout-store — pending vs payable vs paid vs held vs debt,
// single-counted refunds. Lines + refunds included for the admin
// commission-override / report views.

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const guard = await requireVendorAdmin("vendors.view");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const vendor = await vendorApiStore.getVendor(params.id);
  if (!vendor) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Vendor not found." } }, { status: 404 });
  }
  const [summary, lines, refunds] = await Promise.all([
    getVendorMoneySummaryDb(vendor.id),
    vendorApiStore.listCommissionLines(vendor.id),
    vendorApiStore.listRefunds(vendor.id),
  ]);
  return NextResponse.json({
    data: { summary, lines: [...lines].reverse(), refunds },
    meta: { persistence: "database" },
  });
}
