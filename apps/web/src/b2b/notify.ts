/**
 * B2B notifications — full-ready programme W6 (2026-12-11, audit §3
 * High #6: "zero notifications in either direction").
 *
 * Typed producers over the programme-notice engine
 * (src/jobs/programme-notice.ts) — the house seam for bilingual
 * SMS + email notices (loyalty / affiliate / vendor already ride
 * it): merchant channel toggles, NotificationLog dedupe ledger,
 * recipient + locale resolved at send time, honest outcomes
 * (queued / deduped / disabled / not_queued + reason), never a
 * fake send. Delivery needs the worker process + Redis, exactly
 * like every other programme notice; on an install without them
 * the outcome is an honest not_queued, logged below.
 *
 * Notices:
 *  - b2b_quotation_sent — buyer, when staff send (or re-send after
 *    recall) a quotation. Hook: transitionStaffQuotation SENT path.
 *  - b2b_rfq_received_admin — store support contact ("admin"
 *    recipient: support phone/email from business identity, the
 *    Phase-6 cancel-request alert route), on buyer RFQ / bulk CSV
 *    submission. Hook: createB2bQuotationRequest success path.
 *    The automation engine has no B2B trigger and the inbox is a
 *    customer-conversation surface, so the programme admin alert
 *    is the house-consistent route; the existing
 *    b2b.quotation_requested AuditLog row remains the record.
 *  - b2b_due_overdue — buyer, once per overdue episode, from
 *    sweepB2bOverdueNotices below.
 *
 * FAIL-SOFT CONTRACT: every producer here resolves, never throws.
 * A notification failure (queue down, seam error, flag read error)
 * is logged with the honest outcome and can never fail the send /
 * submission operation that triggered it. Logs carry entity ids
 * and outcome codes only — never a phone number or email.
 *
 * FLAGS: buyer notices require module.b2b (the module that owns
 * quotations/credit); the RFQ admin alert requires
 * module.b2b_portal (the flag the submission itself was accepted
 * under — if the portal is on but the admin module off, the alert
 * is exactly what stops the RFQ being invisible). Both off ⇒ no
 * B2B operation can happen and nothing notifies.
 */
import { prisma } from "@advance-ecommerce/db";
import {
  enqueueProgrammeNotice,
  type EnqueueProgrammeNoticeInput,
  type ProgrammeNoticeResult,
} from "../jobs/programme-notice";
import { b2bAgingByPhone, type B2bAging } from "./balances";
import type { B2bQuotationRequestMeta, Quotation } from "./types";

export type { ProgrammeNoticeResult };

export interface B2bNotifyOutcome extends ProgrammeNoticeResult {
  /** Set when the notice was not even attempted (flag off / error). */
  skipped?: string;
}

export interface B2bNotifyDeps {
  enqueue: (input: EnqueueProgrammeNoticeInput) => Promise<ProgrammeNoticeResult>;
  flagEnabled: (key: string) => Promise<boolean>;
  businessNameFor: (b2bCustomerId: string) => Promise<string>;
  /** Public app origin for portal/admin links; "" omits the link. */
  appBaseUrl: () => string;
  log: (message: string) => void;
}

async function defaultFlagEnabled(key: string): Promise<boolean> {
  const { ensureDbFeatureFlags } = await import("../lib/feature-flags-db");
  await ensureDbFeatureFlags().catch(() => {});
  const { isFeatureEnabled } = await import("../lib/feature-flags");
  return isFeatureEnabled(key);
}

const defaultDeps: B2bNotifyDeps = {
  enqueue: enqueueProgrammeNotice,
  flagEnabled: defaultFlagEnabled,
  businessNameFor: async (b2bCustomerId) => {
    const row = await prisma.b2bCustomer.findFirst({
      where: { id: b2bCustomerId, deletedAt: null },
      select: { companyName: true },
    });
    return row?.companyName ?? "";
  },
  appBaseUrl: () => (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/$/, ""),
  log: (message) => console.info(message),
};

function resolveDeps(deps?: Partial<B2bNotifyDeps>): B2bNotifyDeps {
  return { ...defaultDeps, ...deps };
}

function skippedOutcome(reason: string): B2bNotifyOutcome {
  return { sms: "not_queued", email: "not_queued", reasons: {}, skipped: reason };
}

async function produce(
  deps: B2bNotifyDeps,
  flagKey: string,
  input: EnqueueProgrammeNoticeInput,
): Promise<B2bNotifyOutcome> {
  try {
    if (!(await deps.flagEnabled(flagKey))) {
      deps.log(`[b2b-notify] ${input.kind} skipped: ${flagKey} is off (entity ${input.dedupeKey})`);
      return skippedOutcome(`flag-off:${flagKey}`);
    }
    const result = await deps.enqueue(input);
    const reasons = Object.entries(result.reasons)
      .map(([channel, reason]) => `${channel}=${reason}`)
      .join(" ");
    deps.log(
      `[b2b-notify] ${input.kind} entity ${input.dedupeKey}: sms=${result.sms} email=${result.email}${reasons ? ` (${reasons})` : ""}`,
    );
    return result;
  } catch (error) {
    // The engine itself never throws; this guards the flag read /
    // business-name lookup / a future seam change. The triggering
    // operation must succeed regardless.
    const reason = `producer-error: ${error instanceof Error ? error.name : "unknown-error"}`;
    deps.log(`[b2b-notify] ${input.kind} entity ${input.dedupeKey}: ${reason}`);
    return { sms: "not_queued", email: "not_queued", reasons: { sms: reason, email: reason } };
  }
}

function portalLink(deps: B2bNotifyDeps): string {
  const base = deps.appBaseUrl();
  return base === "" ? "" : `${base}/account/b2b`;
}

/**
 * Buyer notice: staff sent (or re-sent after recall) a quotation.
 * Dedupe keys on the quotation's updatedAt — the send transition
 * stamps it, so a retried producer call for the same send dedupes
 * while a recall + re-send (new updatedAt) is a new notice.
 */
export async function notifyB2bQuotationSent(
  quotation: Pick<Quotation, "id" | "b2bCustomerId" | "totalPoisha" | "validUntil" | "updatedAt">,
  deps?: Partial<B2bNotifyDeps>,
): Promise<B2bNotifyOutcome> {
  const d = resolveDeps(deps);
  let businessName = "";
  try {
    businessName = await d.businessNameFor(quotation.b2bCustomerId);
  } catch {
    // Name lookup must never block the notice; template still reads.
  }
  return produce(d, "module.b2b", {
    kind: "b2b_quotation_sent",
    recipientType: "b2b",
    recipientId: quotation.b2bCustomerId,
    dedupeKey: `quotation:${quotation.id}:sent:${quotation.updatedAt}`,
    vars: {
      businessName,
      amountPoisha: quotation.totalPoisha,
      date: quotation.validUntil,
      link: portalLink(d),
    },
  });
}

/**
 * Admin alert: a buyer submitted an RFQ / bulk CSV request. One
 * alert per submission (the quotation id is minted per request).
 * Amount is the group-priced estimate snapshotted at submission —
 * labelled "estimated" in the template, staff re-price on review.
 */
export async function notifyAdminB2bRfqReceived(
  input: {
    quotation: Pick<Quotation, "id" | "totalPoisha" | "lines">;
    businessName: string;
    channel: B2bQuotationRequestMeta["channel"];
  },
  deps?: Partial<B2bNotifyDeps>,
): Promise<B2bNotifyOutcome> {
  const d = resolveDeps(deps);
  const base = d.appBaseUrl();
  return produce(d, "module.b2b_portal", {
    kind: "b2b_rfq_received_admin",
    recipientType: "admin",
    recipientId: "store",
    dedupeKey: `rfq:${input.quotation.id}`,
    vars: {
      businessName: input.businessName,
      channel: input.channel,
      lineCount: input.quotation.lines.length,
      amountPoisha: input.quotation.totalPoisha,
      link: base === "" ? "" : `${base}/admin/b2b`,
    },
  });
}

/**
 * Buyer notice: part of the due is overdue. Dedupe keys on the
 * oldest overdue ORDER — while that order remains the oldest
 * unpaid, re-runs dedupe; once it is settled and a later order
 * becomes the oldest overdue, that is a new episode and notifies
 * again. (A settled order revived by a refund would dedupe
 * against its original notice — accepted, the amount is then
 * visible in the portal/aging report.)
 */
export async function notifyB2bDueOverdue(
  input: {
    b2bCustomerId: string;
    businessName: string;
    overduePoisha: number;
    oldestDueDate: string;
    oldestOverdueOrderId: string;
  },
  deps?: Partial<B2bNotifyDeps>,
): Promise<B2bNotifyOutcome> {
  const d = resolveDeps(deps);
  return produce(d, "module.b2b", {
    kind: "b2b_due_overdue",
    recipientType: "b2b",
    recipientId: input.b2bCustomerId,
    dedupeKey: `overdue:${input.b2bCustomerId}:${input.oldestOverdueOrderId}`,
    vars: {
      businessName: input.businessName,
      amountPoisha: input.overduePoisha,
      date: input.oldestDueDate,
      link: portalLink(d),
    },
  });
}

/* ------------------------------------------------------------------ */
/* Overdue sweep                                                       */
/* ------------------------------------------------------------------ */

export interface B2bOverdueCandidate {
  id: string;
  companyName: string;
  phone: string;
}

export interface B2bOverdueSweepDeps extends Partial<B2bNotifyDeps> {
  /** Accounts whose stored oldestDueDate is before today (cheap
   *  pre-filter; order-derived aging below is the truth). */
  listCandidates: (todayIso: string, limit: number) => Promise<B2bOverdueCandidate[]>;
  agingByPhone: (phones: readonly string[], todayIso: string) => Promise<Map<string, B2bAging>>;
}

export interface B2bOverdueSweepSummary {
  candidates: number;
  /** Buyers with a genuinely overdue amount at sweep time. */
  overdue: number;
  /** Notices attempted (queued or deduped by the ledger). */
  notices: number;
  deduped: number;
  skippedFlagOff: boolean;
}

const SWEEP_CANDIDATE_LIMIT = 1_000;

/**
 * Idempotent overdue-notice sweep. Selection is order-derived
 * (b2bAgingByPhone — remaining from real Payment/Refund rows), so
 * a stale stored oldestDueDate can pre-select a buyer but can
 * never cause a wrong amount or a notice for a settled account.
 * Re-running sends nothing new: the programme-notice dedupe
 * ledger keys each notice to the oldest overdue order.
 *
 * Wiring: a section of processProgrammeSweeps
 * (src/jobs/programme-sweeps.ts), which the worker entrypoint
 * runs repeatably every 6h (scripts/worker.ts). There is no
 * scheduler on a Vercel-only install — there this sweep simply
 * does not run until a worker (or an external scheduler calling
 * processProgrammeSweeps) exists; nothing here fakes one.
 */
export async function sweepB2bOverdueNotices(
  now: Date = new Date(),
  deps?: B2bOverdueSweepDeps,
): Promise<B2bOverdueSweepSummary> {
  const d = resolveDeps(deps);
  const summary: B2bOverdueSweepSummary = {
    candidates: 0,
    overdue: 0,
    notices: 0,
    deduped: 0,
    skippedFlagOff: false,
  };
  if (!(await d.flagEnabled("module.b2b"))) {
    summary.skippedFlagOff = true;
    return summary;
  }
  const todayIso = now.toISOString().slice(0, 10);
  const listCandidates =
    deps?.listCandidates ??
    (async (today: string, limit: number) =>
      prisma.b2bCustomer.findMany({
        where: {
          deletedAt: null,
          oldestDueDate: { not: null, lt: new Date(`${today}T00:00:00.000Z`) },
        },
        select: { id: true, companyName: true, phone: true },
        orderBy: { oldestDueDate: "asc" },
        take: limit,
      }));
  const agingByPhone = deps?.agingByPhone ?? b2bAgingByPhone;

  const candidates = await listCandidates(todayIso, SWEEP_CANDIDATE_LIMIT);
  summary.candidates = candidates.length;
  if (candidates.length === 0) return summary;

  const aging = await agingByPhone(
    candidates.map((c) => c.phone),
    todayIso,
  );
  for (const candidate of candidates) {
    const account = aging.get(candidate.phone);
    if (!account) continue;
    const overdueOrders = account.orders.filter((o) => o.daysOverdue > 0);
    const overduePoisha = overdueOrders.reduce((sum, o) => sum + o.remainingPoisha, 0);
    if (overduePoisha <= 0 || overdueOrders.length === 0) continue;
    // Aging orders are oldest-due-first (balances.ts ordering).
    const oldest = overdueOrders[0] as (typeof overdueOrders)[number];
    summary.overdue += 1;
    const outcome = await notifyB2bDueOverdue(
      {
        b2bCustomerId: candidate.id,
        businessName: candidate.companyName,
        overduePoisha,
        oldestDueDate: oldest.b2bDueDate ?? account.oldestDueDate ?? "",
        oldestOverdueOrderId: oldest.orderId,
      },
      d,
    );
    summary.notices += 1;
    if (outcome.sms === "deduped" && outcome.email === "deduped") summary.deduped += 1;
  }
  return summary;
}
