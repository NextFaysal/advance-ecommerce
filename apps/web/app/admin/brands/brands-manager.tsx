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
import { MediaFieldButton } from "@/media/MediaFieldButton";
import type { AdminBrand } from "@/catalog/taxonomy-admin";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { BRANDS_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

// Brands manager (Wave P2a) — list + create/edit modal + guarded
// delete against the real /api/v1/admin/brands API. A brand that
// still has products cannot be deleted (API answers 409 with the
// reason, shown verbatim). Wave 13: the form also carries the brand
// description (Brand.description). Brand still has no isActive
// column, so there is no active toggle here.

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

interface BrandForm {
  name: string;
  slug: string;
  logoUrl: string;
  description: string;
}

const EMPTY_FORM: BrandForm = { name: "", slug: "", logoUrl: "", description: "" };

export function BrandsManager({ initial }: { initial: AdminBrand[] }) {
  const { locale, t: common } = useLocale();
  const s = pick(locale, BRANDS_STRINGS);
  const apiL = <T,>(url: string, init?: RequestInit): Promise<T> =>
    api<T>(url, init, locale, (status) => interpolate(s.requestFailed, { status }));
  const [brands, setBrands] = useState<AdminBrand[]>(initial);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminBrand | null>(null);
  const [form, setForm] = useState<BrandForm>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<AdminBrand | null>(null);
  // W5: pending states — saves/deletes take seconds (cross-region DB);
  // without these the drawer/dialog looked frozen and invited
  // duplicate clicks (second delete errored "not found").
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // L1-A bulk delete (sibling of the products bulk bar) over the
  // same guarded per-item DELETE, with an ok/failed summary.
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Background reconcile after a mutation: the list is already updated
  // from the mutation response, so a slow/failed refetch must not
  // clobber the success notice or resurrect stale rows.
  async function refresh() {
    try {
      const data = await apiL<{ brands: AdminBrand[] }>("/api/v1/admin/brands");
      setBrands(data.brands);
    } catch {
      /* keep the response-updated list */
    }
  }

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormOpen(true);
  }

  function openEdit(brand: AdminBrand) {
    setEditing(brand);
    setForm({
      name: brand.name,
      slug: brand.slug,
      logoUrl: brand.logoUrl ?? "",
      description: brand.description ?? "",
    });
    setFormOpen(true);
  }

  async function submitForm() {
    if (saving) return;
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      logoUrl: form.logoUrl.trim(),
      // Always sent ("" → stored as null by the API) so clearing the
      // field in the form really clears the description.
      description: form.description.trim(),
    };
    if (form.slug.trim() !== "") payload.slug = form.slug.trim();
    setSaving(true);
    try {
      if (editing) {
        const { brand } = await apiL<{ brand: AdminBrand }>(`/api/v1/admin/brands/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        // W5: apply the server's row immediately — waiting on a second
        // refetch round-trip left the old name on screen.
        setBrands((prev) => prev.map((b) => (b.id === brand.id ? brand : b)));
        setNotice({ tone: "success", text: s.updated });
      } else {
        const { brand } = await apiL<{ brand: AdminBrand }>("/api/v1/admin/brands", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setBrands((prev) => [...prev.filter((b) => b.id !== brand.id), brand]);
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
      await apiL(`/api/v1/admin/brands/${target.id}`, { method: "DELETE" });
      // W5: remove the row at once; the refetch only reconciles counts.
      setBrands((prev) => prev.filter((b) => b.id !== target.id));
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
        await apiL(`/api/v1/admin/brands/${id}`, { method: "DELETE" });
        setBrands((prev) => prev.filter((b) => b.id !== id));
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

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2.5 text-sm text-text-muted">
          <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-brand-soft text-primary-strong">
            <Icon name="tag" size={17} />
          </span>
          {interpolate(s.totalLabel, { count: brands.length })}
        </p>
        <Button variant="gradient" onClick={openCreate} className="max-sm:w-full">
          <Icon name="plus" size={16} /> {s.newBrand}
        </Button>
      </div>

      {brands.length > 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm font-medium">
            <input
              type="checkbox"
              checked={selected.size === brands.length && brands.length > 0}
              onChange={(e) =>
                setSelected(e.target.checked ? new Set(brands.map((b) => b.id)) : new Set())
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

      {brands.length === 0 ? (
        <EmptyState title={s.pageTitle} description={s.empty} actionLabel={s.newBrand} onAction={openCreate} />
      ) : (
        <>
          {/* Desktop / tablet: v2 table */}
          <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card shadow-xs max-md:hidden">
            <table className="w-full text-sm">
              <thead className="bg-surface-2/80">
                <tr className="text-left">
                  <th className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted">{s.colBrand}</th>
                  <th className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted">{s.colSlug}</th>
                  <th className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-xs font-semibold text-text-muted">{s.colProducts}</th>
                  <th className="sticky top-0 z-10 bg-surface-2 px-4 py-3 text-right text-xs font-semibold text-text-muted">{s.colActions}</th>
                </tr>
              </thead>
              <tbody>
                {brands.map((brand) => (
                  <tr key={brand.id} className="border-t border-border/60 transition duration-fast ease-smooth first:border-t-0 hover:bg-brand-soft/60">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={selected.has(brand.id)}
                          onChange={(e) => toggleSelected(brand.id, e.target.checked)}
                          aria-label={interpolate(s.selectAria, { name: brand.name })}
                          className="h-5 w-5 shrink-0 accent-primary"
                        />
                        {brand.logoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={brand.logoUrl} alt="" className="h-11 w-11 rounded-xl bg-surface-2 object-contain ring-1 ring-border" />
                        ) : (
                          <span aria-hidden="true" className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-soft text-primary-strong ring-1 ring-brand-ink/10">
                            <Icon name="tag" size={19} />
                          </span>
                        )}
                        <span className="min-w-0">
                          <span className="block font-medium text-text-main">{brand.name}</span>
                          {brand.description ? (
                            <span className="block max-w-md truncate text-xs text-text-muted">{brand.description}</span>
                          ) : null}
                          {!brand.logoUrl ? (
                            <span className="block text-xs text-text-muted">{s.noLogoHint}</span>
                          ) : null}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-text-muted">{brand.slug}</td>
                    <td className="tnum px-4 py-3">
                      {interpolate(s.productsCount, { count: brand.productCount })}
                      {brand.productCount === 0 ? (
                        <span className="mt-0.5 block max-w-[240px] whitespace-normal text-xs font-normal text-text-muted">{s.emptyHint}</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => openEdit(brand)}>
                          {s.edit}
                        </Button>
                        <Button size="sm" variant="destructive" onClick={() => setDeleteTarget(brand)}>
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
            {brands.map((brand) => (
              <li key={brand.id} className="rounded-2xl border border-border/60 bg-card p-4 shadow-xs">
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={selected.has(brand.id)}
                    onChange={(e) => toggleSelected(brand.id, e.target.checked)}
                    aria-label={interpolate(s.selectAria, { name: brand.name })}
                    className="h-5 w-5 shrink-0 accent-primary"
                  />
                  {brand.logoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={brand.logoUrl} alt="" className="h-11 w-11 shrink-0 rounded-xl bg-surface-2 object-contain ring-1 ring-border" />
                  ) : (
                    <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-primary-strong ring-1 ring-brand-ink/10">
                      <Icon name="tag" size={19} />
                    </span>
                  )}
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-text-main">{brand.name}</span>
                    <span className="block truncate font-mono text-xs text-text-muted">{brand.slug}</span>
                  </span>
                  <span className="tnum ml-auto inline-flex h-6 shrink-0 items-center rounded-full bg-surface-2 px-2.5 text-xs text-text-muted ring-1 ring-inset ring-border/60">
                    {interpolate(s.productsCountFull, { count: brand.productCount })}
                  </span>
                </div>
                {brand.description ? (
                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-text-muted">{brand.description}</p>
                ) : null}
                {!brand.logoUrl ? (
                  <p className="mt-2 text-xs leading-relaxed text-text-muted">{s.noLogoHint}</p>
                ) : null}
                {brand.productCount === 0 ? (
                  <p className="mt-2 text-xs leading-relaxed text-text-muted">{s.emptyHint}</p>
                ) : null}
                <div className="mt-3 flex gap-1.5 [&>*]:flex-1">
                  <Button size="sm" variant="secondary" onClick={() => openEdit(brand)}>
                    {s.edit}
                  </Button>
                  <Button size="sm" variant="destructive" onClick={() => setDeleteTarget(brand)}>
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
          <Input
            label={s.nameLabel}
            name="name"
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder={s.namePh}
          />
          <Input
            label={s.slugLabel}
            name="slug"
            value={form.slug}
            onChange={(e) => setForm({ ...form, slug: e.target.value })}
            placeholder={s.slugPh}
            helper={s.slugHelper}
          />
          <Input
            label={s.logoUrl}
            name="logoUrl"
            value={form.logoUrl}
            onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
            placeholder={s.logoPh}
            helper={s.logoHelper}
          />
          <div>
            <MediaFieldButton onSelect={(url) => setForm({ ...form, logoUrl: url })} />
          </div>
          {form.logoUrl.trim() !== "" ? (
            <div className="flex items-center gap-3 rounded-2xl border border-border/60 bg-surface-2 px-3 py-2.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={form.logoUrl.trim()} alt={s.logoPreviewAlt} className="h-11 w-11 rounded-lg bg-card object-contain ring-1 ring-border" />
              <span className="text-xs text-text-muted">{s.logoPreview}</span>
            </div>
          ) : null}
          <Textarea
            label={s.descLabel}
            name="description"
            rows={3}
            maxLength={2000}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder={s.descPh}
            helper={s.descHelper}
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
            {interpolate(s.deleteBody, { name: deleteTarget?.name ?? "" })}
          </p>
        </div>
      </Modal>
    </div>
  );
}
