/**
 * Vendor portal payout requests (Phase 4 gates + coded errors).
 * GET  — own requests + accurate money summary (pending vs payable
 *        vs paid vs debt, from money-core via payout-store) + the
 *        gates a new request must pass (KYC required?, minimum).
 *        Portal flag only (read).
 * POST — create a request (PENDING). Money write: BOTH flags.
 *        ACTIVE vendor + programme KYC gate + minimum + available
 *        balance enforced inside the locked transaction
 *        (payout-store); failures return coded bn/en errors.
 *        Creating a request moves NO money; PAID later only records
 *        that staff paid externally.
 */
import { NextResponse } from "next/server";
import { getProgrammeConfig } from "@/lib/programme-config";
import { normalizeMarketplaceConfig } from "@/vendors/policy";
import {
  createVendorPayoutRequestDb,
  getVendorMoneySummaryDb,
  listVendorPayoutRequests,
} from "@/vendors/payout-store";
import { vendorPayoutRequestInputSchema } from "@/vendors/payouts";
import { ERR, requireVendor, vendorError } from "../_lib";

export const dynamic = "force-dynamic";

const PAYOUT_ERRORS: Record<string, { bn: string; en: string; status: number }> = {
  KYC_REQUIRED: {
    bn: "পে-আউটের আগে KYC যাচাই সম্পন্ন হতে হবে — কাগজপত্র জমা দিয়ে যাচাই শেষ করুন।",
    en: "KYC verification is required before payout — submit your documents and complete verification.",
    status: 422,
  },
  BELOW_MINIMUM: {
    bn: "পরিমাণ সর্বনিম্ন পে-আউটের চেয়ে কম।",
    en: "The amount is below the minimum payout.",
    status: 422,
  },
  EXCEEDS_AVAILABLE: {
    bn: "পরিমাণ উত্তোলনযোগ্য ব্যালেন্সের চেয়ে বেশি।",
    en: "The amount exceeds your withdrawable balance.",
    status: 422,
  },
  IN_DEBT: {
    bn: "আপনার অ্যাকাউন্টে বকেয়া (ক্লব্যাক ঋণ) আছে — ভবিষ্যৎ আয়ে তা মিটলে আবার অনুরোধ করা যাবে।",
    en: "Your account has an outstanding clawback debt — payout requests resume once future earnings cover it.",
    status: 422,
  },
  VENDOR_NOT_ACTIVE: {
    bn: "পে-আউট অনুরোধ শুধু সক্রিয় (ACTIVE) ভেন্ডররা পাঠাতে পারেন।",
    en: "Only ACTIVE vendors can request a payout.",
    status: 403,
  },
  INVALID_AMOUNT: {
    bn: "সঠিক পরিমাণ দিন।",
    en: "Enter a valid amount.",
    status: 400,
  },
};

export async function GET() {
  const gate = await requireVendor();
  if (!gate.ok) return gate.response;
  const [requests, summary, programme] = await Promise.all([
    listVendorPayoutRequests(gate.vendorId),
    getVendorMoneySummaryDb(gate.vendorId),
    getProgrammeConfig().catch(() => null),
  ]);
  const config = normalizeMarketplaceConfig(
    programme ? (programme.marketplace as unknown as Record<string, unknown>) : null,
  );
  return NextResponse.json({
    data: {
      requests,
      summary: {
        orderCount: summary.orderCount,
        grossPoisha: summary.grossPoisha,
        commissionPoisha: summary.commissionPoisha,
        refundsPoisha: summary.refundsPoisha,
        pendingPoisha: summary.pendingPoisha,
        payablePoisha: summary.payablePoisha,
        paidOutPoisha: summary.paidOutPoisha,
        heldPoisha: summary.heldPoisha,
        availablePoisha: summary.availablePoisha,
        withdrawablePoisha: summary.withdrawablePoisha,
        debtPoisha: summary.debtPoisha,
        netPayablePoisha: summary.netPayablePoisha,
      },
      // Back-compat balances shape for older clients.
      balances: {
        netPayablePoisha: summary.netPayablePoisha,
        paidOutPoisha: summary.paidOutPoisha,
        heldPoisha: summary.heldPoisha,
        availablePoisha: summary.availablePoisha,
        withdrawablePoisha: summary.withdrawablePoisha,
        debtPoisha: summary.debtPoisha,
      },
      gates: {
        kycRequiredForPayout: config.requireKycForPayout,
        kycStatus: gate.vendor.kycStatus,
        minPayoutPoisha: config.minPayoutPoisha,
        vendorStatus: gate.vendor.status,
      },
    },
    meta: { persistence: "database" },
  });
}

export async function POST(req: Request) {
  const gate = await requireVendor({ money: true });
  if (!gate.ok) return gate.response;
  const parsed = vendorPayoutRequestInputSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return ERR.invalid(
      "সঠিক পরিমাণ, মাধ্যম ও অ্যাকাউন্ট তথ্য দিন।",
      "Provide a valid amount, method and account details.",
      parsed.error.issues,
    );
  }
  const result = await createVendorPayoutRequestDb({
    vendorId: gate.vendorId,
    amountPoisha: parsed.data.amountPoisha,
    method: parsed.data.method,
    accountNote: parsed.data.accountNote,
  });
  if (!result.ok) {
    const mapped = result.code ? PAYOUT_ERRORS[result.code] : undefined;
    if (mapped) return vendorError(result.code as string, mapped.bn, mapped.en, mapped.status);
    return vendorError(
      result.code ?? "PAYOUT_REJECTED",
      "পে-আউট অনুরোধ গ্রহণ করা যায়নি।",
      result.error,
      422,
    );
  }
  return NextResponse.json(
    { data: { request: result.request }, meta: { persistence: "database" } },
    { status: 201 },
  );
}
