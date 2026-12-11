/**
 * CRM W2 unit proof — pure admin-core helpers (tags, birthDate,
 * filter parsing, placeholder phones).
 * Run: npx tsx --test src/customers/admin-core.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filtersFromSearchParams,
  isPlaceholderPhone,
  normalizeTags,
  parseBirthDate,
} from "./admin-core";

test("normalizeTags trims, dedupes case-insensitively, drops empties", () => {
  assert.deepEqual(normalizeTags([" VIP ", "vip", "", "wholesale"]), ["VIP", "wholesale"]);
  assert.deepEqual(normalizeTags(undefined), []);
});

test("parseBirthDate accepts real past dates, rejects rollovers/future", () => {
  const ok = parseBirthDate("1995-03-04");
  assert.ok("date" in ok && ok.date?.toISOString() === "1995-03-04T00:00:00.000Z");
  assert.ok("error" in parseBirthDate("2021-02-30"));
  assert.ok("error" in parseBirthDate("2999-01-01"));
  assert.ok("error" in parseBirthDate("04/03/1995"));
  const cleared = parseBirthDate(null);
  assert.ok("date" in cleared && cleared.date === null);
});

test("isPlaceholderPhone recognises social placeholders only", () => {
  assert.equal(isPlaceholderPhone("g:123"), true);
  assert.equal(isPlaceholderPhone("fb:123"), true);
  assert.equal(isPlaceholderPhone("+8801712345678"), false);
  assert.equal(isPlaceholderPhone("merged:abc"), false);
});

test("filtersFromSearchParams parses and sanitises", () => {
  const f = filtersFromSearchParams(
    new URLSearchParams(
      "search=rahim&tag=vip&blocked=true&hasOrders=false&district=Dhaka&minSpendPoisha=150050&createdFrom=2026-01-01&createdTo=bad",
    ),
  );
  assert.equal(f.search, "rahim");
  assert.equal(f.tag, "vip");
  assert.equal(f.blocked, true);
  assert.equal(f.hasOrders, false);
  assert.equal(f.district, "Dhaka");
  assert.equal(f.minSpendPoisha, 150050);
  assert.equal(f.createdFrom, "2026-01-01");
  assert.equal(f.createdTo, undefined);
});
