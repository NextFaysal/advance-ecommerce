/**
 * B2B due balances + due settlement — W2 of the B2B full-ready
 * programme (2026-12-11, audit §3 Critical #2 + Medium #9).
 *
 * DESIGN DECISION: displayed balances are ORDER-DERIVED, exactly like
 * credit enforcement already was. The stored B2bCustomer.duePoisha
 * column was a one-way ratchet (incremented at quotation conversion,
 * never decremented on payment/cancel/return/refund), so every admin
 * and portal balance permanently overstated dues after the first
 * settlement. The column is KEPT (no destructive migration; legacy
 * readers like the privacy export and the db-store mapping still see
 * it) but it is no longer a display source: every write path owned
 * here RECONCILES it to the order-derived figure (conversion
 * finalize sets it, recordB2bDuePayment sets it), and every balance
 * shown to merchant or buyer is computed from real orders below.
 * Cancel/return/refund paths (not owned by this wave) therefore
 * cannot leave a phantom due in any display — at worst the stored
 * cache lags until the next conversion/payment re-reconciles it.
 *
 * THE ONE FORMULA (extracted verbatim from src/orders/convert.ts
 * b2bOutstandingPoisha, which now imports it from here — enforcement
 * and display can never fork):
 *   a B2B credit order = Order.source "b2b", matched to the account
 *   by its unique phone, not deleted, status not CANCELLED /
 *   REFUNDED / RETURNED, paymentStatus UNPAID / PARTIAL /
 *   PARTIALLY_REFUNDED;
 *   remaining per order = max(0, totalPoisha − Σ Payment.paidPoisha
 *                         + Σ money-moved refunds [SENT/CONFIRMED/
 *                         COMPLETED]);
 *   outstanding = Σ remaining.
 * RETURNED joined the excluded statuses in this wave (audit Medium
 * #9: a returned order's goods are back, so its unpaid remainder is
 * not a due; enforcement previously counted it). A partial refund on
 * a still-live order re-opens due by the refunded amount — that is
 * the house-wide due definition (total − net paid, see
 * markOrderPayment), not a phantom: money was handed back.
 *
 * SETTLEMENT (recordB2bDuePayment): staff record money received
 * against the account; it allocates OLDEST-DUE-FIRST across the
 * customer's B2B orders as real Payment rows (partial supported),
 * inside one transaction holding the B2bCustomer row lock — the
 * convert.ts pattern, so a payment and a conversion for the same
 * account serialise and neither reads a stale balance. Overpayment
 * is REJECTED (house rule, see allocateDuePayment in ./service).
 * After the transaction each touched order runs through the one
 * money funnel (markOrderPayment) to recompute its paymentStatus.
 * Idempotency: a caller-supplied idempotencyKey anchors the Payment
 * rows' gatewayTransactionId ("b2b-due:<key>:<orderId>", the
 * (method, gatewayTransactionId) unique index is the backstop); a
 * replay with the same key + amount + method returns the original
 * allocations without recording money twice, the same key with a
 * different amount/method is a 409 conflict. A staff reference
 * (TrxID/receipt) without a key anchors the same way and a duplicate
 * reference is refused, mirroring recordPartialPayment.
 *
 * PAYMENT TERMS + OVERDUE (W4, 2026-12-11, audit §3 High #3): each
 * booked credit order carries Order.b2bDueDate (order date + the
 * account's paymentTermsDays, frozen at conversion — see
 * b2bDueDateFor). B2bCustomer.oldestDueDate is maintained HERE,
 * order-derived like the balance: earliest due date among orders
 * with remaining > 0 (oldestDueDateOf / recomputeB2bOldestDueDate),
 * recomputed at conversion finalize, after every due-payment
 * allocation, and self-healed under the account lock before the
 * credit check in convert.ts — so a cancellation/refund outside
 * these paths cannot leave a phantom overdue block either. Orders
 * booked before W4 have b2bDueDate NULL (no terms were recorded):
 * they never make an account overdue and bucket as "current" in
 * the aging report (b2bAgingByPhone). Allocation order is now
 * genuinely oldest-DUE-first (due date, then order date); undated
 * legacy orders sort by their order date.
 *
 * MONEY: integer poisha throughout. Server-only (Prisma).
 */
import { randomUUID } from "node:crypto";
import { prisma } from "@advance-ecommerce/db";
import { writeAudit } from "@/lib/audit";
import { markOrderPayment } from "@/orders/repository";
import { allocateDuePayment, type DueAllocation } from "./service";
import { formatBdt } from "@advance-ecommerce/validators";

/** Channels staff can record a B2B due payment through. COD is the
 *  house cash-collection method (the PaymentMethod enum has no
 *  CASH/BANK value; bank details belong in the note). */
export const B2B_DUE_PAYMENT_METHODS = [
  "COD",
  "BKASH",
  "NAGAD",
  "ROCKET",
  "UPAY",
  "MANUAL_MOBILE_BANKING",
] as const;
export type B2bDuePaymentMethod = (typeof B2B_DUE_PAYMENT_METHODS)[number];

const MONEY_MOVED_REFUND_STATUSES = ["SENT", "CONFIRMED", "COMPLETED"] as const;
const DUE_PAYMENT_STATUSES = ["UNPAID", "PARTIAL", "PARTIALLY_REFUNDED"] as const;
const NON_DUE_ORDER_STATUSES = ["CANCELLED", "REFUNDED", "RETURNED"] as const;

export interface B2bDueOrder {
  orderId: string;
  orderNo: string;
  status: string;
  paymentStatus: string;
  totalPoisha: number;
  paidPoisha: number;
  refundedPoisha: number;
  /** max(0, total − paid + refunded) — the enforcement formula. */
  remainingPoisha: number;
  createdAt: string;
  /** Date-only ISO due date frozen at conversion (W4); null on
   *  pre-W4 orders, which carry no recorded terms. */
  b2bDueDate: string | null;
}

type BalanceDb = Pick<typeof prisma, "order" | "payment" | "refund">;

/**
 * Eligible B2B credit orders for one or more account phones, oldest
 * first, with paid/refunded/remaining computed from real rows.
 * Batched (one order query + two groupBy aggregates) so the admin
 * overview can price every customer in three queries.
 */
async function listDueOrdersForPhones(
  phones: readonly string[],
  db: BalanceDb,
  excludeOrderId?: string,
): Promise<Map<string, B2bDueOrder[]>> {
  const byPhone = new Map<string, B2bDueOrder[]>(phones.map((p) => [p, []]));
  if (phones.length === 0) return byPhone;
  const orders = await db.order.findMany({
    where: {
      customerPhone: { in: [...phones] },
      source: "b2b",
      deletedAt: null,
      status: { notIn: [...NON_DUE_ORDER_STATUSES] },
      paymentStatus: { in: [...DUE_PAYMENT_STATUSES] },
      ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}),
    },
    select: {
      id: true, orderNo: true, customerPhone: true, status: true,
      paymentStatus: true, totalPoisha: true, createdAt: true,
      b2bDueDate: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (orders.length === 0) return byPhone;
  const orderIds = orders.map((o) => o.id);
  const [paidRows, refundRows] = await Promise.all([
    db.payment.groupBy({
      by: ["orderId"],
      where: { orderId: { in: orderIds }, deletedAt: null },
      _sum: { paidPoisha: true },
    }),
    db.refund.groupBy({
      by: ["orderId"],
      where: { orderId: { in: orderIds }, status: { in: [...MONEY_MOVED_REFUND_STATUSES] } },
      _sum: { amountPoisha: true },
    }),
  ]);
  const paidByOrder = new Map(paidRows.map((r) => [r.orderId, r._sum.paidPoisha ?? 0]));
  const refundedByOrder = new Map(refundRows.map((r) => [r.orderId, r._sum.amountPoisha ?? 0]));
  for (const order of orders) {
    const paidPoisha = paidByOrder.get(order.id) ?? 0;
    const refundedPoisha = refundedByOrder.get(order.id) ?? 0;
    byPhone.get(order.customerPhone)?.push({
      orderId: order.id,
      orderNo: order.orderNo,
      status: order.status,
      paymentStatus: order.paymentStatus,
      totalPoisha: order.totalPoisha,
      paidPoisha,
      refundedPoisha,
      remainingPoisha: Math.max(0, order.totalPoisha - paidPoisha + refundedPoisha),
      createdAt: order.createdAt.toISOString(),
      b2bDueDate: order.b2bDueDate ? order.b2bDueDate.toISOString().slice(0, 10) : null,
    });
  }
  // Oldest-DUE-first (W4): by due date, undated legacy orders by
  // their order date; ties by order date then id (stable allocation).
  for (const orders of byPhone.values()) {
    orders.sort((a, b) => {
      const dueA = a.b2bDueDate ?? a.createdAt.slice(0, 10);
      const dueB = b.b2bDueDate ?? b.createdAt.slice(0, 10);
      if (dueA !== dueB) return dueA < dueB ? -1 : 1;
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.orderId < b.orderId ? -1 : 1;
    });
  }
  return byPhone;
}

/** This account's due orders (remaining > 0), oldest first. */
export async function listB2bDueOrders(
  phone: string,
  db: BalanceDb = prisma,
): Promise<B2bDueOrder[]> {
  const byPhone = await listDueOrdersForPhones([phone], db);
  return (byPhone.get(phone) ?? []).filter((o) => o.remainingPoisha > 0);
}

/**
 * Order-derived outstanding for one account — THE balance. The db
 * parameter lets convert.ts compute it under the account row lock;
 * excludeOrderId lets conversion finalize measure the balance
 * without the order it just created.
 */
export async function b2bOutstandingPoisha(
  phone: string,
  db: BalanceDb = prisma,
  excludeOrderId?: string,
): Promise<number> {
  const byPhone = await listDueOrdersForPhones([phone], db, excludeOrderId);
  return (byPhone.get(phone) ?? []).reduce((sum, o) => sum + o.remainingPoisha, 0);
}

/** Order-derived outstanding for many accounts at once (overview). */
export async function b2bOutstandingByPhone(
  phones: readonly string[],
  db: BalanceDb = prisma,
): Promise<Map<string, number>> {
  const byPhone = await listDueOrdersForPhones(phones, db);
  const out = new Map<string, number>();
  for (const [phone, orders] of byPhone) {
    out.set(phone, orders.reduce((sum, o) => sum + o.remainingPoisha, 0));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Payment terms, oldest due date, aging (W4)                          */
/* ------------------------------------------------------------------ */

/**
 * The due date a credit order booked on `orderDate` carries under
 * `paymentTermsDays` terms: the order's UTC calendar date plus that
 * many days, as a UTC-midnight Date (the oldestDueDate date-only
 * convention — checkCredit compares ISO date strings, so due today
 * is not overdue and terms 0 means overdue from tomorrow).
 */
export function b2bDueDateFor(orderDate: Date, paymentTermsDays: number): Date {
  const due = new Date(
    Date.UTC(orderDate.getUTCFullYear(), orderDate.getUTCMonth(), orderDate.getUTCDate()),
  );
  due.setUTCDate(due.getUTCDate() + paymentTermsDays);
  return due;
}

/** Earliest due date among orders still owing money; null when none
 *  dated is owed (zero outstanding, or only undated legacy orders). */
export function oldestDueDateOf(
  orders: readonly Pick<B2bDueOrder, "remainingPoisha" | "b2bDueDate">[],
): string | null {
  let oldest: string | null = null;
  for (const o of orders) {
    if (o.remainingPoisha <= 0 || o.b2bDueDate === null) continue;
    if (oldest === null || o.b2bDueDate < oldest) oldest = o.b2bDueDate;
  }
  return oldest;
}

type RecomputeDb = BalanceDb & Pick<typeof prisma, "b2bCustomer">;

/**
 * Recompute + persist B2bCustomer.oldestDueDate from the order-derived
 * truth and return it (date-only ISO or null). Callers hold the
 * account row lock (conversion claim/finalize, due-payment recording)
 * so the figure cannot race another movement on the same account.
 */
export async function recomputeB2bOldestDueDate(
  b2bCustomerId: string,
  phone: string,
  db: RecomputeDb = prisma,
): Promise<string | null> {
  const oldest = oldestDueDateOf(await listB2bDueOrders(phone, db));
  await db.b2bCustomer.update({
    where: { id: b2bCustomerId },
    data: { oldestDueDate: oldest ? new Date(`${oldest}T00:00:00.000Z`) : null },
  });
  return oldest;
}

export type B2bAgingBucketKey = "current" | "days1To30" | "days31To60" | "days61To90" | "days90Plus";

export interface B2bAgingBuckets {
  /** Not yet due (due today or later), incl. undated legacy orders. */
  currentPoisha: number;
  days1To30Poisha: number;
  days31To60Poisha: number;
  days61To90Poisha: number;
  days90PlusPoisha: number;
  totalPoisha: number;
}

export interface B2bAgingOrder {
  orderId: string;
  orderNo: string;
  b2bDueDate: string | null;
  remainingPoisha: number;
  /** Whole days past the due date; 0 when current/undated. */
  daysOverdue: number;
  bucket: B2bAgingBucketKey;
}

export interface B2bAging {
  buckets: B2bAgingBuckets;
  oldestDueDate: string | null;
  orders: B2bAgingOrder[];
}

const DAY_MS = 86_400_000;

/** Bucket one due order by whole days overdue at `todayIso`
 *  (date-only). Due today = current; undated legacy = current. */
export function agingBucketFor(
  b2bDueDate: string | null,
  todayIso: string,
): { bucket: B2bAgingBucketKey; daysOverdue: number } {
  if (b2bDueDate === null || b2bDueDate >= todayIso) {
    return { bucket: "current", daysOverdue: 0 };
  }
  const daysOverdue = Math.round(
    (Date.parse(`${todayIso}T00:00:00.000Z`) - Date.parse(`${b2bDueDate}T00:00:00.000Z`)) / DAY_MS,
  );
  if (daysOverdue <= 30) return { bucket: "days1To30", daysOverdue };
  if (daysOverdue <= 60) return { bucket: "days31To60", daysOverdue };
  if (daysOverdue <= 90) return { bucket: "days61To90", daysOverdue };
  return { bucket: "days90Plus", daysOverdue };
}

function emptyBuckets(): B2bAgingBuckets {
  return {
    currentPoisha: 0, days1To30Poisha: 0, days31To60Poisha: 0,
    days61To90Poisha: 0, days90PlusPoisha: 0, totalPoisha: 0,
  };
}

/** Aging per account phone (batched, order-derived remaining). */
export async function b2bAgingByPhone(
  phones: readonly string[],
  todayIso: string,
  db: BalanceDb = prisma,
): Promise<Map<string, B2bAging>> {
  const byPhone = await listDueOrdersForPhones(phones, db);
  const out = new Map<string, B2bAging>();
  for (const [phone, orders] of byPhone) {
    const buckets = emptyBuckets();
    const agingOrders: B2bAgingOrder[] = [];
    for (const o of orders) {
      if (o.remainingPoisha <= 0) continue;
      const { bucket, daysOverdue } = agingBucketFor(o.b2bDueDate, todayIso);
      buckets[`${bucket}Poisha` as const] += o.remainingPoisha;
      buckets.totalPoisha += o.remainingPoisha;
      agingOrders.push({
        orderId: o.orderId, orderNo: o.orderNo, b2bDueDate: o.b2bDueDate,
        remainingPoisha: o.remainingPoisha, daysOverdue, bucket,
      });
    }
    out.set(phone, { buckets, oldestDueDate: oldestDueDateOf(orders), orders: agingOrders });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Record a due payment                                                */
/* ------------------------------------------------------------------ */

export interface RecordB2bDuePaymentInput {
  b2bCustomerId: string;
  amountPoisha: number;
  method: B2bDuePaymentMethod;
  /** Why this money is being recorded — required, audit-logged. */
  reason: string;
  note?: string | null;
  /** TrxID / receipt reference. Stored in the order notes; never in
   *  the audit log (manual-TrxID rule). */
  reference?: string | null;
  senderNumber?: string | null;
  /** Replay-safe key (the admin card generates one per attempt). */
  idempotencyKey?: string | null;
}

export interface B2bDuePaymentAllocation extends DueAllocation {
  orderNo: string;
  paymentId: string;
  /** The order's paymentStatus after the money funnel ran. */
  paymentStatus: string;
}

export type RecordB2bDuePaymentResult =
  | {
      ok: true;
      replayed: boolean;
      b2bCustomerId: string;
      amountPoisha: number;
      method: B2bDuePaymentMethod;
      allocations: B2bDuePaymentAllocation[];
      outstandingBeforePoisha: number;
      outstandingAfterPoisha: number;
      creditLimitPoisha: number;
      availableCreditPoisha: number;
    }
  | {
      ok: false;
      httpStatus: number;
      code:
        | "CUSTOMER_NOT_FOUND"
        | "INVALID_AMOUNT"
        | "NOTHING_DUE"
        | "OVERPAYMENT"
        | "DUPLICATE_REFERENCE"
        | "IDEMPOTENCY_CONFLICT";
      message: string;
      details?: unknown;
    };

function paymentFail(
  httpStatus: number,
  code: Extract<RecordB2bDuePaymentResult, { ok: false }>["code"],
  message: string,
  details?: unknown,
): RecordB2bDuePaymentResult {
  return { ok: false, httpStatus, code, message, details };
}

export async function recordB2bDuePayment(
  input: RecordB2bDuePaymentInput,
  actor: { id: string; ip?: string; userAgent?: string },
): Promise<RecordB2bDuePaymentResult> {
  const reference = input.reference?.trim() ? input.reference.trim() : null;
  const note = input.note?.trim() ? input.note.trim() : null;
  const senderNumber = input.senderNumber?.trim() ? input.senderNumber.trim() : null;
  const idempotencyKey = input.idempotencyKey?.trim() ? input.idempotencyKey.trim() : null;
  // Anchor base for the Payment rows' gatewayTransactionId. With a
  // key: replayable. With only a reference: duplicate-refused. With
  // neither: a fresh uuid so the unique index still guards each row.
  const anchorBase = idempotencyKey
    ? `b2b-due:${idempotencyKey}`
    : reference
      ? `b2b-ref:${reference}`
      : `b2b-due:${randomUUID()}`;

  type TxOutcome =
    | { kind: "recorded"; result: Extract<RecordB2bDuePaymentResult, { ok: true }> }
    | { kind: "replay"; allocations: B2bDuePaymentAllocation[]; creditLimitPoisha: number }
    | { kind: "fail"; failure: RecordB2bDuePaymentResult };

  let outcome: TxOutcome;
  try {
    outcome = await prisma.$transaction(async (tx): Promise<TxOutcome> => {
      // Lock the account row first (convert.ts pattern): payments and
      // conversions for this account serialise, so the outstanding
      // computed below cannot go stale mid-allocation.
      await tx.$queryRaw`SELECT "id" FROM "B2bCustomer" WHERE "id" = ${input.b2bCustomerId} FOR UPDATE`;
      const customer = await tx.b2bCustomer.findFirst({
        where: { id: input.b2bCustomerId, deletedAt: null },
        select: { id: true, phone: true, companyName: true, creditLimitPoisha: true },
      });
      if (!customer) {
        return {
          kind: "fail",
          failure: paymentFail(404, "CUSTOMER_NOT_FOUND", "B2B গ্রাহক পাওয়া যায়নি। / B2B customer not found."),
        };
      }

      // Replay / duplicate check under the same lock, so two
      // concurrent submits with one key cannot both allocate.
      if (idempotencyKey || reference) {
        const existing = await tx.payment.findMany({
          where: {
            gatewayTransactionId: { startsWith: `${anchorBase}:` },
            deletedAt: null,
          },
          select: { id: true, orderId: true, method: true, paidPoisha: true },
          orderBy: { createdAt: "asc" },
        });
        if (existing.length > 0) {
          const existingTotal = existing.reduce((s, p) => s + p.paidPoisha, 0);
          if (!idempotencyKey) {
            return {
              kind: "fail",
              failure: paymentFail(
                409,
                "DUPLICATE_REFERENCE",
                "এই মাধ্যম + রেফারেন্সে পেমেন্ট আগেই রেকর্ড আছে — একই টাকা দুবার গোনা হবে না। / A payment with this method + reference is already recorded — refusing to count the same money twice.",
                { reference },
              ),
            };
          }
          if (existingTotal !== input.amountPoisha || existing.some((p) => p.method !== input.method)) {
            return {
              kind: "fail",
              failure: paymentFail(
                409,
                "IDEMPOTENCY_CONFLICT",
                "একই idempotency key দিয়ে ভিন্ন অঙ্ক/মাধ্যমের পেমেন্ট আগেই রেকর্ড হয়েছে — নতুন পেমেন্ট হলে নতুন key ব্যবহার করুন। / This idempotency key already recorded a payment with a different amount/method — use a fresh key for a new payment.",
                { recordedAmountPoisha: existingTotal },
              ),
            };
          }
          const orderNos = await tx.order.findMany({
            where: { id: { in: existing.map((p) => p.orderId) } },
            select: { id: true, orderNo: true, paymentStatus: true },
          });
          const byId = new Map(orderNos.map((o) => [o.id, o]));
          return {
            kind: "replay",
            creditLimitPoisha: customer.creditLimitPoisha,
            allocations: existing.map((p) => ({
              orderId: p.orderId,
              orderNo: byId.get(p.orderId)?.orderNo ?? p.orderId,
              paymentId: p.id,
              amountPoisha: p.paidPoisha,
              remainingAfterPoisha: 0, // recomputed by caller display; see below
              paymentStatus: byId.get(p.orderId)?.paymentStatus ?? "PARTIAL",
            })),
          };
        }
      }

      const dueOrders = await listB2bDueOrders(customer.phone, tx);
      const allocation = allocateDuePayment(dueOrders, input.amountPoisha);
      if (!allocation.ok) {
        return {
          kind: "fail",
          failure: paymentFail(
            allocation.code === "INVALID_AMOUNT" ? 422 : 409,
            allocation.code,
            allocation.message,
            { outstandingPoisha: allocation.outstandingPoisha, amountPoisha: input.amountPoisha },
          ),
        };
      }
      const orderNoById = new Map(dueOrders.map((o) => [o.orderId, o.orderNo]));
      const allocations: B2bDuePaymentAllocation[] = [];
      for (const alloc of allocation.allocations) {
        const payment = await tx.payment.create({
          data: {
            orderId: alloc.orderId,
            method: input.method,
            amountPoisha: alloc.amountPoisha,
            paidPoisha: alloc.amountPoisha,
            status: "PAID",
            gatewayTransactionId: `${anchorBase}:${alloc.orderId}`,
            senderNumber,
            approvedById: actor.id,
            approvedAt: new Date(),
          },
          select: { id: true },
        });
        await tx.orderNote.create({
          data: {
            orderId: alloc.orderId,
            authorId: actor.id,
            text:
              `B2B বকেয়া পেমেন্ট রেকর্ড করা হয়েছে: এই অর্ডারে ${formatBdt(alloc.amountPoisha)} (${input.method})` +
              `${reference ? ` — রেফারেন্স ${reference}` : ""}${note ? ` — নোট: ${note}` : ""}। ` +
              `মোট পেমেন্ট ${formatBdt(input.amountPoisha)} পুরনো বকেয়া আগে নিয়মে বরাদ্দ হয়েছে; এই অর্ডারে বাকি ${formatBdt(alloc.remainingAfterPoisha)}। / ` +
              `B2B due payment recorded: ${formatBdt(alloc.amountPoisha)} to this order via ${input.method}` +
              `${reference ? ` — reference ${reference}` : ""}${note ? ` — note: ${note}` : ""}. ` +
              `Total payment ${formatBdt(input.amountPoisha)} allocated oldest-due-first; ${formatBdt(alloc.remainingAfterPoisha)} remains on this order. ` +
              `[b2b-due-payment:${payment.id}]`,
          },
        });
        allocations.push({
          ...alloc,
          orderNo: orderNoById.get(alloc.orderId) ?? alloc.orderId,
          paymentId: payment.id,
          paymentStatus: "PARTIAL", // replaced by the funnel below
        });
      }
      // Reconcile the stored cache to the order-derived truth (it is
      // never a display source again — see header). W4: oldestDueDate
      // is recomputed from what still owes after this allocation —
      // not merely cleared at zero: paying off the oldest invoice
      // moves it to the next due date, a partial payment that leaves
      // the oldest invoice unpaid keeps it (and the overdue block).
      const oldestDueDate = oldestDueDateOf(await listB2bDueOrders(customer.phone, tx));
      await tx.b2bCustomer.update({
        where: { id: customer.id },
        data: {
          duePoisha: allocation.outstandingAfterPoisha,
          oldestDueDate: oldestDueDate ? new Date(`${oldestDueDate}T00:00:00.000Z`) : null,
        },
      });
      return {
        kind: "recorded",
        result: {
          ok: true,
          replayed: false,
          b2bCustomerId: customer.id,
          amountPoisha: input.amountPoisha,
          method: input.method,
          allocations,
          outstandingBeforePoisha: allocation.outstandingBeforePoisha,
          outstandingAfterPoisha: allocation.outstandingAfterPoisha,
          creditLimitPoisha: customer.creditLimitPoisha,
          availableCreditPoisha: Math.max(
            0,
            customer.creditLimitPoisha - allocation.outstandingAfterPoisha,
          ),
        },
      };
    });
  } catch (err) {
    // Unique-index backstop (concurrent submit raced past the lock
    // check on a different account row, or anchor collision).
    if (typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002") {
      return paymentFail(
        409,
        idempotencyKey ? "IDEMPOTENCY_CONFLICT" : "DUPLICATE_REFERENCE",
        "এই পেমেন্টটি আগেই রেকর্ড হয়ে গেছে — একই টাকা দুবার গোনা হবে না। / This payment is already recorded — refusing to count the same money twice.",
      );
    }
    throw err;
  }

  if (outcome.kind === "fail") return outcome.failure;

  if (outcome.kind === "replay") {
    // Honest current figures for the replayed response: outstanding
    // now (order-derived), per-order remaining now.
    const customer = await prisma.b2bCustomer.findFirst({
      where: { id: input.b2bCustomerId, deletedAt: null },
      select: { phone: true },
    });
    const dueNow = customer ? await listB2bDueOrders(customer.phone) : [];
    const remainingByOrder = new Map(dueNow.map((o) => [o.orderId, o.remainingPoisha]));
    const outstandingAfterPoisha = dueNow.reduce((s, o) => s + o.remainingPoisha, 0);
    return {
      ok: true,
      replayed: true,
      b2bCustomerId: input.b2bCustomerId,
      amountPoisha: input.amountPoisha,
      method: input.method,
      allocations: outcome.allocations.map((a) => ({
        ...a,
        remainingAfterPoisha: remainingByOrder.get(a.orderId) ?? 0,
      })),
      // The pre-payment balance is not reconstructible on a later
      // replay (other movements may have happened since); report the
      // current figure for both rather than inventing history.
      outstandingBeforePoisha: outstandingAfterPoisha,
      outstandingAfterPoisha,
      creditLimitPoisha: outcome.creditLimitPoisha,
      availableCreditPoisha: Math.max(0, outcome.creditLimitPoisha - outstandingAfterPoisha),
    };
  }

  // Money funnel per touched order (house sequence: persist the
  // payment fact first, then let markOrderPayment recompute status).
  // A funnel hiccup cannot create a phantom due — remaining is
  // order-derived from the Payment rows either way — so it is logged,
  // not fatal.
  for (const alloc of outcome.result.allocations) {
    try {
      const marked = await markOrderPayment(alloc.orderId, {
        // The funnel's staff-recorded source (wave 3D): a Payment row
        // persisted first by staff, status recomputed from rows.
        source: "staff_recorded",
        reference: alloc.paymentId,
      });
      if (marked) alloc.paymentStatus = marked.paymentStatus;
    } catch (err) {
      console.error("b2b due payment: markOrderPayment failed", alloc.orderId, err);
    }
  }

  const auditId = await writeAudit({
    actorId: actor.id,
    action: "b2b.due_payment_record",
    entityType: "B2bCustomer",
    entityId: outcome.result.b2bCustomerId,
    beforeJson: { outstandingPoisha: outcome.result.outstandingBeforePoisha },
    afterJson: {
      outstandingPoisha: outcome.result.outstandingAfterPoisha,
      amountPoisha: input.amountPoisha,
      method: input.method,
      note,
      allocations: outcome.result.allocations.map((a) => ({
        orderId: a.orderId,
        orderNo: a.orderNo,
        paymentId: a.paymentId,
        amountPoisha: a.amountPoisha,
        remainingAfterPoisha: a.remainingAfterPoisha,
      })),
      // reference / senderNumber deliberately omitted (manual-TrxID rule).
    },
    reason: input.reason,
    ip: actor.ip,
    userAgent: actor.userAgent,
  });
  if (auditId === null) {
    console.error("b2b.due_payment_record audit not recorded:", outcome.result.b2bCustomerId);
  }
  return outcome.result;
}
