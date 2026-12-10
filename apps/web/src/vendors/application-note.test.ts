/**
 * Application-note parser tests (Phase 7, pure).
 * Run: npx tsx --test src/vendors/application-note.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseApplicationNote } from "./application-note";

test("parses the public /sell note shape", () => {
  const note = [
    "Shop description (bn): হাতে তৈরি পণ্যের দোকান",
    "Shop description (en): Handmade goods shop",
    "Payout method: BKASH (account details to be collected after approval)",
    "Source: public /sell application",
  ].join("\n");
  assert.deepEqual(parseApplicationNote(note), {
    descriptionBn: "হাতে তৈরি পণ্যের দোকান",
    descriptionEn: "Handmade goods shop",
    payoutMethod: "BKASH",
  });
});

test("single-language description + BANK", () => {
  const note = "Shop description (en): Farm produce\nPayout method: BANK (account details to be collected after approval)";
  assert.deepEqual(parseApplicationNote(note), {
    descriptionBn: null,
    descriptionEn: "Farm produce",
    payoutMethod: "BANK",
  });
});

test("OTHER payout is not copied as a method", () => {
  const note = "Shop description (bn): দোকান\nPayout method: OTHER (account details to be collected after approval)";
  assert.equal(parseApplicationNote(note).payoutMethod, null);
  assert.equal(parseApplicationNote(note).descriptionBn, "দোকান");
});

test("free-text staff note parses to nothing", () => {
  assert.deepEqual(parseApplicationNote("Walked in, sells jute goods."), {
    descriptionBn: null,
    descriptionEn: null,
    payoutMethod: null,
  });
  assert.deepEqual(parseApplicationNote(null), {
    descriptionBn: null,
    descriptionEn: null,
    payoutMethod: null,
  });
});

test("first labelled line wins over later look-alikes", () => {
  const note = [
    "Shop description (en): Real description",
    "Payout method: NAGAD (account details to be collected after approval)",
    "Shop description (en): spoofed",
    "Payout method: BKASH",
  ].join("\n");
  const parsed = parseApplicationNote(note);
  assert.equal(parsed.descriptionEn, "Real description");
  assert.equal(parsed.payoutMethod, "NAGAD");
});
