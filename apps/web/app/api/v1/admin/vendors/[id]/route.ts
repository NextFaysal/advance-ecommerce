import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@/checkout/validation";
import { writeAudit } from "@/lib/audit";
import { planVendorStatusChange } from "@/vendors/lifecycle";
import { vendorStore } from "@/vendors/db-store";
import { getVendorKyc } from "@/vendors/kyc-store";
import { getVendorMoneySummaryDb } from "@/vendors/payout-store";
import { requireVendorAdmin, vendorGuardError } from "../guard";
import {
  marketplaceConfig, publicVendor, resolveKycStatus, vendorEmail,
} from "../admin-helpers";
import { decideVendorProduct } from "../publish";
import { revalidateStorefront } from "@/lib/revalidate-storefront";

// One vendor (Phase 2 admin).
// GET: vendor (masked phone) + products + KYC + money summary.
// PATCH (vendors.manage, every change audited):
//   - status: domain planVendorStatusChange (transition legality,
//     KYC activation gate from programme config, SUSPEND/REJECT bump
//     sessionVersion so portal sessions die and reactivation does
//     not revive them). Reason required for SUSPENDED/REJECTED.
//   - profile: shop/owner/phone/email/description/address/payout.
//   - commissionBps: per-vendor override (audited before/after).
//   - productApproval: delegated to publish.ts (decision + catalog
//     publish), kept for API compatibility.

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  status: z.enum(["PENDING", "ACTIVE", "SUSPENDED", "REJECTED"]).optional(),
  reason: z.string().trim().max(1000).optional(),
  commissionBps: z.number().int().min(0).max(10000).optional(),
  profile: z.object({
    shopName: z.string().trim().min(2).max(120).optional(),
    ownerName: z.string().trim().min(2).max(120).optional(),
    phone: z.string().trim().min(11).max(20).optional(),
    email: z.string().trim().email().max(200).nullable().optional(),
    descriptionBn: z.string().trim().max(2000).nullable().optional(),
    descriptionEn: z.string().trim().max(2000).nullable().optional(),
    addressLine: z.string().trim().max(300).nullable().optional(),
    district: z.string().trim().max(100).nullable().optional(),
    division: z.string().trim().max(100).nullable().optional(),
    payoutMethod: z.enum(["BKASH", "NAGAD", "BANK"]).nullable().optional(),
    payoutAccountNote: z.string().trim().max(300).nullable().optional(),
  }).optional(),
  productApproval: z.object({
    productId: z.string().min(1),
    to: z.enum(["PENDING_REVIEW", "APPROVED", "REJECTED", "CHANGES_REQUESTED"]),
    rejectionReason: z.string().trim().min(1).max(1000).optional(),
  }).optional(),
});

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const guard = await requireVendorAdmin("vendors.view");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const vendor = await vendorStore.getVendor(params.id);
  if (!vendor) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Vendor not found." } }, { status: 404 });
  }
  const [products, kyc, summary, email] = await Promise.all([
    vendorStore.listProducts(vendor.id),
    getVendorKyc(vendor.id),
    getVendorMoneySummaryDb(vendor.id),
    vendorEmail(vendor.id),
  ]);
  return NextResponse.json({
    data: { vendor: publicVendor(vendor, email), products, kyc, summary },
    meta: { persistence: "database" },
  });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  revalidateStorefront();
  const guard = await requireVendorAdmin("vendors.manage");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const vendor = await vendorStore.getVendor(params.id);
  if (!vendor) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Vendor not found." } }, { status: 404 });
  }
  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid update.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const { status, reason, commissionBps, profile, productApproval } = parsed.data;
  let publish: unknown = null;

  if (profile && Object.keys(profile).length > 0) {
    let phone: string | undefined;
    if (profile.phone !== undefined) {
      phone = normalizeBdPhone(profile.phone) ?? undefined;
      if (!phone) {
        return NextResponse.json(
          { error: { code: "VALIDATION_ERROR", message: "Phone must be a valid BD number (01[3-9]XXXXXXXX)." } },
          { status: 400 },
        );
      }
      const clash = await prisma.vendor.findFirst({
        where: { phone, deletedAt: null, NOT: { id: vendor.id } },
        select: { name: true },
      });
      if (clash) {
        return NextResponse.json(
          { error: { code: "PHONE_EXISTS", message: `This phone already belongs to vendor "${clash.name}".` } },
          { status: 409 },
        );
      }
    }
    const before = {
      shopName: vendor.shopName, ownerName: vendor.ownerName,
      email: await vendorEmail(vendor.id),
      descriptionBn: vendor.descriptionBn ?? null,
      descriptionEn: vendor.descriptionEn ?? null,
      addressLine: vendor.addressLine ?? null,
      district: vendor.district ?? null, division: vendor.division ?? null,
      payoutMethod: vendor.payoutMethod ?? null,
    };
    await prisma.vendor.update({
      where: { id: vendor.id },
      data: {
        ...(profile.shopName !== undefined ? { name: profile.shopName } : {}),
        ...(profile.ownerName !== undefined ? { ownerName: profile.ownerName } : {}),
        ...(phone !== undefined ? { phone } : {}),
        ...(profile.email !== undefined ? { email: profile.email } : {}),
        ...(profile.descriptionBn !== undefined ? { descriptionBn: profile.descriptionBn } : {}),
        ...(profile.descriptionEn !== undefined ? { descriptionEn: profile.descriptionEn } : {}),
        ...(profile.addressLine !== undefined ? { addressLine: profile.addressLine } : {}),
        ...(profile.district !== undefined ? { district: profile.district } : {}),
        ...(profile.division !== undefined ? { division: profile.division } : {}),
        ...(profile.payoutMethod !== undefined ? { payoutMethod: profile.payoutMethod } : {}),
        ...(profile.payoutAccountNote !== undefined
          ? { payoutAccountNote: profile.payoutAccountNote } : {}),
      },
    });
    await writeAudit({
      actorId: guard.userId,
      action: "vendors.profile.update",
      entityType: "Vendor",
      entityId: vendor.id,
      beforeJson: before,
      afterJson: { ...profile, phone: phone ? "changed (masked in audit)" : undefined },
      reason: reason?.trim() || `Vendor profile updated for "${vendor.shopName}".`,
    });
  }

  if (commissionBps !== undefined && commissionBps !== vendor.commissionBps) {
    await prisma.vendor.update({
      where: { id: vendor.id },
      data: { commissionBps },
    });
    await writeAudit({
      actorId: guard.userId,
      action: "vendors.commission.vendor_override",
      entityType: "Vendor",
      entityId: vendor.id,
      beforeJson: { commissionBps: vendor.commissionBps },
      afterJson: { commissionBps },
      reason:
        reason?.trim() ||
        `Commission for "${vendor.shopName}" changed ${(vendor.commissionBps / 100).toFixed(1)}% -> ${(commissionBps / 100).toFixed(1)}% (applies to future lines; existing lines keep their snapshot).`,
    });
  }

  if (status) {
    if ((status === "SUSPENDED" || status === "REJECTED") && !reason?.trim()) {
      return NextResponse.json(
        { error: { code: "VALIDATION_ERROR", message: `A reason is required to move a vendor to ${status}.` } },
        { status: 400 },
      );
    }
    const [config, kycStatus] = await Promise.all([
      marketplaceConfig(),
      resolveKycStatus(vendor),
    ]);
    const plan = planVendorStatusChange({
      vendor, to: status, actorId: guard.userId,
      reason, kycStatus, config,
    });
    if (!plan.ok) {
      return NextResponse.json(
        { error: { code: "INVALID_TRANSITION", message: plan.error } },
        { status: 422 },
      );
    }
    await vendorStore.setVendorStatus(vendor.id, status, {
      actorId: guard.userId, reason, kycStatus, config,
    });
    await prisma.vendor.update({
      where: { id: vendor.id },
      data: {
        ...(status === "ACTIVE" ? { approvedAt: new Date(), rejectionReason: null } : {}),
        ...(status === "REJECTED" ? { rejectionReason: reason?.trim() ?? null } : {}),
      },
    }).catch(() => {});
    await writeAudit({
      actorId: guard.userId,
      action: "vendors.status.change",
      entityType: "Vendor",
      entityId: vendor.id,
      beforeJson: { status: vendor.status, sessionVersion: vendor.sessionVersion ?? 0 },
      afterJson: {
        status,
        revokeSessions: plan.revokeSessions,
        sessionVersion: plan.update?.sessionVersion ?? vendor.sessionVersion ?? 0,
      },
      reason:
        reason?.trim() ||
        `Vendor "${vendor.shopName}" ${vendor.status} -> ${status} from the admin panel.`,
    });
  }

  if (productApproval) {
    const product = await vendorStore.getProduct(productApproval.productId);
    if (!product || product.vendorId !== vendor.id) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Vendor product not found." } },
        { status: 404 },
      );
    }
    const result = await decideVendorProduct({
      vendorProductId: productApproval.productId,
      to: productApproval.to,
      reason: productApproval.rejectionReason,
      actorId: guard.userId,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: { code: result.code, message: result.message } },
        { status: result.status },
      );
    }
    publish = result.publish;
  }

  const updated = await vendorStore.getVendor(vendor.id);
  return NextResponse.json({
    data: {
      vendor: updated ? publicVendor(updated, await vendorEmail(vendor.id)) : null,
      products: await vendorStore.listProducts(vendor.id),
      publish,
    },
    meta: { persistence: "database" },
  });
}
