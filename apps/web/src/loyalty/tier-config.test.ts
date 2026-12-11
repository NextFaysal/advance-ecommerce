/**
 * Customer tier threshold config tests — CRM W7.
 * Run: npx tsx --test src/loyalty/tier-config.test.ts (apps/web)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TIER_THRESHOLDS,
  parseTierThresholds,
  serializeTierThresholds,
  tierForLifetimePointsInLadder,
  tierLadderFromThresholds,
  validateTierThresholds,
} from "./tier-config";

test("defaults are the shipped 500/2000/5000 ladder", () => {
  assert.deepEqual(DEFAULT_TIER_THRESHOLDS, { SILVER: 500, GOLD: 2000, PLATINUM: 5000 });
  const ladder = tierLadderFromThresholds(DEFAULT_TIER_THRESHOLDS);
  assert.deepEqual(
    ladder.map((t) => [t.id, t.minLifetimePoints]),
    [
      ["BRONZE", 0],
      ["SILVER", 500],
      ["GOLD", 2000],
      ["PLATINUM", 5000],
    ],
  );
  // Labels stay fixed bn/en.
  assert.equal(ladder[1]?.labelEn, "Silver");
  assert.equal(ladder[1]?.labelBn, "সিলভার");
});

test("validateTierThresholds requires strictly ascending integers", () => {
  assert.equal(validateTierThresholds({ SILVER: 100, GOLD: 200, PLATINUM: 300 }).ok, true);
  for (const bad of [
    { SILVER: 200, GOLD: 200, PLATINUM: 300 }, // equal = unreachable tier
    { SILVER: 300, GOLD: 200, PLATINUM: 400 }, // descending
    { SILVER: 0, GOLD: 200, PLATINUM: 300 }, // Bronze is pinned 0
    { SILVER: 1.5, GOLD: 200, PLATINUM: 300 },
    { SILVER: 100, GOLD: 200 }, // missing
    { SILVER: "100", GOLD: 200, PLATINUM: 300 },
    null,
    [100, 200, 300],
  ]) {
    assert.equal(validateTierThresholds(bad).ok, false, JSON.stringify(bad));
  }
});

test("parseTierThresholds falls back whole-document on corrupt input", () => {
  assert.deepEqual(parseTierThresholds(null), DEFAULT_TIER_THRESHOLDS);
  assert.deepEqual(parseTierThresholds("not json"), DEFAULT_TIER_THRESHOLDS);
  assert.deepEqual(
    parseTierThresholds('{"SILVER":9000,"GOLD":100,"PLATINUM":200}'),
    DEFAULT_TIER_THRESHOLDS,
  );
  assert.deepEqual(parseTierThresholds('{"SILVER":100,"GOLD":200,"PLATINUM":300}'), {
    SILVER: 100,
    GOLD: 200,
    PLATINUM: 300,
  });
});

test("serialize/parse round-trips", () => {
  const t = { SILVER: 250, GOLD: 1000, PLATINUM: 4000 };
  assert.deepEqual(parseTierThresholds(serializeTierThresholds(t)), t);
});

test("tier derivation follows the configured ladder", () => {
  const ladder = tierLadderFromThresholds({ SILVER: 100, GOLD: 200, PLATINUM: 300 });
  assert.equal(tierForLifetimePointsInLadder(0, ladder).id, "BRONZE");
  assert.equal(tierForLifetimePointsInLadder(99, ladder).id, "BRONZE");
  assert.equal(tierForLifetimePointsInLadder(100, ladder).id, "SILVER");
  assert.equal(tierForLifetimePointsInLadder(250, ladder).id, "GOLD");
  assert.equal(tierForLifetimePointsInLadder(99999, ladder).id, "PLATINUM");
  assert.equal(tierForLifetimePointsInLadder(-5, ladder).id, "BRONZE");
});
