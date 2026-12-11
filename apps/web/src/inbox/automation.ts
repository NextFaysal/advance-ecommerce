/**
 * Inbox automation (W5, 2026-12-11 inbox programme) — quick replies +
 * auto-reply rules/engine. Audit: inbox-fcommerce-audit-2026-12-11.md
 * gaps 8 + 11 (no auto-reply/away/keyword; quick replies hardcoded
 * with a baked-in 60/120 delivery charge).
 *
 * WHAT THIS IS
 * - Editable quick replies (InboxQuickReply) for the composer. Bodies
 *   may carry {{insideDhaka}} / {{outsideDhaka}} placeholders, resolved
 *   SERVER-SIDE at list time from the live shipping Settings
 *   (src/checkout/shipping.ts loadShippingRates) — the charge a
 *   customer is quoted can never drift from what checkout charges,
 *   and no rate is ever hardcoded here. The stored body keeps the
 *   placeholder, so a rate change needs no template edit.
 * - Auto-reply rules (InboxAutoReplyRule): WELCOME (first message),
 *   AWAY (outside working hours, Asia/Dhaka), KEYWORD (bn/en contains).
 *   evaluateAutoReply() is pure; maybeAutoReply() is the hook the
 *   webhook coordinator calls after a non-duplicate inbound ingest.
 *
 * GATING (all server-side, fail-closed, in this order):
 *   1. feature flag module.f_commerce, and
 *   2. Settings f_commerce.auto_reply_enabled === "true" (default OFF).
 * Working hours come from f_commerce.working_start_hour /
 * f_commerce.working_end_hour (defaults 9 / 21, Asia/Dhaka); a rule's
 * own startHour/endHour override them for that rule (AWAY) or bound
 * when it may fire (WELCOME/KEYWORD).
 *
 * HONESTY CONTRACT (mirrors src/inbox/send.ts): an auto-reply row is
 * persisted (kind=AUTO_REPLY, metaJson naming the rule) ONLY after the
 * channel provider accepted the message and returned a platform id.
 * Send failure / unconfigured channel => nothing persisted, outcome
 * { status: "failed" } returned and logged — never a fake "sent"
 * bubble, never a queued intent pretending to be a reply. This module
 * NEVER creates an order and never invents a price/charge: rule text
 * is merchant-authored, delivery numbers come from Settings.
 *
 * COOLDOWN: per conversation, per rule — a rule does not fire again
 * until cooldownHours have passed since the last persisted AUTO_REPLY
 * in that conversation (any rule; the timestamp is read from the
 * thread, so it survives restarts/instances). Callers must invoke the
 * hook once per non-duplicate ingest; two truly simultaneous webhooks
 * for one conversation can still both pass the cooldown read (no lock
 * is taken) — Meta retries are deduped upstream by ingest, so this is
 * a narrow, documented race, not a retry storm.
 *
 * WIRING (coordinator, meta-channels.ts is NOT touched by W5):
 * after ingestInboundMessage() returns duplicate=false for a MESSAGE
 * conversation (not comments — private-reply semantics differ), call
 *   await maybeAutoReply({ conversation, inboundText, isFirstMessage })
 * where isFirstMessage = the conversation had no prior INBOUND
 * message (e.g. messages.length === 1 after ingest, or a fresh
 * conversation row). Fire-and-forget is safe: the hook never throws.
 */
import { loadShippingRates } from "../checkout/shipping";
import { getSetting } from "../lib/settings";
import { demoInboxFlags, isInboxEnabled } from "./flags";
import type { Conversation, InboxChannel } from "./types";

/* ------------------------------------------------------------------ */
/* Settings keys                                                       */
/* ------------------------------------------------------------------ */

export const AUTO_REPLY_SETTING_KEY = "f_commerce.auto_reply_enabled";
export const WORKING_START_HOUR_KEY = "f_commerce.working_start_hour";
export const WORKING_END_HOUR_KEY = "f_commerce.working_end_hour";
export const DEFAULT_WORKING_START_HOUR = 9;
export const DEFAULT_WORKING_END_HOUR = 21;

/* ------------------------------------------------------------------ */
/* Row shapes (plain objects; DB rows map 1:1)                         */
/* ------------------------------------------------------------------ */

export interface QuickReplyRow {
  id: string;
  titleBn: string;
  titleEn: string;
  bodyBn: string;
  bodyEn: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Quick reply as served to the composer: placeholders already resolved. */
export interface QuickReplyView extends QuickReplyRow {
  /** bodyBn with {{insideDhaka}}/{{outsideDhaka}} resolved from Settings. */
  resolvedBodyBn: string;
  resolvedBodyEn: string;
}

export type AutoReplyRuleKind = "WELCOME" | "AWAY" | "KEYWORD";
export const AUTO_REPLY_RULE_KINDS: readonly AutoReplyRuleKind[] = [
  "WELCOME",
  "AWAY",
  "KEYWORD",
];

export interface AutoReplyRuleRow {
  id: string;
  kind: AutoReplyRuleKind;
  keywords: string[];
  replyBn: string;
  replyEn: string;
  /** Empty = all channels. */
  channels: string[];
  startHour: number | null;
  endHour: number | null;
  cooldownHours: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/* Delivery-charge placeholders (pure)                                 */
/* ------------------------------------------------------------------ */

export interface DeliveryChargeRates {
  insideDhakaPoisha: number;
  outsideDhakaPoisha: number;
}

/** Chat-friendly taka: 6000 -> "৳60", 6050 -> "৳60.50", 0 -> "৳0". */
export function formatTakaForChat(poisha: number): string {
  const safe = Number.isFinite(poisha) && poisha > 0 ? Math.floor(poisha) : 0;
  const taka = Math.floor(safe / 100);
  const remainder = safe % 100;
  const grouped = taka.toLocaleString("en-IN");
  return remainder === 0
    ? `৳${grouped}`
    : `৳${grouped}.${String(remainder).padStart(2, "0")}`;
}

/**
 * Resolve {{insideDhaka}} / {{outsideDhaka}} (whitespace-tolerant)
 * from the given rates. Unknown placeholders are left untouched so a
 * merchant typo is visible in the composer instead of silently eaten.
 */
export function resolveQuickReplyPlaceholders(
  body: string,
  rates: DeliveryChargeRates,
): string {
  return body
    .replace(/\{\{\s*insideDhaka\s*\}\}/g, formatTakaForChat(rates.insideDhakaPoisha))
    .replace(/\{\{\s*outsideDhaka\s*\}\}/g, formatTakaForChat(rates.outsideDhakaPoisha));
}

/* ------------------------------------------------------------------ */
/* Seed defaults (quick replies) + rule templates                      */
/* ------------------------------------------------------------------ */

export interface QuickReplyInput {
  titleBn: string;
  titleEn: string;
  bodyBn: string;
  bodyEn: string;
  sortOrder?: number;
  isActive?: boolean;
}

/**
 * Seeded on first list when the table is empty, so the composer is
 * useful before the merchant edits anything. The delivery body uses
 * placeholders — NEVER a literal charge (audit gap 11).
 */
export const DEFAULT_QUICK_REPLIES: readonly QuickReplyInput[] = [
  {
    titleBn: "স্বাগতম",
    titleEn: "Welcome",
    bodyBn: "আসসালামু আলাইকুম! আমাদের পেজে মেসেজ করার জন্য ধন্যবাদ। কীভাবে সাহায্য করতে পারি?",
    bodyEn: "Hello! Thanks for messaging our page. How can we help you?",
    sortOrder: 0,
  },
  {
    titleBn: "দাম জানতে চাইলে",
    titleEn: "Price",
    bodyBn: "কোন পণ্যটির দাম জানতে চান, অনুগ্রহ করে পণ্যের নাম বা ছবি পাঠান — আমরা দাম জানিয়ে দিচ্ছি।",
    bodyEn: "Please send the product name or a photo of the item you are asking about — we will share the price right away.",
    sortOrder: 1,
  },
  {
    titleBn: "ডেলিভারি চার্জ",
    titleEn: "Delivery charge",
    bodyBn: "আমাদের ডেলিভারি চার্জ: ঢাকার ভেতরে {{insideDhaka}}, ঢাকার বাইরে {{outsideDhaka}}। ক্যাশ অন ডেলিভারি সুবিধা আছে।",
    bodyEn: "Our delivery charge: {{insideDhaka}} inside Dhaka, {{outsideDhaka}} outside Dhaka. Cash on delivery is available.",
    sortOrder: 2,
  },
  {
    titleBn: "অর্ডার নিশ্চিতকরণ",
    titleEn: "Order confirmation",
    bodyBn: "অর্ডারটি নিশ্চিত করতে অনুগ্রহ করে আপনার নাম, মোবাইল নম্বর এবং সম্পূর্ণ ঠিকানা পাঠান।",
    bodyEn: "To confirm your order, please send your name, mobile number and full address.",
    sortOrder: 3,
  },
];

export interface AutoReplyRuleInput {
  kind: AutoReplyRuleKind;
  keywords?: string[];
  replyBn: string;
  replyEn: string;
  channels?: string[];
  startHour?: number | null;
  endHour?: number | null;
  cooldownHours?: number;
  isActive?: boolean;
}

/**
 * Starter rule templates the UI can offer for one-click creation.
 * Deliberately NOT auto-seeded: deleting every rule must stay deleted
 * (no resurrection on the next list/message). The master setting is
 * OFF by default, so creating these changes nothing until enabled.
 */
export const DEFAULT_AUTO_REPLY_RULE_TEMPLATES: readonly AutoReplyRuleInput[] = [
  {
    kind: "WELCOME",
    replyBn: "আসসালামু আলাইকুম! মেসেজ করার জন্য ধন্যবাদ। আমরা শীঘ্রই উত্তর দিচ্ছি। কোন পণ্যটি সম্পর্কে জানতে চান?",
    replyEn: "Hello! Thanks for messaging us. We will reply shortly. Which product would you like to know about?",
    cooldownHours: 24,
  },
  {
    kind: "AWAY",
    replyBn: "ধন্যবাদ মেসেজ করার জন্য। এই মুহূর্তে আমরা অফলাইনে আছি — কাজের সময়ে (সকাল ৯টা–রাত ৯টা) উত্তর দেব ইনশাআল্লাহ।",
    replyEn: "Thanks for your message. We are offline right now and will reply during working hours (9am-9pm).",
    cooldownHours: 12,
  },
  {
    kind: "KEYWORD",
    keywords: ["দাম", "কত", "price", "dam", "koto"],
    replyBn: "কোন পণ্যটির দাম জানতে চান, অনুগ্রহ করে পণ্যের নাম বা ছবি পাঠান — আমরা দাম জানিয়ে দিচ্ছি।",
    replyEn: "Please send the product name or a photo — we will share the price right away.",
    cooldownHours: 6,
  },
  {
    kind: "KEYWORD",
    keywords: ["ডেলিভারি", "delivery", "charge", "চার্জ"],
    replyBn: "ডেলিভারি চার্জ: ঢাকার ভেতরে {{insideDhaka}}, ঢাকার বাইরে {{outsideDhaka}}। ক্যাশ অন ডেলিভারি সুবিধা আছে।",
    replyEn: "Delivery charge: {{insideDhaka}} inside Dhaka, {{outsideDhaka}} outside Dhaka. Cash on delivery is available.",
    cooldownHours: 6,
  },
];

/* ------------------------------------------------------------------ */
/* Working hours (Asia/Dhaka) — pure                                   */
/* ------------------------------------------------------------------ */

/** Hour of day (0-23) in Asia/Dhaka for an instant. */
export function dhakaHour(now: Date): number {
  const part = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    hour: "numeric",
    hourCycle: "h23",
  })
    .formatToParts(now)
    .find((p) => p.type === "hour");
  const hour = Number.parseInt(part?.value ?? "", 10);
  return Number.isFinite(hour) ? hour % 24 : 0;
}

/**
 * [start, end) in Dhaka hours; wraps past midnight when start > end
 * (e.g. 21 -> 2 is a night shop). start === end means open 24h.
 * Boundary rule: the start hour is open, the end hour is closed —
 * 21:00 with end 21 is already away time.
 */
export function isWithinWorkingHours(
  hour: number,
  startHour: number,
  endHour: number,
): boolean {
  const h = ((hour % 24) + 24) % 24;
  const start = ((startHour % 24) + 24) % 24;
  const end = ((endHour % 24) + 24) % 24;
  if (start === end) return true;
  if (start < end) return h >= start && h < end;
  return h >= start || h < end;
}

function parseHourSetting(raw: string | null, fallback: number): number {
  if (raw === null) return fallback;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n >= 0 && n <= 23 ? n : fallback;
}

/* ------------------------------------------------------------------ */
/* Keyword matching (pure)                                             */
/* ------------------------------------------------------------------ */

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";

export function normalizeForKeywordMatch(text: string): string {
  return text
    .replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)))
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * One keyword against normalized text. Latin keywords match on token
 * boundaries ("dam" must not fire inside "damage"); Bangla keywords
 * match as substrings because suffixes attach to the stem
 * ("দামটা", "ডেলিভারিতে" should still fire).
 */
export function keywordMatches(normalizedText: string, keyword: string): boolean {
  const kw = normalizeForKeywordMatch(keyword);
  if (!kw) return false;
  if (/^[a-z0-9][a-z0-9 ]*$/.test(kw)) {
    return new RegExp(`(^|[^a-z0-9])${escapeRegExp(kw)}([^a-z0-9]|$)`).test(
      normalizedText,
    );
  }
  return normalizedText.includes(kw);
}

/* ------------------------------------------------------------------ */
/* Rule evaluation (pure)                                              */
/* ------------------------------------------------------------------ */

export interface EvaluateAutoReplyInput {
  rules: readonly AutoReplyRuleRow[];
  channel: InboxChannel;
  /** The inbound message text that just arrived. */
  text: string;
  isFirstMessage: boolean;
  /** Dhaka hour 0-23 — pass dhakaHour(now); explicit for testability. */
  nowDhakaHour: number;
  /** Instant for cooldown math. Default: now. */
  now?: Date;
  /** When the last AUTO_REPLY was persisted in this conversation. */
  lastAutoReplyAt?: Date | string | null;
  workingStartHour: number;
  workingEndHour: number;
  /** Reply language. Default "bn" (store default); both texts returned. */
  locale?: "bn" | "en";
  /** For {{insideDhaka}} placeholders inside rule replies, if known. */
  deliveryRates?: DeliveryChargeRates;
}

export interface AutoReplyMatch {
  ruleId: string;
  kind: AutoReplyRuleKind;
  replyBn: string;
  replyEn: string;
  /** replyBn/replyEn per locale, placeholders resolved when rates given. */
  replyText: string;
  matchedKeyword?: string;
}

/**
 * Priority: AWAY (outside working hours — the customer most needs to
 * know nobody is there) > KEYWORD (a specific question beats the
 * generic greeting) > WELCOME (first message, in hours, no keyword).
 * A rule is skipped when inactive, channel-filtered out, outside its
 * own hour window (WELCOME/KEYWORD), or still in cooldown; the next
 * candidate in priority order is then considered.
 */
export function evaluateAutoReply(
  input: EvaluateAutoReplyInput,
): AutoReplyMatch | null {
  const now = input.now ?? new Date();
  const lastAt = input.lastAutoReplyAt
    ? new Date(input.lastAutoReplyAt).getTime()
    : null;
  const normalizedText = normalizeForKeywordMatch(input.text ?? "");

  const inCooldown = (rule: AutoReplyRuleRow): boolean => {
    if (lastAt === null || !Number.isFinite(lastAt)) return false;
    if (rule.cooldownHours <= 0) return false;
    return now.getTime() - lastAt < rule.cooldownHours * 3_600_000;
  };
  const channelOk = (rule: AutoReplyRuleRow): boolean =>
    rule.channels.length === 0 || rule.channels.includes(input.channel);
  const ruleWindow = (rule: AutoReplyRuleRow): { start: number; end: number } => ({
    start: rule.startHour ?? input.workingStartHour,
    end: rule.endHour ?? input.workingEndHour,
  });

  const candidates: { rule: AutoReplyRuleRow; matchedKeyword?: string }[] = [];
  const active = input.rules.filter((r) => r.isActive && channelOk(r));

  for (const rule of active) {
    if (rule.kind !== "AWAY") continue;
    const { start, end } = ruleWindow(rule);
    if (!isWithinWorkingHours(input.nowDhakaHour, start, end)) {
      candidates.push({ rule });
    }
  }
  for (const rule of active) {
    if (rule.kind !== "KEYWORD") continue;
    // A keyword rule with its own window only fires inside it.
    if (
      (rule.startHour !== null || rule.endHour !== null) &&
      !isWithinWorkingHours(input.nowDhakaHour, ruleWindow(rule).start, ruleWindow(rule).end)
    ) {
      continue;
    }
    const matchedKeyword = rule.keywords.find((kw) =>
      keywordMatches(normalizedText, kw),
    );
    if (matchedKeyword) candidates.push({ rule, matchedKeyword });
  }
  if (input.isFirstMessage) {
    for (const rule of active) {
      if (rule.kind !== "WELCOME") continue;
      if (
        (rule.startHour !== null || rule.endHour !== null) &&
        !isWithinWorkingHours(input.nowDhakaHour, ruleWindow(rule).start, ruleWindow(rule).end)
      ) {
        continue;
      }
      candidates.push({ rule });
    }
  }

  for (const { rule, matchedKeyword } of candidates) {
    if (inCooldown(rule)) continue;
    const resolve = (body: string): string =>
      input.deliveryRates
        ? resolveQuickReplyPlaceholders(body, input.deliveryRates)
        : body;
    const replyBn = resolve(rule.replyBn);
    const replyEn = resolve(rule.replyEn);
    return {
      ruleId: rule.id,
      kind: rule.kind,
      replyBn,
      replyEn,
      replyText: input.locale === "en" ? replyEn : replyBn,
      ...(matchedKeyword ? { matchedKeyword } : {}),
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* DB service (quick replies + rules CRUD)                             */
/* ------------------------------------------------------------------ */

async function db() {
  const { prisma } = await import("@advance-ecommerce/db");
  return prisma;
}

type QuickReplyDbRow = {
  id: string;
  titleBn: string;
  titleEn: string;
  bodyBn: string;
  bodyEn: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

function toQuickReplyRow(row: QuickReplyDbRow): QuickReplyRow {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

type AutoReplyRuleDbRow = Omit<
  AutoReplyRuleRow,
  "kind" | "createdAt" | "updatedAt"
> & { kind: string; createdAt: Date; updatedAt: Date };

function toRuleRow(row: AutoReplyRuleDbRow): AutoReplyRuleRow {
  return {
    ...row,
    kind: row.kind as AutoReplyRuleKind,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Seed the default quick replies iff the table is completely empty. */
export async function ensureDefaultQuickReplies(): Promise<void> {
  const prisma = await db();
  const count = await prisma.inboxQuickReply.count();
  if (count > 0) return;
  await prisma.inboxQuickReply.createMany({
    data: DEFAULT_QUICK_REPLIES.map((q) => ({
      titleBn: q.titleBn,
      titleEn: q.titleEn,
      bodyBn: q.bodyBn,
      bodyEn: q.bodyEn,
      sortOrder: q.sortOrder ?? 0,
      isActive: q.isActive ?? true,
    })),
  });
}

export async function listQuickReplies(opts?: {
  includeInactive?: boolean;
  /** Injectable for tests; default = live shipping Settings. */
  deliveryRates?: DeliveryChargeRates;
}): Promise<QuickReplyView[]> {
  await ensureDefaultQuickReplies();
  const prisma = await db();
  const [rows, rates] = await Promise.all([
    prisma.inboxQuickReply.findMany({
      where: opts?.includeInactive ? {} : { isActive: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    opts?.deliveryRates
      ? Promise.resolve(opts.deliveryRates)
      : loadShippingRates().then((r) => ({
          insideDhakaPoisha: r.insideDhakaPoisha,
          outsideDhakaPoisha: r.outsideDhakaPoisha,
        })),
  ]);
  return rows.map((row) => {
    const base = toQuickReplyRow(row);
    return {
      ...base,
      resolvedBodyBn: resolveQuickReplyPlaceholders(base.bodyBn, rates),
      resolvedBodyEn: resolveQuickReplyPlaceholders(base.bodyEn, rates),
    };
  });
}

export async function createQuickReply(
  input: QuickReplyInput,
): Promise<QuickReplyRow> {
  const prisma = await db();
  const row = await prisma.inboxQuickReply.create({
    data: {
      titleBn: input.titleBn,
      titleEn: input.titleEn,
      bodyBn: input.bodyBn,
      bodyEn: input.bodyEn,
      sortOrder: input.sortOrder ?? 0,
      isActive: input.isActive ?? true,
    },
  });
  return toQuickReplyRow(row);
}

export async function updateQuickReply(
  id: string,
  patch: Partial<QuickReplyInput>,
): Promise<QuickReplyRow | null> {
  const prisma = await db();
  const existing = await prisma.inboxQuickReply.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!existing) return null;
  const row = await prisma.inboxQuickReply.update({
    where: { id },
    data: {
      ...(patch.titleBn !== undefined ? { titleBn: patch.titleBn } : {}),
      ...(patch.titleEn !== undefined ? { titleEn: patch.titleEn } : {}),
      ...(patch.bodyBn !== undefined ? { bodyBn: patch.bodyBn } : {}),
      ...(patch.bodyEn !== undefined ? { bodyEn: patch.bodyEn } : {}),
      ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
    },
  });
  return toQuickReplyRow(row);
}

export async function deleteQuickReply(id: string): Promise<boolean> {
  const prisma = await db();
  const existing = await prisma.inboxQuickReply.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!existing) return false;
  await prisma.inboxQuickReply.delete({ where: { id } });
  return true;
}

export async function listAutoReplyRules(opts?: {
  includeInactive?: boolean;
}): Promise<AutoReplyRuleRow[]> {
  const prisma = await db();
  const rows = await prisma.inboxAutoReplyRule.findMany({
    where: opts?.includeInactive ? {} : { isActive: true },
    orderBy: [{ createdAt: "asc" }],
  });
  return rows.map(toRuleRow);
}

export async function createAutoReplyRule(
  input: AutoReplyRuleInput,
): Promise<AutoReplyRuleRow> {
  const prisma = await db();
  const row = await prisma.inboxAutoReplyRule.create({
    data: {
      kind: input.kind,
      keywords: input.keywords ?? [],
      replyBn: input.replyBn,
      replyEn: input.replyEn,
      channels: input.channels ?? [],
      startHour: input.startHour ?? null,
      endHour: input.endHour ?? null,
      cooldownHours: input.cooldownHours ?? 24,
      isActive: input.isActive ?? true,
    },
  });
  return toRuleRow(row);
}

export async function updateAutoReplyRule(
  id: string,
  patch: Partial<AutoReplyRuleInput>,
): Promise<AutoReplyRuleRow | null> {
  const prisma = await db();
  const existing = await prisma.inboxAutoReplyRule.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!existing) return null;
  const row = await prisma.inboxAutoReplyRule.update({
    where: { id },
    data: {
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.keywords !== undefined ? { keywords: patch.keywords } : {}),
      ...(patch.replyBn !== undefined ? { replyBn: patch.replyBn } : {}),
      ...(patch.replyEn !== undefined ? { replyEn: patch.replyEn } : {}),
      ...(patch.channels !== undefined ? { channels: patch.channels } : {}),
      ...(patch.startHour !== undefined ? { startHour: patch.startHour } : {}),
      ...(patch.endHour !== undefined ? { endHour: patch.endHour } : {}),
      ...(patch.cooldownHours !== undefined
        ? { cooldownHours: patch.cooldownHours }
        : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
    },
  });
  return toRuleRow(row);
}

export async function deleteAutoReplyRule(id: string): Promise<boolean> {
  const prisma = await db();
  const existing = await prisma.inboxAutoReplyRule.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!existing) return false;
  await prisma.inboxAutoReplyRule.delete({ where: { id } });
  return true;
}

/* ------------------------------------------------------------------ */
/* maybeAutoReply — the webhook hook                                   */
/* ------------------------------------------------------------------ */

export interface AutoReplyHookInput {
  conversation: Conversation;
  inboundText: string;
  isFirstMessage: boolean;
  now?: Date;
  locale?: "bn" | "en";
}

export interface AutoReplyDeps {
  isModuleEnabled?: () => boolean;
  getSetting?: (key: string) => Promise<string | null>;
  loadRules?: () => Promise<AutoReplyRuleRow[]>;
  /** Last persisted AUTO_REPLY instant for the conversation, or null. */
  lastAutoReplyAt?: (conversationId: string) => Promise<Date | null>;
  /**
   * Raw channel send (NO persistence — maybeAutoReply persists after
   * success so kind=AUTO_REPLY + rule meta land on the row). Default:
   * resolveMetaChannel + sendMetaTextMessage from ./send, which throw
   * MetaSendError on unconfigured/rejected — the honest failure path.
   * Injecting sendStaffReply here would double-persist; do not.
   */
  sendText?: (
    conversation: Conversation,
    text: string,
  ) => Promise<{ platformMessageId: string }>;
  /** Persist AFTER provider success. Default: prisma kind=AUTO_REPLY. */
  persistAutoReply?: (input: {
    conversation: Conversation;
    text: string;
    platformMessageId: string;
    match: AutoReplyMatch;
  }) => Promise<{ messageId: string }>;
  loadDeliveryRates?: () => Promise<DeliveryChargeRates>;
  log?: (message: string) => void;
}

export type AutoReplyOutcome =
  | { status: "disabled"; reason: "FEATURE_LOCKED" | "AUTO_REPLY_DISABLED" }
  | { status: "no_match" }
  | {
      status: "sent";
      ruleId: string;
      kind: AutoReplyRuleKind;
      messageId: string;
      platformMessageId: string;
    }
  | {
      /** Provider accepted but the local row failed — do NOT resend. */
      status: "sent_unrecorded";
      ruleId: string;
      kind: AutoReplyRuleKind;
      platformMessageId: string;
      error: string;
    }
  | { status: "failed"; ruleId: string; kind: AutoReplyRuleKind; error: string };

async function defaultSendText(
  conversation: Conversation,
  text: string,
): Promise<{ platformMessageId: string }> {
  const { resolveMetaChannel, sendMetaTextMessage } = await import("./send");
  const resolved = await resolveMetaChannel(conversation.channel);
  return sendMetaTextMessage({
    resolved,
    recipientId: conversation.externalThreadId,
    text,
  });
}

async function defaultLastAutoReplyAt(
  conversationId: string,
): Promise<Date | null> {
  const prisma = await db();
  const row = await prisma.inboxMessage.findFirst({
    where: { conversationId, direction: "OUTBOUND", kind: "AUTO_REPLY" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return row?.createdAt ?? null;
}

async function defaultPersistAutoReply(input: {
  conversation: Conversation;
  text: string;
  platformMessageId: string;
  match: AutoReplyMatch;
}): Promise<{ messageId: string }> {
  const prisma = await db();
  const created = await prisma.inboxMessage.create({
    data: {
      conversationId: input.conversation.id,
      channel: input.conversation.channel,
      externalMessageId: input.platformMessageId,
      direction: "OUTBOUND",
      kind: "AUTO_REPLY",
      body: input.text,
      deliveryStatus: "SENT",
      metaJson: {
        autoReply: true,
        ruleId: input.match.ruleId,
        ruleKind: input.match.kind,
        ...(input.match.matchedKeyword
          ? { matchedKeyword: input.match.matchedKeyword }
          : {}),
      },
    },
  });
  await prisma.inboxConversation
    .update({
      where: { id: input.conversation.id },
      data: { lastMessageAt: created.createdAt },
    })
    .catch(() => {});
  return { messageId: created.id };
}

/**
 * HOOK for the webhook coordinator — see the wiring note in the file
 * header. Never throws; never creates an order; sends at most one
 * message per call. Signature:
 *   maybeAutoReply(
 *     input: { conversation: Conversation; inboundText: string;
 *              isFirstMessage: boolean; now?: Date; locale?: "bn"|"en" },
 *     deps?: AutoReplyDeps,
 *   ): Promise<AutoReplyOutcome>
 */
export async function maybeAutoReply(
  input: AutoReplyHookInput,
  deps: AutoReplyDeps = {},
): Promise<AutoReplyOutcome> {
  const log = deps.log ?? ((m: string) => console.error(m));
  try {
    const moduleEnabled =
      deps.isModuleEnabled ?? (() => isInboxEnabled(demoInboxFlags));
    if (!moduleEnabled()) return { status: "disabled", reason: "FEATURE_LOCKED" };

    const readSetting = deps.getSetting ?? getSetting;
    const [enabledRaw, startRaw, endRaw] = await Promise.all([
      readSetting(AUTO_REPLY_SETTING_KEY).catch(() => null),
      readSetting(WORKING_START_HOUR_KEY).catch(() => null),
      readSetting(WORKING_END_HOUR_KEY).catch(() => null),
    ]);
    if (enabledRaw !== "true") {
      return { status: "disabled", reason: "AUTO_REPLY_DISABLED" };
    }

    const rules = await (deps.loadRules ?? (() => listAutoReplyRules()))();
    if (rules.length === 0) return { status: "no_match" };

    const now = input.now ?? new Date();
    const [lastAutoReplyAt, deliveryRates] = await Promise.all([
      (deps.lastAutoReplyAt ?? defaultLastAutoReplyAt)(input.conversation.id),
      (deps.loadDeliveryRates ??
        (async () => {
          const r = await loadShippingRates();
          return {
            insideDhakaPoisha: r.insideDhakaPoisha,
            outsideDhakaPoisha: r.outsideDhakaPoisha,
          };
        }))().catch(() => undefined),
    ]);

    const match = evaluateAutoReply({
      rules,
      channel: input.conversation.channel,
      text: input.inboundText,
      isFirstMessage: input.isFirstMessage,
      nowDhakaHour: dhakaHour(now),
      now,
      lastAutoReplyAt,
      workingStartHour: parseHourSetting(startRaw, DEFAULT_WORKING_START_HOUR),
      workingEndHour: parseHourSetting(endRaw, DEFAULT_WORKING_END_HOUR),
      locale: input.locale,
      deliveryRates,
    });
    if (!match) return { status: "no_match" };

    let platformMessageId: string;
    try {
      const sent = await (deps.sendText ?? defaultSendText)(
        input.conversation,
        match.replyText,
      );
      platformMessageId = sent.platformMessageId;
    } catch (err) {
      // Honest failure: nothing persisted, staff see no fake bubble.
      const error = err instanceof Error ? err.message : "Auto-reply send failed.";
      log(
        `[inbox-automation] auto-reply send failed rule=${match.ruleId} kind=${match.kind} conversation=${input.conversation.id}: ${error}`,
      );
      return { status: "failed", ruleId: match.ruleId, kind: match.kind, error };
    }

    try {
      const { messageId } = await (deps.persistAutoReply ?? defaultPersistAutoReply)({
        conversation: input.conversation,
        text: match.replyText,
        platformMessageId,
        match,
      });
      return {
        status: "sent",
        ruleId: match.ruleId,
        kind: match.kind,
        messageId,
        platformMessageId,
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : "Persist failed.";
      log(
        `[inbox-automation] auto-reply SENT but not recorded rule=${match.ruleId} conversation=${input.conversation.id}: ${error}`,
      );
      return {
        status: "sent_unrecorded",
        ruleId: match.ruleId,
        kind: match.kind,
        platformMessageId,
        error,
      };
    }
  } catch (err) {
    // The hook must never break webhook ingestion.
    const error = err instanceof Error ? err.message : "Auto-reply failed.";
    log(`[inbox-automation] maybeAutoReply error: ${error}`);
    return { status: "failed", ruleId: "", kind: "KEYWORD", error };
  }
}
