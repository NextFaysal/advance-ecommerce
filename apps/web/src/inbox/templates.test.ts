/**
 * W4 template/follow-up pure-logic tests (2026-12-11).
 *
 * Covers the honesty-critical pure pieces of src/inbox/templates.ts:
 * the 24h window calculation, {{n}} variable validation/rendering,
 * the Graph payload builders, Meta status mapping + sync-response
 * parsing, and the template SEND contract with mocked fetch/lookup/
 * persist (persist only after provider success with a message id;
 * non-APPROVED and non-WhatsApp refused before any fetch).
 * No DB, no network.
 * Run: npx tsx --test src/inbox/templates.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WaTemplateError,
  buildTemplateCreatePayload,
  buildTemplateSendPayload,
  countTemplateVariables,
  isWithin24h,
  mapMetaTemplateStatus,
  parseGraphTemplateList,
  renderTemplateBody,
  sendWaTemplateMessage,
  validateTemplateBody,
  validateTemplateVariables,
  windowExpiresAt,
  type WaTemplateView,
} from "./templates";
import type { MetaSettingsReader } from "./meta-channels";

const NOW = new Date("2026-12-11T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

/* ---------------- 24h window ---------------- */

test("window: inbound 1h ago is inside, 25h ago is outside", () => {
  assert.equal(isWithin24h(new Date(NOW.getTime() - HOUR), NOW), true);
  assert.equal(isWithin24h(new Date(NOW.getTime() - 25 * HOUR), NOW), false);
});

test("window: exactly 24h ago is closed; 23:59 is open", () => {
  assert.equal(isWithin24h(new Date(NOW.getTime() - 24 * HOUR), NOW), false);
  assert.equal(isWithin24h(new Date(NOW.getTime() - 24 * HOUR + 60_000), NOW), true);
});

test("window: no inbound ever / invalid date = closed", () => {
  assert.equal(isWithin24h(null, NOW), false);
  assert.equal(isWithin24h(undefined, NOW), false);
  assert.equal(isWithin24h("not-a-date", NOW), false);
});

test("window: ISO string input and expiry computation", () => {
  const at = new Date(NOW.getTime() - 2 * HOUR).toISOString();
  assert.equal(isWithin24h(at, NOW), true);
  assert.equal(windowExpiresAt(at), new Date(NOW.getTime() + 22 * HOUR).toISOString());
  assert.equal(windowExpiresAt(null), null);
});

test("window: slight future timestamp (clock skew) counts as inside", () => {
  assert.equal(isWithin24h(new Date(NOW.getTime() + 5 * 60_000), NOW), true);
});

/* ---------------- variables ---------------- */

test("countTemplateVariables: max index, repeats counted once", () => {
  assert.equal(countTemplateVariables("কোনো ভ্যারিয়েবল নেই"), 0);
  assert.equal(countTemplateVariables("হ্যালো {{1}}, অর্ডার {{2}}"), 2);
  assert.equal(countTemplateVariables("{{1}} আবার {{1}}"), 1);
});

test("validateTemplateBody: sequential variables pass", () => {
  assert.deepEqual(validateTemplateBody("হ্যালো {{1}}, আপনার অর্ডার {{2}} তৈরি।"), {
    ok: true,
    variableCount: 2,
  });
  assert.deepEqual(validateTemplateBody("স্থির বার্তা"), { ok: true, variableCount: 0 });
});

test("validateTemplateBody: gap, leading/trailing variable, empty fail", () => {
  assert.equal(validateTemplateBody("হ্যালো {{1}}, অর্ডার {{3}} তৈরি।").ok, false);
  assert.equal(validateTemplateBody("{{1}}, আপনার অর্ডার তৈরি।").ok, false);
  assert.equal(validateTemplateBody("আপনার অর্ডার {{1}}").ok, false);
  assert.equal(validateTemplateBody("   ").ok, false);
});

test("renderTemplateBody substitutes in order, leaves unknown intact", () => {
  assert.equal(
    renderTemplateBody("হ্যালো {{1}}, অর্ডার {{2}} — {{1}} ধন্যবাদ", ["রাহিম", "#123"]),
    "হ্যালো রাহিম, অর্ডার #123 — রাহিম ধন্যবাদ",
  );
  assert.equal(renderTemplateBody("হ্যালো {{2}} শেষ", ["এক"]), "হ্যালো {{2}} শেষ");
});

test("validateTemplateVariables: exact count, non-empty, no newlines", () => {
  assert.equal(validateTemplateVariables(2, ["a", "b"]).ok, true);
  assert.equal(validateTemplateVariables(0, []).ok, true);
  assert.equal(validateTemplateVariables(2, ["a"]).ok, false);
  assert.equal(validateTemplateVariables(1, ["a", "b"]).ok, false);
  assert.equal(validateTemplateVariables(1, ["  "]).ok, false);
  assert.equal(validateTemplateVariables(1, ["a\nb"]).ok, false);
});

/* ---------------- payload builders ---------------- */

test("buildTemplateSendPayload: template type, digits-only to, body params", () => {
  const payload = buildTemplateSendPayload({
    to: "+8801712345678",
    templateName: "cod_confirm",
    language: "bn",
    variables: ["রাহিম", "৳৫০০"],
  }) as {
    messaging_product: string;
    to: string;
    type: string;
    template: {
      name: string;
      language: { code: string };
      components: { type: string; parameters: { type: string; text: string }[] }[];
    };
  };
  assert.equal(payload.messaging_product, "whatsapp");
  assert.equal(payload.to, "8801712345678");
  assert.equal(payload.type, "template");
  assert.equal(payload.template.name, "cod_confirm");
  assert.equal(payload.template.language.code, "bn");
  assert.deepEqual(payload.template.components, [
    {
      type: "body",
      parameters: [
        { type: "text", text: "রাহিম" },
        { type: "text", text: "৳৫০০" },
      ],
    },
  ]);
});

test("buildTemplateSendPayload: no variables = no components key", () => {
  const payload = buildTemplateSendPayload({
    to: "8801712345678",
    templateName: "hello",
    language: "en",
    variables: [],
  }) as { template: Record<string, unknown> };
  assert.equal("components" in payload.template, false);
});

test("buildTemplateCreatePayload: BODY component with examples per variable", () => {
  const payload = buildTemplateCreatePayload({
    name: "cod_confirm",
    language: "bn",
    category: "UTILITY",
    bodyText: "হ্যালো {{1}}, অর্ডার {{2}} তৈরি।",
    variableCount: 2,
  }) as {
    name: string;
    category: string;
    components: { type: string; text: string; example?: { body_text: string[][] } }[];
  };
  assert.equal(payload.name, "cod_confirm");
  assert.equal(payload.category, "UTILITY");
  assert.equal(payload.components[0]!.type, "BODY");
  assert.deepEqual(payload.components[0]!.example?.body_text, [["example1", "example2"]]);

  const noVars = buildTemplateCreatePayload({
    name: "hello",
    language: "bn",
    category: "MARKETING",
    bodyText: "স্থির বার্তা",
    variableCount: 0,
  }) as { components: Record<string, unknown>[] };
  assert.equal("example" in noVars.components[0]!, false);
});

/* ---------------- status mapping + sync parsing ---------------- */

test("mapMetaTemplateStatus: only Meta APPROVED becomes APPROVED", () => {
  assert.equal(mapMetaTemplateStatus("APPROVED"), "APPROVED");
  assert.equal(mapMetaTemplateStatus("PENDING"), "PENDING");
  assert.equal(mapMetaTemplateStatus("IN_APPEAL"), "PENDING");
  assert.equal(mapMetaTemplateStatus("REJECTED"), "REJECTED");
  assert.equal(mapMetaTemplateStatus("PAUSED"), "PAUSED");
  assert.equal(mapMetaTemplateStatus(undefined), "PENDING");
});

test("parseGraphTemplateList: extracts BODY text, counts vars, skips junk", () => {
  const { rows, skipped } = parseGraphTemplateList({
    data: [
      {
        id: "123",
        name: "cod_confirm",
        language: "bn",
        status: "APPROVED",
        category: "UTILITY",
        components: [
          { type: "HEADER", text: "অর্ডার" },
          { type: "BODY", text: "হ্যালো {{1}}, অর্ডার {{2}} তৈরি।" },
        ],
      },
      { name: "broken", language: "bn", status: "APPROVED", components: [] },
      "junk",
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(skipped, 2);
  assert.deepEqual(rows[0], {
    name: "cod_confirm",
    language: "bn",
    category: "UTILITY",
    bodyText: "হ্যালো {{1}}, অর্ডার {{2}} তৈরি।",
    variableCount: 2,
    status: "APPROVED",
    metaId: "123",
  });
  assert.deepEqual(parseGraphTemplateList(null), { rows: [], skipped: 0 });
});

/* ---------------- send contract (mocked) ---------------- */

const WA_TOKEN = "test-wa-token-not-real";

function reader(values: Record<string, string>): MetaSettingsReader {
  return { getSetting: async (key) => values[key] ?? null };
}

const configuredReader = reader({
  "meta.app_secret": "test-app-secret-not-real",
  "meta.webhook_verify_token": "test-verify-token-not-real",
  "meta.whatsapp_phone_number_id": "wa-phone-123",
  "meta.whatsapp_access_token": WA_TOKEN,
});

function templateView(status: string): WaTemplateView {
  return {
    id: "tpl-1",
    name: "cod_confirm",
    language: "bn",
    category: "UTILITY",
    bodyText: "হ্যালো {{1}}, অর্ডার {{2}} তৈরি।",
    variableCount: 2,
    status,
    metaId: "123",
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
}

const waConversation = {
  id: "conv-1",
  channel: "WHATSAPP",
  externalThreadId: "8801712345678",
  lastInboundAt: new Date(NOW.getTime() - 30 * HOUR), // outside window
};

test("send: APPROVED template outside window sends + persists SENT", async () => {
  let fetchUrl = "";
  let persisted: unknown = null;
  const outcome = await sendWaTemplateMessage(
    { conversation: waConversation, templateName: "cod_confirm", variables: ["রাহিম", "#9"] },
    {
      reader: configuredReader,
      now: NOW,
      findTemplate: async () => templateView("APPROVED"),
      fetchImpl: async (url) => {
        fetchUrl = String(url);
        return new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 });
      },
      persist: async (input) => {
        persisted = input;
        return {
          id: "msg-1",
          conversationId: input.conversationId,
          direction: "OUTBOUND",
          kind: "TEMPLATE",
          text: input.text,
          externalMessageId: input.externalMessageId,
          deliveryStatus: "SENT",
          metaJson: input.metaJson,
          sentAt: NOW.toISOString(),
        };
      },
    },
  );
  assert.match(fetchUrl, /\/wa-phone-123\/messages$/);
  assert.equal(outcome.platformMessageId, "wamid.1");
  assert.equal(outcome.within24h, false);
  assert.equal(outcome.message.text, "হ্যালো রাহিম, অর্ডার #9 তৈরি।");
  assert.deepEqual((persisted as { metaJson: unknown }).metaJson, {
    templateName: "cod_confirm",
    language: "bn",
    variables: ["রাহিম", "#9"],
  });
});

test("send: non-APPROVED template refused before any fetch", async () => {
  let fetched = false;
  await assert.rejects(
    sendWaTemplateMessage(
      { conversation: waConversation, templateName: "cod_confirm", variables: ["a", "b"] },
      {
        reader: configuredReader,
        findTemplate: async () => templateView("PENDING"),
        fetchImpl: async () => {
          fetched = true;
          return new Response("{}", { status: 200 });
        },
      },
    ),
    (err: unknown) => err instanceof WaTemplateError && err.code === "TEMPLATE_NOT_APPROVED",
  );
  assert.equal(fetched, false);
});

test("send: Messenger conversation refused (templates are WhatsApp-only)", async () => {
  await assert.rejects(
    sendWaTemplateMessage(
      {
        conversation: { ...waConversation, channel: "MESSENGER" },
        templateName: "cod_confirm",
        variables: ["a", "b"],
      },
      { reader: configuredReader, findTemplate: async () => templateView("APPROVED") },
    ),
    (err: unknown) => err instanceof WaTemplateError && err.code === "NOT_WHATSAPP",
  );
});

test("send: provider rejection persists nothing", async () => {
  let persisted = false;
  await assert.rejects(
    sendWaTemplateMessage(
      { conversation: waConversation, templateName: "cod_confirm", variables: ["a", "b"] },
      {
        reader: configuredReader,
        findTemplate: async () => templateView("APPROVED"),
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ error: { message: "Template not found", code: 132001 } }),
            { status: 400 },
          ),
        persist: async () => {
          persisted = true;
          throw new Error("must not persist");
        },
      },
    ),
    (err: unknown) => err instanceof WaTemplateError && err.code === "META_132001",
  );
  assert.equal(persisted, false);
});

test("send: unconfigured channel = honest NOT_CONFIGURED with key names", async () => {
  await assert.rejects(
    sendWaTemplateMessage(
      { conversation: waConversation, templateName: "cod_confirm", variables: ["a", "b"] },
      {
        reader: reader({}),
        findTemplate: async () => templateView("APPROVED"),
        fetchImpl: async () => new Response("{}", { status: 200 }),
      },
    ),
    (err: unknown) =>
      err instanceof WaTemplateError &&
      err.code === "NOT_CONFIGURED" &&
      (err.missingFields?.includes("meta.whatsapp_access_token") ?? false) &&
      !err.message.includes(WA_TOKEN),
  );
});
