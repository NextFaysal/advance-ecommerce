// Campaign cost estimate — pure helpers, SCHEMA-FREE (perf wave, zod diet).
//
// These functions used to live in ./service next to the zod schemas
// (createCampaignSchema & friends). The admin campaign UI (client
// components) imports estimateCampaignCost for live cost feedback,
// which dragged ./service — and the zod runtime with it — into the
// browser bundle. They now live here with zero schema imports;
// ./service re-exports them so server callers are unchanged, and the
// zod gate in ./service stays exactly as strict as before.
//
// CampaignCostInput mirrors the OUTPUT shape of createCampaignSchema
// (z.infer) field-for-field; the estimator only reads channel,
// messageText, recipientCount and pricePerSegmentPoisha.

export interface CampaignCostInput {
  channel: "sms" | "email";
  segmentRef: string;
  templateKey: string;
  messageText: string;
  recipientCount: number;
  pricePerSegmentPoisha: number;
  scheduledAt: string | null;
}

// Bangla Unicode segment note: GSM-7: 160 chars / 153 concatenated.
// Unicode (Bangla, emoji): 70 / 67. Segments are computed from the
// RENDERED message, never a fixed price.
export function isUnicodeMessage(text: string): boolean {
  // Bangla block U+0980-U+09FF, or any non-ASCII char, forces Unicode encoding.
  return /[^\x00-\x7F]/.test(text);
}

export function smsSegments(text: string): number {
  if (text.length === 0) return 0;
  const unicode = isUnicodeMessage(text);
  const single = unicode ? 70 : 160;
  const concat = unicode ? 67 : 153;
  return text.length <= single ? 1 : Math.ceil(text.length / concat);
}

export function estimateCampaignCost(input: CampaignCostInput): { segmentsPerMessage: number; costEstimatePoisha: number; isUnicode: boolean } {
  if (input.channel === "email") return { segmentsPerMessage: 0, costEstimatePoisha: 0, isUnicode: isUnicodeMessage(input.messageText) };
  const segmentsPerMessage = smsSegments(input.messageText);
  return { segmentsPerMessage, costEstimatePoisha: segmentsPerMessage * input.recipientCount * input.pricePerSegmentPoisha, isUnicode: isUnicodeMessage(input.messageText) };
}

/* ------------------------------------------------------------------ */
/* W5 bulk estimate (pure — safe for the admin client bundle)          */
/* ------------------------------------------------------------------ */

/** Render {{name}} / {{store}} (whitespace-tolerant). Unknown
 *  variables stay verbatim so a typo is visible, not blanked. */
export function renderMessageVariables(
  text: string,
  vars: { name: string; store: string },
): string {
  return text
    .replace(/\{\{\s*name\s*\}\}/gi, vars.name)
    .replace(/\{\{\s*store\s*\}\}/gi, vars.store);
}

/** SMS opt-out footer appended at send time with the real link. */
export function smsOptOutText(locale: string, unsubscribeUrl: string): string {
  return locale === "en"
    ? `Opt out: ${unsubscribeUrl}`
    : `বন্ধ করতে: ${unsubscribeUrl}`;
}

export interface SmsCostEstimate {
  segmentsPerMessage: number;
  isUnicode: boolean;
  /** segments × recipients — always known. */
  totalSegments: number;
  /** Poisha only when a per-segment price was supplied; else null
   *  (no sms price setting exists — count-only, labelled as such). */
  costEstimatePoisha: number | null;
}

/**
 * SMS cost estimate from the RENDERED message (variables filled with
 * representative values + the opt-out footer), because Bangla
 * Unicode (UCS-2: 70/67) segments differently from GSM-7 (160/153).
 */
export function estimateSmsCost(input: {
  messageText: string;
  recipientCount: number;
  pricePerSegmentPoisha?: number | null;
  storeName?: string;
}): SmsCostEstimate {
  const rendered = renderMessageVariables(input.messageText, {
    name: "ক্রেতা",
    store: input.storeName?.trim() || "আমার দোকান",
  });
  const withFooter = `${rendered}\n${smsOptOutText("bn", "https://example.com/unsubscribe/0000000000000000000000000000000000000000000")}`;
  const segments = smsSegments(withFooter);
  const price = input.pricePerSegmentPoisha ?? null;
  return {
    segmentsPerMessage: segments,
    isUnicode: isUnicodeMessage(withFooter),
    totalSegments: segments * Math.max(0, input.recipientCount),
    costEstimatePoisha:
      price !== null && price > 0
        ? segments * Math.max(0, input.recipientCount) * price
        : null,
  };
}
