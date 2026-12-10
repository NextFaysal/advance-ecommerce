import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@/checkout/validation";
import { writeAudit } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { vendorSellEnabled } from "@/vendors/public-presence";

// Public vendor application intake (Phase 4) — the /sell page's API.
// GET:  { enabled } so the storefront shell can show/hide the
//       "Sell on <store>" footer strip without a flag leak elsewhere.
// POST: creates a VendorApplication PENDING row — the exact queue
//       Admin → Vendors → Applications reviews (Phase 2). Gated by
//       module.vendor_portal OR module.multi_vendor; both OFF = 404,
//       indistinguishable from a route that does not exist.
//
// VendorApplication has no description/payout columns (schema owned
// by the foundation wave), so the bilingual shop description and the
// payout METHOD are packed into `note` as labelled lines the admin
// queue already displays verbatim; approval copies note to
// Vendor.applicationNote. No payout account number is collected
// publicly — that is gathered after approval (portal/KYC).

export const dynamic = "force-dynamic";

export async function GET() {
  const enabled = await vendorSellEnabled();
  return NextResponse.json(
    { data: { enabled }, meta: { persistence: "database" } },
    { headers: { "Cache-Control": "public, max-age=60" } },
  );
}

const PAYOUT_METHODS = ["BKASH", "NAGAD", "BANK", "OTHER"] as const;

const submitSchema = z
  .object({
    shopName: z.string().trim().min(2).max(120),
    ownerName: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(11).max(20),
    email: z.string().trim().email().max(200).optional().nullable(),
    addressLine: z.string().trim().min(5).max(300),
    district: z.string().trim().min(2).max(100),
    division: z.string().trim().min(2).max(100),
    descriptionBn: z.string().trim().max(1000).optional().nullable(),
    descriptionEn: z.string().trim().max(1000).optional().nullable(),
    payoutMethod: z.enum(PAYOUT_METHODS),
    // Honeypot: real applicants never see/fill this field.
    website: z.string().max(200).optional().nullable(),
  })
  .refine((v) => (v.descriptionBn ?? "") !== "" || (v.descriptionEn ?? "") !== "", {
    message: "A shop description (Bangla or English) is required.",
    path: ["descriptionBn"],
  });

function error(code: string, message: string, status: number, extra?: object) {
  return NextResponse.json({ error: { code, message, ...extra } }, { status });
}

export async function POST(req: Request) {
  if (!(await vendorSellEnabled())) {
    return error("NOT_FOUND", "Not found.", 404);
  }
  // IP placeholder: first x-forwarded-for hop until trusted-proxy setup
  // (same convention as newsletter/contact public routes).
  const ip =
    (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0]?.trim() ||
    "unknown";
  const ipLimit = await checkRateLimit(`vendor-apply-ip:${ip}`, 5, 60 * 60 * 1000);
  if (!ipLimit.allowed) {
    return error(
      "RATE_LIMITED",
      "Too many applications from this connection. Please try again later.",
      429,
      { retryAfterSeconds: ipLimit.retryAfterSeconds },
    );
  }

  const parsed = submitSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return error("VALIDATION_ERROR", "Invalid application.", 400, {
      details: parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      })),
    });
  }
  const data = parsed.data;

  // Honeypot tripped: answer like a success, persist nothing.
  if ((data.website ?? "").trim() !== "") {
    return NextResponse.json(
      { data: { status: "PENDING" }, meta: { persistence: "database" } },
      { status: 201 },
    );
  }

  const phone = normalizeBdPhone(data.phone);
  if (!phone) {
    return error(
      "VALIDATION_ERROR",
      "Phone must be a valid BD number (01[3-9]XXXXXXXX).",
      400,
      { details: [{ path: "phone", message: "Invalid BD phone number." }] },
    );
  }
  const phoneLimit = await checkRateLimit(
    `vendor-apply-phone:${phone}`,
    3,
    24 * 60 * 60 * 1000,
  );
  if (!phoneLimit.allowed) {
    return error(
      "RATE_LIMITED",
      "Too many applications for this phone number. Please try again later.",
      429,
      { retryAfterSeconds: phoneLimit.retryAfterSeconds },
    );
  }

  // Duplicate guards: one live application / vendor identity per
  // phone (portal login identity). A REJECTED application may reapply;
  // a REJECTED vendor is terminal (admin approve enforces the same).
  const [liveApplication, existingVendor] = await Promise.all([
    prisma.vendorApplication.findFirst({
      where: { phone, status: { in: ["PENDING", "APPROVED"] } },
      select: { id: true, status: true },
    }),
    prisma.vendor.findFirst({
      where: { phone, deletedAt: null },
      select: { id: true, status: true },
    }),
  ]);
  if (liveApplication?.status === "PENDING") {
    return error(
      "DUPLICATE_APPLICATION",
      "An application for this phone number is already under review.",
      409,
    );
  }
  if (liveApplication?.status === "APPROVED" || existingVendor?.status === "ACTIVE") {
    return error(
      "ALREADY_VENDOR",
      "This phone number already belongs to an approved vendor. Sign in to the vendor portal instead.",
      409,
    );
  }
  if (existingVendor) {
    return error(
      "VENDOR_EXISTS",
      "This phone number is already registered with the store. Please contact the store for help.",
      409,
    );
  }

  const note = [
    data.descriptionBn ? `Shop description (bn): ${data.descriptionBn}` : null,
    data.descriptionEn ? `Shop description (en): ${data.descriptionEn}` : null,
    `Payout method: ${data.payoutMethod} (account details to be collected after approval)`,
    "Source: public /sell application",
  ]
    .filter(Boolean)
    .join("\n");

  const row = await prisma.vendorApplication.create({
    data: {
      shopName: data.shopName,
      ownerName: data.ownerName,
      phone,
      email: data.email?.trim() ? data.email.trim() : null,
      addressLine: data.addressLine,
      district: data.district,
      division: data.division,
      note,
      status: "PENDING",
    },
    select: { id: true, status: true, createdAt: true },
  });
  await writeAudit({
    actorId: null,
    action: "vendors.application.submit",
    entityType: "VendorApplication",
    entityId: row.id,
    afterJson: { shopName: data.shopName, status: row.status, source: "public-sell" },
    reason: `Vendor application for "${data.shopName}" submitted from the public /sell page.`,
  });

  return NextResponse.json(
    {
      data: {
        applicationId: row.id,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      },
      meta: { persistence: "database" },
    },
    { status: 201 },
  );
}
