"use client";

/**
 * Vendor management controls (Phase 2): create form, application
 * review queue, per-vendor status/profile/commission actions,
 * product review queue, and per-line commission override. All
 * mutations go through the guarded admin API (vendors.manage);
 * the page only renders these when the viewer can manage.
 * Touch targets are min-h-11 (44px); colours use theme tokens so
 * dark mode follows the shell.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatBdt } from "@/checkout/pricing";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { VENDORS_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

const inputCls =
  "mt-0.5 block min-h-11 w-full rounded-xl border border-border bg-card px-3 py-2 text-sm text-text-main shadow-xs";
const labelCls = "block text-xs font-medium text-text-muted";
const btnPrimary =
  "inline-flex min-h-11 items-center rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-brand-700 disabled:opacity-60";
const btnNeutral =
  "inline-flex min-h-11 items-center rounded-xl bg-surface-2 px-4 py-2 text-sm font-semibold text-text-main shadow-xs ring-1 ring-border disabled:opacity-60";
const btnDanger =
  "inline-flex min-h-11 items-center rounded-xl bg-danger px-4 py-2 text-sm font-semibold text-white shadow-xs disabled:opacity-60 dark:bg-rose-600";
const btnSuccess =
  "inline-flex min-h-11 items-center rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-xs disabled:opacity-60";

function useStrings() {
  const { locale } = useLocale();
  return { locale, s: pick(locale, VENDORS_STRINGS) };
}

async function callApi(
  url: string,
  method: string,
  payload: unknown,
): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, body };
}

function Feedback({ error, done }: { error: string | null; done: string | null }) {
  return (
    <>
      {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
      {done ? <p role="status" className="mt-2 text-sm text-brand-700 dark:text-brand-300">{done}</p> : null}
    </>
  );
}

/* ---------------- Create vendor ---------------- */

export function CreateVendorForm({ defaultCommissionBps }: { defaultCommissionBps: number }) {
  const { locale, s } = useStrings();
  const router = useRouter();
  const [form, setForm] = useState({
    shopName: "", ownerName: "", phone: "", email: "",
    commissionPct: String(defaultCommissionBps / 100), status: "PENDING",
    descriptionBn: "", descriptionEn: "", addressLine: "",
    district: "", division: "", payoutMethod: "", payoutAccountNote: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit() {
    setBusy(true); setError(null); setDone(null);
    try {
      const pct = Number(form.commissionPct);
      const { ok, body } = await callApi("/api/v1/admin/vendors", "POST", {
        shopName: form.shopName.trim(),
        ownerName: form.ownerName.trim(),
        phone: form.phone.trim(),
        email: form.email.trim() || null,
        commissionBps: Number.isFinite(pct) ? Math.round(pct * 100) : undefined,
        status: form.status,
        descriptionBn: form.descriptionBn.trim() || null,
        descriptionEn: form.descriptionEn.trim() || null,
        addressLine: form.addressLine.trim() || null,
        district: form.district.trim() || null,
        division: form.division.trim() || null,
        payoutMethod: form.payoutMethod || null,
        payoutAccountNote: form.payoutAccountNote.trim() || null,
      });
      if (!ok) {
        setError(apiErrorText(body.error as never, locale, s.createFailed));
        return;
      }
      setDone(s.createdMsg);
      setForm((f) => ({ ...f, shopName: "", ownerName: "", phone: "", email: "" }));
      router.refresh();
    } catch {
      setError(s.saveFailedConn);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-border/60 bg-card p-5 shadow-xs">
      <h2 className="text-lg font-semibold text-text-main">{s.createTitle}</h2>
      <p className="mt-1 text-xs leading-5 text-text-muted">{s.createDesc}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className={labelCls}>{s.fShop}<input className={inputCls} value={form.shopName} onChange={set("shopName")} /></label>
        <label className={labelCls}>{s.fOwner}<input className={inputCls} value={form.ownerName} onChange={set("ownerName")} /></label>
        <label className={labelCls}>{s.fPhone}<input className={inputCls} inputMode="tel" value={form.phone} onChange={set("phone")} /></label>
        <label className={labelCls}>{s.fEmail}<input className={inputCls} type="email" value={form.email} onChange={set("email")} /></label>
        <label className={labelCls}>{s.fCommissionPct}<input className={inputCls} inputMode="decimal" value={form.commissionPct} onChange={set("commissionPct")} /></label>
        <label className={labelCls}>{s.fStatus}
          <select className={inputCls} value={form.status} onChange={set("status")}>
            <option value="PENDING">{s.statusPending}</option>
            <option value="ACTIVE">{s.statusActive}</option>
          </select>
        </label>
        <label className={labelCls}>{s.fAddress}<input className={inputCls} value={form.addressLine} onChange={set("addressLine")} /></label>
        <label className={labelCls}>{s.fDistrict}<input className={inputCls} value={form.district} onChange={set("district")} /></label>
        <label className={labelCls}>{s.fDivision}<input className={inputCls} value={form.division} onChange={set("division")} /></label>
        <label className={labelCls}>{s.fDescBn}<input className={inputCls} value={form.descriptionBn} onChange={set("descriptionBn")} /></label>
        <label className={labelCls}>{s.fDescEn}<input className={inputCls} value={form.descriptionEn} onChange={set("descriptionEn")} /></label>
        <label className={labelCls}>{s.fPayoutMethod}
          <select className={inputCls} value={form.payoutMethod} onChange={set("payoutMethod")}>
            <option value="">{s.payoutNone}</option>
            <option value="BKASH">bKash</option>
            <option value="NAGAD">Nagad</option>
            <option value="BANK">Bank</option>
          </select>
        </label>
        <label className={labelCls}>{s.fPayoutNote}<input className={inputCls} value={form.payoutAccountNote} onChange={set("payoutAccountNote")} /></label>
      </div>
      <button type="button" className={`${btnPrimary} mt-4`} disabled={busy} onClick={() => void submit()}>
        {busy ? s.creating : s.createBtn}
      </button>
      <Feedback error={error} done={done} />
    </section>
  );
}

/* ---------------- Applications queue ---------------- */

export interface ApplicationRow {
  id: string; shopName: string; ownerName: string; phone: string;
  email: string | null; district: string | null; division: string | null;
  note: string | null; status: string; rejectionReason: string | null;
  createdAt: string;
}

export function ApplicationsQueue({ applications }: { applications: ApplicationRow[] }) {
  const { locale, s } = useStrings();
  const router = useRouter();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [commissions, setCommissions] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [record, setRecord] = useState({ shopName: "", ownerName: "", phone: "", email: "", note: "" });
  const statusLabel: Record<string, string> = {
    PENDING: s.appPending, APPROVED: s.appApproved, REJECTED: s.appRejected,
  };

  async function decide(app: ApplicationRow, action: "APPROVE" | "REJECT") {
    setBusyId(app.id); setError(null); setDone(null);
    try {
      const pct = Number(commissions[app.id]);
      const { ok, body } = await callApi("/api/v1/admin/vendors/applications", "PATCH", {
        applicationId: app.id,
        action,
        reason: reasons[app.id]?.trim() || undefined,
        commissionBps:
          action === "APPROVE" && commissions[app.id]?.trim() && Number.isFinite(pct)
            ? Math.round(pct * 100) : undefined,
      });
      if (!ok) setError(apiErrorText(body.error as never, locale, s.decisionFailed));
      else { setDone(s.decisionDone); router.refresh(); }
    } catch {
      setError(s.decisionFailedConn);
    } finally {
      setBusyId(null);
    }
  }

  async function recordApplication() {
    setBusyId("record"); setError(null); setDone(null);
    try {
      const { ok, body } = await callApi("/api/v1/admin/vendors/applications", "POST", {
        shopName: record.shopName.trim(), ownerName: record.ownerName.trim(),
        phone: record.phone.trim(), email: record.email.trim() || null,
        note: record.note.trim() || null,
      });
      if (!ok) setError(apiErrorText(body.error as never, locale, s.createFailed));
      else {
        setDone(s.decisionDone);
        setRecord({ shopName: "", ownerName: "", phone: "", email: "", note: "" });
        router.refresh();
      }
    } catch {
      setError(s.saveFailedConn);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="rounded-2xl border border-border/60 bg-card p-5 shadow-xs">
      <h2 className="text-lg font-semibold text-text-main">{s.applicationsTitle}</h2>
      <p className="mt-1 text-xs leading-5 text-text-muted">{s.applicationsDesc}</p>
      <Feedback error={error} done={done} />
      {applications.length === 0 ? (
        <p className="mt-3 text-sm text-text-muted">{s.noApplications}</p>
      ) : (
        <ul className="mt-3 divide-y divide-border/60">
          {applications.map((a) => (
            <li key={a.id} className="py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-semibold text-text-main">
                  {a.shopName} · {a.ownerName}
                </p>
                <span className="text-xs font-medium text-text-muted">
                  {statusLabel[a.status] ?? a.status}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-text-muted">
                {a.phone}
                {a.email ? ` · ${a.email}` : ""}
                {a.district ? ` · ${a.district}` : ""}
                {a.division ? `, ${a.division}` : ""}
              </p>
              {a.note ? (
                <p className="mt-0.5 text-xs text-text-muted">{interpolate(s.appNote, { note: a.note })}</p>
              ) : null}
              {a.rejectionReason ? (
                <p className="mt-0.5 text-xs text-danger">{interpolate(s.appRejection, { reason: a.rejectionReason })}</p>
              ) : null}
              {a.status === "PENDING" ? (
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <label className={`${labelCls} min-w-52 flex-1`}>{s.appReason}
                    <input className={inputCls} value={reasons[a.id] ?? ""}
                      onChange={(e) => setReasons((r) => ({ ...r, [a.id]: e.target.value }))} />
                  </label>
                  <label className={`${labelCls} w-36`}>{s.appCommission}
                    <input className={inputCls} inputMode="decimal" value={commissions[a.id] ?? ""}
                      onChange={(e) => setCommissions((c) => ({ ...c, [a.id]: e.target.value }))} />
                  </label>
                  <button type="button" className={btnSuccess} disabled={busyId === a.id}
                    onClick={() => void decide(a, "APPROVE")}>{s.appApprove}</button>
                  <button type="button" className={btnDanger} disabled={busyId === a.id}
                    onClick={() => void decide(a, "REJECT")}>{s.appReject}</button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <details className="mt-4">
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-text-main">
          {s.recordApplication}
        </summary>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className={labelCls}>{s.fShop}<input className={inputCls} value={record.shopName}
            onChange={(e) => setRecord((r) => ({ ...r, shopName: e.target.value }))} /></label>
          <label className={labelCls}>{s.fOwner}<input className={inputCls} value={record.ownerName}
            onChange={(e) => setRecord((r) => ({ ...r, ownerName: e.target.value }))} /></label>
          <label className={labelCls}>{s.fPhone}<input className={inputCls} inputMode="tel" value={record.phone}
            onChange={(e) => setRecord((r) => ({ ...r, phone: e.target.value }))} /></label>
          <label className={labelCls}>{s.fEmail}<input className={inputCls} type="email" value={record.email}
            onChange={(e) => setRecord((r) => ({ ...r, email: e.target.value }))} /></label>
          <label className={labelCls}>{s.noteOptional}<input className={inputCls} value={record.note}
            onChange={(e) => setRecord((r) => ({ ...r, note: e.target.value }))} /></label>
        </div>
        <button type="button" className={`${btnNeutral} mt-3`} disabled={busyId === "record"}
          onClick={() => void recordApplication()}>{s.recordBtn}</button>
      </details>
    </section>
  );
}

/* ---------------- Per-vendor actions ---------------- */

export interface VendorActionRow {
  id: string; shopName: string; ownerName: string; status: string;
  commissionBps: number; email: string | null;
  descriptionBn: string | null; descriptionEn: string | null;
  addressLine: string | null; district: string | null; division: string | null;
  payoutMethod: string | null; payoutAccountNote: string | null;
}

export function VendorActions({ vendor }: { vendor: VendorActionRow }) {
  const { locale, s } = useStrings();
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [commissionPct, setCommissionPct] = useState(String(vendor.commissionBps / 100));
  const [profile, setProfile] = useState({
    shopName: vendor.shopName, ownerName: vendor.ownerName,
    email: vendor.email ?? "", descriptionBn: vendor.descriptionBn ?? "",
    descriptionEn: vendor.descriptionEn ?? "", addressLine: vendor.addressLine ?? "",
    district: vendor.district ?? "", division: vendor.division ?? "",
    payoutMethod: vendor.payoutMethod ?? "", payoutAccountNote: vendor.payoutAccountNote ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function patch(payload: Record<string, unknown>) {
    setBusy(true); setError(null); setDone(null);
    try {
      const { ok, body } = await callApi(`/api/v1/admin/vendors/${vendor.id}`, "PATCH", payload);
      if (!ok) setError(apiErrorText(body.error as never, locale, s.decisionFailed));
      else { setDone(s.decisionDone); router.refresh(); }
    } catch {
      setError(s.decisionFailedConn);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-xs">
      <p className="text-sm font-semibold text-text-main">
        {vendor.shopName} <span className="font-normal text-text-muted">· {vendor.status}</span>
      </p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className={`${labelCls} min-w-52 flex-1`}>{s.actReason}
          <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {vendor.status !== "ACTIVE" && vendor.status !== "REJECTED" ? (
          <button type="button" className={btnSuccess} disabled={busy}
            onClick={() => void patch({ status: "ACTIVE", reason: reason.trim() || undefined })}>
            {s.actActivate}
          </button>
        ) : null}
        {vendor.status === "ACTIVE" || vendor.status === "PENDING" ? (
          <button type="button" className={btnNeutral} disabled={busy}
            onClick={() => void patch({ status: "SUSPENDED", reason: reason.trim() || undefined })}>
            {s.actSuspend}
          </button>
        ) : null}
        {vendor.status !== "REJECTED" ? (
          <button type="button" className={btnDanger} disabled={busy}
            onClick={() => void patch({ status: "REJECTED", reason: reason.trim() || undefined })}>
            {s.actRejectVendor}
          </button>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-text-muted">{s.actSuspendNote}</p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className={`${labelCls} w-44`}>{s.commissionOverride}
          <input className={inputCls} inputMode="decimal" value={commissionPct}
            onChange={(e) => setCommissionPct(e.target.value)} />
        </label>
        <button type="button" className={btnPrimary} disabled={busy}
          onClick={() => {
            const pct = Number(commissionPct);
            if (Number.isFinite(pct)) {
              void patch({ commissionBps: Math.round(pct * 100), reason: reason.trim() || undefined });
            }
          }}>
          {s.applyBtn}
        </button>
      </div>
      <details className="mt-2">
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-text-main">
          {s.editProfile}
        </summary>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {([
            ["shopName", s.fShop], ["ownerName", s.fOwner], ["email", s.fEmail],
            ["addressLine", s.fAddress], ["district", s.fDistrict], ["division", s.fDivision],
            ["descriptionBn", s.fDescBn], ["descriptionEn", s.fDescEn],
            ["payoutAccountNote", s.fPayoutNote],
          ] as const).map(([key, label]) => (
            <label key={key} className={labelCls}>{label}
              <input className={inputCls} value={profile[key]}
                onChange={(e) => setProfile((p) => ({ ...p, [key]: e.target.value }))} />
            </label>
          ))}
          <label className={labelCls}>{s.fPayoutMethod}
            <select className={inputCls} value={profile.payoutMethod}
              onChange={(e) => setProfile((p) => ({ ...p, payoutMethod: e.target.value }))}>
              <option value="">{s.payoutNone}</option>
              <option value="BKASH">bKash</option>
              <option value="NAGAD">Nagad</option>
              <option value="BANK">Bank</option>
            </select>
          </label>
        </div>
        <button type="button" className={`${btnPrimary} mt-3`} disabled={busy}
          onClick={() => void patch({
            profile: {
              shopName: profile.shopName.trim(), ownerName: profile.ownerName.trim(),
              email: profile.email.trim() || null,
              descriptionBn: profile.descriptionBn.trim() || null,
              descriptionEn: profile.descriptionEn.trim() || null,
              addressLine: profile.addressLine.trim() || null,
              district: profile.district.trim() || null,
              division: profile.division.trim() || null,
              payoutMethod: profile.payoutMethod || null,
              payoutAccountNote: profile.payoutAccountNote.trim() || null,
            },
          })}>
          {s.saveProfile}
        </button>
      </details>
      <Feedback error={error} done={done} />
    </div>
  );
}

/* ---------------- Product review queue ---------------- */

export interface ProductReviewRow {
  id: string; vendorId: string; shopName: string; productName: string;
  sku: string; pricePoisha: number; stock: number; approval: string;
  rejectionReason: string | null; productId: string | null;
  publishReady: boolean; publishIssues: string[]; publishWarnings: string[];
}

export function ProductReviewQueue({ products }: { products: ProductReviewRow[] }) {
  const { locale, s } = useStrings();
  const router = useRouter();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const approvalLabel: Record<string, string> = {
    PENDING_REVIEW: s.approvalPending, APPROVED: s.approvalApproved,
    REJECTED: s.approvalRejected, CHANGES_REQUESTED: s.approvalChanges,
  };

  async function decide(p: ProductReviewRow, to: string) {
    setBusyId(p.id); setError(null); setDone(null);
    try {
      const { ok, body } = await callApi("/api/v1/admin/vendors/products", "POST", {
        vendorProductId: p.id, to, reason: reasons[p.id]?.trim() || undefined,
      });
      if (!ok) {
        setError(apiErrorText(body.error as never, locale, s.decisionFailed));
      } else {
        const publish = (body.data as { publish?: { published?: boolean; blocker?: string | null } } | undefined)?.publish;
        setDone(
          publish && to === "APPROVED" && !publish.published && publish.blocker
            ? publish.blocker
            : s.decisionDone,
        );
        router.refresh();
      }
    } catch {
      setError(s.decisionFailedConn);
    } finally {
      setBusyId(null);
    }
  }

  if (products.length === 0) return <p className="text-sm text-text-muted">{s.noProducts}</p>;
  return (
    <div>
      <Feedback error={error} done={done} />
      <ul className="divide-y divide-border/60">
        {products.map((p) => (
          <li key={p.id} className="py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-text-main">
                {p.productName} <span className="font-normal text-text-muted">· {p.shopName}</span>
              </p>
              <span className="text-xs font-medium text-text-muted">
                {approvalLabel[p.approval] ?? p.approval}
                {p.approval === "APPROVED"
                  ? ` · ${p.productId ? s.publishedBadge : s.publishReadyBadge}`
                  : !p.publishReady ? ` · ${s.notReadyBadge}` : ""}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-text-muted">
              {p.sku} · {formatBdt(p.pricePoisha)} · {s.stockCol}: {p.stock}
            </p>
            {p.publishIssues.length > 0 ? (
              <p className="mt-0.5 text-xs text-danger">{p.publishIssues.join("; ")}</p>
            ) : null}
            {p.publishWarnings.length > 0 ? (
              <p className="mt-0.5 text-xs text-text-muted">
                {interpolate(s.warningsLabel, { list: p.publishWarnings.join(", ") })}
              </p>
            ) : null}
            {p.rejectionReason ? (
              <p className="mt-0.5 text-xs text-danger">{p.rejectionReason}</p>
            ) : null}
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className={`${labelCls} min-w-52 flex-1`}>{s.reviewReason}
                <input className={inputCls} value={reasons[p.id] ?? ""}
                  onChange={(e) => setReasons((r) => ({ ...r, [p.id]: e.target.value }))} />
              </label>
              {p.approval === "PENDING_REVIEW" ? (
                <>
                  <button type="button" className={btnSuccess} disabled={busyId === p.id}
                    onClick={() => void decide(p, "APPROVED")}>{s.reviewApprove}</button>
                  <button type="button" className={btnNeutral} disabled={busyId === p.id}
                    onClick={() => void decide(p, "CHANGES_REQUESTED")}>{s.reviewChanges}</button>
                  <button type="button" className={btnDanger} disabled={busyId === p.id}
                    onClick={() => void decide(p, "REJECTED")}>{s.reviewReject}</button>
                </>
              ) : null}
              {p.approval === "APPROVED" ? (
                <button type="button" className={btnNeutral} disabled={busyId === p.id}
                  onClick={() => void decide(p, "CHANGES_REQUESTED")}>{s.reviewChanges}</button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------- Commission lines ---------------- */

export interface CommissionLineRow {
  id: string; orderId: string; basePoisha: number; commissionBps: number;
  commissionPoisha: number; vendorEarningPoisha: number;
  adjustmentPoisha: number; status: string;
}

export function CommissionLines({
  vendors,
}: {
  vendors: { id: string; shopName: string; lines: CommissionLineRow[] }[];
}) {
  const { locale, s } = useStrings();
  const router = useRouter();
  const [vendorId, setVendorId] = useState(vendors[0]?.id ?? "");
  const [pcts, setPcts] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const current = vendors.find((v) => v.id === vendorId);

  async function override(line: CommissionLineRow) {
    const pct = Number(pcts[line.id]);
    if (!Number.isFinite(pct)) return;
    setBusyId(line.id); setError(null); setDone(null);
    try {
      const { ok, body } = await callApi(
        `/api/v1/admin/vendors/${vendorId}/commission`, "POST",
        {
          lineId: line.id,
          newCommissionBps: Math.round(pct * 100),
          reason: reasons[line.id]?.trim() ?? "",
        },
      );
      if (!ok) setError(apiErrorText(body.error as never, locale, s.decisionFailed));
      else { setDone(s.decisionDone); router.refresh(); }
    } catch {
      setError(s.decisionFailedConn);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="rounded-2xl border border-border/60 bg-card p-5 shadow-xs">
      <h2 className="text-lg font-semibold text-text-main">{s.commissionLinesTitle}</h2>
      <p className="mt-1 text-xs leading-5 text-text-muted">{s.commissionLinesDesc}</p>
      <label className={`${labelCls} mt-3 max-w-sm`}>{s.selectVendor}
        <select className={inputCls} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
          {vendors.map((v) => (
            <option key={v.id} value={v.id}>{v.shopName}</option>
          ))}
        </select>
      </label>
      <Feedback error={error} done={done} />
      {!current || current.lines.length === 0 ? (
        <p className="mt-3 text-sm text-text-muted">{s.noLines}</p>
      ) : (
        <ul className="mt-3 divide-y divide-border/60">
          {current.lines.map((line) => (
            <li key={line.id} className="py-3">
              <p className="tnum text-sm text-text-main">
                {s.lineOrder} {line.orderId.slice(0, 8)}… · {s.lineBase} {formatBdt(line.basePoisha)} ·{" "}
                {s.lineCommission} {(line.commissionBps / 100).toFixed(1)}% ({formatBdt(line.commissionPoisha)}) ·{" "}
                {s.lineEarning} {formatBdt(line.vendorEarningPoisha + line.adjustmentPoisha)} ·{" "}
                {s.lineStatus}: {line.status}
              </p>
              {line.status !== "PAID" && line.status !== "VOID" ? (
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <label className={`${labelCls} w-40`}>{s.lineOverridePct}
                    <input className={inputCls} inputMode="decimal" value={pcts[line.id] ?? ""}
                      onChange={(e) => setPcts((p) => ({ ...p, [line.id]: e.target.value }))} />
                  </label>
                  <label className={`${labelCls} min-w-52 flex-1`}>{s.lineReason}
                    <input className={inputCls} value={reasons[line.id] ?? ""}
                      onChange={(e) => setReasons((r) => ({ ...r, [line.id]: e.target.value }))} />
                  </label>
                  <button type="button" className={btnPrimary} disabled={busyId === line.id}
                    onClick={() => void override(line)}>{s.applyBtn}</button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
