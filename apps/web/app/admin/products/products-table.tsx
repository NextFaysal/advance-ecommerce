"use client";

// Admin product list — interactive table (client), Wave 13-3.
//
// Data: SERVER-paginated through GET /api/v1/admin/products
// (q / status / category / page / pageSize=25, slim=1 projection) —
// the table fetches one page at a time instead of loading the whole
// catalog and filtering in the browser (the wave-12 approach capped
// at 100 rows per status). Status-chip counts come from ONE grouped
// count read of the same endpoint (?counts=1), honouring the current
// search/category (perf wave, 2026-12-06).
// Saved views + column visibility are browser-local prefs (see
// src/admin/table-prefs.tsx) and keep working unchanged: a view now
// stores { search, status, category, sort }; sort applies to the
// loaded page's rows (server order is newest-first).
//
// Power tools:
//  - Row selection + bulk bar -> POST /api/v1/admin/products/bulk
//    (status / price-adjust % with REQUIRED reason / brand assign
//    incl. new-brand find-or-create and clear / soft delete
//    with REQUIRED reason). The result summary lists every failure.
//  - Quick edit: price (first variant, taka input, reason collected
//    in an inline prompt row — mirroring the product editor), total
//    stock (save on Enter/blur), status (select). All go through
//    PATCH /api/v1/admin/products/[id]; variant payloads are built
//    from a fresh GET of the full product so cost prices and sibling
//    variants are never clobbered by the stripped list shape.
//  - Duplicate per row (DuplicateProductButton) -> DRAFT copy, then a
//    link into the copy's edit page.
// Delete still goes through DeleteProductButton (reason modal); its
// onDeleted callback refetches the current page.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { formatBdt } from "@advance-ecommerce/validators";
import { minVariantPricePoisha, type Product as CatalogProduct } from "../../../src/catalog/types";
import { Card } from "@/components/ui/card";
import { DataTableSkeleton } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import {
  ColumnPicker,
  SavedViewsBar,
  useHiddenColumns,
  useSavedViews,
  type SavedView,
} from "../../../src/admin/table-prefs";
import { DeleteProductButton } from "./delete-product-button";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { ADMIN_STRINGS } from "@/admin/strings";
import { PRODUCTS_STRINGS, type ProductsStrings } from "./strings";
import { DuplicateProductButton } from "./duplicate-product-button";
import { apiErrorText } from "@/admin/api-error";

export interface ProductRow {
  id: string;
  title: string;
  slug: string;
  pricePoisha: number;
  stock: number;
  status: string;
  variantCount: number;
  /** L1-A silent-gate hint inputs (see service ProductListItem). */
  publishAt: string | null;
  categoryNameBn: string;
  categoryNameEn: string;
  categoryIsActive: boolean;
  brandName: string | null;
  imageCount: number;
  activeVariantCount: number;
}

const PAGE_SIZE = 25;

function statusMeta(s: ProductsStrings): Record<string, { label: string; tone: "success" | "warning" | "neutral" | "brand" }> {
  return {
    ACTIVE: { label: s.statusActive, tone: "success" },
    DRAFT: { label: s.statusDraft, tone: "warning" },
    ARCHIVED: { label: s.statusArchived, tone: "neutral" },
  };
}
const STATUS_FILTERS = ["ALL", "ACTIVE", "DRAFT", "ARCHIVED"] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

/** Doc 35 wave 2 (guidelines P1): the list state (search / status /
 *  category / page) is restored from the URL and written back on
 *  every change (see the sync effect in the table), so a refresh or
 *  shared link restores the exact view. Perf wave (2026-12-06): the
 *  restore now happens in the useState initialisers themselves
 *  (initialUrlParam below), so a param'd landing fetches ONCE with
 *  the right params instead of fetching defaults first and then
 *  refetching after a mount-effect restore. */
const PRODUCT_STATUSES = ["ACTIVE", "DRAFT", "ARCHIVED"] as const;

type ProductSortKey = "title" | "price" | "stock" | "status";
type ProductSort = { key: ProductSortKey; dir: "asc" | "desc" };
interface ProductViewState {
  search: string;
  status: string;
  sort: ProductSort | null;
  category: string;
}

const HIDEABLE_KEYS = ["price", "stock", "status"] as const;

interface CategoryOption {
  slug: string;
  nameBn: string;
  nameEn: string;
  isActive: boolean;
}

/** One existing brand for the bulk-bar brand <select>, slimmed by
 *  page.tsx from listBrandsAdmin (src/catalog/taxonomy-admin) — the
 *  same shape the product editor receives. The bulk payload contract
 *  is brandName (find-or-create server-side), so the option VALUE is
 *  the brand name; slug/logo are display only. Defined locally (not
 *  imported from product-editor) so the heavy editor chunk never
 *  rides along with the list table. */
export interface BrandOption {
  name: string;
  slug: string;
  logoUrl: string | null;
}

interface BulkResultItem {
  id: string;
  ok: boolean;
  changed?: boolean;
  code?: string;
  message?: string;
}

/** The slim list projection (?slim=1) the table's page reads use —
 *  exactly the fields toRow consumes. Full-product reads (quick
 *  edit) still go through the by-id GET below. */
interface SlimListProduct {
  id: string;
  slug: string;
  title: { bn: string; en: string };
  status: string;
  variants: Array<{ pricePoisha: number; stock: number; isActive: boolean }>;
  publishAt: string | null;
  categoryName: { bn: string; en: string };
  categoryIsActive: boolean;
  brandName: string | null;
  imageCount: number;
}

function toRow(p: SlimListProduct): ProductRow {
  return {
    id: p.id,
    title: p.title.bn,
    slug: p.slug,
    pricePoisha: minVariantPricePoisha(p),
    stock: p.variants.reduce((s, v) => s + v.stock, 0),
    status: p.status,
    variantCount: p.variants.length,
    publishAt: p.publishAt ?? null,
    categoryNameBn: p.categoryName?.bn ?? "",
    categoryNameEn: p.categoryName?.en ?? "",
    categoryIsActive: p.categoryIsActive !== false,
    brandName: p.brandName ?? null,
    imageCount: p.imageCount ?? 0,
    activeVariantCount: p.variants.filter((v) => v.isActive).length,
  };
}

/** Full variant payload for PATCH — update semantics replace the
 *  variant set by SKU, so every stored field is carried through and
 *  only the quick-edited field differs. Input comes from the by-id
 *  GET (costs masked to null for viewers without
 *  products.edit_cost_price — the PATCH route substitutes the
 *  existing costs server-side for those callers, ADV-27), never
 *  from the list rows. */
function toVariantInputs(product: CatalogProduct) {
  return product.variants.map((v) => ({
    attributes: v.attributes,
    sku: v.sku,
    barcode: v.barcode,
    pricePoisha: v.pricePoisha,
    compareAtPoisha: v.compareAtPoisha,
    costPoisha: v.costPoisha,
    stock: v.stock,
    imageUrl: v.imageUrl,
    isActive: v.isActive,
  }));
}

function pageList(current: number, last: number): (number | "…")[] {
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
  const pages = new Set(
    [1, 2, last - 1, last, current - 1, current, current + 1].filter((p) => p >= 1 && p <= last),
  );
  const sorted = [...pages].sort((a, b) => a - b);
  const out: (number | "…")[] = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) out.push("…");
    out.push(p);
    prev = p;
  }
  return out;
}

function SortTh({
  label,
  sortKey,
  sort,
  onSort,
  sortByTemplate,
}: {
  label: string;
  sortKey: ProductSortKey;
  sort: ProductSort | null;
  onSort: (key: ProductSortKey) => void;
  sortByTemplate: string;
}) {
  const active = sort?.key === sortKey;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
      className="px-4 py-3 text-caption font-semibold text-text-muted"
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        aria-label={interpolate(sortByTemplate, { label })}
        className={`flex items-center gap-1 transition duration-fast ease-smooth hover:text-primary-strong ${active ? "text-primary-strong" : ""}`}
      >
        {label}
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`h-3.5 w-3.5 ${active ? "" : "opacity-40"} ${active && sort.dir === "asc" ? "rotate-180" : ""}`}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
    </th>
  );
}

const cellInputCls =
  "tnum h-10 w-28 rounded-xl border border-primary bg-card px-2 text-sm shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15";

/** One URL param for the lazy state initialisers (perf wave,
 *  2026-12-06). Null on the server render, where the defaults apply
 *  exactly as before. */
function initialUrlParam(key: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(key);
}

export function ProductsTable({
  canDelete,
  canEdit,
  canCreate,
  brands,
}: {
  canDelete: boolean;
  canEdit: boolean;
  canCreate: boolean;
  brands: BrandOption[];
}) {
  const { locale } = useLocale();
  const s = pick(locale, PRODUCTS_STRINGS);
  const STATUS_META = statusMeta(s);
  const PICKER_COLUMNS = [
    { key: "price", label: s.colPriceFrom },
    { key: "stock", label: s.colStock },
    { key: "status", label: s.colStatus },
  ] as const;
  // Perf wave (2026-12-06): initial list state comes from the URL
  // synchronously (lazy initialisers), so the FIRST fetch already
  // carries the landed params — no default fetch + restore refetch.
  const [search, setSearch] = useState(() => initialUrlParam("q") ?? "");
  const [debouncedSearch, setDebouncedSearch] = useState(() => (initialUrlParam("q") ?? "").trim());
  const [status, setStatus] = useState<StatusFilter>(() => {
    const v = initialUrlParam("status");
    return v && (STATUS_FILTERS as readonly string[]).includes(v) ? (v as StatusFilter) : "ALL";
  });
  const [category, setCategory] = useState(() => initialUrlParam("category") ?? "");
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [page, setPage] = useState(() => {
    const n = Number(initialUrlParam("page"));
    return Number.isInteger(n) && n > 1 ? n : 1;
  });
  const [rows, setRows] = useState<ProductRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [counts, setCounts] = useState<Record<StatusFilter, number | null>>({
    ALL: null,
    ACTIVE: null,
    DRAFT: null,
    ARCHIVED: null,
  });
  const [sort, setSort] = useState<ProductSort | null>(null);
  const views = useSavedViews<ProductViewState>("products");
  const cols = useHiddenColumns("products", HIDEABLE_KEYS);

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkSummary, setBulkSummary] = useState<{ ok: number; failures: { id: string; title: string; message: string }[] } | null>(null);
  const [priceModal, setPriceModal] = useState(false);
  const [bulkPercent, setBulkPercent] = useState("");
  const [bulkReason, setBulkReason] = useState("");
  const [bulkModalError, setBulkModalError] = useState("");
  // Bulk brand assign: "" = nothing chosen yet, "__new__" reveals the
  // free-text name, "__clear__" removes the brand, anything else is an
  // existing brand's name (the editor's sentinel pattern).
  const [bulkBrandChoice, setBulkBrandChoice] = useState("");
  const [bulkBrandNewName, setBulkBrandNewName] = useState("");
  // Bulk category assign (L1-A, sibling of bulk brand): "" = nothing
  // chosen yet, anything else is a category slug from the filter list.
  const [bulkCategoryChoice, setBulkCategoryChoice] = useState("");
  const [deleteModal, setDeleteModal] = useState(false);
  const [bulkDeleteReason, setBulkDeleteReason] = useState("");
  const [bulkDeleteError, setBulkDeleteError] = useState("");

  const [notice, setNotice] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [editing, setEditing] = useState<{ id: string; field: "price" | "stock" } | null>(null);
  const [editProduct, setEditProduct] = useState<CatalogProduct | null>(null);
  const [editLoading, setEditLoading] = useState(false);
  const [draft, setDraft] = useState("");
  const [editReason, setEditReason] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState("");
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);
  const headerCheckboxRef = useRef<HTMLInputElement | null>(null);
  // Synchronous mirrors of the edit session: the stock input saves on
  // blur, and blur fires right after an Escape keydown — the ref lets
  // saveStock tell "cancelled" apart from "save me" without waiting
  // for state to settle, and editBusyRef blocks Enter+blur doubles.
  const editingRef = useRef<{ id: string; field: "price" | "stock" } | null>(null);
  const editBusyRef = useRef(false);

  const showActions = canDelete || canCreate;

  /* ------------------------------ data ------------------------------ */

  // Perf wave (2026-12-06): every load supersedes the previous one —
  // the in-flight request is aborted and its (late) response is
  // dropped by the sequence guard, so a slow earlier page can never
  // overwrite a newer one.
  const loadSeq = useRef(0);
  const loadAbort = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    loadAbort.current?.abort();
    const ctrl = new AbortController();
    loadAbort.current = ctrl;
    setLoading(true);
    setLoadError("");
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
        status,
        slim: "1",
      });
      if (debouncedSearch) params.set("q", debouncedSearch);
      if (category) params.set("category", category);
      // W5: no-store — a cached list GET after delete/edit showed the
      // stale row until manual reload.
      const res = await fetch(`/api/v1/admin/products?${params.toString()}`, { signal: ctrl.signal, cache: "no-store" });
      const body = (await res.json().catch(() => null)) as
        | { data?: SlimListProduct[]; meta?: { total: number }; error?: { code: string; message: string } }
        | null;
      if (seq !== loadSeq.current) return;
      if (!res.ok || !body?.data || !body.meta) {
        setLoadError(apiErrorText(body?.error, locale, `HTTP ${res.status}`));
        setRows([]);
        setTotal(0);
        return;
      }
      setRows(body.data.map(toRow));
      setTotal(body.meta.total);
    } catch {
      if (seq !== loadSeq.current) return; // superseded / aborted
      setLoadError(s.netError);
      setRows([]);
      setTotal(0);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [page, status, debouncedSearch, category]);

  useEffect(() => {
    void load();
  }, [load]);

  // If a mutation emptied the current page (e.g. last row of page 3
  // deleted), step back instead of stranding the user on a blank page.
  useEffect(() => {
    if (!loading && rows.length === 0 && total > 0 && page > 1) setPage((p) => p - 1);
  }, [loading, rows.length, total, page]);

  // Status-chip counts: ONE grouped count read (?counts=1),
  // honouring search + category (not the status filter) — the
  // numbers are the same per-status totals the old four pageSize=1
  // reads produced (perf wave, 2026-12-06).
  useEffect(() => {
    let alive = true;
    void (async () => {
      const empty: Record<StatusFilter, number | null> = {
        ALL: null,
        ACTIVE: null,
        DRAFT: null,
        ARCHIVED: null,
      };
      try {
        const params = new URLSearchParams({ counts: "1" });
        if (debouncedSearch) params.set("q", debouncedSearch);
        if (category) params.set("category", category);
        const res = await fetch(`/api/v1/admin/products?${params.toString()}`, { cache: "no-store" });
        const body = (await res.json().catch(() => null)) as
          | { data?: Record<StatusFilter, number> }
          | null;
        if (!alive) return;
        if (res.ok && body?.data) {
          setCounts({
            ALL: body.data.ALL ?? null,
            ACTIVE: body.data.ACTIVE ?? null,
            DRAFT: body.data.DRAFT ?? null,
            ARCHIVED: body.data.ARCHIVED ?? null,
          });
        } else {
          setCounts(empty);
        }
      } catch {
        if (alive) setCounts(empty);
      }
    })();
    return () => {
      alive = false;
    };
  }, [debouncedSearch, category]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/v1/admin/categories", { cache: "no-store" });
        const body = (await res.json().catch(() => null)) as
          | { data?: { categories?: { slug: string; nameBn: string; nameEn: string; isActive: boolean }[] } }
          | null;
        if (alive && res.ok && body?.data?.categories) {
          setCategories(body.data.categories.map((c) => ({ slug: c.slug, nameBn: c.nameBn, nameEn: c.nameEn, isActive: c.isActive !== false })));
        }
      } catch {
        // Category filter is best-effort — the list works without it.
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Debounced search -> server q, back to page 1, selection cleared.
  // The applied-value ref keeps the URL-initialised landing a no-op:
  // state already starts at the URL's search, so the timer must not
  // "apply" it again and reset a URL-given page back to 1.
  const appliedSearchRef = useRef(search);
  useEffect(() => {
    const t = setTimeout(() => {
      if (search === appliedSearchRef.current) return;
      appliedSearchRef.current = search;
      setDebouncedSearch(search.trim());
      setPage(1);
      setSelected(new Set());
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  /* Doc 35 wave 2: write the list state back to the URL so a refresh
   * or a shared link restores the exact view. history.replaceState
   * directly — no router navigation and no re-render, so the fetch
   * effects cannot loop on it. Params this table does not own are
   * preserved; default values are omitted. The first run is skipped:
   * on mount the URL is the SOURCE (the state initialisers above
   * already read it), not something to overwrite. */
  const urlSyncArmed = useRef(false);
  useEffect(() => {
    if (!urlSyncArmed.current) {
      urlSyncArmed.current = true;
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const put = (key: string, value: string | null) => {
      if (value) params.set(key, value);
      else params.delete(key);
    };
    put("q", debouncedSearch !== "" ? debouncedSearch : null);
    put("status", status !== "ALL" ? status : null);
    put("category", category !== "" ? category : null);
    put("page", page > 1 ? String(page) : null);
    const qs = params.toString();
    window.history.replaceState(
      null,
      "",
      qs ? `${window.location.pathname}?${qs}` : window.location.pathname,
    );
  }, [debouncedSearch, status, category, page]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const displayRows = useMemo(() => {
    if (!sort) return rows;
    const mul = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      if (sort.key === "title") return a.title.localeCompare(b.title) * mul;
      if (sort.key === "price") return (a.pricePoisha - b.pricePoisha) * mul;
      if (sort.key === "stock") return (a.stock - b.stock) * mul;
      return a.status.localeCompare(b.status) * mul;
    });
  }, [rows, sort]);

  /* --------------------------- view prefs --------------------------- */

  function toggleSort(key: ProductSortKey) {
    setSort((prev) => {
      if (prev?.key !== key) return { key, dir: key === "title" || key === "status" ? "asc" : "desc" };
      return { key, dir: prev.dir === "asc" ? "desc" : "asc" };
    });
  }

  function applyView(view: SavedView<ProductViewState>) {
    const s = view.state;
    setSearch(typeof s?.search === "string" ? s.search : "");
    setStatus(
      s && (STATUS_FILTERS as readonly string[]).includes(s.status) ? (s.status as StatusFilter) : "ALL",
    );
    setCategory(typeof s?.category === "string" ? s.category : "");
    const savedSort = s?.sort;
    setSort(
      savedSort && (["title", "price", "stock", "status"] as string[]).includes(savedSort.key)
        ? { key: savedSort.key, dir: savedSort.dir === "asc" ? "asc" : "desc" }
        : null,
    );
    setPage(1);
    setSelected(new Set());
  }

  function changeStatus(s: StatusFilter) {
    setStatus(s);
    setPage(1);
    setSelected(new Set());
    setBulkSummary(null);
  }

  function changeCategory(slug: string) {
    setCategory(slug);
    setPage(1);
    setSelected(new Set());
    setBulkSummary(null);
  }

  /* ---------------------------- selection ---------------------------- */

  const allPageSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const somePageSelected = rows.some((r) => selected.has(r.id));
  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = somePageSelected && !allPageSelected;
    }
  }, [somePageSelected, allPageSelected]);

  function toggleRow(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function togglePage(checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const r of rows) {
        if (checked) next.add(r.id);
        else next.delete(r.id);
      }
      return next;
    });
  }

  /* ------------------------------ bulk ------------------------------ */

  async function callBulk(payload: Record<string, unknown>) {
    if (bulkBusy) return;
    setBulkBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/admin/products/bulk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as
        | {
            data?: { succeeded: number; results: BulkResultItem[] };
            error?: { code: string; message: string };
          }
        | null;
      if (!res.ok || !body?.data) {
        setNotice({
          tone: "error",
          text: apiErrorText(body?.error, locale, `HTTP ${res.status}`),
        });
        return;
      }
      const titleById = new Map(rows.map((r) => [r.id, r.title]));
      const failures = body.data.results
        .filter((r) => !r.ok)
        .map((r) => ({
          id: r.id,
          title: titleById.get(r.id) ?? r.id,
          message: `${r.code ?? "ERROR"}: ${r.message ?? ""}`,
        }));
      setBulkSummary({ ok: body.data.succeeded, failures });
      setSelected(new Set());
      void load();
    } catch {
      setNotice({ tone: "error", text: s.netError });
    } finally {
      setBulkBusy(false);
    }
  }

  function confirmBulkPrice() {
    const percent = Number(bulkPercent);
    if (bulkPercent.trim() === "" || !Number.isFinite(percent) || percent <= -100 || percent > 1000) {
      setBulkModalError(s.percentInvalid);
      return;
    }
    if (bulkReason.trim() === "") {
      setBulkModalError(s.priceReasonRequired);
      return;
    }
    setPriceModal(false);
    setBulkModalError("");
    void callBulk({
      ids: [...selected],
      action: "price-adjust",
      percent,
      reason: bulkReason.trim(),
    });
    setBulkPercent("");
    setBulkReason("");
  }

  function confirmBulkDelete() {
    if (bulkDeleteReason.trim() === "") {
      setBulkDeleteError(s.deleteReasonRequired);
      return;
    }
    setDeleteModal(false);
    setBulkDeleteError("");
    void callBulk({ ids: [...selected], action: "delete", reason: bulkDeleteReason.trim() });
    setBulkDeleteReason("");
  }

  function applyBulkBrand() {
    // null clears the brand; a name is find-or-created server-side.
    const brandName =
      bulkBrandChoice === "__clear__"
        ? null
        : bulkBrandChoice === "__new__"
          ? bulkBrandNewName.trim()
          : bulkBrandChoice;
    if (brandName === "") return; // nothing chosen / blank new name
    void callBulk({ ids: [...selected], action: "brand", brandName });
    setBulkBrandChoice("");
    setBulkBrandNewName("");
  }

  function applyBulkCategory() {
    if (bulkCategoryChoice === "") return;
    void callBulk({ ids: [...selected], action: "category", categorySlug: bulkCategoryChoice });
  }

  /* ---------------------------- quick edit ---------------------------- */

  async function fetchFullProduct(id: string): Promise<CatalogProduct | null> {
    try {
      const res = await fetch(`/api/v1/admin/products/${encodeURIComponent(id)}`, { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as { data?: CatalogProduct } | null;
      return res.ok && body?.data ? body.data : null;
    } catch {
      return null;
    }
  }

  async function patchProduct(
    id: string,
    payload: Record<string, unknown>,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      const res = await fetch(`/api/v1/admin/products/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as
        | { error?: { code: string; message: string } }
        | null;
      if (res.ok) return { ok: true };
      return {
        ok: false,
        message: apiErrorText(body?.error, locale, `HTTP ${res.status}`),
      };
    } catch {
      return { ok: false, message: s.netError };
    }
  }

  async function startEdit(row: ProductRow, field: "price" | "stock") {
    editingRef.current = { id: row.id, field };
    setEditing({ id: row.id, field });
    setEditError("");
    setEditReason("");
    setEditProduct(null);
    if (field === "stock") {
      setDraft(String(row.stock));
      return;
    }
    // Price edits the FIRST variant (the editor's first row) — the
    // list cell shows the MINIMUM price, which may belong to another
    // variant, so prefill from a fresh full read, not from the row.
    setDraft("");
    setEditLoading(true);
    const full = await fetchFullProduct(row.id);
    setEditLoading(false);
    if (!full || full.variants.length === 0) {
      editingRef.current = null;
      setEditing(null);
      setNotice({ tone: "error", text: s.priceLoadFail });
      return;
    }
    setEditProduct(full);
    const base = full.variants[0];
    setDraft(
      base.pricePoisha % 100 === 0
        ? String(base.pricePoisha / 100)
        : (base.pricePoisha / 100).toFixed(2),
    );
  }

  function cancelEdit() {
    editingRef.current = null;
    setEditing(null);
    setEditProduct(null);
    setEditError("");
    setEditReason("");
  }

  async function savePrice(row: ProductRow) {
    if (editBusyRef.current) return;
    const session = editingRef.current;
    if (!session || session.id !== row.id || session.field !== "price") return;
    if (!editProduct || editProduct.variants.length === 0) return;
    const raw = draft.trim();
    const taka = Number(raw);
    if (raw === "" || !Number.isFinite(taka) || taka < 0) {
      setEditError(s.priceInvalid);
      return;
    }
    const poisha = Math.round(taka * 100);
    const variants = toVariantInputs(editProduct);
    if (variants[0].pricePoisha === poisha) {
      cancelEdit();
      return;
    }
    if (editReason.trim() === "") {
      // Mirror the editor: a price change cannot save without the
      // audited reason — the inline prompt row below collects it.
      setEditError(s.priceReasonSave);
      reasonRef.current?.focus();
      return;
    }
    variants[0].pricePoisha = poisha;
    editBusyRef.current = true;
    setEditBusy(true);
    setEditError("");
    const result = await patchProduct(row.id, { variants, reason: editReason.trim() });
    editBusyRef.current = false;
    setEditBusy(false);
    if (!result.ok) {
      setEditError(result.message);
      return;
    }
    cancelEdit();
    void load();
  }

  async function saveStock(row: ProductRow) {
    if (editBusyRef.current) return;
    // Blur-after-Escape lands here with a stale closure — the ref is
    // the source of truth for "this edit session is still live".
    const session = editingRef.current;
    if (!session || session.id !== row.id || session.field !== "stock") return;
    const raw = draft.trim();
    const next = Number(raw);
    if (raw === "" || !Number.isInteger(next) || next < 0) {
      setEditError(s.stockInvalid);
      return;
    }
    editBusyRef.current = true;
    setEditBusy(true);
    setEditError("");
    try {
      const full = await fetchFullProduct(row.id);
      if (!full || full.variants.length === 0) {
        setEditError(s.priceLoadFail);
        return;
      }
      const oldTotal = full.variants.reduce((s, v) => s + v.stock, 0);
      if (next === oldTotal) {
        cancelEdit();
        return;
      }
      // The cell edits the TOTAL: the delta lands on the first variant
      // (single-variant products — the common case — are exact). If
      // the first variant cannot absorb a decrease, refuse honestly
      // and point at the editor instead of inventing a rule.
      const delta = next - oldTotal;
      const variants = toVariantInputs(full);
      if (variants[0].stock + delta < 0) {
        setEditError(s.stockDecreaseError);
        return;
      }
      variants[0].stock += delta;
      const result = await patchProduct(row.id, { variants });
      if (!result.ok) {
        setEditError(result.message);
        return;
      }
      cancelEdit();
      void load();
    } finally {
      editBusyRef.current = false;
      setEditBusy(false);
    }
  }

  async function quickStatus(row: ProductRow, next: string) {
    if (next === row.status || statusBusyId) return;
    setStatusBusyId(row.id);
    setNotice(null);
    const result = await patchProduct(row.id, { status: next });
    setStatusBusyId(null);
    if (!result.ok) setNotice({ tone: "error", text: result.message });
    void load();
  }

  /* ------------------------- shared cell bits ------------------------ */

  const colSpan =
    2 + PICKER_COLUMNS.filter((c) => cols.isVisible(c.key)).length + (showActions ? 1 : 0);

  function renderPriceCell(row: ProductRow) {
    const isEditing = editing?.id === row.id && editing.field === "price";
    if (isEditing) {
      return (
        <span className="inline-flex items-center gap-1.5">
          <span className="text-text-subtle">৳</span>
          <input
            autoFocus
            value={draft}
            disabled={editLoading || editBusy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (editReason.trim() === "") {
                  setEditError(s.priceReasonInline);
                  reasonRef.current?.focus();
                } else void savePrice(row);
              }
              if (e.key === "Escape") cancelEdit();
            }}
            inputMode="decimal"
            aria-label={interpolate(s.priceAria, { title: row.title })}
            className={cellInputCls}
          />
          {editLoading ? <span className="text-caption text-text-subtle">{s.loadingEllipsis}</span> : null}
        </span>
      );
    }
    if (!canEdit) {
      return <span className="tnum font-semibold">{formatBdt(row.pricePoisha)}</span>;
    }
    return (
      <span className="inline-flex flex-col">
        <button
          type="button"
          onClick={() => void startEdit(row, "price")}
          title={s.priceQuickTitle}
          className="tnum rounded px-1 py-0.5 text-left font-semibold transition duration-fast ease-smooth hover:bg-brand-soft hover:text-primary-strong"
        >
          {formatBdt(row.pricePoisha)}
        </button>
        {row.variantCount > 1 ? (
          <span className="px-1 text-caption text-text-subtle">{s.priceMinNote}</span>
        ) : null}
      </span>
    );
  }

  function renderStockCell(row: ProductRow) {
    const isEditing = editing?.id === row.id && editing.field === "stock";
    if (isEditing) {
      return (
        <input
          autoFocus
          value={draft}
          disabled={editBusy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void saveStock(row);
            }
            if (e.key === "Escape") cancelEdit();
          }}
          onBlur={() => {
            if (!editBusy) void saveStock(row);
          }}
          inputMode="numeric"
          aria-label={interpolate(s.stockAria, { title: row.title })}
          className={cellInputCls}
        />
      );
    }
    const stockLabel = (
      <>
        <span className={`tnum ${row.stock <= 0 ? "font-semibold text-danger" : ""}`}>
          {row.stock}
        </span>
        {row.stock <= 0 ? <span className="ml-1.5 text-caption text-danger">{s.outOfStock}</span> : null}
      </>
    );
    if (!canEdit) return stockLabel;
    return (
      <button
        type="button"
        onClick={() => void startEdit(row, "stock")}
        title={s.stockQuickTitle}
        className="rounded px-1 py-0.5 text-left transition duration-fast ease-smooth hover:bg-brand-soft"
      >
        {stockLabel}
      </button>
    );
  }

  function renderStatusCell(row: ProductRow) {
    const meta = STATUS_META[row.status] ?? { label: row.status, tone: "neutral" as const };
    if (!canEdit) return <Badge tone={meta.tone}>{meta.label}</Badge>;
    return (
      <select
        value={row.status}
        disabled={statusBusyId === row.id}
        onChange={(e) => void quickStatus(row, e.target.value)}
        aria-label={interpolate(s.statusAria, { title: row.title })}
        className="h-10 rounded-xl border border-border bg-card shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15 px-2 text-small font-semibold disabled:opacity-50"
      >
        {PRODUCT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {STATUS_META[s].label}
          </option>
        ))}
      </select>
    );
  }

  function renderReasonRow(row: ProductRow) {
    if (!(editing?.id === row.id && editing.field === "price")) return null;
    return (
      <div className="rounded-2xl border border-primary bg-brand-soft/60 p-3">
        <label className="block text-small font-medium">
          {s.reasonLabel}{" "}
          <span className="text-text-subtle">{s.reasonNote}</span>
        </label>
        <textarea
          ref={reasonRef}
          value={editReason}
          onChange={(e) => setEditReason(e.target.value)}
          rows={2}
          placeholder={s.reasonPhSupplier}
          className="mt-1.5 w-full rounded-xl border border-border bg-card shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15 px-3 py-2 text-sm"
        />
        {editError ? (
          <p role="alert" className="mt-2 rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
            {editError}
          </p>
        ) : null}
        <div className="mt-2.5 flex gap-2">
          <button
            type="button"
            onClick={() => void savePrice(row)}
            disabled={editBusy || editLoading}
            className="inline-flex min-h-[44px] items-center rounded-xl bg-primary-strong px-4 text-small font-semibold text-white shadow-md transition duration-fast ease-smooth hover:brightness-105 disabled:opacity-50"
          >
            {editBusy ? s.saving : s.savePrice}
          </button>
          <button
            type="button"
            onClick={cancelEdit}
            disabled={editBusy}
            className="inline-flex min-h-[44px] items-center rounded-xl border border-border bg-card px-4 text-small font-semibold shadow-xs transition duration-fast ease-smooth hover:border-primary disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          >
            {s.cancelBtn}
          </button>
        </div>
      </div>
    );
  }

  /** L1-A: why this product may be invisible/unbuyable in the store,
   *  in plain words under the title — the gates that used to be
   *  silent (draft/archived, future publishAt, disabled category,
   *  no image, no active variant). */
  function renderRowMeta(row: ProductRow) {
    const hints: string[] = [];
    if (row.status !== "ACTIVE") hints.push(s.hintNotLive);
    else if (row.publishAt && new Date(row.publishAt).getTime() > Date.now()) hints.push(s.hintScheduled);
    if (!row.categoryIsActive) hints.push(s.hintCategoryInactive);
    if (row.imageCount === 0) hints.push(s.hintNoImage);
    if (row.activeVariantCount === 0) hints.push(s.hintNoActiveVariant);
    const categoryName = locale === "en" ? row.categoryNameEn : row.categoryNameBn;
    return (
      <>
        <span className="mt-0.5 block text-caption text-text-subtle">
          {categoryName}
          {row.categoryIsActive ? "" : s.catInactiveSuffix}
          {" · "}
          {row.brandName ?? s.rowNoBrand}
        </span>
        {hints.length > 0 ? (
          <span className="mt-1.5 flex flex-wrap gap-1">
            {hints.map((h) => (
              <span
                key={h}
                className="inline-flex items-center rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium leading-snug text-warning-solid ring-1 ring-inset ring-warning-solid/25"
              >
                {h}
              </span>
            ))}
          </span>
        ) : null}
      </>
    );
  }

  function renderRowActions(row: ProductRow) {
    if (!showActions) return null;
    return (
      <span className="inline-flex items-start justify-end gap-1">
        {canCreate ? (
          <DuplicateProductButton productId={row.id} productTitle={row.title} onDuplicated={() => void load()} />
        ) : null}
        {canDelete ? (
          <DeleteProductButton productId={row.id} productTitle={row.title} onDeleted={() => void load()} />
        ) : null}
      </span>
    );
  }

  /* ------------------------------ render ----------------------------- */

  const statusAllLabel = s.statusAll;
  const filtersActive = debouncedSearch !== "" || status !== "ALL" || category !== "";
  const catalogEmpty = !loading && !loadError && total === 0 && counts.ALL === 0 && !filtersActive;

  return (
    <>
      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-text-subtle">
              <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
            </svg>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={s.searchPh}
              aria-label={s.searchAria}
              className="h-12 w-full rounded-xl border border-border bg-card pl-10 pr-3 text-base shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15 hover:border-primary sm:text-sm"
            />
          </div>
          <select
            value={category}
            onChange={(e) => changeCategory(e.target.value)}
            aria-label={s.catFilterAria}
            className="h-12 max-w-[220px] rounded-xl border border-border bg-card px-2.5 text-sm shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15 hover:border-primary"
          >
            <option value="">{s.allCategories}</option>
            {categories.map((c) => (
              <option key={c.slug} value={c.slug}>
                {locale === "en" ? c.nameEn : c.nameBn}
                {c.isActive ? "" : s.catInactiveSuffix}
              </option>
            ))}
          </select>
          <span className="ml-auto">
            <ColumnPicker
              columns={PICKER_COLUMNS}
              hidden={cols.hidden}
              onToggle={cols.toggleColumn}
              ready={cols.ready}
            />
          </span>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {STATUS_FILTERS.map((s) => {
            const label = s === "ALL" ? statusAllLabel : (STATUS_META[s]?.label ?? s);
            const active = status === s;
            const dotCls =
              s === "ACTIVE"
                ? "bg-emerald-500"
                : s === "DRAFT"
                  ? "bg-amber-500"
                  : s === "ARCHIVED"
                    ? "bg-slate-400"
                    : "";
            return (
              <button
                key={s}
                type="button"
                onClick={() => changeStatus(s)}
                aria-pressed={active}
                className={`flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 text-caption font-semibold transition duration-fast ease-smooth ${
                  active ? "bg-primary-strong text-white shadow-md" : "border border-border bg-card text-text-muted hover:border-primary hover:text-primary-strong"
                }`}
              >
                {dotCls ? (
                  <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${active ? "bg-white/80" : dotCls}`} />
                ) : null}
                {label}
                <span className={`tnum ${active ? "text-white/85" : "text-text-subtle"}`}>
                  {counts[s] ?? "…"}
                </span>
              </button>
            );
          })}
          <span className="ml-auto rounded-full bg-brand-soft px-3 py-1.5 text-caption font-semibold text-brand-ink">
            {loading ? s.loadingEllipsis : interpolate(s.totalLine, { total, page, pages: totalPages })}
          </span>
        </div>
        <div className="mt-3 border-t border-border pt-3">
          <SavedViewsBar<ProductViewState>
            views={views.views}
            ready={views.ready}
            currentState={{ search, status, sort, category }}
            onApply={applyView}
            onSave={views.saveView}
            onDelete={views.deleteView}
          />
        </div>
        <p className="mt-2 text-caption leading-relaxed text-text-subtle">{pick(locale, ADMIN_STRINGS).tpStorageNote}</p>
      </Card>

      {selected.size > 0 ? (
        <div className="anim-fade-in sticky top-2 z-20 mb-4 flex flex-wrap items-center gap-2 rounded-2xl border border-primary bg-brand-soft/90 px-4 py-3 shadow-lift backdrop-blur">
          <span className="brand-gradient inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-small font-semibold text-white shadow-md">
            {interpolate(s.selectedCount, { count: selected.size })}
          </span>
          {canEdit ? (
            <>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void callBulk({ ids: [...selected], action: "status", status: "ACTIVE" })}
                className="inline-flex min-h-[44px] items-center rounded-xl bg-success-solid px-3.5 text-small font-semibold text-white shadow-md transition motion-fast hover:brightness-105 disabled:opacity-50 dark:bg-emerald-700"
              >
                {s.bulkActivate}
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void callBulk({ ids: [...selected], action: "status", status: "DRAFT" })}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-border bg-card px-3.5 text-small font-semibold shadow-xs transition duration-fast ease-smooth hover:border-primary disabled:opacity-50"
              >
                {s.bulkDraft}
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void callBulk({ ids: [...selected], action: "status", status: "ARCHIVED" })}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-border bg-card px-3.5 text-small font-semibold shadow-xs transition duration-fast ease-smooth hover:border-primary disabled:opacity-50"
              >
                {s.bulkArchive}
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => {
                  setBulkModalError("");
                  setPriceModal(true);
                }}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-border bg-card px-3.5 text-small font-semibold shadow-xs transition duration-fast ease-smooth hover:border-primary disabled:opacity-50"
              >
                {s.bulkPriceAdjust}
              </button>
              <span className="inline-flex flex-wrap items-center gap-2">
                <select
                  value={bulkBrandChoice}
                  disabled={bulkBusy}
                  onChange={(e) => setBulkBrandChoice(e.target.value)}
                  aria-label={s.bulkBrand}
                  className="h-11 max-w-[220px] rounded-xl border border-border bg-card px-2.5 text-small font-semibold shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15 hover:border-primary disabled:opacity-50"
                >
                  <option value="">{s.bulkBrandPlaceholder}</option>
                  {brands.map((b) => (
                    <option key={b.slug} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                  <option value="__new__">{s.bulkBrandNew}</option>
                  <option value="__clear__">{s.bulkBrandClear}</option>
                </select>
                {bulkBrandChoice === "__new__" ? (
                  <input
                    autoFocus
                    value={bulkBrandNewName}
                    disabled={bulkBusy}
                    onChange={(e) => setBulkBrandNewName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyBulkBrand();
                      }
                    }}
                    placeholder={s.bulkBrandNewPh}
                    aria-label={s.bulkBrandNew}
                    maxLength={128}
                    className="h-11 w-52 max-w-full rounded-xl border border-border bg-card px-3 text-small shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15 hover:border-primary disabled:opacity-50"
                  />
                ) : null}
                <button
                  type="button"
                  disabled={
                    bulkBusy ||
                    bulkBrandChoice === "" ||
                    (bulkBrandChoice === "__new__" && bulkBrandNewName.trim() === "")
                  }
                  onClick={applyBulkBrand}
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-border bg-card px-3.5 text-small font-semibold shadow-xs transition duration-fast ease-smooth hover:border-primary disabled:opacity-50"
                >
                  {s.bulkBrandApply}
                </button>
              </span>
              <span className="inline-flex flex-wrap items-center gap-2">
                <select
                  value={bulkCategoryChoice}
                  disabled={bulkBusy}
                  onChange={(e) => setBulkCategoryChoice(e.target.value)}
                  aria-label={s.bulkCategory}
                  className="h-11 max-w-[220px] rounded-xl border border-border bg-card px-2.5 text-small font-semibold shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15 hover:border-primary disabled:opacity-50"
                >
                  <option value="">{s.bulkCategoryPlaceholder}</option>
                  {categories.map((c) => (
                    <option key={c.slug} value={c.slug}>
                      {locale === "en" ? c.nameEn : c.nameBn}
                      {c.isActive ? "" : s.catInactiveSuffix}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={bulkBusy || bulkCategoryChoice === ""}
                  onClick={applyBulkCategory}
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-border bg-card px-3.5 text-small font-semibold shadow-xs transition duration-fast ease-smooth hover:border-primary disabled:opacity-50"
                >
                  {s.bulkCategoryApply}
                </button>
              </span>
            </>
          ) : null}
          {canDelete ? (
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => {
                setBulkDeleteError("");
                setDeleteModal(true);
              }}
              className="inline-flex min-h-[44px] items-center rounded-xl px-3.5 text-small font-semibold text-danger transition duration-fast ease-smooth hover:bg-danger-soft disabled:opacity-50"
            >
              {s.bulkDelete}
            </button>
          ) : null}
          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => {
              setSelected(new Set());
              setBulkBrandChoice("");
              setBulkBrandNewName("");
              setBulkCategoryChoice("");
            }}
            className="ml-auto inline-flex min-h-[44px] items-center rounded-xl px-3.5 text-small font-semibold text-text-muted transition duration-fast ease-smooth hover:text-text-main disabled:opacity-50"
          >
            {s.bulkClear}
          </button>
          {bulkBusy ? <span className="text-small text-text-muted">{s.bulkProcessing}</span> : null}
        </div>
      ) : null}

      {bulkSummary ? (
        <div
          role="status"
          className={`mb-4 rounded-2xl border px-4 py-3 shadow-xs ${
            bulkSummary.failures.length === 0
              ? "border-success-solid/25 bg-success-soft"
              : "border-warning-solid/25 bg-warning-soft"
          }`}
        >
          <p className="text-small font-semibold">
            {interpolate(s.bulkSummary, {
              ok: bulkSummary.ok,
              failPart: bulkSummary.failures.length > 0 ? interpolate(s.bulkSummaryFailPart, { count: bulkSummary.failures.length }) : "",
            })}
          </p>
          {bulkSummary.failures.length > 0 ? (
            <ul className="mt-1.5 list-inside list-disc space-y-0.5 text-small text-danger">
              {bulkSummary.failures.map((f) => (
                <li key={f.id}>
                  {f.title} — {f.message}
                </li>
              ))}
            </ul>
          ) : null}
          <button
            type="button"
            onClick={() => setBulkSummary(null)}
            className="mt-2 text-caption font-semibold text-text-muted underline-offset-2 hover:underline"
          >
            {s.bulkClose}
          </button>
        </div>
      ) : null}

      {notice ? (
        <p
          role="alert"
          className={`anim-fade-in mb-4 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-small font-medium shadow-xs ${
            notice.tone === "error"
              ? "border-danger/25 bg-danger-soft text-danger"
              : "border-success-solid/25 bg-success-soft text-success-solid"
          }`}
        >
          <span aria-hidden="true" className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${notice.tone === "error" ? "bg-danger" : "bg-success-solid"}`} />
          {notice.text}
        </p>
      ) : null}

      {loadError ? (
        <div className="anim-rise rounded-2xl border border-border/60 bg-card px-6 py-14 text-center shadow-xs">
          <span aria-hidden="true" className="mx-auto flex h-[72px] w-[72px] items-center justify-center rounded-full bg-danger-soft text-danger shadow-xs">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-8 w-8">
              <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
              <path d="M12 9v4" />
              <path d="M12 17h.01" />
            </svg>
          </span>
          <h2 className="mt-4 font-display text-h3">{s.loadErrorTitle}</h2>
          <p className="mx-auto mt-1 max-w-md text-small leading-relaxed text-danger">{loadError}</p>
          <Button variant="outline" className="mt-5" onClick={() => void load()}>
            {s.retry}
          </Button>
        </div>
      ) : catalogEmpty ? (
        <EmptyState title={s.emptyTitle} description={s.emptyDesc}>
          <div className="mt-5">
            <Link
              href="/admin/products/new"
              className="brand-gradient inline-flex min-h-[44px] items-center justify-center rounded-xl px-4 text-sm font-semibold text-white shadow-md transition duration-fast ease-smooth hover:shadow-lift hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              {s.emptyAdd}
            </Link>
          </div>
        </EmptyState>
      ) : !loading && rows.length === 0 ? (
        <EmptyState title={s.noResultsTitle} description={s.noResultsDesc}>
          <div className="mt-5">
            <Button
              variant="outline"
              onClick={() => {
                changeStatus("ALL");
                setSearch("");
                changeCategory("");
              }}
            >
              {s.clearFilters}
            </Button>
          </div>
        </EmptyState>
      ) : loading && rows.length === 0 ? (
        <DataTableSkeleton columns={5} rows={8} />
      ) : (
        <>
          {/* Desktop table — hidden under md (card list below takes over). */}
          <div className="hidden overflow-x-auto rounded-2xl border border-border/60 bg-card shadow-xs md:block">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead>
                <tr className="bg-surface-2 text-left [&>th]:border-b [&>th]:border-border">
                  <th scope="col" className="w-10 px-3 py-3">
                    <input
                      ref={headerCheckboxRef}
                      type="checkbox"
                      checked={allPageSelected}
                      onChange={(e) => togglePage(e.target.checked)}
                      aria-label={s.selectPageAria}
                      className="h-5 w-5 rounded accent-primary"
                    />
                  </th>
                  <SortTh label={s.colProduct} sortKey="title" sort={sort} onSort={toggleSort} sortByTemplate={s.sortByAria} />
                  {cols.isVisible("price") ? (
                    <SortTh label={s.colPriceFrom} sortKey="price" sort={sort} onSort={toggleSort} sortByTemplate={s.sortByAria} />
                  ) : null}
                  {cols.isVisible("stock") ? (
                    <SortTh label={s.colStock} sortKey="stock" sort={sort} onSort={toggleSort} sortByTemplate={s.sortByAria} />
                  ) : null}
                  {cols.isVisible("status") ? (
                    <SortTh label={s.colStatus} sortKey="status" sort={sort} onSort={toggleSort} sortByTemplate={s.sortByAria} />
                  ) : null}
                  {showActions && (
                    <th scope="col" className="px-4 py-3 text-right text-caption font-semibold text-text-muted">{s.colActions}</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {displayRows.map((p) => (
                  <Fragment key={p.id}>
                    <tr
                      aria-selected={selected.has(p.id) || undefined}
                      className={`border-t border-border/60 transition duration-fast ease-smooth first:border-t-0 hover:bg-brand-soft/60 ${
                        selected.has(p.id) ? "bg-brand-soft" : ""
                      }`}
                    >
                      <td className="px-3 py-3 align-top">
                        <input
                          type="checkbox"
                          checked={selected.has(p.id)}
                          onChange={(e) => toggleRow(p.id, e.target.checked)}
                          aria-label={interpolate(s.selectRowAria, { title: p.title })}
                          className="h-5 w-5 rounded accent-primary"
                        />
                      </td>
                      <td className="min-w-0 px-4 py-3 align-top">
                        <Link
                          href={`/admin/products/${p.id}`}
                          className="block break-words font-medium leading-snug text-primary-strong underline-offset-2 transition duration-fast ease-smooth [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                        >
                          {p.title}
                        </Link>
                        <Link
                          href={`/admin/products/${p.id}`}
                          className="font-mono text-caption text-text-subtle underline-offset-2 transition duration-fast ease-smooth hover:text-primary-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                        >
                          /{p.slug}
                        </Link>
                        {renderRowMeta(p)}
                      </td>
                      {cols.isVisible("price") ? (
                        <td className="px-4 py-3 align-top">{renderPriceCell(p)}</td>
                      ) : null}
                      {cols.isVisible("stock") ? (
                        <td className="px-4 py-3 align-top">{renderStockCell(p)}</td>
                      ) : null}
                      {cols.isVisible("status") ? (
                        <td className="px-4 py-3 align-top">{renderStatusCell(p)}</td>
                      ) : null}
                      {showActions && (
                        <td className="px-4 py-3 text-right align-top">{renderRowActions(p)}</td>
                      )}
                    </tr>
                    {editing?.id === p.id && editing.field === "price" ? (
                      <tr className="border-t border-border bg-surface-2/50">
                        <td colSpan={colSpan} className="px-4 py-3">
                          {renderReasonRow(p)}
                        </td>
                      </tr>
                    ) : null}
                    {editing?.id === p.id && editing.field === "stock" && editError ? (
                      <tr className="border-t border-border bg-surface-2/50">
                        <td colSpan={colSpan} className="px-4 py-3">
                          <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
                            {editError}
                          </p>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile card list (under md) — always shows every field;
           *  column choices above apply to the desktop table only. */}
          <div className="space-y-3 md:hidden">
            {displayRows.map((p) => (
              <article
                key={p.id}
                className={`rounded-2xl border bg-card p-4 shadow-xs ${
                  selected.has(p.id) ? "border-primary ring-1 ring-primary/30" : "border-border/60"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={selected.has(p.id)}
                      onChange={(e) => toggleRow(p.id, e.target.checked)}
                      aria-label={interpolate(s.selectRowAria, { title: p.title })}
                      className="mt-0.5 h-5 w-5 shrink-0 rounded accent-primary"
                    />
                    <div className="min-w-0">
                      <Link
                        href={`/admin/products/${p.id}`}
                        className="block break-words font-medium leading-snug text-primary-strong underline-offset-2 [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                      >
                        {p.title}
                      </Link>
                      <Link
                        href={`/admin/products/${p.id}`}
                        className="mt-0.5 block font-mono text-caption text-text-subtle underline-offset-2 hover:text-primary-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                      >
                        /{p.slug}
                      </Link>
                      {renderRowMeta(p)}
                    </div>
                  </div>
                  {renderStatusCell(p)}
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2.5 text-small">
                  <span className="rounded-xl bg-surface-2 px-3 py-2.5">
                    <span className="mb-0.5 block text-caption font-medium text-text-subtle">{s.colPriceFrom}</span>
                    {renderPriceCell(p)}
                  </span>
                  <span className="rounded-xl bg-surface-2 px-3 py-2.5">
                    <span className="mb-0.5 block text-caption font-medium text-text-subtle">{s.colStock}</span>
                    {renderStockCell(p)}
                  </span>
                </div>
                {showActions ? (
                  <div className="mt-3 flex items-center justify-end gap-1 border-t border-border/70 pt-2">
                    {renderRowActions(p)}
                  </div>
                ) : null}
                {editing?.id === p.id && editing.field === "price" ? (
                  <div className="mt-3">{renderReasonRow(p)}</div>
                ) : null}
                {editing?.id === p.id && editing.field === "stock" && editError ? (
                  <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
                    {editError}
                  </p>
                ) : null}
              </article>
            ))}
          </div>

          {/* Pager */}
          <nav aria-label={s.pagerAria} className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <span className="text-caption text-text-muted">
              {interpolate(s.pagerSummary, { total, shown: rows.length, page, pages: totalPages })}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-border bg-card px-3.5 text-small font-semibold shadow-xs transition duration-fast ease-smooth hover:border-primary hover:text-primary-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                {s.prevPage}
              </button>
              {pageList(page, totalPages).map((n, i) =>
                n === "…" ? (
                  <span key={`gap-${i}`} className="px-1 text-text-subtle">
                    …
                  </span>
                ) : (
                  <button
                    key={n}
                    type="button"
                    disabled={loading}
                    onClick={() => setPage(n)}
                    aria-current={n === page ? "page" : undefined}
                    className={`tnum inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl px-2 text-small font-semibold transition duration-fast ease-smooth disabled:opacity-50 ${
                      n === page
                        ? "bg-primary-strong text-white shadow-md"
                        : "border border-border bg-card shadow-xs hover:border-primary hover:text-primary-strong"
                    }`}
                  >
                    {n}
                  </button>
                ),
              )}
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-border bg-card px-3.5 text-small font-semibold shadow-xs transition duration-fast ease-smooth hover:border-primary hover:text-primary-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                {s.nextPage}
              </button>
            </div>
          </nav>
        </>
      )}

      {/* Bulk price-adjust modal — percent + the audited reason the
       *  service's price-change rule demands. */}
      <Modal
        open={priceModal}
        onClose={() => {
          if (!bulkBusy) setPriceModal(false);
        }}
        title={s.bulkPriceTitle}
        onConfirm={confirmBulkPrice}
        confirmLoading={bulkBusy}
        confirmLabel={s.saving}
      >
        <p className="text-small leading-relaxed">
          {interpolate(s.bulkPriceBody, { count: selected.size })}
        </p>
        <label className="mb-1.5 mt-4 block text-small font-medium" htmlFor="bulk-percent">
          {s.percentLabel}
        </label>
        <input
          id="bulk-percent"
          value={bulkPercent}
          onChange={(e) => setBulkPercent(e.target.value)}
          inputMode="decimal"
          placeholder="10"
          className="h-11 w-full rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15"
        />
        <label className="mb-1.5 mt-4 block text-small font-medium" htmlFor="bulk-price-reason">
          {s.bulkReasonLabel} <span className="text-text-subtle">{s.bulkReasonNote}</span>
        </label>
        <input
          id="bulk-price-reason"
          value={bulkReason}
          onChange={(e) => setBulkReason(e.target.value)}
          placeholder={s.reasonPhSupplier}
          className="h-11 w-full rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15"
        />
        {bulkModalError ? (
          <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
            {bulkModalError}
          </p>
        ) : null}
      </Modal>

      {/* Bulk delete modal — reason required, same rule as single delete. */}
      <Modal
        open={deleteModal}
        onClose={() => {
          if (!bulkBusy) setDeleteModal(false);
        }}
        title={s.bulkDeleteTitle}
        onConfirm={confirmBulkDelete}
        confirmLoading={bulkBusy}
        confirmLabel={s.deleting}
      >
        <p className="text-small leading-relaxed">
          {interpolate(s.bulkDeleteBody, { count: selected.size })}
        </p>
        <label className="mb-1.5 mt-4 block text-small font-medium" htmlFor="bulk-delete-reason">
          {s.deleteReasonLabel}
        </label>
        <input
          id="bulk-delete-reason"
          value={bulkDeleteReason}
          onChange={(e) => setBulkDeleteReason(e.target.value)}
          placeholder={s.bulkDeleteReasonPh}
          className="h-11 w-full rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none transition duration-base ease-smooth focus:border-brand-ink focus:ring-[3px] focus:ring-brand-ink/15"
        />
        {bulkDeleteError ? (
          <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
            {bulkDeleteError}
          </p>
        ) : null}
      </Modal>
    </>
  );
}
