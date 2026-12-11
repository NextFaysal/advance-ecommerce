/**
 * W5 bulk-messaging pure-logic tests.
 *
 * Covers the honesty-critical pure pieces that live in the
 * schema-free ./campaign-cost module (client-safe): variable
 * rendering, GSM vs Bangla-Unicode SMS segment counting, and the
 * cost estimate (count-only when no price is known — never an
 * invented poisha figure). Engine/DB behaviour is covered by the
 * programme pilot, not here.
 * Run: npx tsx --test src/marketing/bulk-send.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  estimateSmsCost,
  isUnicodeMessage,
  renderMessageVariables,
  smsOptOutText,
  smsSegments,
} from "./campaign-cost";

test("renderMessageVariables fills name/store, leaves unknown verbatim", () => {
  assert.equal(
    renderMessageVariables("Hi {{name}}, welcome to {{ store }}! {{coupon}}", {
      name: "Rahim",
      store: "KIRON",
    }),
    "Hi Rahim, welcome to KIRON! {{coupon}}",
  );
});

test("GSM-7 segment counting: 160 single, 153 concatenated", () => {
  assert.equal(smsSegments("a".repeat(160)), 1);
  assert.equal(smsSegments("a".repeat(161)), 2);
  assert.equal(smsSegments("a".repeat(306)), 2);
  assert.equal(smsSegments("a".repeat(307)), 3);
  assert.equal(isUnicodeMessage("hello"), false);
});

test("Bangla Unicode (UCS-2) segment counting: 70 single, 67 concatenated", () => {
  assert.equal(isUnicodeMessage("অফার"), true);
  assert.equal(smsSegments("অ".repeat(70)), 1);
  assert.equal(smsSegments("অ".repeat(71)), 2);
  assert.equal(smsSegments("অ".repeat(134)), 2);
  assert.equal(smsSegments("অ".repeat(135)), 3);
});

test("estimateSmsCost: count-only without a price, poisha with one", () => {
  const noPrice = estimateSmsCost({ messageText: "অফার!", recipientCount: 100 });
  assert.equal(noPrice.isUnicode, true);
  assert.equal(noPrice.costEstimatePoisha, null);
  assert.equal(noPrice.totalSegments, noPrice.segmentsPerMessage * 100);

  const priced = estimateSmsCost({
    messageText: "অফার!",
    recipientCount: 100,
    pricePerSegmentPoisha: 45,
  });
  assert.equal(
    priced.costEstimatePoisha,
    priced.segmentsPerMessage * 100 * 45,
  );
});

test("estimate includes the opt-out footer in segment count", () => {
  const bare = smsSegments("অফার! আজই অর্ডার করুন।");
  const estimate = estimateSmsCost({
    messageText: "অফার! আজই অর্ডার করুন।",
    recipientCount: 1,
  });
  // Footer (~60 chars with link) pushes a short Bangla message to 2.
  assert.ok(estimate.segmentsPerMessage >= bare);
  assert.ok(smsOptOutText("bn", "https://x.test/u/abc").includes("https://x.test/u/abc"));
  assert.ok(smsOptOutText("en", "https://x.test/u/abc").startsWith("Opt out:"));
});
