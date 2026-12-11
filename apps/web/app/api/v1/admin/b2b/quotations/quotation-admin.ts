/**
 * Staff quotation operations — B2B full-ready programme W3
 * (2026-12-11, audit §3 High #4 + #7).
 *
 * Server-only core behind /api/v1/admin/b2b/quotations: create,
 * send / recall / reject / expire, re-price, extend validity, and
 * the variant picker search. The route does guard + JSON parsing
 * only; every rule lives here + quotation-rules.ts so the scratch-DB
 * pilot (scripts/b2b-quotation-pilot.ts) exercises the real code.
 *
 * Invariants enforced here:
 *  - Staff can never set ACCEPTED (buyer-only) or CONVERTED
 *    (convert-endpoint-only, with its credit check + due booking).
 *  - Create/send only for an APPROVED B2B customer; lines reference
 *    real, active variants of ACTIVE products; qty >= 1; unit price
 *    a positive integer poisha; sku/productName snapshotted from
 *    the DB, never trusted from the client.
 *  - Re-pricing is DRAFT-only. A SENT offer is recalled to DRAFT
 *    first, so prices never change under a live offer the buyer is
 *    about to accept.
 *  - Send resets validUntil to today + validityDays (default 7),
 *    so an RFQ reviewed slowly never sends already-expired.
 *  - Every write is a conditional update (WHERE id + expected
 *    status): if the buyer accepts in the same moment staff recall
 *    or reject, exactly one side wins and the loser gets a 409 —
 *    a stale staff read can never clobber ACCEPTED/CONVERTED.
 *  - Every mutation writes an AuditLog row with before/after.
 */
import { prisma } from "@advance-ecommerce/db";
import { writeAudit } from "@/lib/audit";
import { notifyB2bQuotationSent } from "@/b2b/notify";
import type { Quotation, QuotationLine, QuotationStatus } from "@/b2b/types";
import {
  DEFAULT_VALIDITY_DAYS,
  isBuyerOrSystemOnlyStatus,
  isIsoDateString,
  quotationLinesTotalPoisha,
  sendableLineProblems,
  staffQuotationTransition,
  todayIso,
  validateQuotationLineInputs,
  validityDateFrom,
  type QuotationLineInput,
} from "./quotation-rules";

export type QuotationOpResult =
  | { ok: true; quotation: Quotation }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      details?: string[];
    };

function fail(
  status: number,
  code: string,
  message: string,
  details?: string[],
): QuotationOpResult {
  return { ok: false, status, code, message, ...(details ? { details } : {}) };
}

const QUOTATION_STATUSES: readonly QuotationStatus[] = [
  "DRAFT",
  "SENT",
  "ACCEPTED",
  "REJECTED",
  "EXPIRED",
  "CONVERTED",
];

type QuotationRow = Awaited<ReturnType<typeof prisma.quotation.findMany>>[number];

function rowToQuotation(row: QuotationRow): Quotation {
  const lines = Array.isArray(row.itemsJson)
    ? (row.itemsJson as unknown as QuotationLine[])
    : [];
  return {
    id: row.id,
    b2bCustomerId: row.b2bCustomerId,
    lines,
    totalPoisha: row.totalPoisha,
    status: QUOTATION_STATUSES.includes(row.status as QuotationStatus)
      ? (row.status as QuotationStatus)
      : "DRAFT",
    validUntil: row.validUntil ? row.validUntil.toISOString().slice(0, 10) : "",
    convertedOrderId: row.convertedOrderId ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadQuotation(id: string): Promise<Quotation | null> {
  const row = await prisma.quotation.findFirst({ where: { id, deletedAt: null } });
  return row ? rowToQuotation(row) : null;
}

function auditSnapshot(q: Quotation): Record<string, unknown> {
  return {
    b2bCustomerId: q.b2bCustomerId,
    status: q.status,
    validUntil: q.validUntil,
    totalPoisha: q.totalPoisha,
    lines: q.lines.map((l) => ({
      variantId: l.variantId,
      sku: l.sku,
      quantity: l.quantity,
      unitPricePoisha: l.unitPricePoisha,
    })),
    ...(q.convertedOrderId ? { convertedOrderId: q.convertedOrderId } : {}),
  };
}

/**
 * Resolve staff line inputs to snapshot lines. A variant must exist,
 * be active, and belong to a non-deleted ACTIVE product — quoting a
 * draft/archived product would book an order conversion cannot
 * fulfil honestly.
 */
async function resolveLines(
  inputs: QuotationLineInput[],
): Promise<{ ok: true; lines: QuotationLine[] } | { ok: false; problems: string[] }> {
  const variants = await prisma.productVariant.findMany({
    where: { id: { in: inputs.map((l) => l.variantId) }, deletedAt: null },
    select: {
      id: true,
      sku: true,
      isActive: true,
      product: {
        select: { titleBn: true, titleEn: true, status: true, deletedAt: true },
      },
    },
  });
  const byId = new Map(variants.map((v) => [v.id, v]));
  const problems: string[] = [];
  const lines: QuotationLine[] = [];
  for (const input of inputs) {
    const variant = byId.get(input.variantId);
    if (!variant) {
      problems.push(`Variant ${input.variantId} not found.`);
      continue;
    }
    if (!variant.isActive || variant.product.deletedAt !== null) {
      problems.push(`Variant ${variant.sku} is inactive and cannot be quoted.`);
      continue;
    }
    if (variant.product.status !== "ACTIVE") {
      problems.push(
        `Variant ${variant.sku}: product is ${variant.product.status}, not ACTIVE — publish it before quoting.`,
      );
      continue;
    }
    lines.push({
      variantId: variant.id,
      sku: variant.sku,
      productName: variant.product.titleBn || variant.product.titleEn,
      quantity: input.quantity,
      unitPricePoisha: input.unitPricePoisha,
    });
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, lines };
}

async function requireApprovedCustomer(
  b2bCustomerId: string,
): Promise<QuotationOpResult | null> {
  const customer = await prisma.b2bCustomer.findFirst({
    where: { id: b2bCustomerId, deletedAt: null },
    select: { id: true, status: true, companyName: true },
  });
  if (!customer) {
    return fail(404, "CUSTOMER_NOT_FOUND", "B2B customer not found. / B2B গ্রাহক পাওয়া যায়নি।");
  }
  if (customer.status !== "APPROVED") {
    return fail(
      422,
      "CUSTOMER_NOT_APPROVED",
      `Customer ${customer.companyName} is ${customer.status}, not APPROVED — approve the B2B customer before quoting. / গ্রাহক অনুমোদিত (APPROVED) না হলে কোটেশন দেওয়া যাবে না।`,
    );
  }
  return null;
}

/**
 * Conditional write: only lands while the row is still in the
 * expected status. Returns the fresh quotation, or null when a
 * concurrent transition (buyer accept, another staff action) won.
 */
async function conditionalUpdate(
  before: Quotation,
  data: {
    status?: QuotationStatus;
    lines?: QuotationLine[];
    validUntil?: string;
  },
): Promise<Quotation | null> {
  const result = await prisma.quotation.updateMany({
    where: { id: before.id, status: before.status, deletedAt: null },
    data: {
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.lines !== undefined
        ? {
            itemsJson: data.lines as unknown as object[],
            totalPoisha: quotationLinesTotalPoisha(data.lines),
          }
        : {}),
      ...(data.validUntil !== undefined
        ? { validUntil: new Date(`${data.validUntil}T00:00:00.000Z`) }
        : {}),
    },
  });
  if (result.count === 0) return null;
  return loadQuotation(before.id);
}

function conflict(id: string): QuotationOpResult {
  return fail(
    409,
    "QUOTATION_CHANGED",
    `Quotation ${id} changed while you were editing (the buyer or another staff member acted first) — reload and retry. / কোটেশনটি এর মধ্যে বদলে গেছে — পেজ রিফ্রেশ করে আবার চেষ্টা করুন।`,
  );
}

export interface CreateQuotationInput {
  b2bCustomerId: unknown;
  lines: unknown;
  /** Optional yyyy-mm-dd; defaults to today + DEFAULT_VALIDITY_DAYS. */
  validUntil?: unknown;
  validityDays?: unknown;
}

export async function createStaffQuotation(
  actorId: string,
  input: CreateQuotationInput,
): Promise<QuotationOpResult> {
  if (typeof input.b2bCustomerId !== "string" || input.b2bCustomerId.trim() === "") {
    return fail(400, "VALIDATION_ERROR", "b2bCustomerId is required.");
  }
  const lineCheck = validateQuotationLineInputs(input.lines);
  if (!lineCheck.ok) {
    return fail(400, "VALIDATION_ERROR", "Invalid quotation lines.", lineCheck.problems);
  }
  const today = todayIso();
  let validUntil: string;
  if (input.validUntil !== undefined) {
    if (!isIsoDateString(input.validUntil) || input.validUntil < today) {
      return fail(
        400,
        "VALIDATION_ERROR",
        "validUntil must be a yyyy-mm-dd date today or later.",
      );
    }
    validUntil = input.validUntil;
  } else {
    const days =
      input.validityDays === undefined ? DEFAULT_VALIDITY_DAYS : input.validityDays;
    const computed = typeof days === "number" ? validityDateFrom(today, days) : null;
    if (computed === null) {
      return fail(400, "VALIDATION_ERROR", "validityDays must be an integer between 1 and 90.");
    }
    validUntil = computed;
  }

  const customerProblem = await requireApprovedCustomer(input.b2bCustomerId);
  if (customerProblem) return customerProblem;

  const resolved = await resolveLines(lineCheck.lines);
  if (!resolved.ok) {
    return fail(422, "INVALID_LINES", "Some quotation lines cannot be quoted.", resolved.problems);
  }

  const row = await prisma.quotation.create({
    data: {
      b2bCustomerId: input.b2bCustomerId,
      itemsJson: resolved.lines as unknown as object[],
      totalPoisha: quotationLinesTotalPoisha(resolved.lines),
      status: "DRAFT",
      validUntil: new Date(`${validUntil}T00:00:00.000Z`),
    },
  });
  const quotation = rowToQuotation(row);
  await writeAudit({
    actorId,
    action: "b2b.quotation_create",
    entityType: "Quotation",
    entityId: quotation.id,
    beforeJson: null,
    afterJson: auditSnapshot(quotation),
  });
  return { ok: true, quotation };
}

const TRANSITION_ACTIONS: Partial<Record<QuotationStatus, string>> = {
  SENT: "b2b.quotation_send",
  DRAFT: "b2b.quotation_recall",
  REJECTED: "b2b.quotation_reject",
  EXPIRED: "b2b.quotation_expire",
};

export async function transitionStaffQuotation(
  actorId: string,
  quotationId: string,
  to: unknown,
  validityDays?: unknown,
): Promise<QuotationOpResult> {
  if (
    typeof to !== "string" ||
    !QUOTATION_STATUSES.includes(to as QuotationStatus)
  ) {
    return fail(
      400,
      "VALIDATION_ERROR",
      "to must be one of DRAFT, SENT, ACCEPTED, REJECTED, EXPIRED, CONVERTED.",
    );
  }
  const target = to as QuotationStatus;
  // The audit #7 bypass, refused before any DB read: acceptance is
  // the buyer's act, conversion is the convert endpoint's (real
  // order + credit check + due booking) — never a staff PATCH.
  if (isBuyerOrSystemOnlyStatus(target)) {
    return fail(
      422,
      "INVALID_TRANSITION",
      target === "ACCEPTED"
        ? "Staff cannot accept a quotation on the buyer's behalf — only the buyer can accept a SENT quotation in the portal. / ক্রেতার পক্ষে স্টাফ কোটেশন গ্রহণ করতে পারবেন না।"
        : "Staff cannot mark a quotation CONVERTED directly — use the convert endpoint so a real order, credit check and due booking happen. / সরাসরি CONVERTED করা যাবে না — অর্ডারে রূপান্তরের বোতাম ব্যবহার করুন।",
    );
  }

  const before = await loadQuotation(quotationId);
  if (!before) return fail(404, "NOT_FOUND", "Quotation not found.");
  if (!staffQuotationTransition(before.status, target)) {
    return fail(
      422,
      "INVALID_TRANSITION",
      `Quotation cannot move ${before.status} -> ${target} by staff action. / এই অবস্থা থেকে কোটেশন ${target} করা যাবে না।`,
    );
  }

  let validUntil: string | undefined;
  if (target === "SENT") {
    const problems = sendableLineProblems(before.lines);
    if (problems.length > 0) {
      return fail(
        422,
        "INVALID_LINES",
        "This quotation cannot be sent yet — fix its lines first.",
        problems,
      );
    }
    const customerProblem = await requireApprovedCustomer(before.b2bCustomerId);
    if (customerProblem) return customerProblem;
    const days = validityDays === undefined ? DEFAULT_VALIDITY_DAYS : validityDays;
    const computed = typeof days === "number" ? validityDateFrom(todayIso(), days) : null;
    if (computed === null) {
      return fail(400, "VALIDATION_ERROR", "validityDays must be an integer between 1 and 90.");
    }
    validUntil = computed;
  }

  const updated = await conditionalUpdate(before, { status: target, validUntil });
  if (!updated) return conflict(quotationId);
  await writeAudit({
    actorId,
    action: TRANSITION_ACTIONS[target] ?? "b2b.quotation_transition",
    entityType: "Quotation",
    entityId: quotationId,
    beforeJson: auditSnapshot(before),
    afterJson: auditSnapshot(updated),
  });
  // W6: tell the buyer a quotation was sent (incl. re-send after
  // recall — recall itself does not notify). Fail-soft by contract:
  // notifyB2bQuotationSent never throws, so a queue/SMS/email
  // failure can never fail the send; the outcome is logged there.
  if (target === "SENT") {
    await notifyB2bQuotationSent(updated);
  }
  return { ok: true, quotation: updated };
}

export async function repriceQuotation(
  actorId: string,
  quotationId: string,
  rawLines: unknown,
): Promise<QuotationOpResult> {
  const lineCheck = validateQuotationLineInputs(rawLines);
  if (!lineCheck.ok) {
    return fail(400, "VALIDATION_ERROR", "Invalid quotation lines.", lineCheck.problems);
  }
  const before = await loadQuotation(quotationId);
  if (!before) return fail(404, "NOT_FOUND", "Quotation not found.");
  if (before.status !== "DRAFT") {
    return fail(
      422,
      "INVALID_TRANSITION",
      before.status === "SENT"
        ? "A SENT quotation cannot be re-priced — recall it to DRAFT first, so the buyer never sees prices change under a live offer. / পাঠানো (SENT) কোটেশনের দাম বদলানো যাবে না — আগে DRAFT-এ ফিরিয়ে আনুন।"
        : `A ${before.status} quotation cannot be re-priced. / ${before.status} কোটেশনের দাম বদলানো যাবে না।`,
    );
  }
  const resolved = await resolveLines(lineCheck.lines);
  if (!resolved.ok) {
    return fail(422, "INVALID_LINES", "Some quotation lines cannot be quoted.", resolved.problems);
  }
  const updated = await conditionalUpdate(before, { lines: resolved.lines });
  if (!updated) return conflict(quotationId);
  await writeAudit({
    actorId,
    action: "b2b.quotation_reprice",
    entityType: "Quotation",
    entityId: quotationId,
    beforeJson: auditSnapshot(before),
    afterJson: auditSnapshot(updated),
  });
  return { ok: true, quotation: updated };
}

export async function extendQuotationValidity(
  actorId: string,
  quotationId: string,
  rawValidUntil: unknown,
): Promise<QuotationOpResult> {
  if (!isIsoDateString(rawValidUntil) || rawValidUntil < todayIso()) {
    return fail(
      400,
      "VALIDATION_ERROR",
      "validUntil must be a yyyy-mm-dd date today or later.",
    );
  }
  const before = await loadQuotation(quotationId);
  if (!before) return fail(404, "NOT_FOUND", "Quotation not found.");
  if (before.status !== "DRAFT" && before.status !== "SENT") {
    return fail(
      422,
      "INVALID_TRANSITION",
      `Validity can only be extended on a DRAFT or SENT quotation (current: ${before.status}). / শুধু DRAFT বা SENT কোটেশনের মেয়াদ বাড়ানো যায়।`,
    );
  }
  if (rawValidUntil === before.validUntil) {
    return { ok: true, quotation: before };
  }
  const updated = await conditionalUpdate(before, { validUntil: rawValidUntil });
  if (!updated) return conflict(quotationId);
  await writeAudit({
    actorId,
    action: "b2b.quotation_extend_validity",
    entityType: "Quotation",
    entityId: quotationId,
    beforeJson: { status: before.status, validUntil: before.validUntil },
    afterJson: { status: updated.status, validUntil: updated.validUntil },
  });
  return { ok: true, quotation: updated };
}

export interface QuotationVariantOption {
  variantId: string;
  sku: string;
  productNameBn: string;
  productNameEn: string;
  attributesLabel: string;
  cataloguePricePoisha: number;
  stock: number;
}

function attributesLabel(attributes: unknown): string {
  if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes)) {
    return "";
  }
  return Object.entries(attributes as Record<string, unknown>)
    .filter(([, v]) => typeof v === "string" || typeof v === "number")
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(" · ");
}

/**
 * Variant picker search for the create/re-price forms. Lives under
 * the B2B guard (b2b.view) because the admin product search needs
 * products.view, which a B2B-only staff role may not hold. ACTIVE
 * products + active variants only — exactly what resolveLines()
 * will accept.
 */
export async function searchQuotationVariants(
  query: string,
  limit = 20,
): Promise<QuotationVariantOption[]> {
  const q = query.trim();
  const variants = await prisma.productVariant.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      product: { deletedAt: null, status: "ACTIVE" },
      ...(q !== ""
        ? {
            OR: [
              { sku: { contains: q, mode: "insensitive" as const } },
              { product: { titleEn: { contains: q, mode: "insensitive" as const } } },
              { product: { titleBn: { contains: q, mode: "insensitive" as const } } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      sku: true,
      attributes: true,
      pricePoisha: true,
      stock: true,
      product: { select: { titleBn: true, titleEn: true } },
    },
    orderBy: [{ product: { titleEn: "asc" } }, { sku: "asc" }],
    take: Math.min(Math.max(limit, 1), 50),
  });
  return variants.map((v) => ({
    variantId: v.id,
    sku: v.sku,
    productNameBn: v.product.titleBn,
    productNameEn: v.product.titleEn,
    attributesLabel: attributesLabel(v.attributes),
    cataloguePricePoisha: v.pricePoisha,
    stock: v.stock,
  }));
}
