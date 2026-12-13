/**
 * Real EMI — order snapshot, status machine, gateway evidence (W3,
 * 2026-12-13). PURE module (no DB/settings/React): the order-create
 * route, the SSLCommerz adapter, admin detail and the invoice all
 * derive from these shapes; persistence lives in ./order-db.ts.
 *
 * CONTRACT with the storefront wave (W2): order-create may carry
 *   emi: { bankId: string, months: number }
 * alongside paymentMethod "sslcommerz". NOTHING else about money is
 * accepted from the client — the snapshot below is built exclusively
 * from the server quote (engine.planQuote) on the FINAL order total
 * (after coupon/tier/loyalty/gift-card/store-credit), which is the
 * principal the gateway will charge. An invalid selection is an
 * honest 422 (validateEmiSelection codes) and NO order is created —
 * silently downgrading an EMI order to a plain full-payment order
 * would charge the customer a way they never agreed to.
 *
 * MONEY: Order.totalPoisha stays the principal. SSLCommerz session
 * total_amount is the principal ONLY; customer-borne interest is
 * charged by the gateway/issuer on top, merchant-borne interest is
 * a recorded cost (emiMerchantCostPoisha), bank-borne is a promo.
 * emiTotalPayablePoisha is what the customer pays across the tenure.
 *
 * STATUS MACHINE (Order.emiStatus):
 *   none         no EMI on this order (every pre-EMI order)
 *   pending      snapshot frozen at create; gateway outcome unknown
 *   chosen       validation record showed emi_instalment > 0 — the
 *                customer picked EMI at the gateway. Bank conversion
 *                completes 5–7 working days later with NO callback,
 *                so this NEVER means "bank confirmed".
 *   not_applied  payment validated PAID but no instalment evidence —
 *                the customer paid in full (ineligible card, EMI not
 *                activated on the merchant account, …). The order is
 *                valid; the flag exists for admin attention.
 *   failed       validation record was not VALID (payment failed).
 *                A later successful validation still wins (late IPN).
 * Transitions are idempotent under callback/IPN replay: chosen is
 * terminal (never downgraded), evidence of an instalment always
 * upgrades to chosen, and re-applying the same outcome is a no-op.
 */
import {
  eligibility,
  planQuote,
  type EmiBearer,
  type EmiConfig,
  type EmiPlanQuote,
} from "./engine";

export type EmiOrderStatus = "none" | "pending" | "chosen" | "not_applied" | "failed";
export const EMI_ORDER_STATUSES: readonly EmiOrderStatus[] = [
  "none",
  "pending",
  "chosen",
  "not_applied",
  "failed",
];

export function isEmiOrderStatus(v: unknown): v is EmiOrderStatus {
  return typeof v === "string" && (EMI_ORDER_STATUSES as readonly string[]).includes(v);
}

/** What the client sends. Amounts are deliberately absent. */
export interface EmiSelectionInput {
  bankId: string;
  months: number;
}

/** The frozen order snapshot (Order.emi* columns). */
export interface EmiOrderSnapshot {
  bankId: string;
  bankName: string;
  bankNameBn: string | null;
  months: number;
  rateBps: number;
  monthlyPoisha: number;
  interestPoisha: number;
  bearer: EmiBearer;
  totalPayablePoisha: number;
  merchantCostPoisha: number;
  schedulePoisha: number[];
}

export type EmiSelectionErrorCode =
  | "EMI_NOT_OFFERED" // module flag OFF or merchant toggle OFF
  | "EMI_REQUIRES_SSLCOMMERZ" // EMI only rides the SSLCommerz gateway
  | "EMI_BELOW_MINIMUM" // final total under the configured floor
  | "EMI_BANK_NOT_OFFERED" // unknown or disabled bank
  | "EMI_TENURE_NOT_OFFERED" // tenure not in the offered set
  | "EMI_INVALID_AMOUNT";

export type EmiSelectionResult =
  | { ok: true; snapshot: EmiOrderSnapshot; quote: EmiPlanQuote }
  | { ok: false; code: EmiSelectionErrorCode; minOrderPoisha: number };

/**
 * Server-side re-validation of a client EMI selection against the
 * FINAL principal. `offered` is config.ts emiOffered() (flag +
 * merchant toggle); the caller passes it so this stays pure.
 */
export function validateEmiSelection(input: {
  selection: EmiSelectionInput;
  paymentMethod: string;
  principalPoisha: number;
  offered: boolean;
  config: EmiConfig;
}): EmiSelectionResult {
  const { selection, config } = input;
  const fail = (code: EmiSelectionErrorCode): EmiSelectionResult => ({
    ok: false,
    code,
    minOrderPoisha: config.minOrderPoisha,
  });
  if (!input.offered || !config.enabled) return fail("EMI_NOT_OFFERED");
  if (input.paymentMethod.trim().toLowerCase() !== "sslcommerz") {
    return fail("EMI_REQUIRES_SSLCOMMERZ");
  }
  const bank = config.banks.find((b) => b.id === selection.bankId);
  if (!bank || !bank.enabled) return fail("EMI_BANK_NOT_OFFERED");
  if (!config.tenures.some((t) => t.months === selection.months)) {
    return fail("EMI_TENURE_NOT_OFFERED");
  }
  const elig = eligibility(input.principalPoisha, config);
  if (!elig.eligible) {
    return fail(
      elig.reason === "below_min"
        ? "EMI_BELOW_MINIMUM"
        : elig.reason === "invalid_amount"
          ? "EMI_INVALID_AMOUNT"
          : "EMI_NOT_OFFERED",
    );
  }
  const quote = planQuote(input.principalPoisha, selection.months, selection.bankId, config);
  if (quote === null) {
    // Bank + tenure + eligibility all passed above, so the only
    // remaining refusal is the W4 degenerate-instalment guard (the
    // monthly amount would be under ৳1): that IS a below-minimum
    // situation for this tenure, and the copy must say so.
    return fail("EMI_BELOW_MINIMUM");
  }
  return {
    ok: true,
    quote,
    snapshot: {
      bankId: bank.id,
      bankName: bank.name,
      bankNameBn: bank.nameBn ?? null,
      months: quote.months,
      rateBps: quote.rateBps,
      monthlyPoisha: quote.monthlyPoisha,
      interestPoisha: quote.interestPoisha,
      bearer: quote.bearer,
      totalPayablePoisha: quote.totalPayablePoisha,
      merchantCostPoisha: quote.merchantCostPoisha,
      schedulePoisha: quote.schedulePoisha,
    },
  };
}

/** Bilingual customer/admin copy per rejection code (route picks one). */
export const EMI_SELECTION_ERROR_COPY: Record<
  EmiSelectionErrorCode,
  { bn: string; en: string }
> = {
  EMI_NOT_OFFERED: {
    bn: "এই মুহূর্তে EMI সুবিধা চালু নেই — অর্ডারটি তৈরি হয়নি। EMI ছাড়া অর্ডার করতে আবার চেষ্টা করুন।",
    en: "EMI is not available right now — the order was not created. Please retry without EMI.",
  },
  EMI_REQUIRES_SSLCOMMERZ: {
    bn: "EMI শুধুমাত্র কার্ড পেমেন্টে (SSLCommerz) পাওয়া যায় — অর্ডারটি তৈরি হয়নি।",
    en: "EMI is available only with card payment (SSLCommerz) — the order was not created.",
  },
  EMI_BELOW_MINIMUM: {
    bn: "EMI-এর জন্য ন্যূনতম অর্ডার মূল্য পূর্ণ হয়নি — অর্ডারটি তৈরি হয়নি।",
    en: "The order total is below the minimum for EMI — the order was not created.",
  },
  EMI_BANK_NOT_OFFERED: {
    bn: "নির্বাচিত ব্যাংকে EMI সুবিধা নেই — অর্ডারটি তৈরি হয়নি। অন্য ব্যাংক বেছে নিন।",
    en: "EMI is not offered for the selected bank — the order was not created. Please choose another bank.",
  },
  EMI_TENURE_NOT_OFFERED: {
    bn: "নির্বাচিত মেয়াদে EMI সুবিধা নেই — অর্ডারটি তৈরি হয়নি। অন্য মেয়াদ বেছে নিন।",
    en: "EMI is not offered for the selected tenure — the order was not created. Please choose another tenure.",
  },
  EMI_INVALID_AMOUNT: {
    bn: "EMI-এর জন্য অর্ডারের মূল্য সঠিক নয় — অর্ডারটি তৈরি হয়নি।",
    en: "The order amount is not valid for EMI — the order was not created.",
  },
};

/* ------------------------------------------------------------------ */
/* Gateway evidence + status machine                                   */
/* ------------------------------------------------------------------ */

/**
 * Evidence from the SSLCommerz Order Validation API. IPN/callback
 * bodies carry NO emi fields; only the validation record does:
 * emi_instalment (tenure the customer chose), emi_amount (EMI charge
 * to the issuer), card_issuer. There is no EMI-applied boolean —
 * detection is emi_instalment > 0, parsed defensively (the gateway
 * sends strings, sometimes empty/absent).
 */
export interface EmiGatewayEvidence {
  /** Tenure chosen at the gateway; null = no EMI evidence. */
  instalment: number | null;
  /** EMI charge to issuer, integer poisha; null when absent/unparseable. */
  chargePoisha: number | null;
  cardIssuer: string | null;
}

function parseInstalment(v: unknown): number | null {
  const n =
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 && n <= 60 ? n : null;
}

/** "1234.56" -> 123456 poisha, exact string parse (no float money). */
function parseBdtToPoisha(v: unknown): number | null {
  const text = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const poisha = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
  return Number.isSafeInteger(poisha) ? poisha : null;
}

/** Parse the emi_* fields of a validation-API record. Never throws. */
export function parseEmiGatewayEvidence(record: unknown): EmiGatewayEvidence {
  if (typeof record !== "object" || record === null) {
    return { instalment: null, chargePoisha: null, cardIssuer: null };
  }
  const row = record as Record<string, unknown>;
  const issuer =
    typeof row.card_issuer === "string" && row.card_issuer.trim() !== ""
      ? row.card_issuer.trim().slice(0, 120)
      : null;
  return {
    instalment: parseInstalment(row.emi_instalment),
    chargePoisha: parseBdtToPoisha(row.emi_amount),
    cardIssuer: issuer,
  };
}

export type EmiPaymentOutcome = "paid" | "failed";

/**
 * The status machine as a pure function. `current` is the stored
 * emiStatus; returns the next status (=== current for a replay/no-op).
 * Rules: none stays none (evidence never invents an EMI order);
 * chosen is terminal; paid + instalment evidence -> chosen from any
 * non-none state (late IPN heals failed/not_applied); paid without
 * evidence -> not_applied unless already chosen; failed only moves
 * pending -> failed (a paid order's EMI state is never un-paid by a
 * stray failure record for another attempt).
 */
export function nextEmiStatus(
  current: EmiOrderStatus,
  outcome: EmiPaymentOutcome,
  evidence: EmiGatewayEvidence,
): EmiOrderStatus {
  if (current === "none" || current === "chosen") return current;
  if (outcome === "paid") {
    return evidence.instalment !== null ? "chosen" : "not_applied";
  }
  return current === "pending" ? "failed" : current;
}

/* ------------------------------------------------------------------ */
/* Fraud interaction                                                   */
/* ------------------------------------------------------------------ */

/**
 * EMI is prepaid-via-bank: the full principal is collected by the
 * gateway before fulfilment, so COD-style protections are moot.
 * A require_advance band must not stack an advance demand (or an OTP
 * gate) on an EMI order — the prepaid-full-total advance requirement
 * already gates CONFIRMED until the gateway validates payment.
 * High-but-not-blocked scores degrade to manual_review at most.
 * Hard blocks (blacklist / admin-blocked customer) STAY blocks:
 * EMI does not launder a blocked identity.
 */
export function adjustFraudEnforcementForEmi<
  T extends { blocked: boolean; advanceRequired: boolean; requiresOtp: boolean },
>(enforcement: T, isEmiOrder: boolean): T & { emiAdjusted: boolean } {
  if (!isEmiOrder || enforcement.blocked) {
    return { ...enforcement, emiAdjusted: false };
  }
  const emiAdjusted = enforcement.advanceRequired || enforcement.requiresOtp;
  return { ...enforcement, advanceRequired: false, requiresOtp: false, emiAdjusted };
}

/* ------------------------------------------------------------------ */
/* Read view (admin detail + invoice share this)                       */
/* ------------------------------------------------------------------ */

/** The Order.emi* columns as read from Prisma (all nullable). */
export interface EmiOrderRow {
  emiBankId: string | null;
  emiBankName: string | null;
  emiMonths: number | null;
  emiRateBps: number | null;
  emiMonthlyPoisha: number | null;
  emiInterestPoisha: number | null;
  emiBearer: string | null;
  emiTotalPayablePoisha: number | null;
  emiMerchantCostPoisha: number | null;
  emiSchedulePoisha: unknown;
  emiStatus: string;
  emiGatewayInstalment: number | null;
  emiGatewayChargePoisha: number | null;
  emiCardIssuer: string | null;
}

export interface EmiOrderView {
  bankId: string;
  bankName: string;
  months: number;
  rateBps: number;
  monthlyPoisha: number;
  interestPoisha: number;
  bearer: EmiBearer;
  totalPayablePoisha: number;
  merchantCostPoisha: number;
  schedulePoisha: number[];
  status: EmiOrderStatus;
  gatewayInstalment: number | null;
  gatewayChargePoisha: number | null;
  cardIssuer: string | null;
  /** True when staff should look: paid in full despite choosing EMI,
   *  or the gateway tenure differs from the chosen tenure. */
  needsAttention: boolean;
}

/** Row -> view; null for non-EMI orders (status none / no snapshot). */
export function emiOrderView(row: EmiOrderRow): EmiOrderView | null {
  if (!row.emiBankId || !row.emiMonths || row.emiStatus === "none") return null;
  const schedule = Array.isArray(row.emiSchedulePoisha)
    ? row.emiSchedulePoisha.filter((n): n is number => Number.isInteger(n))
    : [];
  const status = isEmiOrderStatus(row.emiStatus) ? row.emiStatus : "pending";
  return {
    bankId: row.emiBankId,
    bankName: row.emiBankName ?? row.emiBankId,
    months: row.emiMonths,
    rateBps: row.emiRateBps ?? 0,
    monthlyPoisha: row.emiMonthlyPoisha ?? 0,
    interestPoisha: row.emiInterestPoisha ?? 0,
    bearer:
      row.emiBearer === "merchant" || row.emiBearer === "customer" ? row.emiBearer : "bank",
    totalPayablePoisha: row.emiTotalPayablePoisha ?? 0,
    merchantCostPoisha: row.emiMerchantCostPoisha ?? 0,
    schedulePoisha: schedule,
    status,
    gatewayInstalment: row.emiGatewayInstalment,
    gatewayChargePoisha: row.emiGatewayChargePoisha,
    cardIssuer: row.emiCardIssuer,
    needsAttention:
      status === "not_applied" ||
      (status === "chosen" &&
        row.emiGatewayInstalment !== null &&
        row.emiGatewayInstalment !== row.emiMonths),
  };
}

/** Honest status copy — "chosen" is gateway choice, never bank-confirmed. */
export const EMI_STATUS_COPY: Record<Exclude<EmiOrderStatus, "none">, { bn: string; en: string }> = {
  pending: {
    bn: "EMI পেমেন্টের অপেক্ষায়",
    en: "EMI payment pending",
  },
  chosen: {
    bn: "গেটওয়েতে EMI নির্বাচিত — ব্যাংকের রূপান্তর বাকি (৫–৭ কর্মদিবস)",
    en: "EMI chosen at gateway — bank conversion pending (5–7 working days)",
  },
  not_applied: {
    bn: "EMI প্রযোজ্য হয়নি — পুরো টাকা পরিশোধ হয়েছে",
    en: "EMI not applied — customer paid in full",
  },
  failed: {
    bn: "EMI পেমেন্ট ব্যর্থ",
    en: "EMI payment failed",
  },
};

export const EMI_BEARER_COPY: Record<EmiBearer, { bn: string; en: string }> = {
  bank: { bn: "সুদ ব্যাংক বহন করবে (0%)", en: "Interest borne by bank (0%)" },
  merchant: { bn: "সুদ বিক্রেতা বহন করবে", en: "Interest borne by merchant" },
  customer: { bn: "সুদ গ্রাহক বহন করবেন", en: "Interest borne by customer" },
};

/* ------------------------------------------------------------------ */
/* W4 hardening policy (2026-12-13)                                    */
/*                                                                     */
/* Pure decisions every money-moving surface consults before it       */
/* touches an EMI order. The principle: the EMI snapshot is a bank-   */
/* plan contract on ONE exact principal, collected ONLY through the   */
/* SSLCommerz EMI session. Anything that would collect part of that   */
/* principal through another channel, change the principal under a    */
/* live plan, or refund around the bank is refused with an admin-     */
/* visible bilingual reason — never silently allowed, never theatre.  */
/* ------------------------------------------------------------------ */

/**
 * May a payment link / advance / partial collection be issued (or
 * paid) for this order? Blocked while the plan is awaiting the
 * gateway ("pending" — a link would collect the principal through a
 * non-EMI channel and defeat the plan the customer chose, or half-
 * collect it) and once EMI was chosen at the gateway ("chosen" —
 * the principal is already with the bank; a link would double-
 * collect). Allowed when the EMI attempt is dead ("failed" — staff
 * may explicitly abandon EMI and collect in full) or never applied
 * ("not_applied" — paid in full; a link can only be for a genuine
 * extra due) and on non-EMI orders.
 */
export type EmiCollectionBlockCode = "EMI_COLLECTION_BLOCKED";

export function emiCollectionBlock(
  status: EmiOrderStatus,
): { code: EmiCollectionBlockCode; copy: { bn: string; en: string } } | null {
  if (status === "pending") {
    return {
      code: "EMI_COLLECTION_BLOCKED",
      copy: {
        bn: "এই অর্ডারে EMI পরিকল্পনা অপেক্ষমাণ — পেমেন্ট লিংক/অগ্রিম দিয়ে টাকা নেওয়া যাবে না, তাতে কিস্তির পরিকল্পনা ভেঙে যাবে। অর্ডারের EMI প্যানেল থেকে গেটওয়ে পেমেন্ট আবার শুরু করে সেই লিংক গ্রাহককে পাঠান।",
        en: "This order has a pending EMI plan — a payment link/advance must not collect it, that would break the instalment plan. Re-initiate the gateway EMI payment from the order's EMI panel and send that link to the customer.",
      },
    };
  }
  if (status === "chosen") {
    return {
      code: "EMI_COLLECTION_BLOCKED",
      copy: {
        bn: "এই অর্ডারের EMI গেটওয়েতে নির্বাচিত হয়েছে — মূল টাকা ব্যাংকের কাছে আছে, পেমেন্ট লিংক দিলে দ্বিগুণ টাকা কাটা হতে পারে। অতিরিক্ত বকেয়া থাকলে আলাদা ম্যানুয়াল অর্ডার তৈরি করুন।",
        en: "EMI was chosen at the gateway for this order — the principal is with the bank and a payment link could double-collect. Create a separate manual order for any genuine extra due.",
      },
    };
  }
  return null;
}

/**
 * May staff re-initiate the gateway EMI session? Only while no money
 * has been collected under the plan ("pending" — customer abandoned
 * the hosted page; "failed" — the attempt was declined). "chosen" /
 * "not_applied" orders are already paid; a second session could
 * double-charge the card.
 */
export function emiReinitiationBlock(
  status: EmiOrderStatus,
): { code: "EMI_NOT_REINITIABLE" | "EMI_NOT_AN_EMI_ORDER"; copy: { bn: string; en: string } } | null {
  if (status === "pending" || status === "failed") return null;
  if (status === "none") {
    return {
      code: "EMI_NOT_AN_EMI_ORDER",
      copy: {
        bn: "এই অর্ডারে EMI নেই — EMI পেমেন্ট আবার শুরু করার কিছু নেই।",
        en: "This order has no EMI plan — there is no EMI payment to re-initiate.",
      },
    };
  }
  return {
    code: "EMI_NOT_REINITIABLE",
    copy: {
      bn: "এই অর্ডারের পেমেন্ট ইতিমধ্যে সম্পন্ন হয়েছে — আবার গেটওয়ে সেশন শুরু করলে কার্ডে দ্বিগুণ চার্জ হতে পারে, তাই বন্ধ রাখা হয়েছে।",
      en: "This order is already paid — starting another gateway session could double-charge the card, so it is blocked.",
    },
  };
}

export type EmiRefundBlockCode =
  | "EMI_PARTIAL_REFUND_BLOCKED"
  | "EMI_REFUND_REQUIRES_GATEWAY";

/**
 * Refund policy for an EMI order. The refund workbench RECORDS money
 * staff send; on a "chosen" EMI order what staff may send is tightly
 * constrained by the bank plan:
 *  - PARTIAL refund: BLOCKED. The bank keeps collecting instalments
 *    on the FULL principal; refunding part of it in cash/bKash leaves
 *    the customer paying instalments on money already returned (and
 *    most EMI agreements do not support partial plan reduction).
 *    The honest paths are a full gateway refund (plan cancelled
 *    bank-side) or a store-credit/price adjustment the customer
 *    agrees to while the plan runs unchanged.
 *  - FULL refund via a non-gateway channel: BLOCKED. Cash/bKash back
 *    while the card plan still collects is a double benefit and the
 *    plan is never cancelled. A full refund must go through the
 *    gateway to the card (SSLCommerz merchant panel / refund API);
 *    only then does the issuer cancel the EMI plan — bank-side,
 *    over days, possibly with bank fees/interest per the agreement.
 *    The workbench record (method "gateway" + reference) is the
 *    bookkeeping for that gateway refund.
 *  - "not_applied" (paid in full by card, no plan): normal refunds;
 *    gateway-to-card is still preferred but not forced.
 *  - "pending"/"failed": no EMI money exists; the ordinary over-
 *    refund cap already refuses (refundable is 0).
 * `refundablePoisha` is the workbench's current refundable balance;
 * a refund is "full" when it exactly clears that balance.
 */
export function emiRefundBlock(input: {
  status: EmiOrderStatus;
  amountPoisha: number;
  refundablePoisha: number;
  method: string;
}): { code: EmiRefundBlockCode; copy: { bn: string; en: string } } | null {
  if (input.status !== "chosen") return null;
  if (input.amountPoisha < input.refundablePoisha) {
    return {
      code: "EMI_PARTIAL_REFUND_BLOCKED",
      copy: {
        bn: "EMI চালু থাকা অর্ডারে আংশিক রিফান্ড করা যাবে না — ব্যাংক পুরো মূল টাকার ওপরই কিস্তি কাটতে থাকবে। হয় গেটওয়ে দিয়ে কার্ডে পুরো রিফান্ড করুন (ব্যাংক EMI পরিকল্পনা বাতিল করবে), নয়তো গ্রাহকের সম্মতিতে স্টোর ক্রেডিট/মূল্য সমন্বয় করুন — কিস্তি আগের মতোই চলবে।",
        en: "Partial refund is blocked on a live EMI order — the bank keeps collecting instalments on the full principal. Either refund in full through the gateway to the card (the bank then cancels the EMI plan), or agree a store-credit/price adjustment with the customer while the plan runs unchanged.",
      },
    };
  }
  if (input.method !== "gateway") {
    return {
      code: "EMI_REFUND_REQUIRES_GATEWAY",
      copy: {
        bn: "EMI অর্ডারের রিফান্ড গেটওয়ে দিয়ে কার্ডেই ফেরত দিতে হবে (SSLCommerz মার্চেন্ট প্যানেল থেকে) — নগদ/বিকাশে ফেরত দিলে কার্ডের কিস্তি চলতেই থাকবে। গেটওয়ে রিফান্ডের পর ব্যাংক EMI পরিকল্পনা বাতিল করে (কয়েক কর্মদিবস লাগতে পারে, ব্যাংকের ফি/সুদ প্রযোজ্য হতে পারে); এখানে মাধ্যম 'gateway' ও রেফারেন্স দিয়ে রেকর্ড করুন।",
        en: "An EMI order must be refunded through the gateway to the card (from the SSLCommerz merchant panel) — cash/bKash back would leave the card instalments running. After the gateway refund the bank cancels the EMI plan (can take working days; bank fees/interest may apply); record it here with method 'gateway' and the reference.",
      },
    };
  }
  return null;
}

/**
 * Order-edit policy: the snapshot froze the monthly amount the
 * customer agreed to, on the exact principal. ANY total-changing
 * edit invalidates that agreement — before payment it changes the
 * plan without the customer's consent, after payment it desyncs
 * from the amount the bank is collecting. Total-preserving edits
 * (same-price swap) stay allowed. A refused funnel amend falls back
 * to its held companion order by design; staff cancel + recreate
 * (customer re-chooses EMI) for a real total change.
 */
export function emiEditBlock(input: {
  status: EmiOrderStatus;
  beforeTotalPoisha: number;
  afterTotalPoisha: number;
}): { code: "EMI_TOTAL_LOCKED"; copy: { bn: string; en: string } } | null {
  if (input.status === "none") return null;
  if (input.beforeTotalPoisha === input.afterTotalPoisha) return null;
  return {
    code: "EMI_TOTAL_LOCKED",
    copy: {
      bn: `এই অর্ডারে EMI পরিকল্পনা নির্ধারিত আছে — মোট মূল্য বদলালে গ্রাহকের সম্মত কিস্তির হিসাব ভেঙে যাবে, তাই সম্পাদনা বন্ধ। মোট একই রেখে সম্পাদনা করুন, অথবা অর্ডার বাতিল করে নতুন অর্ডারে গ্রাহককে আবার EMI বেছে নিতে বলুন। (আগের মোট ${input.beforeTotalPoisha} পয়সা, নতুন মোট ${input.afterTotalPoisha} পয়সা।)`,
      en: `This order carries a frozen EMI plan — changing the total would break the instalment terms the customer agreed to, so the edit is blocked. Edit without changing the total, or cancel and recreate so the customer re-chooses EMI. (Total ${input.beforeTotalPoisha} -> ${input.afterTotalPoisha} poisha.)`,
    },
  };
}

/** Timeline note written when an EMI order is cancelled (W4): the
 *  cancellation here does NOT cancel a bank EMI plan. */
export function emiCancelNoteText(status: EmiOrderStatus): string | null {
  if (status === "chosen") {
    return "EMI সতর্কতা: অর্ডার বাতিল হলেও ব্যাংকের EMI পরিকল্পনা এতে বাতিল হয়নি — গ্রাহকের কার্ডে কিস্তি চলতে থাকবে। গেটওয়ে (SSLCommerz প্যানেল) দিয়ে কার্ডে পুরো রিফান্ড করুন; তারপর ব্যাংক পরিকল্পনা বাতিল করবে (কয়েক কর্মদিবস, ব্যাংকের ফি/সুদ প্রযোজ্য হতে পারে)। / EMI warning: cancelling this order did NOT cancel the bank EMI plan — instalments will keep debiting the customer's card. Refund in full through the gateway (SSLCommerz panel) to the card; the bank then cancels the plan (working days; bank fees/interest may apply).";
  }
  if (status === "pending" || status === "failed") {
    return "EMI নোট: এই অর্ডারের EMI পেমেন্ট সম্পন্ন হয়নি, তাই ব্যাংকে কোনো কিস্তির পরিকল্পনা চালু হয়নি — বাতিলে আর কিছু করার নেই। গ্রাহক গেটওয়ে পেজে পেমেন্ট করে ফেললে অর্ডারটি আবার যাচাই করুন। / EMI note: EMI payment never completed on this order, so no bank instalment plan exists — nothing further to cancel. If the customer did pay on the gateway page, re-check this order.";
  }
  return null;
}
