/**
 * Loyalty / referral / affiliate notifications — Phase 3.
 *
 * Typed producers over the programme-notice engine
 * (src/jobs/programme-notice.ts): bilingual SMS + email, merchant
 * channel toggles, dedupe keys per logical event, honest
 * queued/deduped/disabled/not_queued outcomes, never throws into
 * the money operation that triggered the notice.
 *
 * Wired call sites (domain, this phase):
 *  - points earned: money-db accrueLoyaltyForOrder, only when the
 *    EARN entry was newly created (replays stay silent);
 *  - referral qualified (held) / rewarded (immediate): money-db
 *    qualifyReferralReward on the GRANTED outcome, BOTH sides;
 *  - referral rewarded after hold: programme sweep maturation
 *    (src/jobs/programme-sweeps.ts), BOTH sides;
 *  - affiliate commission payable immediately (return window 0):
 *    money-db recordAffiliateCommission on RECORDED+PAYABLE;
 *    after the return window: programme sweep maturation;
 *  - points expiring (30/7-day warnings): programme sweep.
 * Affiliate portal surfaces are Phase 6 — the notice fires now so
 * partners hear about payable commission before the portal exists.
 */
import {
  enqueueProgrammeNotice,
  type ProgrammeNoticeResult,
} from "../jobs/programme-notice";

export type { ProgrammeNoticeResult };

function dateOnly(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : "";
}

/** Points credited for an order (dedupe: one notice per order). */
export async function notifyPointsEarned(input: {
  customerId: string;
  orderId: string;
  orderNo?: string;
  points: number;
  /** When held points become usable (ISO); omitted = usable now. */
  availableAtIso?: string | null;
}): Promise<ProgrammeNoticeResult> {
  const available = dateOnly(input.availableAtIso);
  const usableNow = !input.availableAtIso || new Date(input.availableAtIso).getTime() <= Date.now();
  return enqueueProgrammeNotice({
    kind: "points_earned",
    recipientType: "customer",
    recipientId: input.customerId,
    dedupeKey: `order:${input.orderId}`,
    orderId: input.orderId,
    vars: {
      points: input.points,
      orderNo: input.orderNo ?? "",
      date: usableNow ? "" : available,
    },
  });
}

/** Expiry warning for one customer + warning window (sweep-owned
 *  selection/dedupe; dedupe key carries window + earliest expiry). */
export async function notifyPointsExpiring(input: {
  customerId: string;
  points: number;
  expiryDateIso: string;
  daysLeft: number;
  windowDays: 30 | 7;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "points_expiring",
    recipientType: "customer",
    recipientId: input.customerId,
    dedupeKey: `customer:${input.customerId}:w${input.windowDays}:${dateOnly(input.expiryDateIso)}`,
    vars: {
      points: input.points,
      date: dateOnly(input.expiryDateIso),
      daysLeft: input.daysLeft,
    },
  });
}

export interface ReferralNoticeInput {
  referralId: string;
  referrerId: string;
  refereeId: string;
  referrerPoints: number;
  refereePoints: number;
  /** Hold end (ISO) for the qualified notice; null when immediate. */
  holdUntilIso?: string | null;
  orderId?: string;
}

/** Referral qualified but held — BOTH sides hear their own amount. */
export async function notifyReferralQualified(
  input: ReferralNoticeInput,
): Promise<{ referrer: ProgrammeNoticeResult; referee: ProgrammeNoticeResult }> {
  const [referrer, referee] = await Promise.all([
    enqueueProgrammeNotice({
      kind: "referral_qualified",
      recipientType: "customer",
      recipientId: input.referrerId,
      dedupeKey: `referral:${input.referralId}:referrer`,
      orderId: input.orderId,
      vars: { points: input.referrerPoints, date: dateOnly(input.holdUntilIso) },
    }),
    enqueueProgrammeNotice({
      kind: "referral_qualified",
      recipientType: "customer",
      recipientId: input.refereeId,
      dedupeKey: `referral:${input.referralId}:referee`,
      orderId: input.orderId,
      vars: { points: input.refereePoints, date: dateOnly(input.holdUntilIso) },
    }),
  ]);
  return { referrer, referee };
}

/** Referral reward usable — BOTH sides (immediate grant or sweep
 *  maturation; dedupe makes the two paths converge to one notice). */
export async function notifyReferralRewarded(
  input: ReferralNoticeInput,
): Promise<{ referrer: ProgrammeNoticeResult; referee: ProgrammeNoticeResult }> {
  const [referrer, referee] = await Promise.all([
    enqueueProgrammeNotice({
      kind: "referral_rewarded",
      recipientType: "customer",
      recipientId: input.referrerId,
      dedupeKey: `referral:${input.referralId}:referrer`,
      orderId: input.orderId,
      vars: { points: input.referrerPoints },
    }),
    enqueueProgrammeNotice({
      kind: "referral_rewarded",
      recipientType: "customer",
      recipientId: input.refereeId,
      dedupeKey: `referral:${input.referralId}:referee`,
      orderId: input.orderId,
      vars: { points: input.refereePoints },
    }),
  ]);
  return { referrer, referee };
}

/** Affiliate commission became PAYABLE (dedupe: one per commission). */
export async function notifyAffiliateCommissionPayable(input: {
  partnerId: string;
  commissionId: string;
  amountPoisha: number;
  orderId?: string;
  orderNo?: string;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "affiliate_payable",
    recipientType: "affiliate",
    recipientId: input.partnerId,
    dedupeKey: `commission:${input.commissionId}`,
    orderId: input.orderId,
    vars: { amountPoisha: input.amountPoisha, orderNo: input.orderNo ?? "" },
  });
}

/* ------------------------------------------------------------------ */
/* Phase 6: affiliate application / sale / payout lifecycle            */
/* ------------------------------------------------------------------ */

/**
 * Staff decided an affiliate application (APPROVED / REJECTED).
 * `decidedAtIso` makes a later re-decision (reject → activate) a new
 * notice while a retried producer call for the same decision dedupes
 * (same contract as vendor product/KYC decisions). The affiliate code
 * rides in vars so an approved partner can start sharing at once.
 */
export async function notifyAffiliateApplicationDecision(input: {
  partnerId: string;
  decision: "APPROVED" | "REJECTED";
  reason?: string | null;
  code?: string;
  decidedAtIso: string;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "affiliate_application_decision",
    recipientType: "affiliate",
    recipientId: input.partnerId,
    dedupeKey: `partner:${input.partnerId}:application:${input.decision}:${input.decidedAtIso}`,
    vars: {
      decision: input.decision,
      reason: (input.reason ?? "").slice(0, 300),
      code: input.code ?? "",
    },
  });
}

/**
 * New attributed sale: commission recorded PENDING until the return
 * window passes (dedupe: one per commission). When the return window
 * is 0 the commission is PAYABLE at record time and only the payable
 * notice fires — the partner is never texted twice for one sale.
 */
export async function notifyAffiliateSalePending(input: {
  partnerId: string;
  commissionId: string;
  amountPoisha: number;
  orderId?: string;
  orderNo?: string;
  /** When the commission becomes payable (ISO). */
  payableAtIso?: string | null;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "affiliate_sale_pending",
    recipientType: "affiliate",
    recipientId: input.partnerId,
    dedupeKey: `commission:${input.commissionId}:pending`,
    orderId: input.orderId,
    vars: {
      amountPoisha: input.amountPoisha,
      orderNo: input.orderNo ?? "",
      date: dateOnly(input.payableAtIso),
    },
  });
}

/** Payout request approved/rejected (dedupe: one per request+decision;
 *  a rejected request is terminal, so no re-decision can collide). */
export async function notifyAffiliatePayoutDecision(input: {
  partnerId: string;
  payoutRequestId: string;
  amountPoisha: number;
  decision: "APPROVED" | "REJECTED";
  reason?: string | null;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "affiliate_payout_decision",
    recipientType: "affiliate",
    recipientId: input.partnerId,
    dedupeKey: `payout:${input.payoutRequestId}:${input.decision}`,
    vars: {
      amountPoisha: input.amountPoisha,
      decision: input.decision,
      reason: (input.reason ?? "").slice(0, 300),
    },
  });
}

/** Payout actually paid — staff recorded an external payment
 *  (dedupe: one per request). */
export async function notifyAffiliatePayoutPaid(input: {
  partnerId: string;
  payoutRequestId: string;
  amountPoisha: number;
}): Promise<ProgrammeNoticeResult> {
  return enqueueProgrammeNotice({
    kind: "affiliate_payout_paid",
    recipientType: "affiliate",
    recipientId: input.partnerId,
    dedupeKey: `payout:${input.payoutRequestId}:PAID`,
    vars: { amountPoisha: input.amountPoisha },
  });
}
