/**
 * Smoke test — B2B customer lifecycle planning (W1, 2026-12-11).
 *
 * Pure-logic smoke over src/b2b/customer-admin.ts: the exact functions
 * the admin API route runs after its guard. No DB, no server, no env:
 *
 *   cd apps/web && ./node_modules/.bin/tsx scripts/smoke-b2b-customers.ts
 *
 * Covers: phone normalization to +8801… (audit Medium #11), create
 * validation (status restriction, credit-limit bounds, companyName
 * alias), update planning (approval transition matrix, reason-required
 * credit-limit change, trade-licence clear, no-change detection),
 * masked audit snapshots, and taka<->poisha form conversion.
 * Exits non-zero on any failed assertion.
 */
import {
  MAX_CREDIT_LIMIT_POISHA,
  b2bCustomerAuditSnapshot,
  planB2bCustomerCreate,
  planB2bCustomerUpdate,
  poishaToTakaInput,
  takaToPoisha,
} from "../src/b2b/customer-admin";
import type { B2bCustomer } from "../src/b2b/types";

let passed = 0;
function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}`);
  passed += 1;
  console.log(`  ✓ ${label}`);
}

// ---- create: phone normalization (every accepted BD form) ----
for (const raw of ["01712345678", "+8801712345678", "8801712345678", "01712-345 678", "+88 01712345678"]) {
  const plan = planB2bCustomerCreate({ businessName: "Rahim Traders", phone: raw });
  assert(plan.ok && plan.value.input.phone === "+8801712345678", `phone ${JSON.stringify(raw)} -> +8801712345678`);
}

// ---- create: defaults + alias + explicit values ----
{
  const plan = planB2bCustomerCreate({
    companyName: "  Karim Enterprise ",
    contactName: "Karim",
    phone: "01812345678",
    tradeLicenseNo: "TRAD-123",
    creditLimitPoisha: 5_000_000,
    status: "APPROVED",
  });
  assert(plan.ok, "create with companyName alias ok");
  if (plan.ok) {
    assert(plan.value.input.businessName === "Karim Enterprise", "businessName trimmed from alias");
    assert(plan.value.input.creditLimitPoisha === 5_000_000, "credit limit kept in poisha");
    assert(plan.value.input.approvalStatus === "APPROVED", "direct APPROVED create allowed");
  }
  const minimal = planB2bCustomerCreate({ businessName: "X", phone: "01912345678" });
  assert(
    minimal.ok &&
      minimal.value.input.approvalStatus === "PENDING" &&
      minimal.value.input.creditLimitPoisha === 0 &&
      minimal.value.input.contactName === "" &&
      minimal.value.input.tradeLicenseNo === undefined,
    "minimal create defaults PENDING / limit 0 / no licence",
  );
}

// ---- create: rejections ----
for (const [body, label] of [
  [{ phone: "01712345678" }, "missing businessName rejected"],
  [{ businessName: "X" }, "missing phone rejected"],
  [{ businessName: "X", phone: "01212345678" }, "invalid BD prefix rejected"],
  [{ businessName: "X", phone: "0171234567" }, "short phone rejected"],
  [{ businessName: "X", phone: "01712345678", creditLimitPoisha: -1 }, "negative credit limit rejected"],
  [{ businessName: "X", phone: "01712345678", creditLimitPoisha: 100.5 }, "fractional poisha rejected"],
  [
    { businessName: "X", phone: "01712345678", creditLimitPoisha: MAX_CREDIT_LIMIT_POISHA + 1 },
    "credit limit above Int column rejected",
  ],
  [{ businessName: "X", phone: "01712345678", status: "SUSPENDED" }, "create as SUSPENDED rejected"],
  [{ businessName: "X", phone: "01712345678", status: "REJECTED" }, "create as REJECTED rejected"],
  ["not an object", "non-object body rejected"],
] as const) {
  assert(!planB2bCustomerCreate(body).ok, label);
}

// ---- update planning ----
const base: B2bCustomer = {
  id: "cust1",
  businessName: "Rahim Traders",
  contactName: "Rahim",
  phone: "+8801712345678",
  tradeLicenseNo: "TRAD-1",
  approvalStatus: "PENDING",
  creditLimitPoisha: 1_000_000,
  outstandingPoisha: 250_000,
  createdAt: "2026-12-11T00:00:00.000Z",
};

// approval transition matrix (legal moves plan ok, illegal 422-code)
const legal: Record<string, string[]> = {
  PENDING: ["APPROVED", "REJECTED"],
  APPROVED: ["SUSPENDED"],
  REJECTED: ["PENDING"],
  SUSPENDED: ["APPROVED", "REJECTED"],
};
for (const from of ["PENDING", "APPROVED", "REJECTED", "SUSPENDED"] as const) {
  for (const to of ["PENDING", "APPROVED", "REJECTED", "SUSPENDED"] as const) {
    const plan = planB2bCustomerUpdate({ ...base, approvalStatus: from }, { to });
    if (to === from) {
      assert(plan.ok && plan.value.changedFields.length === 0, `${from} -> ${to} same-status no-op`);
    } else if (legal[from].includes(to)) {
      assert(
        plan.ok && plan.value.patch.approvalStatus === to && plan.value.changedFields.includes("approvalStatus"),
        `${from} -> ${to} allowed`,
      );
    } else {
      assert(!plan.ok && plan.code === "INVALID_TRANSITION", `${from} -> ${to} blocked INVALID_TRANSITION`);
    }
  }
}

// credit-limit change needs a reason; same limit does not
{
  const noReason = planB2bCustomerUpdate(base, { creditLimitPoisha: 2_000_000 });
  assert(!noReason.ok && noReason.code === "REASON_REQUIRED", "limit change without reason -> REASON_REQUIRED");
  const withReason = planB2bCustomerUpdate(base, {
    creditLimitPoisha: 2_000_000,
    reason: "On-time payments",
  });
  assert(
    withReason.ok && withReason.value.changedFields.join() === "creditLimitPoisha" && withReason.value.reason === "On-time payments",
    "limit change with reason ok",
  );
  const same = planB2bCustomerUpdate(base, { creditLimitPoisha: base.creditLimitPoisha });
  assert(same.ok && same.value.changedFields.length === 0, "unchanged limit needs no reason, no changes");
}

// phone edit normalizes; licence clear; combined edit; empty patch
{
  const plan = planB2bCustomerUpdate(base, { phone: "01899-888777", tradeLicenseNo: null, contactName: "Rahim Uddin" });
  assert(plan.ok, "combined edit ok");
  if (plan.ok) {
    assert(plan.value.patch.phone === "+8801899888777", "edited phone normalized");
    assert(plan.value.patch.tradeLicenseNo === null, "trade licence cleared with null");
    assert(
      plan.value.changedFields.sort().join() === "contactName,phone,tradeLicenseNo",
      "changedFields lists exactly the edited fields",
    );
  }
  assert(!planB2bCustomerUpdate(base, {}).ok, "empty patch rejected");
  assert(!planB2bCustomerUpdate(base, { phone: "12345" }).ok, "invalid edited phone rejected");
  const noop = planB2bCustomerUpdate(base, { businessName: "Rahim Traders", to: "PENDING" });
  assert(noop.ok && noop.value.changedFields.length === 0, "identical values plan as no-change");
}

// ---- audit snapshot masks the phone ----
{
  const snap = b2bCustomerAuditSnapshot(base);
  assert(snap.phone === "+8801******78", "audit snapshot phone masked");
  assert(!JSON.stringify(snap).includes("1712345678"), "full phone absent from audit snapshot");
  const diff = b2bCustomerAuditSnapshot(base, ["creditLimitPoisha"]);
  assert(Object.keys(diff).join() === "creditLimitPoisha", "diff snapshot only carries changed fields");
}

// ---- taka <-> poisha ----
assert(takaToPoisha("50000") === 5_000_000, "taka 50000 -> 5000000 poisha");
assert(takaToPoisha("50000.5") === 5_000_050, "taka 50000.5 -> 5000050 poisha");
assert(takaToPoisha("50,000.50") === 5_000_050, "grouped taka accepted");
assert(takaToPoisha("0") === 0, "taka 0 -> 0");
assert(takaToPoisha("") === null, "empty taka -> null");
assert(takaToPoisha("-5") === null, "negative taka -> null");
assert(takaToPoisha("10.999") === null, "sub-poisha fraction -> null");
assert(takaToPoisha("abc") === null, "non-numeric taka -> null");
assert(poishaToTakaInput(5_000_000) === "50000", "poisha -> taka input whole");
assert(poishaToTakaInput(5_000_050) === "50000.50", "poisha -> taka input fraction");
assert(takaToPoisha(poishaToTakaInput(123_456)) === 123_456, "taka/poisha roundtrip");

console.log(`\nB2B customer smoke: ${passed} assertions passed.`);
