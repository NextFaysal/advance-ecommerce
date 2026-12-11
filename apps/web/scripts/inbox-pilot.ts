/**
 * INBOX PILOT (W2-prep slice C) — F-commerce Meta receive/send proof.
 * 2026-12-11 (audit: ~/workspace/ecommerce-platform/
 * inbox-fcommerce-audit-2026-12-11.md gap #13: no test/pilot existed).
 *
 * Real-DB, handler-level pilot: simulated Meta webhook payloads are
 * HMAC-signed with a TEST secret injected through the settings-reader
 * seam (meta-channels.ts MetaWebhookDeps) and ingested through the
 * REAL store (ingestInboundMessage), so the (channel,
 * externalMessageId) unique-constraint dedupe is proven against
 * Postgres, not a stub. Sends go through the REAL sendStaffReply
 * with a MOCKED fetch — no request ever leaves for graph.facebook.com
 * and no real Meta token exists in this script (all credentials are
 * obvious test values, injected in-process; nothing is written to
 * the Settings table).
 *
 * It REFUSES to run unless DATABASE_URL's database name is exactly
 * `inbox_pilot` (and refuses a POSTGRES_PRISMA_URL pointing anywhere
 * else). Never point it at production/bice or the dev
 * `advance_ecommerce` DB. All rows carry an `inbox-pilot-` marker
 * prefix and are deleted at start (leftover sweep) and in a finally
 * block, so reruns are idempotent.
 *
 *   sudo pg_ctlcluster 16 main start
 *   sudo -u postgres dropdb --if-exists inbox_pilot
 *   sudo -u postgres createdb inbox_pilot
 *   cd ~/workspace/advance-ecommerce
 *   set -a; . apps/web/.env.local; set +a
 *   SCRATCH_URL=$(printf '%s' "$DATABASE_URL" | sed -E 's#(/)[^/?]+(\\?|$)#\\1inbox_pilot\\2#')
 *   (cd packages/db && DATABASE_URL="$SCRATCH_URL" \
 *      PRISMA_ENGINES_MIRROR=https://cdn.npmmirror.com/binaries/prisma \
 *      npx --yes prisma@5.22.0 migrate deploy)
 *   cd apps/web
 *   env -u REDIS_URL -u POSTGRES_PRISMA_URL DATABASE_URL="$SCRATCH_URL" \
 *     npx --yes tsx scripts/inbox-pilot.ts
 *
 * Journey asserted (state read back from the DB at every step):
 *   1. handshake: exact token echoes challenge; wrong token 403;
 *      unconfigured endpoint 404 (never fake success);
 *   2. signed Messenger payload ingests (conversation + INBOUND row);
 *      identical replay is a duplicate — still exactly one row;
 *   3. bad signature 401 with zero state change;
 *   4. signed WhatsApp payload ingests with profile name; replay
 *      dedupes the same way;
 *   5. echo/delivery events answer 200 and create nothing;
 *   6. flag OFF: signed payload answered 200 ignored/feature_off and
 *      NOT stored — proven by the same payload ingesting as NEW
 *      once the flag is back ON;
 *   7. staff reply success (mocked Graph): OUTBOUND row carries the
 *      platform message id, payload is messaging_type RESPONSE;
 *   8. provider rejection (WhatsApp 131047, 24h window): error
 *      surfaces, outbound count unchanged — no fake "sent";
 *   9. unconfigured channel reply: honest queued, fetch never called;
 *  10. flag OFF reply: FEATURE_LOCKED, fetch never called;
 *  11. legacy /api/v1/public/inbox/webhook retired: 410 GET + POST,
 *      old hardcoded verify token echoes no challenge;
 *  12. channel diagnosis exposes booleans/field names only.
 *
 * NOT exercised: real Meta delivery (needs Nazmul's Page/IG/WhatsApp
 * + app review — see inbox-real-meta-pilot-checklist-2026-12-11.md),
 * HTTP route guards/permissions, bot drafts, convert-to-order.
 * Exit code is non-zero if any assertion fails.
 */
import { createHmac, randomUUID } from "node:crypto";
import { prisma } from "@advance-ecommerce/db";
import {
  diagnoseMetaChannels,
  handleMetaWebhookGet,
  handleMetaWebhookPost,
  type MetaSettingsReader,
} from "../src/inbox/meta-channels";
import { MetaSendError, sendStaffReply } from "../src/inbox/send";
import { ingestInboundMessage } from "../src/inbox/store";
import type { Conversation } from "../src/inbox/types";

function dbNameOf(url: string | undefined): string {
  try {
    return new URL(url ?? "").pathname.replace(/^\//, "");
  } catch {
    return "";
  }
}
const dbName = dbNameOf(process.env.DATABASE_URL);
if (dbName !== "inbox_pilot") {
  console.error(`REFUSING to run: DATABASE_URL database is "${dbName}", not "inbox_pilot".`);
  process.exit(2);
}
if (process.env.POSTGRES_PRISMA_URL && dbNameOf(process.env.POSTGRES_PRISMA_URL) !== "inbox_pilot") {
  console.error("REFUSING to run: POSTGRES_PRISMA_URL points at a different database.");
  process.exit(2);
}
delete process.env.REDIS_URL;

let failures = 0;
let checks = 0;
function check(label: string, actual: unknown, expected: unknown) {
  checks += 1;
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${label}: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`,
  );
}
function section(title: string) {
  console.log(`\n--- ${title}`);
}

/* Test-only credentials, injected via the reader seam. Never real. */
const APP_SECRET = "inbox-pilot-test-app-secret";
const VERIFY_TOKEN = "inbox-pilot-test-verify-token";
const reader: MetaSettingsReader = {
  getSetting: async (key) =>
    ({
      "meta.app_secret": APP_SECRET,
      "meta.webhook_verify_token": VERIFY_TOKEN,
      "meta.page_id": "inbox-pilot-page",
      "meta.page_access_token": "inbox-pilot-page-token",
      "meta.ig_id": "inbox-pilot-ig",
      "meta.whatsapp_phone_number_id": "inbox-pilot-wa-phone",
      "meta.whatsapp_access_token": "inbox-pilot-wa-token",
    })[key] ?? null,
};
const unconfiguredReader: MetaSettingsReader = { getSetting: async () => null };

const RUN = `inbox-pilot-${randomUUID().slice(0, 8)}`;
const PSID = `${RUN}-psid`;
const WA_ID = "8801700000000"; // thread id is the wa_id; rows found via message marker
const sign = (rawBody: string, secret = APP_SECRET) =>
  `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;

function messengerBody(mid: string, text: string): string {
  return JSON.stringify({
    object: "page",
    entry: [
      {
        id: "inbox-pilot-page",
        messaging: [
          {
            sender: { id: PSID },
            recipient: { id: "inbox-pilot-page" },
            timestamp: Date.now(),
            message: { mid, text },
          },
        ],
      },
    ],
  });
}

function whatsappBody(id: string, body: string): string {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "inbox-pilot-waba",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              contacts: [{ wa_id: WA_ID, profile: { name: "Pilot Customer" } }],
              messages: [
                { from: WA_ID, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } },
              ],
            },
          },
        ],
      },
    ],
  });
}

async function cleanup() {
  await prisma.inboxMessage.deleteMany({
    where: {
      OR: [
        { externalMessageId: { startsWith: RUN } },
        { conversation: { externalThreadId: { startsWith: "inbox-pilot-" } } },
        { conversation: { externalThreadId: WA_ID } },
      ],
    },
  });
  await prisma.inboxConversation.deleteMany({
    where: {
      OR: [{ externalThreadId: { startsWith: "inbox-pilot-" } }, { externalThreadId: WA_ID }],
    },
  });
}

async function markerCounts() {
  const [conversations, messages] = await Promise.all([
    prisma.inboxConversation.count({
      where: {
        OR: [{ externalThreadId: { startsWith: "inbox-pilot-" } }, { externalThreadId: WA_ID }],
      },
    }),
    prisma.inboxMessage.count({
      where: {
        OR: [
          { externalMessageId: { startsWith: RUN } },
          { conversation: { externalThreadId: { startsWith: "inbox-pilot-" } } },
          { conversation: { externalThreadId: WA_ID } },
        ],
      },
    }),
  ]);
  return { conversations, messages };
}

function deps(flagOn: boolean) {
  return {
    reader,
    ingest: async (input: Parameters<typeof ingestInboundMessage>[0]) => {
      const result = await ingestInboundMessage(input);
      return { duplicate: result.duplicate };
    },
    isInboxEnabled: () => flagOn,
  };
}

async function main() {
  await cleanup(); // leftover sweep from any crashed earlier run

  section("1. handshake honesty");
  const handshakeUrl = (token: string) =>
    new URL(
      `https://shop.example.com/api/v1/public/meta/webhook?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=pilot-challenge`,
    );
  const okGet = await handleMetaWebhookGet(handshakeUrl(VERIFY_TOKEN), deps(true));
  check("handshake exact token status", okGet.status, 200);
  check("handshake echoes challenge", okGet.text, "pilot-challenge");
  const wrongGet = await handleMetaWebhookGet(handshakeUrl("advance_fcommerce_verify_token"), deps(true));
  check("handshake wrong token status", wrongGet.status, 403);
  check("handshake wrong token echoes nothing", wrongGet.text ?? null, null);
  const unconfiguredGet = await handleMetaWebhookGet(handshakeUrl(VERIFY_TOKEN), {
    reader: unconfiguredReader,
    ingest: deps(true).ingest,
    isInboxEnabled: () => true,
  });
  check("handshake unconfigured status", unconfiguredGet.status, 404);

  section("2. signed Messenger ingest + replay dedupe (real DB unique)");
  const mid1 = `${RUN}-mid-1`;
  const body1 = messengerBody(mid1, "আসসালামু আলাইকুম, এই পণ্যটার দাম কত?");
  const first = await handleMetaWebhookPost(body1, sign(body1), deps(true));
  check("messenger ingest status", first.status, 200);
  check("messenger ingest counts", first.json, { received: 1, ingested: 1, duplicates: 0 });
  const convRow = await prisma.inboxConversation.findUnique({
    where: { channel_externalThreadId: { channel: "MESSENGER", externalThreadId: PSID } },
  });
  check("conversation row created OPEN", convRow?.status, "OPEN");
  const msgRow = await prisma.inboxMessage.findUnique({
    where: { channel_externalMessageId: { channel: "MESSENGER", externalMessageId: mid1 } },
  });
  check("message row direction", msgRow?.direction, "INBOUND");
  check("message row body exact", msgRow?.body, "আসসালামু আলাইকুম, এই পণ্যটার দাম কত?");
  const replay = await handleMetaWebhookPost(body1, sign(body1), deps(true));
  check("replay counts", replay.json, { received: 1, ingested: 0, duplicates: 1 });
  check(
    "replay created no second row",
    await prisma.inboxMessage.count({ where: { externalMessageId: mid1 } }),
    1,
  );

  section("3. bad signature fail-closed");
  const beforeBadSig = await markerCounts();
  const badSig = await handleMetaWebhookPost(body1, sign(body1, "attacker-secret"), deps(true));
  check("bad signature status", badSig.status, 401);
  const noSig = await handleMetaWebhookPost(messengerBody(`${RUN}-mid-x`, "inject"), null, deps(true));
  check("missing signature status", noSig.status, 401);
  check("bad/missing signature changed nothing", await markerCounts(), beforeBadSig);
  const unconfiguredPost = await handleMetaWebhookPost(body1, sign(body1), {
    reader: unconfiguredReader,
    ingest: deps(true).ingest,
    isInboxEnabled: () => true,
  });
  check("unconfigured POST status", unconfiguredPost.status, 404);

  section("4. signed WhatsApp ingest + replay dedupe");
  const waId1 = `${RUN}-wamid-1`;
  const waBody = whatsappBody(waId1, "ভাই, ঢাকার বাইরে ডেলিভারি চার্জ কত?");
  const waFirst = await handleMetaWebhookPost(waBody, sign(waBody), deps(true));
  check("whatsapp ingest counts", waFirst.json, { received: 1, ingested: 1, duplicates: 0 });
  const waConv = await prisma.inboxConversation.findUnique({
    where: { channel_externalThreadId: { channel: "WHATSAPP", externalThreadId: WA_ID } },
  });
  check("whatsapp profile name stored", waConv?.customerName, "Pilot Customer");
  const waReplay = await handleMetaWebhookPost(waBody, sign(waBody), deps(true));
  check("whatsapp replay counts", waReplay.json, { received: 1, ingested: 0, duplicates: 1 });

  section("5. echo/delivery events create nothing");
  const echoBody = JSON.stringify({
    object: "page",
    entry: [
      {
        id: "inbox-pilot-page",
        messaging: [
          {
            sender: { id: "inbox-pilot-page" },
            recipient: { id: PSID },
            timestamp: Date.now(),
            message: { mid: `${RUN}-echo`, text: "our own reply", is_echo: true },
          },
          { sender: { id: PSID }, delivery: { mids: [mid1] } },
        ],
      },
    ],
  });
  const beforeEcho = await markerCounts();
  const echoRes = await handleMetaWebhookPost(echoBody, sign(echoBody), deps(true));
  check("echo/delivery status", echoRes.status, 200);
  check("echo/delivery received", echoRes.json, { received: 0, ingested: 0, duplicates: 0, delivery: { received: 1, updated: 0, ignored: 0, notFound: 1, failed: 0 } });
  check("echo/delivery stored nothing", await markerCounts(), beforeEcho);

  section("6. flag OFF ingestion ignored (200, no store), ON ingests as new");
  const midOff = `${RUN}-mid-off`;
  const offBody = messengerBody(midOff, "flag off থাকা অবস্থায় পাঠানো বার্তা");
  const offRes = await handleMetaWebhookPost(offBody, sign(offBody), deps(false));
  check("flag OFF status", offRes.status, 200);
  check("flag OFF ignored marker", offRes.json?.ignored, "feature_off");
  check(
    "flag OFF stored no row",
    await prisma.inboxMessage.count({ where: { externalMessageId: midOff } }),
    0,
  );
  const onRes = await handleMetaWebhookPost(offBody, sign(offBody), deps(true));
  check("same payload after flag ON ingests as new", onRes.json, {
    received: 1,
    ingested: 1,
    duplicates: 0,
  });

  section("7. staff reply success (mocked Graph fetch, real persist)");
  const conversation: Conversation = {
    id: convRow!.id,
    channel: "MESSENGER",
    externalThreadId: PSID,
    customerDisplayName: "Messenger customer",
    customerPhone: null,
    status: "OPEN",
    assignedAgentId: null,
    unreadCount: 0,
    lastMessageAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };
  const fetchCalls: { url: string; body: string }[] = [];
  const okFetch = (async (url: unknown, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), body: String(init?.body ?? "") });
    return new Response(JSON.stringify({ recipient_id: PSID, message_id: `${RUN}-mid-out-1` }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const sent = await sendStaffReply(conversation, "দাম ৫০০ টাকা, ডেলিভারি চার্জ আলাদা।", {
    reader,
    isInboxEnabled: () => true,
    fetchImpl: okFetch,
  });
  check("reply outcome sent", sent.status, "sent");
  const outRow = await prisma.inboxMessage.findUnique({
    where: {
      channel_externalMessageId: { channel: "MESSENGER", externalMessageId: `${RUN}-mid-out-1` },
    },
  });
  check("outbound row direction", outRow?.direction, "OUTBOUND");
  check("outbound row body", outRow?.body, "দাম ৫০০ টাকা, ডেলিভারি চার্জ আলাদা।");
  check("graph payload messaging_type", JSON.parse(fetchCalls[0]!.body).messaging_type, "RESPONSE");

  section("8. provider rejection honesty (no fake sent)");
  const waConversation: Conversation = {
    ...conversation,
    id: waConv!.id,
    channel: "WHATSAPP",
    externalThreadId: WA_ID,
  };
  const outboundBefore = await prisma.inboxMessage.count({
    where: { conversationId: waConv!.id, direction: "OUTBOUND" },
  });
  const rejectFetch = (async () =>
    new Response(
      JSON.stringify({ error: { message: "Re-engagement message", code: 131047 } }),
      { status: 400, headers: { "content-type": "application/json" } },
    )) as typeof fetch;
  let rejectCode = "";
  try {
    await sendStaffReply(waConversation, "আপনার অর্ডার কনফার্ম হয়েছে", {
      reader,
      isInboxEnabled: () => true,
      fetchImpl: rejectFetch,
    });
  } catch (err) {
    rejectCode = err instanceof MetaSendError ? err.code : `unexpected:${String(err)}`;
  }
  check("131047 surfaces as MetaSendError code", rejectCode, "META_131047");
  check(
    "rejected send persisted nothing",
    await prisma.inboxMessage.count({
      where: { conversationId: waConv!.id, direction: "OUTBOUND" },
    }),
    outboundBefore,
  );

  section("9. unconfigured channel reply is honest queued");
  let fetchCalled = false;
  const queued = await sendStaffReply(conversation, "হ্যালো", {
    reader: unconfiguredReader,
    isInboxEnabled: () => true,
    fetchImpl: (async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
  });
  check("unconfigured outcome", queued.status, "queued");
  check("unconfigured fetch never called", fetchCalled, false);

  section("10. flag OFF reply is FEATURE_LOCKED");
  let lockedCode = "";
  fetchCalled = false;
  try {
    await sendStaffReply(conversation, "হ্যালো", {
      reader,
      isInboxEnabled: () => false,
      fetchImpl: (async () => {
        fetchCalled = true;
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });
  } catch (err) {
    lockedCode = err instanceof MetaSendError ? err.code : `unexpected:${String(err)}`;
  }
  check("flag OFF send code", lockedCode, "FEATURE_LOCKED");
  check("flag OFF fetch never called", fetchCalled, false);

  section("11. legacy endpoint retired 410");
  const legacy = await import("../app/api/v1/public/inbox/webhook/route");
  const legacyGet = await (legacy.GET as (req: Request) => Promise<Response>)(
    new Request(
      "https://shop.example.com/api/v1/public/inbox/webhook?hub.mode=subscribe" +
        "&hub.verify_token=advance_fcommerce_verify_token&hub.challenge=pilot-challenge",
    ),
  );
  check("legacy GET status", legacyGet.status, 410);
  check("legacy GET echoes no challenge", (await legacyGet.text()).includes("pilot-challenge"), false);
  const legacyPost = await (legacy.POST as (req: Request) => Promise<Response>)(
    new Request("https://shop.example.com/api/v1/public/inbox/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(body1) },
      body: body1,
    }),
  );
  check("legacy POST status", legacyPost.status, 410);

  section("12. diagnosis exposes no secret values");
  const diagnosis = await diagnoseMetaChannels(reader);
  check("all channels live with full test config", diagnosis.channelsLive, true);
  check("diagnosis JSON has no app secret", JSON.stringify(diagnosis).includes(APP_SECRET), false);
  check(
    "diagnosis JSON has no tokens",
    JSON.stringify(diagnosis).includes("inbox-pilot-page-token"),
    false,
  );
}

main()
  .catch((err) => {
    failures += 1;
    console.error("PILOT ERROR:", err);
  })
  .finally(async () => {
    await cleanup().catch((err) => {
      failures += 1;
      console.error("CLEANUP ERROR:", err);
    });
    const leftovers = await markerCounts().catch(() => ({ conversations: -1, messages: -1 }));
    check("cleanup left no marker rows", leftovers, { conversations: 0, messages: 0 });
    console.log(`\nINBOX PILOT: ${checks - failures}/${checks} assertions passed`);
    await prisma.$disconnect().catch(() => {});
    process.exit(failures === 0 ? 0 : 1);
  });
