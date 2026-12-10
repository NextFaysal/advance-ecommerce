/**
 * Affiliate portal shared server helpers (Phase 6) — used by the
 * /affiliate pages and /api/v1/public/affiliate/** routes.
 *
 * Flag policy (consistent with admin Phase 2 + flag.ts): flag OFF
 * blocks NEW liability only. Application intake is flag-gated
 * (404 while OFF, like /sell); portal login, dashboard reads,
 * profile/PIN edits and payout REQUESTS against already-earned
 * PAYABLE commission stay available while OFF, exactly as admin
 * payout decisions on existing liability do. Turning the module
 * off must never strand a partner's money.
 *
 * Errors are coded and bilingual: { error: { code, message (bn),
 * messageEn, details? } } — clients map codes to copy, never parse
 * text (vendor _lib convention).
 */
import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";
import { prisma } from "@advance-ecommerce/db";
import { maskPhone } from "@/checkout/validation";
import { writeAudit } from "@/lib/audit";
import { loadProgrammeConfig } from "@/loyalty/config";
import { isLoyaltyEnabled } from "@/loyalty/flag";
import { payoutEligibility } from "@/loyalty/programme";
import {
  AFFILIATE_SESSION_COOKIE,
  verifyAffiliateSessionToken,
} from "@/loyalty/affiliate-portal-auth";

export const AFFILIATE_PAYOUT_METHODS = ["BKASH", "NAGAD", "BANK", "OTHER"] as const;
export type AffiliatePayoutMethod = (typeof AFFILIATE_PAYOUT_METHODS)[number];

export function affiliateError(
  code: string,
  messageBn: string,
  messageEn: string,
  status: number,
  details?: unknown,
): NextResponse {
  return NextResponse.json(
    { error: { code, message: messageBn, messageEn, ...(details !== undefined ? { details } : {}) } },
    { status },
  );
}

export const AFF_ERR = {
  unauthorized: () => affiliateError("UNAUTHORIZED", "আগে লগইন করুন।", "Please log in first.", 401),
  notFound: () => affiliateError("NOT_FOUND", "পাওয়া যায়নি।", "Not found.", 404),
  invalid: (details?: unknown) =>
    affiliateError("VALIDATION_ERROR", "কিছু তথ্য ঠিক নেই।", "Some details look wrong.", 400, details),
  dbNotReady: () =>
    affiliateError("DB_NOT_READY", "সার্ভিস এখন পাওয়া যাচ্ছে না — পরে আবার চেষ্টা করুন।", "Service unavailable — please try again later.", 503),
} as const;

export type AffiliatePartnerRow = NonNullable<
  Awaited<ReturnType<typeof prisma.affiliatePartner.findFirst>>
>;

export type AffiliateGateResult =
  | { ok: true; partnerId: string; partner: AffiliatePartnerRow }
  | { ok: false; response: NextResponse };

/**
 * Resolve the signed-in partner or the error response to return.
 * Session verification already re-checks status + sessionVersion;
 * the row load here is for the handler's own use and re-asserts
 * ACTIVE/non-deleted (defence in depth). NOT flag-gated — see the
 * flag policy above.
 */
export async function requireAffiliate(): Promise<AffiliateGateResult> {
  const store = await cookies();
  const partnerId = await verifyAffiliateSessionToken(
    store.get(AFFILIATE_SESSION_COOKIE)?.value,
  );
  if (!partnerId) return { ok: false, response: AFF_ERR.unauthorized() };
  const partner = await prisma.affiliatePartner.findFirst({
    where: { id: partnerId, deletedAt: null },
  });
  if (!partner || partner.status !== "ACTIVE") {
    return { ok: false, response: AFF_ERR.unauthorized() };
  }
  return { ok: true, partnerId, partner };
}

/**
 * Audit one partner-initiated action. actorId stays null (AuditLog
 * actor is a staff User FK); the partner is identified in afterJson
 * as partnerId. NEVER pass PINs or account notes — only changed
 * flags for those. Returns whether the row landed.
 */
export async function auditAffiliatePortal(input: {
  action: string;
  entityType: string;
  entityId: string;
  partnerId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason: string;
  req?: Request;
}): Promise<boolean> {
  const id = await writeAudit({
    actorId: null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    beforeJson: input.before ?? null,
    afterJson: { partnerId: input.partnerId, source: "affiliate-portal", ...(input.after ?? {}) },
    reason: input.reason,
    ip: input.req?.headers.get("x-forwarded-for") ?? undefined,
    userAgent: input.req?.headers.get("user-agent") ?? undefined,
  });
  return id !== null;
}

/**
 * The store origin for share links. The REQUEST's own host wins
 * (the partner is browsing the real storefront), so a stale
 * NEXT_PUBLIC_APP_URL can never send share traffic to the wrong
 * domain; env is the fallback, "" (relative link) last.
 */
export async function storeOrigin(req?: Request): Promise<string> {
  let get: (name: string) => string | null;
  if (req) {
    get = (name) => req.headers.get(name);
  } else {
    try {
      const h = headers();
      get = (name) => h.get(name);
    } catch {
      get = () => null;
    }
  }
  const host = (get("x-forwarded-host") ?? get("host") ?? "").split(",")[0]?.trim() ?? "";
  if (/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host)) {
    const protoRaw = (get("x-forwarded-proto") ?? "").split(",")[0]?.trim().toLowerCase();
    const proto = protoRaw === "http" || protoRaw === "https"
      ? protoRaw
      : host.startsWith("localhost") || host.startsWith("127.")
        ? "http"
        : "https";
    return `${proto}://${host}`;
  }
  return (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
}

export interface AffiliateDashboard {
  partner: {
    id: string;
    name: string;
    phoneMasked: string;
    email: string | null;
    code: string;
    slug: string | null;
    status: string;
    /** Effective rate: partner's own, else programme default. */
    commissionBps: number;
    payoutMethod: string | null;
    payoutAccountNote: string | null;
  };
  shareLink: string;
  flagOn: boolean;
  config: { windowDays: number; returnWindowDays: number; minPayoutPoisha: number };
  clicks: { total: number; converted: number };
  ordersTotal: number;
  balances: {
    pendingPoisha: number;
    /** PAYABLE not yet allocated to a payout request — requestable. */
    payablePoisha: number;
    /** PAYABLE already allocated to PENDING/APPROVED requests. */
    inRequestsPoisha: number;
    paidPoisha: number;
    voidPoisha: number;
    adjustmentsPoisha: number;
    payoutEligible: boolean;
    shortfallPoisha: number;
  };
  orders: Array<{
    orderId: string;
    orderNo: string;
    status: string;
    totalPoisha: number;
    customerName: string;
    customerPhoneMasked: string;
    createdAt: string;
    commissionPoisha: number | null;
    commissionStatus: string | null;
  }>;
  commissions: Array<{
    id: string;
    orderId: string;
    basePoisha: number;
    amountPoisha: number;
    adjustmentPoisha: number;
    netPoisha: number;
    status: string;
    createdAt: string;
    payableAt: string | null;
    paidAt: string | null;
  }>;
  payoutRequests: Array<{
    id: string;
    amountPoisha: number;
    method: string;
    status: string;
    createdAt: string;
    paidAt: string | null;
  }>;
}

/**
 * The partner's OWN dashboard read model. Customer phones are
 * MASKED; commission values are net of signed adjustments
 * (amount + adjustment), matching the admin payout allocation.
 */
export async function buildAffiliateDashboard(
  partner: AffiliatePartnerRow,
  origin: string,
): Promise<AffiliateDashboard> {
  const [config, flagOn, grouped, unallocated, adjustments, clickTotal, clickConverted, ordersTotal, orderRows, commissionRows, payoutRows] =
    await Promise.all([
      loadProgrammeConfig(),
      isLoyaltyEnabled(),
      prisma.affiliateCommission.groupBy({
        by: ["status"],
        where: { partnerId: partner.id },
        _sum: { amountPoisha: true, adjustmentPoisha: true },
      }),
      prisma.affiliateCommission.aggregate({
        where: { partnerId: partner.id, status: "PAYABLE", payoutRequestId: null },
        _sum: { amountPoisha: true, adjustmentPoisha: true },
        _count: { _all: true },
      }),
      prisma.affiliateCommission.aggregate({
        where: { partnerId: partner.id, status: { not: "VOID" } },
        _sum: { adjustmentPoisha: true },
      }),
      prisma.affiliateClick.count({ where: { partnerId: partner.id } }),
      prisma.affiliateClick.count({
        where: { partnerId: partner.id, convertedOrderId: { not: null } },
      }),
      prisma.order.count({
        where: { affiliatePartnerId: partner.id, deletedAt: null },
      }),
      prisma.order.findMany({
        where: { affiliatePartnerId: partner.id, deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          orderNo: true,
          status: true,
          totalPoisha: true,
          customerName: true,
          customerPhone: true,
          createdAt: true,
        },
      }),
      prisma.affiliateCommission.findMany({
        where: { partnerId: partner.id },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          orderId: true,
          basePoisha: true,
          amountPoisha: true,
          adjustmentPoisha: true,
          status: true,
          createdAt: true,
          payableAt: true,
          paidAt: true,
        },
      }),
      prisma.affiliatePayoutRequest.findMany({
        where: { partnerId: partner.id },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          amountPoisha: true,
          method: true,
          status: true,
          createdAt: true,
          paidAt: true,
        },
      }),
    ]);

  const netByStatus = new Map<string, number>();
  for (const g of grouped) {
    netByStatus.set(g.status, (g._sum.amountPoisha ?? 0) + (g._sum.adjustmentPoisha ?? 0));
  }
  const payableTotal = netByStatus.get("PAYABLE") ?? 0;
  const payablePoisha =
    (unallocated._sum.amountPoisha ?? 0) + (unallocated._sum.adjustmentPoisha ?? 0);
  const eligibility = payoutEligibility({ payablePoisha, config });

  // Latest commission per listed order (rows are newest-first).
  const commissionByOrder = new Map<string, (typeof commissionRows)[number]>();
  for (const c of commissionRows) {
    if (!commissionByOrder.has(c.orderId)) commissionByOrder.set(c.orderId, c);
  }

  return {
    partner: {
      id: partner.id,
      name: partner.name,
      phoneMasked: maskPhone(partner.phone),
      email: partner.email,
      code: partner.code,
      slug: partner.slug,
      status: partner.status,
      commissionBps:
        partner.commissionBps > 0 ? partner.commissionBps : config.affiliate.defaultCommissionBps,
      payoutMethod: partner.payoutMethod,
      payoutAccountNote: partner.payoutAccountNote,
    },
    shareLink: `${origin}/?aff=${encodeURIComponent(partner.code)}`,
    flagOn,
    config: {
      windowDays: config.affiliate.windowDays,
      returnWindowDays: config.affiliate.returnWindowDays,
      minPayoutPoisha: config.affiliate.minPayoutPoisha,
    },
    clicks: { total: clickTotal, converted: clickConverted },
    ordersTotal,
    balances: {
      pendingPoisha: netByStatus.get("PENDING") ?? 0,
      payablePoisha,
      inRequestsPoisha: payableTotal - payablePoisha,
      paidPoisha: netByStatus.get("PAID") ?? 0,
      voidPoisha: netByStatus.get("VOID") ?? 0,
      adjustmentsPoisha: adjustments._sum.adjustmentPoisha ?? 0,
      payoutEligible: eligibility.eligible,
      shortfallPoisha: eligibility.shortfallPoisha,
    },
    orders: orderRows.map((o) => {
      const c = commissionByOrder.get(o.id);
      return {
        orderId: o.id,
        orderNo: o.orderNo,
        status: o.status,
        totalPoisha: o.totalPoisha,
        customerName: o.customerName,
        customerPhoneMasked: maskPhone(o.customerPhone),
        createdAt: o.createdAt.toISOString(),
        commissionPoisha: c ? c.amountPoisha + c.adjustmentPoisha : null,
        commissionStatus: c?.status ?? null,
      };
    }),
    commissions: commissionRows.map((c) => ({
      id: c.id,
      orderId: c.orderId,
      basePoisha: c.basePoisha,
      amountPoisha: c.amountPoisha,
      adjustmentPoisha: c.adjustmentPoisha,
      netPoisha: c.amountPoisha + c.adjustmentPoisha,
      status: c.status,
      createdAt: c.createdAt.toISOString(),
      payableAt: c.payableAt?.toISOString() ?? null,
      paidAt: c.paidAt?.toISOString() ?? null,
    })),
    payoutRequests: payoutRows.map((r) => ({
      id: r.id,
      amountPoisha: r.amountPoisha,
      method: r.method,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      paidAt: r.paidAt?.toISOString() ?? null,
    })),
  };
}
