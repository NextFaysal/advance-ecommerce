/**
 * Real EMI engine tests (W1). Pure-logic only — persistence, flag and
 * API behaviour are covered by the programme pilot.
 * Run: npx tsx --test src/payments/emi/engine.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_EMI_CONFIG,
  EMI_CONFIG_DISABLED,
  allPlans,
  cheapestMonthly,
  eligibility,
  interestPoisha,
  parseEmiConfigDoc,
  planQuote,
  splitExact,
  toPublicEmiConfigV2,
  validateEmiConfig,
  type EmiConfig,
} from "./engine";

function config(patch: Partial<EmiConfig> = {}): EmiConfig {
  return {
    version: 2,
    enabled: true,
    gateway: "sslcommerz",
    minOrderPoisha: 500_000,
    banks: [
      { id: "brac-bank", name: "BRAC Bank", enabled: true },
      { id: "city-bank", name: "City Bank", enabled: true },
      { id: "old-bank", name: "Old Bank", enabled: false },
    ],
    tenures: [
      { months: 3, rateBps: 0, bearer: "bank" },
      { months: 6, rateBps: 450, bearer: "merchant" },
      { months: 12, rateBps: 900, bearer: "customer" },
    ],
    bankOverrides: [{ bankId: "city-bank", months: 12, rateBps: 0, bearer: "bank" }],
    ...patch,
  };
}

test("splitExact sums exactly, earlier instalments carry remainders", () => {
  assert.deepEqual(splitExact(100, 3), [34, 33, 33]);
  assert.deepEqual(splitExact(101, 3), [34, 34, 33]);
  assert.deepEqual(splitExact(99, 3), [33, 33, 33]);
  assert.deepEqual(splitExact(1, 24), [1, ...Array(23).fill(0)]);
  assert.deepEqual(splitExact(100, 0), []);
  for (const [total, parts] of [[123_457, 6], [999_999, 12], [500_001, 9]] as const) {
    const split = splitExact(total, parts);
    assert.equal(split.reduce((a, b) => a + b, 0), total);
    assert.equal(split.length, parts);
  }
});

test("interestPoisha is round-half-up once over the tenure", () => {
  assert.equal(interestPoisha(1_000_000, 450), 45_000); // 4.5% of ৳10,000
  assert.equal(interestPoisha(100, 50), 1); // 0.5 poisha rounds UP
  assert.equal(interestPoisha(100, 49), 0); // 0.49 rounds down
  assert.equal(interestPoisha(100, 150), 2); // 1.5 -> 2
  assert.equal(interestPoisha(999_999, 0), 0);
});

test("0% bank-borne: customer pays principal only, no merchant cost", () => {
  const q = planQuote(1_200_000, 3, "brac-bank", config());
  assert.ok(q);
  assert.equal(q.interestPoisha, 0);
  assert.equal(q.customerInterestPoisha, 0);
  assert.equal(q.merchantCostPoisha, 0);
  assert.equal(q.totalPayablePoisha, 1_200_000);
  assert.deepEqual(q.schedulePoisha, [400_000, 400_000, 400_000]);
  assert.equal(q.monthlyPoisha, 400_000);
});

test("bank-borne with a rate: interest exists but nobody here pays it", () => {
  const c = config({ tenures: [{ months: 6, rateBps: 500, bearer: "bank" }] });
  const q = planQuote(1_000_000, 6, null, c);
  assert.ok(q);
  assert.equal(q.interestPoisha, 50_000);
  assert.equal(q.customerInterestPoisha, 0);
  assert.equal(q.merchantCostPoisha, 0);
  assert.equal(q.totalPayablePoisha, 1_000_000);
});

test("merchant-borne: customer pays principal, merchant cost recorded", () => {
  const q = planQuote(1_000_000, 6, "brac-bank", config());
  assert.ok(q);
  assert.equal(q.bearer, "merchant");
  assert.equal(q.interestPoisha, 45_000);
  assert.equal(q.merchantCostPoisha, 45_000);
  assert.equal(q.customerInterestPoisha, 0);
  assert.equal(q.totalPayablePoisha, 1_000_000);
  assert.equal(q.schedulePoisha.reduce((a, b) => a + b, 0), 1_000_000);
});

test("customer-borne: principal + interest split exactly, odd poisha", () => {
  const q = planQuote(999_999, 12, "brac-bank", config());
  assert.ok(q);
  // 9% of 999,999 = 89,999.91 -> 90,000 (round-half-up)
  assert.equal(q.interestPoisha, 90_000);
  assert.equal(q.customerInterestPoisha, 90_000);
  assert.equal(q.merchantCostPoisha, 0);
  assert.equal(q.totalPayablePoisha, 1_089_999);
  assert.equal(q.schedulePoisha.length, 12);
  assert.equal(q.schedulePoisha.reduce((a, b) => a + b, 0), 1_089_999);
  assert.equal(q.monthlyPoisha, q.schedulePoisha[0]);
});

test("per-bank override replaces tenure default for that bank only", () => {
  const city = planQuote(1_200_000, 12, "city-bank", config());
  const brac = planQuote(1_200_000, 12, "brac-bank", config());
  const generic = planQuote(1_200_000, 12, null, config());
  assert.ok(city && brac && generic);
  assert.equal(city.bearer, "bank");
  assert.equal(city.totalPayablePoisha, 1_200_000);
  assert.equal(brac.bearer, "customer");
  assert.equal(brac.totalPayablePoisha, 1_308_000);
  assert.equal(generic.bankId, null);
  assert.equal(generic.totalPayablePoisha, brac.totalPayablePoisha);
});

test("eligibility: boundary == min is eligible, one poisha below is not", () => {
  const c = config();
  assert.deepEqual(eligibility(500_000, c), {
    eligible: true,
    reason: "ok",
    minOrderPoisha: 500_000,
  });
  assert.equal(eligibility(499_999, c).reason, "below_min");
  assert.equal(eligibility(500_000, config({ enabled: false })).reason, "disabled");
  assert.equal(eligibility(0, c).reason, "invalid_amount");
  assert.equal(eligibility(-5, c).reason, "invalid_amount");
  assert.equal(eligibility(500_000.5, c).reason, "invalid_amount");
  assert.equal(eligibility(600_000, config({ tenures: [] })).reason, "no_tenures");
  assert.equal(
    eligibility(600_000, config({ banks: [{ id: "x", name: "X", enabled: false }] })).reason,
    "no_banks",
  );
});

test("planQuote refuses ineligible amount, unoffered tenure, unknown/disabled bank", () => {
  const c = config();
  assert.equal(planQuote(499_999, 3, null, c), null);
  assert.equal(planQuote(600_000, 9, null, c), null); // 9 not offered
  assert.equal(planQuote(600_000, 3, "no-such-bank", c), null);
  assert.equal(planQuote(600_000, 3, "old-bank", c), null); // disabled bank
  assert.equal(planQuote(600_000, 3, null, config({ enabled: false })), null);
});

test("allPlans ascending + cheapestMonthly picks lowest monthly", () => {
  const c = config();
  const plans = allPlans(1_200_000, c);
  assert.deepEqual(plans.map((p) => p.months), [3, 6, 12]);
  assert.deepEqual(cheapestMonthly(1_200_000, c), { months: 12, monthlyPoisha: 109_000 });
  assert.equal(cheapestMonthly(100, c), null);
  assert.deepEqual(allPlans(100, c), []);
});

test("validateEmiConfig normalises a good doc", () => {
  const result = validateEmiConfig({
    enabled: true,
    minOrderPoisha: 500_000,
    banks: [{ id: "brac-bank", name: " BRAC Bank ", nameBn: "ব্র্যাক ব্যাংক", enabled: true }],
    tenures: [
      { months: 12, rateBps: 900, bearer: "customer" },
      { months: 3, rateBps: 0, bearer: "bank" },
    ],
    bankOverrides: [{ bankId: "brac-bank", months: 3, rateBps: 100, bearer: "merchant" }],
  });
  assert.ok(result.ok);
  assert.deepEqual(result.config.tenures.map((t) => t.months), [3, 12]);
  assert.equal(result.config.banks[0]?.name, "BRAC Bank");
  assert.equal(result.config.version, 2);
  assert.equal(result.config.gateway, "sslcommerz");
});

test("validateEmiConfig lists every problem in a bad doc", () => {
  const result = validateEmiConfig({
    enabled: true,
    minOrderPoisha: -1,
    banks: [
      { id: "Bad Slug!", name: "", enabled: "yes" },
      { id: "brac-bank", name: "BRAC", enabled: true },
      { id: "brac-bank", name: "BRAC again", enabled: true },
    ],
    tenures: [
      { months: 5, rateBps: 0, bearer: "bank" },
      { months: 6, rateBps: 10_001, bearer: "nobody" },
      { months: 6, rateBps: 0, bearer: "bank" },
    ],
    bankOverrides: [
      { bankId: "ghost-bank", months: 6, rateBps: 0, bearer: "bank" },
      { bankId: "brac-bank", months: 24, rateBps: 0, bearer: "bank" },
    ],
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.problems.length >= 8, result.problems.join(" | "));
  }
});

test("enabled EMI requires a tenure and an enabled bank; disabled may be empty", () => {
  const empty = { minOrderPoisha: 0, banks: [], tenures: [], bankOverrides: [] };
  assert.equal(validateEmiConfig({ ...empty, enabled: true }).ok, false);
  assert.equal(validateEmiConfig({ ...empty, enabled: false }).ok, true);
});

test("parseEmiConfigDoc: absent -> seeds disabled, garbage -> disabled-safe", () => {
  const absent = parseEmiConfigDoc(null);
  assert.equal(absent.enabled, false);
  assert.equal(absent.banks.length, DEFAULT_EMI_CONFIG.banks.length);
  assert.equal(parseEmiConfigDoc("").enabled, false);
  for (const garbage of ["not json", "{}", "[]", '{"enabled":true}', "42", '"x"']) {
    const parsed = parseEmiConfigDoc(garbage);
    assert.deepEqual(parsed, EMI_CONFIG_DISABLED, garbage);
  }
  const roundTrip = parseEmiConfigDoc(JSON.stringify(config()));
  assert.equal(roundTrip.enabled, true);
  assert.equal(roundTrip.tenures.length, 3);
});

test("seed defaults are disabled and validate cleanly", () => {
  assert.equal(DEFAULT_EMI_CONFIG.enabled, false);
  assert.equal(validateEmiConfig(DEFAULT_EMI_CONFIG).ok, true);
  assert.equal(validateEmiConfig({ ...DEFAULT_EMI_CONFIG, enabled: true }).ok, true);
});

test("public projection hides merchant rate + disabled banks", () => {
  const pub = toPublicEmiConfigV2(config());
  assert.equal(pub.enabled, true);
  assert.deepEqual(pub.banks.map((b) => b.id), ["brac-bank", "city-bank"]);
  // merchant-borne 6mo: customer-facing rate 0, bearer still disclosed
  assert.deepEqual(pub.tenures[1], { months: 6, rateBps: 0, bearer: "merchant" });
  // customer-borne 12mo: real rate published
  assert.deepEqual(pub.tenures[2], { months: 12, rateBps: 900, bearer: "customer" });
  assert.deepEqual(pub.bankOverrides, [
    { bankId: "city-bank", months: 12, rateBps: 0, bearer: "bank" },
  ]);
  const off = toPublicEmiConfigV2(config({ enabled: false }));
  assert.deepEqual(off, {
    enabled: false,
    gateway: "sslcommerz",
    minOrderPoisha: 500_000,
    banks: [],
    tenures: [],
    bankOverrides: [],
  });
});
