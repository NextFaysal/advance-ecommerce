import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@/checkout/validation";
import { writeAudit } from "@/lib/audit";
import { demoVendorFlags } from "@/vendors/flags";
import { vendorStore } from "@/vendors/db-store";
import { requireVendorAdmin, vendorGuardError } from "./guard";
import { marketplaceConfig, publicVendor, uniqueVendorSlug } from "./admin-helpers";
import { revalidateStorefront } from "@/lib/revalidate-storefront";

// Vendors — admin list + create (Phase 2). Guard: flag first
// (403 FEATURE_LOCKED), then vendors.view / vendors.manage.
// Phones masked in every response. Create accepts the full profile
// (shop/owner/phone/email/commission/address/payout), defaults the
// commission from programme config, allocates a unique shop slug,
// and rejects a phone already registered to a live vendor (portal
// login is phone+OTP, so duplicates would be ambiguous).

export const dynamic = "force-dynamic";

const createVendorSchema = z.object({
  shopName: z.string().trim().min(2).max(120),
  ownerName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(11).max(20),
  email: z.string().trim().email().max(200).optional().nullable(),
  commissionBps: z.number().int().min(0).max(10000).optional(),
  status: z.enum(["PENDING", "ACTIVE"]).default("PENDING"),
  descriptionBn: z.string().trim().max(2000).optional().nullable(),
  descriptionEn: z.string().trim().max(2000).optional().nullable(),
  addressLine: z.string().trim().max(300).optional().nullable(),
  district: z.string().trim().max(100).optional().nullable(),
  division: z.string().trim().max(100).optional().nullable(),
  payoutMethod: z.enum(["BKASH", "NAGAD", "BANK"]).optional().nullable(),
  payoutAccountNote: z.string().trim().max(300).optional().nullable(),
});

export async function GET() {
  const guard = await requireVendorAdmin("vendors.view");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const [vendors, emailRows] = await Promise.all([
    vendorStore.listVendors(),
    prisma.vendor.findMany({
      where: { deletedAt: null },
      select: { id: true, email: true },
    }).catch(() => [] as { id: string; email: string | null }[]),
  ]);
  const emailOf = new Map(emailRows.map((r) => [r.id, r.email]));
  return NextResponse.json({
    data: {
      flags: demoVendorFlags.list(),
      vendors: vendors.map((v) => publicVendor(v, emailOf.get(v.id))),
    },
    meta: { persistence: "database" },
  });
}

export async function POST(req: Request) {
  revalidateStorefront();
  const guard = await requireVendorAdmin("vendors.manage");
  if (!guard.ok) return NextResponse.json(vendorGuardError(guard), { status: guard.status });
  const parsed = createVendorSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid vendor.", details: parsed.error.issues } },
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
  const duplicate = await prisma.vendor.findFirst({
    where: { phone, deletedAt: null },
    select: { id: true, name: true, status: true },
  });
  if (duplicate) {
    return NextResponse.json(
      {
        error: {
          code: "PHONE_EXISTS",
          message: `This phone is already registered to vendor "${duplicate.name}" (${duplicate.status}). Portal login is phone-based, so one vendor per phone.`,
        },
      },
      { status: 409 },
    );
  }
  const config = await marketplaceConfig();
  const slug = await uniqueVendorSlug(parsed.data.shopName);
  const row = await prisma.vendor.create({
    data: {
      name: parsed.data.shopName,
      ownerName: parsed.data.ownerName,
      phone,
      email: parsed.data.email ?? null,
      commissionBps: parsed.data.commissionBps ?? config.defaultCommissionBps,
      status: parsed.data.status,
      slug,
      descriptionBn: parsed.data.descriptionBn ?? null,
      descriptionEn: parsed.data.descriptionEn ?? null,
      addressLine: parsed.data.addressLine ?? null,
      district: parsed.data.district ?? null,
      division: parsed.data.division ?? null,
      payoutMethod: parsed.data.payoutMethod ?? null,
      payoutAccountNote: parsed.data.payoutAccountNote ?? null,
      approvedAt: parsed.data.status === "ACTIVE" ? new Date() : null,
    },
  });
  const vendor = await vendorStore.getVendor(row.id);
  await writeAudit({
    actorId: guard.userId,
    action: "vendors.create",
    entityType: "Vendor",
    entityId: row.id,
    afterJson: {
      shopName: row.name,
      status: row.status,
      commissionBps: row.commissionBps,
      slug: row.slug,
    },
    reason: `Vendor "${row.name}" created from the admin panel (${row.status}).`,
  });
  return NextResponse.json(
    {
      data: { vendor: vendor ? publicVendor(vendor, row.email) : null },
      meta: { persistence: "database" },
    },
    { status: 201 },
  );
}
