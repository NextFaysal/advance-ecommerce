/**
 * Public payment-link view + pay initiation — Agent 19 (E1 follow-up),
 * live gateway dispatch added wave 2C.
 *
 * SECURITY RULES:
 * - A link is resolved ONLY by hashing the presented token and looking the
 *   hash up (paymentLinkStore.getByToken — payment_links table, DB swap
 *   2026-10-24). A link id is NEVER accepted from the public — ids would
 *   be enumerable.
 * - The public view NEVER includes the token or the tokenHash.
 * - Initiation dispatches EXACTLY like checkout (initiateLinkPay below):
 *   when the chosen gateway is configured + LIVE (real credentials
 *   complete in encrypted Settings, mode "live"), the payment starts on
 *   the REAL gateway through src/payments/initiate.ts with a link-scoped
 *   attempt key, and the link is marked paid later — only by
 *   settlePaymentLinkForAttempt() after the gateway's server-side
 *   verification lands the attempt PAID (src/bd/payment-link-settle.ts),
 *   never on a browser click or a browser status parameter.
 * - When the gateway is NOT configured/live, initiation stays the
 *   SANDBOX simulation (Agent 9's gateway: a simulated path on this
 *   app — no real gateway is called and no money moves) and the result
 *   carries an unmistakable sandbox warning in both languages. Sandbox
 *   attempts never mark a link paid.
 */
import { formatBdt } from "@advance-ecommerce/validators";
import {
  createPaymentLink,
  paymentLinkStore,
  verifyPaymentLinkToken,
  withEffectiveStatus,
  type PaymentLinkRecord,
  type PaymentLinkStatus,
} from "@/bd/payment-link";
import {
  createSandboxPaymentGateway,
  type SandboxPaymentMethod,
} from "@/integrations/sandbox/payment-gateway";
import { diagnoseBkash } from "@/integrations/bkash/resolver";
import { LINK_LIVE_KEY_PREFIX } from "@/bd/payment-link-settle";
import { bkashSettingsReader, initiatePrepaidPayment } from "@/payments/initiate";
import { diagnosePaymentProviderFromSettings } from "@/payments/live-gateways";
import { pick, type Locale } from "@/i18n/locale";
import { emiCollectionBlockForOrderRef } from "@/payments/emi/order-db";

export const PAYMENT_LINK_STATUS_LABELS_BN: Record<PaymentLinkStatus, string> = {
  active: "পেমেন্ট বাকি আছে",
  paid: "পেমেন্ট হয়ে গেছে",
  expired: "লিংকের মেয়াদ শেষ",
  cancelled: "লিংক বাতিল করা হয়েছে",
};

export const PAYMENT_LINK_STATUS_LABELS_EN: Record<PaymentLinkStatus, string> = {
  active: "Payment pending",
  paid: "Payment completed",
  expired: "Link expired",
  cancelled: "Link cancelled",
};

/** Doc 30: locale-keyed label records — pick(locale, …) selects the set. */
export const PAYMENT_LINK_STATUS_LABELS: Record<Locale, Record<PaymentLinkStatus, string>> = {
  bn: PAYMENT_LINK_STATUS_LABELS_BN,
  en: PAYMENT_LINK_STATUS_LABELS_EN,
};

const PURPOSE_LABELS_BN: Record<string, string> = {
  cod_advance: "অগ্রিম পেমেন্ট (ক্যাশ অন ডেলিভারি)",
  partial: "আংশিক পেমেন্ট",
  due: "বকেয়া পেমেন্ট",
};

const PURPOSE_LABELS_EN: Record<string, string> = {
  cod_advance: "Advance payment (Cash on Delivery)",
  partial: "Partial payment",
  due: "Due payment",
};

export const PAYMENT_LINK_PURPOSE_LABELS: Record<Locale, Record<string, string>> = {
  bn: PURPOSE_LABELS_BN,
  en: PURPOSE_LABELS_EN,
};

export interface PayLinkPublicView {
  orderId: string;
  amountPoisha: number;
  amountFormatted: string;
  purpose: string;
  purposeLabelBn: string;
  status: PaymentLinkStatus;
  statusLabelBn: string;
  expiresAt: string;
  paidAt: string | null;
  isPayable: boolean;
}

export function buildPayLinkPublicView(
  record: PaymentLinkRecord,
  now: Date = new Date(),
  /** Doc 30: label language (the *LabelBn fields carry it; names kept
   *  for compatibility with existing consumers). Default bn = legacy. */
  locale: Locale = "bn",
): PayLinkPublicView {
  const effective = withEffectiveStatus(record, now);
  const purposeLabels = pick(locale, PAYMENT_LINK_PURPOSE_LABELS);
  const statusLabels = pick(locale, PAYMENT_LINK_STATUS_LABELS);
  return {
    orderId: effective.orderId,
    amountPoisha: effective.amountPoisha,
    amountFormatted: formatBdt(effective.amountPoisha),
    purpose: effective.purpose,
    purposeLabelBn: purposeLabels[effective.purpose] ?? effective.purpose,
    status: effective.status,
    statusLabelBn: statusLabels[effective.status],
    expiresAt: effective.expiresAt,
    paidAt: effective.paidAt,
    isPayable: effective.status === "active",
  };
}

export type PayLinkResolveResult =
  | { ok: true; record: PaymentLinkRecord; view: PayLinkPublicView }
  | { ok: false; error: "not_found" };

/** Resolve by token ONLY (hash lookup + timing-safe verify belt-and-braces). */
export async function resolvePayLink(token: string, now: Date = new Date(), locale: Locale = "bn"): Promise<PayLinkResolveResult> {
  if (!token || token.length > 200) return { ok: false, error: "not_found" };
  const record = await paymentLinkStore.getByToken(token);
  if (!record || !verifyPaymentLinkToken(record, token)) return { ok: false, error: "not_found" };
  return { ok: true, record, view: buildPayLinkPublicView(record, now, locale) };
}

export type SandboxPayResult =
  | { ok: true; sandbox: true; method: SandboxPaymentMethod; redirectUrl: string; paymentAttemptId: string }
  | { ok: false; error: string };

/**
 * Start a SANDBOX payment for an active link. `baseUrl` is the request
 * origin, used only as the simulated return/cancel target.
 */
export async function initiateSandboxPay(
  record: PaymentLinkRecord,
  input: { method: SandboxPaymentMethod; customerPhone: string; baseUrl: string },
  locale: Locale = "bn",
): Promise<SandboxPayResult> {
  const effective = withEffectiveStatus(record);
  if (effective.status !== "active") {
    return { ok: false, error: pick(locale, PAYMENT_LINK_STATUS_LABELS)[effective.status] };
  }
  const gateway = createSandboxPaymentGateway(input.method);
  const result = await gateway.initiate({
    orderId: effective.orderId,
    amountPoisha: effective.amountPoisha,
    customerPhone: input.customerPhone,
    returnUrl: `${input.baseUrl}/track`,
    cancelUrl: `${input.baseUrl}/track`,
    // Stable per link+method: a double-click replays the same attempt.
    idempotencyKey: `plink-${effective.id}-${input.method}`,
  });
  return {
    ok: true,
    sandbox: true,
    method: input.method,
    // Sandbox gateway always returns its simulated path; the fallback
    // mirrors that same path shape if a future adapter returns null.
    redirectUrl: result.redirectUrl ?? `/sandbox/checkout/${input.method}?attempt=${result.paymentAttemptId}`,
    paymentAttemptId: result.paymentAttemptId,
  };
}

/* ------------------------------------------------------------------ */
/* Live dispatch (wave 2C).                                            */
/*                                                                     */
/* The link row carries NO method (schema has no method column): the   */
/* payer picks bkash / nagad / sslcommerz on the pay page, and that     */
/* choice is what gets dispatched. Amount ALWAYS comes from the link   */
/* row (integer poisha) — a link may collect an advance / partial /    */
/* due amount smaller than the order total, and the attempt is keyed   */
/* to the LINK (`plink-live-<linkId>-<method>`), never to the order's  */
/* own checkout attempt, so the two money paths cannot replay into     */
/* each other. Gateway callbacks settle the link from that key after   */
/* server-side verification (src/bd/payment-link-settle.ts).           */
/* ------------------------------------------------------------------ */

export type LinkPayMethod = SandboxPaymentMethod;

const LINK_PAY_METHODS: readonly LinkPayMethod[] = ["bkash", "nagad", "sslcommerz"];

/** Is this method's gateway configured + LIVE right now (the exact
 *  diagnoses the checkout dispatch trusts)? bkash's diagnosis already
 *  includes mode === "live"; the shared live-gateways diagnosis keeps
 *  mode separate, so it is checked explicitly there. */
export async function isLinkMethodLive(method: LinkPayMethod): Promise<boolean> {
  try {
    if (method === "bkash") {
      return (await diagnoseBkash(bkashSettingsReader)).configured;
    }
    const diagnosis = await diagnosePaymentProviderFromSettings(method);
    return diagnosis.configured && diagnosis.mode === "live";
  } catch {
    return false;
  }
}

/** Which of the link-payable methods are live — drives the pay page's
 *  honest banner (real payment vs sandbox-only). */
export async function listLiveLinkMethods(): Promise<LinkPayMethod[]> {
  const out: LinkPayMethod[] = [];
  for (const method of LINK_PAY_METHODS) {
    if (await isLinkMethodLive(method)) out.push(method);
  }
  return out;
}

export const SANDBOX_LINK_WARNING_BN =
  "সতর্কতা: এই গেটওয়ে এই দোকানের জন্য লাইভ মোডে চালু নেই — এটি স্যান্ডবক্স সিমুলেশন। আসল টাকা কাটা হবে না এবং এই পেমেন্টে লিংকটি পরিশোধিত হিসেবে ধরা হবে না।";
export const SANDBOX_LINK_WARNING_EN =
  "Warning: this gateway is not live for this store — this is a sandbox simulation. No real money will move and this payment will not count as paying the link.";

export type LinkPayResult =
  | {
      ok: true;
      live: true;
      sandbox: false;
      method: LinkPayMethod;
      redirectUrl: string;
      message: string;
    }
  | {
      ok: true;
      live: false;
      sandbox: true;
      method: LinkPayMethod;
      redirectUrl: string;
      paymentAttemptId: string;
      warningBn: string;
      warningEn: string;
    }
  | { ok: false; error: string; reason: "not_payable" | "gateway" };

/**
 * Start a payment for an active link through the SAME dispatch
 * checkout uses. Live-configured gateway -> real initiation via
 * initiatePrepaidPayment (a live initiation failure is reported, it
 * NEVER silently degrades to the sandbox theatre). Anything else ->
 * the labelled sandbox simulation, exactly as before wave 2C.
 */
export async function initiateLinkPay(
  record: PaymentLinkRecord,
  input: { method: LinkPayMethod; customerPhone: string; baseUrl: string },
  locale: Locale = "bn",
): Promise<LinkPayResult> {
  const effective = withEffectiveStatus(record);
  if (effective.status !== "active") {
    return {
      ok: false,
      error: pick(locale, PAYMENT_LINK_STATUS_LABELS)[effective.status],
      reason: "not_payable",
    };
  }

  // EMI W4: a link issued before the order's EMI state settled (or
  // by any path that predates the guard) must still not collect an
  // EMI principal outside the gateway EMI session at PAY time.
  const emiBlock = await emiCollectionBlockForOrderRef(effective.orderId);
  if (emiBlock) {
    return { ok: false, error: pick(locale, emiBlock.copy), reason: "not_payable" };
  }

  if (await isLinkMethodLive(input.method)) {
    const result = await initiatePrepaidPayment(
      {
        id: effective.orderId,
        orderNo: effective.orderId,
        // The LINK amount, not the order total: advance / partial /
        // due collection is the whole point of a payment link. The
        // order's payment status still recomputes from all persisted
        // payments via markOrderPayment inside the adapters' verify.
        totalPoisha: effective.amountPoisha,
        paymentMethod: input.method,
        customerPhone: input.customerPhone,
      },
      { idempotencyKey: `${LINK_LIVE_KEY_PREFIX}${effective.id}-${input.method}` },
    );
    if (result.status === "initiated" && result.url) {
      return {
        ok: true,
        live: true,
        sandbox: false,
        method: input.method,
        redirectUrl: result.url,
        message: result.message ?? "",
      };
    }
    return {
      ok: false,
      error: result.message ?? "পেমেন্ট শুরু করা যায়নি, আবার চেষ্টা করুন।",
      reason: "gateway",
    };
  }

  const sandbox = await initiateSandboxPay(record, input, locale);
  if (!sandbox.ok) return { ok: false, error: sandbox.error, reason: "not_payable" };
  return {
    ok: true,
    live: false,
    sandbox: true,
    method: sandbox.method,
    redirectUrl: sandbox.redirectUrl,
    paymentAttemptId: sandbox.paymentAttemptId,
    warningBn: SANDBOX_LINK_WARNING_BN,
    warningEn: SANDBOX_LINK_WARNING_EN,
  };
}

/* ------------------------------------------------------------------ */
/* TEMPORARY DEMO link — so /pay/<token> is reachable locally before     */
/* staff-created links exist. The token below is a PUBLIC demo string,  */
/* not a secret; the record still stores only its hash.                */
/*                                                                     */
/* DB swap note (2026-10-24): payment_links rows require a real Order  */
/* FK, so the demo link is now seeded ONLY when the demo order          */
/* (ORD-100244) actually exists in the database; otherwise this is a   */
/* no-op and the demo token resolves as not_found, like any unknown    */
/* token. Delete together with DEMO_PAY_TOKEN once staff-created       */
/* links are the only flow.                                            */
/* ------------------------------------------------------------------ */

export const DEMO_PAY_TOKEN = "demo-pay-token-temporary";
let demoSeeded = false;

export async function ensureDemoPaymentLink(): Promise<void> {
  if (demoSeeded) return;
  demoSeeded = true;
  try {
    if (await paymentLinkStore.getByToken(DEMO_PAY_TOKEN)) return;
    const created = createPaymentLink(
      { orderId: "ORD-100244", amountPoisha: 50000, purpose: "cod_advance", ttlMinutes: 60 * 24 * 30 },
      { token: DEMO_PAY_TOKEN },
    );
    await paymentLinkStore.add(created.record);
  } catch {
    // Demo order not in the DB (or DB unavailable): no demo link. The
    // public page handles the not_found state; staff-created links are
    // unaffected.
  }
}
