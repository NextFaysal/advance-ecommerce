"use client";

// Admin > Settings > SEO — Redirects manager (Wave C).
// Lists SeoRedirect rows (auto-created on slug renames + manual
// ones) via GET /api/v1/admin/seo-redirects, adds manual redirects
// via POST, deletes via DELETE /api/v1/admin/seo-redirects/[id].
// settings.view / settings.edit are enforced server-side; every
// mutation is audit-logged there. Follows the SeoForm card pattern.

import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { SETTINGS_STRINGS } from "../strings";
import { apiErrorText } from "@/admin/api-error";

interface RedirectDto {
  id: string;
  fromPath: string;
  toPath: string;
  permanent: boolean;
  statusCode: number;
  createdAt: string;
}

const PAGE_SIZE = 20;

export function RedirectsManager() {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_STRINGS);
  const isBn = locale === "bn";

  const [rows, setRows] = useState<RedirectDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [appliedQ, setAppliedQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");
  const [statusOk, setStatusOk] = useState(false);

  const [fromPath, setFromPath] = useState("");
  const [toPath, setToPath] = useState("");
  const [statusCode, setStatusCode] = useState<301 | 308>(301);
  const [adding, setAdding] = useState(false);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (appliedQ) params.set("q", appliedQ);
      const res = await fetch(`/api/v1/admin/seo-redirects?${params.toString()}`);
      if (!res.ok) {
        setStatusOk(false);
        setStatus(s.seoRedirectLoadFailed.replace("{status}", String(res.status)));
        setRows([]);
        setTotal(0);
        return;
      }
      const json = (await res.json()) as { data: { redirects: RedirectDto[]; total: number } };
      setRows(json.data.redirects);
      setTotal(json.data.total);
    } catch {
      setStatusOk(false);
      setStatus(s.networkNothingSaved);
      setRows([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
    // s.* strings are locale-stable per render; page/appliedQ drive reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, appliedQ]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAdd() {
    setStatus("");
    setAdding(true);
    try {
      const res = await fetch("/api/v1/admin/seo-redirects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromPath: fromPath.trim(), toPath: toPath.trim(), statusCode }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        setStatusOk(false);
        setStatus(apiErrorText(json?.error, locale, s.seoRedirectAddFailed.replace("{status}", String(res.status))));
        return;
      }
      setFromPath("");
      setToPath("");
      setStatusCode(301);
      setStatusOk(true);
      setStatus(s.seoRedirectAdded);
      if (page !== 1) setPage(1);
      else await load();
    } catch {
      setStatusOk(false);
      setStatus(s.networkNothingSaved);
    } finally {
      setAdding(false);
    }
  }

  async function handleDelete(row: RedirectDto) {
    const msg = s.seoRedirectDeleteConfirm.replace("{from}", row.fromPath).replace("{to}", row.toPath);
    if (!window.confirm(msg)) return;
    setStatus("");
    try {
      const res = await fetch(`/api/v1/admin/seo-redirects/${encodeURIComponent(row.id)}`, { method: "DELETE" });
      if (!res.ok) {
        setStatusOk(false);
        setStatus(s.seoRedirectDeleteFailed.replace("{status}", String(res.status)));
        return;
      }
      setStatusOk(true);
      setStatus(s.seoRedirectDeleted);
      await load();
    } catch {
      setStatusOk(false);
      setStatus(s.networkNothingSaved);
    }
  }

  function handleSearch() {
    setPage(1);
    setAppliedQ(q.trim());
  }

  const inputCls =
    "mt-1.5 w-full rounded-md border border-border bg-card px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30";
  const labelCls = "block text-sm font-medium text-text-main";
  const cellCls = "px-3 py-2.5 text-sm align-top";

  return (
    <section className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-card">
      <div className="bg-primary-strong h-1.5 w-full" aria-hidden="true" />
      <div className="p-5 sm:p-6">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="bg-brand-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-brand-ink shadow-md">
            <Icon name="arrow-right" size={20} />
          </span>
          <h2 className="font-display text-base font-semibold text-text-main">{s.seoRedirectsTitle}</h2>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-text-muted">{s.seoRedirectsDesc}</p>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className={labelCls}>
            {s.seoRedirectFromLabel}
            <input value={fromPath} onChange={(e) => setFromPath(e.target.value)} className={inputCls} placeholder={s.seoRedirectFromPh} />
          </label>
          <label className={labelCls}>
            {s.seoRedirectToLabel}
            <input value={toPath} onChange={(e) => setToPath(e.target.value)} className={inputCls} placeholder={s.seoRedirectToPh} />
          </label>
          <label className={labelCls}>
            {s.seoRedirectTypeLabel}
            <select value={statusCode} onChange={(e) => setStatusCode(Number(e.target.value) === 308 ? 308 : 301)} className={inputCls}>
              <option value={301}>301</option>
              <option value={308}>308</option>
            </select>
          </label>
        </div>
        <button
          type="button"
          onClick={handleAdd}
          disabled={adding || fromPath.trim() === "" || toPath.trim() === ""}
          className="mt-4 inline-flex min-h-[44px] items-center rounded-md bg-primary-strong px-5 text-sm font-semibold text-white shadow-sm transition duration-fast ease-smooth hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {adding ? s.seoRedirectAdding : s.seoRedirectAddBtn}
        </button>

        <div className="mt-6 flex flex-wrap items-end gap-3">
          <label className={`${labelCls} min-w-56 flex-1`}>
            <span className="sr-only">{s.seoRedirectSearchPh}</span>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSearch();
              }}
              className={inputCls}
              placeholder={s.seoRedirectSearchPh}
            />
          </label>
          <button
            type="button"
            onClick={handleSearch}
            className="inline-flex min-h-[44px] items-center rounded-md border border-border bg-card px-4 text-sm font-semibold text-text-main shadow-sm transition duration-fast ease-smooth hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50"
          >
            {s.seoRedirectSearchBtn}
          </button>
        </div>

        {status && (
          <p role="status" className={`mt-3 text-sm ${statusOk ? "text-success-ink" : "text-danger-ink"}`}>
            {status}
          </p>
        )}

        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border/60 text-text-muted">
                <th className={cellCls}>{s.seoRedirectColFrom}</th>
                <th className={cellCls}>{s.seoRedirectColTo}</th>
                <th className={cellCls}>{s.seoRedirectColStatus}</th>
                <th className={cellCls}>{s.seoRedirectColCreated}</th>
                <th className={cellCls}>{s.seoRedirectColActions}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-border/40">
                  <td className={`${cellCls} font-mono text-[13px]`}>{row.fromPath}</td>
                  <td className={`${cellCls} font-mono text-[13px]`}>{row.toPath}</td>
                  <td className={cellCls}>{row.statusCode}</td>
                  <td className={`${cellCls} whitespace-nowrap text-text-muted`}>
                    {new Date(row.createdAt).toLocaleDateString(isBn ? "bn-BD" : "en-GB")}
                  </td>
                  <td className={cellCls}>
                    <button
                      type="button"
                      onClick={() => void handleDelete(row)}
                      className="inline-flex min-h-[36px] items-center rounded-md border border-border px-3 text-sm font-medium text-danger-ink shadow-sm transition duration-fast ease-smooth hover:bg-brand-soft"
                    >
                      {s.seoRedirectDeleteBtn}
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={5} className={`${cellCls} text-text-muted`}>
                    {s.seoRedirectEmpty}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1 || loading}
            className="inline-flex min-h-[40px] items-center rounded-md border border-border bg-card px-4 text-sm font-medium text-text-main shadow-sm transition duration-fast ease-smooth hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50"
          >
            {s.seoRedirectPrev}
          </button>
          <span className="text-sm text-text-muted">
            {s.seoRedirectPageInfo
              .replace("{page}", String(page))
              .replace("{pages}", String(pages))
              .replace("{total}", String(total))}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(pages, p + 1))}
            disabled={page >= pages || loading}
            className="inline-flex min-h-[40px] items-center rounded-md border border-border bg-card px-4 text-sm font-medium text-text-main shadow-sm transition duration-fast ease-smooth hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50"
          >
            {s.seoRedirectNext}
          </button>
        </div>
      </div>
    </section>
  );
}
