"use client";

import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { Toast } from "@/components/ui/toast";
import { MediaFieldButton } from "@/media/MediaFieldButton";
import type { AdminCategory } from "@/catalog/taxonomy-admin";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick, type Locale } from "@/i18n/locale";
import { CATEGORIES_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

// Categories manager (Wave P2a) — tree list + create/edit modal +
// active toggle + guarded delete, all against the real
// /api/v1/admin/categories API. Delete refusals (category still has
// products / sub-categories) come back from the API as 409 and are
// shown verbatim — the row is never optimistically removed.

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

interface CategoryForm {
  nameBn: string;
  nameEn: string;
  slug: string;
  parentId: string; // "" = root
  imageUrl: string;
  sortOrder: string;
  isActive: boolean;
  seoTitleBn: string;
  seoTitleEn: string;
  seoDescriptionBn: string;
  seoDescriptionEn: string;
}

const EMPTY_FORM: CategoryForm = {
  nameBn: "",
  nameEn: "",
  slug: "",
  parentId: "",
  imageUrl: "",
  sortOrder: "0",
  isActive: true,
  seoTitleBn: "",
  seoTitleEn: "",
  seoDescriptionBn: "",
  seoDescriptionEn: "",
};

/** Category thumbnail: external image URLs (e.g. demo picsum) can be
 *  slow or fail — a broken <img> rendered as a blank box in the live
 *  test. On error (or no URL) fall back to an initial-letter tile. */
function CategoryThumb({ imageUrl, name }: { imageUrl: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!imageUrl || failed) {
    return (
      <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft font-display text-base font-bold text-primary-strong ring-1 ring-brand-ink/10">
        {(name.trim()[0] ?? "?").toUpperCase()}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={imageUrl}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-11 w-11 shrink-0 rounded-xl bg-surface-2 object-cover ring-1 ring-border"
    />
  );
}

function buildTreeRows(categories: AdminCategory[]): { cat: AdminCategory; depth: number }[] {
  const ids = new Set(categories.map((c) => c.id));
  const byParent = new Map<string | null, AdminCategory[]>();
  for (const c of categories) {
    const key = c.parentId && ids.has(c.parentId) ? c.parentId : null;
    const arr = byParent.get(key) ?? [];
    arr.push(c);
    byParent.set(key, arr);
  }
  const out: { cat: AdminCategory; depth: number }[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const c of byParent.get(parentId) ?? []) {
      out.push({ cat: c, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function descendantIds(categories: AdminCategory[], id: string): Set<string> {
  const out = new Set<string>();
  const walk = (parentId: string) => {
    for (const c of categories) {
      if (c.parentId === parentId && !out.has(c.id)) {
        out.add(c.id);
        walk(c.id);
      }
    }
  };
  walk(id);
  return out;
}

export function CategoriesManager({ initial }: { initial: AdminCategory[] }) {
  const { locale, t: common } = useLocale();
  const s = pick(locale, CATEGORIES_STRINGS);
  const apiL = <T,>(url: string, init?: RequestInit): Promise<T> =>
    api<T>(url, init, locale, (status) => interpolate(s.requestFailed, { status }));
  const [categories, setCategories] = useState<AdminCategory[]>(initial);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminCategory | null>(null);
  const [form, setForm] = useState<CategoryForm>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<AdminCategory | null>(null);
  // W5: pending states — saves/deletes take seconds (cross-region DB);
  // without these the drawer/dialog looked frozen and invited
  // duplicate clicks (second delete errored "not found").
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // L1-A bulk actions (sibling of the products bulk bar): selection +
  // activate/deactivate/delete over the SAME per-item API, with an
  // honest ok/failed summary — guarded deletes still refuse per item.
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  const rows = useMemo(() => buildTreeRows(categories), [categories]);

  const parentOptions = useMemo(() => {
    if (!editing) return categories;
    const blocked = descendantIds(categories, editing.id);
    blocked.add(editing.id);
    return categories.filter((c) => !blocked.has(c.id));
  }, [categories, editing]);

  // Background reconcile after a mutation: the list is already updated
  // from the mutation response, so a slow/failed refetch must not
  // clobber the success notice or resurrect stale rows.
  async function refresh() {
    try {
      const data = await apiL<{ categories: AdminCategory[] }>("/api/v1/admin/categories");
      setCategories(data.categories);
    } catch {
      /* keep the response-updated list */
    }
  }

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormOpen(true);
  }

  function openEdit(cat: AdminCategory) {
    setEditing(cat);
    setForm({
      nameBn: cat.nameBn,
      nameEn: cat.nameEn,
      slug: cat.slug,
      parentId: cat.parentId ?? "",
      imageUrl: cat.imageUrl ?? "",
      sortOrder: String(cat.sortOrder),
      isActive: cat.isActive,
      seoTitleBn: cat.seoTitleBn ?? "",
      seoTitleEn: cat.seoTitleEn ?? "",
      seoDescriptionBn: cat.seoDescriptionBn ?? "",
      seoDescriptionEn: cat.seoDescriptionEn ?? "",
    });
    setFormOpen(true);
  }

  async function submitForm() {
    if (saving) return;
    const payload: Record<string, unknown> = {
      nameBn: form.nameBn.trim(),
      nameEn: form.nameEn.trim(),
      parentId: form.parentId === "" ? null : form.parentId,
      imageUrl: form.imageUrl.trim(),
      sortOrder: Number.parseInt(form.sortOrder, 10) || 0,
      isActive: form.isActive,
      // SEO fields are always sent ("" → stored as null by the API),
      // so clearing a field in the form really clears it.
      seoTitleBn: form.seoTitleBn.trim(),
      seoTitleEn: form.seoTitleEn.trim(),
      seoDescriptionBn: form.seoDescriptionBn.trim(),
      seoDescriptionEn: form.seoDescriptionEn.trim(),
    };
    if (form.slug.trim() !== "") payload.slug = form.slug.trim();
    setBusyId(editing?.id ?? "new");
    setSaving(true);
    try {
      if (editing) {
        const { category } = await apiL<{ category: AdminCategory }>(`/api/v1/admin/categories/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        // W5: apply the server's row immediately — waiting on a second
        // refetch round-trip left the old name on screen.
        setCategories((prev) => prev.map((c) => (c.id === category.id ? category : c)));
        setNotice({ tone: "success", text: s.updated });
      } else {
        const { category } = await apiL<{ category: AdminCategory }>("/api/v1/admin/categories", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setCategories((prev) => [...prev.filter((c) => c.id !== category.id), category]);
        setNotice({ tone: "success", text: s.created });
      }
      setFormOpen(false);
      void refresh();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.saveFailed)});
    } finally {
      setBusyId(null);
      setSaving(false);
    }
  }

  async function toggleActive(cat: AdminCategory) {
    if (busyId !== null) return;
    setBusyId(cat.id);
    try {
      const { category } = await apiL<{ category: AdminCategory }>(`/api/v1/admin/categories/${cat.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !cat.isActive }),
      });
      setCategories((prev) => prev.map((c) => (c.id === category.id ? category : c)));
      void refresh();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.statusFailed)});
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    setBusyId(target.id);
    setDeleting(true);
    try {
      await apiL(`/api/v1/admin/categories/${target.id}`, { method: "DELETE" });
      // W5: remove the row at once; the refetch only reconciles counts.
      setCategories((prev) => prev.filter((c) => c.id !== target.id));
      setNotice({ tone: "success", text: s.deleted });
      setDeleteTarget(null);
      void refresh();
    } catch (e) {
      // 409 refusals (has products / children) land here with the API's
      // own explanation — show it, keep the row.
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.deleteFailed)});
      setDeleteTarget(null);
    } finally {
      setBusyId(null);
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

  async function bulkApply(action: "activate" | "deactivate" | "delete") {
    if (bulkBusy || selected.size === 0) return;
    setBulkBusy(true);
    let ok = 0;
    let failed = 0;
    for (const id of [...selected]) {
      try {
        if (action === "delete") {
          await apiL(`/api/v1/admin/categories/${id}`, { method: "DELETE" });
          setCategories((prev) => prev.filter((c) => c.id !== id));
        } else {
          const { category } = await apiL<{ category: AdminCategory }>(
            `/api/v1/admin/categories/${id}`,
            { method: "PATCH", body: JSON.stringify({ isActive: action === "activate" }) },
          );
          setCategories((prev) => prev.map((c) => (c.id === category.id ? category : c)));
        }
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
            <Icon name="grid" size={17} />
          </span>
          {interpolate(s.totalLabel, { count: categories.length })}
        </p>
        <Button variant="gradient" onClick={openCreate} className="max-sm:w-full">
          <Icon name="plus" size={16} /> {s.newCategory}
        </Button>
      </div>

      {rows.length > 0 ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm font-medium">
            <input
              type="checkbox"
              checked={selected.size === rows.length && rows.length > 0}
              onChange={(e) =>
                setSelected(e.target.checked ? new Set(rows.map((r) => r.cat.id)) : new Set())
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
              <Button size="sm" variant="secondary" disabled={bulkBusy} onClick={() => void bulkApply("activate")}>
                {s.bulkActivate}
              </Button>
              <Button size="sm" variant="outline" disabled={bulkBusy} onClick={() => void bulkApply("deactivate")}>
                {s.bulkDeactivate}
              </Button>
              <Button size="sm" variant="destructive" disabled={bulkBusy} onClick={() => void bulkApply("delete")}>
                {s.bulkDelete}
              </Button>
              <Button size="sm" variant="outline" disabled={bulkBusy} onClick={() => setSelected(new Set())}>
                {s.bulkClear}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState title={s.pageTitle} description={s.empty} actionLabel={s.newCategory} onAction={openCreate} />
      ) : (
        <ul className="space-y-2.5">
          {rows.map(({ cat, depth }) => (
            <li
              key={cat.id}
              className="relative"
              style={{ marginLeft: Math.min(depth * 26, 52) }}
            >
              {depth > 0 ? (
                <>
                  {/* Indent guides: vertical rail in the gutter + a
                      horizontal tick into the card, so the tree reads
                      at a glance even on a narrow phone screen. */}
                  <span aria-hidden="true" className="absolute -left-3.5 top-0 h-full w-px bg-primary/40" />
                  <span aria-hidden="true" className="absolute -left-3.5 top-1/2 h-px w-3.5 bg-primary/40" />
                </>
              ) : null}
              <div
                className={`flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-border/60 bg-card px-4 py-3 shadow-xs transition duration-fast ease-smooth hover:bg-brand-soft/60 ${
                  cat.isActive ? "" : "bg-surface-2/50"
                }`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <input
                    type="checkbox"
                    checked={selected.has(cat.id)}
                    onChange={(e) => toggleSelected(cat.id, e.target.checked)}
                    aria-label={interpolate(s.selectAria, { name: cat.nameBn })}
                    className="h-5 w-5 shrink-0 accent-primary"
                  />
                  <CategoryThumb imageUrl={cat.imageUrl} name={cat.nameBn || cat.nameEn} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-text-main">{cat.nameBn}</span>
                    <span className="block truncate text-xs text-text-muted">{cat.nameEn}</span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex h-6 items-center rounded-full bg-surface-2 px-2.5 font-mono text-xs text-text-muted ring-1 ring-inset ring-black/5">
                    {cat.slug}
                  </span>
                  <span className="tnum inline-flex h-6 items-center rounded-full bg-surface-2 px-2.5 text-xs text-text-muted ring-1 ring-inset ring-border/60">
                    {interpolate(s.productsCount, { count: cat.productCount })}
                  </span>
                  <span className="tnum inline-flex h-6 items-center rounded-full bg-surface-2 px-2.5 text-xs text-text-muted ring-1 ring-inset ring-border/60">
                    {interpolate(s.sortOrderChip, { n: cat.sortOrder })}
                  </span>
                  {cat.childCount > 0 ? (
                    <span className="tnum inline-flex h-6 items-center rounded-full bg-surface-2 px-2.5 text-xs text-text-muted ring-1 ring-inset ring-border/60">
                      {interpolate(s.childrenCount, { count: cat.childCount })}
                    </span>
                  ) : null}
                  {!cat.imageUrl ? (
                    <span className="inline-flex h-6 items-center rounded-full bg-surface-2 px-2.5 text-xs text-text-muted ring-1 ring-inset ring-border/60">
                      {s.noImageHint}
                    </span>
                  ) : null}
                  {cat.isActive ? (
                    <Badge tone="success" dot>{s.active}</Badge>
                  ) : (
                    <Badge tone="neutral" dot>{s.inactive}</Badge>
                  )}
                </div>
                {!cat.isActive || cat.productCount === 0 ? (
                  <p className="w-full text-xs leading-relaxed text-warning-solid">
                    {!cat.isActive ? s.inactiveHint : null}
                    {!cat.isActive && cat.productCount === 0 ? " · " : null}
                    {cat.productCount === 0 ? s.emptyProductsHint : null}
                  </p>
                ) : null}
                <div className="flex gap-1.5 max-sm:w-full max-sm:[&>*]:flex-1">
                  <Button size="sm" variant="secondary" loading={busyId === cat.id} onClick={() => toggleActive(cat)}>
                    {cat.isActive ? s.deactivate : s.activate}
                  </Button>
                  <Button size="sm" variant="outline" disabled={busyId === cat.id} onClick={() => openEdit(cat)}>
                    {s.edit}
                  </Button>
                  <Button size="sm" variant="destructive" disabled={busyId === cat.id} onClick={() => setDeleteTarget(cat)}>
                    {s.deleteBtn}
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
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
        <div className="grid gap-5">
          <section>
            <p className="section-eyebrow mb-3">{s.basicInfo}</p>
            <div className="grid gap-3">
              <Input
                label={s.nameBn}
                name="nameBn"
                required
                value={form.nameBn}
                onChange={(e) => setForm({ ...form, nameBn: e.target.value })}
                placeholder={s.nameBnPh}
              />
              <Input
                label={s.nameEn}
                name="nameEn"
                required
                value={form.nameEn}
                onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
                placeholder={s.nameEnPh}
              />
              <Input
                label={s.slugLabel}
                name="slug"
                value={form.slug}
                onChange={(e) => setForm({ ...form, slug: e.target.value })}
                placeholder={s.slugPh}
              />
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium text-text-main">{s.parentLabel}</span>
                <select
                  value={form.parentId}
                  onChange={(e) => setForm({ ...form, parentId: e.target.value })}
                  className="h-11 w-full rounded-xl border border-border bg-card px-3 text-sm text-text-main transition duration-fast ease-smooth focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/30"
                >
                  <option value="">{s.parentNone}</option>
                  {parentOptions.map((c) => {
                    const depth = rows.find((r) => r.cat.id === c.id)?.depth ?? 0;
                    return (
                      <option key={c.id} value={c.id}>
                        {"\u00A0\u00A0\u00A0".repeat(Math.min(depth, 4))}
                        {depth ? "↳ " : ""}
                        {c.nameBn} ({c.nameEn}){c.isActive ? "" : ` — ${s.inactive}`}
                      </option>
                    );
                  })}
                </select>
              </label>
              <Input
                label={s.imageUrl}
                name="imageUrl"
                value={form.imageUrl}
                onChange={(e) => setForm({ ...form, imageUrl: e.target.value })}
                placeholder={s.imagePh}
              />
              <div>
                <MediaFieldButton onSelect={(url) => setForm({ ...form, imageUrl: url })} />
              </div>
              <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
                <Input
                  label={s.sortOrderLabel}
                  name="sortOrder"
                  type="number"
                  value={form.sortOrder}
                  onChange={(e) => setForm({ ...form, sortOrder: e.target.value })}
                />
                <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 self-end rounded-xl border border-border bg-card px-3 transition duration-fast ease-smooth hover:bg-surface-2">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                    className="h-5 w-5 shrink-0 accent-primary"
                  />
                  <span className="text-sm text-text-main">{s.activeInStore}</span>
                </label>
                <p className="text-xs leading-relaxed text-text-muted min-[420px]:col-span-2">{s.activeHint}</p>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-border/60 bg-brand-soft/40 p-4">
            <p className="flex items-center gap-2 font-display text-sm font-semibold text-text-main">
              <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-soft text-primary-strong">
                <Icon name="search" size={14} />
              </span>
              {s.seoHeading}
            </p>
            <p className="mb-3 mt-2 text-xs leading-relaxed text-text-muted">
              {s.seoHelp}
            </p>
            <div className="grid gap-3">
              <Input
                label={s.seoTitleBn}
                name="seoTitleBn"
                maxLength={300}
                value={form.seoTitleBn}
                onChange={(e) => setForm({ ...form, seoTitleBn: e.target.value })}
                placeholder={s.seoTitleBnPh}
              />
              <Input
                label={s.seoTitleEn}
                name="seoTitleEn"
                maxLength={300}
                value={form.seoTitleEn}
                onChange={(e) => setForm({ ...form, seoTitleEn: e.target.value })}
                placeholder={s.seoTitleEnPh}
              />
              <Textarea
                label={s.seoDescBn}
                name="seoDescriptionBn"
                rows={2}
                maxLength={1000}
                value={form.seoDescriptionBn}
                onChange={(e) => setForm({ ...form, seoDescriptionBn: e.target.value })}
                placeholder={s.seoDescBnPh}
              />
              <Textarea
                label={s.seoDescEn}
                name="seoDescriptionEn"
                rows={2}
                maxLength={1000}
                value={form.seoDescriptionEn}
                onChange={(e) => setForm({ ...form, seoDescriptionEn: e.target.value })}
                placeholder={s.seoDescEnPh}
              />
            </div>
          </section>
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
            {interpolate(s.deleteBody, { name: deleteTarget?.nameBn ?? "" })}
          </p>
        </div>
      </Modal>
    </div>
  );
}
