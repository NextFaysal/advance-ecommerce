/**
 * Phase 6 unit proof — affiliate application/sale/payout notice
 * templates, vendor parcel/cancel notice templates, dedupe keys,
 * and the affiliate maturation guards (suspended partner / closed
 * order held PENDING). Pure helpers only; DB paths are covered by
 * the claim/dedupe design in programme-notice + programme-sweeps.
 * Run: npx tsx --test src/jobs/programme-phase6.test.ts (from apps/web)
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  programmeNoticeJobId,
  programmeNoticeLedgerRef,
  renderProgrammeNotice,
  type ProgrammeNoticeKind,
} from "./programme-notice";
import { affiliateMaturationDecision } from "./programme-sweeps";

const PHASE6_KINDS: ProgrammeNoticeKind[] = [
  "affiliate_application_decision",
  "affiliate_sale_pending",
  "affiliate_payout_decision",
  "affiliate_payout_paid",
  "vendor_parcel_shipped",
  "vendor_cancel_decision",
  "admin_cancel_request_alert",
];

const VARS = {
  amountPoisha: 150_050,
  orderNo: "ORD-1",
  subOrderNo: "SUB-1",
  decision: "APPROVED",
  reason: "documents incomplete",
  code: "NAZMUL10",
  date: "2026-12-24",
  provider: "steadfast",
  trackingId: "TRK123",
  vendorName: "Rahim Traders",
};

test("phase6 templates render bn + en, store prefix, no placeholders", () => {
  for (const kind of PHASE6_KINDS) {
    const bn = renderProgrammeNotice(kind, "bn", VARS, "Watchdokan");
    const en = renderProgrammeNotice(kind, "en", VARS, "Watchdokan");
    assert.ok(bn.sms.startsWith("Watchdokan: "), kind);
    assert.ok(en.sms.startsWith("Watchdokan: "), kind);
    assert.ok(bn.subject.includes("Watchdokan"), kind);
    assert.ok(en.subject.includes("Watchdokan"), kind);
    assert.notEqual(bn.sms, en.sms, kind);
    assert.ok(!en.sms.includes("undefined") && !bn.sms.includes("undefined"), kind);
    const bare = renderProgrammeNotice(kind, "en", {}, "");
    assert.ok(!bare.sms.startsWith(": "), kind);
    assert.ok(!bare.sms.includes("undefined"), kind);
  }
});

test("application decision: approved carries code, rejected carries reason", () => {
  const okEn = renderProgrammeNotice("affiliate_application_decision", "en", VARS, "Shop");
  assert.ok(okEn.sms.includes("NAZMUL10"));
  assert.ok(!okEn.sms.includes("documents incomplete"));
  const noVars = { ...VARS, decision: "REJECTED" };
  const noEn = renderProgrammeNotice("affiliate_application_decision", "en", noVars, "Shop");
  assert.ok(noEn.sms.includes("rejected"));
  assert.ok(noEn.sms.includes("documents incomplete"));
  const noBn = renderProgrammeNotice("affiliate_application_decision", "bn", noVars, "Shop");
  assert.ok(noBn.sms.includes("প্রত্যাখ্যাত"));
});

test("sale pending shows amount + payable date; parcel shipped shows tracking", () => {
  const sale = renderProgrammeNotice("affiliate_sale_pending", "en", VARS, "Shop");
  assert.ok(sale.sms.includes("৳1,500.50"));
  assert.ok(sale.sms.includes("2026-12-24"));
  const shipped = renderProgrammeNotice("vendor_parcel_shipped", "bn", VARS, "Shop");
  assert.ok(shipped.sms.includes("SUB-1"));
  assert.ok(shipped.sms.includes("TRK123"));
  const alert = renderProgrammeNotice("admin_cancel_request_alert", "en", VARS, "Shop");
  assert.ok(alert.sms.includes("Rahim Traders"));
  assert.ok(alert.sms.includes("Staff decision needed"));
});

test("phase6 dedupe keys are stable and BullMQ-safe", () => {
  const sms = programmeNoticeJobId(
    "affiliate_payout_paid",
    "payout:p1:PAID",
    "sms",
  );
  assert.ok(!sms.includes(":"));
  assert.equal(
    sms,
    programmeNoticeJobId("affiliate_payout_paid", "payout:p1:PAID", "sms"),
  );
  assert.notEqual(
    programmeNoticeLedgerRef("affiliate_sale_pending", "commission:c1:pending"),
    programmeNoticeLedgerRef("affiliate_payable", "commission:c1"),
  );
});

test("maturation guard: only ACTIVE partner + open order matures", () => {
  const base = { partnerStatus: "ACTIVE", partnerDeleted: false, orderStatus: "DELIVERED" };
  assert.equal(affiliateMaturationDecision(base), "MATURE");
  assert.equal(
    affiliateMaturationDecision({ ...base, orderStatus: "COMPLETED" }),
    "MATURE",
  );
  assert.equal(
    affiliateMaturationDecision({ ...base, orderStatus: null }),
    "MATURE",
  );
  for (const status of ["PENDING", "SUSPENDED", "REJECTED", "DISABLED", null]) {
    assert.equal(
      affiliateMaturationDecision({ ...base, partnerStatus: status }),
      "HOLD_PARTNER",
      String(status),
    );
  }
  assert.equal(
    affiliateMaturationDecision({ ...base, partnerDeleted: true }),
    "HOLD_PARTNER",
  );
  for (const status of ["CANCELLED", "RETURNED", "REFUNDED"]) {
    assert.equal(
      affiliateMaturationDecision({ ...base, orderStatus: status }),
      "HOLD_ORDER_CLOSED",
      status,
    );
  }
  // Partner hold wins over order hold (reactivation re-evaluates).
  assert.equal(
    affiliateMaturationDecision({
      partnerStatus: "SUSPENDED",
      partnerDeleted: false,
      orderStatus: "RETURNED",
    }),
    "HOLD_PARTNER",
  );
});
