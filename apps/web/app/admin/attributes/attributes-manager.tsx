"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { Toast } from "@/components/ui/toast";
import type { AdminAttributeSet } from "@/catalog/attributes-admin";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { ATTRIBUTES_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

// Attribute sets manager (Wave 13-2) — list + create/edit modal +
// delete against the real /api/v1/admin/attributes API. This manages
// the reusable set LIBRARY only (ProductAttribute rows); values are
// edited one per line. A duplicate key comes back as 409 and is
// shown verbatim.

interface ApiErrorBody {
  error?: { code?: string; message?: string };
}

async function api<T>(url: string, init: RequestInit | undefined, locale: Locale, fallback?: (status: number) => string): Promise<T> {
  const res = await fetch(url, {
    ...init,
    // W5: admin lists must never come from HTTP cache — a cached GET
    // after a mutation showed the pre-edit list until manual reload.
    cache: "no-store",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as ApiErrorBody & { data?: T };
  if (!res.ok) {
    throw new Error(apiErrorText(body.error, locale, (fallback ? fallback(res.status) : `Request failed (${res.status})`)));
  }
  return body.data as T;
}

interface AttributeForm {
  key: string;
  labelBn: string;
  labelEn: string;
  valuesText: string; // one value per line
}

const EMPTY_FORM: AttributeForm = { key: "", labelBn: "", labelEn: "", valuesText: "" };

function parseValues(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const v = line.trim();
    if (v === "" || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

export function AttributesManager({ initial }: { initial: AdminAttributeSet[] }) {
  const { locale, t: common } = useLocale();
  const s = pick(locale, ATTRIBUTES_STRINGS);
  const apiL = <T,>(url: string, init?: RequestInit): Promise<T> =>
    api<T>(url, init, locale, (status) => interpolate(s.requestFailed, { status }));
  const [sets, setSets] = useState<AdminAttributeSet[]>(initial);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminAttributeSet | null>(null);
  const [form, setForm] = useState<AttributeForm>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<AdminAttributeSet | null>(null);
  // W5: pending states — saves/deletes take seconds (cross-region DB);
  // without these the drawer/dialog looked frozen and invited
  // duplicate clicks (second delete errored "not found").
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // L1-A bulk delete (sibling of the products bulk bar).
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Background reconcile after a mutation: the list is already updated
  // from the mutation response, so a slow/failed refetch must not
  // clobber the success notice or resurrect stale rows.
  async function refresh() {
    try {
      const data = await apiL<{ attributes: AdminAttributeSet[] }>("/api/v1/admin/attributes");
      setSets(data.attributes);
    } catch {
      /* keep the response-updated list */
    }
  }

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormOpen(true);
  }

  function openEdit(set: AdminAttributeSet) {
    setEditing(set);
    setForm({
      key: set.key,
      labelBn: set.labelBn,
      labelEn: set.labelEn,
      valuesText: set.values.join("\n"),
    });
    setFormOpen(true);
  }

  async function submitForm() {
    if (saving) return;
    const payload: Record<string, unknown> = {
      key: form.key.trim(),
      labelBn: form.labelBn.trim(),
      labelEn: form.labelEn.trim(),
      values: parseValues(form.valuesText),
    };
    setSaving(true);
    try {
      if (editing) {
        const { attribute } = await apiL<{ attribute: AdminAttributeSet }>(`/api/v1/admin/attributes/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        // W5: apply the server's row immediately — waiting on a second
        // refetch round-trip left the old label on screen.
        setSets((prev) => prev.map((x) => (x.id === attribute.id ? attribute : x)));
        setNotice({ tone: "success", text: s.updated });
      } else {
        const { attribute } = await apiL<{ attribute: AdminAttributeSet }>("/api/v1/admin/attributes", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setSets((prev) => [...prev.filter((x) => x.id !== attribute.id), attribute]);
        setNotice({ tone: "success", text: s.created });
      }
      setFormOpen(false);
      void refresh();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.saveFailed)});
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    setDeleting(true);
    try {
      await apiL(`/api/v1/admin/attributes/${target.id}`, { method: "DELETE" });
      // W5: remove the row at once; the refetch only reconciles counts.
      setSets((prev) => prev.filter((x) => x.id !== target.id));
      setNotice({ tone: "success", text: s.deleted });
      setDeleteTarget(null);
      void refresh();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.deleteFailed)});
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  function toggleSelected(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function bulkDelete() {
    if (bulkBusy || selected.size === 0) return;
    setBulkBusy(true);
    let ok = 0;
    let failed = 0;
    for (const id of [...selected]) {
      try {
        await apiL(`/api/v1/admin/attributes/${id}`, { method: "DELETE" });
        setSets((prev) => prev.filter((x) => x.id !== id));
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    setBulkBusy(false);
    setSelected(new Set());
    setNotice({
      tone: failed > 0 ? "error" : "success",
      text: interpolate(s.bulkSummary, {
        ok,
        failPart: failed > 0 ? interpolate(s.bulkSummaryFailPart, { count: failed }) : "",
      }),
    });
    void refresh();
  }

  return (
    <div>
      {notice ? (
        <div className="mb-4">
          <Toast tone={notice.tone}>{notice.text}</Toast>
        </div>
      ) : null}

      <div className="mb-4 flex gap-3 rounded-2xl border border-info-solid/30 bg-info-soft px-4 py-3.5 shadow-xs">
        <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-info-soft text-info-solid">
          <Icon name="info" size={17} />
        </span>
        <p className="text-sm leading-relaxed text-text-main">
          {s.libraryNote}
        </p>
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2.5 text-sm text-text-muted">
          <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-brand-soft text-primary-strong">
            <Icon name="package" size={17} />
          </span>
          {interpolate(s.totalLabel, { count: sets.length })}
        </p>
        <Button variant="gradient" onClick={openCreate} className="max-sm:w-full">
          <Icon name="plus" size={16} /> {s.newSet}
        </Button>
      </div>

      {sets.length > 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm font-medium">
            <input
              type="checkbox"
              checked={selected.size === sets.length && sets.length > 0}
              onChange={(e) =>
                setSelected(e.target.checked ? new Set(sets.map((x) => x.id)) : new Set())
              }
              className="h-5 w-5 accent-primary"
            />
            {s.selectAll}
          </label>
          {selected.size > 0 ? (
            <>
              <span className="text-sm font-semibold text-text-main">
                {interpolate(s.selectedCount, { count: selected.size })}
              </span>
              <Button size="sm" variant="destructive" disabled={bulkBusy} onClick={() => void bulkDelete()}>
                {s.bulkDelete}
              </Button>
              <Button size="sm" variant="outline" disabled={bulkBusy} onClick={() => setSelected(new Set())}>
                {s.bulkClear}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {sets.length === 0 ? (
        <EmptyState title={s.pageTitle} description={s.empty} actionLabel={s.newSet} onAction={openCreate} />
      ) : (
        <>
          {/* Desktop / tablet: v2 table */}
          <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card shadow-xs max-md:hidden">
            <table className="w-full text-sm">
              <thead className="bg-surface-2/80">
                <tr className="text-left">
                  <th className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted">{s.colAttribute}</th>
                  <th className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted">{s.colKey}</th>
                  <th className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted">{s.colValues}</th>
                  <th className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-right text-xs font-semibold text-text-muted">{s.colActions}</th>
                </tr>
              </thead>
              <tbody>
                {sets.map((set) => (
                  <tr key={set.id} className="border-t border-border/60 transition duration-fast ease-smooth first:border-t-0 hover:bg-brand-soft/60">
                    <td className="px-4 py-3">
                      <span className="flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={selected.has(set.id)}
                          onChange={(e) => toggleSelected(set.id, e.target.checked)}
                          aria-label={interpolate(s.selectAria, { name: set.labelBn })}
                          className="mt-0.5 h-5 w-5 shrink-0 accent-primary"
                        />
                        <span>
                          <span className="block font-medium text-text-main">{set.labelBn}</span>
                          <span className="block text-xs text-text-muted">{set.labelEn}</span>
                        </span>
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex h-6 items-center rounded-full bg-surface-2 px-2.5 font-mono text-xs text-text-muted ring-1 ring-inset ring-border/60">
                        {set.key}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="tnum mb-1 block text-xs text-text-muted">
                        {interpolate(s.valuesCount, { count: set.values.length })}
                      </span>
                      {set.values.length === 0 ? (
                        <span className="block text-xs text-warning-solid">{s.noValuesHint}</span>
                      ) : null}
                      <span className="flex max-w-md flex-wrap gap-1.5">
                        {set.values.map((v) => (
                          <span key={v} className="inline-flex h-6 items-center rounded-full bg-brand-soft px-2.5 text-xs font-medium text-primary-strong ring-1 ring-inset ring-brand-ink/10">
                            {v}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => openEdit(set)}>
                          {s.edit}
                        </Button>
                        <Button size="sm" variant="destructive" onClick={() => setDeleteTarget(set)}>
                          {s.deleteBtn}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile: card list */}
          <ul className="space-y-2.5 md:hidden">
            {sets.map((set) => (
              <li key={set.id} className="rounded-2xl border border-border/60 bg-card p-4 shadow-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="checkbox"
                    checked={selected.has(set.id)}
                    onChange={(e) => toggleSelected(set.id, e.target.checked)}
                    aria-label={interpolate(s.selectAria, { name: set.labelBn })}
                    className="h-5 w-5 shrink-0 accent-primary"
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-text-main">{set.labelBn}</span>
                    <span className="block truncate text-xs text-text-muted">{set.labelEn}</span>
                  </span>
                  <span className="ml-auto inline-flex h-6 shrink-0 items-center rounded-full bg-surface-2 px-2.5 font-mono text-xs text-text-muted ring-1 ring-inset ring-border/60">
                    {set.key}
                  </span>
                </div>
                <p className="tnum mt-2 text-xs text-text-muted">
                  {interpolate(s.valuesCount, { count: set.values.length })}
                  {set.values.length === 0 ? (
                    <span className="block text-warning-solid">{s.noValuesHint}</span>
                  ) : null}
                </p>
                <span className="mt-2.5 flex flex-wrap gap-1.5">
                  {set.values.map((v) => (
                    <span key={v} className="inline-flex h-6 items-center rounded-full bg-brand-soft px-2.5 text-xs font-medium text-primary-strong ring-1 ring-inset ring-brand-ink/10">
                      {v}
                    </span>
                  ))}
                </span>
                <div className="mt-3 flex gap-1.5 [&>*]:flex-1">
                  <Button size="sm" variant="secondary" onClick={() => openEdit(set)}>
                    {s.edit}
                  </Button>
                  <Button size="sm" variant="destructive" onClick={() => setDeleteTarget(set)}>
                    {s.deleteBtn}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      <Drawer
        open={formOpen}
        onClose={() => { if (!saving) setFormOpen(false); }}
        title={editing ? s.editTitle : s.createTitle}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={saving} onClick={() => setFormOpen(false)}>{common.cancel}</Button>
            <Button variant="gradient" loading={saving} onClick={submitForm}>{saving ? s.saving : s.confirm}</Button>
          </div>
        }
      >
        <div className="grid gap-3">
          {!editing ? (
            <div>
              <p className="mb-1.5 text-xs font-medium text-text-muted">{s.presetLabel}</p>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { key: "size", labelBn: "সাইজ", labelEn: "Size" },
                  { key: "color", labelBn: "রং", labelEn: "Color" },
                  { key: "material", labelBn: "উপাদান", labelEn: "Material" },
                  { key: "shoe-size", labelBn: "জুতার সাইজ", labelEn: "Shoe size" },
                  { key: "storage", labelBn: "স্টোরেজ", labelEn: "Storage" },
                  { key: "weight", labelBn: "ওজন", labelEn: "Weight" },
                ]
                  .filter((p) => !sets.some((x) => x.key === p.key))
                  .map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() =>
                        setForm((prev) => ({ ...prev, key: p.key, labelBn: p.labelBn, labelEn: p.labelEn }))
                      }
                      className="inline-flex min-h-[36px] items-center rounded-full border border-border bg-card px-3 text-xs font-medium transition duration-fast ease-smooth hover:border-primary hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                    >
                      {locale === "en" ? p.labelEn : p.labelBn} ({p.key})
                    </button>
                  ))}
              </div>
            </div>
          ) : null}
          <Input
            label={s.keyLabel}
            name="key"
            required
            value={form.key}
            onChange={(e) => setForm({ ...form, key: e.target.value })}
            placeholder={s.keyPh}
            helper={s.keyHelper}
          />
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <Input
              label={s.labelBn}
              name="labelBn"
              required
              value={form.labelBn}
              onChange={(e) => setForm({ ...form, labelBn: e.target.value })}
              placeholder={s.labelBnPh}
            />
            <Input
              label={s.labelEn}
              name="labelEn"
              required
              value={form.labelEn}
              onChange={(e) => setForm({ ...form, labelEn: e.target.value })}
              placeholder={s.labelEnPh}
            />
          </div>
          <Textarea
            label={s.valuesLabel}
            name="values"
            required
            rows={5}
            value={form.valuesText}
            onChange={(e) => setForm({ ...form, valuesText: e.target.value })}
            placeholder={s.valuesPh}
            helper={s.valuesHelper}
          />
        </div>
      </Drawer>

      <Modal
        open={deleteTarget !== null}
        onClose={() => { if (!deleting) setDeleteTarget(null); }}
        title={s.deleteTitle}
        onConfirm={confirmDelete}
        confirmLoading={deleting}
        confirmLabel={s.deleting}
      >
        <div className="flex gap-3">
          <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger ring-1 ring-inset ring-danger/20">
            <Icon name="alert" size={20} />
          </span>
          <p className="text-sm leading-relaxed text-text-muted">
            {interpolate(s.deleteBody, { name: deleteTarget?.labelBn ?? "" })}
          </p>
        </div>
      </Modal>
    </div>
  );
}
