/**
 * Programme notifications — Phase 3 (loyalty / referral / affiliate /
 * vendor notices over SMS + email).
 *
 * ONE notice engine for every programme event; typed producers live
 * in src/loyalty/notifications.ts and src/vendors/notifications.ts.
 * This module owns:
 *  - the bilingual (bn/en) template registry (renderProgrammeNotice),
 *  - the producer (enqueueProgrammeNotice) — enqueues ONE job per
 *    channel on the EXISTING sms-send / email-send queues with the
 *    "programme-notice" flavour, and
 *  - the worker send paths (processProgrammeSmsJob /
 *    processProgrammeEmailJob), wired via HandlerDeps in
 *    src/jobs/worker-deps.ts exactly like return-update.
 *
 * Why a delegated flavour instead of the generic paths: the generic
 * SMS handler sends an EMPTY message to recipientRef (a legacy stub)
 * and processEmailJob skips unknown template keys — either would be
 * a phantom success for these notices. The delegated send paths
 * resolve the recipient (phone/email), the recipient locale and the
 * store name (business identity, general.store_name) from the DB /
 * Settings AT SEND TIME and render the template then, so a job
 * queued before a locale/store-name change still sends current copy.
 * Payloads carry ids + display vars only (points, poisha, dates,
 * order numbers, decision/reason) — never a phone, email or secret,
 * and vars are never logged.
 *
 * HONESTY: enqueueing is NOT delivery. Outcomes are reported exactly:
 * "queued" only when the job really landed in Redis, "deduped" when
 * the dedupe ledger already holds this notice, "disabled" when the
 * merchant toggle (programme.notifications.sms_enabled /
 * .email_enabled, default on) is off, "not_queued" with a reason
 * otherwise (no Redis, recipient has no phone/email, queue error).
 * The producer NEVER throws — a notice failure must never roll back
 * or fail the money operation that triggered it. At send time an
 * unconfigured email transport / vanished recipient SKIPs honestly;
 * a provider-reported failure THROWS so BullMQ retries/dead-letters.
 * A sandbox SMS adapter's simulated result is reported in the job
 * detail as sandbox, never as delivered.
 *
 * DEDUPE (two layers):
 *  1. BullMQ jobId = programme-<kind>-<dedupeKey>-<channel>
 *     (sanitised; BullMQ forbids ":" in custom ids) — a retried
 *     producer call replays the existing job while it lives.
 *  2. NotificationLog ledger row per (channel, templateKey,
 *     recipientRef = "programme:<kind>:<dedupeKey>") written after a
 *     successful enqueue — survives job removal, so a daily sweep
 *     re-selecting the same expiry warning never re-texts. A failed
 *     enqueue writes NO row, so a later retry can still send.
 */
import { prisma } from "@advance-ecommerce/db";
import { normalizeLocale, type Locale } from "../i18n/locale";
import type { EmailProvider } from "../integrations/email";
import type { SmsProvider } from "../integrations/sms";
import { plainTextToHtml } from "../email/templates";
import { enqueueEmailJob } from "../email/send";
import { QUEUE_NAMES, type EmailJob, type SmsJob } from "./queues";
import { bullMqJobOptions } from "./workers";
import type { HandlerResult } from "./handlers";

/* ------------------------------------------------------------------ */
/* Notice kinds + templates                                            */
/* ------------------------------------------------------------------ */

export const PROGRAMME_NOTICE_KINDS = [
  "points_earned",
  "points_expiring",
  "referral_qualified",
  "referral_rewarded",
  "affiliate_payable",
  // Phase 6: affiliate application / sale / payout lifecycle.
  "affiliate_application_decision",
  "affiliate_sale_pending",
  "affiliate_payout_decision",
  "affiliate_payout_paid",
  "vendor_new_sub_order",
  "vendor_product_decision",
  "vendor_kyc_decision",
  "vendor_payout_decision",
  "vendor_payout_paid",
  // Phase 6 (Phase 5 gap): vendor parcel shipped (to the customer),
  // staff cancel-request decision (to the vendor), and the staff
  // alert when a vendor requests cancellation (to the store's own
  // support contact — "admin" recipient, see resolveProgrammeRecipient).
  "vendor_parcel_shipped",
  "vendor_cancel_decision",
  "admin_cancel_request_alert",
  // B2B full-ready W6: quotation sent + due overdue (to the buyer,
  // "b2b" recipient), new buyer RFQ alert (to the store support
  // contact, "admin" recipient). Producers: src/b2b/notify.ts.
  "b2b_quotation_sent",
  "b2b_due_overdue",
  "b2b_rfq_received_admin",
] as const;

export type ProgrammeNoticeKind = (typeof PROGRAMME_NOTICE_KINDS)[number];
export type ProgrammeRecipientType = "customer" | "affiliate" | "vendor" | "admin" | "b2b";
export type ProgrammeNoticeVars = Record<string, string | number>;

export function isProgrammeNoticeKind(v: unknown): v is ProgrammeNoticeKind {
  return typeof v === "string" && (PROGRAMME_NOTICE_KINDS as readonly string[]).includes(v);
}

/** ৳ formatting from integer poisha (lakh grouping, BD convention). */
export function formatPoisha(poisha: number): string {
  const taka = Math.trunc(Math.abs(poisha) / 100);
  const rem = Math.abs(poisha) % 100;
  const grouped = taka.toLocaleString("en-IN");
  const body = rem === 0 ? grouped : `${grouped}.${String(rem).padStart(2, "0")}`;
  return `${poisha < 0 ? "-" : ""}৳${body}`;
}

const DECISION_LABELS: Record<string, { bn: string; en: string }> = {
  APPROVED: { bn: "অনুমোদিত", en: "approved" },
  REJECTED: { bn: "প্রত্যাখ্যাত", en: "rejected" },
  CHANGES_REQUESTED: { bn: "পরিবর্তন চাওয়া হয়েছে", en: "changes requested" },
  VERIFIED: { bn: "যাচাই সম্পন্ন", en: "verified" },
  DOCUMENTS_REQUESTED: { bn: "আরও কাগজপত্র চাওয়া হয়েছে", en: "more documents requested" },
  PAID: { bn: "পরিশোধিত", en: "paid" },
  SUSPENDED: { bn: "স্থগিত", en: "suspended" },
};

function decisionLabel(decision: string, locale: Locale): string {
  return DECISION_LABELS[decision]?.[locale] ?? decision.toLowerCase();
}

function str(vars: ProgrammeNoticeVars, key: string): string {
  const v = vars[key];
  return v === undefined ? "" : String(v);
}
function num(vars: ProgrammeNoticeVars, key: string): number {
  const v = vars[key];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/**
 * Render one notice in the recipient locale. `storeName` comes from
 * business identity; when unset the prefix is omitted rather than
 * printing a placeholder. Pure — unit-tested.
 */
export function renderProgrammeNotice(
  kind: ProgrammeNoticeKind,
  locale: Locale,
  vars: ProgrammeNoticeVars,
  storeName: string,
): { sms: string; subject: string; emailText: string } {
  const store = storeName.trim();
  const points = num(vars, "points");
  const amount = formatPoisha(num(vars, "amountPoisha"));
  const orderNo = str(vars, "orderNo");
  const date = str(vars, "date");
  const reason = str(vars, "reason").trim();
  const decision = decisionLabel(str(vars, "decision"), locale);

  let body: string;
  let subjectCore: string;
  if (locale === "en") {
    switch (kind) {
      case "points_earned":
        body = `You earned ${points} loyalty points${orderNo ? ` for order ${orderNo}` : ""}${date ? `. They become usable on ${date}` : ""}.`;
        subjectCore = `You earned ${points} loyalty points`;
        break;
      case "points_expiring":
        body = `${points} of your loyalty points expire on ${date} (${num(vars, "daysLeft")} days left). Use them before they expire.`;
        subjectCore = `${points} loyalty points expiring soon`;
        break;
      case "referral_qualified":
        body = `Your referral reward of ${points} points is confirmed${date ? ` and becomes usable on ${date}` : ""}.`;
        subjectCore = "Referral reward confirmed";
        break;
      case "referral_rewarded":
        body = `Your referral reward of ${points} points is now usable in your account.`;
        subjectCore = "Referral reward is now usable";
        break;
      case "affiliate_payable":
        body = `Your affiliate commission of ${amount}${orderNo ? ` for order ${orderNo}` : ""} is now payable.`;
        subjectCore = "Affiliate commission now payable";
        break;
      case "affiliate_application_decision":
        body =
          str(vars, "decision") === "APPROVED"
            ? `Your affiliate application was approved${str(vars, "code") ? `. Your affiliate code is ${str(vars, "code")}` : ""}. You can start sharing your link now.`
            : `Your affiliate application was ${decision}.${reason ? ` Reason: ${reason}` : ""}`;
        subjectCore = `Affiliate application ${decision}`;
        break;
      case "affiliate_sale_pending":
        body = `New affiliate sale${orderNo ? ` (order ${orderNo})` : ""}: commission of ${amount} is pending${date ? ` and becomes payable on ${date}` : ""} after the return window.`;
        subjectCore = "New affiliate sale — commission pending";
        break;
      case "affiliate_payout_decision":
        body = `Your affiliate payout request of ${amount} was ${decision}.${reason ? ` Reason: ${reason}` : ""}`;
        subjectCore = `Affiliate payout request ${decision}`;
        break;
      case "affiliate_payout_paid":
        body = `Your affiliate payout of ${amount} has been paid.`;
        subjectCore = "Affiliate payout paid";
        break;
      case "vendor_new_sub_order":
        body = `You have a new sub-order ${str(vars, "subOrderNo")} worth ${amount}. Please prepare it for dispatch.`;
        subjectCore = `New sub-order ${str(vars, "subOrderNo")}`;
        break;
      case "vendor_product_decision":
        body = `Your product "${str(vars, "productName")}" was ${decision}.${reason ? ` Reason: ${reason}` : ""}`;
        subjectCore = `Product ${decision}: ${str(vars, "productName")}`;
        break;
      case "vendor_kyc_decision":
        body = `Your KYC verification is ${decision}.${reason ? ` Reason: ${reason}` : ""}`;
        subjectCore = `KYC ${decision}`;
        break;
      case "vendor_payout_decision":
        body = `Your payout request of ${amount} was ${decision}.${reason ? ` Reason: ${reason}` : ""}`;
        subjectCore = `Payout request ${decision}`;
        break;
      case "vendor_payout_paid":
        body = `Your payout of ${amount} has been paid.`;
        subjectCore = "Payout paid";
        break;
      case "vendor_parcel_shipped":
        body = `Your parcel ${str(vars, "subOrderNo")}${orderNo ? ` for order ${orderNo}` : ""} has been shipped${str(vars, "provider") ? ` via ${str(vars, "provider")}` : ""}${str(vars, "trackingId") ? `. Tracking: ${str(vars, "trackingId")}` : ""}.`;
        subjectCore = `Parcel shipped${orderNo ? ` — order ${orderNo}` : ""}`;
        break;
      case "vendor_cancel_decision":
        body = `Your cancellation request for sub-order ${str(vars, "subOrderNo")} was ${decision}.${reason ? ` Reason: ${reason}` : ""}`;
        subjectCore = `Cancellation request ${decision}: ${str(vars, "subOrderNo")}`;
        break;
      case "admin_cancel_request_alert":
        body = `Vendor ${str(vars, "vendorName") || "(unnamed)"} requested cancellation of sub-order ${str(vars, "subOrderNo")}${orderNo ? ` (order ${orderNo})` : ""}.${reason ? ` Reason: ${reason}` : ""} Staff decision needed.`;
        subjectCore = `Vendor cancellation request: ${str(vars, "subOrderNo")}`;
        break;
      case "b2b_quotation_sent":
        body = `A quotation${str(vars, "businessName") ? ` for ${str(vars, "businessName")}` : ""} is ready: total ${amount}${date ? `, valid until ${date}` : ""}. Review and accept it in your B2B portal${str(vars, "link") ? `: ${str(vars, "link")}` : ""}.`;
        subjectCore = `Quotation ready — total ${amount}`;
        break;
      case "b2b_due_overdue":
        body = `${str(vars, "businessName") ? `${str(vars, "businessName")}: ` : ""}${amount} of your B2B due is overdue${date ? ` (oldest due date ${date})` : ""}. Please arrange payment${str(vars, "link") ? `. Details: ${str(vars, "link")}` : ""}.`;
        subjectCore = `B2B due overdue — ${amount}`;
        break;
      case "b2b_rfq_received_admin":
        body = `New B2B ${str(vars, "channel") === "BULK_CSV" ? "bulk CSV order" : "RFQ"}${str(vars, "businessName") ? ` from ${str(vars, "businessName")}` : ""}: ${num(vars, "lineCount")} line(s), estimated total ${amount}. Review it in Admin > B2B${str(vars, "link") ? `: ${str(vars, "link")}` : ""}.`;
        subjectCore = `New B2B RFQ${str(vars, "businessName") ? ` from ${str(vars, "businessName")}` : ""}`;
        break;
    }
  } else {
    switch (kind) {
      case "points_earned":
        body = `আপনি ${points} লয়্যালটি পয়েন্ট পেয়েছেন${orderNo ? ` (অর্ডার ${orderNo})` : ""}${date ? `। ${date} থেকে ব্যবহার করা যাবে` : ""}।`;
        subjectCore = `আপনি ${points} লয়্যালটি পয়েন্ট পেয়েছেন`;
        break;
      case "points_expiring":
        body = `আপনার ${points} লয়্যালটি পয়েন্টের মেয়াদ ${date} তারিখে শেষ হবে (আর ${num(vars, "daysLeft")} দিন বাকি)। মেয়াদ শেষের আগেই ব্যবহার করুন।`;
        subjectCore = `${points} লয়্যালটি পয়েন্টের মেয়াদ শেষ হতে যাচ্ছে`;
        break;
      case "referral_qualified":
        body = `আপনার রেফারেল পুরস্কার ${points} পয়েন্ট নিশ্চিত হয়েছে${date ? `, ${date} থেকে ব্যবহার করা যাবে` : ""}।`;
        subjectCore = "রেফারেল পুরস্কার নিশ্চিত হয়েছে";
        break;
      case "referral_rewarded":
        body = `আপনার রেফারেল পুরস্কার ${points} পয়েন্ট এখন অ্যাকাউন্টে ব্যবহার করা যাবে।`;
        subjectCore = "রেফারেল পুরস্কার এখন ব্যবহারযোগ্য";
        break;
      case "affiliate_payable":
        body = `আপনার অ্যাফিলিয়েট কমিশন ${amount}${orderNo ? ` (অর্ডার ${orderNo})` : ""} এখন পরিশোধযোগ্য।`;
        subjectCore = "অ্যাফিলিয়েট কমিশন পরিশোধযোগ্য";
        break;
      case "affiliate_application_decision":
        body =
          str(vars, "decision") === "APPROVED"
            ? `আপনার অ্যাফিলিয়েট আবেদন অনুমোদিত হয়েছে${str(vars, "code") ? `। আপনার অ্যাফিলিয়েট কোড: ${str(vars, "code")}` : ""}। এখন থেকে লিংক শেয়ার করতে পারবেন।`
            : `আপনার অ্যাফিলিয়েট আবেদন ${decision} হয়েছে।${reason ? ` কারণ: ${reason}` : ""}`;
        subjectCore = `অ্যাফিলিয়েট আবেদন ${decision}`;
        break;
      case "affiliate_sale_pending":
        body = `নতুন অ্যাফিলিয়েট বিক্রি${orderNo ? ` (অর্ডার ${orderNo})` : ""}: ${amount} কমিশন অপেক্ষমাণ${date ? `, ${date} তারিখে পরিশোধযোগ্য হবে` : ""} (রিটার্ন সময় শেষে)।`;
        subjectCore = "নতুন অ্যাফিলিয়েট বিক্রি — কমিশন অপেক্ষমাণ";
        break;
      case "affiliate_payout_decision":
        body = `আপনার ${amount} অ্যাফিলিয়েট পেআউট অনুরোধ ${decision} হয়েছে।${reason ? ` কারণ: ${reason}` : ""}`;
        subjectCore = `অ্যাফিলিয়েট পেআউট অনুরোধ ${decision}`;
        break;
      case "affiliate_payout_paid":
        body = `আপনার ${amount} অ্যাফিলিয়েট পেআউট পরিশোধ করা হয়েছে।`;
        subjectCore = "অ্যাফিলিয়েট পেআউট পরিশোধিত";
        break;
      case "vendor_new_sub_order":
        body = `আপনার নতুন সাব-অর্ডার ${str(vars, "subOrderNo")} এসেছে, মূল্য ${amount}। পাঠানোর জন্য প্রস্তুত করুন।`;
        subjectCore = `নতুন সাব-অর্ডার ${str(vars, "subOrderNo")}`;
        break;
      case "vendor_product_decision":
        body = `আপনার পণ্য "${str(vars, "productName")}" ${decision} হয়েছে।${reason ? ` কারণ: ${reason}` : ""}`;
        subjectCore = `পণ্য ${decision}: ${str(vars, "productName")}`;
        break;
      case "vendor_kyc_decision":
        body = `আপনার KYC যাচাই ${decision}।${reason ? ` কারণ: ${reason}` : ""}`;
        subjectCore = `KYC ${decision}`;
        break;
      case "vendor_payout_decision":
        body = `আপনার ${amount} পেআউট অনুরোধ ${decision} হয়েছে।${reason ? ` কারণ: ${reason}` : ""}`;
        subjectCore = `পেআউট অনুরোধ ${decision}`;
        break;
      case "vendor_payout_paid":
        body = `আপনার ${amount} পেআউট পরিশোধ করা হয়েছে।`;
        subjectCore = "পেআউট পরিশোধিত";
        break;
      case "vendor_parcel_shipped":
        body = `আপনার পার্সেল ${str(vars, "subOrderNo")}${orderNo ? ` (অর্ডার ${orderNo})` : ""} পাঠানো হয়েছে${str(vars, "provider") ? ` (${str(vars, "provider")})` : ""}${str(vars, "trackingId") ? `। ট্র্যাকিং: ${str(vars, "trackingId")}` : ""}।`;
        subjectCore = `পার্সেল পাঠানো হয়েছে${orderNo ? ` — অর্ডার ${orderNo}` : ""}`;
        break;
      case "vendor_cancel_decision":
        body = `সাব-অর্ডার ${str(vars, "subOrderNo")} বাতিলের আপনার অনুরোধ ${decision} হয়েছে।${reason ? ` কারণ: ${reason}` : ""}`;
        subjectCore = `বাতিলের অনুরোধ ${decision}: ${str(vars, "subOrderNo")}`;
        break;
      case "admin_cancel_request_alert":
        body = `ভেন্ডর ${str(vars, "vendorName") || "(নামহীন)"} সাব-অর্ডার ${str(vars, "subOrderNo")}${orderNo ? ` (অর্ডার ${orderNo})` : ""} বাতিলের অনুরোধ করেছেন।${reason ? ` কারণ: ${reason}` : ""} স্টাফের সিদ্ধান্ত প্রয়োজন।`;
        subjectCore = `ভেন্ডর বাতিলের অনুরোধ: ${str(vars, "subOrderNo")}`;
        break;
      case "b2b_quotation_sent":
        body = `${str(vars, "businessName") ? `${str(vars, "businessName")}-এর জন্য ` : ""}কোটেশন প্রস্তুত: মোট ${amount}${date ? `, ${date} তারিখ পর্যন্ত বৈধ` : ""}। B2B পোর্টালে দেখে গ্রহণ করুন${str(vars, "link") ? `: ${str(vars, "link")}` : ""}।`;
        subjectCore = `কোটেশন প্রস্তুত — মোট ${amount}`;
        break;
      case "b2b_due_overdue":
        body = `${str(vars, "businessName") ? `${str(vars, "businessName")}: ` : ""}আপনার B2B বকেয়া ${amount} মেয়াদোত্তীর্ণ হয়েছে${date ? ` (সবচেয়ে পুরনো বকেয়ার তারিখ ${date})` : ""}। অনুগ্রহ করে পরিশোধের ব্যবস্থা করুন${str(vars, "link") ? `। বিস্তারিত: ${str(vars, "link")}` : ""}।`;
        subjectCore = `B2B বকেয়া মেয়াদোত্তীর্ণ — ${amount}`;
        break;
      case "b2b_rfq_received_admin":
        body = `${str(vars, "businessName") ? `${str(vars, "businessName")} থেকে ` : ""}নতুন B2B ${str(vars, "channel") === "BULK_CSV" ? "বাল্ক CSV অর্ডার" : "RFQ"} এসেছে: ${num(vars, "lineCount")}টি লাইন, আনুমানিক মোট ${amount}। Admin > B2B-তে দেখুন${str(vars, "link") ? `: ${str(vars, "link")}` : ""}।`;
        subjectCore = `${str(vars, "businessName") ? `${str(vars, "businessName")} থেকে ` : ""}নতুন B2B RFQ`;
        break;
    }
  }
  const prefix = store !== "" ? `${store}: ` : "";
  return {
    sms: `${prefix}${body}`,
    subject: store !== "" ? `${store} — ${subjectCore}` : subjectCore,
    emailText: `${body}\n\n${store !== "" ? `${store}\n` : ""}`.trimEnd(),
  };
}

/* ------------------------------------------------------------------ */
/* Recipient resolution (producer honesty check + send paths)          */
/* ------------------------------------------------------------------ */

export interface ProgrammeRecipient {
  phone: string;
  email: string;
  /** Stored locale when the recipient row has one (customers). */
  locale: Locale | null;
}

export async function resolveProgrammeRecipient(
  recipientType: ProgrammeRecipientType,
  recipientId: string,
): Promise<ProgrammeRecipient | null> {
  if (recipientType === "customer") {
    const row = await prisma.customer.findFirst({
      where: { id: recipientId, deletedAt: null },
      select: { phone: true, email: true, locale: true },
    });
    if (!row) return null;
    return { phone: row.phone ?? "", email: (row.email ?? "").trim(), locale: normalizeLocale(row.locale) };
  }
  if (recipientType === "affiliate") {
    const row = await prisma.affiliatePartner.findFirst({
      where: { id: recipientId, deletedAt: null },
      select: { phone: true, email: true },
    });
    if (!row) return null;
    return { phone: row.phone ?? "", email: (row.email ?? "").trim(), locale: null };
  }
  if (recipientType === "admin") {
    // Staff alert (Phase 6): the store's own support contact from
    // business identity. There is no per-admin phone/email directory
    // for notices, so support phone/email are the honest targets —
    // when no support phone is configured the SMS leg reports
    // recipient-phone-missing and the alert is email-only; when
    // neither is set both legs report missing (never a fake send).
    // recipientId is a sentinel ("store"); contact data is resolved
    // at send time and never rides in the job payload.
    try {
      const { getBusinessIdentity } = await import("../identity/business-identity");
      const identity = await getBusinessIdentity();
      return {
        phone: identity.supportPhone.trim(),
        email: identity.supportEmail.trim(),
        locale: null,
      };
    } catch {
      return { phone: "", email: "", locale: null };
    }
  }
  if (recipientType === "b2b") {
    // B2B buyer (W6): recipientId is the B2bCustomer id. The SMS
    // target is the B2B account phone (staff-created accounts may
    // not have a storefront Customer row yet); email + locale come
    // from the Customer account matched by that phone when one
    // exists — no Customer row means SMS-only in the store default
    // locale, never a guessed address.
    const account = await prisma.b2bCustomer.findFirst({
      where: { id: recipientId, deletedAt: null },
      select: { phone: true },
    });
    if (!account) return null;
    const customer = await prisma.customer.findFirst({
      where: { phone: account.phone, deletedAt: null },
      select: { email: true, locale: true },
    });
    return {
      phone: account.phone ?? "",
      email: (customer?.email ?? "").trim(),
      locale: normalizeLocale(customer?.locale),
    };
  }
  const row = await prisma.vendor.findFirst({
    where: { id: recipientId, deletedAt: null },
    select: { phone: true, email: true },
  });
  if (!row) return null;
  return { phone: row.phone ?? "", email: (row.email ?? "").trim(), locale: null };
}

async function storeIdentity(): Promise<{ storeName: string; locale: Locale }> {
  let storeName = "";
  let locale: Locale = "bn";
  try {
    const { getBusinessIdentity } = await import("../identity/business-identity");
    storeName = (await getBusinessIdentity()).storeName.trim();
  } catch {
    // Identity must never block a notice; prefix is omitted.
  }
  try {
    const { getSetting } = await import("../lib/settings");
    locale = normalizeLocale(await getSetting("general.locale")) ?? "bn";
  } catch {
    // Store default stays bn.
  }
  return { storeName, locale };
}

/** Merchant channel toggles (Settings catalogue, default on). A read
 *  failure fails CLOSED for SMS (it costs money per message) and
 *  closed for email too — a notice is never sent against a toggle
 *  state we could not verify; the outcome says "disabled". */
export async function programmeNoticeChannels(): Promise<{ sms: boolean; email: boolean }> {
  try {
    const { getSetting } = await import("../lib/settings");
    const [sms, email] = await Promise.all([
      getSetting("programme.notifications.sms_enabled"),
      getSetting("programme.notifications.email_enabled"),
    ]);
    return { sms: sms !== "false", email: email !== "false" };
  } catch {
    return { sms: false, email: false };
  }
}

/* ------------------------------------------------------------------ */
/* Producer                                                            */
/* ------------------------------------------------------------------ */

interface SmsQueueLike {
  add(name: string, data: SmsJob, opts: Record<string, unknown>): Promise<{ id?: string }>;
}
interface BullMqProducerShape {
  Queue: new (name: string, opts: { connection: unknown }) => SmsQueueLike;
}
interface RedisConstructorLike {
  new (url: string, options: { maxRetriesPerRequest: null; connectTimeout: number }): unknown;
}
interface IoRedisShape {
  default?: RedisConstructorLike;
  Redis?: RedisConstructorLike;
}

async function loadBullMq(): Promise<BullMqProducerShape> {
  return (await import("bullmq")) as unknown as BullMqProducerShape;
}
async function loadIoRedis(): Promise<IoRedisShape> {
  return (await import("ioredis")) as unknown as IoRedisShape;
}

let smsQueuePromise: Promise<SmsQueueLike> | null = null;
function getSmsQueue(): Promise<SmsQueueLike> {
  if (smsQueuePromise === null) {
    smsQueuePromise = (async () => {
      const redisUrl = process.env.REDIS_URL;
      if (redisUrl === undefined || redisUrl === "") throw new Error("REDIS_URL not set");
      const bullmq = await loadBullMq();
      const ioredis = await loadIoRedis();
      const RedisCtor = ioredis.default ?? ioredis.Redis;
      if (typeof RedisCtor !== "function") throw new Error("ioredis constructor missing");
      const connection = new RedisCtor(redisUrl, { maxRetriesPerRequest: null, connectTimeout: 2_000 });
      return new bullmq.Queue(QUEUE_NAMES.sms, { connection });
    })();
    smsQueuePromise.catch(() => {
      smsQueuePromise = null;
    });
  }
  return smsQueuePromise;
}

/** BullMQ custom job ids must not contain ":" — sanitise the dedupe
 *  key into the id; the NotificationLog ledger keeps the raw form. */
export function programmeNoticeJobId(
  kind: ProgrammeNoticeKind,
  dedupeKey: string,
  channel: "sms" | "email",
): string {
  const safe = dedupeKey.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return `programme-${kind}-${safe}-${channel}`.slice(0, 190);
}

export function programmeNoticeLedgerRef(kind: ProgrammeNoticeKind, dedupeKey: string): string {
  return `programme:${kind}:${dedupeKey}`.slice(0, 190);
}

export type ProgrammeNoticeChannelOutcome =
  | "queued"
  | "deduped"
  | "disabled"
  | "not_queued";

export interface ProgrammeNoticeResult {
  sms: ProgrammeNoticeChannelOutcome;
  email: ProgrammeNoticeChannelOutcome;
  /** Reason codes for not_queued legs (never contact data). */
  reasons: Partial<Record<"sms" | "email", string>>;
}

export interface EnqueueProgrammeNoticeInput {
  kind: ProgrammeNoticeKind;
  recipientType: ProgrammeRecipientType;
  recipientId: string;
  /** Stable per logical notice, e.g. the order/referral/commission
   *  id (+ side). Same key ⇒ same notice, never sent twice. */
  dedupeKey: string;
  vars: ProgrammeNoticeVars;
  orderId?: string;
}

async function alreadyNotified(
  channel: "SMS" | "EMAIL",
  kind: ProgrammeNoticeKind,
  dedupeKey: string,
): Promise<boolean> {
  try {
    const row = await prisma.notificationLog.findFirst({
      where: {
        channel,
        templateKey: kind,
        recipientRef: programmeNoticeLedgerRef(kind, dedupeKey),
        status: { in: ["QUEUED", "SENT"] },
      },
      select: { id: true },
    });
    return row !== null;
  } catch {
    return false; // ledger unreadable: BullMQ jobId still dedupes
  }
}

async function recordQueued(
  channel: "SMS" | "EMAIL",
  input: EnqueueProgrammeNoticeInput,
): Promise<void> {
  try {
    await prisma.notificationLog.create({
      data: {
        channel,
        templateKey: input.kind,
        recipientRef: programmeNoticeLedgerRef(input.kind, input.dedupeKey),
        orderId: input.orderId ?? null,
        status: "QUEUED",
      },
    });
  } catch {
    // The job is queued; a lost ledger row only weakens long-term
    // dedupe (jobId layer still applies while the job lives).
  }
}

/**
 * Enqueue one programme notice on both channels (subject to toggles
 * and recipient contact data). Never throws.
 */
export async function enqueueProgrammeNotice(
  input: EnqueueProgrammeNoticeInput,
): Promise<ProgrammeNoticeResult> {
  const result: ProgrammeNoticeResult = { sms: "not_queued", email: "not_queued", reasons: {} };
  try {
    const [channels, recipient] = await Promise.all([
      programmeNoticeChannels(),
      resolveProgrammeRecipient(input.recipientType, input.recipientId).catch(() => null),
    ]);
    if (recipient === null) {
      result.reasons.sms = "recipient-not-found";
      result.reasons.email = "recipient-not-found";
      return result;
    }

    // SMS leg
    if (!channels.sms) {
      result.sms = "disabled";
    } else if (recipient.phone.trim() === "") {
      result.reasons.sms = "recipient-phone-missing";
    } else if (await alreadyNotified("SMS", input.kind, input.dedupeKey)) {
      result.sms = "deduped";
    } else if (process.env.REDIS_URL === undefined || process.env.REDIS_URL === "") {
      result.reasons.sms = "queue-unavailable: REDIS_URL not set";
    } else {
      const jobId = programmeNoticeJobId(input.kind, input.dedupeKey, "sms");
      const job: SmsJob = {
        orderId: input.orderId,
        templateKey: input.kind,
        recipientRef: input.recipientId,
        jobKind: "programme-notice",
        noticeKind: input.kind,
        recipientType: input.recipientType,
        noticeVars: input.vars,
        idempotencyKey: jobId,
      };
      try {
        const queue = await getSmsQueue();
        await queue.add("programme-notice-sms", job, {
          ...bullMqJobOptions(QUEUE_NAMES.sms),
          jobId,
        });
        result.sms = "queued";
        await recordQueued("SMS", input);
      } catch (error) {
        result.reasons.sms = `queue-unavailable: ${error instanceof Error ? error.name : "unknown-error"}`;
      }
    }

    // Email leg
    if (!channels.email) {
      result.email = "disabled";
    } else if (recipient.email === "") {
      result.reasons.email = "recipient-email-missing";
    } else if (await alreadyNotified("EMAIL", input.kind, input.dedupeKey)) {
      result.email = "deduped";
    } else {
      const jobId = programmeNoticeJobId(input.kind, input.dedupeKey, "email");
      const job: EmailJob = {
        orderId: input.orderId,
        templateKey: "programme_notice",
        recipientRef: input.recipientId,
        noticeKind: input.kind,
        recipientType: input.recipientType,
        noticeVars: input.vars,
        idempotencyKey: jobId,
      };
      const outcome = await enqueueEmailJob(job, "programme-notice-email");
      if (outcome.email === "queued") {
        result.email = "queued";
        await recordQueued("EMAIL", input);
      } else {
        result.reasons.email = outcome.reason;
      }
    }
    return result;
  } catch (error) {
    const reason = `producer-error: ${error instanceof Error ? error.name : "unknown-error"}`;
    result.reasons.sms ??= reason;
    result.reasons.email ??= reason;
    return result;
  }
}

/* ------------------------------------------------------------------ */
/* Send paths (worker process)                                         */
/* ------------------------------------------------------------------ */

function parseNoticeJob(job: {
  noticeKind?: string;
  recipientType?: string;
  recipientRef: string;
  noticeVars?: Record<string, string | number>;
}): {
  kind: ProgrammeNoticeKind;
  recipientType: ProgrammeRecipientType;
  recipientId: string;
  vars: ProgrammeNoticeVars;
} | null {
  if (!isProgrammeNoticeKind(job.noticeKind)) return null;
  if (
    job.recipientType !== "customer" &&
    job.recipientType !== "affiliate" &&
    job.recipientType !== "vendor" &&
    job.recipientType !== "admin" &&
    job.recipientType !== "b2b"
  ) {
    return null;
  }
  if (!job.recipientRef) return null;
  return {
    kind: job.noticeKind,
    recipientType: job.recipientType,
    recipientId: job.recipientRef,
    vars: job.noticeVars ?? {},
  };
}

export interface ProgrammeSmsSendDeps {
  smsProvider: (providerName: string | null) => Promise<SmsProvider>;
}

export async function processProgrammeSmsJob(
  job: SmsJob,
  deps: ProgrammeSmsSendDeps,
): Promise<HandlerResult> {
  const parsed = parseNoticeJob(job);
  if (parsed === null) {
    return { status: "skipped", ref: job.recipientRef, detail: "malformed programme-notice payload" };
  }
  const ref = `${parsed.kind}:${parsed.recipientId}`;
  const recipient = await resolveProgrammeRecipient(parsed.recipientType, parsed.recipientId);
  if (recipient === null) return { status: "skipped", ref, detail: "recipient not found at send time" };
  if (recipient.phone.trim() === "") {
    return { status: "skipped", ref, detail: "recipient has no phone on file" };
  }
  const identity = await storeIdentity();
  const locale = recipient.locale ?? identity.locale;
  const rendered = renderProgrammeNotice(parsed.kind, locale, parsed.vars, identity.storeName);
  const provider = await deps.smsProvider(null);
  const result = await provider.send({
    toPhone: recipient.phone,
    message: rendered.sms,
    templateKey: parsed.kind,
    orderId: job.orderId ?? null,
  });
  if (result.status === "failed") throw new Error("PROVIDER_FAILED:sms");
  return {
    status: "succeeded",
    ref: result.messageId,
    detail:
      provider.config.mode === "sandbox"
        ? "programme SMS sandbox (simulated, not delivered)"
        : "programme SMS via adapter",
  };
}

export interface ProgrammeEmailSendDeps {
  /** Real transport or null when unconfigured (honest SKIP). */
  emailTransport: () => Promise<EmailProvider | null>;
}

export async function processProgrammeEmailJob(
  job: EmailJob,
  deps: ProgrammeEmailSendDeps,
): Promise<HandlerResult> {
  const parsed = parseNoticeJob(job);
  if (parsed === null) {
    return { status: "skipped", ref: job.recipientRef, detail: "malformed programme_notice payload" };
  }
  const ref = `${parsed.kind}:${parsed.recipientId}`;
  const provider = await deps.emailTransport();
  if (provider === null) {
    return { status: "skipped", ref, detail: "email transport not configured (Settings email.*)" };
  }
  const recipient = await resolveProgrammeRecipient(parsed.recipientType, parsed.recipientId);
  if (recipient === null) return { status: "skipped", ref, detail: "recipient not found at send time" };
  if (recipient.email === "") {
    return { status: "skipped", ref, detail: "recipient has no email on file" };
  }
  const identity = await storeIdentity();
  const locale = recipient.locale ?? identity.locale;
  const rendered = renderProgrammeNotice(parsed.kind, locale, parsed.vars, identity.storeName);
  const result = await provider.send({
    to: recipient.email,
    subject: rendered.subject,
    body: rendered.emailText,
    html: plainTextToHtml(rendered.emailText, locale),
    templateKey: parsed.kind,
    orderId: job.orderId ?? null,
    idempotencyKey: job.idempotencyKey ?? programmeNoticeJobId(parsed.kind, parsed.recipientId, "email"),
  });
  if (result.status === "failed") throw new Error("EMAIL_SEND_FAILED:provider");
  return { status: "succeeded", ref: result.messageId, detail: "programme email via adapter" };
}
