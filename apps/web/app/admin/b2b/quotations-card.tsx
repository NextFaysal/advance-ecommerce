"use client";

/**
 * B2B quotation management card — /admin/b2b (W3, 2026-12-11,
 * audit §3 High #4 + #7).
 *
 * Closes the "RFQ can never reach acceptance" gap on the UI side:
 * buyer RFQs (portal form / bulk CSV) and staff quotations are
 * listed with source + status filter; a DRAFT opens a review panel
 * (lines, re-price in taka, validity days, Send); SENT offers can
 * be recalled to DRAFT for re-pricing, withdrawn, or extended;
 * ACCEPTED shows the convert button. Staff cannot accept on the
 * buyer's behalf and cannot mark CONVERTED — the API refuses both
 * (quotation-rules.ts matrix), and this card offers no such button.
 *
 * View-only staff (b2b.view without b2b.manage) see the list and
 * lines but no create/review/send/convert controls; the API
 * enforces the same split server-side regardless.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/empty-state";
import { formatPoisha } from "@/components/ui/money";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { apiErrorText } from "@/admin/api-error";
import { poishaToTakaInput, takaToPoisha } from "@/b2b/customer-admin";
import type { QuotationLine, QuotationStatus } from "@/b2b/types";
import { ConvertQuotationButton } from "./convert-button";
import { B2B_STRINGS, type B2bStrings } from "./strings";

export interface B2bQuotationRow {
  id: string;
  b2bCustomerId: string;
  businessName: string;
  /** Stored status — what staff actions operate on. */
  status: QuotationStatus;
  /** Display status (past-validUntil DRAFT/SENT reads EXPIRED). */
  effectiveStatus: QuotationStatus;
  source: "BUYER_RFQ" | "STAFF_CREATED";
  channel: "PORTAL_FORM" | "BULK_CSV" | null;
  note: string | null;
  desiredDate: string | null;
  submittedAt: string | null;
  lines: QuotationLine[];
  totalPoisha: number;
  validUntil: string;
  convertedOrderId?: string;
  createdAt: string;
}

type Filter = "ALL" | QuotationStatus;

const FILTERS: { key: Filter; labelKey: keyof B2bStrings }[] = [
  { key: "ALL", labelKey: "qFilterAll" },
  { key: "DRAFT", labelKey: "qStatusDraft" },
  { key: "SENT", labelKey: "qStatusSent" },
  { key: "ACCEPTED", labelKey: "qStatusAccepted" },
  { key: "CONVERTED", labelKey: "qStatusConverted" },
  { key: "REJECTED", labelKey: "qStatusRejected" },
  { key: "EXPIRED", labelKey: "qStatusExpired" },
];

const STATUS_LABEL: Record<QuotationStatus, keyof B2bStrings> = {
  DRAFT: "qStatusDraft",
  SENT: "qStatusSent",
  ACCEPTED: "qStatusAccepted",
  REJECTED: "qStatusRejected",
  EXPIRED: "qStatusExpired",
  CONVERTED: "qStatusConverted",
};

const selectCls =
  "h-11 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text-main outline-none focus:border-brand-ink";

interface ApiResponse {
  data?: { quotation?: { status: QuotationStatus; validUntil: string; totalPoisha: number } };
  error?: { code?: string; message?: string; details?: unknown };
}

async function callQuotationsApi(
  method: "POST" | "PATCH",
  body: Record<string, unknown>,
): Promise<ApiResponse> {
  const res = await fetch("/api/v1/admin/b2b/quotations", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await res.json().catch(() => ({}))) as ApiResponse;
}

function errorText(result: ApiResponse, locale: "bn" | "en", fallback: string): string {
  const base = apiErrorText(result.error, locale, fallback);
  const details = Array.isArray(result.error?.details)
    ? result.error.details.filter((d): d is string => typeof d === "string")
    : [];
  return details.length > 0 && base === fallback ? `${base} ${details.join(" ")}` : base;
}

interface EditableLine {
  variantId: string;
  sku: string;
  productName: string;
  quantity: string;
  unitPriceTaka: string;
}

interface VariantOption {
  variantId: string;
  sku: string;
  productNameBn: string;
  productNameEn: string;
  attributesLabel: string;
  cataloguePricePoisha: number;
  stock: number;
}

function toEditable(lines: QuotationLine[]): EditableLine[] {
  return lines.map((l) => ({
    variantId: l.variantId,
    sku: l.sku,
    productName: l.productName,
    quantity: String(l.quantity),
    unitPriceTaka: poishaToTakaInput(l.unitPricePoisha),
  }));
}

export function B2bQuotationsCard({
  quotations,
  approvedCustomers,
  canManage,
}: {
  quotations: B2bQuotationRow[];
  approvedCustomers: { id: string; businessName: string }[];
  canManage: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, B2B_STRINGS);
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("ALL");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [detailId, setDetailId] = useState<string | null>(null);
  const [extendDate, setExtendDate] = useState("");

  const [reviewId, setReviewId] = useState<string | null>(null);
  const [reviewLines, setReviewLines] = useState<EditableLine[]>([]);
  const [validityDays, setValidityDays] = useState("7");

  const [showCreate, setShowCreate] = useState(false);
  const [createCustomerId, setCreateCustomerId] = useState("");
  const [createLines, setCreateLines] = useState<EditableLine[]>([]);
  const [createValidityDays, setCreateValidityDays] = useState("7");

  const visible = quotations.filter(
    (q) => filter === "ALL" || q.effectiveStatus === filter,
  );
  const countFor = (f: Filter) =>
    f === "ALL"
      ? quotations.length
      : quotations.filter((q) => q.effectiveStatus === f).length;
  const detail = quotations.find((q) => q.id === detailId) ?? null;
  const review = quotations.find((q) => q.id === reviewId) ?? null;

  function fail(text: string) {
    setError(text);
    setMessage(null);
  }
  function succeed(text: string) {
    setMessage(text);
    setError(null);
    router.refresh();
  }

  /** Parse editor lines to API lines; returns an error string or the lines. */
  function parseLines(
    lines: EditableLine[],
  ): { error: string } | { lines: { variantId: string; quantity: number; unitPricePoisha: number }[] } {
    if (lines.length === 0) return { error: s.linesRequired };
    const parsed = [];
    for (const line of lines) {
      const quantity = Number(line.quantity);
      if (!Number.isInteger(quantity) || quantity < 1) return { error: s.invalidQty };
      const unitPricePoisha = takaToPoisha(line.unitPriceTaka);
      if (unitPricePoisha === null || unitPricePoisha <= 0) {
        return { error: s.invalidUnitPrice };
      }
      parsed.push({ variantId: line.variantId, quantity, unitPricePoisha });
    }
    return { lines: parsed };
  }

  function linesTotalPoisha(lines: EditableLine[]): number {
    return lines.reduce((sum, l) => {
      const qty = Number(l.quantity);
      const price = takaToPoisha(l.unitPriceTaka);
      return Number.isInteger(qty) && qty > 0 && price !== null && price > 0
        ? sum + qty * price
        : sum;
    }, 0);
  }

  async function run(
    busyKey: string,
    call: () => Promise<ApiResponse>,
    onOk: (result: ApiResponse) => string,
  ): Promise<boolean> {
    setBusy(busyKey);
    setError(null);
    try {
      const result = await call();
      if (result.error) {
        fail(errorText(result, locale, s.quotationSaveFailed));
        return false;
      }
      succeed(onOk(result));
      return true;
    } catch {
      fail(s.serverUnreachable);
      return false;
    } finally {
      setBusy(null);
    }
  }

  function startReview(q: B2bQuotationRow) {
    setReviewId(q.id);
    setReviewLines(toEditable(q.lines));
    setValidityDays("7");
    setDetailId(null);
    setShowCreate(false);
    setError(null);
    setMessage(null);
  }

  async function savePrices() {
    if (!review) return;
    const parsed = parseLines(reviewLines);
    if ("error" in parsed) return fail(parsed.error);
    await run(
      `reprice:${review.id}`,
      () => callQuotationsApi("PATCH", { quotationId: review.id, lines: parsed.lines }),
      (result) =>
        interpolate(s.repricedMsg, {
          total: formatPoisha(result.data?.quotation?.totalPoisha ?? linesTotalPoisha(reviewLines)),
        }),
    );
  }

  async function sendQuotation() {
    if (!review) return;
    const days = Number(validityDays);
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      return fail(s.invalidValidityDays);
    }
    // Save any price edits first, then send — staff must never send
    // prices different from what the review panel shows.
    const parsed = parseLines(reviewLines);
    if ("error" in parsed) return fail(parsed.error);
    const original = JSON.stringify(
      review.lines.map((l) => ({
        variantId: l.variantId,
        quantity: l.quantity,
        unitPricePoisha: l.unitPricePoisha,
      })),
    );
    setBusy(`send:${review.id}`);
    setError(null);
    try {
      if (JSON.stringify(parsed.lines) !== original) {
        const repriced = await callQuotationsApi("PATCH", {
          quotationId: review.id,
          lines: parsed.lines,
        });
        if (repriced.error) {
          return fail(errorText(repriced, locale, s.quotationSaveFailed));
        }
      }
      const sent = await callQuotationsApi("PATCH", {
        quotationId: review.id,
        to: "SENT",
        validityDays: days,
      });
      if (sent.error) return fail(errorText(sent, locale, s.quotationSaveFailed));
      setReviewId(null);
      setFilter("SENT");
      succeed(
        interpolate(s.sentMsg, { date: sent.data?.quotation?.validUntil ?? "" }),
      );
    } catch {
      fail(s.serverUnreachable);
    } finally {
      setBusy(null);
    }
  }

  async function transition(q: B2bQuotationRow, to: QuotationStatus) {
    if (to === "REJECTED" && q.status === "DRAFT") {
      if (!window.confirm(interpolate(s.confirmDeclineRfq, { name: q.businessName }))) return;
    }
    if (to === "REJECTED" && q.status === "SENT") {
      if (!window.confirm(interpolate(s.confirmWithdraw, { name: q.businessName }))) return;
    }
    if (to === "DRAFT" && !window.confirm(s.confirmRecall)) return;
    const ok = await run(
      `transition:${q.id}`,
      () => callQuotationsApi("PATCH", { quotationId: q.id, to }),
      () =>
        to === "DRAFT" ? s.recalledMsg : to === "REJECTED" ? s.rejectedMsg : s.expiredMsg,
    );
    if (ok && to === "DRAFT") setFilter("DRAFT");
  }

  async function extendValidity(q: B2bQuotationRow) {
    const today = new Date().toISOString().slice(0, 10);
    if (!extendDate || extendDate < today) return fail(s.invalidValidUntil);
    await run(
      `extend:${q.id}`,
      () => callQuotationsApi("PATCH", { quotationId: q.id, validUntil: extendDate }),
      (result) =>
        interpolate(s.extendedMsg, {
          date: result.data?.quotation?.validUntil ?? extendDate,
        }),
    );
  }

  async function submitCreate() {
    if (createCustomerId === "") return fail(s.customerRequired);
    const parsed = parseLines(createLines);
    if ("error" in parsed) return fail(parsed.error);
    const days = Number(createValidityDays);
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      return fail(s.invalidValidityDays);
    }
    const ok = await run(
      "create",
      () =>
        callQuotationsApi("POST", {
          b2bCustomerId: createCustomerId,
          lines: parsed.lines,
          validityDays: days,
        }),
      () => s.createdQuotationMsg,
    );
    if (!ok) return;
    setCreateLines([]);
    setCreateCustomerId("");
    setShowCreate(false);
    setFilter("DRAFT");
  }

  function statusBadge(q: B2bQuotationRow) {
    const status = q.effectiveStatus;
    return (
      <Badge
        tone={
          status === "ACCEPTED" || status === "CONVERTED"
            ? "success"
            : status === "SENT"
              ? "info"
              : status === "EXPIRED" || status === "REJECTED"
                ? "danger"
                : "warning"
        }
      >
        {s[STATUS_LABEL[status]]}
      </Badge>
    );
  }

  function sourceCell(q: B2bQuotationRow) {
    if (q.source !== "BUYER_RFQ") return <Badge>{s.staffCreated}</Badge>;
    return (
      <span>
        <Badge tone="info">{s.buyerRfq}</Badge>
        <span className="mt-1 block text-xs text-text-muted">
          {q.channel === "BULK_CSV" ? s.bulkCsv : s.portalForm}
          {q.submittedAt
            ? ` · ${interpolate(s.submittedOnLabel, { date: q.submittedAt.slice(0, 10) })}`
            : ""}
          {q.desiredDate
            ? ` · ${interpolate(s.desiredDateLabel, { date: q.desiredDate })}`
            : ""}
          {q.note ? ` · ${interpolate(s.noteLabel, { note: q.note })}` : ""}
        </span>
      </span>
    );
  }

  function actionButtons(q: B2bQuotationRow) {
    const rowBusy = busy !== null && busy.endsWith(`:${q.id}`);
    const btn = (
      label: string,
      onClick: () => void,
      variant: "primary" | "secondary" | "outline" | "destructive" = "secondary",
    ) => (
      <Button
        key={label}
        type="button"
        size="sm"
        variant={variant}
        disabled={busy !== null}
        loading={rowBusy}
        onClick={onClick}
      >
        {label}
      </Button>
    );
    const viewBtn = btn(
      detailId === q.id ? s.hideLinesBtn : s.viewLinesBtn,
      () => {
        setDetailId(detailId === q.id ? null : q.id);
        setExtendDate(q.validUntil);
      },
      "outline",
    );
    if (!canManage) return <span className="flex flex-wrap gap-2">{viewBtn}</span>;
    return (
      <span className="flex flex-wrap gap-2">
        {q.status === "DRAFT" ? (
          <>
            {btn(s.reviewBtn, () => startReview(q), "primary")}
            {btn(s.declineRfqBtn, () => void transition(q, "REJECTED"), "outline")}
          </>
        ) : null}
        {q.status === "SENT" ? (
          <>
            {btn(s.recallBtn, () => void transition(q, "DRAFT"))}
            {btn(s.withdrawBtn, () => void transition(q, "REJECTED"), "outline")}
            {btn(s.expireBtn, () => void transition(q, "EXPIRED"), "outline")}
          </>
        ) : null}
        {q.status === "ACCEPTED" ? <ConvertQuotationButton quotationId={q.id} /> : null}
        {q.status === "CONVERTED" ? (
          <span className="text-xs text-text-muted">
            {interpolate(s.orderLabel, { id: q.convertedOrderId ?? "—" })}
          </span>
        ) : null}
        {viewBtn}
      </span>
    );
  }

  const rows = visible.map((q) => ({
    quotation: (
      <span>
        <span className="tnum font-mono text-xs">{q.id}</span>
        <span className="block text-xs text-text-muted">{q.createdAt.slice(0, 10)}</span>
      </span>
    ),
    source: sourceCell(q),
    business: q.businessName,
    lines: (
      <span className="tnum">{q.lines.reduce((sum, l) => sum + l.quantity, 0)}</span>
    ),
    total: <span className="tnum font-mono">{formatPoisha(q.totalPoisha)}</span>,
    validUntil: <span className="tnum">{q.validUntil || "—"}</span>,
    status: statusBadge(q),
    action: actionButtons(q),
  }));

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold">{s.quotationsTitle}</h2>
          <p className="mt-1 max-w-2xl text-sm text-text-muted">{s.quotationsDesc}</p>
        </div>
        {canManage ? (
          <Button
            type="button"
            disabled={busy !== null}
            onClick={() => {
              setShowCreate((v) => !v);
              setReviewId(null);
              setError(null);
              setMessage(null);
            }}
          >
            {s.newQuotationBtn}
          </Button>
        ) : null}
      </div>

      {!canManage ? (
        <p role="note" className="rounded-xl bg-warning-soft px-3 py-2 text-xs text-text-main">
          {s.quotationsViewOnlyNote}
        </p>
      ) : null}
      {message ? (
        <p role="status" className="rounded-xl bg-success-soft px-3 py-2 text-sm text-text-main">
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}

      {canManage && showCreate ? (
        <div className="space-y-4 rounded-2xl border border-border bg-surface p-4">
          <h3 className="font-display text-base font-semibold">{s.createQuotationTitle}</h3>
          {approvedCustomers.length === 0 ? (
            <p className="text-sm text-text-muted">{s.noApprovedCustomers}</p>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <label htmlFor="b2b-quotation-customer" className="block">
                  <span className="mb-1.5 block text-sm font-medium text-text-main">
                    {s.fieldCustomer} *
                  </span>
                  <select
                    id="b2b-quotation-customer"
                    className={selectCls}
                    value={createCustomerId}
                    onChange={(e) => setCreateCustomerId(e.target.value)}
                  >
                    <option value="">{s.chooseCustomer}</option>
                    {approvedCustomers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.businessName}
                      </option>
                    ))}
                  </select>
                </label>
                <Input
                  id="b2b-quotation-validity"
                  label={s.validityDaysLabel}
                  helper={s.validityDaysHelper}
                  inputMode="numeric"
                  value={createValidityDays}
                  onChange={(e) => setCreateValidityDays(e.target.value)}
                />
              </div>
              <LineEditor
                lines={createLines}
                setLines={setCreateLines}
                onError={fail}
              />
              <p className="text-sm font-medium">
                {interpolate(s.quotationTotalLabel, {
                  total: formatPoisha(linesTotalPoisha(createLines)),
                })}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={busy !== null}
                  loading={busy === "create"}
                  onClick={() => void submitCreate()}
                >
                  {s.createQuotationBtn}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => setShowCreate(false)}
                >
                  {s.cancelBtn}
                </Button>
              </div>
            </>
          )}
        </div>
      ) : null}

      {canManage && review ? (
        <div className="space-y-4 rounded-2xl border border-border bg-surface p-4">
          <h3 className="font-display text-base font-semibold">
            {interpolate(s.reviewTitle, { business: review.businessName })}
          </h3>
          <p className="text-sm text-text-muted">
            {review.source === "BUYER_RFQ" ? s.rfqReviewNote : s.draftNote}
          </p>
          <div>{sourceCell(review)}</div>
          <LineEditor lines={reviewLines} setLines={setReviewLines} onError={fail} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              id="b2b-review-validity"
              label={s.validityDaysLabel}
              helper={s.validityDaysHelper}
              inputMode="numeric"
              value={validityDays}
              onChange={(e) => setValidityDays(e.target.value)}
            />
            <p className="self-center text-sm font-medium">
              {interpolate(s.quotationTotalLabel, {
                total: formatPoisha(linesTotalPoisha(reviewLines)),
              })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy !== null}
              loading={busy === `send:${review.id}`}
              onClick={() => void sendQuotation()}
            >
              {s.sendBtn}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== null}
              loading={busy === `reprice:${review.id}`}
              onClick={() => void savePrices()}
            >
              {s.savePricesBtn}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={() => setReviewId(null)}
            >
              {s.cancelBtn}
            </Button>
          </div>
        </div>
      ) : null}

      {detail ? (
        <div className="space-y-3 rounded-2xl border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-base font-semibold">
              {detail.businessName} · <span className="tnum font-mono text-xs">{detail.id}</span>
            </h3>
            {statusBadge(detail)}
          </div>
          <div>{sourceCell(detail)}</div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-text-muted">
                  <th className="py-2 pr-3 font-medium">{s.colProduct}</th>
                  <th className="py-2 pr-3 font-medium">{s.colQty}</th>
                  <th className="py-2 pr-3 font-medium">{s.colUnitPriceTaka}</th>
                  <th className="py-2 font-medium">{s.colLineTotal}</th>
                </tr>
              </thead>
              <tbody>
                {detail.lines.map((l) => (
                  <tr key={l.variantId} className="border-b border-border last:border-0">
                    <td className="py-2 pr-3">
                      {l.productName}
                      <span className="block text-xs text-text-muted">{l.sku}</span>
                    </td>
                    <td className="tnum py-2 pr-3">{l.quantity}</td>
                    <td className="tnum py-2 pr-3 font-mono">
                      {formatPoisha(l.unitPricePoisha)}
                    </td>
                    <td className="tnum py-2 font-mono">
                      {formatPoisha(l.quantity * l.unitPricePoisha)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm font-medium">
            {interpolate(s.quotationTotalLabel, { total: formatPoisha(detail.totalPoisha) })}
            {" · "}
            {s.colValidUntil}: <span className="tnum">{detail.validUntil || "—"}</span>
          </p>
          {canManage && detail.status === "SENT" ? (
            <div className="flex flex-wrap items-end gap-2">
              <Input
                id="b2b-extend-validity"
                label={s.validUntilLabel}
                type="date"
                value={extendDate}
                onChange={(e) => setExtendDate(e.target.value)}
              />
              <Button
                type="button"
                variant="secondary"
                disabled={busy !== null}
                loading={busy === `extend:${detail.id}`}
                onClick={() => void extendValidity(detail)}
              >
                {s.extendBtn}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2" role="group" aria-label={s.colStatus}>
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={filter === f.key}
            onClick={() => setFilter(f.key)}
            className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition duration-base ease-smooth focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 ${
              filter === f.key
                ? "bg-brand-soft text-brand-ink"
                : "bg-surface-2 text-text-muted hover:text-text-main"
            }`}
          >
            {s[f.labelKey]}
            <span className="tnum text-xs">({countFor(f.key)})</span>
          </button>
        ))}
      </div>

      {quotations.length === 0 ? (
        <EmptyState title={s.quotationsEmptyTitle} description={s.noQuotations} />
      ) : visible.length === 0 ? (
        <p className="text-sm text-text-muted">{s.noQuotationsInFilter}</p>
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {visible.map((q, i) => (
              <div
                key={q.id}
                className="space-y-2 rounded-2xl border border-border bg-card p-4 shadow-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  {rows[i].quotation}
                  {rows[i].status}
                </div>
                <p>{rows[i].source}</p>
                <p className="text-sm font-medium">{q.businessName}</p>
                <div className="grid grid-cols-3 gap-2 border-t border-border pt-2 text-sm">
                  <span>
                    <span className="block text-xs text-text-muted">{s.colLines}</span>
                    {rows[i].lines}
                  </span>
                  <span>
                    <span className="block text-xs text-text-muted">{s.colTotal}</span>
                    {rows[i].total}
                  </span>
                  <span>
                    <span className="block text-xs text-text-muted">{s.colValidUntil}</span>
                    {rows[i].validUntil}
                  </span>
                </div>
                <div>{rows[i].action}</div>
              </div>
            ))}
          </div>
          <div className="hidden md:block">
            <DataTable
              caption={s.quotationsCaption}
              columns={[
                { key: "quotation", header: s.colQuotation },
                { key: "source", header: s.colSource },
                { key: "business", header: s.colBusiness },
                { key: "lines", header: s.colLines },
                { key: "total", header: s.colTotal },
                { key: "validUntil", header: s.colValidUntil },
                { key: "status", header: s.colStatus },
                { key: "action", header: s.colAction },
              ]}
              rows={rows}
            />
          </div>
        </>
      )}
    </Card>
  );
}

/**
 * Line editor shared by create + review: variant picker search
 * (B2B-guarded endpoint), qty + unit price in taka per line.
 * Prices are edited as taka strings and converted to integer
 * poisha only at submit (takaToPoisha) — never float money.
 */
function LineEditor({
  lines,
  setLines,
  onError,
}: {
  lines: EditableLine[];
  setLines: (lines: EditableLine[]) => void;
  onError: (text: string) => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, B2B_STRINGS);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<VariantOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const requestSeq = useRef(0);

  useEffect(() => {
    if (query.trim() === "") {
      setResults([]);
      setSearched(false);
      return;
    }
    const seq = ++requestSeq.current;
    setSearching(true);
    const timer = setTimeout(() => {
      fetch(
        `/api/v1/admin/b2b/quotations/variant-search?q=${encodeURIComponent(query.trim())}`,
      )
        .then((res) => res.json().catch(() => ({})))
        .then((json: { data?: { variants?: VariantOption[] } }) => {
          if (requestSeq.current !== seq) return;
          setResults(json.data?.variants ?? []);
          setSearched(true);
        })
        .catch(() => {
          if (requestSeq.current !== seq) return;
          setResults([]);
          setSearched(true);
        })
        .finally(() => {
          if (requestSeq.current === seq) setSearching(false);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  function addLine(option: VariantOption) {
    if (lines.some((l) => l.variantId === option.variantId)) {
      onError(s.duplicateLine);
      return;
    }
    setLines([
      ...lines,
      {
        variantId: option.variantId,
        sku: option.sku,
        productName:
          locale === "bn"
            ? option.productNameBn || option.productNameEn
            : option.productNameEn || option.productNameBn,
        quantity: "1",
        unitPriceTaka: poishaToTakaInput(option.cataloguePricePoisha),
      },
    ]);
    setQuery("");
    setResults([]);
    setSearched(false);
  }

  function updateLine(index: number, patch: Partial<EditableLine>) {
    setLines(lines.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  return (
    <div className="space-y-3">
      <h4 className="text-sm font-semibold">{s.linesHeading}</h4>
      {lines.map((line, index) => (
        <div
          key={line.variantId}
          className="grid gap-3 rounded-xl border border-border bg-card p-3 sm:grid-cols-[1fr_8rem_10rem_auto] sm:items-end"
        >
          <p className="text-sm">
            <span className="font-medium">{line.productName}</span>
            <span className="block text-xs text-text-muted">{line.sku}</span>
          </p>
          <Input
            id={`b2b-line-qty-${line.variantId}`}
            label={s.qtyLabel}
            inputMode="numeric"
            value={line.quantity}
            onChange={(e) => updateLine(index, { quantity: e.target.value })}
          />
          <Input
            id={`b2b-line-price-${line.variantId}`}
            label={s.unitPriceTakaLabel}
            inputMode="decimal"
            value={line.unitPriceTaka}
            onChange={(e) => updateLine(index, { unitPriceTaka: e.target.value })}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setLines(lines.filter((_, i) => i !== index))}
          >
            {s.removeLineBtn}
          </Button>
        </div>
      ))}
      <div className="space-y-2">
        <Input
          id={`b2b-variant-search-${lines.length}`}
          label={s.variantSearchLabel}
          placeholder={s.variantSearchPlaceholder}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {searching ? (
          <p className="text-sm text-text-muted">{s.searchingVariants}</p>
        ) : searched && results.length === 0 ? (
          <p className="text-sm text-text-muted">{s.noVariantsFound}</p>
        ) : results.length > 0 ? (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {results.map((option) => (
              <li key={option.variantId}>
                <button
                  type="button"
                  onClick={() => addLine(option)}
                  className="flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-sm transition duration-base ease-smooth hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                >
                  <span>
                    <span className="font-medium">
                      {locale === "bn"
                        ? option.productNameBn || option.productNameEn
                        : option.productNameEn || option.productNameBn}
                    </span>
                    <span className="block text-xs text-text-muted">
                      {option.sku}
                      {option.attributesLabel ? ` · ${option.attributesLabel}` : ""}
                      {" · "}
                      {interpolate(s.stockLabel, { stock: option.stock })}
                    </span>
                  </span>
                  <span className="tnum font-mono text-xs">
                    {interpolate(s.cataloguePriceLabel, {
                      price: formatPoisha(option.cataloguePricePoisha),
                    })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
