import { NextResponse } from "next/server";
import { b2bGuardError, requireB2bAdmin } from "@/b2b/guard";
import { b2bStore } from "@/b2b/db-store";
import {
  B2B_APPROVAL_STATUSES,
  b2bCustomerAuditSnapshot,
  planB2bCustomerCreate,
  planB2bCustomerUpdate,
} from "@/b2b/customer-admin";
import { checkCredit } from "@/b2b/service";
import { b2bOutstandingByPhone } from "@/b2b/balances";
import type { B2bApprovalStatus, B2bCustomer } from "@/b2b/types";
import { maskPhone } from "@/checkout/validation";
import { writeAudit } from "@/lib/audit";

// B2B customers — Agent 16; admin lifecycle completed W1 (2026-12-11,
// audit Critical #1: previously no create path and no credit-limit
// editor existed anywhere).
//
// GET    ?status=PENDING|APPROVED|REJECTED|SUSPENDED (optional filter)
//        list + credit state, phones masked.            [b2b.view]
// POST   create a B2B customer { businessName (alias companyName),
//        contactName?, phone, tradeLicenseNo?, creditLimitPoisha?,
//        paymentTermsDays? (0..365, default 30 — W4),
//        status? PENDING|APPROVED, reason? } — phone normalized to
//        +8801…, duplicate phone 409, audited.          [b2b.manage]
//        Legacy shape { customerId, orderTotalPoisha } (no phone /
//        businessName) still runs the credit check.     [b2b.view]
// PATCH  edit { customerId, businessName?, contactName?, phone?,
//        tradeLicenseNo? (null clears), creditLimitPoisha?,
//        paymentTermsDays? (0..365; future conversions only — booked
//        orders keep their frozen due date), to?/status? approval
//        transition, reason? } — credit-limit AND payment-terms
//        changes require a reason; every change audited with a
//        masked-phone before/after diff. Partial update only: due /
//        oldest-due-date are never written here, so a concurrent due
//        settlement cannot be clobbered.                [b2b.manage]
//
// Guard order on every handler: module.b2b flag -> session ->
// permission (src/b2b/guard.ts), fail-closed.

export const dynamic = "force-dynamic";

function presentCustomer(c: B2bCustomer, derivedOutstandingPoisha?: number) {
  const today = new Date().toISOString().slice(0, 10);
  // W2: outstanding is order-derived (src/b2b/balances.ts); the stored
  // duePoisha cache mapped into c.outstandingPoisha is never displayed.
  const outstandingPoisha = derivedOutstandingPoisha ?? c.outstandingPoisha;
  return {
    ...c,
    outstandingPoisha,
    phone: maskPhone(c.phone),
    overdue: Boolean(c.oldestDueDate && c.oldestDueDate < today && outstandingPoisha > 0),
    availableCreditPoisha: Math.max(0, c.creditLimitPoisha - outstandingPoisha),
  };
}

function errorJson(code: string, message: string, status: number, details?: string[]) {
  return NextResponse.json(
    { error: { code, message, ...(details ? { details } : {}) } },
    { status },
  );
}

function isDuplicatePhoneError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export async function GET(req: Request) {
  const guard = await requireB2bAdmin("b2b.view");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const statusParam = new URL(req.url).searchParams.get("status");
  if (
    statusParam !== null &&
    !B2B_APPROVAL_STATUSES.includes(statusParam as B2bApprovalStatus)
  ) {
    return errorJson(
      "VALIDATION_ERROR",
      "status filter must be one of PENDING, APPROVED, REJECTED, SUSPENDED.",
      400,
    );
  }
  const rows = (await b2bStore.listCustomers()).filter(
    (c) => statusParam === null || c.approvalStatus === statusParam,
  );
  const derived = await b2bOutstandingByPhone(rows.map((c) => c.phone));
  const customers = rows.map((c) => presentCustomer(c, derived.get(c.phone) ?? 0));
  return NextResponse.json({
    data: { customers, canManage: guard.permissions.includes("b2b.manage") },
    meta: { persistence: "database" },
  });
}

function isCreditCheckShape(body: Record<string, unknown>): boolean {
  return (
    body.customerId !== undefined &&
    body.orderTotalPoisha !== undefined &&
    body.phone === undefined &&
    body.businessName === undefined &&
    body.companyName === undefined
  );
}

export async function POST(req: Request) {
  const raw = await req.json().catch(() => null);
  const body: Record<string, unknown> =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  // Legacy credit check (pre-W1 POST contract, still in openapi.ts).
  if (isCreditCheckShape(body)) {
    const guard = await requireB2bAdmin("b2b.view");
    if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
    const customerId = body.customerId;
    const orderTotalPoisha = body.orderTotalPoisha;
    if (
      typeof customerId !== "string" ||
      customerId === "" ||
      typeof orderTotalPoisha !== "number" ||
      !Number.isInteger(orderTotalPoisha) ||
      orderTotalPoisha < 0
    ) {
      return errorJson("VALIDATION_ERROR", "Invalid credit check.", 400);
    }
    const customer = await b2bStore.getCustomer(customerId);
    if (!customer) return errorJson("NOT_FOUND", "B2B customer not found.", 404);
    const today = new Date().toISOString().slice(0, 10);
    return NextResponse.json({
      data: { creditCheck: checkCredit(customer, orderTotalPoisha, today) },
      meta: { persistence: "database" },
    });
  }

  const guard = await requireB2bAdmin("b2b.manage");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const plan = planB2bCustomerCreate(raw);
  if (!plan.ok) {
    return errorJson(plan.code, "B2B customer input invalid — nothing was saved.", 400, plan.problems);
  }
  const { input, reason } = plan.value;

  const existing = await b2bStore.findCustomerByPhone(input.phone);
  if (existing) {
    return errorJson(
      "DUPLICATE_PHONE",
      existing.deleted
        ? "This phone number belongs to a removed B2B customer record and cannot be reused."
        : `A B2B customer with this phone already exists: ${existing.customer.businessName} (${existing.customer.approvalStatus}).`,
      409,
    );
  }

  let created: B2bCustomer;
  try {
    created = await b2bStore.createCustomer(input);
  } catch (err) {
    if (isDuplicatePhoneError(err)) {
      return errorJson("DUPLICATE_PHONE", "A B2B customer with this phone already exists.", 409);
    }
    throw err;
  }
  await writeAudit({
    actorId: guard.userId,
    action: "b2b.customer.create",
    entityType: "B2bCustomer",
    entityId: created.id,
    beforeJson: null,
    afterJson: b2bCustomerAuditSnapshot(created),
    reason,
  });
  return NextResponse.json(
    { data: { customer: presentCustomer(created) }, meta: { persistence: "database" } },
    { status: 201 },
  );
}

export async function PATCH(req: Request) {
  const guard = await requireB2bAdmin("b2b.manage");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const raw = await req.json().catch(() => null);
  const body: Record<string, unknown> =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const customerId = body.customerId;
  if (typeof customerId !== "string" || customerId === "") {
    return errorJson("VALIDATION_ERROR", "customerId is required.", 400);
  }
  const customer = await b2bStore.getCustomer(customerId);
  if (!customer) return errorJson("NOT_FOUND", "B2B customer not found.", 404);

  const plan = planB2bCustomerUpdate(customer, raw);
  if (!plan.ok) {
    const status = plan.code === "INVALID_TRANSITION" ? 422 : 400;
    return errorJson(plan.code, plan.problems[0] ?? "Invalid B2B customer update.", status, plan.problems);
  }
  const { patch, changedFields, reason } = plan.value;

  if (changedFields.length === 0) {
    return NextResponse.json({
      data: { customer: presentCustomer(customer) },
      meta: { persistence: "database", unchanged: true },
    });
  }

  if (changedFields.includes("phone") && patch.phone) {
    const existing = await b2bStore.findCustomerByPhone(patch.phone);
    if (existing && existing.customer.id !== customer.id) {
      return errorJson(
        "DUPLICATE_PHONE",
        existing.deleted
          ? "This phone number belongs to a removed B2B customer record and cannot be reused."
          : `A B2B customer with this phone already exists: ${existing.customer.businessName} (${existing.customer.approvalStatus}).`,
        409,
      );
    }
  }

  let updated: B2bCustomer;
  try {
    updated = await b2bStore.updateCustomer(customer.id, patch);
  } catch (err) {
    if (isDuplicatePhoneError(err)) {
      return errorJson("DUPLICATE_PHONE", "A B2B customer with this phone already exists.", 409);
    }
    throw err;
  }
  await writeAudit({
    actorId: guard.userId,
    action: "b2b.customer.update",
    entityType: "B2bCustomer",
    entityId: customer.id,
    beforeJson: b2bCustomerAuditSnapshot(customer, changedFields),
    afterJson: b2bCustomerAuditSnapshot(updated, changedFields),
    reason,
  });
  return NextResponse.json({
    data: { customer: presentCustomer(updated) },
    meta: { persistence: "database" },
  });
}
