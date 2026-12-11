/**
 * Funnel offer accept — doc 34 §3.7 (wave L8). The ONLY runtime
 * that turns an upsell/downsell accept into money movement, and it
 * moves money exclusively through the platform's order machinery:
 *
 *   1. AMEND (primary): the discounted line is appended to the
 *      SAME order by `src/orders/edit.ts` (editOrderItems) — its
 *      transaction recomputes pricing/shipping/coupon/VAT and moves
 *      the stock ledger, exactly like a staff edit. The discount is
 *      an INPUT the service validates against its own catalog
 *      snapshot (discount-only, never above catalog); no total is
 *      ever computed here.
 *   2. FALLBACK (when edit.ts refuses — bundle offer variant,
 *      oversell, already shipped, priced-merge conflict): a HELD
 *      second order is created through createOrderRecord — the same
 *      funnel the public route and the abandoned-checkout
 *      conversion use (live snapshots, shipping engine,
 *      computePricing, fraud scoring) — priced with the same
 *      server-computed discount, cross-referenced by notes on BOTH
 *      orders and held (heldAt/heldReason) for staff to merge via
 *      src/orders/merge.ts or ship as a companion parcel.
 *
 * Guards are ALL server-side (the step page's checks are UX only):
 * signed token (signature + expiry), order number ↔ token binding,
 * phone match against the order row (the §3.7 ownership re-proof),
 * funnel PUBLISHED, step is an offer step of that funnel, §5.4
 * window (60 minutes from order creation, token expiry — whichever
 * ends first), COD + not-yet-paid only (§5.4: a prepaid upsell has
 * no collection path), terminal order states refused outright.
 *
 * Idempotency is two-layered like checkout's: a durable marker
 * OrderNote (`[funnel-accept:<stepId>]`) written on every completed
 * accept + the route's in-process claim for concurrent double-taps.
 * A replayed accept returns the original outcome — the line is
 * never added twice. The fallback's create carries a deterministic
 * idempotency key, so even a crash-retry adopts the same order.
 *
 * Sequencing (audit F2b): an accept must also be a legal NEXT step
 * for this order — the completed accepts on the order must lie on
 * one journey path through the funnel's forward-only step graph,
 * and the target must be reachable on that path (an accepted
 * step's decline branch is closed). Accepting both branches of a
 * fork, or a step the journey has already passed, is refused with
 * STEP_OUT_OF_SEQUENCE. See isLegalNextAccept.
 *
 * Durable claim (audit F2b): before any money moves, the accept
 * takes a DB-backed claim — a `[funnel-accept-claim:<stepId>]`
 * OrderNote written under the order row's FOR UPDATE lock (the
 * same note is later rewritten in place into the completed
 * `[funnel-accept:<stepId>]` marker). A concurrent accept sees the
 * claim and waits (ACCEPT_IN_PROGRESS); a crashed attempt's stale
 * claim is reconciled against the money state it may have left
 * (fallback order by its deterministic key, or the amended line
 * measured against the claim's pre-attempt quantity baseline)
 * before any new money moves — a crash/retry or cross-instance
 * race can never add the line twice.
 */
import { prisma } from "@advance-ecommerce/db";
import { qtyNumber, qtyToMilli } from "@/lib/quantity";
import { landingCatalogQueriesPublic } from "@/landing/catalog";
import { editOrderItems } from "@/orders/edit";
import {
  createOrderRecord,
  findOrderByIdempotencyKey,
  getVariantSnapshots,
  listOrdersByPhoneSlim,
  orderRowToEnriched,
} from "@/orders/repository";
import { publishOrderCreated } from "@/orders/event-bus";
import {
  ADVANCE_REASON_LABELS,
  percentAdvancePoisha,
  pickAdvanceRequirement,
  type AdvanceCandidate,
} from "@/orders/advance";
import { computeOrderShipping, zoneForDistrict } from "@/checkout/shipping";
import { computePricing } from "@/checkout/pricing";
import { assembleFraudInput, fraudEnforcement } from "@/checkout/order-enrichment";
import { loadOrderRules } from "@/checkout/order-rules";
import { normalizeBdPhone, type BdAddress } from "@/checkout/validation";
import { scoreFraud } from "@/fraud/scoring";
import { fraudReasonsSnapshot } from "@/fraud/reasons";
import {
  BundleStockError,
  PreorderCapError,
  productTypesEnabledInDb,
} from "@/catalog/product-types";
import { recordFunnelConversionForOrder } from "@/marketing/experiments";
import { funnelStore } from "./store";
import { verifyFunnelToken, FUNNEL_TOKEN_TTL_MS } from "./token";
import { resolveStepOffer, type ResolvedStepOffer } from "./offer";
import type { Funnel, FunnelStep, StepOffer } from "./types";

export type FunnelAmendResult =
  | {
      ok: true;
      path: "amended" | "fallback_order" | "already_applied";
      orderNo: string;
      /** The ORIGINAL order's total after the accept (unchanged on the fallback path). */
      totalPoisha: number;
      fallbackOrderNo: string | null;
      /** Where an accept routes next (the step's configured target). */
      acceptStepId: string;
      funnelSlug: string;
    }
  | { ok: false; code: string; messageBn: string; messageEn: string; httpStatus: number };

const fail = (
  code: string,
  messageBn: string,
  messageEn: string,
  httpStatus: number,
): FunnelAmendResult => ({ ok: false, code, messageBn, messageEn, httpStatus });

type OfferStep = Extract<FunnelStep, { kind: "upsell" | "downsell" }>;

/** Order states where an accept must not resurrect anything —
 *  no amend, no companion order (merge/companion semantics break). */
const TERMINAL_REFUSAL_STATUSES: ReadonlySet<string> = new Set([
  "CANCELLED",
  "REFUNDED",
  "RETURNED",
  "RETURN_REQUESTED",
  "RETURNING",
  "FAILED",
  "EXCHANGED",
]);

function markerFor(stepId: string): string {
  return `[funnel-accept:${stepId}]`;
}

function ruleTextBn(offer: StepOffer): string {
  if (!offer.discount) return "ছাড় ছাড়া (পূর্ণ দামে)";
  return offer.discount.kind === "percent"
    ? `${offer.discount.pct}% ছাড়`
    : `${offer.discount.poisha} পয়সা ছাড়`;
}

function ruleTextEn(offer: StepOffer): string {
  if (!offer.discount) return "no discount (full price)";
  return offer.discount.kind === "percent"
    ? `${offer.discount.pct}% off`
    : `${offer.discount.poisha} poisha off`;
}

interface AcceptContext {
  funnel: Funnel;
  step: OfferStep;
  resolved: ResolvedStepOffer;
  order: {
    id: string;
    orderNo: string;
    customerName: string;
    customerPhone: string;
    division: string;
    district: string;
    upazila: string;
    union: string | null;
    addressLine: string;
    totalPoisha: number;
    /** The original order's recorded locale (language wave L1) —
     *  the fallback companion order inherits it. */
    locale: string;
    /** Programme attribution (Phase 3): the original order's affiliate
     *  partner + winning commission channel — the fallback
     *  companion order inherits the affiliate attribution (it is the
     *  same customer's same funnel session). Referral needs no
     *  inheritance: binding is customer-level and already happened
     *  (or not) at the original order's create. */
    affiliatePartnerId: string | null;
    commissionChannel: string | null;
  };
}

/** The completed-accept marker text (the durable idempotency
 *  record every reader — this module, the amend route, the step
 *  page, funnel analytics — parses back). */
function markerNoteText(ctx: AcceptContext, path: "amended" | "fallback", fallbackOrderNo: string | null): string {
  const { funnel, step, resolved } = ctx;
  return (
    `${markerFor(step.id)} path=${path}${fallbackOrderNo ? ` fallbackOrderNo=${fallbackOrderNo}` : ""} — ` +
    `ফানেল অফার গৃহীত হয়েছে: ফানেল "${funnel.name}" (${funnel.id}), ${step.kind} ধাপ ${step.id}। ` +
    `${resolved.sku}: ক্যাটালগ দাম ${resolved.livePricePoisha} পয়সা → নেওয়া হয়েছে ${resolved.finalPricePoisha} পয়সা (${ruleTextBn(step.offer)})। ` +
    (path === "amended"
      ? `লাইনটি এই অর্ডারেই যোগ হয়েছে; মোট অর্ডার সম্পাদনা সেবা দিয়ে পুনরায় হিসাব করা হয়েছে।`
      : `লাইনটি এই অর্ডারে যোগ করা যায়নি — আলাদা হোল্ড-করা অর্ডার ${fallbackOrderNo} তৈরি হয়েছে; মার্জ করুন অথবা সঙ্গী পার্সেল হিসেবে পাঠান।`) +
    ` / Funnel offer accepted: funnel "${funnel.name}" (${funnel.id}), ${step.kind} step ${step.id}. ` +
    `${resolved.sku}: catalog ${resolved.livePricePoisha} poisha → charged ${resolved.finalPricePoisha} poisha (${ruleTextEn(step.offer)}). ` +
    (path === "amended"
      ? `The line was appended to THIS order; totals were recomputed by the order edit service.`
      : `The line could not be amended into this order — held order ${fallbackOrderNo} was created instead; merge it or ship it as a companion parcel.`)
  );
}

/* ------------------------------------------------------------------ */
/* Step sequencing (audit F2b)                                         */
/* ------------------------------------------------------------------ */

/** Offer steps with a COMPLETED accept on the order, parsed from
 *  the durable marker notes. Claim notes carry a distinct
 *  `[funnel-accept-claim:…]` prefix and never match this parse. */
function acceptedStepIdsFromNotes(notes: readonly { text: string }[]): Set<string> {
  const out = new Set<string>();
  for (const n of notes) {
    for (const m of n.text.matchAll(/\[funnel-accept:([^\]]+)\]/g)) out.add(m[1]);
  }
  return out;
}

/**
 * Is accepting `targetStepId` a legal NEXT step for an order whose
 * completed accepts are `acceptedStepIds`?
 *
 * The funnel graph is forward-only (validate.ts: every edge —
 * sequential, accept, decline — points to a strictly later step),
 * and a customer's journey through it is ONE path. Declines are
 * navigation, not records, so the durable truth is the accept set,
 * and legality is path consistency with it:
 *
 *   - every completed accept must lie on a single path from the
 *     entry to the target, in array order, each exited through its
 *     ACCEPT edge (accepting a step closes its decline branch —
 *     the classic upsell/downsell pair is mutually exclusive);
 *   - the target must still be ahead of the journey: an accept
 *     already completed at or beyond the target's position means
 *     the customer has passed this step.
 *
 * Anything else (accepting the downsell after taking the upsell,
 * accepting an earlier step after a later one, accepting a step
 * only reachable through a closed branch) is refused.
 */
export function isLegalNextAccept(
  funnel: Funnel,
  acceptedStepIds: ReadonlySet<string>,
  targetStepId: string,
): boolean {
  const indexById = new Map(funnel.steps.map((s, i) => [s.id, i] as const));
  const targetIdx = indexById.get(targetStepId);
  if (targetIdx === undefined) return false;
  const acceptedIdx = [...acceptedStepIds]
    .map((id) => indexById.get(id))
    .filter((i): i is number => i !== undefined)
    .sort((a, b) => a - b);
  if (acceptedIdx.some((i) => i >= targetIdx)) return false;

  const edgesFrom = (idx: number): number[] => {
    const step = funnel.steps[idx];
    if (step.kind === "upsell" || step.kind === "downsell") {
      const out: number[] = [];
      for (const t of [step.acceptStepId, step.declineStepId]) {
        const ti = indexById.get(t);
        if (ti !== undefined) out.push(ti);
      }
      return out;
    }
    if (step.kind === "thank_you") return [];
    return idx + 1 < funnel.steps.length ? [idx + 1] : [];
  };
  // Reachability under the journey rule: an already-accepted offer
  // step may only be exited through its accept edge; every other
  // step keeps all of its edges.
  const reachable = (from: number, to: number): boolean => {
    const seen = new Set<number>([from]);
    const stack = [from];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === to) return true;
      const step = funnel.steps[cur];
      let next = edgesFrom(cur);
      if ((step.kind === "upsell" || step.kind === "downsell") && acceptedStepIds.has(step.id)) {
        const ai = indexById.get(step.acceptStepId);
        next = ai === undefined ? [] : [ai];
      }
      for (const n of next) {
        if (!seen.has(n)) {
          seen.add(n);
          stack.push(n);
        }
      }
    }
    return false;
  };
  // Walk the journey: entry -> each completed accept in order
  // (leaving each by its accept edge) -> the target.
  let cursor = 0;
  for (const a of acceptedIdx) {
    if (!reachable(cursor, a)) return false;
    const step = funnel.steps[a];
    if (step.kind !== "upsell" && step.kind !== "downsell") return false;
    const ai = indexById.get(step.acceptStepId);
    if (ai === undefined) return false;
    cursor = ai;
  }
  return reachable(cursor, targetIdx);
}

/* ------------------------------------------------------------------ */
/* Durable accept claim (audit F2b)                                    */
/* ------------------------------------------------------------------ */

/** A claim older than this is treated as a crashed attempt and
 *  reconciled; younger means a twin attempt is still running (an
 *  accept completes in seconds — the route's in-process claim
 *  already covers same-instance twins, this covers the rest). */
const CLAIM_STALE_MS = 120_000;

function claimMarkerFor(stepId: string): string {
  return `[funnel-accept-claim:${stepId}]`;
}

interface AcceptClaim {
  noteId: string;
  variantId: string;
  pricePoisha: number;
  /** Milli-quantity of (variantId @ pricePoisha) lines on the
   *  order BEFORE this attempt — the reconciliation baseline: a
   *  committed amend raises it by exactly the offer quantity. */
  baseMilliQty: number;
  claimedAtMs: number;
}

function claimNoteText(stepId: string, claim: AcceptClaim): string {
  return (
    `${claimMarkerFor(stepId)} state=claimed at=${new Date(claim.claimedAtMs).toISOString()} ` +
    `variantId=${claim.variantId} pricePoisha=${claim.pricePoisha} baseMilliQty=${claim.baseMilliQty}`
  );
}

function parseClaimNote(note: { id: string; text: string; createdAt: Date }): AcceptClaim | null {
  const variantId = /variantId=(\S+)/.exec(note.text)?.[1];
  const pricePoisha = Number(/pricePoisha=(\d+)/.exec(note.text)?.[1]);
  const baseMilliQty = Number(/baseMilliQty=(\d+)/.exec(note.text)?.[1]);
  if (!variantId || !Number.isFinite(pricePoisha) || !Number.isFinite(baseMilliQty)) return null;
  return { noteId: note.id, variantId, pricePoisha, baseMilliQty, claimedAtMs: note.createdAt.getTime() };
}

/** Total milli-quantity of the order's lines for one variant at
 *  one unit price — the amend's footprint measure. */
async function matchingMilliQty(orderId: string, variantId: string, pricePoisha: number): Promise<number> {
  const items = await prisma.orderItem.findMany({
    where: { orderId, variantId, unitPricePoisha: pricePoisha },
    select: { quantity: true },
  });
  return items.reduce((sum, i) => sum + qtyToMilli(qtyNumber(i.quantity)), 0);
}

type ClaimOutcome =
  | { kind: "mine"; claim: AcceptClaim }
  | { kind: "already"; fallbackOrderNo: string | null }
  | { kind: "in_progress" }
  | { kind: "out_of_sequence" }
  | {
      kind: "reconciled";
      path: "amended" | "fallback_order";
      fallbackOrderNo: string | null;
      totalPoisha: number;
    };

/**
 * Take (or resolve) this step's durable claim for the order,
 * BEFORE any money moves. Everything is decided inside one
 * transaction under the order row's FOR UPDATE lock, so accepts
 * for the same order — any step, any instance — serialize here:
 *
 *   - a completed marker already exists -> "already" (its outcome);
 *   - sequencing is re-verified under the lock against the
 *     completed accepts visible NOW -> "out_of_sequence";
 *   - a fresh claim by a twin attempt -> "in_progress";
 *   - a STALE claim (crashed attempt) is reconciled against the
 *     money state: the fallback order (deterministic idempotency
 *     key) or the amended line (quantity above the claim's
 *     baseline) finalizes the claim note into the completed
 *     marker and reports "reconciled"; no trace of money means
 *     the claim is taken over and this attempt proceeds;
 *   - otherwise a new claim note is written -> "mine".
 */
async function claimAccept(ctx: AcceptContext, baseMilliQty: number): Promise<ClaimOutcome> {
  const { funnel, step, order } = ctx;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${order.id} FOR UPDATE`;
    const notes = await tx.orderNote.findMany({
      where: { orderId: order.id, text: { contains: "[funnel-accept" } },
      select: { id: true, text: true, createdAt: true },
    });
    const completed = notes.find((n) => n.text.includes(markerFor(step.id)));
    if (completed) {
      const m = /fallbackOrderNo=([A-Za-z0-9-]+)/.exec(completed.text);
      return { kind: "already", fallbackOrderNo: m ? m[1] : null } as ClaimOutcome;
    }
    if (!isLegalNextAccept(funnel, acceptedStepIdsFromNotes(notes), step.id)) {
      return { kind: "out_of_sequence" } as ClaimOutcome;
    }
    const now = Date.now();
    const claimNote = notes.find((n) => n.text.includes(claimMarkerFor(step.id)));
    if (!claimNote) {
      const claim: AcceptClaim = {
        noteId: "",
        variantId: ctx.resolved.variantId,
        pricePoisha: ctx.resolved.finalPricePoisha,
        baseMilliQty,
        claimedAtMs: now,
      };
      const created = await tx.orderNote.create({
        data: { orderId: order.id, authorId: null, text: claimNoteText(step.id, claim) },
      });
      return { kind: "mine", claim: { ...claim, noteId: created.id } } as ClaimOutcome;
    }
    const prior = parseClaimNote(claimNote);
    if (prior === null || now - prior.claimedAtMs < CLAIM_STALE_MS) {
      return { kind: "in_progress" } as ClaimOutcome;
    }
    // Stale claim — reconcile before any new money moves.
    const fallbackOrder = await tx.order.findUnique({
      where: { idempotencyKey: `funnel-fallback-${order.id}-${step.id}` },
      select: { id: true, orderNo: true },
    });
    if (fallbackOrder) {
      await tx.orderNote.update({
        where: { id: claimNote.id },
        data: { text: markerNoteText(ctx, "fallback", fallbackOrder.orderNo) },
      });
      const fresh = await tx.order.findUnique({
        where: { id: order.id },
        select: { totalPoisha: true },
      });
      return {
        kind: "reconciled",
        path: "fallback_order",
        fallbackOrderNo: fallbackOrder.orderNo,
        totalPoisha: fresh?.totalPoisha ?? order.totalPoisha,
      } as ClaimOutcome;
    }
    const items = await tx.orderItem.findMany({
      where: { orderId: order.id, variantId: prior.variantId, unitPricePoisha: prior.pricePoisha },
      select: { quantity: true },
    });
    const nowMilliQty = items.reduce((sum, i) => sum + qtyToMilli(qtyNumber(i.quantity)), 0);
    if (nowMilliQty > prior.baseMilliQty) {
      await tx.orderNote.update({
        where: { id: claimNote.id },
        data: { text: markerNoteText(ctx, "amended", null) },
      });
      const fresh = await tx.order.findUnique({
        where: { id: order.id },
        select: { totalPoisha: true },
      });
      return {
        kind: "reconciled",
        path: "amended",
        fallbackOrderNo: null,
        totalPoisha: fresh?.totalPoisha ?? order.totalPoisha,
      } as ClaimOutcome;
    }
    // No money moved — take the claim over for this attempt.
    const claim: AcceptClaim = {
      noteId: claimNote.id,
      variantId: ctx.resolved.variantId,
      pricePoisha: ctx.resolved.finalPricePoisha,
      baseMilliQty: nowMilliQty,
      claimedAtMs: now,
    };
    await tx.orderNote.update({
      where: { id: claimNote.id },
      data: { text: claimNoteText(step.id, claim) },
    });
    return { kind: "mine", claim } as ClaimOutcome;
  });
}

/** Rewrite the claim note into the completed marker (success). */
async function finalizeClaimNote(
  claim: AcceptClaim,
  ctx: AcceptContext,
  path: "amended" | "fallback",
  fallbackOrderNo: string | null,
): Promise<void> {
  await prisma.orderNote.update({
    where: { id: claim.noteId },
    data: { text: markerNoteText(ctx, path, fallbackOrderNo) },
  });
}

/** Delete the claim note (the attempt provably moved no money, so
 *  a later retry starts clean). Best-effort: a leftover claim is
 *  reconciled by the stale-claim path on the next attempt. */
async function releaseClaimNote(claim: AcceptClaim): Promise<void> {
  await prisma.orderNote.delete({ where: { id: claim.noteId } }).catch(() => undefined);
}

/**
 * After an UNEXPECTED failure mid-accept (the money path threw —
 * e.g. the fallback order committed but its hold update failed),
 * settle the claim against the money state instead of blindly
 * releasing it: finalize to the truth when money moved, release
 * when it provably did not, and report "unknown" (claim left for
 * the stale-claim reconciliation) when settling itself fails.
 */
async function settleClaimAfterError(
  ctx: AcceptContext,
  claim: AcceptClaim,
): Promise<
  | { kind: "settled"; path: "amended" | "fallback_order"; fallbackOrderNo: string | null; totalPoisha: number }
  | { kind: "released" }
  | { kind: "unknown" }
> {
  const { step, order } = ctx;
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${order.id} FOR UPDATE`;
      const fallbackOrder = await tx.order.findUnique({
        where: { idempotencyKey: `funnel-fallback-${order.id}-${step.id}` },
        select: { id: true, orderNo: true },
      });
      const fresh = await tx.order.findUnique({
        where: { id: order.id },
        select: { totalPoisha: true },
      });
      const totalPoisha = fresh?.totalPoisha ?? order.totalPoisha;
      if (fallbackOrder) {
        await tx.orderNote.update({
          where: { id: claim.noteId },
          data: { text: markerNoteText(ctx, "fallback", fallbackOrder.orderNo) },
        });
        return {
          kind: "settled",
          path: "fallback_order",
          fallbackOrderNo: fallbackOrder.orderNo,
          totalPoisha,
        } as const;
      }
      const items = await tx.orderItem.findMany({
        where: { orderId: order.id, variantId: claim.variantId, unitPricePoisha: claim.pricePoisha },
        select: { quantity: true },
      });
      const nowMilliQty = items.reduce((sum, i) => sum + qtyToMilli(qtyNumber(i.quantity)), 0);
      if (nowMilliQty > claim.baseMilliQty) {
        await tx.orderNote.update({
          where: { id: claim.noteId },
          data: { text: markerNoteText(ctx, "amended", null) },
        });
        return { kind: "settled", path: "amended", fallbackOrderNo: null, totalPoisha } as const;
      }
      await tx.orderNote.delete({ where: { id: claim.noteId } });
      return { kind: "released" } as const;
    });
  } catch {
    return { kind: "unknown" };
  }
}

async function recordConversion(visitorId: string | null, orderId: string, funnelId: string): Promise<void> {
  // Analytics never fail an accept (the seam itself dedupes per order).
  await recordFunnelConversionForOrder(visitorId, orderId, funnelId).catch(() => []);
}

/**
 * The held-second-order fallback (§3.7). Priced with the same
 * server-computed discount as the amend would have used; totals
 * come from the shipping engine + computePricing; fraud scoring
 * runs exactly like the abandoned-checkout conversion.
 */
async function createFallbackOrder(
  ctx: AcceptContext,
  amendRefusalCode: string,
): Promise<{ orderId: string; orderNo: string } | FunnelAmendResult> {
  const { funnel, step, resolved, order } = ctx;
  const snapshots = await getVariantSnapshots([resolved.variantId]);
  const snap = snapshots.get(resolved.variantId);
  if (!snap) {
    return fail("OFFER_UNAVAILABLE", "অফারের পণ্যটি এখন পাওয়া যাচ্ছে না।", "The offer product is no longer available.", 409);
  }
  const typesOn = await productTypesEnabledInDb();
  const availableStock =
    typesOn && snap.productType === "BUNDLE" && snap.bundleAvailability !== null
      ? snap.bundleAvailability
      : snap.stock;
  if (availableStock < 1) {
    return fail(
      "INSUFFICIENT_STOCK",
      "দুঃখিত, অফারের পণ্যটির স্টক এই মুহূর্তে শেষ।",
      "Sorry, the offer product is out of stock right now.",
      409,
    );
  }

  const subtotalPoisha = resolved.finalPricePoisha;
  const shipping = await computeOrderShipping({
    district: order.district,
    shippingMethod: zoneForDistrict(order.district),
    totalWeightGrams: snap.weightGrams,
    subtotalPoisha,
  });
  const pricing = computePricing({
    itemsSubtotalPoisha: subtotalPoisha,
    couponDiscountPoisha: 0,
    shippingPoisha: shipping.shippingPoisha,
    codFeePoisha: shipping.codFeePoisha,
    taxBps: 0,
  });

  const priorOrders = await listOrdersByPhoneSlim(order.customerPhone);
  const assessment = scoreFraud(
    await assembleFraudInput({
      phone: order.customerPhone,
      address: { division: order.division, district: order.district, upazila: order.upazila },
      paymentMethod: "cod",
      totalPoisha: pricing.grandTotalPoisha,
      itemKeys: [resolved.variantId],
      priorOrders,
      now: new Date().toISOString(),
    }),
  );
  const enforcement = fraudEnforcement(assessment);
  if (enforcement.blocked) {
    return fail(
      "FRAUD_BLOCKED",
      "দুঃখিত, অফারটি যোগ করা যাচ্ছে না। সহায়তার জন্য আমাদের সাথে যোগাযোগ করুন।",
      "Sorry, the offer cannot be added. Please contact support for help.",
      422,
    );
  }
  const advanceCandidates: AdvanceCandidate[] = [];
  if (enforcement.advanceRequired) {
    const rules = await loadOrderRules();
    advanceCandidates.push({
      amountPoisha: percentAdvancePoisha(pricing.grandTotalPoisha, rules.advancePercent),
      reason: ADVANCE_REASON_LABELS.fraud_review,
    });
  }
  const advanceRequirement = pickAdvanceRequirement(advanceCandidates);

  const address: BdAddress = {
    division: order.division,
    district: order.district,
    upazila: order.upazila,
    union: order.union || undefined,
    addressLine: order.addressLine,
  };
  const note =
    `ফানেল আপসেল ফলব্যাক — মূল অর্ডার ${order.orderNo}-তে অফারটি সরাসরি যোগ করা যায়নি (সম্পাদনা সেবা ফিরিয়েছে: ${amendRefusalCode})। ` +
    `ফানেল "${funnel.name}" (${funnel.id}), ${step.kind} ধাপ ${step.id}। ${resolved.sku}: ক্যাটালগ দাম ${resolved.livePricePoisha} পয়সা → নেওয়া হয়েছে ${resolved.finalPricePoisha} পয়সা (${ruleTextBn(step.offer)})। ` +
    `এই অর্ডারটি হোল্ড করা আছে — ${order.orderNo}-এর সাথে মার্জ করুন (অর্ডার → মার্জ) অথবা সঙ্গী পার্সেল হিসেবে পাঠান। ` +
    `/ Funnel upsell fallback — the accepted offer could not be amended into order ${order.orderNo} (edit service refused: ${amendRefusalCode}). ` +
    `Funnel "${funnel.name}" (${funnel.id}), ${step.kind} step ${step.id}. ${resolved.sku}: catalog ${resolved.livePricePoisha} poisha → charged ${resolved.finalPricePoisha} poisha (${ruleTextEn(step.offer)}). ` +
    `This order is HELD — merge it with ${order.orderNo} (Orders → Merge) or ship it as a companion parcel.`;

  const idempotencyKey = `funnel-fallback-${order.id}-${step.id}`;
  let created: Awaited<ReturnType<typeof createOrderRecord>>;
  try {
    created = await createOrderRecord({
      idempotencyKey,
      // Language wave L1: the fallback companion order inherits the
      // ORIGINAL order's recorded locale — it is the same customer's
      // same funnel session, so its comms follow the same language.
      locale: order.locale,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      address,
      items: [
        {
          variantId: snap.variantId,
          productName: snap.productName,
          sku: snap.sku,
          unitPricePoisha: resolved.finalPricePoisha,
          quantity: 1,
        },
      ],
      pricing: {
        subtotalPoisha: pricing.subtotalPoisha,
        discountPoisha: pricing.couponDiscountPoisha,
        shippingPoisha: pricing.shippingPoisha,
        codFeePoisha: pricing.codFeePoisha,
        taxPoisha: pricing.taxPoisha,
        totalPoisha: pricing.grandTotalPoisha,
      },
      paymentMethod: "cod",
      riskScore: assessment.score,
      fraudReasons: fraudReasonsSnapshot(assessment),
      advanceRequiredPoisha: advanceRequirement.advanceRequiredPoisha,
      advanceReason: advanceRequirement.advanceReason ?? undefined,
      requiresOtp: enforcement.requiresOtp,
      appliedCoupon: null,
      note,
      source: "funnel",
      // Programme attribution inheritance (Phase 3): the companion
      // order carries the original order's affiliate partner + click
      // so commission follows the whole funnel session, not just the
      // first parcel. Skipped when the reseller channel won the
      // original order (commissionChannel RESELLER): the affiliate
      // was recorded but unpaid there, and paying it here would
      // break the channel-stacking verdict. createOrderRecord
      // re-validates ACTIVE/self-purchase in its transaction, so a
      // stale inheritance attributes nothing. The click id is
      // deliberately NOT inherited: it already converted on the
      // original order, and createOrderRecord drops the WHOLE
      // affiliate attribution for an already-converted click — the
      // companion rides the code-only attribution path instead.
      ...(order.affiliatePartnerId && order.commissionChannel !== "RESELLER"
        ? { affiliatePartnerId: order.affiliatePartnerId }
        : {}),
    });
  } catch (e) {
    if (e instanceof BundleStockError) {
      return fail("INSUFFICIENT_STOCK", e.message, e.message, 409);
    }
    if (e instanceof PreorderCapError) {
      return fail("PREORDER_CAP_REACHED", e.message, e.message, 409);
    }
    throw e;
  }

  let fallbackOrderId: string;
  let fallbackOrderNo: string;
  if (created.replayed) {
    // A concurrent or crashed-earlier attempt already created it —
    // adopt that order (the deterministic key is the guarantee).
    fallbackOrderId = created.existing.id;
    fallbackOrderNo = created.existing.orderNo;
  } else {
    fallbackOrderId = created.orderId;
    fallbackOrderNo = created.orderNo;
    const storedRow = await findOrderByIdempotencyKey(idempotencyKey);
    if (storedRow) publishOrderCreated(orderRowToEnriched(storedRow));
  }

  // The hold is real, not cosmetic: heldAt/heldReason are the
  // management module's own columns (UI-level; the status funnel
  // never consults them, so the merge path stays open).
  await prisma.order.update({
    where: { id: fallbackOrderId },
    data: {
      heldAt: new Date(),
      heldReason: `Funnel upsell fallback for ${order.orderNo} — merge with it or ship as a companion parcel.`,
    },
  });

  return { orderId: fallbackOrderId, orderNo: fallbackOrderNo };
}

/**
 * Accept one funnel offer step against one order. See the file
 * header for the guard list and the two money paths.
 */
export async function acceptFunnelOffer(input: {
  orderNo: string;
  token: string;
  phone: string;
  stepId: string;
  visitorId: string | null;
  ip?: string;
  userAgent?: string;
}): Promise<FunnelAmendResult> {
  /* ---- token ---- */
  const verified = verifyFunnelToken(input.token);
  if (!verified.ok) {
    if (verified.reason === "expired") {
      return fail("FUNNEL_TOKEN_EXPIRED", "এই অফারের সময় শেষ হয়ে গেছে। আপনার অর্ডারটি আগের মতোই নিরাপদ আছে।", "This offer has expired. Your order is safe, exactly as placed.", 410);
    }
    if (verified.reason === "not_configured") {
      return fail("FUNNEL_NOT_CONFIGURED", "অফার সেবাটি এখন পাওয়া যাচ্ছে না।", "The offer service is not available right now.", 503);
    }
    return fail("FUNNEL_TOKEN_INVALID", "এই লিংকটি সঠিক নয়।", "This link is not valid.", 401);
  }

  /* ---- order + ownership re-proof (§3.7) ---- */
  const order = await prisma.order.findFirst({
    where: { orderNo: input.orderNo, deletedAt: null },
    select: {
      id: true,
      orderNo: true,
      customerName: true,
      customerPhone: true,
      division: true,
      district: true,
      upazila: true,
      union: true,
      addressLine: true,
      status: true,
      paymentMethod: true,
      paymentStatus: true,
      totalPoisha: true,
      // Language wave L1: the fallback companion order inherits it.
      locale: true,
      // Programme Phase 3: affiliate attribution the companion inherits.
      affiliatePartnerId: true,
      commissionChannel: true,
      createdAt: true,
    },
  });
  if (!order) {
    return fail("ORDER_NOT_FOUND", "অর্ডারটি পাওয়া যায়নি।", "Order not found.", 404);
  }
  if (order.id !== verified.orderId) {
    return fail("TOKEN_ORDER_MISMATCH", "এই লিংকটি এই অর্ডারের জন্য নয়।", "This link does not belong to this order.", 403);
  }
  const phone = normalizeBdPhone(input.phone);
  if (phone === null || phone !== order.customerPhone) {
    return fail(
      "PHONE_MISMATCH",
      "ফোন নম্বরটি অর্ডারের নম্বরের সাথে মিলছে না। অর্ডারের সময় দেওয়া নম্বরটি দিন।",
      "The phone number does not match the order. Use the number given at order time.",
      403,
    );
  }

  /* ---- funnel + step ---- */
  const funnel = await funnelStore.get(verified.funnelId);
  if (!funnel) {
    return fail("FUNNEL_NOT_FOUND", "ফানেলটি পাওয়া যায়নি।", "Funnel not found.", 404);
  }
  if (funnel.status !== "PUBLISHED") {
    return fail("FUNNEL_NOT_ACTIVE", "এই ফানেলটি এখন সক্রিয় নেই।", "This funnel is no longer active.", 409);
  }
  const step = funnel.steps.find((s) => s.id === input.stepId);
  if (!step) {
    return fail("STEP_NOT_FOUND", "অফারের ধাপটি পাওয়া যায়নি।", "Offer step not found.", 404);
  }
  if (step.kind !== "upsell" && step.kind !== "downsell") {
    return fail("STEP_NOT_OFFER", "এই ধাপটি কোনো অফার ধাপ নয়।", "This step is not an offer step.", 400);
  }

  /* ---- order-state guards (§5.4) ---- */
  if (TERMINAL_REFUSAL_STATUSES.has(order.status)) {
    return fail(
      "ORDER_CLOSED",
      "এই অর্ডারটি আর পরিবর্তন করা যাবে না।",
      "This order can no longer be changed.",
      409,
    );
  }
  if (order.paymentMethod !== "COD" || order.paymentStatus === "PAID") {
    return fail(
      "PREPAID_NOT_SUPPORTED",
      "আগাম পেমেন্ট করা অর্ডারে এই অফারটি যোগ করা যায় না।",
      "This offer cannot be added to a prepaid order.",
      409,
    );
  }
  if (Date.now() - order.createdAt.getTime() > FUNNEL_TOKEN_TTL_MS) {
    return fail(
      "OFFER_WINDOW_EXPIRED",
      "এই অফারের সময় শেষ হয়ে গেছে। আপনার অর্ডারটি আগের মতোই নিরাপদ আছে।",
      "This offer's window has expired. Your order is safe, exactly as placed.",
      410,
    );
  }

  /* ---- idempotency: a completed accept never runs twice ---- */
  const acceptNotes = await prisma.orderNote.findMany({
    where: { orderId: order.id, text: { contains: "[funnel-accept:" } },
    select: { text: true },
  });
  const marker = acceptNotes.find((n) => n.text.includes(markerFor(step.id)));
  if (marker) {
    const m = /fallbackOrderNo=([A-Za-z0-9-]+)/.exec(marker.text);
    return {
      ok: true,
      path: "already_applied",
      orderNo: order.orderNo,
      totalPoisha: order.totalPoisha,
      fallbackOrderNo: m ? m[1] : null,
      acceptStepId: step.acceptStepId,
      funnelSlug: funnel.slug,
    };
  }

  /* ---- sequencing (audit F2b): the step must be a legal next
   * step for this order's journey — fast path here on the notes
   * just read; claimAccept re-verifies authoritatively under the
   * order row lock before any money moves. ---- */
  if (!isLegalNextAccept(funnel, acceptedStepIdsFromNotes(acceptNotes), step.id)) {
    return fail(
      "STEP_OUT_OF_SEQUENCE",
      "এই অফারটি এখন নেওয়া যাবে না — ধাপগুলো পরপর অনুসরণ করুন।",
      "This offer cannot be accepted now — please follow the steps in order.",
      409,
    );
  }

  /* ---- resolve the offer against the LIVE catalog ---- */
  const catalog = await landingCatalogQueriesPublic.byIds([step.offer.productId]);
  const resolved = resolveStepOffer(step.offer, catalog);
  if (!resolved) {
    // Product/variant vanished, or the discount rule would price
    // the line at <= 0 against today's live price (§3.8) — logged,
    // never charged, never silently free.
    console.error(
      `funnel amend: offer unresolvable (funnel=${funnel.id} step=${step.id} order=${order.orderNo} product=${step.offer.productId})`,
    );
    return fail(
      "OFFER_UNAVAILABLE",
      "দুঃখিত, এই অফারটি এখন পাওয়া যাচ্ছে না।",
      "Sorry, this offer is not available right now.",
      409,
    );
  }

  const ctx: AcceptContext = {
    funnel,
    step,
    resolved,
    order: {
      id: order.id,
      orderNo: order.orderNo,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      division: order.division,
      district: order.district,
      upazila: order.upazila,
      union: order.union,
      addressLine: order.addressLine,
      totalPoisha: order.totalPoisha,
      locale: order.locale,
      affiliatePartnerId: order.affiliatePartnerId,
      commissionChannel: order.commissionChannel,
    },
  };

  /* ---- durable claim (audit F2b): BEFORE any money moves ---- */
  const baseMilliQty = await matchingMilliQty(order.id, resolved.variantId, resolved.finalPricePoisha);
  const claimOutcome = await claimAccept(ctx, baseMilliQty);
  if (claimOutcome.kind === "already") {
    return {
      ok: true,
      path: "already_applied",
      orderNo: order.orderNo,
      totalPoisha: order.totalPoisha,
      fallbackOrderNo: claimOutcome.fallbackOrderNo,
      acceptStepId: step.acceptStepId,
      funnelSlug: funnel.slug,
    };
  }
  if (claimOutcome.kind === "in_progress") {
    return fail(
      "ACCEPT_IN_PROGRESS",
      "অফারটি প্রক্রিয়া করা হচ্ছে — এক মুহূর্ত পরে আবার চেষ্টা করুন।",
      "The offer is being processed — please try again in a moment.",
      409,
    );
  }
  if (claimOutcome.kind === "out_of_sequence") {
    return fail(
      "STEP_OUT_OF_SEQUENCE",
      "এই অফারটি এখন নেওয়া যাবে না — ধাপগুলো পরপর অনুসরণ করুন।",
      "This offer cannot be accepted now — please follow the steps in order.",
      409,
    );
  }
  if (claimOutcome.kind === "reconciled") {
    // A crashed earlier attempt had already moved the money; its
    // claim was finalized into the marker inside claimAccept.
    await recordConversion(input.visitorId, order.id, funnel.id);
    return {
      ok: true,
      path: claimOutcome.path,
      orderNo: order.orderNo,
      totalPoisha: claimOutcome.totalPoisha,
      fallbackOrderNo: claimOutcome.fallbackOrderNo,
      acceptStepId: step.acceptStepId,
      funnelSlug: funnel.slug,
    };
  }
  const claim = claimOutcome.claim;

  try {
    /* ---- primary path: amend the SAME order through edit.ts ---- */
    const edit = await editOrderItems(
      order.id,
      { addItems: [{ variantId: resolved.variantId, quantity: 1, unitPricePoisha: resolved.finalPricePoisha }] },
      { id: "system", ip: input.ip, userAgent: input.userAgent },
    );
    if (edit.ok) {
      await finalizeClaimNote(claim, ctx, "amended", null);
      await recordConversion(input.visitorId, order.id, funnel.id);
      return {
        ok: true,
        path: "amended",
        orderNo: order.orderNo,
        totalPoisha: edit.value.after.totalPoisha,
        fallbackOrderNo: null,
        acceptStepId: step.acceptStepId,
        funnelSlug: funnel.slug,
      };
    }

    /* ---- fallback: held second order (§3.7, designed degradation) ---- */
    console.error(
      `funnel amend: edit refused (funnel=${funnel.id} step=${step.id} order=${order.orderNo} code=${edit.code}) — falling back to a held second order`,
    );
    const fallback = await createFallbackOrder(ctx, edit.code);
    if ("ok" in fallback) {
      // Typed failure (stock/fraud): createFallbackOrder's refusals
      // all precede its create, or the create rolled back — no
      // money moved, so the claim is released for a later retry.
      await releaseClaimNote(claim);
      return fallback;
    }
    await finalizeClaimNote(claim, ctx, "fallback", fallback.orderNo);
    await recordConversion(input.visitorId, order.id, funnel.id);
    return {
      ok: true,
      path: "fallback_order",
      orderNo: order.orderNo,
      totalPoisha: order.totalPoisha,
      fallbackOrderNo: fallback.orderNo,
      acceptStepId: step.acceptStepId,
      funnelSlug: funnel.slug,
    };
  } catch (e) {
    // Unexpected failure somewhere in the money path: settle the
    // claim against the money state (finalize if money moved,
    // release if it provably did not) before surfacing the error.
    const settled = await settleClaimAfterError(ctx, claim);
    if (settled.kind === "settled") {
      await recordConversion(input.visitorId, order.id, funnel.id);
      return {
        ok: true,
        path: settled.path,
        orderNo: order.orderNo,
        totalPoisha: settled.totalPoisha,
        fallbackOrderNo: settled.fallbackOrderNo,
        acceptStepId: step.acceptStepId,
        funnelSlug: funnel.slug,
      };
    }
    throw e;
  }
}
