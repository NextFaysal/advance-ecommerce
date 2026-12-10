import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@advance-ecommerce/db";
import { guardError, requireAdmin } from "@/reports/guard";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import { normalizeBdPhone } from "@/checkout/validation";
import {
  LOYALTY_MANAGE_PERMISSION,
  LOYALTY_READ_PERMISSION,
  loadLoyaltyAdminData,
} from "../../../../admin/loyalty/server-data";
import {
  affiliateCodeSchema,
  affiliateSlugSchema,
  auditLoyalty,
  dbNotReady,
  featureLocked,
  isUniqueViolation,
  jsonError,
} from "../loyalty/shared";

// Affiliate admin API (Phase 2).
// GET  (loyalty.view): partners with reports (clicks, converted
//      clicks, commission orders, merchandise base, pending /
//      payable / paid / void, adjustments), recent commissions and
//      payout requests. Payout account notes only for
//      loyalty.manage holders (loader-enforced).
// POST (loyalty.manage): create a partner. Flag-gated — a new
//      partner is a new liability channel, so module.loyalty OFF
//      blocks creation. Code/slug/phone uniqueness enforced by DB
//      unique indexes (pre-checked for a clean error). Status
//      ACTIVE stamps approvedAt; PENDING records an application.
export async function GET() {
  const guard = await requireAdmin(LOYALTY_READ_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  try {
    const data = await loadLoyaltyAdminData(guard.permissions);
    return NextResponse.json({
      data: {
        affiliates: data.affiliates,
        commissions: data.commissions,
        payouts: data.payouts,
        config: data.config.affiliate,
        flagOn: data.flagOn,
      },
      meta: { persistence: "database", module: "module.loyalty" },
    });
  } catch {
    return dbNotReady();
  }
}

const createSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(6).max(20),
  email: z.string().trim().email().max(160).optional().nullable(),
  code: affiliateCodeSchema,
  slug: affiliateSlugSchema.optional().nullable(),
  commissionBps: z.number().int().min(0).max(5000).default(0),
  status: z.enum(["ACTIVE", "PENDING"]).default("PENDING"),
  payoutMethod: z.string().trim().max(40).optional().nullable(),
  payoutAccountNote: z.string().trim().max(300).optional().nullable(),
  applicationNote: z.string().trim().max(1000).optional().nullable(),
});

export async function POST(req: Request) {
  const guard = await requireAdmin(LOYALTY_MANAGE_PERMISSION);
  if (!guard.ok) return NextResponse.json(guardError(guard), { status: guard.status });
  const parsed = createSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonError(400, "INVALID_INPUT", "Invalid affiliate partner input.", parsed.error.issues);
  }
  if (!(await isLoyaltyEnabled())) return featureLocked("affiliate partner creation");
  const input = parsed.data;
  const phone = normalizeBdPhone(input.phone);
  if (!phone) return jsonError(400, "INVALID_PHONE", "Phone must be a valid Bangladesh mobile number.");
  try {
    const clash = await prisma.affiliatePartner.findFirst({
      where: {
        OR: [
          { code: input.code },
          { phone },
          ...(input.slug ? [{ slug: input.slug }] : []),
        ],
      },
      select: { code: true, phone: true, slug: true },
    });
    if (clash) {
      const field = clash.code === input.code ? "code" : clash.phone === phone ? "phone" : "slug";
      return jsonError(409, "DUPLICATE", `An affiliate partner with this ${field} already exists.`);
    }
    const partner = await prisma.affiliatePartner.create({
      data: {
        name: input.name,
        phone,
        email: input.email ?? null,
        code: input.code,
        slug: input.slug ?? null,
        commissionBps: input.commissionBps,
        status: input.status,
        payoutMethod: input.payoutMethod ?? null,
        payoutAccountNote: input.payoutAccountNote ?? null,
        applicationNote: input.applicationNote ?? null,
        approvedAt: input.status === "ACTIVE" ? new Date() : null,
      },
    });
    const auditRecorded = await auditLoyalty({
      actorId: guard.userId,
      action: "loyalty.affiliate.create",
      entityType: "AffiliatePartner",
      entityId: partner.id,
      after: {
        name: partner.name,
        partnerRef: partner.code,
        slug: partner.slug,
        commissionBps: partner.commissionBps,
        status: partner.status,
        payoutMethod: partner.payoutMethod,
      },
      reason: `Affiliate partner created from the admin panel (${input.status}).`,
      req,
    });
    return NextResponse.json(
      {
        data: {
          partner: {
            id: partner.id,
            name: partner.name,
            code: partner.code,
            slug: partner.slug,
            commissionBps: partner.commissionBps,
            status: partner.status,
          },
          auditRecorded,
        },
        meta: { persistence: "database" },
      },
      { status: 201 },
    );
  } catch (e) {
    if (isUniqueViolation(e)) {
      return jsonError(409, "DUPLICATE", "Code, slug or phone already belongs to another affiliate partner.");
    }
    return dbNotReady();
  }
}
