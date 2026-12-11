"use client";

/**
 * B2B customer management card — /admin/b2b (W1, 2026-12-11).
 *
 * Closes audit Critical #1 on the UI side: create a B2B customer,
 * approve/reject/suspend/reactivate from the list (the PENDING filter
 * is the approval queue), and edit details incl. the credit limit
 * (entered in taka, stored as integer poisha). All writes go to
 * /api/v1/admin/b2b/customers, which re-validates, normalizes the
 * phone to +8801…, and audit-logs; this card is only a form over it.
 *
 * W4 (2026-12-11): payment terms (paymentTermsDays, 0..365) are
 * editable in create/edit; a terms change requires a reason (same
 * rule as the credit limit) and applies to future conversions only.
 * Its strings live IN THIS FILE (strings.ts is W3-owned this batch);
 * the coordinator may fold them into B2B_STRINGS later. The page must
 * pass paymentTermsDays through in B2bCustomerRow — until it does,
 * the card reads the schema default (30).
 *
 * The page passes customers with phones ALREADY MASKED server-side —
 * full numbers never enter the client payload. Editing the phone is
 * therefore "type a new number or leave blank to keep the current
 * one". View-only staff (b2b.view without b2b.manage) get the list
 * and filters but no create/edit/action controls; the API enforces
 * the same split server-side regardless.
 */
import { useState } from "react";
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
import { approvalTransition } from "@/b2b/service";
import { normalizeBdPhone } from "@/checkout/phone";
import { poishaToTakaInput, takaToPoisha } from "@/b2b/customer-admin";
import type { B2bApprovalStatus } from "@/b2b/types";
import { B2B_STRINGS, type B2bStrings } from "./strings";

export interface B2bCustomerRow {
  id: string;
  businessName: string;
  contactName: string;
  /** Masked server-side; the full number never reaches the client. */
  phoneMasked: string;
  tradeLicenseNo?: string;
  approvalStatus: B2bApprovalStatus;
  creditLimitPoisha: number;
  /** W4 payment terms in days; page passes it through (default 30). */
  paymentTermsDays?: number;
  outstandingPoisha: number;
  oldestDueDate?: string;
  createdAt: string;
}

/** W4 terms strings — local to this file (see header). */
const TERMS_STRINGS = {
  bn: {
    fieldTerms: "পেমেন্টের শর্ত (দিন)",
    fieldTermsHelper: "অর্ডারের তারিখ থেকে কত দিনে পরিশোধ — ০ মানে একই দিনে, সাধারণত ৩০। শুধু নতুন অর্ডারে প্রযোজ্য; আগের অর্ডারের মেয়াদ-তারিখ বদলায় না।",
    invalidTerms: "পেমেন্টের শর্ত ০ থেকে ৩৬৫-এর মধ্যে পূর্ণ সংখ্যা (দিন) হতে হবে।",
    termsReasonRequired: "পেমেন্টের শর্ত বদলালে কারণ লিখতে হবে (অডিট লগের জন্য)।",
    termsLine: "শর্ত {days} দিন",
  },
  en: {
    fieldTerms: "Payment terms (days)",
    fieldTermsHelper: "Days from the order date until payment is due — 0 means same day, usually 30. Applies to new orders only; booked orders keep their due date.",
    invalidTerms: "Payment terms must be a whole number of days, 0 to 365.",
    termsReasonRequired: "A reason is required when changing the payment terms (for the audit log).",
    termsLine: "Terms {days} days",
  },
};

type Filter = "ALL" | B2bApprovalStatus;

const FILTERS: { key: Filter; labelKey: keyof B2bStrings }[] = [
  { key: "ALL", labelKey: "filterAll" },
  { key: "PENDING", labelKey: "filterPending" },
  { key: "APPROVED", labelKey: "filterApproved" },
  { key: "SUSPENDED", labelKey: "filterSuspended" },
  { key: "REJECTED", labelKey: "filterRejected" },
];

const STATUS_LABEL: Record<B2bApprovalStatus, keyof B2bStrings> = {
  PENDING: "statusPending",
  APPROVED: "statusApproved",
  REJECTED: "statusRejected",
  SUSPENDED: "statusSuspended",
};

const selectCls =
  "h-11 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text-main outline-none focus:border-brand-ink";

interface ApiResponse {
  data?: { customer?: { businessName: string; approvalStatus: B2bApprovalStatus } };
  error?: { code?: string; message?: string; details?: unknown };
}

async function callCustomersApi(method: "POST" | "PATCH", body: Record<string, unknown>): Promise<ApiResponse> {
  const res = await fetch("/api/v1/admin/b2b/customers", {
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
  // Server detail strings are English; only append when the localized
  // base does not already carry the specifics (duplicate phone etc.
  // surface verbatim through apiErrorText rule 3).
  return details.length > 0 && base === fallback ? `${base} ${details.join(" ")}` : base;
}

interface CustomerForm {
  businessName: string;
  contactName: string;
  phone: string;
  tradeLicenseNo: string;
  creditLimitTaka: string;
  paymentTermsDays: string;
  status: B2bApprovalStatus;
  reason: string;
}

const EMPTY_FORM: CustomerForm = {
  businessName: "",
  contactName: "",
  phone: "",
  tradeLicenseNo: "",
  creditLimitTaka: "",
  paymentTermsDays: "30",
  status: "PENDING",
  reason: "",
};

/** Terms form input -> integer days 0..365, or null when invalid. */
function parseTermsDays(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return days <= 365 ? days : null;
}

export function B2bCustomersCard({
  customers,
  canManage,
}: {
  customers: B2bCustomerRow[];
  canManage: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, B2B_STRINGS);
  const ts = pick(locale, TERMS_STRINGS);
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("ALL");
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState<CustomerForm>(EMPTY_FORM);
  const [editing, setEditing] = useState<B2bCustomerRow | null>(null);
  const [editForm, setEditForm] = useState<CustomerForm>(EMPTY_FORM);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const todayIso = new Date().toISOString().slice(0, 10);
  const visible = customers.filter((c) => filter === "ALL" || c.approvalStatus === filter);
  const countFor = (f: Filter) =>
    f === "ALL" ? customers.length : customers.filter((c) => c.approvalStatus === f).length;

  function fail(text: string) {
    setError(text);
    setMessage(null);
  }
  function succeed(text: string) {
    setMessage(text);
    setError(null);
    router.refresh();
  }

  async function submitCreate() {
    if (createForm.businessName.trim() === "") return fail(s.businessRequired);
    if (createForm.phone.trim() === "") return fail(s.phoneRequired);
    if (!normalizeBdPhone(createForm.phone)) return fail(s.invalidPhone);
    const creditLimitPoisha =
      createForm.creditLimitTaka.trim() === "" ? 0 : takaToPoisha(createForm.creditLimitTaka);
    if (creditLimitPoisha === null) return fail(s.invalidCreditLimit);
    const paymentTermsDays = parseTermsDays(createForm.paymentTermsDays);
    if (paymentTermsDays === null) return fail(ts.invalidTerms);
    setBusy("create");
    setError(null);
    try {
      const result = await callCustomersApi("POST", {
        businessName: createForm.businessName.trim(),
        contactName: createForm.contactName.trim(),
        phone: createForm.phone.trim(),
        tradeLicenseNo: createForm.tradeLicenseNo.trim() || undefined,
        creditLimitPoisha,
        paymentTermsDays,
        status: createForm.status,
      });
      if (result.error) return fail(errorText(result, locale, s.custSaveFailed));
      setCreateForm(EMPTY_FORM);
      setShowCreate(false);
      setFilter(createForm.status === "APPROVED" ? "APPROVED" : "PENDING");
      succeed(interpolate(s.createdMsg, { name: result.data?.customer?.businessName ?? createForm.businessName }));
    } catch {
      fail(s.serverUnreachable);
    } finally {
      setBusy(null);
    }
  }

  function startEdit(c: B2bCustomerRow) {
    setEditing(c);
    setShowCreate(false);
    setEditForm({
      businessName: c.businessName,
      contactName: c.contactName,
      phone: "",
      tradeLicenseNo: c.tradeLicenseNo ?? "",
      creditLimitTaka: poishaToTakaInput(c.creditLimitPoisha),
      paymentTermsDays: String(c.paymentTermsDays ?? 30),
      status: c.approvalStatus,
      reason: "",
    });
    setError(null);
    setMessage(null);
  }

  async function submitEdit() {
    if (!editing) return;
    if (editForm.businessName.trim() === "") return fail(s.businessRequired);
    const creditLimitPoisha = takaToPoisha(editForm.creditLimitTaka);
    if (creditLimitPoisha === null) return fail(s.invalidCreditLimit);
    const paymentTermsDays = parseTermsDays(editForm.paymentTermsDays);
    if (paymentTermsDays === null) return fail(ts.invalidTerms);
    if (editForm.phone.trim() !== "" && !normalizeBdPhone(editForm.phone)) return fail(s.invalidPhone);
    if (creditLimitPoisha !== editing.creditLimitPoisha && editForm.reason.trim() === "") {
      return fail(s.reasonRequiredMsg);
    }
    if (paymentTermsDays !== (editing.paymentTermsDays ?? 30) && editForm.reason.trim() === "") {
      return fail(ts.termsReasonRequired);
    }
    setBusy(`edit:${editing.id}`);
    setError(null);
    try {
      const result = await callCustomersApi("PATCH", {
        customerId: editing.id,
        businessName: editForm.businessName.trim(),
        contactName: editForm.contactName.trim(),
        ...(editForm.phone.trim() !== "" ? { phone: editForm.phone.trim() } : {}),
        tradeLicenseNo: editForm.tradeLicenseNo.trim() === "" ? null : editForm.tradeLicenseNo.trim(),
        creditLimitPoisha,
        paymentTermsDays,
        to: editForm.status,
        ...(editForm.reason.trim() !== "" ? { reason: editForm.reason.trim() } : {}),
      });
      if (result.error) return fail(errorText(result, locale, s.custSaveFailed));
      const name = result.data?.customer?.businessName ?? editing.businessName;
      setEditing(null);
      succeed(interpolate(s.updatedMsg, { name }));
    } catch {
      fail(s.serverUnreachable);
    } finally {
      setBusy(null);
    }
  }

  async function changeStatus(c: B2bCustomerRow, to: B2bApprovalStatus) {
    if (to === "REJECTED" && !window.confirm(interpolate(s.confirmReject, { name: c.businessName }))) return;
    if (to === "SUSPENDED" && !window.confirm(interpolate(s.confirmSuspend, { name: c.businessName }))) return;
    setBusy(`status:${c.id}`);
    setError(null);
    try {
      const result = await callCustomersApi("PATCH", { customerId: c.id, to });
      if (result.error) return fail(errorText(result, locale, s.custSaveFailed));
      succeed(
        interpolate(s.statusChangedMsg, {
          name: c.businessName,
          status: s[STATUS_LABEL[to]],
        }),
      );
    } catch {
      fail(s.serverUnreachable);
    } finally {
      setBusy(null);
    }
  }

  function statusBadge(c: B2bCustomerRow) {
    return (
      <Badge
        tone={
          c.approvalStatus === "APPROVED"
            ? "success"
            : c.approvalStatus === "PENDING"
              ? "warning"
              : "danger"
        }
      >
        {s[STATUS_LABEL[c.approvalStatus]]}
      </Badge>
    );
  }

  function creditBadge(c: B2bCustomerRow) {
    const overdue = Boolean(c.oldestDueDate && c.oldestDueDate < todayIso && c.outstandingPoisha > 0);
    if (overdue) return <Badge tone="danger">{s.overdueBadge}</Badge>;
    if (c.approvalStatus === "APPROVED") return <Badge tone="success">{s.creditOn}</Badge>;
    return <Badge tone="warning">{s.notApproved}</Badge>;
  }

  function actionButtons(c: B2bCustomerRow) {
    if (!canManage) return <span className="text-text-muted">—</span>;
    const rowBusy = busy === `status:${c.id}` || busy === `edit:${c.id}`;
    const btn = (
      label: string,
      onClick: () => void,
      variant: "primary" | "secondary" | "outline" | "destructive" = "secondary",
    ) => (
      <Button key={label} type="button" size="sm" variant={variant} disabled={busy !== null} loading={rowBusy} onClick={onClick}>
        {label}
      </Button>
    );
    return (
      <span className="flex flex-wrap gap-2">
        {c.approvalStatus === "PENDING" ? (
          <>
            {btn(s.approveBtn, () => void changeStatus(c, "APPROVED"), "primary")}
            {btn(s.rejectBtn, () => void changeStatus(c, "REJECTED"), "outline")}
          </>
        ) : null}
        {c.approvalStatus === "APPROVED"
          ? btn(s.suspendBtn, () => void changeStatus(c, "SUSPENDED"), "outline")
          : null}
        {c.approvalStatus === "SUSPENDED" ? (
          <>
            {btn(s.reactivateBtn, () => void changeStatus(c, "APPROVED"), "primary")}
            {btn(s.rejectBtn, () => void changeStatus(c, "REJECTED"), "outline")}
          </>
        ) : null}
        {c.approvalStatus === "REJECTED"
          ? btn(s.reapplyBtn, () => void changeStatus(c, "PENDING"))
          : null}
        {btn(s.editBtn, () => startEdit(c), "outline")}
      </span>
    );
  }

  const formFields = (
    form: CustomerForm,
    setForm: (f: CustomerForm) => void,
    mode: "create" | "edit",
  ) => (
    <div className="grid gap-4 sm:grid-cols-2">
      <Input
        id={`b2b-${mode}-business`}
        label={s.fieldBusiness}
        required
        value={form.businessName}
        onChange={(e) => setForm({ ...form, businessName: e.target.value })}
      />
      <Input
        id={`b2b-${mode}-contact`}
        label={s.fieldContact}
        value={form.contactName}
        onChange={(e) => setForm({ ...form, contactName: e.target.value })}
      />
      <Input
        id={`b2b-${mode}-phone`}
        label={s.fieldPhone}
        required={mode === "create"}
        inputMode="tel"
        placeholder={mode === "edit" && editing ? editing.phoneMasked : "01XXXXXXXXX"}
        helper={mode === "create" ? s.fieldPhoneHelper : s.fieldPhoneEditHelper}
        value={form.phone}
        onChange={(e) => setForm({ ...form, phone: e.target.value })}
      />
      <Input
        id={`b2b-${mode}-license`}
        label={s.fieldTradeLicense}
        value={form.tradeLicenseNo}
        onChange={(e) => setForm({ ...form, tradeLicenseNo: e.target.value })}
      />
      <Input
        id={`b2b-${mode}-limit`}
        label={s.fieldCreditLimitTaka}
        inputMode="decimal"
        placeholder="50000"
        helper={s.fieldCreditLimitHelper}
        value={form.creditLimitTaka}
        onChange={(e) => setForm({ ...form, creditLimitTaka: e.target.value })}
      />
      <Input
        id={`b2b-${mode}-terms`}
        label={ts.fieldTerms}
        inputMode="numeric"
        placeholder="30"
        helper={ts.fieldTermsHelper}
        value={form.paymentTermsDays}
        onChange={(e) => setForm({ ...form, paymentTermsDays: e.target.value })}
      />
      <label htmlFor={`b2b-${mode}-status`} className="block">
        <span className="mb-1.5 block text-sm font-medium text-text-main">{s.fieldStatus}</span>
        <select
          id={`b2b-${mode}-status`}
          className={selectCls}
          value={form.status}
          onChange={(e) => setForm({ ...form, status: e.target.value as B2bApprovalStatus })}
        >
          {mode === "create" ? (
            <>
              <option value="PENDING">{s.createStatusPending}</option>
              <option value="APPROVED">{s.createStatusApproved}</option>
            </>
          ) : editing ? (
            (["PENDING", "APPROVED", "REJECTED", "SUSPENDED"] as B2bApprovalStatus[])
              .filter((st) => st === editing.approvalStatus || approvalTransition(editing.approvalStatus, st))
              .map((st) => (
                <option key={st} value={st}>
                  {s[STATUS_LABEL[st]]}
                </option>
              ))
          ) : null}
        </select>
      </label>
      {mode === "edit" ? (
        <div className="sm:col-span-2">
          <Input
            id="b2b-edit-reason"
            label={s.fieldReason}
            helper={s.fieldReasonHelper}
            placeholder={s.fieldReasonPlaceholder}
            value={form.reason}
            onChange={(e) => setForm({ ...form, reason: e.target.value })}
          />
        </div>
      ) : null}
    </div>
  );

  const rows = visible.map((c) => ({
    business: (
      <span>
        <span className="font-medium">{c.businessName}</span>
        <span className="block text-xs text-text-muted">
          {interpolate(s.appliedOn, { date: c.createdAt.slice(0, 10) })}
          {c.tradeLicenseNo ? ` · ${interpolate(s.tradeLicenseLabel, { no: c.tradeLicenseNo })}` : ""}
        </span>
        {c.approvalStatus === "PENDING" ? (
          <span className="block text-xs text-text-muted">
            {c.tradeLicenseNo
              ? interpolate(s.queueNoteLicense, { no: c.tradeLicenseNo })
              : s.queueNotePlain}
          </span>
        ) : null}
      </span>
    ),
    contact: (
      <span>
        {c.contactName || "—"}
        <span className="tnum block text-xs text-text-muted">{c.phoneMasked}</span>
      </span>
    ),
    approval: statusBadge(c),
    limit: (
      <span>
        <span className="tnum font-mono">{formatPoisha(c.creditLimitPoisha)}</span>
        <span className="block text-xs text-text-muted">
          {interpolate(ts.termsLine, { days: c.paymentTermsDays ?? 30 })}
        </span>
      </span>
    ),
    outstanding: (
      <span>
        <span className="tnum font-mono">{formatPoisha(c.outstandingPoisha)}</span>
        {c.oldestDueDate ? (
          <span className="block text-xs text-text-muted">
            {interpolate(s.oldestDue, { date: c.oldestDueDate })}
          </span>
        ) : null}
      </span>
    ),
    available: (
      <span className="tnum font-mono">
        {formatPoisha(Math.max(0, c.creditLimitPoisha - c.outstandingPoisha))}
      </span>
    ),
    creditState: creditBadge(c),
    action: actionButtons(c),
  }));

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold">{s.customersTitle}</h2>
          <p className="mt-1 max-w-2xl text-sm text-text-muted">{s.custCardDesc}</p>
        </div>
        {canManage ? (
          <Button
            type="button"
            disabled={busy !== null}
            onClick={() => {
              setShowCreate((v) => !v);
              setEditing(null);
              setError(null);
              setMessage(null);
            }}
          >
            {s.newCustomerBtn}
          </Button>
        ) : null}
      </div>

      {!canManage ? (
        <p role="note" className="rounded-xl bg-warning-soft px-3 py-2 text-xs text-text-main">
          {s.viewOnlyNote}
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
          <h3 className="font-display text-base font-semibold">{s.createTitle}</h3>
          {formFields(createForm, setCreateForm, "create")}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy !== null} loading={busy === "create"} onClick={() => void submitCreate()}>
              {s.createBtn}
            </Button>
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setShowCreate(false)}>
              {s.cancelBtn}
            </Button>
          </div>
        </div>
      ) : null}

      {canManage && editing ? (
        <div className="space-y-4 rounded-2xl border border-border bg-surface p-4">
          <h3 className="font-display text-base font-semibold">
            {interpolate(s.editTitle, { name: editing.businessName })}
          </h3>
          {formFields(editForm, setEditForm, "edit")}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy !== null} loading={busy === `edit:${editing.id}`} onClick={() => void submitEdit()}>
              {s.saveCustomerBtn}
            </Button>
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setEditing(null)}>
              {s.cancelBtn}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2" role="group" aria-label={s.colApproval}>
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

      {customers.length === 0 ? (
        <EmptyState title={s.customersEmptyTitle} description={s.customersEmptyDesc} />
      ) : visible.length === 0 ? (
        <p className="text-sm text-text-muted">
          {filter === "PENDING" ? s.noQueue : s.noCustomersInFilter}
        </p>
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {visible.map((c, i) => (
              <div key={c.id} className="space-y-2 rounded-2xl border border-border bg-card p-4 shadow-xs">
                <div className="flex items-center justify-between gap-2">
                  {rows[i].business}
                  {rows[i].creditState}
                </div>
                <p className="text-sm text-text-muted">{rows[i].contact}</p>
                <p>{rows[i].approval}</p>
                <div className="grid grid-cols-3 gap-2 border-t border-border pt-2 text-sm">
                  <span>
                    <span className="block text-xs text-text-muted">{s.colLimit}</span>
                    {rows[i].limit}
                  </span>
                  <span>
                    <span className="block text-xs text-text-muted">{s.colOutstanding}</span>
                    {rows[i].outstanding}
                  </span>
                  <span>
                    <span className="block text-xs text-text-muted">{s.colAvailable}</span>
                    {rows[i].available}
                  </span>
                </div>
                <div>{rows[i].action}</div>
              </div>
            ))}
          </div>
          <div className="hidden md:block">
            <DataTable
              caption={s.customersCaption}
              columns={[
                { key: "business", header: s.colBusiness },
                { key: "contact", header: s.colContact },
                { key: "approval", header: s.colApproval },
                { key: "limit", header: s.colLimit },
                { key: "outstanding", header: s.colOutstanding },
                { key: "available", header: s.colAvailable },
                { key: "creditState", header: s.colCreditState },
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
