/**
 * CRM W3 unit proof — fraud reasons snapshot/parse round-trip.
 * Run: npx tsx --test src/fraud/reasons.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { scoreFraud } from "./scoring";
import { fraudReasonsSnapshot, parseFraudReasons } from "./reasons";

const baseInput = {
  phone: "+8801712345678",
  shippingAddress: { division: "Dhaka", district: "Dhaka", upazila: "Mirpur" },
  paymentMethod: "cod",
  totalPoisha: 1_200_000,
  itemKeys: ["v1"],
  recentOrders: [
    { id: "o1", itemKeys: ["v1"], createdAt: "2026-12-11T10:00:00.000Z", status: "PENDING" },
  ],
  lists: { blacklist: [], whitelist: [] },
  now: "2026-12-11T10:30:00.000Z",
};

test("snapshot keeps only triggered signals with bn/en labels", () => {
  const assessment = scoreFraud(baseInput);
  const snap = fraudReasonsSnapshot(assessment);
  assert.equal(snap.score, assessment.score);
  assert.equal(snap.action, assessment.suggestedAction);
  const signals = snap.reasons.map((r) => r.signal).sort();
  assert.deepEqual(signals, ["duplicate_order", "high_cod_amount"]);
  for (const r of snap.reasons) {
    assert.ok(r.labelBn.length > 0 && r.labelEn.length > 0 && r.points > 0);
  }
});

test("clean order snapshots an empty reasons list (assessed, nothing fired)", () => {
  const assessment = scoreFraud({
    ...baseInput,
    paymentMethod: "bkash",
    totalPoisha: 120_000,
    recentOrders: [],
  });
  const snap = fraudReasonsSnapshot(assessment);
  assert.equal(snap.score, 0);
  assert.deepEqual(snap.reasons, []);
});

test("parse round-trips and rejects NULL/malformed honestly", () => {
  const snap = fraudReasonsSnapshot(scoreFraud(baseInput));
  const parsed = parseFraudReasons(JSON.parse(JSON.stringify(snap)));
  assert.deepEqual(parsed, snap);
  assert.equal(parseFraudReasons(null), null);
  assert.equal(parseFraudReasons(undefined), null);
  assert.equal(parseFraudReasons({ score: "high" }), null);
  assert.equal(parseFraudReasons([1, 2]), null);
});
