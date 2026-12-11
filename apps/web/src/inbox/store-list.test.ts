/**
 * W7 store/list pure-helper tests (2026-12-11 inbox programme):
 * tag normalization/patching, list-param parsing/clamping, cursor
 * codec, and the search/filter where-builder semantics loadInbox
 * feeds to Prisma. Pure — no DB, no network (helpers live in
 * types.ts precisely so this file never imports Prisma).
 *
 * Run: npx tsx --test src/inbox/store-list.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyTagPatch,
  buildInboxCursorWhere,
  buildInboxListWhere,
  decodeInboxCursor,
  distinctNormalizedTags,
  encodeInboxCursor,
  normalizeTags,
  parseInboxListParams,
  tagPatchResultCount,
  DEFAULT_INBOX_LIST_PARAMS,
  INBOX_CHANNELS,
  MESSAGE_KINDS,
  type InboxListParams,
} from "./types";

function params(overrides: Partial<InboxListParams> = {}): InboxListParams {
  return { ...DEFAULT_INBOX_LIST_PARAMS, ...overrides };
}

function getter(record: Record<string, string>) {
  return (key: string) => record[key] ?? null;
}

/* ------------------------------ types ------------------------------ */

test("W7 types: FACEBOOK_COMMENT channel + W3-W5 kinds are first-class", () => {
  assert.ok(INBOX_CHANNELS.includes("FACEBOOK_COMMENT"));
  for (const kind of ["COMMENT", "TEMPLATE", "PAYMENT_LINK", "AUTO_REPLY", "IMAGE"] as const) {
    assert.ok(MESSAGE_KINDS.includes(kind), kind);
  }
});

/* ------------------------------- tags ------------------------------ */

test("normalizeTags trims, lowercases, dedupes, drops empties/over-length", () => {
  assert.deepEqual(
    normalizeTags([" VIP ", "vip", "", "  ", "COD", "x".repeat(41), 42, null]),
    ["vip", "cod"],
  );
});

test("normalizeTags caps at 20; distinctNormalizedTags does not", () => {
  const many = Array.from({ length: 25 }, (_, i) => `tag-${i}`);
  assert.equal(normalizeTags(many).length, 20);
  assert.equal(distinctNormalizedTags(many).length, 25);
});

test("applyTagPatch: replace wins; add/remove patches the current list", () => {
  assert.deepEqual(applyTagPatch(["old"], { tags: [" New "] }), ["new"]);
  assert.deepEqual(
    applyTagPatch(["vip", "cod"], { add: ["Repeat", "vip"], remove: ["COD"] }),
    ["vip", "repeat"],
  );
  assert.deepEqual(applyTagPatch(["vip"], { remove: ["vip"] }), []);
  assert.deepEqual(applyTagPatch([], { tags: [] }), []);
});

test("tagPatchResultCount exposes over-cap results for the 400 path", () => {
  const current = Array.from({ length: 20 }, (_, i) => `t${i}`);
  assert.equal(tagPatchResultCount(current, { add: ["one-more"] }), 21);
  assert.equal(tagPatchResultCount(current, { add: ["t0"] }), 20);
  assert.equal(tagPatchResultCount([], { tags: current.concat("x") }), 21);
});

/* --------------------------- list params --------------------------- */

test("parseInboxListParams defaults: limit 50, offset 0, no filters", () => {
  assert.deepEqual(parseInboxListParams(getter({})), DEFAULT_INBOX_LIST_PARAMS);
});

test("parseInboxListParams clamps limit to 1..100 and offset to >= 0", () => {
  assert.equal(parseInboxListParams(getter({ limit: "500" })).limit, 100);
  assert.equal(parseInboxListParams(getter({ limit: "0" })).limit, 1);
  assert.equal(parseInboxListParams(getter({ limit: "abc" })).limit, 50);
  assert.equal(parseInboxListParams(getter({ limit: "25" })).limit, 25);
  assert.equal(parseInboxListParams(getter({ offset: "-5" })).offset, 0);
  assert.equal(parseInboxListParams(getter({ offset: "40" })).offset, 40);
});

test("parseInboxListParams reads search + filters, normalizes tag", () => {
  const parsed = parseInboxListParams(
    getter({
      q: "  Nusrat ",
      channel: "FACEBOOK_COMMENT",
      status: "OPEN",
      sourceType: "COMMENT",
      tag: " VIP ",
      assignedTo: "unassigned",
      dueFollowUp: "1",
      cursor: "abc",
    }),
  );
  assert.equal(parsed.q, "Nusrat");
  assert.equal(parsed.channel, "FACEBOOK_COMMENT");
  assert.equal(parsed.status, "OPEN");
  assert.equal(parsed.sourceType, "COMMENT");
  assert.equal(parsed.tag, "vip");
  assert.equal(parsed.assignedTo, "unassigned");
  assert.equal(parsed.dueFollowUp, true);
  assert.equal(parsed.cursor, "abc");
  assert.equal(parseInboxListParams(getter({ dueFollowUp: "0" })).dueFollowUp, false);
  assert.equal(parseInboxListParams(getter({ q: "   " })).q, null);
});

/* ------------------------------ cursor ----------------------------- */

test("cursor codec round-trips and rejects garbage", () => {
  const cursor = { lastMessageAt: "2026-12-11T04:00:00.000Z", id: "conv-9" };
  assert.deepEqual(decodeInboxCursor(encodeInboxCursor(cursor)), cursor);
  assert.equal(decodeInboxCursor("not-a-cursor!!"), null);
  assert.equal(decodeInboxCursor(Buffer.from("{}").toString("base64url")), null);
  assert.equal(
    decodeInboxCursor(
      Buffer.from(JSON.stringify({ t: "nope", id: "x" })).toString("base64url"),
    ),
    null,
  );
});

test("cursor where is strict keyset-after in (lastMessageAt desc, id desc)", () => {
  const where = buildInboxCursorWhere({
    lastMessageAt: "2026-12-11T04:00:00.000Z",
    id: "conv-9",
  }) as { OR: Record<string, unknown>[] };
  const at = new Date("2026-12-11T04:00:00.000Z");
  assert.deepEqual(where.OR[0], { lastMessageAt: { lt: at } });
  assert.deepEqual(where.OR[1], { lastMessageAt: at, id: { lt: "conv-9" } });
});

/* --------------------------- where builder -------------------------- */

test("buildInboxListWhere: no params -> empty where (all conversations)", () => {
  assert.deepEqual(buildInboxListWhere(params()), {});
});

test("buildInboxListWhere: channel/status/sourceType/tag/assigned filters", () => {
  const where = buildInboxListWhere(
    params({
      channel: "WHATSAPP",
      status: "PENDING",
      sourceType: "MESSAGE",
      tag: "vip",
      assignedTo: "staff-1",
    }),
  );
  assert.deepEqual(where, {
    channel: "WHATSAPP",
    status: "PENDING",
    sourceType: "MESSAGE",
    tags: { has: "vip" },
    assignedToId: "staff-1",
  });
  assert.deepEqual(buildInboxListWhere(params({ assignedTo: "unassigned" })), {
    assignedToId: null,
  });
});

test("buildInboxListWhere: dueFollowUp bounds followUpAt to now", () => {
  const now = new Date("2026-12-11T04:00:00.000Z");
  assert.deepEqual(buildInboxListWhere(params({ dueFollowUp: true }), now), {
    followUpAt: { not: null, lte: now },
  });
});

test("search q matches name, message body, and exact tag", () => {
  const where = buildInboxListWhere(params({ q: "jamdani" })) as {
    OR: Record<string, unknown>[];
  };
  assert.deepEqual(where.OR[0], {
    customerName: { contains: "jamdani", mode: "insensitive" },
  });
  assert.deepEqual(where.OR[1], {
    messages: { some: { body: { contains: "jamdani", mode: "insensitive" } } },
  });
  assert.ok(where.OR.some((clause) => JSON.stringify(clause) === '{"tags":{"has":"jamdani"}}'));
});

test("search by full BD phone matches the MASKED column, never the raw number", () => {
  const where = buildInboxListWhere(params({ q: "01912345678" })) as {
    OR: Record<string, unknown>[];
  };
  const phoneClause = where.OR.find((clause) => "customerPhoneMasked" in clause) as {
    customerPhoneMasked: { contains: string };
  };
  // maskPhone("+8801912345678") — the stored form.
  assert.equal(phoneClause.customerPhoneMasked.contains, "+8801******78");
  assert.ok(!JSON.stringify(where).includes("01912345678") ||
    JSON.stringify(where.OR[1]).includes("01912345678")); // body search may carry it
});

test("search by phone digit fragment matches masked prefix/suffix digits", () => {
  const where = buildInboxListWhere(params({ q: "88019" })) as {
    OR: Record<string, unknown>[];
  };
  const phoneClause = where.OR.find((clause) => "customerPhoneMasked" in clause) as {
    customerPhoneMasked: { contains: string };
  };
  assert.equal(phoneClause.customerPhoneMasked.contains, "88019");
});

test("filters and search combine (AND at top level, OR inside search)", () => {
  const where = buildInboxListWhere(
    params({ channel: "MESSENGER", status: "OPEN", q: "price" }),
  );
  assert.equal(where.channel, "MESSENGER");
  assert.equal(where.status, "OPEN");
  assert.ok(Array.isArray(where.OR));
});
