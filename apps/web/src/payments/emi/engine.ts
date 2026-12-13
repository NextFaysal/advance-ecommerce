/**
 * Real EMI engine — W1 of the Real EMI programme (2026-12-13).
 *
 * WHY src/payments/emi/ AND NOT src/marketing/emi.ts: the old module
 * is display-only marketing presentation (ADV-18B) and imports the
 * settings store, so nothing client-side (admin preview, later
 * storefront waves) can import it. Real EMI is a payments capability:
 * this engine is PURE and client-safe (no DB, no settings, no React),
 * so the admin preview, the public API, PDP/checkout waves and the
 * order/payment wave all compute from ONE implementation. The legacy
 * display module stays as a compat shim over the old settings keys.
 *
 * CONTRACT (later waves build on this — do not change shapes lightly):
 *   - EmiConfig            the whole merchant configuration (below)
 *   - eligibility()        may this amount be offered EMI at all?
 *   - planQuote()          one tenure (+ optional bank) priced exactly
 *   - allPlans()           every offered tenure, ascending
 *   - cheapestMonthly()    "EMI from ৳X/month" headline
 *   - validateEmiConfig()  total validation for admin saves
 *   - parseEmiConfigDoc()  stored JSON -> config, garbage-safe
 *   - toPublicEmiConfigV2() the storefront-safe projection
 * Server loading/saving lives in ./config.ts; the feature flag is
 * `module.emi` (see config.ts EMI_FLAG).
 *
 * MONEY MATH (integer poisha everywhere, no floats in results):
 *   - rateBps is the TOTAL interest over the whole tenure as a share
 *     of principal (flat), NOT per month and NOT annualised — the way
 *     SSLCommerz/bank EMI agreements quote it ("6 months = 4.5%").
 *   - interestPoisha = round-half-up(principal * rateBps / 10000),
 *     computed ONCE over the tenure. (The legacy display surcharge
 *     used floor(); the difference is at most 1 poisha and the two
 *     paths never mix — legacy display keeps its own math.)
 *   - bearer decides who pays that interest:
 *       "bank"     0% promo: customer pays principal, merchant pays
 *                  nothing extra, bank absorbs the interest.
 *       "merchant" customer pays principal only; the interest is a
 *                  merchant cost (merchantCostPoisha) the payment
 *                  wave records against the order.
 *       "customer" customer pays principal + interest, split monthly.
 *   - The monthly schedule is a largest-remainder split of
 *     totalPayablePoisha, so schedulePoisha sums EXACTLY to the total
 *     the customer pays — no paisa invented or lost. Earlier
 *     instalments carry the +1 poisha remainders.
 */

export const EMI_TENURE_MONTHS = [3, 6, 9, 12, 18, 24] as const;
export type EmiTenureMonths = (typeof EMI_TENURE_MONTHS)[number];

export type EmiBearer = "bank" | "merchant" | "customer";
export const EMI_BEARERS: readonly EmiBearer[] = ["bank", "merchant", "customer"];

/** SSLCommerz is the EMI-capable gateway in this codebase; the field
 *  exists so a second EMI gateway later is a config change, not a
 *  contract change. */
export type EmiGateway = "sslcommerz";

/** Smallest collectible monthly instalment: ৳1. A plan whose final
 *  instalment is below this is degenerate and never quoted (W4). */
export const EMI_MIN_INSTALMENT_POISHA = 100;

export interface EmiBank {
  /** Stable slug, e.g. "brac-bank". Orders snapshot this id. */
  id: string;
  name: string;
  nameBn?: string;
  /** Disabled banks stay in config (history/overrides intact) but are
   *  never offered. */
  enabled: boolean;
}

export interface EmiTenureTerms {
  months: EmiTenureMonths;
  /** Total interest over the tenure, bps of principal (450 = 4.5%). */
  rateBps: number;
  bearer: EmiBearer;
}

export interface EmiBankOverride {
  bankId: string;
  months: EmiTenureMonths;
  rateBps: number;
  bearer: EmiBearer;
}

export interface EmiConfig {
  version: 2;
  enabled: boolean;
  gateway: EmiGateway;
  /** Minimum order/principal for EMI eligibility, integer poisha. */
  minOrderPoisha: number;
  banks: EmiBank[];
  /** Only OFFERED tenures are listed, ascending by months. */
  tenures: EmiTenureTerms[];
  /** Per-bank terms replacing the tenure default for that bank. */
  bankOverrides: EmiBankOverride[];
}

/**
 * Seed banks: common BD EMI issuers. These are EDITABLE DEFAULTS for
 * the admin form, not a claim that any of them is contracted for this
 * store — config ships disabled and the admin UI says to verify
 * against the store's SSLCommerz EMI agreement before enabling.
 */
export const EMI_SEED_BANKS: EmiBank[] = [
  { id: "brac-bank", name: "BRAC Bank", nameBn: "ব্র্যাক ব্যাংক", enabled: true },
  { id: "city-bank", name: "City Bank", nameBn: "সিটি ব্যাংক", enabled: true },
  { id: "eastern-bank", name: "Eastern Bank", nameBn: "ইস্টার্ন ব্যাংক", enabled: true },
  { id: "dutch-bangla-bank", name: "Dutch-Bangla Bank", nameBn: "ডাচ্-বাংলা ব্যাংক", enabled: true },
  { id: "hsbc", name: "HSBC", nameBn: "এইচএসবিসি", enabled: true },
  { id: "standard-chartered", name: "Standard Chartered", nameBn: "স্ট্যান্ডার্ড চার্টার্ড", enabled: true },
  { id: "mutual-trust-bank", name: "Mutual Trust Bank", nameBn: "মিউচুয়াল ট্রাস্ট ব্যাংক", enabled: true },
  { id: "prime-bank", name: "Prime Bank", nameBn: "প্রাইম ব্যাংক", enabled: true },
  { id: "southeast-bank", name: "Southeast Bank", nameBn: "সাউথইস্ট ব্যাংক", enabled: true },
  { id: "lankabangla", name: "LankaBangla Finance", nameBn: "লঙ্কাবাংলা ফাইন্যান্স", enabled: true },
];

/** What a store with no saved EMI doc gets: seeds, DISABLED. Rates
 *  seed at 0% bank-borne (the common promo shape) — again editable
 *  defaults the merchant must verify, never live terms. */
export const DEFAULT_EMI_CONFIG: EmiConfig = {
  version: 2,
  enabled: false,
  gateway: "sslcommerz",
  minOrderPoisha: 500_000, // ৳5,000 — typical BD EMI floor, editable
  banks: EMI_SEED_BANKS.map((b) => ({ ...b })),
  tenures: [
    { months: 3, rateBps: 0, bearer: "bank" },
    { months: 6, rateBps: 0, bearer: "bank" },
    { months: 9, rateBps: 0, bearer: "bank" },
    { months: 12, rateBps: 0, bearer: "bank" },
  ],
  bankOverrides: [],
};

/** Garbage/corrupt stored doc degrades to THIS: EMI off, nothing
 *  offered, no invented banks or rates. */
export const EMI_CONFIG_DISABLED: EmiConfig = {
  version: 2,
  enabled: false,
  gateway: "sslcommerz",
  minOrderPoisha: 0,
  banks: [],
  tenures: [],
  bankOverrides: [],
};

/* ------------------------------------------------------------------ */
/* Validation / parsing                                                */
/* ------------------------------------------------------------------ */

const BANK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_RATE_BPS = 10_000; // 100% of principal over the tenure
const MAX_MIN_ORDER_POISHA = 100_000_000_000; // ৳100 crore sanity cap
const MAX_BANKS = 50;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isTenureMonths(v: unknown): v is EmiTenureMonths {
  return typeof v === "number" && (EMI_TENURE_MONTHS as readonly number[]).includes(v);
}

function isBearer(v: unknown): v is EmiBearer {
  return v === "bank" || v === "merchant" || v === "customer";
}

function checkTerms(
  raw: Record<string, unknown>,
  path: string,
  problems: string[],
): { months: EmiTenureMonths; rateBps: number; bearer: EmiBearer } | null {
  let ok = true;
  if (!isTenureMonths(raw.months)) {
    problems.push(`${path}.months must be one of ${EMI_TENURE_MONTHS.join("/")}`);
    ok = false;
  }
  if (
    typeof raw.rateBps !== "number" ||
    !Number.isInteger(raw.rateBps) ||
    raw.rateBps < 0 ||
    raw.rateBps > MAX_RATE_BPS
  ) {
    problems.push(`${path}.rateBps must be an integer 0..${MAX_RATE_BPS}`);
    ok = false;
  }
  if (!isBearer(raw.bearer)) {
    problems.push(`${path}.bearer must be "bank", "merchant" or "customer"`);
    ok = false;
  }
  if (!ok) return null;
  return {
    months: raw.months as EmiTenureMonths,
    rateBps: raw.rateBps as number,
    bearer: raw.bearer as EmiBearer,
  };
}

export type EmiConfigValidation =
  | { ok: true; config: EmiConfig }
  | { ok: false; problems: string[] };

/**
 * Total validation for admin saves: every problem is listed and a bad
 * doc is rejected WHOLE — a partially-applied EMI price book is never
 * stored (the b2b.groups rule). On success the config is normalised
 * (tenures ascending, overrides sorted, names trimmed).
 */
export function validateEmiConfig(input: unknown): EmiConfigValidation {
  const problems: string[] = [];
  if (!isRecord(input)) return { ok: false, problems: ["config must be an object"] };

  if (input.version !== undefined && input.version !== 2) {
    problems.push("version must be 2");
  }
  if (typeof input.enabled !== "boolean") problems.push("enabled must be a boolean");
  if (input.gateway !== undefined && input.gateway !== "sslcommerz") {
    problems.push('gateway must be "sslcommerz"');
  }
  if (
    typeof input.minOrderPoisha !== "number" ||
    !Number.isInteger(input.minOrderPoisha) ||
    input.minOrderPoisha < 0 ||
    input.minOrderPoisha > MAX_MIN_ORDER_POISHA
  ) {
    problems.push(`minOrderPoisha must be an integer 0..${MAX_MIN_ORDER_POISHA}`);
  }

  const banks: EmiBank[] = [];
  const bankIds = new Set<string>();
  if (!Array.isArray(input.banks)) {
    problems.push("banks must be an array");
  } else {
    if (input.banks.length > MAX_BANKS) problems.push(`banks: at most ${MAX_BANKS}`);
    input.banks.forEach((raw, i) => {
      const path = `banks[${i}]`;
      if (!isRecord(raw)) {
        problems.push(`${path} must be an object`);
        return;
      }
      const id = typeof raw.id === "string" ? raw.id.trim() : "";
      const name = typeof raw.name === "string" ? raw.name.trim() : "";
      const nameBn = typeof raw.nameBn === "string" ? raw.nameBn.trim() : undefined;
      if (!BANK_ID_RE.test(id)) problems.push(`${path}.id must be a slug (a-z, 0-9, '-')`);
      else if (bankIds.has(id)) problems.push(`${path}.id duplicates bank "${id}"`);
      else bankIds.add(id);
      if (name === "" || name.length > 80) problems.push(`${path}.name must be 1..80 characters`);
      if (nameBn !== undefined && nameBn.length > 80) {
        problems.push(`${path}.nameBn must be at most 80 characters`);
      }
      if (typeof raw.enabled !== "boolean") problems.push(`${path}.enabled must be a boolean`);
      banks.push({
        id,
        name,
        ...(nameBn ? { nameBn } : {}),
        enabled: raw.enabled === true,
      });
    });
  }

  const tenures: EmiTenureTerms[] = [];
  const tenureMonths = new Set<number>();
  if (!Array.isArray(input.tenures)) {
    problems.push("tenures must be an array");
  } else {
    input.tenures.forEach((raw, i) => {
      const path = `tenures[${i}]`;
      if (!isRecord(raw)) {
        problems.push(`${path} must be an object`);
        return;
      }
      const terms = checkTerms(raw, path, problems);
      if (terms === null) return;
      if (tenureMonths.has(terms.months)) {
        problems.push(`${path}.months duplicates tenure ${terms.months}`);
        return;
      }
      tenureMonths.add(terms.months);
      tenures.push(terms);
    });
  }

  const bankOverrides: EmiBankOverride[] = [];
  const overrideKeys = new Set<string>();
  if (input.bankOverrides !== undefined && !Array.isArray(input.bankOverrides)) {
    problems.push("bankOverrides must be an array");
  } else if (Array.isArray(input.bankOverrides)) {
    input.bankOverrides.forEach((raw, i) => {
      const path = `bankOverrides[${i}]`;
      if (!isRecord(raw)) {
        problems.push(`${path} must be an object`);
        return;
      }
      const bankId = typeof raw.bankId === "string" ? raw.bankId.trim() : "";
      if (!bankIds.has(bankId)) problems.push(`${path}.bankId references unknown bank "${bankId}"`);
      const terms = checkTerms(raw, path, problems);
      if (terms === null) return;
      if (!tenureMonths.has(terms.months)) {
        problems.push(`${path}.months ${terms.months} is not an offered tenure`);
        return;
      }
      const key = `${bankId}:${terms.months}`;
      if (overrideKeys.has(key)) {
        problems.push(`${path} duplicates the override for ${bankId} / ${terms.months} months`);
        return;
      }
      overrideKeys.add(key);
      bankOverrides.push({ bankId, ...terms });
    });
  }

  if (input.enabled === true) {
    if (tenures.length === 0) problems.push("enabled EMI needs at least one tenure");
    if (!banks.some((b) => b.enabled)) problems.push("enabled EMI needs at least one enabled bank");
    // W4 degenerate-config guard: an enabled config with min 0 would
    // offer EMI on a ৳1 order — instalments of a few poisha that no
    // bank will convert. The merchant must set a real floor (their
    // SSLCommerz EMI agreement states one); 0 stays legal only while
    // EMI is disabled (the EMI_CONFIG_DISABLED shape).
    if (input.minOrderPoisha === 0) {
      problems.push(
        "enabled EMI needs a real minimum order amount (minOrderPoisha must be > 0 — use the floor from your SSLCommerz EMI agreement)",
      );
    }
  }

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    config: {
      version: 2,
      enabled: input.enabled as boolean,
      gateway: "sslcommerz",
      minOrderPoisha: input.minOrderPoisha as number,
      banks,
      tenures: [...tenures].sort((a, b) => a.months - b.months),
      bankOverrides: [...bankOverrides].sort(
        (a, b) => a.bankId.localeCompare(b.bankId) || a.months - b.months,
      ),
    },
  };
}

/**
 * Parse the stored Setting doc. Absent (null/empty) -> seed defaults
 * (disabled) so the admin form has something editable. Present but
 * unreadable/invalid -> EMI_CONFIG_DISABLED: a corrupt doc must never
 * resurrect seed banks/rates as if they were the merchant's terms.
 */
export function parseEmiConfigDoc(raw: string | null | undefined): EmiConfig {
  if (raw === null || raw === undefined || raw.trim() === "") {
    return structuredClone(DEFAULT_EMI_CONFIG);
  }
  try {
    const result = validateEmiConfig(JSON.parse(raw) as unknown);
    return result.ok ? result.config : structuredClone(EMI_CONFIG_DISABLED);
  } catch {
    return structuredClone(EMI_CONFIG_DISABLED);
  }
}

/* ------------------------------------------------------------------ */
/* Pricing                                                             */
/* ------------------------------------------------------------------ */

/** Split a total into `parts` integer amounts that sum EXACTLY
 *  (largest-remainder; earlier instalments carry the +1s). */
export function splitExact(totalPoisha: number, parts: number): number[] {
  if (parts <= 0) return [];
  const base = Math.floor(totalPoisha / parts);
  const remainder = totalPoisha - base * parts;
  return Array.from({ length: parts }, (_, i) => base + (i < remainder ? 1 : 0));
}

/** Total interest over the tenure: round-half-up(principal * bps / 10000). */
export function interestPoisha(principalPoisha: number, rateBps: number): number {
  return Math.floor((principalPoisha * rateBps + 5000) / 10000);
}

export type EmiEligibilityReason =
  | "ok"
  | "disabled"
  | "below_min"
  | "no_tenures"
  | "no_banks"
  | "invalid_amount";

export interface EmiEligibility {
  eligible: boolean;
  reason: EmiEligibilityReason;
  minOrderPoisha: number;
}

export function eligibility(principalPoisha: number, config: EmiConfig): EmiEligibility {
  const base = { minOrderPoisha: config.minOrderPoisha };
  if (!Number.isInteger(principalPoisha) || principalPoisha <= 0) {
    return { eligible: false, reason: "invalid_amount", ...base };
  }
  if (!config.enabled) return { eligible: false, reason: "disabled", ...base };
  if (config.tenures.length === 0) return { eligible: false, reason: "no_tenures", ...base };
  if (!config.banks.some((b) => b.enabled)) {
    return { eligible: false, reason: "no_banks", ...base };
  }
  if (principalPoisha < config.minOrderPoisha) {
    return { eligible: false, reason: "below_min", ...base };
  }
  return { eligible: true, reason: "ok", ...base };
}

export interface EmiPlanQuote {
  /** Null = tenure-default terms (no bank chosen yet, PDP display). */
  bankId: string | null;
  months: EmiTenureMonths;
  principalPoisha: number;
  rateBps: number;
  bearer: EmiBearer;
  /** Full interest over the tenure, whoever bears it. */
  interestPoisha: number;
  /** Interest the CUSTOMER pays (interestPoisha iff bearer=customer). */
  customerInterestPoisha: number;
  /** Interest the MERCHANT absorbs (interestPoisha iff bearer=merchant). */
  merchantCostPoisha: number;
  /** What the customer pays in total: principal + customerInterest. */
  totalPayablePoisha: number;
  /** Headline monthly amount = first instalment. */
  monthlyPoisha: number;
  /** Per-month amounts; sums EXACTLY to totalPayablePoisha. */
  schedulePoisha: number[];
}

function termsFor(
  config: EmiConfig,
  months: number,
  bankId: string | null,
): EmiTenureTerms | null {
  const tenure = config.tenures.find((t) => t.months === months);
  if (tenure === undefined) return null;
  if (bankId !== null) {
    const override = config.bankOverrides.find(
      (o) => o.bankId === bankId && o.months === months,
    );
    if (override !== undefined) {
      return { months: override.months, rateBps: override.rateBps, bearer: override.bearer };
    }
  }
  return tenure;
}

/**
 * Price one plan. Returns null (never throws, never invents terms)
 * when the amount is ineligible, the tenure is not offered, or the
 * named bank is unknown/disabled.
 */
export function planQuote(
  principalPoisha: number,
  months: number,
  bankId: string | null,
  config: EmiConfig,
): EmiPlanQuote | null {
  if (!eligibility(principalPoisha, config).eligible) return null;
  if (bankId !== null) {
    const bank = config.banks.find((b) => b.id === bankId);
    if (bank === undefined || !bank.enabled) return null;
  }
  const terms = termsFor(config, months, bankId);
  if (terms === null) return null;
  const interest = interestPoisha(principalPoisha, terms.rateBps);
  const customerInterestPoisha = terms.bearer === "customer" ? interest : 0;
  const merchantCostPoisha = terms.bearer === "merchant" ? interest : 0;
  const totalPayablePoisha = principalPoisha + customerInterestPoisha;
  const schedulePoisha = splitExact(totalPayablePoisha, terms.months);
  // W4 degenerate guard: a sub-৳1 instalment is not collectible —
  // no bank converts a plan whose monthly amount is a few poisha.
  // Such a tenure is simply not offered at this principal (longer
  // tenures drop out first); it is never quoted as a real plan.
  if ((schedulePoisha[schedulePoisha.length - 1] ?? 0) < EMI_MIN_INSTALMENT_POISHA) {
    return null;
  }
  return {
    bankId,
    months: terms.months,
    principalPoisha,
    rateBps: terms.rateBps,
    bearer: terms.bearer,
    interestPoisha: interest,
    customerInterestPoisha,
    merchantCostPoisha,
    totalPayablePoisha,
    monthlyPoisha: schedulePoisha[0] ?? 0,
    schedulePoisha,
  };
}

/** Every offered tenure priced for this principal, ascending months.
 *  Empty when ineligible. bankId omitted/null = default terms. */
export function allPlans(
  principalPoisha: number,
  config: EmiConfig,
  bankId: string | null = null,
): EmiPlanQuote[] {
  return config.tenures
    .map((t) => planQuote(principalPoisha, t.months, bankId, config))
    .filter((q): q is EmiPlanQuote => q !== null);
}

/** "EMI from ৳X/month": the lowest monthly across offered tenures
 *  (ties go to the longer tenure). Null when ineligible. */
export function cheapestMonthly(
  principalPoisha: number,
  config: EmiConfig,
  bankId: string | null = null,
): { months: EmiTenureMonths; monthlyPoisha: number } | null {
  const plans = allPlans(principalPoisha, config, bankId);
  let best: EmiPlanQuote | null = null;
  for (const plan of plans) {
    if (
      best === null ||
      plan.monthlyPoisha < best.monthlyPoisha ||
      (plan.monthlyPoisha === best.monthlyPoisha && plan.months > best.months)
    ) {
      best = plan;
    }
  }
  return best === null ? null : { months: best.months, monthlyPoisha: best.monthlyPoisha };
}

/* ------------------------------------------------------------------ */
/* Public projection                                                   */
/* ------------------------------------------------------------------ */

/**
 * Storefront-safe config. Only ENABLED banks are listed. rateBps here
 * is the CUSTOMER-facing rate: when the bank or merchant bears the
 * interest the customer rate is 0, and the merchant's absorbed rate
 * (their cost structure) is never published. Full rates live only in
 * the admin API and server-side quotes.
 */
export interface PublicEmiConfigV2 {
  enabled: boolean;
  gateway: EmiGateway;
  minOrderPoisha: number;
  banks: Array<{ id: string; name: string; nameBn?: string }>;
  tenures: Array<{ months: EmiTenureMonths; rateBps: number; bearer: EmiBearer }>;
  bankOverrides: Array<{
    bankId: string;
    months: EmiTenureMonths;
    rateBps: number;
    bearer: EmiBearer;
  }>;
}

function customerRateBps(terms: { rateBps: number; bearer: EmiBearer }): number {
  return terms.bearer === "customer" ? terms.rateBps : 0;
}

export function toPublicEmiConfigV2(config: EmiConfig): PublicEmiConfigV2 {
  if (!config.enabled) {
    return {
      enabled: false,
      gateway: config.gateway,
      minOrderPoisha: config.minOrderPoisha,
      banks: [],
      tenures: [],
      bankOverrides: [],
    };
  }
  const enabledBankIds = new Set(config.banks.filter((b) => b.enabled).map((b) => b.id));
  return {
    enabled: true,
    gateway: config.gateway,
    minOrderPoisha: config.minOrderPoisha,
    banks: config.banks
      .filter((b) => b.enabled)
      .map((b) => ({ id: b.id, name: b.name, ...(b.nameBn ? { nameBn: b.nameBn } : {}) })),
    tenures: config.tenures.map((t) => ({
      months: t.months,
      rateBps: customerRateBps(t),
      bearer: t.bearer,
    })),
    bankOverrides: config.bankOverrides
      .filter((o) => enabledBankIds.has(o.bankId))
      .map((o) => ({
        bankId: o.bankId,
        months: o.months,
        rateBps: customerRateBps(o),
        bearer: o.bearer,
      })),
  };
}
