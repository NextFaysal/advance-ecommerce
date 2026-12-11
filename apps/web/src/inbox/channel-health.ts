/**
 * Meta channel health check — W1 slice B (inbox F-commerce audit
 * 2026-12-11, Critical #1: the integrations page "Test" button was
 * fake — a setTimeout that always answered ok:true).
 *
 * testMetaChannel() validates the SAVED meta.* settings (encrypted
 * Settings store, read server-side via the injectable reader) against
 * the real Meta Graph API:
 *
 *   core      -> presence only: meta.app_secret + meta.webhook_verify_token
 *                are set. There is no Graph call that proves an app
 *                secret is correct without Meta sending a signed
 *                webhook, so the result says exactly that
 *                (verifiedByProvider: false) instead of a fake OK.
 *   messenger -> GET /v19.0/me?fields=id,name with the Page token;
 *                when meta.page_id is saved it must match the id
 *                Meta returns, otherwise the token belongs to a
 *                different Page and the check FAILS.
 *   instagram -> meta.ig_id must be saved, then the same /me call
 *                with the shared Page token. Honest limit: /me proves
 *                the Page token, NOT that the IG account is linked —
 *                the detail text says so.
 *   whatsapp  -> GET /v19.0/<phone_number_id>?fields=... with the
 *                WhatsApp token; identity = verified_name /
 *                display_phone_number Meta returns.
 *
 * Honesty / safety contract:
 * - Missing saved fields -> ok:false, NO network call, missing key
 *   NAMES only.
 * - Provider rejection -> ok:false with Meta's own error message
 *   (verbatim-ish, truncated) + code; never a generic "failed".
 * - Tokens travel only in the Authorization header to
 *   graph.facebook.com. They are never returned, logged, or embedded
 *   in any detail string (scrubbed defensively before returning).
 * - 8s timeout (AbortController); a timeout/network failure is
 *   reported as "could not reach Meta", not as a bad token.
 *
 * Reader + fetch + clock are injectable so this is unit-testable with
 * zero network and zero DB (same pattern as send.ts / meta-channels.ts).
 * The admin route (app/api/v1/admin/integrations/meta-test) wires the
 * real settings reader. The module.f_commerce flag is deliberately
 * NOT consulted here or in the route: setup + validation must work
 * BEFORE a Developer activates the add-on; permission gating
 * (settings.edit + settings.integrations) is the route's job.
 */
import { getSetting } from "../lib/settings";
import { META_KEYS, type MetaSettingsReader } from "./meta-channels";

export type MetaTestChannel = "core" | "messenger" | "instagram" | "whatsapp";

export const META_TEST_CHANNELS: readonly MetaTestChannel[] = [
  "core",
  "messenger",
  "instagram",
  "whatsapp",
];

export interface MetaChannelHealthResult {
  ok: boolean;
  channel: MetaTestChannel;
  /** True only when Meta itself answered and accepted the credential.
   *  Core presence checks and missing-field failures are false. */
  verifiedByProvider: boolean;
  /** Human detail in both locales — the UI renders ONE locale. */
  detail: { bn: string; en: string };
  /** ISO timestamp of when the check ran. */
  checkedAt: string;
  /** Page / WhatsApp display name Meta returned, when it did. */
  identityName?: string;
  /** Page id / phone_number_id Meta returned, when it did. */
  identityId?: string;
  /** Saved setting KEYS that are absent/empty — names only. */
  missingFields?: string[];
  /** Meta's own error, when Meta rejected the call. */
  providerError?: { code?: number; message: string; httpStatus: number };
}

export interface MetaChannelHealthDeps {
  reader?: MetaSettingsReader;
  fetchFn?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  graphBase?: string;
}

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_GRAPH_BASE = "https://graph.facebook.com/v19.0";

const defaultReader: MetaSettingsReader = { getSetting };

async function readKey(reader: MetaSettingsReader, key: string): Promise<string> {
  try {
    return ((await reader.getSetting(key)) ?? "").trim();
  } catch {
    // Unreachable/undecryptable settings store reads as "not set" —
    // the check fails honestly instead of guessing.
    return "";
  }
}

/** Defensive: a token must never appear in anything we return, even
 *  if a provider error message somehow echoes it back. */
function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 8) out = out.split(secret).join("[redacted]");
  }
  return out.slice(0, 400);
}

function missingResult(
  channel: MetaTestChannel,
  missingFields: string[],
  checkedAt: string,
): MetaChannelHealthResult {
  const list = missingFields.join(", ");
  return {
    ok: false,
    channel,
    verifiedByProvider: false,
    missingFields,
    checkedAt,
    detail: {
      bn: `সেভ করা সেটিংসে এই ফিল্ডগুলো নেই: ${list}। আগে ফিল্ডগুলো পূরণ করে Save করুন, তারপর Test করুন (Test শুধু সেভ করা মান যাচাই করে)।`,
      en: `These fields are not saved yet: ${list}. Fill them in and Save first, then Test (Test only checks saved values).`,
    },
  };
}

interface GraphOutcome {
  status: number;
  body: Record<string, unknown> | null;
}

async function graphGet(
  fetchFn: typeof fetch,
  url: string,
  token: string,
  timeoutMs: number,
): Promise<GraphOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function providerFailure(
  channel: MetaTestChannel,
  outcome: GraphOutcome,
  checkedAt: string,
  secrets: readonly string[],
): MetaChannelHealthResult {
  const err =
    outcome.body && typeof outcome.body.error === "object" && outcome.body.error !== null
      ? (outcome.body.error as Record<string, unknown>)
      : null;
  const rawMessage =
    err && typeof err.message === "string" && err.message.trim()
      ? err.message.trim()
      : `Meta answered HTTP ${outcome.status} with no error message.`;
  const message = scrub(rawMessage, secrets);
  const code = err && typeof err.code === "number" ? err.code : undefined;
  const codeText = code !== undefined ? ` (Meta error ${code})` : "";
  return {
    ok: false,
    channel,
    verifiedByProvider: false,
    checkedAt,
    providerError: { code, message, httpStatus: outcome.status },
    detail: {
      bn: `Meta টোকেনটি গ্রহণ করেনি${codeText}: ${message}`,
      en: `Meta rejected this credential${codeText}: ${message}`,
    },
  };
}

function unreachableResult(
  channel: MetaTestChannel,
  checkedAt: string,
  timedOut: boolean,
  timeoutMs: number,
): MetaChannelHealthResult {
  const seconds = Math.round(timeoutMs / 1000);
  return {
    ok: false,
    channel,
    verifiedByProvider: false,
    checkedAt,
    detail: timedOut
      ? {
          bn: `${seconds} সেকেন্ডের মধ্যে Meta থেকে উত্তর আসেনি — টোকেন ঠিক না ভুল, তা এই টেস্টে প্রমাণ হয়নি। নেটওয়ার্ক দেখে আবার চেষ্টা করুন।`,
          en: `Meta did not answer within ${seconds}s — this test proved nothing about the token. Check connectivity and retry.`,
        }
      : {
          bn: "Meta-তে পৌঁছানো যায়নি (নেটওয়ার্ক ত্রুটি) — টোকেন ঠিক না ভুল, তা এই টেস্টে প্রমাণ হয়নি। আবার চেষ্টা করুন।",
          en: "Could not reach Meta (network error) — this test proved nothing about the token. Retry.",
        },
  };
}

function isAbortError(e: unknown): boolean {
  return e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
}

export async function testMetaChannel(
  channel: MetaTestChannel,
  deps: MetaChannelHealthDeps = {},
): Promise<MetaChannelHealthResult> {
  const reader = deps.reader ?? defaultReader;
  const fetchFn = deps.fetchFn ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const graphBase = (deps.graphBase ?? DEFAULT_GRAPH_BASE).replace(/\/$/, "");
  const checkedAt = (deps.now ? deps.now() : new Date()).toISOString();

  if (channel === "core") {
    const [appSecret, verifyToken, appId] = await Promise.all([
      readKey(reader, META_KEYS.appSecret),
      readKey(reader, META_KEYS.webhookVerifyToken),
      readKey(reader, META_KEYS.appId),
    ]);
    const missing: string[] = [];
    if (!appSecret) missing.push(META_KEYS.appSecret);
    if (!verifyToken) missing.push(META_KEYS.webhookVerifyToken);
    if (missing.length > 0) return missingResult(channel, missing, checkedAt);
    const appIdNoteBn = appId
      ? "Meta App ID-ও সেভ আছে।"
      : "Meta App ID সেভ নেই (webhook চলতে বাধ্যতামূলক নয়, তবে সেটআপের রেফারেন্স হিসেবে রাখা ভালো)।";
    const appIdNoteEn = appId
      ? "Meta App ID is saved too."
      : "Meta App ID is not saved (not required for the webhook, but useful as a setup reference).";
    return {
      ok: true,
      channel,
      verifiedByProvider: false,
      checkedAt,
      detail: {
        bn: `App Secret ও Webhook Verify Token সেভ আছে — শুধু উপস্থিতি যাচাই হয়েছে। ${appIdNoteBn} সতর্কতা: App Secret সঠিক কিনা Meta দিয়ে যাচাই হয়নি; সেটা প্রমাণ হবে Meta প্রথম signed webhook পাঠালে (ভুল secret হলে signature মিলবে না ও মেসেজ আসবে না)। Verify Token-টা Meta অ্যাপের webhook সেটআপে হুবহু একই বসাতে হবে।`,
        en: `App Secret and Webhook Verify Token are saved — presence only was checked. ${appIdNoteEn} Caution: the App Secret's correctness was NOT verified with Meta; that is only proven when Meta sends its first signed webhook (a wrong secret fails signature verification and no messages arrive). The Verify Token must be pasted identically into the Meta app's webhook setup.`,
      },
    };
  }

  if (channel === "messenger" || channel === "instagram") {
    const [pageToken, pageId, igId] = await Promise.all([
      readKey(reader, META_KEYS.pageAccessToken),
      readKey(reader, META_KEYS.pageId),
      readKey(reader, META_KEYS.igId),
    ]);
    const missing: string[] = [];
    if (!pageToken) missing.push(META_KEYS.pageAccessToken);
    if (channel === "messenger" && !pageId) missing.push(META_KEYS.pageId);
    if (channel === "instagram" && !igId) missing.push(META_KEYS.igId);
    if (missing.length > 0) return missingResult(channel, missing, checkedAt);

    let outcome: GraphOutcome;
    try {
      outcome = await graphGet(
        fetchFn,
        `${graphBase}/me?fields=id,name`,
        pageToken,
        timeoutMs,
      );
    } catch (e) {
      return unreachableResult(channel, checkedAt, isAbortError(e), timeoutMs);
    }
    if (outcome.status < 200 || outcome.status >= 300 || !outcome.body?.id) {
      return providerFailure(channel, outcome, checkedAt, [pageToken]);
    }
    const identityId = String(outcome.body.id);
    const identityName =
      typeof outcome.body.name === "string" ? scrub(outcome.body.name, [pageToken]) : undefined;

    if (pageId && pageId !== identityId) {
      return {
        ok: false,
        channel,
        verifiedByProvider: true,
        checkedAt,
        identityId,
        identityName,
        detail: {
          bn: `টোকেনটা Meta-তে বৈধ, কিন্তু এটা অন্য Page-এর টোকেন: Meta বলছে Page ID ${identityId}${identityName ? ` (${identityName})` : ""}, অথচ সেভ করা Page ID ${pageId}। সঠিক Page-এর টোকেন বসান, নয়তো Page ID ঠিক করুন।`,
          en: `The token is valid at Meta, but it belongs to a different Page: Meta reports Page ID ${identityId}${identityName ? ` (${identityName})` : ""}, while the saved Page ID is ${pageId}. Paste the right Page's token or fix the Page ID.`,
        },
      };
    }

    if (channel === "instagram") {
      return {
        ok: true,
        channel,
        verifiedByProvider: true,
        checkedAt,
        identityId,
        identityName,
        detail: {
          bn: `Page টোকেন Meta-তে বৈধ${identityName ? ` — Page: ${identityName}` : ""} (ID ${identityId}) এবং IG ID সেভ আছে। সতর্কতা: এই টেস্ট Instagram অ্যাকাউন্টটা Page-এর সঙ্গে linked কিনা প্রমাণ করে না — সেটা Meta Business Suite-এ linked থাকতে হবে এবং webhook-এ instagram object সাবস্ক্রাইব থাকতে হবে।`,
          en: `The Page token is valid at Meta${identityName ? ` — Page: ${identityName}` : ""} (ID ${identityId}) and the IG ID is saved. Caution: this test does not prove the Instagram account is linked to the Page — that link must exist in Meta Business Suite and the webhook must subscribe to the instagram object.`,
        },
      };
    }
    return {
      ok: true,
      channel,
      verifiedByProvider: true,
      checkedAt,
      identityId,
      identityName,
      detail: {
        bn: `Meta টোকেনটি গ্রহণ করেছে${identityName ? ` — Page: ${identityName}` : ""} (ID ${identityId}), সেভ করা Page ID-র সঙ্গে মিলেছে। মেসেজ আসা নির্ভর করে webhook সাবস্ক্রিপশন ও app review-এর ওপর (সেটআপ গাইড দেখুন)।`,
        en: `Meta accepted the token${identityName ? ` — Page: ${identityName}` : ""} (ID ${identityId}), matching the saved Page ID. Receiving messages still depends on the webhook subscription and app review (see the setup guide).`,
      },
    };
  }

  // whatsapp
  const [phoneNumberId, waToken] = await Promise.all([
    readKey(reader, META_KEYS.whatsappPhoneNumberId),
    readKey(reader, META_KEYS.whatsappAccessToken),
  ]);
  const missing: string[] = [];
  if (!phoneNumberId) missing.push(META_KEYS.whatsappPhoneNumberId);
  if (!waToken) missing.push(META_KEYS.whatsappAccessToken);
  if (missing.length > 0) return missingResult(channel, missing, checkedAt);

  let outcome: GraphOutcome;
  try {
    outcome = await graphGet(
      fetchFn,
      `${graphBase}/${encodeURIComponent(phoneNumberId)}?fields=id,display_phone_number,verified_name,quality_rating`,
      waToken,
      timeoutMs,
    );
  } catch (e) {
    return unreachableResult(channel, checkedAt, isAbortError(e), timeoutMs);
  }
  if (outcome.status < 200 || outcome.status >= 300 || !outcome.body?.id) {
    return providerFailure(channel, outcome, checkedAt, [waToken]);
  }
  const identityId = String(outcome.body.id);
  const verifiedName =
    typeof outcome.body.verified_name === "string" ? outcome.body.verified_name : "";
  const displayNumber =
    typeof outcome.body.display_phone_number === "string"
      ? outcome.body.display_phone_number
      : "";
  const identityName = scrub(verifiedName || displayNumber, [waToken]) || undefined;
  const quality =
    typeof outcome.body.quality_rating === "string" ? outcome.body.quality_rating : "";
  return {
    ok: true,
    channel,
    verifiedByProvider: true,
    checkedAt,
    identityId,
    identityName,
    detail: {
      bn: `Meta টোকেন ও Phone Number ID গ্রহণ করেছে${displayNumber ? ` — নম্বর: ${displayNumber}` : ""}${verifiedName ? `, নাম: ${verifiedName}` : ""}${quality ? `, quality rating: ${quality}` : ""}। মেসেজ আসা নির্ভর করে webhook সাবস্ক্রিপশনের ওপর; ২৪ ঘণ্টার window-এর বাইরে reply করতে approved template লাগে।`,
      en: `Meta accepted the token and Phone Number ID${displayNumber ? ` — number: ${displayNumber}` : ""}${verifiedName ? `, name: ${verifiedName}` : ""}${quality ? `, quality rating: ${quality}` : ""}. Receiving still depends on the webhook subscription; replying outside the 24h window needs an approved template.`,
    },
  };
}
