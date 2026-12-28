import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { maskPhone, normalizeBdPhone } from "@/checkout/validation";
import { writeAudit } from "@/lib/audit";
import { requireVendorAdmin, vendorGuardError } from "../guard";
import { marketplaceConfig, uniqueVendorSlug } from "../admin-helpers";
import { assertVendorPhoneAvailable, VendorPhoneConflictError } from "@/vendors/publish";
import { parseApplicationNote } from "@/vendors/application-note";
import { revalidateStorefront } from "@/lib/revalidate-storefront";

// Vendor application review queue (Phase 2).
// GET:   every application, newest first, phone masked (vendors.view).
// POST:  record an application received out-of-band (vendors.manage)
//        — portal submissions land in the same table.
// PATCH: decide one application (vendors.manage, audited).
//        APPROVE mints the Vendor (ACTIVE, profile copied, programme
//        default commission unless overridden) or activates the
//        already-linked vendor, and links vendorId — one transaction.
//        REJECT requires a reason, kept on the row for audit.

export const dynamic = "force-dynamic";

function publicApplication(row: {
  id: string; shopName: string; ownerName: string; phone: string;
  email: string | null; addressLine: string | null; district: string | null;
  division: string | null; note: string | null; status: string;
  vendorId: string | null; reviewedById: string | null;
  reviewedAt: Date | null; rejectionReason: string | null; createdAt: Date;
}) {
  return {
    ...row,
    phone: maskPhone(row.phone),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function GET() {
  const guard = await requireVendorAdmin("vendors.view");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const rows = await prisma.vendorApplication.findMany({
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
  return NextResponse.json({
    data: { applications: rows.map(publicApplication) },
    meta: { persistence: "database" },
  });
}

const createSchema = z.object({
  shopName: z.string().trim().min(2).max(120),
  ownerName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(11).max(20),
  email: z.string().trim().email().max(200).optional().nullable(),
  addressLine: z.string().trim().max(300).optional().nullable(),
  district: z.string().trim().max(100).optional().nullable(),
  division: z.string().trim().max(100).optional().nullable(),
  note: z.string().trim().max(1000).optional().nullable(),
});

export async function POST(req: Request) {
  revalidateStorefront();
  const guard = await requireVendorAdmin("vendors.manage");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const parsed = createSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid application.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const phone = normalizeBdPhone(parsed.data.phone);
  if (!phone) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Phone must be a valid BD number (01[3-9]XXXXXXXX)." } },
      { status: 400 },
    );
  }
  const row = await prisma.vendorApplication.create({
    data: { ...parsed.data, phone, status: "PENDING" },
  });
  await writeAudit({
    actorId: guard.userId,
    action: "vendors.application.record",
    entityType: "VendorApplication",
    entityId: row.id,
    afterJson: { shopName: row.shopName, status: row.status },
    reason: `Vendor application for "${row.shopName}" recorded from the admin panel.`,
  });
  return NextResponse.json(
    { data: { application: publicApplication(row) }, meta: { persistence: "database" } },
    { status: 201 },
  );
}

const decideSchema = z.object({
  applicationId: z.string().min(1),
  action: z.enum(["APPROVE", "REJECT"]),
  reason: z.string().trim().max(1000).optional(),
  commissionBps: z.number().int().min(0).max(10000).optional(),
});

export async function PATCH(req: Request) {
  revalidateStorefront();
  const guard = await requireVendorAdmin("vendors.manage");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const parsed = decideSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "applicationId + valid action required.", details: parsed.error.issues } },
      { status: 400 },
    );
  }
  const application = await prisma.vendorApplication.findUnique({
    where: { id: parsed.data.applicationId },
  });
  if (!application) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Application not found." } },
      { status: 404 },
    );
  }
  if (application.status !== "PENDING") {
    return NextResponse.json(
      { error: { code: "ALREADY_DECIDED", message: `Application is already ${application.status}.` } },
      { status: 422 },
    );
  }
  const now = new Date();

  if (parsed.data.action === "REJECT") {
    const reason = parsed.data.reason?.trim();
    if (!reason) {
      return NextResponse.json(
        { error: { code: "VALIDATION_ERROR", message: "Rejecting an application requires a reason." } },
        { status: 400 },
      );
    }
    const row = await prisma.vendorApplication.update({
      where: { id: application.id },
      data: {
        status: "REJECTED",
        rejectionReason: reason,
        reviewedById: guard.userId,
        reviewedAt: now,
      },
    });
    await writeAudit({
      actorId: guard.userId,
      action: "vendors.application.reject",
      entityType: "VendorApplication",
      entityId: row.id,
      beforeJson: { status: application.status },
      afterJson: { status: row.status, shopName: row.shopName },
      reason,
    });
    return NextResponse.json({
      data: { application: publicApplication(row), vendorId: null },
      meta: { persistence: "database" },
    });
  }

  // APPROVE: one vendor per phone (portal login identity).
  const existing = application.vendorId
    ? await prisma.vendor.findUnique({ where: { id: application.vendorId } })
    : await prisma.vendor.findFirst({
        where: { phone: application.phone, deletedAt: null },
      });
  if (existing && existing.status === "REJECTED") {
    return NextResponse.json(
      {
        error: {
          code: "VENDOR_REJECTED",
          message: `Phone already belongs to rejected vendor "${existing.name}". REJECTED is terminal — resolve that record before approving a new application for the same phone.`,
        },
      },
      { status: 422 },
    );
  }
  try {
    await assertVendorPhoneAvailable(application.phone, { excludeVendorId: existing?.id });
  } catch (e) {
    if (e instanceof VendorPhoneConflictError) {
      return NextResponse.json(
        { error: { code: "PHONE_CONFLICT", message: e.message } },
        { status: 422 },
      );
    }
    throw e;
  }
  const config = await marketplaceConfig();
  const commissionBps = parsed.data.commissionBps ?? config.defaultCommissionBps;
  const slug = existing ? null : await uniqueVendorSlug(application.shopName);
  // Phase 7: the public /sell intake packs description + payout
  // method into note as labelled lines — copy the parseable fields
  // into the real Vendor columns so the shop launches with its
  // description live. Unparseable notes copy nothing; the note is
  // preserved verbatim either way (applicationNote below).
  const parsedNote = parseApplicationNote(application.note);

  const result = await prisma.$transaction(async (tx) => {
    const vendor = existing
      ? await tx.vendor.update({
          where: { id: existing.id },
          data: {
            status: "ACTIVE",
            approvedAt: now,
            suspendedAt: null,
            rejectionReason: null,
            // Fill blanks only — an existing vendor's own profile
            // edits always win over the application note.
            ...(existing.descriptionBn ? {} : { descriptionBn: parsedNote.descriptionBn }),
            ...(existing.descriptionEn ? {} : { descriptionEn: parsedNote.descriptionEn }),
            ...(existing.payoutMethod ? {} : { payoutMethod: parsedNote.payoutMethod }),
            ...(existing.applicationNote ? {} : { applicationNote: application.note }),
            ...(parsed.data.commissionBps !== undefined ? { commissionBps } : {}),
          },
        })
      : await tx.vendor.create({
          data: {
            name: application.shopName,
            ownerName: application.ownerName,
            phone: application.phone,
            email: application.email,
            commissionBps,
            status: "ACTIVE",
            slug,
            addressLine: application.addressLine,
            district: application.district,
            division: application.division,
            descriptionBn: parsedNote.descriptionBn,
            descriptionEn: parsedNote.descriptionEn,
            payoutMethod: parsedNote.payoutMethod,
            applicationNote: application.note,
            approvedAt: now,
          },
        });
    const row = await tx.vendorApplication.update({
      where: { id: application.id },
      data: {
        status: "APPROVED",
        vendorId: vendor.id,
        reviewedById: guard.userId,
        reviewedAt: now,
        rejectionReason: null,
      },
    });
    return { row, vendor };
  });

  await writeAudit({
    actorId: guard.userId,
    action: "vendors.application.approve",
    entityType: "VendorApplication",
    entityId: result.row.id,
    beforeJson: { status: application.status },
    afterJson: {
      status: result.row.status,
      vendorId: result.vendor.id,
      shopName: result.vendor.name,
      commissionBps: result.vendor.commissionBps,
      vendorCreated: !existing,
      // Which note fields were copied into Vendor columns (Phase 7).
      noteFieldsCopied: {
        descriptionBn: parsedNote.descriptionBn !== null,
        descriptionEn: parsedNote.descriptionEn !== null,
        payoutMethod: parsedNote.payoutMethod,
      },
    },
    reason:
      parsed.data.reason?.trim() ||
      `Application approved — vendor "${result.vendor.name}" is ACTIVE at ${(result.vendor.commissionBps / 100).toFixed(1)}% commission.`,
  });
  return NextResponse.json({
    data: { application: publicApplication(result.row), vendorId: result.vendor.id },
    meta: { persistence: "database" },
  });
}
