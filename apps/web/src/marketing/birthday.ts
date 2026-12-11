/**
 * Birthday offers — ADV-18 leftover, built in schema wave 2 once
 * Customer.birthDate existed.
 *
 * runBirthdayOffers(now) is the whole feature: a worker-tick-ready
 * export (the future VPS worker calls it daily; until then the admin
 * run-now endpoint POST /api/v1/admin/marketing/birthday/run is the
 * trigger). It finds every customer whose birthday (MM-DD, read off
 * the stored UTC-midnight birthDate) falls within the next
 * `loyalty.birthday.window_days` days on the Asia/Dhaka calendar and
 * issues them a birthday coupon through the existing Coupon system.
 *
 * DEDUPE IS THE CODE: the coupon code is deterministic —
 * BDAY-<customerId>-<occurrenceYear> — and Coupon.code is @unique, so
 * a re-run (or two racing runs) can never double-issue for the same
 * customer + birthday year. The id is uppercased into the code
 * because checkout's coupon lookup uppercases its input before
 * matching (findCouponByCodeDb) — a mixed-case stored code would be
 * unredeemable.
 *
 * Coupon shape: PERCENT at loyalty.birthday.discount_bps (default
 * 1000 bps = 10%), usageLimit 1 + perUserLimit 1, valid from issue
 * until 30 days after the birthday.
 *
 * CUSTOMER BINDING (audit F3b): the code is predictable
 * (BDAY-<customerId>-<year>), so the coupon ALSO carries the
 * coupon system's customer binding — customerGroup =
 * `customer:<phone>` (see CUSTOMER_BOUND_GROUP_PREFIX in
 * src/marketing/service.ts) — and applyCoupon honours the coupon
 * only for that customer's phone identity, on every evaluation
 * path. Guessing a customer id no longer lets anyone else redeem
 * the coupon first; the intended customer checks out with their
 * own number, which is the identity the coupon system keys on.
 *
 * BPS -> PERCENT (audit F3b): Coupon.valuePercent is a WHOLE
 * percent (schema Int, 1–100) and calculateDiscount has no bps
 * mode, so a bps value that is not a whole percent cannot be
 * represented exactly. The conversion FLOORS (1050 bps -> 10%):
 * the shop never gives MORE than the configured discount (the
 * previous nearest-rounding silently re-priced 10.5% as 11%).
 * Configure discount_bps in whole-percent multiples of 100 for an
 * exact value; any sub-percent remainder is dropped, never added.
 *
 * Gated by module.marketing_mechanics like the rest of ADV-18: with
 * the flag OFF the run reports flag_off and issues nothing. Eligible
 * customers are never blocked / soft-deleted rows with a birthDate.
 * Feb-29 birthdays celebrate on Mar 1 in non-leap years (Date.UTC
 * rollover) — noted here so nobody "fixes" it into a skip.
 *
 * NOTIFICATION (CRM W5, audit §3 "silently issued, never notified"):
 * every NEWLY issued coupon triggers one notification through the
 * bulk-send single-message seam — SMS, else email, else push, first
 * channel the customer consented to and is reachable on. No consent
 * → recorded skipped (the coupon still exists in their account);
 * provider not configured → recorded failed with the reason. Never
 * a fake "notified". Already-issued coupons are NOT re-notified.
 * The last run (time, candidates, issued, notification outcomes) is
 * persisted to the Setting doc marketing.birthday.last_run for the
 * admin status card; runBirthdayJob() is the cron-callable entry
 * (W6 wires the schedule).
 */
import { prisma } from "@advance-ecommerce/db";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { getSetting } from "@/lib/settings";
import { customerBoundGroup } from "./service";

export const BIRTHDAY_FLAG = "module.marketing_mechanics";
export const BIRTHDAY_WINDOW_SETTING = "loyalty.birthday.window_days";
export const BIRTHDAY_DISCOUNT_SETTING = "loyalty.birthday.discount_bps";

const DEFAULT_WINDOW_DAYS = 3;
const DEFAULT_DISCOUNT_BPS = 1000;
/** Days after the birthday the coupon stays redeemable. */
const COUPON_VALID_AFTER_DAYS = 30;

export interface BirthdayNotification {
  channel: "sms" | "email" | "push" | null;
  status: "sent" | "failed" | "skipped";
  /** providerRef when sent; machine reason otherwise. */
  detail: string;
}

export interface BirthdayIssuedCoupon {
  customerId: string;
  code: string;
  /** The birthday occurrence year the code is keyed to. */
  year: number;
  notification: BirthdayNotification;
}

export type BirthdayRunResult =
  | { status: "skipped"; reason: "flag_off" }
  | {
      status: "ok";
      windowDays: number;
      discountBps: number;
      /** Customers whose birthday falls inside the window. */
      candidates: number;
      issued: BirthdayIssuedCoupon[];
      /** Candidates whose deterministic coupon already existed. */
      alreadyIssued: number;
      notifications: { sent: number; failed: number; skipped: number };
    };

function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** YYYY-MM-DD parts of `now` on the Asia/Dhaka calendar. */
function dhakaDateParts(now: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { year: part("year"), month: part("month"), day: part("day") };
}

/** The deterministic per-customer-per-year coupon code. */
export function birthdayCouponCode(customerId: string, year: number): string {
  return `BDAY-${customerId.toUpperCase()}-${year}`;
}

export async function runBirthdayOffers(
  now: Date = new Date(),
): Promise<BirthdayRunResult> {
  if (!isFeatureEnabled(BIRTHDAY_FLAG)) return { status: "skipped", reason: "flag_off" };

  const [windowRaw, bpsRaw] = await Promise.all([
    getSetting(BIRTHDAY_WINDOW_SETTING),
    getSetting(BIRTHDAY_DISCOUNT_SETTING),
  ]);
  const windowDays = clampInt(windowRaw, DEFAULT_WINDOW_DAYS, 0, 30);
  const discountBps = clampInt(bpsRaw, DEFAULT_DISCOUNT_BPS, 100, 10_000);
  // Coupon.valuePercent is a whole percent (1–100) with no bps mode
  // in calculateDiscount, so the configured bps is FLOORED to the
  // whole percent (see header): 1050 bps issues a 10% coupon, never
  // an 11% one. The default 1000 bps is exactly 10%.
  const valuePercent = Math.min(100, Math.max(1, Math.floor(discountBps / 100)));

  const today = dhakaDateParts(now);
  const windowStartUtc = Date.UTC(today.year, today.month - 1, today.day);
  const windowEndUtc = windowStartUtc + windowDays * 24 * 3600 * 1000;

  const customers = await prisma.customer.findMany({
    where: {
      birthDate: { not: null },
      blocked: false,
      deletedAt: null,
      mergedIntoId: null,
    },
    select: {
      id: true,
      birthDate: true,
      phone: true,
      name: true,
      email: true,
      locale: true,
      marketingConsentSms: true,
      marketingConsentEmail: true,
      marketingConsentPush: true,
    },
  });

  const issued: BirthdayIssuedCoupon[] = [];
  let candidates = 0;
  let alreadyIssued = 0;

  for (const customer of customers) {
    const birth = customer.birthDate;
    if (birth === null) continue;
    const birthMonth = birth.getUTCMonth() + 1;
    const birthDay = birth.getUTCDate();
    // The occurrence inside the window: this Dhaka year, or next
    // when the window crosses the year boundary.
    let occurrenceYear: number | null = null;
    for (const year of [today.year, today.year + 1]) {
      const occurrenceUtc = Date.UTC(year, birthMonth - 1, birthDay);
      if (occurrenceUtc >= windowStartUtc && occurrenceUtc <= windowEndUtc) {
        occurrenceYear = year;
        break;
      }
    }
    if (occurrenceYear === null) continue;
    candidates += 1;

    const code = birthdayCouponCode(customer.id, occurrenceYear);
    const existing = await prisma.coupon.findUnique({
      where: { code },
      select: { id: true },
    });
    if (existing !== null) {
      alreadyIssued += 1;
      continue;
    }
    const occurrenceUtc = Date.UTC(occurrenceYear, birthMonth - 1, birthDay);
    try {
      await prisma.coupon.create({
        data: {
          code,
          type: "PERCENT",
          valuePercent,
          valuePoisha: null,
          minCartPoisha: null,
          maxDiscountPoisha: null,
          usageLimit: 1,
          perUserLimit: 1,
          productIds: [],
          categoryIds: [],
          // Bound to this customer (audit F3b): applyCoupon honours
          // the coupon only for this phone identity.
          customerGroup: customerBoundGroup(customer.phone),
          stackable: false,
          isActive: true,
          startsAt: now,
          endsAt: new Date(occurrenceUtc + COUPON_VALID_AFTER_DAYS * 24 * 3600 * 1000),
        },
      });
      const notification = await notifyBirthdayCoupon(customer, code, valuePercent);
      issued.push({ customerId: customer.id, code, year: occurrenceYear, notification });
    } catch (error) {
      // The unique code is the dedupe: a concurrent run won the
      // race between our findUnique and create. Count it as already
      // issued; any other failure is real and must surface.
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === "P2002"
      ) {
        alreadyIssued += 1;
        continue;
      }
      throw error;
    }
  }

  const notifications = {
    sent: issued.filter((i) => i.notification.status === "sent").length,
    failed: issued.filter((i) => i.notification.status === "failed").length,
    skipped: issued.filter((i) => i.notification.status === "skipped").length,
  };
  const result: BirthdayRunResult = {
    status: "ok",
    windowDays,
    discountBps,
    candidates,
    issued,
    alreadyIssued,
    notifications,
  };
  await recordBirthdayRun(now, result).catch(() => undefined);
  return result;
}

/* ------------------------------------------------------------------ */
/* Notification (W5)                                                   */
/* ------------------------------------------------------------------ */

const REAL_BD_PHONE = /^\+8801[3-9]\d{8}$/;

async function notifyBirthdayCoupon(
  customer: {
    id: string;
    name: string;
    phone: string;
    email: string | null;
    locale: string;
    marketingConsentSms: boolean;
    marketingConsentEmail: boolean;
    marketingConsentPush: boolean;
  },
  code: string,
  valuePercent: number,
): Promise<BirthdayNotification> {
  const channel: "sms" | "email" | "push" | null =
    customer.marketingConsentSms && REAL_BD_PHONE.test(customer.phone)
      ? "sms"
      : customer.marketingConsentEmail && (customer.email?.trim() ?? "") !== ""
        ? "email"
        : customer.marketingConsentPush
          ? "push"
          : null;
  if (channel === null) {
    return { channel: null, status: "skipped", detail: "no_consent_or_unreachable" };
  }
  const bn = customer.locale !== "en";
  const messageText = bn
    ? `শুভ জন্মদিন, {{name}}! {{store}}-এর পক্ষ থেকে আপনার জন্য ${valuePercent}% ছাড়ের কুপন: ${code} (৩০ দিন পর্যন্ত চলবে)।`
    : `Happy birthday, {{name}}! A ${valuePercent}% off coupon from {{store}}: ${code} (valid 30 days).`;
  try {
    const { sendSingleMessage } = await import("./bulk-send");
    const result = await sendSingleMessage({
      channel,
      customer: { id: customer.id, name: customer.name, locale: customer.locale },
      phone: customer.phone,
      email: customer.email,
      messageText,
      templateRef: bn ? "জন্মদিনের উপহার 🎂" : "A birthday gift for you 🎂",
      idempotencyKey: `birthday-${code}`,
    });
    return result.ok
      ? { channel, status: "sent", detail: result.providerRef }
      : { channel, status: result.kind, detail: result.error };
  } catch (error) {
    return {
      channel,
      status: "failed",
      detail: error instanceof Error ? error.message.slice(0, 500) : "send failed",
    };
  }
}

/* ------------------------------------------------------------------ */
/* Status + cron entry (W5; W6 wires the schedule)                     */
/* ------------------------------------------------------------------ */

export const BIRTHDAY_LAST_RUN_KEY = "marketing.birthday.last_run";

export interface BirthdayLastRun {
  ranAt: string;
  windowDays: number;
  discountBps: number;
  candidates: number;
  issuedCount: number;
  alreadyIssued: number;
  notifications: { sent: number; failed: number; skipped: number };
}

async function recordBirthdayRun(
  now: Date,
  result: Extract<BirthdayRunResult, { status: "ok" }>,
): Promise<void> {
  const doc: BirthdayLastRun = {
    ranAt: now.toISOString(),
    windowDays: result.windowDays,
    discountBps: result.discountBps,
    candidates: result.candidates,
    issuedCount: result.issued.length,
    alreadyIssued: result.alreadyIssued,
    notifications: result.notifications,
  };
  await prisma.setting.upsert({
    where: { key: BIRTHDAY_LAST_RUN_KEY },
    create: {
      key: BIRTHDAY_LAST_RUN_KEY,
      value: JSON.stringify(doc),
      valueEncrypted: false,
      isPublic: false,
      category: "general",
      description: "Birthday offers last run (CRM W5)",
    },
    update: { value: JSON.stringify(doc), valueEncrypted: false },
  });
}

export interface BirthdayStatus {
  /** module.marketing_mechanics — the existing gate. */
  enabled: boolean;
  windowDays: number;
  discountBps: number;
  /** Whole percent actually issued (bps floored, see header). */
  discountPercent: number;
  lastRun: BirthdayLastRun | null;
  /** Total birthday coupons ever issued (BDAY-* rows). */
  issuedTotal: number;
  /** Next daily run is the cron's business (W6); null until wired —
   *  stated honestly instead of inventing a schedule. */
  nextRunAt: string | null;
}

export async function getBirthdayStatus(): Promise<BirthdayStatus> {
  const [windowRaw, bpsRaw, lastRunRow, issuedTotal] = await Promise.all([
    getSetting(BIRTHDAY_WINDOW_SETTING),
    getSetting(BIRTHDAY_DISCOUNT_SETTING),
    prisma.setting
      .findUnique({ where: { key: BIRTHDAY_LAST_RUN_KEY }, select: { value: true } })
      .catch(() => null),
    prisma.coupon.count({ where: { code: { startsWith: "BDAY-" } } }).catch(() => 0),
  ]);
  const discountBps = clampInt(bpsRaw, DEFAULT_DISCOUNT_BPS, 100, 10_000);
  let lastRun: BirthdayLastRun | null = null;
  if (lastRunRow?.value) {
    try {
      lastRun = JSON.parse(lastRunRow.value) as BirthdayLastRun;
    } catch {
      lastRun = null;
    }
  }
  return {
    enabled: isFeatureEnabled(BIRTHDAY_FLAG),
    windowDays: clampInt(windowRaw, DEFAULT_WINDOW_DAYS, 0, 30),
    discountBps,
    discountPercent: Math.min(100, Math.max(1, Math.floor(discountBps / 100))),
    lastRun,
    issuedTotal,
    nextRunAt: null,
  };
}

/** Cron-callable daily job (W6 wires the schedule). Idempotent —
 *  deterministic coupon codes + notify-on-issue only. */
export async function runBirthdayJob(
  now: Date = new Date(),
): Promise<BirthdayRunResult> {
  return runBirthdayOffers(now);
}
