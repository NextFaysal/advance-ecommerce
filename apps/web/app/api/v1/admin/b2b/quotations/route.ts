import { NextResponse } from "next/server";
import { b2bGuardError, requireB2bAdmin } from "@/b2b/guard";
import { b2bStore } from "@/b2b/db-store";
import { readB2bRequestMetaMap } from "@/b2b/requests";
import { effectiveQuotationStatus } from "@/b2b/service";
import {
  createStaffQuotation,
  extendQuotationValidity,
  repriceQuotation,
  transitionStaffQuotation,
  type QuotationOpResult,
} from "./quotation-admin";

// B2B quotations — Agent 16; staff management completed W3
// (2026-12-11, audit §3 High #4 + #7).
//
// GET    list with source (BUYER_RFQ + channel / STAFF_CREATED) and
//        effective status.                              [b2b.view]
// POST   create a staff quotation { b2bCustomerId, lines:
//        [{ variantId, quantity, unitPricePoisha }], validUntil?,
//        validityDays? } — customer must be APPROVED, variants real
//        + active, qty >= 1, price a positive integer poisha;
//        sku/productName snapshotted server-side; audited.
//                                                       [b2b.manage]
// PATCH  one operation per call, all audited:            [b2b.manage]
//          { quotationId, to, validityDays? }  staff transition
//            DRAFT->SENT (send; validUntil reset to today +
//            validityDays, default 7), DRAFT/SENT->REJECTED,
//            DRAFT/SENT->EXPIRED, SENT->DRAFT (recall).
//            ACCEPTED is buyer-only and CONVERTED is
//            convert-endpoint-only — both refused 422 (the old
//            PATCH accepted them, with an invented
//            convertedOrderId; that bypass is closed).
//          { quotationId, lines }              re-price, DRAFT only
//            (recall a SENT quote first).
//          { quotationId, validUntil }         extend validity,
//            DRAFT or SENT, today or later.
//
// Guard order on every handler: module.b2b flag -> session ->
// permission (src/b2b/guard.ts), fail-closed.

export const dynamic = "force-dynamic";

function opResponse(result: QuotationOpResult, successStatus = 200) {
  if (!result.ok) {
    return NextResponse.json(
      {
        error: {
          code: result.code,
          message: result.message,
          ...(result.details ? { details: result.details } : {}),
        },
      },
      { status: result.status },
    );
  }
  return NextResponse.json(
    { data: { quotation: result.quotation }, meta: { persistence: "database" } },
    { status: successStatus },
  );
}

function bodyObject(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

export async function GET() {
  const guard = await requireB2bAdmin("b2b.view");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const today = new Date().toISOString().slice(0, 10);
  const [stored, requestMeta] = await Promise.all([
    b2bStore.listQuotations(),
    readB2bRequestMetaMap(),
  ]);
  const quotations = stored.map((q) => {
    const request = requestMeta[q.id] ?? null;
    return {
      ...q,
      // Buyer RFQs are distinctly marked: `source` + the request
      // marker (note / desired date / channel). Staff-created
      // quotations read STAFF_CREATED with request: null.
      source: request !== null ? "BUYER_RFQ" : "STAFF_CREATED",
      request,
      // A DRAFT buyer RFQ is a request, not an offer — its stored
      // validUntil is a placeholder, so it never reads EXPIRED
      // while waiting for staff pricing (src/b2b/requests.ts).
      effectiveStatus:
        request !== null && q.status === "DRAFT"
          ? "DRAFT"
          : effectiveQuotationStatus(q, today),
    };
  });
  return NextResponse.json({
    data: { quotations, canManage: guard.permissions.includes("b2b.manage") },
    meta: { persistence: "database" },
  });
}

export async function POST(req: Request) {
  const guard = await requireB2bAdmin("b2b.manage");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const body = bodyObject(await req.json().catch(() => null));
  const result = await createStaffQuotation(guard.userId, {
    b2bCustomerId: body.b2bCustomerId,
    lines: body.lines,
    validUntil: body.validUntil,
    validityDays: body.validityDays,
  });
  return opResponse(result, 201);
}

export async function PATCH(req: Request) {
  const guard = await requireB2bAdmin("b2b.manage");
  if (!guard.ok) return NextResponse.json(b2bGuardError(guard), { status: guard.status });
  const body = bodyObject(await req.json().catch(() => null));

  // An invented convertedOrderId was the audit #7 bypass payload —
  // refuse it outright; conversion only happens via the convert
  // endpoint, which creates the order it records.
  if (body.convertedOrderId !== undefined) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_TRANSITION",
          message:
            "convertedOrderId cannot be set by staff — use the convert endpoint so a real order, credit check and due booking happen. / convertedOrderId স্টাফ দিতে পারবেন না — অর্ডারে রূপান্তরের বোতাম ব্যবহার করুন।",
        },
      },
      { status: 422 },
    );
  }

  const quotationId = body.quotationId;
  if (typeof quotationId !== "string" || quotationId.trim() === "") {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "quotationId is required." } },
      { status: 400 },
    );
  }

  const operations = [
    body.to !== undefined,
    body.lines !== undefined,
    body.validUntil !== undefined,
  ].filter(Boolean).length;
  if (operations !== 1) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message:
            "Send exactly one operation: { to } transition, { lines } re-price, or { validUntil } extend validity.",
        },
      },
      { status: 400 },
    );
  }

  if (body.to !== undefined) {
    return opResponse(
      await transitionStaffQuotation(guard.userId, quotationId, body.to, body.validityDays),
    );
  }
  if (body.lines !== undefined) {
    return opResponse(await repriceQuotation(guard.userId, quotationId, body.lines));
  }
  return opResponse(
    await extendQuotationValidity(guard.userId, quotationId, body.validUntil),
  );
}
