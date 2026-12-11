/**
 * W1 SPEC CONTRACT tests (W2-prep slice C, 2026-12-11;
 * audit: ~/workspace/ecommerce-platform/inbox-fcommerce-audit-2026-12-11.md
 * gaps #3 legacy duplicate webhook, #4 flag-OFF ingestion).
 *
 * Written against the agreed spec; W1 landed in parallel while this
 * slice was being written, so these now run as regression tests for
 * that contract (they were red against the pre-W1 tree):
 *
 *  1. Flag OFF ingestion: with module.f_commerce OFF, a correctly
 *     signed Meta webhook POST is answered 200 { ignored:
 *     "feature_off" } (so Meta does not retry / disable the
 *     subscription) and NOTHING is stored — ingest is never called.
 *     "Switched off" means off at the ingestion layer too, not just
 *     hidden in the sidebar. Signature verification still runs
 *     FIRST: an unsigned POST while OFF is 401, never a free 200.
 *     The GET handshake deliberately stays alive while OFF so Meta
 *     app verification can complete before activation.
 *  2. Legacy endpoint retired: /api/v1/public/inbox/webhook answers
 *     410 Gone for GET and POST. In particular the old hardcoded
 *     verify token must no longer pass the handshake, and no payload
 *     may be ingested through it. (410 stub, not file deletion — a
 *     deleted route would 404 and Meta-side misconfiguration would be
 *     indistinguishable from a typo'd URL.)
 *
 * Run: npx tsx --test src/inbox/w1-contract.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import {
  handleMetaWebhookGet,
  handleMetaWebhookPost,
  type MetaSettingsReader,
  type NormalizedMetaMessage,
} from "./meta-channels";

const APP_SECRET = "test-app-secret-not-real";
const VERIFY_TOKEN = "test-verify-token-not-real";

const configuredReader: MetaSettingsReader = {
  getSetting: async (key) =>
    ({
      "meta.app_secret": APP_SECRET,
      "meta.webhook_verify_token": VERIFY_TOKEN,
      "meta.page_id": "page-123",
      "meta.page_access_token": "page-token-not-real",
    })[key] ?? null,
};

function sign(rawBody: string): string {
  return `sha256=${createHmac("sha256", APP_SECRET).update(rawBody, "utf8").digest("hex")}`;
}

const messengerBody = JSON.stringify({
  object: "page",
  entry: [
    {
      id: "page-123",
      messaging: [
        {
          sender: { id: "psid-w1-contract" },
          recipient: { id: "page-123" },
          timestamp: 1_700_000_000_000,
          message: { mid: "mid.w1.contract.1", text: "flag off থাকলে এটা জমা হবে না" },
        },
      ],
    },
  ],
});

test("W1: flag OFF => signed webhook POST answered 200 ignored, nothing stored", async () => {
  const ingested: NormalizedMetaMessage[] = [];
  const res = await handleMetaWebhookPost(messengerBody, sign(messengerBody), {
    reader: configuredReader,
    ingest: async (input) => {
      ingested.push(input);
      return { duplicate: false };
    },
    isInboxEnabled: () => false,
  });
  assert.equal(res.status, 200, "flag OFF must still 200 so Meta does not retry/disable");
  assert.equal(res.json?.ignored, "feature_off");
  assert.equal(ingested.length, 0, "flag OFF must store nothing");
});

test("W1: flag OFF does not weaken signature check — unsigned POST still 401", async () => {
  const ingested: NormalizedMetaMessage[] = [];
  const res = await handleMetaWebhookPost(messengerBody, null, {
    reader: configuredReader,
    ingest: async (input) => {
      ingested.push(input);
      return { duplicate: false };
    },
    isInboxEnabled: () => false,
  });
  assert.equal(res.status, 401);
  assert.equal(ingested.length, 0);
});

test("W1: GET handshake still works while flag OFF (setup before activation)", async () => {
  const res = await handleMetaWebhookGet(
    new URL(
      "https://shop.example.com/api/v1/public/meta/webhook" +
        `?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=challenge-42`,
    ),
    {
      reader: configuredReader,
      ingest: async () => ({ duplicate: false }),
      isInboxEnabled: () => false,
    },
  );
  assert.equal(res.status, 200);
  assert.equal(res.text, "challenge-42");
});

test("W1: legacy /api/v1/public/inbox/webhook is retired with 410 (GET + POST)", async () => {
  const legacy = await import("../../app/api/v1/public/inbox/webhook/route");
  // Casts: the retired stub takes no arguments; we still present a
  // real Request so the test proves 410 for an actual handshake/POST.

  // The old hardcoded verify token must not pass any handshake.
  const getRes = await (legacy.GET as (req: Request) => Promise<Response>)(
    new Request(
      "https://shop.example.com/api/v1/public/inbox/webhook" +
        "?hub.mode=subscribe&hub.verify_token=advance_fcommerce_verify_token&hub.challenge=challenge-42",
    ),
  );
  assert.equal(getRes.status, 410);
  assert.ok(!(await getRes.text()).includes("challenge-42"), "challenge must not be echoed");

  const postRes = await (legacy.POST as (req: Request) => Promise<Response>)(
    new Request("https://shop.example.com/api/v1/public/inbox/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": sign(messengerBody),
      },
      body: messengerBody,
    }),
  );
  assert.equal(postRes.status, 410);
});
