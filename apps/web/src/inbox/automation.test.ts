/**
 * Inbox automation tests (W5, 2026-12-11): auto-reply rule evaluation
 * (welcome/away/keyword/cooldown/working-hours boundaries in
 * Asia/Dhaka), delivery-charge placeholder resolution from Settings
 * rates (never hardcoded), bn keyword matching, maybeAutoReply
 * honesty (failure persists nothing), and bot catalog name matching.
 *
 * Pure/injected throughout — no DB, no network.
 * Run: npx tsx --test src/inbox/automation.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_QUICK_REPLIES,
  dhakaHour,
  evaluateAutoReply,
  formatTakaForChat,
  isWithinWorkingHours,
  keywordMatches,
  maybeAutoReply,
  normalizeForKeywordMatch,
  resolveQuickReplyPlaceholders,
  type AutoReplyDeps,
  type AutoReplyRuleRow,
  type EvaluateAutoReplyInput,
} from "./automation";
import {
  BOT_NAME_MATCH_MAX_CONFIDENCE,
  extractBotItems,
  matchBotCatalogItems,
} from "./bot";
import type { Conversation, InboxMessage } from "./types";

function rule(partial: Partial<AutoReplyRuleRow>): AutoReplyRuleRow {
  return {
    id: partial.id ?? "rule-1",
    kind: partial.kind ?? "KEYWORD",
    keywords: partial.keywords ?? [],
    replyBn: partial.replyBn ?? "বাংলা উত্তর",
    replyEn: partial.replyEn ?? "English reply",
    channels: partial.channels ?? [],
    startHour: partial.startHour ?? null,
    endHour: partial.endHour ?? null,
    cooldownHours: partial.cooldownHours ?? 24,
    isActive: partial.isActive ?? true,
    createdAt: "2026-12-11T00:00:00.000Z",
    updatedAt: "2026-12-11T00:00:00.000Z",
  };
}

function evaluate(partial: Partial<EvaluateAutoReplyInput>) {
  return evaluateAutoReply({
    rules: [],
    channel: "MESSENGER",
    text: "hello",
    isFirstMessage: false,
    nowDhakaHour: 12,
    now: new Date("2026-12-11T06:00:00.000Z"), // 12:00 Dhaka
    lastAutoReplyAt: null,
    workingStartHour: 9,
    workingEndHour: 21,
    ...partial,
  });
}

/* ---------------- working hours / Dhaka time ---------------- */

test("dhakaHour converts UTC instants to Asia/Dhaka (UTC+6)", () => {
  assert.equal(dhakaHour(new Date("2026-12-11T03:00:00.000Z")), 9);
  assert.equal(dhakaHour(new Date("2026-12-11T15:00:00.000Z")), 21);
  assert.equal(dhakaHour(new Date("2026-12-11T18:30:00.000Z")), 0);
});

test("working-hours boundaries: start inclusive, end exclusive", () => {
  assert.equal(isWithinWorkingHours(8, 9, 21), false);
  assert.equal(isWithinWorkingHours(9, 9, 21), true);
  assert.equal(isWithinWorkingHours(20, 9, 21), true);
  assert.equal(isWithinWorkingHours(21, 9, 21), false);
  assert.equal(isWithinWorkingHours(0, 9, 21), false);
});

test("working hours wrap past midnight; start==end is 24h open", () => {
  assert.equal(isWithinWorkingHours(22, 21, 2), true);
  assert.equal(isWithinWorkingHours(1, 21, 2), true);
  assert.equal(isWithinWorkingHours(2, 21, 2), false);
  assert.equal(isWithinWorkingHours(12, 21, 2), false);
  assert.equal(isWithinWorkingHours(3, 9, 9), true);
});

/* ---------------- rule evaluation ---------------- */

test("WELCOME fires on first message inside working hours only", () => {
  const rules = [rule({ id: "w", kind: "WELCOME" })];
  assert.equal(evaluate({ rules, isFirstMessage: true })?.ruleId, "w");
  assert.equal(evaluate({ rules, isFirstMessage: false }), null);
});

test("AWAY fires outside working hours and beats WELCOME + KEYWORD", () => {
  const rules = [
    rule({ id: "w", kind: "WELCOME" }),
    rule({ id: "a", kind: "AWAY" }),
    rule({ id: "k", kind: "KEYWORD", keywords: ["দাম"] }),
  ];
  const night = evaluate({
    rules,
    isFirstMessage: true,
    text: "দাম কত?",
    nowDhakaHour: 23,
  });
  assert.equal(night?.ruleId, "a");
  // Exactly at closing hour = away; exactly at opening = not away.
  assert.equal(evaluate({ rules, nowDhakaHour: 21 })?.ruleId, "a");
  assert.equal(evaluate({ rules, nowDhakaHour: 9, text: "দাম কত?" })?.ruleId, "k");
});

test("KEYWORD beats WELCOME for a specific first question", () => {
  const rules = [
    rule({ id: "w", kind: "WELCOME" }),
    rule({ id: "k", kind: "KEYWORD", keywords: ["price"] }),
  ];
  const match = evaluate({ rules, isFirstMessage: true, text: "Price please" });
  assert.equal(match?.ruleId, "k");
  assert.equal(match?.matchedKeyword, "price");
});

test("bn keyword matches with attached suffix; en keyword needs token boundary", () => {
  const rules = [
    rule({ id: "k", kind: "KEYWORD", keywords: ["দাম", "dam"] }),
  ];
  assert.equal(evaluate({ rules, text: "এটার দামটা কত?" })?.ruleId, "k");
  assert.equal(evaluate({ rules, text: "dam koto vai?" })?.ruleId, "k");
  assert.equal(evaluate({ rules, text: "this is damaged" }), null);
  assert.equal(keywordMatches(normalizeForKeywordMatch("DAM KOTO"), "dam"), true);
});

test("cooldown suppresses a rule until cooldownHours have passed", () => {
  const rules = [rule({ id: "k", kind: "KEYWORD", keywords: ["দাম"], cooldownHours: 6 })];
  const now = new Date("2026-12-11T06:00:00.000Z");
  const recent = new Date(now.getTime() - 5 * 3_600_000);
  const old = new Date(now.getTime() - 7 * 3_600_000);
  assert.equal(
    evaluate({ rules, text: "দাম", now, lastAutoReplyAt: recent }),
    null,
  );
  assert.equal(
    evaluate({ rules, text: "দাম", now, lastAutoReplyAt: old })?.ruleId,
    "k",
  );
  // cooldownHours 0 = always fire.
  const noCooldown = [rule({ id: "k", kind: "KEYWORD", keywords: ["দাম"], cooldownHours: 0 })];
  assert.equal(
    evaluate({ rules: noCooldown, text: "দাম", now, lastAutoReplyAt: now })?.ruleId,
    "k",
  );
});

test("inactive and channel-filtered rules never fire", () => {
  const rules = [
    rule({ id: "off", kind: "WELCOME", isActive: false }),
    rule({ id: "wa", kind: "WELCOME", channels: ["WHATSAPP"] }),
  ];
  assert.equal(evaluate({ rules, isFirstMessage: true }), null);
  assert.equal(
    evaluate({ rules, isFirstMessage: true, channel: "WHATSAPP" })?.ruleId,
    "wa",
  );
});

test("rule hour window bounds KEYWORD; AWAY window overrides settings", () => {
  const keyword = [
    rule({ id: "k", kind: "KEYWORD", keywords: ["দাম"], startHour: 9, endHour: 17 }),
  ];
  assert.equal(evaluate({ rules: keyword, text: "দাম", nowDhakaHour: 16 })?.ruleId, "k");
  assert.equal(evaluate({ rules: keyword, text: "দাম", nowDhakaHour: 18 }), null);

  const away = [rule({ id: "a", kind: "AWAY", startHour: 10, endHour: 20 })];
  // 9am is inside settings hours (9-21) but outside this rule's 10-20.
  assert.equal(evaluate({ rules: away, nowDhakaHour: 9 })?.ruleId, "a");
  assert.equal(evaluate({ rules: away, nowDhakaHour: 10 }), null);
});

test("locale picks replyText; placeholders resolve from given rates", () => {
  const rules = [
    rule({
      id: "k",
      kind: "KEYWORD",
      keywords: ["delivery"],
      replyBn: "চার্জ {{insideDhaka}} / {{outsideDhaka}}",
      replyEn: "Charge {{insideDhaka}} / {{outsideDhaka}}",
    }),
  ];
  const rates = { insideDhakaPoisha: 8000, outsideDhakaPoisha: 15000 };
  const bn = evaluate({ rules, text: "delivery?", deliveryRates: rates });
  assert.equal(bn?.replyText, "চার্জ ৳80 / ৳150");
  const en = evaluate({ rules, text: "delivery?", deliveryRates: rates, locale: "en" });
  assert.equal(en?.replyText, "Charge ৳80 / ৳150");
});

/* ---------------- placeholders / quick-reply seeds ---------------- */

test("placeholder resolution uses the passed rates, never a hardcoded 60/120", () => {
  const body = "ঢাকার ভেতরে {{insideDhaka}}, বাইরে {{ outsideDhaka }}";
  assert.equal(
    resolveQuickReplyPlaceholders(body, {
      insideDhakaPoisha: 7000,
      outsideDhakaPoisha: 13000,
    }),
    "ঢাকার ভেতরে ৳70, বাইরে ৳130",
  );
  assert.equal(formatTakaForChat(6050), "৳60.50");
  assert.equal(formatTakaForChat(0), "৳0");
  // Unknown placeholders stay visible instead of being eaten.
  assert.equal(
    resolveQuickReplyPlaceholders("{{shopName}}", {
      insideDhakaPoisha: 6000,
      outsideDhakaPoisha: 12000,
    }),
    "{{shopName}}",
  );
});

test("seeded delivery quick reply carries placeholders, not literal charges", () => {
  const delivery = DEFAULT_QUICK_REPLIES.find((q) => q.titleEn === "Delivery charge");
  assert.ok(delivery);
  assert.match(delivery.bodyBn, /\{\{insideDhaka\}\}/);
  assert.match(delivery.bodyBn, /\{\{outsideDhaka\}\}/);
  assert.doesNotMatch(delivery.bodyBn, /৬০|১২০|60|120/);
  assert.equal(DEFAULT_QUICK_REPLIES.length, 4);
});

/* ---------------- maybeAutoReply hook ---------------- */

const conversation: Conversation = {
  id: "conv-1",
  channel: "MESSENGER",
  externalThreadId: "psid-1",
  customerDisplayName: "Test",
  customerPhone: null,
  status: "OPEN",
  assignedAgentId: null,
  unreadCount: 1,
  lastMessageAt: "2026-12-11T06:00:00.000Z",
  createdAt: "2026-12-11T06:00:00.000Z",
};

function hookDeps(partial: Partial<AutoReplyDeps>): AutoReplyDeps {
  return {
    isModuleEnabled: () => true,
    getSetting: async (key) =>
      key === "f_commerce.auto_reply_enabled"
        ? "true"
        : key === "f_commerce.working_start_hour"
          ? "9"
          : "21",
    loadRules: async () => [rule({ id: "w", kind: "WELCOME" })],
    lastAutoReplyAt: async () => null,
    loadDeliveryRates: async () => ({
      insideDhakaPoisha: 6000,
      outsideDhakaPoisha: 12000,
    }),
    log: () => {},
    ...partial,
  };
}

test("maybeAutoReply: master setting OFF (default) sends nothing", async () => {
  let sends = 0;
  const outcome = await maybeAutoReply(
    { conversation, inboundText: "hi", isFirstMessage: true },
    hookDeps({
      getSetting: async () => "false",
      sendText: async () => {
        sends += 1;
        return { platformMessageId: "m1" };
      },
    }),
  );
  assert.deepEqual(outcome, { status: "disabled", reason: "AUTO_REPLY_DISABLED" });
  assert.equal(sends, 0);
});

test("maybeAutoReply: flag OFF sends nothing", async () => {
  const outcome = await maybeAutoReply(
    { conversation, inboundText: "hi", isFirstMessage: true },
    hookDeps({ isModuleEnabled: () => false }),
  );
  assert.deepEqual(outcome, { status: "disabled", reason: "FEATURE_LOCKED" });
});

test("maybeAutoReply: send success persists AUTO_REPLY after provider accept", async () => {
  const order: string[] = [];
  const outcome = await maybeAutoReply(
    {
      conversation,
      inboundText: "hi",
      isFirstMessage: true,
      now: new Date("2026-12-11T06:00:00.000Z"),
    },
    hookDeps({
      sendText: async () => {
        order.push("send");
        return { platformMessageId: "mid-1" };
      },
      persistAutoReply: async (input) => {
        order.push("persist");
        assert.equal(input.platformMessageId, "mid-1");
        assert.equal(input.match.ruleId, "w");
        return { messageId: "row-1" };
      },
    }),
  );
  assert.deepEqual(order, ["send", "persist"]);
  assert.equal(outcome.status, "sent");
});

test("maybeAutoReply: provider failure persists NOTHING (honest failure)", async () => {
  let persists = 0;
  const logs: string[] = [];
  const outcome = await maybeAutoReply(
    {
      conversation,
      inboundText: "hi",
      isFirstMessage: true,
      now: new Date("2026-12-11T06:00:00.000Z"),
    },
    hookDeps({
      sendText: async () => {
        throw new Error("Meta rejected the message: outside 24h window");
      },
      persistAutoReply: async () => {
        persists += 1;
        return { messageId: "row-x" };
      },
      log: (m) => logs.push(m),
    }),
  );
  assert.equal(outcome.status, "failed");
  assert.equal(persists, 0);
  assert.equal(logs.length, 1);
});

test("maybeAutoReply: no matching rule = no_match, nothing sent", async () => {
  const outcome = await maybeAutoReply(
    {
      conversation,
      inboundText: "second message",
      isFirstMessage: false,
      now: new Date("2026-12-11T06:00:00.000Z"),
    },
    hookDeps({
      sendText: async () => {
        throw new Error("must not be called");
      },
    }),
  );
  assert.deepEqual(outcome, { status: "no_match" });
});

/* ---------------- bot catalog name matching ---------------- */

test("name match: bn product name in chat, catalog price, low confidence", () => {
  const items = matchBotCatalogItems("ভাই চামড়ার ঘড়িটা নিতে চাই, দাম কত?", [
    {
      variantId: "v-watch",
      titleBn: "চামড়ার ঘড়ি",
      titleEn: "Leather Watch",
      unitPricePoisha: 145000,
    },
    {
      variantId: "v-shoe",
      titleBn: "রানিং জুতা",
      titleEn: "Running Shoe",
      unitPricePoisha: 220000,
    },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.variantId, "v-watch");
  assert.equal(items[0]?.source, "name_match");
  assert.equal(items[0]?.unitPricePoisha, 145000);
  assert.ok((items[0]?.confidence ?? 1) <= BOT_NAME_MATCH_MAX_CONFIDENCE);
  assert.ok((items[0]?.confidence ?? 0) < 0.8);
});

test("name match: english + typo tolerance, generic token alone is not enough", () => {
  const typo = matchBotCatalogItems("I want the leather wacth", [
    {
      variantId: "v1",
      titleBn: "চামড়ার ঘড়ি",
      titleEn: "Leather Watch",
      unitPricePoisha: 100,
    },
  ]);
  assert.equal(typo.length, 1);

  // "watch" alone against a 4-token title = score 0.25 < 0.5.
  const generic = matchBotCatalogItems("watch ache?", [
    {
      variantId: "v2",
      titleBn: "প্রিমিয়াম চামড়ার হাত ঘড়ি",
      titleEn: "Premium Leather Hand Watch",
      unitPricePoisha: 100,
    },
  ]);
  assert.equal(generic.length, 0);
});

test("card extraction unchanged: productRefId + PRODUCT_CARD, confidence 1", () => {
  const messages: InboxMessage[] = [
    {
      id: "m1",
      conversationId: "conv-1",
      direction: "INBOUND",
      kind: "TEXT",
      text: "২টা নিব",
      sentAt: "2026-12-11T06:00:00.000Z",
    },
    {
      id: "m2",
      conversationId: "conv-1",
      direction: "OUTBOUND",
      kind: "PRODUCT_CARD",
      refId: "v-card",
      sentAt: "2026-12-11T06:01:00.000Z",
    },
  ];
  const items = extractBotItems(
    { ...conversation, productRefId: "v-ref" },
    messages,
  );
  assert.deepEqual(
    items.map((i) => [i.variantId, i.quantity, i.source, i.confidence]),
    [
      ["v-ref", 2, "card", 1],
      ["v-card", 2, "card", 1],
    ],
  );
});
