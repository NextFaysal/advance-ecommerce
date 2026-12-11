/**
 * Inbox Meta RECEIVE contract tests (W2-prep slice C, 2026-12-11;
 * audit: ~/workspace/ecommerce-platform/inbox-fcommerce-audit-2026-12-11.md).
 *
 * Covers the audit/spec contract for src/inbox/meta-channels.ts:
 * signature verification FAIL-CLOSED (bad/missing/malformed signature
 * or unconfigured secret => reject, ingest NEVER called), handshake
 * honesty (unconfigured 404, wrong token 403, challenge only on exact
 * match), payload normalisation for Messenger/Instagram/WhatsApp
 * (echo/delivery/read create nothing, media = honest placeholder),
 * and dedupe counting on webhook replay (the DB unique constraint
 * itself is proven by scripts/inbox-pilot.ts against a scratch DB).
 *
 * Flag note: W1 landed ingestion gating as a required handler dep
 * (isInboxEnabled); these tests pass () => true (flag ON). The
 * flag-OFF contract lives in w1-contract.test.ts.
 *
 * Run: npx tsx --test src/inbox/meta-channels.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { featureFlags } from "../lib/feature-flags";
import {
  diagnoseMetaChannels,
  handleMetaWebhookGet,
  handleMetaWebhookPost,
  metaSubscriptionChallenge,
  normalizeMetaWebhookPayload,
  verifyMetaSignature,
  type MetaSettingsReader,
  type NormalizedMetaMessage,
} from "./meta-channels";

featureFlags.setFeatureEnabled("module.f_commerce", true);

const APP_SECRET = "test-app-secret-not-real";
const VERIFY_TOKEN = "test-verify-token-not-real";

function reader(values: Record<string, string>): MetaSettingsReader {
  return { getSetting: async (key) => values[key] ?? null };
}

const configuredReader = reader({
  "meta.app_secret": APP_SECRET,
  "meta.webhook_verify_token": VERIFY_TOKEN,
  "meta.page_id": "page-123",
  "meta.page_access_token": "page-token-not-real",
  "meta.ig_id": "ig-123",
  "meta.whatsapp_phone_number_id": "wa-phone-123",
  "meta.whatsapp_access_token": "wa-token-not-real",
});

function sign(rawBody: string, secret = APP_SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

/** Ingest stub reproducing the store's (channel, externalMessageId) dedupe. */
function stubIngest() {
  const calls: NormalizedMetaMessage[] = [];
  const seen = new Set<string>();
  const ingest = async (input: NormalizedMetaMessage) => {
    calls.push(input);
    const key = `${input.channel}:${input.externalMessageId}`;
    if (seen.has(key)) return { duplicate: true };
    seen.add(key);
    return { duplicate: false };
  };
  return { ingest, calls };
}

function messengerPayload(mid = "mid.test.1", text = "আসসালামু আলাইকুম, দাম কত?") {
  return JSON.stringify({
    object: "page",
    entry: [
      {
        id: "page-123",
        messaging: [
          {
            sender: { id: "psid-test-1" },
            recipient: { id: "page-123" },
            timestamp: 1_700_000_000_000,
            message: { mid, text },
          },
        ],
      },
    ],
  });
}

function whatsappPayload(id = "wamid.test.1", body = "ভাই, ডেলিভারি চার্জ কত?") {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba-123",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              contacts: [{ wa_id: "8801700000000", profile: { name: "Test Customer" } }],
              messages: [
                {
                  from: "8801700000000",
                  id,
                  timestamp: "1700000000",
                  type: "text",
                  text: { body },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* Signature verification — fail closed                                */
/* ------------------------------------------------------------------ */

test("verifyMetaSignature accepts only the exact HMAC of the raw body", () => {
  const body = messengerPayload();
  assert.equal(verifyMetaSignature(body, sign(body), APP_SECRET), true);
  // Tampered body under the original signature.
  assert.equal(verifyMetaSignature(`${body} `, sign(body), APP_SECRET), false);
  // Signed with a different secret.
  assert.equal(verifyMetaSignature(body, sign(body, "wrong-secret"), APP_SECRET), false);
  // Re-serialised JSON (same data, different bytes) must NOT verify:
  // the signature is over raw bytes, not parsed content.
  const reserialised = JSON.stringify(JSON.parse(body), null, 2);
  assert.equal(verifyMetaSignature(reserialised, sign(body), APP_SECRET), false);
});

test("verifyMetaSignature rejects missing/malformed headers and empty secret", () => {
  const body = messengerPayload();
  assert.equal(verifyMetaSignature(body, null, APP_SECRET), false);
  assert.equal(verifyMetaSignature(body, "", APP_SECRET), false);
  assert.equal(verifyMetaSignature(body, "sha1=abc", APP_SECRET), false);
  assert.equal(verifyMetaSignature(body, "sha256=not-hex", APP_SECRET), false);
  assert.equal(verifyMetaSignature(body, "sha256=abcd", APP_SECRET), false);
  assert.equal(verifyMetaSignature(body, sign(body), ""), false);
});

test("POST with bad signature: 401 and ingest is never called (no state change)", async () => {
  const stub = stubIngest();
  const body = messengerPayload();
  for (const header of [null, sign(body, "attacker-secret"), "sha256=deadbeef"]) {
    const res = await handleMetaWebhookPost(body, header, {
      reader: configuredReader,
      ingest: stub.ingest,
      isInboxEnabled: () => true,
    });
    assert.equal(res.status, 401);
  }
  assert.equal(stub.calls.length, 0);
});

test("POST when Meta not configured (no app secret): 404, nothing ingested", async () => {
  const stub = stubIngest();
  const body = messengerPayload();
  const res = await handleMetaWebhookPost(body, sign(body), {
    reader: reader({}),
    ingest: stub.ingest,
    isInboxEnabled: () => true,
  });
  assert.equal(res.status, 404);
  assert.equal(stub.calls.length, 0);
});

test("POST signed but invalid JSON: 400, nothing ingested", async () => {
  const stub = stubIngest();
  const body = "{not json";
  const res = await handleMetaWebhookPost(body, sign(body), {
    reader: configuredReader,
    ingest: stub.ingest,
    isInboxEnabled: () => true,
  });
  assert.equal(res.status, 400);
  assert.equal(stub.calls.length, 0);
});

/* ------------------------------------------------------------------ */
/* Handshake                                                           */
/* ------------------------------------------------------------------ */

test("handshake echoes challenge only on subscribe + exact token", () => {
  const ok = new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.verify_token": VERIFY_TOKEN,
    "hub.challenge": "challenge-42",
  });
  assert.equal(metaSubscriptionChallenge(ok, VERIFY_TOKEN), "challenge-42");
  const wrongToken = new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.verify_token": "advance_fcommerce_verify_token",
    "hub.challenge": "challenge-42",
  });
  assert.equal(metaSubscriptionChallenge(wrongToken, VERIFY_TOKEN), null);
  const wrongMode = new URLSearchParams({
    "hub.mode": "unsubscribe",
    "hub.verify_token": VERIFY_TOKEN,
    "hub.challenge": "challenge-42",
  });
  assert.equal(metaSubscriptionChallenge(wrongMode, VERIFY_TOKEN), null);
  assert.equal(metaSubscriptionChallenge(ok, ""), null);
});

test("GET handler: unconfigured 404, wrong token 403 without challenge, ok 200", async () => {
  const stub = stubIngest();
  const url = (token: string) =>
    new URL(
      `https://shop.example.com/api/v1/public/meta/webhook?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=challenge-42`,
    );
  const unconfigured = await handleMetaWebhookGet(url(VERIFY_TOKEN), {
    reader: reader({}),
    ingest: stub.ingest,
    isInboxEnabled: () => true,
  });
  assert.equal(unconfigured.status, 404);
  assert.equal(unconfigured.text, undefined);

  const wrong = await handleMetaWebhookGet(url("nope"), {
    reader: configuredReader,
    ingest: stub.ingest,
    isInboxEnabled: () => true,
  });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.text, undefined);

  const ok = await handleMetaWebhookGet(url(VERIFY_TOKEN), {
    reader: configuredReader,
    ingest: stub.ingest,
    isInboxEnabled: () => true,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.text, "challenge-42");
});

/* ------------------------------------------------------------------ */
/* Ingestion + dedupe counting                                         */
/* ------------------------------------------------------------------ */

test("valid signed Messenger payload ingests once; replay counts as duplicate", async () => {
  const stub = stubIngest();
  const body = messengerPayload();
  const deps = { reader: configuredReader, ingest: stub.ingest, isInboxEnabled: () => true };

  const first = await handleMetaWebhookPost(body, sign(body), deps);
  assert.equal(first.status, 200);
  assert.deepEqual(first.json, { received: 1, ingested: 1, duplicates: 0 });
  assert.equal(stub.calls[0]?.channel, "MESSENGER");
  assert.equal(stub.calls[0]?.externalThreadId, "psid-test-1");
  assert.equal(stub.calls[0]?.externalMessageId, "mid.test.1");

  // Meta retry of the identical event: still 200 (so Meta stops
  // retrying) but no second message.
  const replay = await handleMetaWebhookPost(body, sign(body), deps);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, { received: 1, ingested: 0, duplicates: 1 });
});

test("valid signed WhatsApp payload carries profile name and wa_id thread", async () => {
  const stub = stubIngest();
  const body = whatsappPayload();
  const res = await handleMetaWebhookPost(body, sign(body), {
    reader: configuredReader,
    ingest: stub.ingest,
    isInboxEnabled: () => true,
  });
  assert.equal(res.status, 200);
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0]?.channel, "WHATSAPP");
  assert.equal(stub.calls[0]?.externalThreadId, "8801700000000");
  assert.equal(stub.calls[0]?.customerDisplayName, "Test Customer");
});

test("echo / delivery / read / status events create no messages but answer 200", async () => {
  const stub = stubIngest();
  const body = JSON.stringify({
    object: "page",
    entry: [
      {
        id: "page-123",
        messaging: [
          {
            sender: { id: "page-123" },
            recipient: { id: "psid-test-1" },
            timestamp: 1_700_000_000_000,
            message: { mid: "mid.echo.1", text: "our own reply", is_echo: true },
          },
          { sender: { id: "psid-test-1" }, delivery: { mids: ["mid.test.1"] } },
          { sender: { id: "psid-test-1" }, read: { watermark: 1_700_000_000_000 } },
        ],
      },
    ],
  });
  const receiptEvents: unknown[] = [];
  const res = await handleMetaWebhookPost(body, sign(body), {
    reader: configuredReader,
    ingest: stub.ingest,
    isInboxEnabled: () => true,
    // W7: delivery/read events now update outbound deliveryStatus
    // (src/inbox/delivery.ts) — stubbed here so the test stays DB-free.
    applyDeliveryReceipts: async (events) => {
      receiptEvents.push(...events);
      return { received: events.length, updated: events.length, ignored: 0, notFound: 0, failed: 0 };
    },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, {
    received: 0,
    ingested: 0,
    duplicates: 0,
    delivery: { received: 2, updated: 2, ignored: 0, notFound: 0, failed: 0 },
  });
  assert.equal(stub.calls.length, 0);
  assert.equal(receiptEvents.length, 2);
});

test("normalisation: Instagram channel, media placeholder, unknown family empty", () => {
  const ig = normalizeMetaWebhookPayload({
    object: "instagram",
    entry: [
      {
        id: "ig-123",
        messaging: [
          {
            sender: { id: "igsid-test-1" },
            timestamp: 1_700_000_000_000,
            message: {
              mid: "mid.ig.1",
              attachments: [{ type: "image", payload: { url: "https://example.invalid/x.jpg" } }],
            },
          },
        ],
      },
    ],
  });
  assert.equal(ig.length, 1);
  assert.equal(ig[0]?.channel, "INSTAGRAM");
  assert.equal(ig[0]?.kind, "IMAGE");
  // Honest placeholder — never invented content, never the raw URL.
  assert.equal(ig[0]?.text, "[ছবি]");

  assert.deepEqual(normalizeMetaWebhookPayload({ object: "user", entry: [] }), []);
  assert.deepEqual(normalizeMetaWebhookPayload(null), []);
  assert.deepEqual(normalizeMetaWebhookPayload("garbage"), []);
});

/* ------------------------------------------------------------------ */
/* Diagnosis honesty                                                   */
/* ------------------------------------------------------------------ */

test("diagnoseMetaChannels reports field NAMES only, never secret values", async () => {
  const partial = await diagnoseMetaChannels(
    reader({ "meta.app_secret": APP_SECRET, "meta.webhook_verify_token": VERIFY_TOKEN }),
  );
  assert.equal(partial.endpointConfigured, true);
  assert.equal(partial.channelsLive, false);
  assert.deepEqual(partial.channels.MESSENGER.missingFields, ["page_id", "page_access_token"]);
  assert.deepEqual(partial.channels.WHATSAPP.missingFields, [
    "whatsapp_phone_number_id",
    "whatsapp_access_token",
  ]);
  const serialised = JSON.stringify(partial);
  assert.ok(!serialised.includes(APP_SECRET));
  assert.ok(!serialised.includes(VERIFY_TOKEN));

  const full = await diagnoseMetaChannels(configuredReader);
  assert.equal(full.channelsLive, true);
  assert.equal(full.channels.MESSENGER.live, true);
  assert.equal(full.channels.INSTAGRAM.live, true);
  assert.equal(full.channels.WHATSAPP.live, true);
  assert.ok(!JSON.stringify(full).includes("page-token-not-real"));
});
