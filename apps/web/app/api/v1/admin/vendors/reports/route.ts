import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { vendorStore } from "@/vendors/db-store";
import { listVendorKyc } from "@/vendors/kyc-store";
import {
  getVendorMoneySummaryDb, listVendorPayoutRequestsAdmin,
} from "@/vendors/payout-store";
import { requireVendorAdmin, vendorGuardError } from "../guard";
import { marketplaceConfig } from "../admin-helpers";

// Vendor reports (Phase 2): accurate money per vendor from the
// money-core summary (sales base/gross, commission, pending,
// payable, paid out, held, withdrawable, debt, refunds) plus the
// three review queues (applications / KYC / products) and payout
// queue counts. Read-only, vendors.view.

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireVendorAdmin("vendors.view");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const [vendors, products, applications, kycDoc, payouts, config] = await Promise.all([
    vendorStore.listVendors(),
    vendorStore.listProducts(),
    prisma.vendorApplication.findMany({ select: { status: true } }).catch(() => []),
    listVendorKyc(),
    listVendorPayoutRequestsAdmin(),
    marketplaceConfig(),
  ]);
  const rows = await Promise.all(
    vendors.map(async (v) => ({
      vendorId: v.id,
      shopName: v.shopName,
      status: v.status,
      commissionBps: v.commissionBps,
      kycStatus: kycDoc[v.id]?.status ?? v.kycStatus ?? "NOT_SUBMITTED",
      productCount: products.filter((p) => p.vendorId === v.id).length,
      summary: await getVendorMoneySummaryDb(v.id),
    })),
  );
  const sum = (pick: (r: (typeof rows)[number]) => number) =>
    rows.reduce((acc, r) => acc + pick(r), 0);
  return NextResponse.json({
    data: {
      config: {
        requireKycForPayout: config.requireKycForPayout,
        requireKycForSelling: config.requireKycForSelling,
        defaultCommissionBps: config.defaultCommissionBps,
        creditBasis: config.creditBasis,
      },
      queues: {
        applicationsPending: applications.filter((a) => a.status === "PENDING").length,
        productsPendingReview: products.filter((p) => p.approval === "PENDING_REVIEW").length,
        kycAwaitingReview: vendors.filter((v) => {
          const s = kycDoc[v.id]?.status ?? v.kycStatus ?? "NOT_SUBMITTED";
          return s === "PENDING" || s === "DOCUMENTS_REQUESTED";
        }).length,
        payoutsPending: payouts.filter((p) => p.status === "PENDING").length,
        payoutsApprovedUnpaid: payouts.filter((p) => p.status === "APPROVED").length,
      },
      totals: {
        vendors: vendors.length,
        activeVendors: vendors.filter((v) => v.status === "ACTIVE").length,
        grossPoisha: sum((r) => r.summary.grossPoisha),
        basePoisha: sum((r) => r.summary.basePoisha),
        commissionPoisha: sum((r) => r.summary.commissionPoisha),
        pendingPoisha: sum((r) => r.summary.pendingPoisha),
        payablePoisha: sum((r) => r.summary.payablePoisha),
        paidOutPoisha: sum((r) => r.summary.paidOutPoisha),
        heldPoisha: sum((r) => r.summary.heldPoisha),
        withdrawablePoisha: sum((r) => r.summary.withdrawablePoisha),
        debtPoisha: sum((r) => r.summary.debtPoisha),
        refundsPoisha: sum((r) => r.summary.refundsPoisha),
      },
      vendors: rows,
    },
    meta: { persistence: "database" },
  });
}
