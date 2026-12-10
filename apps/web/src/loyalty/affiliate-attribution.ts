/**
 * Affiliate attribution resolution — server half (Wave 3B).
 *
 * Mirrors src/reseller/store.resolveResellerAttribution exactly: a
 * submitted ?aff= code attributes the order ONLY when it names an
 * ACTIVE affiliate partner. A partner suspended after attribution is
 * still refused at credit time (the delivered hook re-checks status),
 * so capture-time ACTIVE-only is the same money guard, applied early:
 * attributing an order to a partner who could never be credited
 * would be a false promise.
 *
 * Kept in its own module (importing only prisma + the client-safe
 * normalization) so any order-create seam can import it without
 * pulling in src/loyalty/db-store.ts — which imports the orders
 * repository and would close an import cycle.
 *
 * NEVER throws and NEVER fails the order: unknown, malformed,
 * ineligible or unreadable codes all resolve to null = no
 * attribution.
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeAffiliateCode, parseAffiliateCouponGroup } from "./attribution";
import { isLoyaltyEnabled } from "./flag";
import { loadProgrammeConfig } from "./config";

export async function resolveAffiliateAttribution(
  rawCode: string | undefined | null,
): Promise<{ id: string; commissionBpsSnapshot: number } | null> {
  const code = normalizeAffiliateCode(rawCode);
  if (!code) return null;
  // Phase 1: flag OFF = no new attribution/binding.
  if (!(await isLoyaltyEnabled())) return null;
  try {
    const row = await prisma.affiliatePartner.findUnique({
      where: { code },
      select: { id: true, status: true, commissionBps: true, deletedAt: true },
    });
    if (!row || row.status !== "ACTIVE" || row.deletedAt) return null;
    // Rate snapshot for Order.affiliateCommissionBpsSnapshot: the
    // partner's own rate, else the programme default. Freezing it at
    // attribution means later rate edits never reprice this order.
    const config = await loadProgrammeConfig();
    return {
      id: row.id,
      commissionBpsSnapshot: row.commissionBps > 0
        ? row.commissionBps
        : config.affiliate.defaultCommissionBps,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Coupon-code attribution (Phase 6)                                   */
/* ------------------------------------------------------------------ */


/**
 * Resolve the partner an APPLIED coupon attributes to, or null.
 * Link forms (see attribution.ts): the explicit
 * `customerGroup = "affiliate:<CODE>"` marker wins; otherwise a
 * coupon code equal to a partner's code attributes to that partner
 * (Phase 1 domain convention). ACTIVE partners only, flag ON only —
 * inherited from resolveAffiliateAttribution. The CALLER decides
 * precedence vs a stored click / reseller / stacking policy via
 * decideAffiliateAttribution, and must only call this for a coupon
 * that actually applied. NEVER throws.
 */
export async function resolveCouponAffiliatePartner(input: {
  couponCode: string | null | undefined;
  customerGroup?: string | null;
}): Promise<{
  id: string;
  commissionBpsSnapshot: number;
  via: "MARKER" | "CODE_MATCH";
} | null> {
  const markerCode = parseAffiliateCouponGroup(input.customerGroup);
  const code = markerCode ?? input.couponCode;
  if (!code) return null;
  const resolved = await resolveAffiliateAttribution(code);
  if (!resolved) return null;
  return { ...resolved, via: markerCode ? "MARKER" : "CODE_MATCH" };
}

/* ------------------------------------------------------------------ */
/* Click stats read model (Phase 6 — portal + admin)                   */
/* ------------------------------------------------------------------ */

export interface AffiliateClickStats {
  partnerId: string;
  /** Recorded clicks (post-dedupe rows) in the window. */
  clicks: number;
  /** Clicks whose convertedOrderId is set (an order froze them). */
  convertedClicks: number;
  /** convertedClicks / clicks in basis points (0 when no clicks). */
  conversionRateBps: number;
  lastClickAt: string | null;
  /** Window start (ISO) or null for all-time. */
  since: string | null;
}

/**
 * Click counts + conversion for one partner — the read model the
 * affiliate portal and admin report share (admin's partner list
 * already aggregates the same two counts inline in
 * app/admin/loyalty/server-data.ts; this is the per-partner form).
 * Reads run regardless of the loyalty flag: turning the programme
 * off must not hide a partner's history. NEVER throws — a read
 * failure returns zeroes rather than breaking a dashboard.
 */
export async function getAffiliateClickStats(
  partnerId: string,
  options?: { sinceDays?: number },
): Promise<AffiliateClickStats> {
  const since =
    options?.sinceDays && options.sinceDays > 0
      ? new Date(Date.now() - options.sinceDays * 86_400_000)
      : null;
  const empty: AffiliateClickStats = {
    partnerId,
    clicks: 0,
    convertedClicks: 0,
    conversionRateBps: 0,
    lastClickAt: null,
    since: since?.toISOString() ?? null,
  };
  try {
    const where = {
      partnerId,
      ...(since ? { clickedAt: { gte: since } } : {}),
    };
    const [clicks, convertedClicks, latest] = await Promise.all([
      prisma.affiliateClick.count({ where }),
      prisma.affiliateClick.count({
        where: { ...where, convertedOrderId: { not: null } },
      }),
      prisma.affiliateClick.findFirst({
        where,
        orderBy: { clickedAt: "desc" },
        select: { clickedAt: true },
      }),
    ]);
    return {
      partnerId,
      clicks,
      convertedClicks,
      conversionRateBps: clicks > 0 ? Math.round((convertedClicks / clicks) * 10_000) : 0,
      lastClickAt: latest?.clickedAt.toISOString() ?? null,
      since: since?.toISOString() ?? null,
    };
  } catch {
    return empty;
  }
}
