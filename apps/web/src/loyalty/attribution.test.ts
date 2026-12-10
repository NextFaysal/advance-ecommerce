/**
 * Phase 6 affiliate attribution — pure-helper tests (precedence,
 * coupon link marker, click-input hygiene). DB paths (click record,
 * coupon partner resolution, stats) need a database and are covered
 * by coordinator integration tests.
 * Run: npx tsx --test src/loyalty/attribution.test.ts  (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  affiliateCouponGroup,
  decideAffiliateAttribution,
  normalizeAffiliateCode,
  parseAffiliateCouponGroup,
  sanitizeLandingPath,
  sanitizeReferrer,
} from "./attribution";

const base = {
  hasReseller: false,
  codePartnerId: null,
  couponPartnerId: null,
  couponApplied: false,
  stackingPolicy: "STACK_ALL",
};

test("normalizeAffiliateCode canonicalizes and rejects malformed", () => {
  assert.equal(normalizeAffiliateCode(" aff-rahim10 "), "AFF-RAHIM10");
  assert.equal(normalizeAffiliateCode("ab"), null);
  assert.equal(normalizeAffiliateCode("-ABC"), null);
  assert.equal(normalizeAffiliateCode(42), null);
});

test("coupon marker round-trips; other labels do not parse", () => {
  assert.equal(affiliateCouponGroup("aff-rahim10"), "affiliate:AFF-RAHIM10");
  assert.equal(affiliateCouponGroup("!!"), null);
  assert.equal(parseAffiliateCouponGroup("affiliate:AFF-RAHIM10"), "AFF-RAHIM10");
  assert.equal(parseAffiliateCouponGroup(" Affiliate:aff-rahim10 "), "AFF-RAHIM10");
  assert.equal(parseAffiliateCouponGroup("customer:+8801712345678"), null);
  assert.equal(parseAffiliateCouponGroup("affiliate:!!"), null);
  assert.equal(parseAffiliateCouponGroup(null), null);
  assert.equal(parseAffiliateCouponGroup(undefined), null);
});

test("reseller XOR affiliate: reseller suppresses every affiliate source", () => {
  assert.equal(
    decideAffiliateAttribution({
      ...base,
      hasReseller: true,
      codePartnerId: "p1",
      hasClickId: true,
      couponPartnerId: "p2",
      couponApplied: true,
    }),
    null,
  );
});

test("coupon partner beats stored click (last-touch) under STACK_ALL", () => {
  assert.deepEqual(
    decideAffiliateAttribution({
      ...base,
      codePartnerId: "click-partner",
      hasClickId: true,
      couponPartnerId: "coupon-partner",
      couponApplied: true,
    }),
    { partnerId: "coupon-partner", source: "COUPON" },
  );
});

test("staff explicit code beats coupon partner (manual order)", () => {
  assert.deepEqual(
    decideAffiliateAttribution({
      ...base,
      codePartnerId: "staff-partner",
      codeIsExplicit: true,
      couponPartnerId: "coupon-partner",
      couponApplied: true,
    }),
    { partnerId: "staff-partner", source: "CODE" },
  );
});

test("AFFILIATE_OR_COUPON / NO_STACK + applied coupon drops affiliate entirely", () => {
  for (const stackingPolicy of ["AFFILIATE_OR_COUPON", "NO_STACK"]) {
    // Even a valid stored click, and even with a non-partner coupon.
    assert.equal(
      decideAffiliateAttribution({
        ...base,
        stackingPolicy,
        codePartnerId: "p1",
        hasClickId: true,
        couponApplied: true,
      }),
      null,
    );
    assert.equal(
      decideAffiliateAttribution({
        ...base,
        stackingPolicy,
        couponPartnerId: "p2",
        couponApplied: true,
      }),
      null,
    );
    // No coupon applied: attribution proceeds.
    assert.deepEqual(
      decideAffiliateAttribution({ ...base, stackingPolicy, codePartnerId: "p1" }),
      { partnerId: "p1", source: "CODE" },
    );
  }
});

test("POINTS_OR_COUPON does not restrict affiliate attribution", () => {
  assert.deepEqual(
    decideAffiliateAttribution({
      ...base,
      stackingPolicy: "POINTS_OR_COUPON",
      couponPartnerId: "p2",
      couponApplied: true,
    }),
    { partnerId: "p2", source: "COUPON" },
  );
});

test("click vs code source labelling; nothing resolves to null", () => {
  assert.deepEqual(
    decideAffiliateAttribution({ ...base, codePartnerId: "p1", hasClickId: true }),
    { partnerId: "p1", source: "CLICK" },
  );
  assert.deepEqual(decideAffiliateAttribution({ ...base, codePartnerId: "p1" }), {
    partnerId: "p1",
    source: "CODE",
  });
  assert.equal(decideAffiliateAttribution({ ...base, couponApplied: true }), null);
  assert.equal(decideAffiliateAttribution(base), null);
});

test("landing path: pathname only, site-relative, capped", () => {
  assert.equal(sanitizeLandingPath("/products/shoe?aff=AFF-1#x"), "/products/shoe");
  assert.equal(sanitizeLandingPath("https://evil.example/x"), null);
  assert.equal(sanitizeLandingPath("//evil.example/x"), null);
  assert.equal(sanitizeLandingPath(""), null);
  assert.equal(sanitizeLandingPath(42), null);
  assert.equal(sanitizeLandingPath(`/${"a".repeat(400)}`)?.length, 300);
});

test("referrer: origin + pathname only, http(s) only", () => {
  assert.equal(
    sanitizeReferrer("https://facebook.com/page?u=secret"),
    "https://facebook.com/page",
  );
  assert.equal(sanitizeReferrer("javascript:alert(1)"), null);
  assert.equal(sanitizeReferrer("not a url"), null);
  assert.equal(sanitizeReferrer(undefined), null);
});
