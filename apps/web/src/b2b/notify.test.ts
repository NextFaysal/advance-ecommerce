/**
 * B2B notifications W6 unit proof — producers, bilingual templates,
 * fail-soft, flag gating, overdue-sweep idempotency.
 *
 * STUBBED: the programme-notice enqueue seam (injected deps) — the
 * stub reproduces the engine's dedupe-ledger contract (same
 * kind+dedupeKey ⇒ "deduped", no second send) and records every
 * input, so recipient/vars/dedupe assertions are exact. Flag read,
 * business-name lookup, sweep candidate/aging reads are injected
 * fakes. REAL: notify.ts producer logic + renderProgrammeNotice
 * templates + formatPoisha. No SMS/email is sent; no DB is touched
 * (prisma is imported by the modules but never queried here).
 * Recipient phone/email/locale resolution lives in the engine
 * (resolveProgrammeRecipient, DB-backed) and is NOT covered here.
 *
 * Run: npx tsx --test src/b2b/notify.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  notifyAdminB2bRfqReceived,
  notifyB2bDueOverdue,
  notifyB2bQuotationSent,
  sweepB2bOverdueNotices,
  type B2bNotifyDeps,
} from "./notify";
import {
  renderProgrammeNotice,
  type EnqueueProgrammeNoticeInput,
  type ProgrammeNoticeResult,
} from "../jobs/programme-notice";
import type { B2bAging } from "./balances";

/** Enqueue stub with the engine's ledger-dedupe contract. */
function stubEnqueue() {
  const calls: EnqueueProgrammeNoticeInput[] = [];
  const ledger = new Set<string>();
  let sent = 0;
  const enqueue = async (
    input: EnqueueProgrammeNoticeInput,
  ): Promise<ProgrammeNoticeResult> => {
    calls.push(input);
    const key = `${input.kind}:${input.dedupeKey}`;
    if (ledger.has(key)) return { sms: "deduped", email: "deduped", reasons: {} };
    ledger.add(key);
    sent += 1;
    return { sms: "queued", email: "queued", reasons: {} };
  };
  return { enqueue, calls, sentCount: () => sent };
}

function deps(
  stub: ReturnType<typeof stubEnqueue>,
  overrides: Partial<B2bNotifyDeps> = {},
): Partial<B2bNotifyDeps> {
  return {
    enqueue: stub.enqueue,
    flagEnabled: async () => true,
    businessNameFor: async () => "Rahim Traders",
    appBaseUrl: () => "https://shop.example.com",
    log: () => {},
    ...overrides,
  };
}

const QUOTATION = {
  id: "quo_1",
  b2bCustomerId: "b2b_1",
  totalPoisha: 1_250_050,
  validUntil: "2026-12-18",
  updatedAt: "2026-12-11T04:00:00.000Z",
};

test("quotation sent: buyer recipient, vars, dedupe on send stamp", async () => {
  const stub = stubEnqueue();
  const out = await notifyB2bQuotationSent(QUOTATION, deps(stub));
  assert.equal(out.sms, "queued");
  assert.equal(stub.calls.length, 1);
  const call = stub.calls[0] as EnqueueProgrammeNoticeInput;
  assert.equal(call.kind, "b2b_quotation_sent");
  assert.equal(call.recipientType, "b2b");
  assert.equal(call.recipientId, "b2b_1");
  assert.equal(call.dedupeKey, "quotation:quo_1:sent:2026-12-11T04:00:00.000Z");
  assert.equal(call.vars.businessName, "Rahim Traders");
  assert.equal(call.vars.amountPoisha, 1_250_050);
  assert.equal(call.vars.date, "2026-12-18");
  assert.equal(call.vars.link, "https://shop.example.com/account/b2b");

  // Retry of the SAME send dedupes; recall + re-send (new
  // updatedAt) is a new notice.
  const retry = await notifyB2bQuotationSent(QUOTATION, deps(stub));
  assert.equal(retry.sms, "deduped");
  const resent = await notifyB2bQuotationSent(
    { ...QUOTATION, updatedAt: "2026-12-12T04:00:00.000Z", validUntil: "2026-12-19" },
    deps(stub),
  );
  assert.equal(resent.sms, "queued");
  assert.equal(stub.sentCount(), 2);
});

test("quotation sent template: bn + en carry business, taka total, date, link", () => {
  const vars = {
    businessName: "Rahim Traders",
    amountPoisha: 1_250_050,
    date: "2026-12-18",
    link: "https://shop.example.com/account/b2b",
  };
  const bn = renderProgrammeNotice("b2b_quotation_sent", "bn", vars, "KIRON");
  assert.match(bn.sms, /KIRON:/);
  assert.match(bn.sms, /Rahim Traders/);
  assert.match(bn.sms, /৳12,500\.50/);
  assert.match(bn.sms, /2026-12-18/);
  assert.match(bn.sms, /account\/b2b/);
  const en = renderProgrammeNotice("b2b_quotation_sent", "en", vars, "KIRON");
  assert.match(en.sms, /quotation for Rahim Traders is ready: total ৳12,500\.50, valid until 2026-12-18/);
  assert.match(en.subject, /Quotation ready/);
});

test("rfq admin alert: admin recipient, channel/lines/estimate vars", async () => {
  const stub = stubEnqueue();
  const out = await notifyAdminB2bRfqReceived(
    {
      quotation: { id: "quo_9", totalPoisha: 500_000, lines: [{}, {}, {}] as never[] },
      businessName: "Karim Store",
      channel: "BULK_CSV",
    },
    deps(stub),
  );
  assert.equal(out.sms, "queued");
  const call = stub.calls[0] as EnqueueProgrammeNoticeInput;
  assert.equal(call.kind, "b2b_rfq_received_admin");
  assert.equal(call.recipientType, "admin");
  assert.equal(call.recipientId, "store");
  assert.equal(call.dedupeKey, "rfq:quo_9");
  assert.equal(call.vars.channel, "BULK_CSV");
  assert.equal(call.vars.lineCount, 3);
  assert.equal(call.vars.amountPoisha, 500_000);
  assert.equal(call.vars.link, "https://shop.example.com/admin/b2b");

  const bn = renderProgrammeNotice("b2b_rfq_received_admin", "bn", call.vars, "KIRON");
  assert.match(bn.sms, /Karim Store/);
  assert.match(bn.sms, /বাল্ক CSV/);
  assert.match(bn.sms, /৳5,000/);
  const en = renderProgrammeNotice(
    "b2b_rfq_received_admin",
    "en",
    { ...call.vars, channel: "PORTAL_FORM" },
    "KIRON",
  );
  assert.match(en.sms, /New B2B RFQ from Karim Store: 3 line\(s\), estimated total ৳5,000/);
});

test("due overdue template: bn + en carry amount, oldest date, link", () => {
  const vars = {
    businessName: "Rahim Traders",
    amountPoisha: 750_000,
    date: "2026-11-20",
    link: "https://shop.example.com/account/b2b",
  };
  const bn = renderProgrammeNotice("b2b_due_overdue", "bn", vars, "KIRON");
  assert.match(bn.sms, /৳7,500/);
  assert.match(bn.sms, /2026-11-20/);
  assert.match(bn.sms, /মেয়াদোত্তীর্ণ/);
  const en = renderProgrammeNotice("b2b_due_overdue", "en", vars, "KIRON");
  assert.match(en.sms, /৳7,500 of your B2B due is overdue \(oldest due date 2026-11-20\)/);
});

test("fail-soft: enqueue throws ⇒ producer resolves not_queued, never throws", async () => {
  const throwing: Partial<B2bNotifyDeps> = {
    enqueue: async () => {
      throw new Error("queue exploded");
    },
    flagEnabled: async () => true,
    businessNameFor: async () => "Rahim Traders",
    appBaseUrl: () => "",
    log: () => {},
  };
  // This is the hook contract: the send/submission operation awaits
  // the producer and proceeds — a throw here would fail it.
  const sent = await notifyB2bQuotationSent(QUOTATION, throwing);
  assert.equal(sent.sms, "not_queued");
  assert.match(sent.reasons.sms ?? "", /producer-error/);
  const rfq = await notifyAdminB2bRfqReceived(
    { quotation: { id: "q", totalPoisha: 1, lines: [] }, businessName: "X", channel: "PORTAL_FORM" },
    throwing,
  );
  assert.equal(rfq.email, "not_queued");
  const overdue = await notifyB2bDueOverdue(
    {
      b2bCustomerId: "b2b_1",
      businessName: "X",
      overduePoisha: 100,
      oldestDueDate: "2026-11-20",
      oldestOverdueOrderId: "ord_1",
    },
    throwing,
  );
  assert.equal(overdue.sms, "not_queued");
});

test("flag off: nothing enqueued, honest skipped outcome", async () => {
  const stub = stubEnqueue();
  const off = deps(stub, { flagEnabled: async () => false });
  const sent = await notifyB2bQuotationSent(QUOTATION, off);
  assert.equal(sent.skipped, "flag-off:module.b2b");
  const rfq = await notifyAdminB2bRfqReceived(
    { quotation: { id: "q", totalPoisha: 1, lines: [] }, businessName: "X", channel: "PORTAL_FORM" },
    off,
  );
  assert.equal(rfq.skipped, "flag-off:module.b2b_portal");
  assert.equal(stub.calls.length, 0);
});

function agingFixture(): Map<string, B2bAging> {
  const buckets = {
    currentPoisha: 100_000,
    days1To30Poisha: 400_000,
    days31To60Poisha: 350_000,
    days61To90Poisha: 0,
    days90PlusPoisha: 0,
    totalPoisha: 850_000,
  };
  return new Map([
    [
      "+8801712345678",
      {
        buckets,
        oldestDueDate: "2026-11-20",
        orders: [
          { orderId: "ord_old", orderNo: "B2B-1", b2bDueDate: "2026-11-20", remainingPoisha: 350_000, daysOverdue: 21, bucket: "days1To30" },
          { orderId: "ord_mid", orderNo: "B2B-2", b2bDueDate: "2026-12-05", remainingPoisha: 400_000, daysOverdue: 6, bucket: "days1To30" },
          { orderId: "ord_new", orderNo: "B2B-3", b2bDueDate: "2027-01-10", remainingPoisha: 100_000, daysOverdue: 0, bucket: "current" },
        ],
      },
    ],
    [
      // Stale stored oldestDueDate pre-selected this buyer, but the
      // order-derived truth says nothing is overdue any more.
      "+8801812345678",
      {
        buckets: { ...buckets, currentPoisha: 0, days1To30Poisha: 0, days31To60Poisha: 0, totalPoisha: 0 },
        oldestDueDate: null,
        orders: [],
      },
    ],
  ]);
}

test("overdue sweep: order-derived amount, settled buyer skipped, idempotent re-run", async () => {
  const stub = stubEnqueue();
  const sweepDeps = {
    ...deps(stub),
    listCandidates: async () => [
      { id: "b2b_1", companyName: "Rahim Traders", phone: "+8801712345678" },
      { id: "b2b_2", companyName: "Settled Store", phone: "+8801812345678" },
    ],
    agingByPhone: async () => agingFixture(),
  };
  const now = new Date("2026-12-11T00:00:00.000Z");

  const first = await sweepB2bOverdueNotices(now, sweepDeps);
  assert.deepEqual(
    { c: first.candidates, o: first.overdue, n: first.notices, d: first.deduped },
    { c: 2, o: 1, n: 1, d: 0 },
  );
  assert.equal(stub.sentCount(), 1);
  const call = stub.calls[0] as EnqueueProgrammeNoticeInput;
  assert.equal(call.kind, "b2b_due_overdue");
  assert.equal(call.recipientType, "b2b");
  assert.equal(call.recipientId, "b2b_1");
  // Overdue amount excludes the not-yet-due order (100_000 current).
  assert.equal(call.vars.amountPoisha, 750_000);
  assert.equal(call.vars.date, "2026-11-20");
  assert.equal(call.dedupeKey, "overdue:b2b_1:ord_old");
  // No phone number rides in the payload or dedupe key.
  assert.doesNotMatch(JSON.stringify(call), /8801712345678/);

  // Second run (next 6h tick): same oldest overdue order ⇒ the
  // ledger dedupes, nothing new is sent.
  const second = await sweepB2bOverdueNotices(now, sweepDeps);
  assert.equal(second.notices, 1);
  assert.equal(second.deduped, 1);
  assert.equal(stub.sentCount(), 1);
});

test("overdue sweep: flag off ⇒ no candidate read, no notices", async () => {
  const stub = stubEnqueue();
  let candidatesRead = false;
  const out = await sweepB2bOverdueNotices(new Date(), {
    ...deps(stub, { flagEnabled: async () => false }),
    listCandidates: async () => {
      candidatesRead = true;
      return [];
    },
    agingByPhone: async () => new Map(),
  });
  assert.equal(out.skippedFlagOff, true);
  assert.equal(candidatesRead, false);
  assert.equal(stub.calls.length, 0);
});
