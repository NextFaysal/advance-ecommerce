/**
 * B2B customer lifecycle — pure validation/planning (W1, 2026-12-11).
 *
 * The admin API route (app/api/v1/admin/b2b/customers) is a thin shell
 * over these functions: guard -> plan -> duplicate check -> store ->
 * audit. Keeping the rules here, free of Prisma/Next/zod, makes them
 * smoke-testable without a server (scripts/smoke-b2b-customers.ts) and
 * safe to import from the admin client card (taka<->poisha helpers).
 *
 * Rules enforced here:
 *  - Phone is normalized to +8801XXXXXXXXX via the checkout helper, so
 *    a staff-created row always matches the buyer account's normalized
 *    phone (audit Medium #11 — the portal link is an exact phone match).
 *  - Credit limit is integer poisha, 0..Int-column max.
 *  - Create status is PENDING (default) or APPROVED (known buyer
 *    onboarded by staff); REJECTED/SUSPENDED are only reachable through
 *    the approval transitions in service.ts.
 *  - A credit-limit CHANGE requires a reason (the groups-pricing house
 *    pattern: money-affecting edits are reason-required and audited).
 *  - Payment terms (W4): paymentTermsDays, integer 0..365 (0 = due on
 *    the order day; default 30). A terms CHANGE likewise requires a
 *    reason. Terms apply to FUTURE conversions only — each booked
 *    order's due date is frozen on the order (Order.b2bDueDate).
 */
import { maskPhone, normalizeBdPhone } from "../checkout/phone";
import { approvalTransition } from "./service";
import type { B2bApprovalStatus, B2bCustomer } from "./types";

/** Prisma Int column ceiling for creditLimitPoisha. */
export const MAX_CREDIT_LIMIT_POISHA = 2_147_483_647;

/** Payment-terms bounds (W4): 0 = due same day, 365 = net-one-year. */
export const DEFAULT_PAYMENT_TERMS_DAYS = 30;
export const MAX_PAYMENT_TERMS_DAYS = 365;

export const B2B_APPROVAL_STATUSES: readonly B2bApprovalStatus[] = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "SUSPENDED",
];

export interface B2bCustomerCreateInput {
  businessName: string;
  contactName: string;
  /** Normalized +8801XXXXXXXXX. */
  phone: string;
  tradeLicenseNo?: string;
  creditLimitPoisha: number;
  paymentTermsDays: number;
  approvalStatus: B2bApprovalStatus;
}

/** Partial edit; `undefined` = leave unchanged, tradeLicenseNo null = clear. */
export interface B2bCustomerPatch {
  businessName?: string;
  contactName?: string;
  /** Normalized +8801XXXXXXXXX. */
  phone?: string;
  tradeLicenseNo?: string | null;
  creditLimitPoisha?: number;
  paymentTermsDays?: number;
  approvalStatus?: B2bApprovalStatus;
}

export type B2bPlanResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; problems: string[] };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readTrimmed(
  body: Record<string, unknown>,
  key: string,
  maxLen: number,
  problems: string[],
): string | undefined {
  const raw = body[key];
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") {
    problems.push(`${key} must be a string.`);
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxLen) problems.push(`${key} must be at most ${maxLen} characters.`);
  return trimmed;
}

function readCreditLimit(
  body: Record<string, unknown>,
  problems: string[],
): number | undefined {
  const raw = body.creditLimitPoisha;
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    problems.push("creditLimitPoisha must be an integer >= 0 (poisha).");
    return undefined;
  }
  if (raw > MAX_CREDIT_LIMIT_POISHA) {
    problems.push(`creditLimitPoisha must be at most ${MAX_CREDIT_LIMIT_POISHA} poisha.`);
    return undefined;
  }
  return raw;
}

function readPaymentTermsDays(
  body: Record<string, unknown>,
  problems: string[],
): number | undefined {
  const raw = body.paymentTermsDays;
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > MAX_PAYMENT_TERMS_DAYS) {
    problems.push(`paymentTermsDays must be an integer 0..${MAX_PAYMENT_TERMS_DAYS} (days).`);
    return undefined;
  }
  return raw;
}

function readPhone(body: Record<string, unknown>, problems: string[]): string | undefined {
  const raw = body.phone;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw.trim() === "") {
    problems.push("phone is required (BD mobile, e.g. 01XXXXXXXXX).");
    return undefined;
  }
  const normalized = normalizeBdPhone(raw);
  if (!normalized) {
    problems.push("phone must be a valid BD mobile number (01[3-9]XXXXXXXX).");
    return undefined;
  }
  return normalized;
}

function readReason(body: Record<string, unknown>, problems: string[]): string | undefined {
  const reason = readTrimmed(body, "reason", 500, problems);
  return reason === "" ? undefined : reason;
}

/** businessName is the API/TS name; companyName (the DB column) is an alias. */
function readBusinessName(
  body: Record<string, unknown>,
  problems: string[],
): string | undefined {
  const raw = body.businessName !== undefined ? body.businessName : body.companyName;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw.trim() === "") {
    problems.push("businessName is required.");
    return undefined;
  }
  if (raw.trim().length > 200) problems.push("businessName must be at most 200 characters.");
  return raw.trim();
}

export function planB2bCustomerCreate(
  body: unknown,
): B2bPlanResult<{ input: B2bCustomerCreateInput; reason?: string }> {
  if (!isRecord(body)) {
    return { ok: false, code: "VALIDATION_ERROR", problems: ["Request body must be a JSON object."] };
  }
  const problems: string[] = [];
  const businessName = readBusinessName(body, problems);
  if (businessName === undefined && !problems.some((p) => p.startsWith("businessName"))) {
    problems.push("businessName is required.");
  }
  const contactName = readTrimmed(body, "contactName", 200, problems) ?? "";
  const phone = readPhone(body, problems);
  if (body.phone === undefined) problems.push("phone is required (BD mobile, e.g. 01XXXXXXXXX).");
  const tradeLicenseNo = readTrimmed(body, "tradeLicenseNo", 100, problems);
  const creditLimitPoisha = readCreditLimit(body, problems) ?? 0;
  const paymentTermsDays = readPaymentTermsDays(body, problems) ?? DEFAULT_PAYMENT_TERMS_DAYS;
  const reason = readReason(body, problems);

  const rawStatus = body.approvalStatus !== undefined ? body.approvalStatus : body.status;
  let approvalStatus: B2bApprovalStatus = "PENDING";
  if (rawStatus !== undefined) {
    if (rawStatus === "PENDING" || rawStatus === "APPROVED") {
      approvalStatus = rawStatus;
    } else {
      problems.push("status on create must be PENDING or APPROVED.");
    }
  }

  if (problems.length > 0 || businessName === undefined || phone === undefined) {
    return { ok: false, code: "VALIDATION_ERROR", problems };
  }
  return {
    ok: true,
    value: {
      input: {
        businessName,
        contactName,
        phone,
        tradeLicenseNo: tradeLicenseNo === "" ? undefined : tradeLicenseNo,
        creditLimitPoisha,
        paymentTermsDays,
        approvalStatus,
      },
      reason,
    },
  };
}

export interface B2bCustomerUpdatePlan {
  patch: B2bCustomerPatch;
  /** Field names whose stored value actually changes. */
  changedFields: string[];
  reason?: string;
}

export function planB2bCustomerUpdate(
  current: B2bCustomer,
  body: unknown,
): B2bPlanResult<B2bCustomerUpdatePlan> {
  if (!isRecord(body)) {
    return { ok: false, code: "VALIDATION_ERROR", problems: ["Request body must be a JSON object."] };
  }
  const problems: string[] = [];
  const patch: B2bCustomerPatch = {};
  let sawField = false;

  if (body.businessName !== undefined || body.companyName !== undefined) {
    sawField = true;
    const v = readBusinessName(body, problems);
    if (v !== undefined) patch.businessName = v;
  }
  if (body.contactName !== undefined) {
    sawField = true;
    const v = readTrimmed(body, "contactName", 200, problems);
    if (v !== undefined) patch.contactName = v;
  }
  if (body.phone !== undefined) {
    sawField = true;
    const v = readPhone(body, problems);
    if (v !== undefined) patch.phone = v;
  }
  if (body.tradeLicenseNo !== undefined) {
    sawField = true;
    if (body.tradeLicenseNo === null) {
      patch.tradeLicenseNo = null;
    } else {
      const v = readTrimmed(body, "tradeLicenseNo", 100, problems);
      if (v !== undefined) patch.tradeLicenseNo = v === "" ? null : v;
    }
  }
  if (body.creditLimitPoisha !== undefined) {
    sawField = true;
    const v = readCreditLimit(body, problems);
    if (v !== undefined) patch.creditLimitPoisha = v;
  }
  if (body.paymentTermsDays !== undefined) {
    sawField = true;
    const v = readPaymentTermsDays(body, problems);
    if (v !== undefined) patch.paymentTermsDays = v;
  }

  // Approval transition: `to` is the original PATCH field; status /
  // approvalStatus are accepted aliases. Same-status is a no-op (so an
  // edit form can always send the current status), anything else must
  // be a legal transition.
  const rawTo =
    body.to !== undefined ? body.to : body.approvalStatus !== undefined ? body.approvalStatus : body.status;
  if (rawTo !== undefined) {
    sawField = true;
    if (!B2B_APPROVAL_STATUSES.includes(rawTo as B2bApprovalStatus)) {
      problems.push("to must be one of PENDING, APPROVED, REJECTED, SUSPENDED.");
    } else if (rawTo !== current.approvalStatus) {
      if (!approvalTransition(current.approvalStatus, rawTo as B2bApprovalStatus)) {
        return {
          ok: false,
          code: "INVALID_TRANSITION",
          problems: [`Approval cannot move ${current.approvalStatus} -> ${String(rawTo)}.`],
        };
      }
      patch.approvalStatus = rawTo as B2bApprovalStatus;
    }
  }

  const reason = readReason(body, problems);
  if (!sawField) {
    problems.push(
      "Nothing to update: send at least one of businessName, contactName, phone, tradeLicenseNo, creditLimitPoisha, paymentTermsDays, to.",
    );
  }
  if (problems.length > 0) return { ok: false, code: "VALIDATION_ERROR", problems };

  const changedFields: string[] = [];
  if (patch.businessName !== undefined && patch.businessName !== current.businessName) changedFields.push("businessName");
  if (patch.contactName !== undefined && patch.contactName !== current.contactName) changedFields.push("contactName");
  if (patch.phone !== undefined && patch.phone !== current.phone) changedFields.push("phone");
  if (patch.tradeLicenseNo !== undefined && (patch.tradeLicenseNo ?? undefined) !== current.tradeLicenseNo) {
    changedFields.push("tradeLicenseNo");
  }
  if (patch.creditLimitPoisha !== undefined && patch.creditLimitPoisha !== current.creditLimitPoisha) {
    changedFields.push("creditLimitPoisha");
  }
  if (
    patch.paymentTermsDays !== undefined &&
    patch.paymentTermsDays !== (current.paymentTermsDays ?? DEFAULT_PAYMENT_TERMS_DAYS)
  ) {
    changedFields.push("paymentTermsDays");
  }
  if (patch.approvalStatus !== undefined && patch.approvalStatus !== current.approvalStatus) {
    changedFields.push("approvalStatus");
  }

  if (changedFields.includes("creditLimitPoisha") && !reason) {
    return {
      ok: false,
      code: "REASON_REQUIRED",
      problems: ["A reason is required when changing the credit limit."],
    };
  }
  if (changedFields.includes("paymentTermsDays") && !reason) {
    return {
      ok: false,
      code: "REASON_REQUIRED",
      problems: ["A reason is required when changing the payment terms."],
    };
  }
  return { ok: true, value: { patch, changedFields, reason } };
}

/**
 * Audit snapshot for a B2B customer — phone MASKED, never the full
 * number (the audit log is readable by staff without
 * customers.view_full_phone).
 */
export function b2bCustomerAuditSnapshot(
  c: Pick<B2bCustomer, "businessName" | "contactName" | "phone" | "tradeLicenseNo" | "creditLimitPoisha" | "paymentTermsDays" | "approvalStatus">,
  onlyFields?: readonly string[],
): Record<string, unknown> {
  const full: Record<string, unknown> = {
    businessName: c.businessName,
    contactName: c.contactName,
    phone: maskPhone(c.phone),
    tradeLicenseNo: c.tradeLicenseNo ?? null,
    creditLimitPoisha: c.creditLimitPoisha,
    paymentTermsDays: c.paymentTermsDays ?? DEFAULT_PAYMENT_TERMS_DAYS,
    approvalStatus: c.approvalStatus,
  };
  if (!onlyFields) return full;
  const out: Record<string, unknown> = {};
  for (const f of onlyFields) out[f] = full[f];
  return out;
}

/** Taka form input -> integer poisha. Accepts "5000", "5000.5", "5000.50". */
export function takaToPoisha(input: string): number | null {
  const trimmed = input.trim().replace(/,/g, "");
  if (trimmed === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [taka, fraction = ""] = trimmed.split(".");
  const poisha = Number(taka) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(poisha) || poisha > MAX_CREDIT_LIMIT_POISHA) return null;
  return poisha;
}

/** Integer poisha -> taka form input value ("5000.50", "5000"). */
export function poishaToTakaInput(poisha: number): string {
  const taka = Math.trunc(poisha / 100);
  const remainder = poisha % 100;
  return remainder === 0 ? String(taka) : `${taka}.${String(remainder).padStart(2, "0")}`;
}
