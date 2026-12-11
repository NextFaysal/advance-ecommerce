/**
 * Marketing consent — CRM programme W4 (consent + segmentation).
 *
 * ONE seam for every marketing opt-in/opt-out write and read, so the
 * default-OFF rule can never drift between surfaces:
 *  - checkout checkbox (opt-in only, source "checkout"),
 *  - account preferences toggles (source "account"),
 *  - public unsubscribe link /unsubscribe/[token] (source "unsubscribe"),
 *  - newsletter subscribe/unsubscribe linkage (source "newsletter"),
 *  - admin changes (source "admin", audited by the caller route).
 *
 * Consent columns (schema foundation 2026-12-11): marketingConsentSms /
 * Email / Whatsapp / Push, all default false. Transactional messages
 * (order/payment/delivery) are NOT gated by these flags — only bulk
 * marketing is. W5 bulk messaging must resolve recipients through
 * resolveSegmentCustomerIds(rules, { channel }) or hasConsent() here;
 * never re-derive the rule ad hoc.
 *
 * consentSource records where the LAST change came from
 * ("checkout" | "account" | "admin" | "import" | "unsubscribe" |
 * "newsletter"); consentUpdatedAt stamps that change.
 */
import { randomBytes } from "node:crypto";
import { prisma } from "@advance-ecommerce/db";

export const CONSENT_CHANNELS = ["sms", "email", "whatsapp", "push"] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

export type ConsentSource =
  | "checkout"
  | "account"
  | "admin"
  | "import"
  | "unsubscribe"
  | "newsletter";

export interface ConsentState {
  sms: boolean;
  email: boolean;
  whatsapp: boolean;
  push: boolean;
}

/** Customer-row consent columns, keyed by channel. */
export const CONSENT_COLUMN = {
  sms: "marketingConsentSms",
  email: "marketingConsentEmail",
  whatsapp: "marketingConsentWhatsapp",
  push: "marketingConsentPush",
} as const satisfies Record<ConsentChannel, string>;

export function isConsentChannel(value: unknown): value is ConsentChannel {
  return (
    value === "sms" || value === "email" || value === "whatsapp" || value === "push"
  );
}

/** Read consent off any customer-shaped row (missing flag = OFF). */
export function hasConsent(
  customer: Partial<Record<(typeof CONSENT_COLUMN)[ConsentChannel], boolean | null>>,
  channel: ConsentChannel,
): boolean {
  return customer[CONSENT_COLUMN[channel]] === true;
}

export function consentStateOf(customer: {
  marketingConsentSms?: boolean | null;
  marketingConsentEmail?: boolean | null;
  marketingConsentWhatsapp?: boolean | null;
  marketingConsentPush?: boolean | null;
}): ConsentState {
  return {
    sms: customer.marketingConsentSms === true,
    email: customer.marketingConsentEmail === true,
    whatsapp: customer.marketingConsentWhatsapp === true,
    push: customer.marketingConsentPush === true,
  };
}

/**
 * Set consent for one channel (or "all") and stamp source/time.
 * Returns the resulting state, or null when the customer does not
 * exist / is deleted or merged away (consent writes never resurrect
 * a tombstone row).
 */
interface ConsentUpdateData {
  marketingConsentSms?: boolean;
  marketingConsentEmail?: boolean;
  marketingConsentWhatsapp?: boolean;
  marketingConsentPush?: boolean;
  consentSource: string;
  consentUpdatedAt: Date;
}

function consentUpdateData(
  patch: Partial<ConsentState>,
  source: ConsentSource,
): ConsentUpdateData {
  return {
    ...(patch.sms !== undefined ? { marketingConsentSms: patch.sms } : {}),
    ...(patch.email !== undefined ? { marketingConsentEmail: patch.email } : {}),
    ...(patch.whatsapp !== undefined
      ? { marketingConsentWhatsapp: patch.whatsapp }
      : {}),
    ...(patch.push !== undefined ? { marketingConsentPush: patch.push } : {}),
    consentSource: source,
    consentUpdatedAt: new Date(),
  };
}

export async function setConsent(
  customerId: string,
  channel: ConsentChannel | "all",
  value: boolean,
  source: ConsentSource,
): Promise<ConsentState | null> {
  const patch: Partial<ConsentState> =
    channel === "all"
      ? { sms: value, email: value, whatsapp: value, push: value }
      : { [channel]: value };
  const data = consentUpdateData(patch, source);
  const updated = await prisma.customer.updateMany({
    where: { id: customerId, deletedAt: null, mergedIntoId: null },
    data,
  });
  if (updated.count === 0) return null;
  const row = await prisma.customer.findUnique({
    where: { id: customerId },
    select: {
      marketingConsentSms: true,
      marketingConsentEmail: true,
      marketingConsentWhatsapp: true,
      marketingConsentPush: true,
    },
  });
  return row ? consentStateOf(row) : null;
}

/** Set several channels at once (account prefs save). Same tombstone guard. */
export async function setConsents(
  customerId: string,
  patch: Partial<ConsentState>,
  source: ConsentSource,
): Promise<ConsentState | null> {
  const data = consentUpdateData(patch, source);
  const touched = CONSENT_CHANNELS.some((ch) => typeof patch[ch] === "boolean");
  if (!touched) {
    const row = await prisma.customer.findFirst({
      where: { id: customerId, deletedAt: null, mergedIntoId: null },
      select: {
        marketingConsentSms: true,
        marketingConsentEmail: true,
        marketingConsentWhatsapp: true,
        marketingConsentPush: true,
      },
    });
    return row ? consentStateOf(row) : null;
  }
  const updated = await prisma.customer.updateMany({
    where: { id: customerId, deletedAt: null, mergedIntoId: null },
    data,
  });
  if (updated.count === 0) return null;
  const row = await prisma.customer.findUnique({
    where: { id: customerId },
    select: {
      marketingConsentSms: true,
      marketingConsentEmail: true,
      marketingConsentWhatsapp: true,
      marketingConsentPush: true,
    },
  });
  return row ? consentStateOf(row) : null;
}

/**
 * Checkout opt-in: the ticked checkbox grants SMS + WhatsApp only.
 * Called ONLY when ticked — an unticked box must never unset consent
 * the customer granted earlier through another surface.
 */
export async function applyCheckoutConsent(customerId: string): Promise<void> {
  await setConsents(customerId, { sms: true, whatsapp: true }, "checkout");
}

/**
 * Checkout opt-in by normalized phone — the public order route knows
 * the phone it just created the order for, not the customer id
 * (createOrderRecord owns that transaction; W4 does not edit it).
 */
export async function applyCheckoutConsentByPhone(normalizedPhone: string): Promise<void> {
  const customer = await prisma.customer.findUnique({
    where: { phone: normalizedPhone },
    select: { id: true },
  });
  if (customer) await applyCheckoutConsent(customer.id);
}

/* ------------------------------------------------------------------ */
/* Unsubscribe token + URL (W5 footer link seam)                       */
/* ------------------------------------------------------------------ */

/**
 * The customer's unsubscribe token, generated lazily on first need
 * (32 random bytes, base64url — not enumerable, no customer id or
 * phone inside). Race-safe: the conditional update only writes when
 * the column is still NULL; a concurrent winner's token is re-read.
 */
export async function ensureUnsubscribeToken(customerId: string): Promise<string | null> {
  const existing = await prisma.customer.findFirst({
    where: { id: customerId, deletedAt: null, mergedIntoId: null },
    select: { unsubscribeToken: true },
  });
  if (!existing) return null;
  if (existing.unsubscribeToken) return existing.unsubscribeToken;
  const token = randomBytes(32).toString("base64url");
  const claimed = await prisma.customer.updateMany({
    where: { id: customerId, unsubscribeToken: null },
    data: { unsubscribeToken: token },
  });
  if (claimed.count > 0) return token;
  const winner = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { unsubscribeToken: true },
  });
  return winner?.unsubscribeToken ?? null;
}

/**
 * Public opt-out URL for email/SMS footers. Sync variant for callers
 * that already hold the token; returns null when no token exists yet
 * (call ensureUnsubscribeUrl to mint one). Base URL resolution mirrors
 * the rest of the app: explicit arg → NEXT_PUBLIC_APP_URL → relative.
 */
export function buildUnsubscribeUrl(
  customer: { unsubscribeToken?: string | null },
  baseUrl?: string,
): string | null {
  const token = customer.unsubscribeToken?.trim();
  if (!token) return null;
  const base = (baseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/$/, "");
  return `${base}/unsubscribe/${encodeURIComponent(token)}`;
}

/** Mint-if-needed variant: the one-call footer link for W5 sends. */
export async function ensureUnsubscribeUrl(
  customerId: string,
  baseUrl?: string,
): Promise<string | null> {
  const token = await ensureUnsubscribeToken(customerId);
  return token ? buildUnsubscribeUrl({ unsubscribeToken: token }, baseUrl) : null;
}

/** Resolve an unsubscribe token to its live customer, or null. */
export async function customerByUnsubscribeToken(token: string) {
  const trimmed = token.trim();
  // Tokens we mint are 43-char base64url; reject anything implausible
  // before touching the DB (also keeps log noise / probing cheap).
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(trimmed)) return null;
  return prisma.customer.findFirst({
    where: { unsubscribeToken: trimmed, deletedAt: null, mergedIntoId: null },
    select: {
      id: true,
      name: true,
      email: true,
      locale: true,
      marketingConsentSms: true,
      marketingConsentEmail: true,
      marketingConsentWhatsapp: true,
      marketingConsentPush: true,
    },
  });
}

/**
 * Opt out via token: one channel or all. Email/all also flips the
 * linked NewsletterSubscriber row to unsubscribed so the newsletter
 * list and email consent can never disagree. Returns the new state,
 * or null for an unknown/dead token (callers answer generically —
 * the endpoint must not become a token oracle beyond valid/invalid,
 * which the link holder already knows).
 */
export async function optOutByToken(
  token: string,
  channel: ConsentChannel | "all",
): Promise<ConsentState | null> {
  const customer = await customerByUnsubscribeToken(token);
  if (!customer) return null;
  const state = await setConsent(customer.id, channel, false, "unsubscribe");
  if (state && (channel === "all" || channel === "email") && customer.email) {
    await prisma.newsletterSubscriber
      .updateMany({
        where: {
          email: customer.email.trim().toLowerCase(),
          status: "subscribed",
        },
        data: { status: "unsubscribed", unsubscribedAt: new Date() },
      })
      .catch(() => undefined);
  }
  return state;
}

/* ------------------------------------------------------------------ */
/* Newsletter linkage                                                  */
/* ------------------------------------------------------------------ */

/**
 * Link NewsletterSubscriber.customerId by email match and (only on a
 * real subscribe/unsubscribe change) sync email consent:
 * subscribe → consentEmail true, unsubscribe → false, source
 * "newsletter". Email is not unique on Customer, so the oldest live
 * row wins deterministically. Best-effort by design at call sites —
 * a linkage failure must never break the subscribe itself — but this
 * function itself throws so callers can log.
 */
export async function syncNewsletterConsent(
  emailRaw: string,
  subscribed: boolean,
  opts: { consentChanged: boolean },
): Promise<void> {
  const email = emailRaw.trim().toLowerCase();
  if (!email) return;
  const customer = await prisma.customer.findFirst({
    where: {
      email: { equals: email, mode: "insensitive" },
      deletedAt: null,
      mergedIntoId: null,
    },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!customer) return;
  await prisma.newsletterSubscriber.updateMany({
    where: { email },
    data: { customerId: customer.id },
  });
  if (opts.consentChanged) {
    await setConsent(customer.id, "email", subscribed, "newsletter");
  }
}
