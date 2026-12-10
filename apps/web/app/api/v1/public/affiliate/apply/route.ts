import { randomInt } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { normalizeBdPhone } from "@/checkout/validation";
import { checkRateLimit } from "@/lib/rate-limit";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import {
  AFFILIATE_PAYOUT_METHODS,
  AFF_ERR,
  affiliateError,
  auditAffiliatePortal,
} from "../../../../../(store)/affiliate/_portal-lib";

// Public affiliate application intake (Phase 6) — the
// /affiliate/apply page's API. Creates an AffiliatePartner PENDING
// row: the exact queue Admin → Loyalty → Affiliates reviews
// (Phase 2 APPROVE/REJECT). Flag-gated: module.loyalty OFF = 404,
// indistinguishable from a route that does not exist (a new
// partner is a new liability channel).
//
// The attribution code + slug are minted here (AFF-XXXXXXXX) so the
// admin queue shows a ready identity; they attribute NOTHING until
// approval (attribution resolves ACTIVE partners only) and the code
// is not returned to the applicant — it is revealed in the portal
// after approval + PIN issue, so an unapproved code never circulates.
// commissionBps 0 = programme default (Phase 2 convention); admin
// SET_RATE prices future orders. No PIN is collected or set here.

export const dynamic = "force-dynamic";

const submitSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(11).max(20),
  email: z.string().trim().email().max(160).optional().nullable(),
  payoutMethod: z.enum(AFFILIATE_PAYOUT_METHODS),
  payoutAccountNote: z.string().trim().max(300).optional().nullable(),
  note: z.string().trim().max(1000).optional().nullable(),
  // Honeypot: real applicants never see/fill this field.
  website: z.string().max(200).optional().nullable(),
});

// Unambiguous alphabet (no 0/O/1/I/L) for a code humans may retype.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function mintCode(): string {
  let suffix = "";
  for (let i = 0; i < 8; i++) suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `AFF-${suffix}`;
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

// GET: { enabled } so the storefront shell can show/hide the
// affiliate footer strip (Phase 7) — the vendor-applications GET
// convention. Always 200; POST below stays 404 while OFF.
export async function GET() {
  const enabled = await isLoyaltyEnabled();
  return NextResponse.json(
    { data: { enabled }, meta: { persistence: "database" } },
    { headers: { "Cache-Control": "public, max-age=60" } },
  );
}

export async function POST(req: Request) {
  if (!(await isLoyaltyEnabled())) return AFF_ERR.notFound();
  const ip =
    (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0]?.trim() || "unknown";
  const ipLimit = await checkRateLimit(`affiliate-apply-ip:${ip}`, 5, 60 * 60 * 1000);
  if (!ipLimit.allowed) {
    return affiliateError(
      "RATE_LIMITED",
      "অনেকবার চেষ্টা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।",
      "Too many applications from this connection. Please try again later.",
      429,
      { retryAfterSeconds: ipLimit.retryAfterSeconds },
    );
  }

  const parsed = submitSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return AFF_ERR.invalid(
      parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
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
    return affiliateError(
      "INVALID_PHONE",
      "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (01 দিয়ে শুরু, ১১ ডিজিট)।",
      "Phone must be a valid BD number (01[3-9]XXXXXXXX).",
      400,
      [{ path: "phone", message: "Invalid BD phone number." }],
    );
  }
  const phoneLimit = await checkRateLimit(`affiliate-apply-phone:${phone}`, 3, 24 * 60 * 60 * 1000);
  if (!phoneLimit.allowed) {
    return affiliateError(
      "RATE_LIMITED",
      "অনেকবার চেষ্টা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।",
      "Too many applications for this phone number. Please try again later.",
      429,
      { retryAfterSeconds: phoneLimit.retryAfterSeconds },
    );
  }

  try {
    // Duplicate guard: phone is the portal login identity and is
    // DB-unique, so one partner row per phone ever. A PENDING row
    // is already under review; ACTIVE should log in; any other
    // state (SUSPENDED/REJECTED/DISABLED/deleted) is an admin
    // decision to revisit, not a fresh public application.
    const existing = await prisma.affiliatePartner.findUnique({
      where: { phone },
      select: { id: true, status: true, deletedAt: true },
    });
    if (existing && !existing.deletedAt && existing.status === "PENDING") {
      return affiliateError(
        "DUPLICATE_APPLICATION",
        "এই মোবাইল নম্বরে ইতিমধ্যে একটি আবেদন পর্যালোচনাধীন আছে।",
        "An application for this phone number is already under review.",
        409,
      );
    }
    if (existing && !existing.deletedAt && existing.status === "ACTIVE") {
      return affiliateError(
        "ALREADY_PARTNER",
        "এই মোবাইল নম্বরটি ইতিমধ্যে অ্যাফিলিয়েট পার্টনারের। সরাসরি লগইন করুন।",
        "This phone number already belongs to an affiliate partner. Log in instead.",
        409,
      );
    }
    if (existing) {
      return affiliateError(
        "PARTNER_EXISTS",
        "এই মোবাইল নম্বরটি স্টোরে আগে থেকেই নিবন্ধিত। সাহায্যের জন্য স্টোরে যোগাযোগ করুন।",
        "This phone number is already registered with the store. Please contact the store.",
        409,
      );
    }

    const applicationNote = [
      data.note ? `Where they will share: ${data.note}` : null,
      "Source: public /affiliate/apply application",
    ]
      .filter(Boolean)
      .join("\n");

    // Mint code/slug with collision retry (unique indexes are the
    // real guard; a phone race surfaces as P2002 and maps to 409).
    let partner: { id: string; status: string; createdAt: Date } | null = null;
    for (let attempt = 0; attempt < 5 && !partner; attempt++) {
      const code = mintCode();
      try {
        partner = await prisma.affiliatePartner.create({
          data: {
            name: data.name,
            phone,
            email: data.email?.trim() ? data.email.trim() : null,
            code,
            slug: code.toLowerCase(),
            commissionBps: 0,
            status: "PENDING",
            payoutMethod: data.payoutMethod,
            payoutAccountNote: data.payoutAccountNote?.trim() ? data.payoutAccountNote.trim() : null,
            applicationNote,
          },
          select: { id: true, status: true, createdAt: true },
        });
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        // Distinguish a phone race (stop, 409) from a code/slug
        // collision (retry with a fresh code).
        const clash = await prisma.affiliatePartner.findUnique({
          where: { phone },
          select: { id: true },
        });
        if (clash) {
          return affiliateError(
            "DUPLICATE_APPLICATION",
            "এই মোবাইল নম্বরে ইতিমধ্যে একটি আবেদন আছে।",
            "An application for this phone number already exists.",
            409,
          );
        }
      }
    }
    if (!partner) return AFF_ERR.dbNotReady();

    const auditRecorded = await auditAffiliatePortal({
      action: "loyalty.affiliate.application.submit",
      entityType: "AffiliatePartner",
      entityId: partner.id,
      partnerId: partner.id,
      after: { name: data.name, status: partner.status, payoutMethod: data.payoutMethod },
      reason: "Affiliate application submitted from the public /affiliate/apply page (PENDING review).",
      req,
    });

    return NextResponse.json(
      {
        data: {
          applicationId: partner.id,
          status: partner.status,
          createdAt: partner.createdAt.toISOString(),
          auditRecorded,
        },
        meta: { persistence: "database" },
      },
      { status: 201 },
    );
  } catch {
    return AFF_ERR.dbNotReady();
  }
}
