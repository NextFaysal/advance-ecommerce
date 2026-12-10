/**
 * Vendor parcel fulfilment actions — Phase 5.
 * POST /api/v1/public/vendor/orders/[id]/actions
 * Body: { action, provider?, manualProvider?, trackingId?, labelUrl?, reason? }
 * Actions: accept | pack | ready | ship-courier | ship-manual |
 *          cancel-request | withdraw-cancel.
 * Write gate: BOTH module.vendor_portal AND module.multi_vendor
 * (requireVendor({ money: true })), ACTIVE vendor + own sub-order +
 * state machine enforced in src/vendors/fulfilment.ts. Delivery is
 * deliberately NOT a vendor action (courier/staff authority).
 * Errors coded + bilingual from the domain.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  FulfilmentError,
  VENDOR_FULFILMENT_ACTIONS,
  vendorSubOrderAction,
} from "@/vendors/fulfilment";
import { ERR, requireVendor, vendorError } from "../../../_lib";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  action: z.enum(VENDOR_FULFILMENT_ACTIONS),
  provider: z.string().min(1).max(40).optional(),
  manualProvider: z.string().min(1).max(60).optional(),
  trackingId: z.string().min(1).max(120).optional(),
  labelUrl: z.string().max(500).nullable().optional(),
  reason: z.string().max(500).nullable().optional(),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const gate = await requireVendor({ money: true });
  if (!gate.ok) return gate.response;
  const body = await req.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return ERR.invalid("অনুরোধটি সঠিক নয়।", "Invalid fulfilment action input.", parsed.error.issues);
  }
  try {
    const result = await vendorSubOrderAction({
      vendorId: gate.vendorId,
      subOrderId: params.id,
      action: parsed.data.action,
      provider: parsed.data.provider,
      manualProvider: parsed.data.manualProvider,
      trackingId: parsed.data.trackingId,
      labelUrl: parsed.data.labelUrl ?? null,
      reason: parsed.data.reason ?? null,
    });
    return NextResponse.json({
      data: result,
      meta: {
        persistence: "database",
        ...(result.live !== null
          ? { live: result.live, sandbox: !result.live }
          : {}),
      },
    });
  } catch (err) {
    if (err instanceof FulfilmentError) {
      return vendorError(err.code, err.messageBn, err.messageEn, err.httpStatus);
    }
    console.error("[vendor-fulfilment] action failed:", err);
    return vendorError(
      "FULFILMENT_FAILED",
      "কাজটি সম্পন্ন করা যায়নি — আবার চেষ্টা করুন।",
      "The action could not be completed — please retry.",
      500,
    );
  }
}
