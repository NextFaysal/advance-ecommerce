/**
 * Lifecycle automation — CRM programme W6 (audit §8: "no time-based
 * triggers, no rules seeded, Vercel-only install silently dead").
 *
 * Two halves:
 *
 * 1. SEEDED RULES. Five lifecycle rules (welcome, post-purchase
 *    review request, win-back, birthday, abandoned-cart recovery)
 *    are created exactly once per install by ensureSeededRules(),
 *    keyed on AutomationRule.seededKey (@unique). They ship OFF —
 *    a merchant enables each with one click in Admin > Automation.
 *    Seeding NEVER overwrites a merchant edit and NEVER re-enables
 *    a rule the merchant turned off (or deleted): a seededKey match
 *    — live or soft-deleted — is a skip, full stop. ensureSeededRules
 *    runs from the automation admin API load, the lifecycle status /
 *    run-now API and the cron endpoint, so existing installs get the
 *    rules without a DB re-seed.
 *
 *    Message copy lives ON the rule actions (send_sms.message /
 *    messageEn, send_email subject+message pairs, send_whatsapp
 *    message) with {{name}} / {{store}} variables, so a merchant
 *    edit in the rule builder is the copy that actually sends.
 *    {{store}} resolves from store identity settings at send time
 *    (dynamic branding — never a hardcoded store name).
 *
 *    Event-driven seeded rules (welcome on customer.registered,
 *    review request on order DELIVERED + 3-day engine delay,
 *    abandoned on checkout.abandoned + 1-hour delay) fire through
 *    the normal producer → BullMQ worker path when Redis + worker
 *    exist. Win-back and birthday have no event trigger in the
 *    engine's enum, so their stored trigger/condition are inert
 *    (never match an event) and the sweep below is their only
 *    runner — the admin UI labels them time-based.
 *
 * 2. TIME-BASED SWEEPS. runLifecycleSweeps() is the cron / admin
 *    "Run now" entry: welcome catch-up (registrations from the
 *    last 48h the worker never saw — the Vercel-only path), review
 *    requests (delivered 3–14 days ago), win-back (segment:
 *    lastOrderWithinDays gte 60 AND orderCount gte 1), abandoned
 *    follow-up (OPEN captures idle 1–72h), birthday (delegates
 *    runBirthdayJob) and due campaigns (processDueCampaigns).
 *
 * GATING DECISIONS (stated, not implied):
 *  - Lifecycle marketing sweeps require module.automation ON *and*
 *    their seeded rule enabled. Flag OFF = they do not run.
 *  - Due campaigns + birthday are marketing core: the cron runs
 *    them regardless of module.automation (birthday stays gated by
 *    its own module.marketing_mechanics inside runBirthdayJob).
 *    When the automation module IS on, the seeded birthday rule is
 *    an additional off-switch for the birthday delegation.
 *  - Consent: review / win-back / abandoned are marketing — the
 *    channel consent flag must be ON, blocked/deleted/merged
 *    customers are skipped, every skip is logged with its reason.
 *    Welcome is a transactional account-creation notice: marketing
 *    consent is NOT required, but blocked/deleted customers and
 *    customers whose last consent change was an unsubscribe are
 *    skipped. Channel preference still honours consent first
 *    (consented SMS → consented email → email → SMS), and exactly
 *    ONE channel sends per recipient per rule.
 *  - Abandoned captures with no Customer row have no consent
 *    record, so they are skipped (no_consent) — checkout consent
 *    creates the row + flag that makes recovery sendable.
 *
 * DEDUPE: one AutomationRunLog row per recipient attempt, claimed
 * BEFORE the provider call (effect "planned"), then rewritten with
 * the real outcome. A prior applied/planned/consent-skipped log for
 * the same (rule, eventRef) inside the dedupe window suppresses a
 * re-send — this is also what stops the worker path and the sweep
 * path double-sending the same welcome/review/abandoned message.
 * Provider failures do NOT dedupe: the next sweep may retry.
 * eventRef = orderId (review), checkout id (abandoned), customerId
 * (welcome/win-back). Phones are stored masked only.
 */
import { prisma } from "@advance-ecommerce/db";
import { maskPhone } from "@advance-ecommerce/validators";
import { hasConsent, type ConsentChannel } from "@/customers/consent";
import { resolveSegmentCustomerIds } from "@/customers/segments";
import { displayStoreName } from "@/identity/types";
import { getSetting } from "@/lib/settings";
import {
  processDueCampaigns,
  sendSingleMessage,
  unreachableReason,
} from "@/marketing/bulk-send";
import { isAutomationModuleEnabled } from "./producers";
import type { AutomationAction, AutomationTrigger, ConditionNode } from "./types";

export const SEEDED_KEYS = {
  welcome: "lifecycle.welcome",
  reviewRequest: "lifecycle.review_request",
  winBack: "lifecycle.win_back",
  birthday: "lifecycle.birthday",
  abandonedRecovery: "lifecycle.abandoned_recovery",
} as const;

export type SeededKey = (typeof SEEDED_KEYS)[keyof typeof SEEDED_KEYS];

/** Short lifecycle marker stored on actions (types.ts lifecycleKey). */
const MARKER: Record<SeededKey, string> = {
  [SEEDED_KEYS.welcome]: "welcome",
  [SEEDED_KEYS.reviewRequest]: "review_request",
  [SEEDED_KEYS.winBack]: "win_back",
  [SEEDED_KEYS.birthday]: "birthday",
  [SEEDED_KEYS.abandonedRecovery]: "abandoned_recovery",
};

interface SeededRuleDef {
  seededKey: SeededKey;
  name: string;
  trigger: AutomationTrigger;
  triggerDb: string;
  conditions: ConditionNode;
  actions: AutomationAction[];
  delaySeconds: number;
  /** True when only the sweep runs it (no real event trigger). */
  timeBased: boolean;
}

const ALWAYS: ConditionNode = { kind: "condition", field: "tags", operator: "exists" };
/** Never matches an event — win-back/birthday are sweep-only. */
const NEVER: ConditionNode = {
  kind: "condition",
  field: "totalPoisha",
  operator: "lt",
  value: 0,
};

export const SEEDED_RULE_DEFS: readonly SeededRuleDef[] = [
  {
    seededKey: SEEDED_KEYS.welcome,
    name: "Welcome message / স্বাগতম বার্তা",
    trigger: "customer.registered",
    triggerDb: "CUSTOMER_REGISTERED",
    conditions: ALWAYS,
    delaySeconds: 0,
    timeBased: false,
    actions: [
      {
        type: "send_sms",
        templateKey: "lifecycle.welcome",
        lifecycleKey: "welcome",
        message:
          "স্বাগতম {{name}}! {{store}}-এ আপনার অ্যাকাউন্ট তৈরি হয়েছে। কেনাকাটা শুরু করতে আমাদের ওয়েবসাইটে যান — ধন্যবাদ!",
        messageEn:
          "Welcome {{name}}! Your {{store}} account has been created. Visit our website to start shopping — thank you!",
      },
      {
        type: "send_email",
        templateKey: "automation_notice",
        lifecycleKey: "welcome",
        subject: "{{store}}-এ স্বাগতম!",
        message:
          "স্বাগতম {{name}}!\n\n{{store}}-এ আপনার অ্যাকাউন্ট সফলভাবে তৈরি হয়েছে। কেনাকাটা শুরু করতে আমাদের ওয়েবসাইটে যান।\n\nধন্যবাদ!",
        subjectEn: "Welcome to {{store}}!",
        messageEn:
          "Welcome {{name}}!\n\nYour {{store}} account has been created successfully. Visit our website to start shopping.\n\nThank you!",
      },
    ],
  },
  {
    seededKey: SEEDED_KEYS.reviewRequest,
    name: "Review request after delivery / ডেলিভারির পর রিভিউ অনুরোধ",
    trigger: "order.status_changed",
    triggerDb: "ORDER_STATUS_CHANGED",
    conditions: { kind: "condition", field: "orderStatus", operator: "eq", value: "DELIVERED" },
    // Engine delay: the worker re-invokes 3 days after delivery;
    // the sweep is the no-worker fallback for the same window.
    delaySeconds: 3 * 24 * 3600,
    timeBased: false,
    actions: [
      {
        type: "send_sms",
        templateKey: "lifecycle.review_request",
        lifecycleKey: "review_request",
        message:
          "{{name}}, {{store}} থেকে আপনার অর্ডারটি পৌঁছেছে তো? পণ্যটি কেমন লাগলো — ওয়েবসাইটে একটি রিভিউ দিলে আমরা খুব খুশি হবো। ধন্যবাদ!",
        messageEn:
          "Hi {{name}}, hope your {{store}} order arrived well. How was the product? A quick review on our website would mean a lot — thank you!",
      },
    ],
  },
  {
    seededKey: SEEDED_KEYS.winBack,
    name: "Win-back (no order in 60 days) / ফিরিয়ে আনা (৬০ দিন অর্ডার নেই)",
    trigger: "order.created",
    triggerDb: "ORDER_CREATED",
    conditions: NEVER,
    delaySeconds: 0,
    timeBased: true,
    actions: [
      {
        type: "send_sms",
        templateKey: "lifecycle.win_back",
        lifecycleKey: "win_back",
        message:
          "{{name}}, অনেকদিন {{store}}-এ আসেননি! নতুন পণ্য এসেছে — একবার ঘুরে দেখুন, আপনার জন্য ভালো কিছু থাকতে পারে।",
        messageEn:
          "Hi {{name}}, it's been a while since your last {{store}} order! New products have arrived — take a look, something good may be waiting for you.",
      },
    ],
  },
  {
    seededKey: SEEDED_KEYS.birthday,
    name: "Birthday offer / জন্মদিনের অফার",
    trigger: "order.created",
    triggerDb: "ORDER_CREATED",
    conditions: NEVER,
    delaySeconds: 0,
    timeBased: true,
    // Marker action only: the birthday job issues the coupon and
    // sends its own copy (coupon code + percent inserted there).
    // Editing this text does not change the birthday message — the
    // admin UI says so next to the rule.
    actions: [
      {
        type: "notify_staff",
        message:
          "Birthday sweep — delegates to the birthday job (coupon + notification). This rule is the on/off switch; the message copy lives in the birthday job.",
      },
    ],
  },
  {
    seededKey: SEEDED_KEYS.abandonedRecovery,
    name: "Abandoned cart recovery / পরিত্যক্ত কার্ট ফিরিয়ে আনা",
    trigger: "checkout.abandoned",
    triggerDb: "CHECKOUT_ABANDONED",
    // gte 0, not 60: conditions evaluate at EMIT time (capture just
    // created, abandonedMinutes ~0) before the delay schedules, so
    // a >=60 condition would never match and never schedule. The
    // 1-hour delay + execution-time re-checks (capture still OPEN,
    // not converted — effects.ts) carry the real gate.
    conditions: {
      kind: "condition",
      field: "abandonedMinutes",
      operator: "gte",
      value: 0,
    },
    delaySeconds: 3600,
    timeBased: false,
    actions: [
      {
        type: "send_whatsapp",
        templateKey: "",
        lifecycleKey: "abandoned_recovery",
        message:
          "আসসালামু আলাইকুম {{name}}, {{store}}-এ আপনার কার্টে কিছু পণ্য রয়ে গেছে। স্টক শেষ হওয়ার আগেই অর্ডারটি সম্পূর্ণ করুন — কোনো সাহায্য লাগলে এখানেই জানান।",
        messageEn:
          "Hi {{name}}, you left some items in your {{store}} cart. Complete your order before stock runs out — reply here if you need any help.",
      },
      {
        type: "send_sms",
        templateKey: "lifecycle.abandoned_recovery",
        lifecycleKey: "abandoned_recovery",
        message:
          "{{name}}, {{store}}-এ আপনার কার্টে পণ্য রয়ে গেছে। স্টক শেষ হওয়ার আগেই অর্ডারটি সম্পূর্ণ করুন।",
        messageEn:
          "Hi {{name}}, you left items in your {{store}} cart. Complete your order before stock runs out.",
      },
    ],
  },
];

/* ------------------------------------------------------------------ */
/* Seeding                                                             */
/* ------------------------------------------------------------------ */

export interface SeededRuleView {
  id: string;
  seededKey: SeededKey;
  name: string;
  enabled: boolean;
  deleted: boolean;
  timeBased: boolean;
  lastRunAt: string | null;
  actions: AutomationAction[];
}

/**
 * Create any missing seeded rules (OFF). Idempotent; a seededKey
 * that already exists — enabled, disabled, edited or soft-deleted
 * by the merchant — is left exactly as found.
 */
export async function ensureSeededRules(): Promise<SeededRuleView[]> {
  const keys = SEEDED_RULE_DEFS.map((d) => d.seededKey);
  const existing = await prisma.automationRule.findMany({
    where: { seededKey: { in: keys } },
    select: {
      id: true,
      seededKey: true,
      name: true,
      isEnabled: true,
      deletedAt: true,
      lastRunAt: true,
      actionJson: true,
    },
  });
  const byKey = new Map(existing.map((r) => [r.seededKey as string, r]));
  for (const def of SEEDED_RULE_DEFS) {
    if (byKey.has(def.seededKey)) continue;
    try {
      const row = await prisma.automationRule.create({
        data: {
          name: def.name,
          trigger: def.triggerDb as never,
          conditionJson: def.conditions as never,
          actionJson: def.actions as never,
          delaySeconds: def.delaySeconds,
          isEnabled: false,
          seededKey: def.seededKey,
        },
        select: {
          id: true,
          seededKey: true,
          name: true,
          isEnabled: true,
          deletedAt: true,
          lastRunAt: true,
          actionJson: true,
        },
      });
      byKey.set(def.seededKey, row);
    } catch {
      // Unique seededKey race with a concurrent ensure — re-read.
      const row = await prisma.automationRule.findUnique({
        where: { seededKey: def.seededKey },
        select: {
          id: true,
          seededKey: true,
          name: true,
          isEnabled: true,
          deletedAt: true,
          lastRunAt: true,
          actionJson: true,
        },
      });
      if (row) byKey.set(def.seededKey, row);
    }
  }
  return SEEDED_RULE_DEFS.flatMap((def) => {
    const row = byKey.get(def.seededKey);
    if (!row) return [];
    return [
      {
        id: row.id,
        seededKey: def.seededKey,
        name: row.name,
        enabled: row.isEnabled && row.deletedAt === null,
        deleted: row.deletedAt !== null,
        timeBased: def.timeBased,
        lastRunAt: row.lastRunAt?.toISOString() ?? null,
        actions: (row.actionJson as AutomationAction[] | null) ?? [],
      },
    ];
  });
}

/* ------------------------------------------------------------------ */
/* Infra status (honest banner data)                                   */
/* ------------------------------------------------------------------ */

export interface LifecycleInfra {
  automationFlagOn: boolean;
  /** REDIS_URL present — the producer can enqueue. Presence only:
   *  it does NOT prove a worker is draining the queue. */
  redisConfigured: boolean;
  /** CRON_SECRET set — the Vercel cron endpoint will accept calls. */
  cronSecretConfigured: boolean;
}

export async function lifecycleInfra(): Promise<LifecycleInfra> {
  return {
    automationFlagOn: await isAutomationModuleEnabled().catch(() => false),
    redisConfigured: (process.env.REDIS_URL ?? "") !== "",
    cronSecretConfigured: (process.env.CRON_SECRET ?? "") !== "",
  };
}

/* ------------------------------------------------------------------ */
/* Sweep machinery                                                     */
/* ------------------------------------------------------------------ */

const REAL_BD_PHONE = /^\+8801[3-9]\d{8}$/;
const DAY_MS = 24 * 3600 * 1000;

interface SweepCustomer {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  locale: string;
  blocked: boolean;
  deletedAt: Date | null;
  mergedIntoId: string | null;
  consentSource: string | null;
  marketingConsentSms: boolean;
  marketingConsentEmail: boolean;
  marketingConsentWhatsapp: boolean;
  marketingConsentPush: boolean;
}

const CUSTOMER_SELECT = {
  id: true,
  name: true,
  phone: true,
  email: true,
  locale: true,
  blocked: true,
  deletedAt: true,
  mergedIntoId: true,
  consentSource: true,
  marketingConsentSms: true,
  marketingConsentEmail: true,
  marketingConsentWhatsapp: true,
  marketingConsentPush: true,
} as const;

export interface SweepSummary {
  seededKey: SeededKey;
  status: "ran" | "rule_off" | "flag_off" | "error";
  candidates: number;
  sent: number;
  failed: number;
  skipped: number;
  deduped: number;
  skippedByReason: Record<string, number>;
  error?: string;
}

function emptySummary(seededKey: SeededKey, status: SweepSummary["status"]): SweepSummary {
  return {
    seededKey,
    status,
    candidates: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    deduped: 0,
    skippedByReason: {},
  };
}

interface ChannelAction {
  channel: ConsentChannel;
  message: string;
  messageEn?: string;
  subject?: string;
  subjectEn?: string;
  templateRef: string;
}

function channelActions(actions: AutomationAction[]): ChannelAction[] {
  const out: ChannelAction[] = [];
  for (const action of actions) {
    if (action.type === "send_sms") {
      out.push({
        channel: "sms",
        message: action.message ?? "",
        messageEn: action.messageEn,
        templateRef: action.templateKey,
      });
    } else if (action.type === "send_whatsapp") {
      out.push({
        channel: "whatsapp",
        message: action.message ?? "",
        messageEn: action.messageEn,
        templateRef: action.templateKey ?? "",
      });
    } else if (action.type === "send_email") {
      out.push({
        channel: "email",
        message: action.message ?? "",
        messageEn: action.messageEn,
        subject: action.subject,
        subjectEn: action.subjectEn,
        templateRef: action.subject ?? "",
      });
    }
  }
  return out;
}

interface RunLogDetail {
  ruleName: string;
  trigger: AutomationTrigger;
  dryRun: boolean;
  trace: never[];
  effects: Array<{
    action: AutomationAction;
    status: "applied" | "planned" | "skipped";
    description: string;
    reason?: string;
  }>;
  customerId?: string;
  customerPhoneMasked?: string;
  orderId?: string;
  evaluatedAt: string;
  lifecycleKey: string;
  channel?: string;
}

/** Prior log that should suppress a re-send (see header dedupe). */
async function dedupeHit(
  ruleId: string,
  eventRef: string,
  since: Date,
): Promise<boolean> {
  const rows = await prisma.automationRunLog.findMany({
    where: { ruleId, eventRef, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { detailJson: true, status: true },
  });
  for (const row of rows) {
    // A "scheduled" log is only the delayed-rule marker — the send
    // has not happened; it must never suppress the sweep fallback.
    if (row.status === "scheduled") continue;
    const detail = row.detailJson as RunLogDetail | null;
    const effects = detail?.effects ?? [];
    // No effects recorded (engine not_matched log from the worker
    // path) never suppresses a sweep send.
    if (effects.length === 0) continue;
    const suppressing = effects.some(
      (e) =>
        e.status === "applied" ||
        e.status === "planned" ||
        (e.status === "skipped" &&
          e.reason !== undefined &&
          !e.reason.startsWith("provider") &&
          e.reason !== "send_failed"),
    );
    if (suppressing) return true;
  }
  return false;
}

interface SendAttempt {
  outcome: "sent" | "failed" | "skipped" | "deduped";
  reason?: string;
}

/**
 * Claim-log → send one lifecycle message → rewrite the log with the
 * real outcome. Exactly one channel sends (see header preference).
 */
async function attemptLifecycleSend(input: {
  rule: SeededRuleView;
  trigger: AutomationTrigger;
  eventRef: string;
  customer: SweepCustomer | null;
  /** Phone for abandoned captures without a customer row. */
  fallbackPhone?: string;
  orderId?: string;
  dedupeSince: Date;
  now: Date;
}): Promise<SendAttempt> {
  const { rule, customer } = input;
  if (await dedupeHit(rule.id, input.eventRef, input.dedupeSince)) {
    return { outcome: "deduped" };
  }
  const marker = MARKER[rule.seededKey];
  const channels = channelActions(rule.actions);
  const isWelcome = rule.seededKey === SEEDED_KEYS.welcome;

  // Pick the channel + classify skips honestly.
  let chosen: ChannelAction | null = null;
  let skipReason: string | null = null;
  if (customer === null) {
    skipReason = "no_consent";
  } else if (customer.deletedAt !== null || customer.mergedIntoId !== null) {
    skipReason = "deleted_or_merged";
  } else if (customer.blocked) {
    skipReason = "blocked";
  } else if (isWelcome && customer.consentSource === "unsubscribe") {
    skipReason = "opted_out";
  } else if (channels.length === 0) {
    skipReason = "no_send_action";
  } else if (isWelcome) {
    // Transactional preference: consented channels first, then any
    // reachable channel. Consent is a preference here, not a gate.
    const reachable = (c: ChannelAction) =>
      c.channel === "email"
        ? (customer.email?.trim() ?? "") !== ""
        : REAL_BD_PHONE.test(customer.phone);
    chosen =
      channels.find((c) => reachable(c) && hasConsent(customer, c.channel)) ??
      channels.find((c) => c.channel === "email" && reachable(c)) ??
      channels.find((c) => reachable(c)) ??
      null;
    if (chosen === null) skipReason = "unreachable";
  } else {
    for (const c of channels) {
      const reason = unreachableReason(customer, c.channel);
      if (reason === null) {
        chosen = c;
        break;
      }
      skipReason ??= reason;
    }
    if (chosen !== null) skipReason = null;
  }

  const phone = customer?.phone ?? input.fallbackPhone ?? "";
  const detail: RunLogDetail = {
    ruleName: rule.name,
    trigger: input.trigger,
    dryRun: false,
    trace: [],
    effects: [
      {
        action: (rule.actions.find(
          (a) =>
            (a.type === "send_sms" && chosen?.channel === "sms") ||
            (a.type === "send_whatsapp" && chosen?.channel === "whatsapp") ||
            (a.type === "send_email" && chosen?.channel === "email"),
        ) ??
          rule.actions[0] ?? { type: "notify_staff", message: marker }) as AutomationAction,
        status: "planned",
        description: chosen
          ? `Lifecycle ${marker}: sending via ${chosen.channel}…`
          : `Lifecycle ${marker}: skipped (${skipReason ?? "unknown"}).`,
        ...(chosen ? {} : { reason: skipReason ?? "unknown" }),
      },
    ],
    ...(customer ? { customerId: customer.id } : {}),
    ...(REAL_BD_PHONE.test(phone) ? { customerPhoneMasked: maskPhone(phone) } : {}),
    ...(input.orderId ? { orderId: input.orderId } : {}),
    evaluatedAt: input.now.toISOString(),
    lifecycleKey: marker,
    ...(chosen ? { channel: chosen.channel } : {}),
  };
  if (!chosen) detail.effects[0]!.status = "skipped";

  const log = await prisma.automationRunLog.create({
    data: {
      ruleId: rule.id,
      eventRef: input.eventRef,
      matched: true,
      status: "matched",
      detailJson: detail as never,
    },
    select: { id: true },
  });
  await prisma.automationRule
    .updateMany({ where: { id: rule.id }, data: { lastRunAt: input.now } })
    .catch(() => undefined);

  if (!chosen || customer === null) {
    return { outcome: "skipped", reason: skipReason ?? "unknown" };
  }

  const en = customer.locale === "en";
  const messageText =
    en && chosen.messageEn?.trim() ? chosen.messageEn : chosen.message;
  const templateRef =
    chosen.channel === "email"
      ? (en && chosen.subjectEn?.trim() ? chosen.subjectEn : (chosen.subject ?? ""))
      : chosen.channel === "whatsapp"
        ? chosen.templateRef
        : "";
  let outcome: SendAttempt;
  try {
    const result = await sendSingleMessage({
      channel: chosen.channel,
      customer: { id: customer.id, name: customer.name, locale: customer.locale },
      phone: customer.phone,
      email: customer.email,
      messageText,
      templateRef,
      idempotencyKey: `lifecycle-${marker}-${input.eventRef}`,
    });
    outcome = result.ok
      ? { outcome: "sent" }
      : {
          outcome: result.kind === "skipped" ? "skipped" : "failed",
          reason: result.error,
        };
    detail.effects[0] = {
      ...detail.effects[0]!,
      status: result.ok ? "applied" : "skipped",
      description: result.ok
        ? `Lifecycle ${marker}: sent via ${chosen.channel} (${result.providerRef}).`
        : `Lifecycle ${marker}: ${result.kind} via ${chosen.channel} — ${result.error}`,
      ...(result.ok
        ? {}
        : {
            reason: result.error.startsWith("provider_not_configured")
              ? "provider_not_configured"
              : result.kind === "skipped"
                ? result.error
                : "send_failed",
          }),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "send failed";
    outcome = { outcome: "failed", reason: message };
    detail.effects[0] = {
      ...detail.effects[0]!,
      status: "skipped",
      description: `Lifecycle ${marker}: send failed via ${chosen.channel} — ${message}`,
      reason: "send_failed",
    };
  }
  await prisma.automationRunLog
    .update({ where: { id: log.id }, data: { detailJson: detail as never } })
    .catch(() => undefined);
  return outcome;
}

function tally(summary: SweepSummary, attempt: SendAttempt): void {
  summary.candidates += 1;
  if (attempt.outcome === "sent") summary.sent += 1;
  else if (attempt.outcome === "failed") summary.failed += 1;
  else if (attempt.outcome === "deduped") summary.deduped += 1;
  else {
    summary.skipped += 1;
    const reason = attempt.reason ?? "unknown";
    summary.skippedByReason[reason] = (summary.skippedByReason[reason] ?? 0) + 1;
  }
}

/* ------------------------------------------------------------------ */
/* Individual sweeps                                                   */
/* ------------------------------------------------------------------ */

interface SweepContext {
  now: Date;
  maxPerSweep: number;
  deadline: number;
  budgetExhausted: boolean;
}

function overBudget(ctx: SweepContext): boolean {
  if (Date.now() > ctx.deadline) ctx.budgetExhausted = true;
  return ctx.budgetExhausted;
}

async function sweepWelcome(rule: SeededRuleView, ctx: SweepContext): Promise<SweepSummary> {
  const summary = emptySummary(rule.seededKey, "ran");
  const customers = await prisma.customer.findMany({
    where: {
      deletedAt: null,
      mergedIntoId: null,
      createdAt: { gte: new Date(ctx.now.getTime() - 2 * DAY_MS), lte: ctx.now },
      // Account holders only: a guest-checkout row is created by an
      // order, not a registration, and must not get a welcome. Any
      // credential / social binding / login / session proves an
      // account exists (OTP-first rows have a session).
      OR: [
        { passwordHash: { not: null } },
        { googleId: { not: null } },
        { facebookId: { not: null } },
        { lastLoginAt: { not: null } },
        { sessions: { some: {} } },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: ctx.maxPerSweep,
    select: CUSTOMER_SELECT,
  });
  for (const customer of customers) {
    if (overBudget(ctx)) break;
    tally(
      summary,
      await attemptLifecycleSend({
        rule,
        trigger: "customer.registered",
        eventRef: customer.id,
        customer,
        dedupeSince: new Date(0),
        now: ctx.now,
      }),
    );
  }
  return summary;
}

async function sweepReview(rule: SeededRuleView, ctx: SweepContext): Promise<SweepSummary> {
  const summary = emptySummary(rule.seededKey, "ran");
  const delivered = await prisma.orderStatusHistory.findMany({
    where: {
      to: "DELIVERED",
      createdAt: {
        gte: new Date(ctx.now.getTime() - 14 * DAY_MS),
        lte: new Date(ctx.now.getTime() - 3 * DAY_MS),
      },
    },
    orderBy: { createdAt: "asc" },
    take: ctx.maxPerSweep * 2,
    select: { orderId: true },
    distinct: ["orderId"],
  });
  let processed = 0;
  for (const { orderId } of delivered) {
    if (processed >= ctx.maxPerSweep || overBudget(ctx)) break;
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, customer: { select: CUSTOMER_SELECT } },
    });
    if (!order || order.status !== "DELIVERED") continue;
    const reviewed = await prisma.review.findFirst({
      where: { orderId, deletedAt: null },
      select: { id: true },
    });
    processed += 1;
    if (reviewed) {
      summary.candidates += 1;
      summary.skipped += 1;
      summary.skippedByReason["already_reviewed"] =
        (summary.skippedByReason["already_reviewed"] ?? 0) + 1;
      continue;
    }
    tally(
      summary,
      await attemptLifecycleSend({
        rule,
        trigger: "order.status_changed",
        eventRef: order.id,
        customer: order.customer,
        orderId: order.id,
        dedupeSince: new Date(ctx.now.getTime() - 14 * DAY_MS),
        now: ctx.now,
      }),
    );
  }
  return summary;
}

async function sweepWinBack(rule: SeededRuleView, ctx: SweepContext): Promise<SweepSummary> {
  const summary = emptySummary(rule.seededKey, "ran");
  const ids = await resolveSegmentCustomerIds({
    match: "all",
    conditions: [
      { field: "lastOrderWithinDays", op: "gte", value: 60 },
      { field: "orderCount", op: "gte", value: 1 },
    ],
  });
  const customers = await prisma.customer.findMany({
    where: { id: { in: ids.slice(0, ctx.maxPerSweep) } },
    select: CUSTOMER_SELECT,
  });
  for (const customer of customers) {
    if (overBudget(ctx)) break;
    tally(
      summary,
      await attemptLifecycleSend({
        rule,
        trigger: "order.created",
        eventRef: customer.id,
        customer,
        // At most one win-back attempt per customer per 30 days.
        dedupeSince: new Date(ctx.now.getTime() - 30 * DAY_MS),
        now: ctx.now,
      }),
    );
  }
  return summary;
}

async function sweepAbandoned(rule: SeededRuleView, ctx: SweepContext): Promise<SweepSummary> {
  const summary = emptySummary(rule.seededKey, "ran");
  const captures = await prisma.abandonedCheckout.findMany({
    where: {
      status: "OPEN",
      recoveredOrderId: null,
      expiresAt: { gt: ctx.now },
      lastSeenAt: {
        gte: new Date(ctx.now.getTime() - 3 * DAY_MS),
        lte: new Date(ctx.now.getTime() - 3600 * 1000),
      },
    },
    orderBy: { lastSeenAt: "asc" },
    take: ctx.maxPerSweep,
    select: { id: true, customerPhone: true, createdAt: true },
  });
  for (const capture of captures) {
    if (overBudget(ctx)) break;
    // Converted since capture? An order from this phone after the
    // capture means recovery already happened — never message.
    const converted = await prisma.order.findFirst({
      where: {
        customerPhone: capture.customerPhone,
        createdAt: { gte: capture.createdAt },
        status: { not: "INCOMPLETE" },
      },
      select: { id: true },
    });
    if (converted) {
      summary.candidates += 1;
      summary.skipped += 1;
      summary.skippedByReason["already_converted"] =
        (summary.skippedByReason["already_converted"] ?? 0) + 1;
      continue;
    }
    const customer = await prisma.customer.findUnique({
      where: { phone: capture.customerPhone },
      select: CUSTOMER_SELECT,
    });
    tally(
      summary,
      await attemptLifecycleSend({
        rule,
        trigger: "checkout.abandoned",
        eventRef: capture.id,
        customer,
        fallbackPhone: capture.customerPhone,
        dedupeSince: new Date(ctx.now.getTime() - 7 * DAY_MS),
        now: ctx.now,
      }),
    );
  }
  return summary;
}

/* ------------------------------------------------------------------ */
/* Orchestrator                                                        */
/* ------------------------------------------------------------------ */

export interface LifecycleSweepResult {
  ranAt: string;
  durationMs: number;
  budgetExhausted: boolean;
  automationFlagOn: boolean;
  sweeps: SweepSummary[];
  birthday:
    | { status: "ran"; result: unknown }
    | { status: "rule_off" | "error"; error?: string };
  dueCampaigns:
    | { status: "ran"; processed: number; attempted: number }
    | { status: "error"; error: string };
}

export interface LifecycleSweepOptions {
  now?: Date;
  /** Wall-clock budget for the lifecycle sweeps (default 40s,
   *  leaving room in a 60s Vercel invocation for the birthday +
   *  due-campaign core jobs that follow; sweeps stop between
   *  recipients when it runs out). */
  budgetMs?: number;
  /** Max candidates per sweep (default 100). */
  maxPerSweep?: number;
}

/**
 * The one entry the cron endpoint and the admin "Run now" button
 * call. Never throws: each part reports its own honest outcome.
 */
export async function runLifecycleSweeps(
  opts: LifecycleSweepOptions = {},
): Promise<LifecycleSweepResult> {
  const started = Date.now();
  const now = opts.now ?? new Date();
  const ctx: SweepContext = {
    now,
    maxPerSweep: Math.min(Math.max(opts.maxPerSweep ?? 100, 1), 500),
    deadline: started + (opts.budgetMs ?? 40_000),
    budgetExhausted: false,
  };
  const [rules, flagOn] = await Promise.all([
    ensureSeededRules(),
    isAutomationModuleEnabled().catch(() => false),
  ]);
  const byKey = new Map(rules.map((r) => [r.seededKey, r]));

  const sweeps: SweepSummary[] = [];
  const runners: Array<[SeededKey, (r: SeededRuleView, c: SweepContext) => Promise<SweepSummary>]> = [
    [SEEDED_KEYS.welcome, sweepWelcome],
    [SEEDED_KEYS.reviewRequest, sweepReview],
    [SEEDED_KEYS.winBack, sweepWinBack],
    [SEEDED_KEYS.abandonedRecovery, sweepAbandoned],
  ];
  for (const [key, runner] of runners) {
    const rule = byKey.get(key);
    if (!flagOn) {
      sweeps.push(emptySummary(key, "flag_off"));
      continue;
    }
    if (!rule || !rule.enabled) {
      sweeps.push(emptySummary(key, "rule_off"));
      continue;
    }
    try {
      sweeps.push(await runner(rule, ctx));
    } catch (error) {
      sweeps.push({
        ...emptySummary(key, "error"),
        error: error instanceof Error ? error.message.slice(0, 300) : "sweep failed",
      });
    }
  }

  // Birthday: marketing core (header decision). The seeded rule is
  // an off-switch only while the automation module is on.
  const birthdayRule = byKey.get(SEEDED_KEYS.birthday);
  let birthday: LifecycleSweepResult["birthday"];
  if (flagOn && birthdayRule && !birthdayRule.enabled) {
    birthday = { status: "rule_off" };
    sweeps.push(emptySummary(SEEDED_KEYS.birthday, "rule_off"));
  } else {
    try {
      const { runBirthdayJob } = await import("@/marketing/birthday");
      const result = await runBirthdayJob(now);
      birthday = { status: "ran", result };
      if (birthdayRule) {
        await prisma.automationRule
          .updateMany({ where: { id: birthdayRule.id }, data: { lastRunAt: now } })
          .catch(() => undefined);
      }
      const summary = emptySummary(SEEDED_KEYS.birthday, "ran");
      if (result.status === "ok") {
        summary.candidates = result.candidates;
        summary.sent = result.notifications.sent;
        summary.failed = result.notifications.failed;
        summary.skipped = result.notifications.skipped;
        summary.deduped = result.alreadyIssued;
      } else {
        summary.skippedByReason[result.reason] = 1;
      }
      sweeps.push(summary);
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 300) : "birthday failed";
      birthday = { status: "error", error: message };
      sweeps.push({ ...emptySummary(SEEDED_KEYS.birthday, "error"), error: message });
    }
  }

  // Due campaigns: marketing core, always (claim-CAS inside).
  let dueCampaigns: LifecycleSweepResult["dueCampaigns"];
  try {
    const { processed } = await processDueCampaigns({ now });
    dueCampaigns = {
      status: "ran",
      processed: processed.length,
      attempted: processed.reduce((sum, p) => sum + p.attempted, 0),
    };
  } catch (error) {
    dueCampaigns = {
      status: "error",
      error: error instanceof Error ? error.message.slice(0, 300) : "campaigns failed",
    };
  }

  return {
    ranAt: now.toISOString(),
    durationMs: Date.now() - started,
    budgetExhausted: ctx.budgetExhausted,
    automationFlagOn: flagOn,
    sweeps,
    birthday,
    dueCampaigns,
  };
}

/** Store name for lifecycle copy (dynamic branding, bn/en fallback). */
export async function lifecycleStoreName(locale: string): Promise<string> {
  const raw = await getSetting("general.store_name").catch(() => null);
  return displayStoreName(raw, locale === "en" ? "en" : "bn");
}
