/**
 * Customer segment engine — CRM programme W4 (consent + segmentation).
 *
 * RULE JSON v1 (stored in CustomerSegment.rules; W5 bulk messaging
 * consumes exactly this shape — do not change semantics in place,
 * version it):
 *
 *   {
 *     "match": "all" | "any",          // AND / OR across conditions
 *     "conditions": [ Condition, ... ] // 0..20; empty = every customer
 *   }
 *   Condition = { "field": Field, "op": Op, "value": Value }
 *
 * Fields / ops / value types:
 *   tag                    has   string   Customer.tags contains value
 *   district               is    string   latest known district (most
 *                                         recent non-empty Order.district;
 *                                         else default/latest Address
 *                                         district), case-insensitive
 *   totalSpendPoisha       gte|lte int    Σ Order.totalPoisha over
 *                                         DELIVERED orders (0 if none)
 *   orderCount             gte|lte int    orders excluding INCOMPLETE
 *   lastOrderWithinDays    lte   int      ordered within the last N days
 *                          gte   int      NOT ordered in the last N days
 *                                         (last order ≥ N days ago, or
 *                                         never ordered) — win-back
 *   createdWithinDays      lte   int      account created within N days
 *                          gte   int      account created ≥ N days ago
 *   loyaltyTier            is    "BRONZE"|"SILVER"|"GOLD"|"PLATINUM"
 *                                         lifetime-points tier
 *                                         (src/loyalty/tier.ts ladder)
 *   codReturnRatePercent   gte|lte number 0..100, returned /
 *                                         (delivered + returned) over COD
 *                                         orders; customers with no COD
 *                                         delivered/returned order never
 *                                         match (rate undefined)
 *   blocked                is    boolean
 *   hasEmail               is    boolean  non-empty email on the row
 *   hasPhone               is    boolean  real BD phone (+8801[3-9]…),
 *                                         not a g:/fb: placeholder
 *
 * Resolution invariants (resolveSegmentCustomerIds):
 *  - deleted (deletedAt) and merged-away (mergedIntoId) customers are
 *    NEVER included.
 *  - blocked customers are excluded by default; they are included only
 *    when a condition explicitly says blocked is true — and NEVER when
 *    a channel is given (marketing must not reach blocked customers).
 *  - with { channel }, only customers who consented on that channel
 *    AND are reachable on it are returned: sms/whatsapp need a real BD
 *    phone, email needs an email address, push needs consent only
 *    (device subscription is checked at send time by W5).
 *
 * Implementation: one aggregate/groupBy query per condition producing
 * a customer-id set, combined in JS (all = intersection, any = union).
 * No per-customer queries. The base live-customer id set is one slim
 * select; at very large customer counts that set is the memory bound —
 * acceptable for this platform's scale, noted for W5 queueing.
 */
import { prisma } from "@advance-ecommerce/db";
import { maskPhone } from "@advance-ecommerce/validators";
import { CUSTOMER_TIERS, type CustomerTierId } from "@/loyalty/tier";
import { loadCustomerTierLadder } from "@/loyalty/tier-server";
import type { ConsentChannel } from "./consent";

export type SegmentMatch = "all" | "any";

export type SegmentField =
  | "tag"
  | "district"
  | "totalSpendPoisha"
  | "orderCount"
  | "lastOrderWithinDays"
  | "createdWithinDays"
  | "loyaltyTier"
  | "codReturnRatePercent"
  | "blocked"
  | "hasEmail"
  | "hasPhone";

export type SegmentOp = "has" | "is" | "gte" | "lte";

export interface SegmentCondition {
  field: SegmentField;
  op: SegmentOp;
  value: string | number | boolean;
}

export interface SegmentRules {
  match: SegmentMatch;
  conditions: SegmentCondition[];
}

export const SEGMENT_FIELD_OPS: Record<SegmentField, readonly SegmentOp[]> = {
  tag: ["has"],
  district: ["is"],
  totalSpendPoisha: ["gte", "lte"],
  orderCount: ["gte", "lte"],
  lastOrderWithinDays: ["gte", "lte"],
  createdWithinDays: ["gte", "lte"],
  loyaltyTier: ["is"],
  codReturnRatePercent: ["gte", "lte"],
  blocked: ["is"],
  hasEmail: ["is"],
  hasPhone: ["is"],
};

const MAX_CONDITIONS = 20;
const REAL_BD_PHONE = /^\+8801[3-9]\d{8}$/;

export type ValidateRulesResult =
  | { ok: true; rules: SegmentRules }
  | { ok: false; errors: string[] };

/** Validate + normalize untrusted rule JSON (API bodies, stored rows). */
export function validateRules(input: unknown): ValidateRulesResult {
  const errors: string[] = [];
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, errors: ["rules must be an object { match, conditions }"] };
  }
  const raw = input as Record<string, unknown>;
  const match = raw.match === undefined ? "all" : raw.match;
  if (match !== "all" && match !== "any") {
    errors.push('match must be "all" or "any"');
  }
  if (!Array.isArray(raw.conditions)) {
    return { ok: false, errors: [...errors, "conditions must be an array"] };
  }
  if (raw.conditions.length > MAX_CONDITIONS) {
    errors.push(`at most ${MAX_CONDITIONS} conditions`);
  }
  const conditions: SegmentCondition[] = [];
  raw.conditions.forEach((item, i) => {
    const at = `conditions[${i}]`;
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      errors.push(`${at} must be an object { field, op, value }`);
      return;
    }
    const c = item as Record<string, unknown>;
    const field = c.field as SegmentField;
    if (!(field in SEGMENT_FIELD_OPS)) {
      errors.push(`${at}.field is not a known segment field`);
      return;
    }
    const op = c.op as SegmentOp;
    if (!SEGMENT_FIELD_OPS[field].includes(op)) {
      errors.push(
        `${at}.op must be one of ${SEGMENT_FIELD_OPS[field].join("/")} for ${field}`,
      );
      return;
    }
    const value = c.value;
    switch (field) {
      case "tag":
      case "district": {
        if (typeof value !== "string" || value.trim() === "" || value.trim().length > 100) {
          errors.push(`${at}.value must be a non-empty string (≤100 chars)`);
          return;
        }
        conditions.push({ field, op, value: value.trim() });
        return;
      }
      case "loyaltyTier": {
        const tier = typeof value === "string" ? value.trim().toUpperCase() : "";
        if (!CUSTOMER_TIERS.some((t) => t.id === tier)) {
          errors.push(
            `${at}.value must be one of ${CUSTOMER_TIERS.map((t) => t.id).join("/")}`,
          );
          return;
        }
        conditions.push({ field, op, value: tier });
        return;
      }
      case "blocked":
      case "hasEmail":
      case "hasPhone": {
        if (typeof value !== "boolean") {
          errors.push(`${at}.value must be a boolean`);
          return;
        }
        conditions.push({ field, op, value });
        return;
      }
      case "codReturnRatePercent": {
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
          errors.push(`${at}.value must be a number 0..100`);
          return;
        }
        conditions.push({ field, op, value });
        return;
      }
      default: {
        // Integer fields: spend poisha / counts / days.
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
          errors.push(`${at}.value must be a non-negative integer`);
          return;
        }
        const cap = field === "totalSpendPoisha" ? Number.MAX_SAFE_INTEGER : 36_500;
        if (value > cap) {
          errors.push(`${at}.value is too large`);
          return;
        }
        conditions.push({ field, op, value });
      }
    }
  });
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, rules: { match: match as SegmentMatch, conditions } };
}

/* ------------------------------------------------------------------ */
/* Per-condition id sets                                               */
/* ------------------------------------------------------------------ */

const LIVE = { deletedAt: null, mergedIntoId: null } as const;

async function liveCustomerIds(): Promise<Set<string>> {
  const rows = await prisma.customer.findMany({ where: LIVE, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

async function conditionIds(
  condition: SegmentCondition,
  live: Set<string>,
): Promise<Set<string>> {
  const { field, op, value } = condition;
  switch (field) {
    case "tag": {
      const rows = await prisma.customer.findMany({
        where: { ...LIVE, tags: { has: value as string } },
        select: { id: true },
      });
      return new Set(rows.map((r) => r.id));
    }
    case "district": {
      // Latest known district per customer: most recent non-empty
      // Order.district wins; customers without one fall back to their
      // default (else most recently updated) Address district.
      const wanted = (value as string).trim().toLowerCase();
      const [orderRows, addressRows] = await Promise.all([
        prisma.$queryRaw<Array<{ customerId: string; district: string }>>`
          SELECT DISTINCT ON ("customerId") "customerId", "district"
          FROM "Order"
          WHERE "district" <> ''
          ORDER BY "customerId", "createdAt" DESC`,
        prisma.$queryRaw<Array<{ customerId: string; district: string }>>`
          SELECT DISTINCT ON ("customerId") "customerId", "district"
          FROM "Address"
          WHERE "district" <> ''
          ORDER BY "customerId", "isDefault" DESC, "updatedAt" DESC`,
      ]);
      const latest = new Map<string, string>();
      for (const r of addressRows) latest.set(r.customerId, r.district);
      for (const r of orderRows) latest.set(r.customerId, r.district);
      const out = new Set<string>();
      for (const [id, district] of latest) {
        if (live.has(id) && district.trim().toLowerCase() === wanted) out.add(id);
      }
      return out;
    }
    case "totalSpendPoisha": {
      const n = value as number;
      if (op === "gte" && n === 0) return new Set(live);
      const groups = await prisma.order.groupBy({
        by: ["customerId"],
        where: { status: "DELIVERED" },
        _sum: { totalPoisha: true },
      });
      const spend = new Map(groups.map((g) => [g.customerId, g._sum.totalPoisha ?? 0]));
      const out = new Set<string>();
      if (op === "gte") {
        for (const [id, sum] of spend) if (live.has(id) && sum >= n) out.add(id);
      } else {
        // lte includes zero-spend customers (no DELIVERED order).
        for (const id of live) if ((spend.get(id) ?? 0) <= n) out.add(id);
      }
      return out;
    }
    case "orderCount": {
      const n = value as number;
      if (op === "gte" && n === 0) return new Set(live);
      const groups = await prisma.order.groupBy({
        by: ["customerId"],
        where: { status: { not: "INCOMPLETE" } },
        _count: { _all: true },
      });
      const counts = new Map(groups.map((g) => [g.customerId, g._count._all]));
      const out = new Set<string>();
      if (op === "gte") {
        for (const [id, count] of counts) if (live.has(id) && count >= n) out.add(id);
      } else {
        for (const id of live) if ((counts.get(id) ?? 0) <= n) out.add(id);
      }
      return out;
    }
    case "lastOrderWithinDays": {
      const n = value as number;
      const recent = await prisma.order.findMany({
        where: { status: { not: "INCOMPLETE" }, createdAt: { gte: daysAgo(n) } },
        select: { customerId: true },
        distinct: ["customerId"],
      });
      const recentIds = new Set(recent.map((r) => r.customerId));
      const out = new Set<string>();
      if (op === "lte") {
        // Ordered within the last N days.
        for (const id of recentIds) if (live.has(id)) out.add(id);
      } else {
        // gte = inactive: no order in the last N days (incl. never).
        for (const id of live) if (!recentIds.has(id)) out.add(id);
      }
      return out;
    }
    case "createdWithinDays": {
      const n = value as number;
      const rows = await prisma.customer.findMany({
        where: {
          ...LIVE,
          createdAt: op === "lte" ? { gte: daysAgo(n) } : { lte: daysAgo(n) },
        },
        select: { id: true },
      });
      return new Set(rows.map((r) => r.id));
    }
    case "loyaltyTier": {
      const tierId = value as CustomerTierId;
      // CRM W7: bounds from the admin-editable ladder (same source
      // as account/admin tier labels), not the shipped defaults.
      const ladder = await loadCustomerTierLadder();
      const idx = ladder.findIndex((t) => t.id === tierId);
      const min = ladder[idx]?.minLifetimePoints ?? 0;
      const max = ladder[idx + 1]?.minLifetimePoints ?? Number.POSITIVE_INFINITY;
      // Lifetime earned = Σ EARN + positive ADJUST (src/loyalty/points.ts).
      const groups = await prisma.pointsLedgerEntry.groupBy({
        by: ["customerId"],
        where: { kind: { in: ["EARN", "ADJUST"] }, points: { gt: 0 } },
        _sum: { points: true },
      });
      const lifetime = new Map(groups.map((g) => [g.customerId, g._sum.points ?? 0]));
      const out = new Set<string>();
      for (const id of live) {
        const points = lifetime.get(id) ?? 0;
        if (points >= min && points < max) out.add(id);
      }
      return out;
    }
    case "codReturnRatePercent": {
      const n = value as number;
      const groups = await prisma.order.groupBy({
        by: ["customerId", "status"],
        where: { paymentMethod: "COD", status: { in: ["DELIVERED", "RETURNED"] } },
        _count: { _all: true },
      });
      const delivered = new Map<string, number>();
      const returned = new Map<string, number>();
      for (const g of groups) {
        (g.status === "RETURNED" ? returned : delivered).set(g.customerId, g._count._all);
      }
      const out = new Set<string>();
      for (const id of new Set([...delivered.keys(), ...returned.keys()])) {
        if (!live.has(id)) continue;
        const d = delivered.get(id) ?? 0;
        const r = returned.get(id) ?? 0;
        if (d + r === 0) continue;
        const rate = (r / (d + r)) * 100;
        if (op === "gte" ? rate >= n : rate <= n) out.add(id);
      }
      return out;
    }
    case "blocked": {
      const rows = await prisma.customer.findMany({
        where: { ...LIVE, blocked: value as boolean },
        select: { id: true },
      });
      return new Set(rows.map((r) => r.id));
    }
    case "hasEmail": {
      const rows = await prisma.customer.findMany({
        where: LIVE,
        select: { id: true, email: true },
      });
      const out = new Set<string>();
      for (const r of rows) {
        if ((r.email?.trim() ?? "") !== "" === (value as boolean)) out.add(r.id);
      }
      return out;
    }
    case "hasPhone": {
      const rows = await prisma.customer.findMany({
        where: LIVE,
        select: { id: true, phone: true },
      });
      const out = new Set<string>();
      for (const r of rows) {
        if (REAL_BD_PHONE.test(r.phone) === (value as boolean)) out.add(r.id);
      }
      return out;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Resolution                                                          */
/* ------------------------------------------------------------------ */

export interface ResolveSegmentOptions {
  /** When set, apply consent + reachability + never-blocked filtering. */
  channel?: ConsentChannel;
}

/**
 * Resolve rules to customer ids. Throws on invalid rules — callers at
 * API boundaries run validateRules first and answer 400.
 */
export async function resolveSegmentCustomerIds(
  rulesInput: SegmentRules,
  opts: ResolveSegmentOptions = {},
): Promise<string[]> {
  const validated = validateRules(rulesInput);
  if (!validated.ok) {
    throw new Error(`Invalid segment rules: ${validated.errors.join("; ")}`);
  }
  const rules = validated.rules;
  const live = await liveCustomerIds();

  let result: Set<string>;
  if (rules.conditions.length === 0) {
    result = new Set(live);
  } else {
    const sets = await Promise.all(rules.conditions.map((c) => conditionIds(c, live)));
    if (rules.match === "all") {
      result = new Set(sets[0]);
      for (const set of sets.slice(1)) {
        for (const id of result) if (!set.has(id)) result.delete(id);
      }
    } else {
      result = new Set<string>();
      for (const set of sets) for (const id of set) result.add(id);
      for (const id of result) if (!live.has(id)) result.delete(id);
    }
  }

  const explicitlyIncludesBlocked = rules.conditions.some(
    (c) => c.field === "blocked" && c.value === true,
  );
  if (opts.channel || !explicitlyIncludesBlocked) {
    const blockedRows = await prisma.customer.findMany({
      where: { ...LIVE, blocked: true },
      select: { id: true },
    });
    for (const r of blockedRows) result.delete(r.id);
  }

  if (opts.channel) {
    const channel = opts.channel;
    const consentWhere =
      channel === "sms"
        ? { marketingConsentSms: true }
        : channel === "email"
          ? { marketingConsentEmail: true }
          : channel === "whatsapp"
            ? { marketingConsentWhatsapp: true }
            : { marketingConsentPush: true };
    const rows = await prisma.customer.findMany({
      where: { ...LIVE, blocked: false, ...consentWhere },
      select: { id: true, phone: true, email: true },
    });
    const reachable = new Set<string>();
    for (const r of rows) {
      if (channel === "sms" || channel === "whatsapp") {
        if (!REAL_BD_PHONE.test(r.phone)) continue;
      } else if (channel === "email") {
        if ((r.email?.trim() ?? "") === "") continue;
      }
      reachable.add(r.id);
    }
    for (const id of result) if (!reachable.has(id)) result.delete(id);
  }

  return [...result];
}

export async function countSegment(
  rules: SegmentRules,
  opts: ResolveSegmentOptions = {},
): Promise<number> {
  return (await resolveSegmentCustomerIds(rules, opts)).length;
}

export interface SegmentPreviewSample {
  id: string;
  name: string;
  /** Always masked — segment preview never exposes a full phone. */
  phoneMasked: string;
  hasEmail: boolean;
  blocked: boolean;
}

export interface SegmentPreview {
  count: number;
  sample: SegmentPreviewSample[];
  /** Consented-and-reachable counts per channel within the segment. */
  channelCounts: Record<ConsentChannel, number>;
}

/** Count + masked sample + per-channel reachable counts, without saving. */
export async function previewSegment(
  rules: SegmentRules,
  limit = 10,
): Promise<SegmentPreview> {
  const ids = await resolveSegmentCustomerIds(rules);
  const cappedLimit = Math.min(Math.max(Math.floor(limit) || 0, 0), 50);
  const [sampleRows, channelCounts] = await Promise.all([
    cappedLimit > 0 && ids.length > 0
      ? prisma.customer.findMany({
          where: { id: { in: ids.slice(0, cappedLimit) } },
          select: { id: true, name: true, phone: true, email: true, blocked: true },
        })
      : Promise.resolve([]),
    (async (): Promise<Record<ConsentChannel, number>> => {
      const counts: Record<ConsentChannel, number> = {
        sms: 0,
        email: 0,
        whatsapp: 0,
        push: 0,
      };
      if (ids.length === 0) return counts;
      const rows = await prisma.customer.findMany({
        where: { id: { in: ids }, blocked: false },
        select: {
          phone: true,
          email: true,
          marketingConsentSms: true,
          marketingConsentEmail: true,
          marketingConsentWhatsapp: true,
          marketingConsentPush: true,
        },
      });
      for (const r of rows) {
        const realPhone = REAL_BD_PHONE.test(r.phone);
        if (r.marketingConsentSms && realPhone) counts.sms += 1;
        if (r.marketingConsentWhatsapp && realPhone) counts.whatsapp += 1;
        if (r.marketingConsentEmail && (r.email?.trim() ?? "") !== "") counts.email += 1;
        if (r.marketingConsentPush) counts.push += 1;
      }
      return counts;
    })(),
  ]);
  // Preserve resolution order for the sample.
  const byId = new Map(sampleRows.map((r) => [r.id, r]));
  const sample = ids
    .slice(0, cappedLimit)
    .map((id) => byId.get(id))
    .filter((r): r is NonNullable<typeof r> => r !== undefined)
    .map((r) => ({
      id: r.id,
      name: r.name,
      phoneMasked: REAL_BD_PHONE.test(r.phone) ? maskPhone(r.phone) : "—",
      hasEmail: (r.email?.trim() ?? "") !== "",
      blocked: r.blocked,
    }));
  return { count: ids.length, sample, channelCounts };
}
