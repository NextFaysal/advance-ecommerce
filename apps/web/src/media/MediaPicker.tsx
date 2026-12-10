"use client";

/**
 * MediaPicker (wave W3) — reusable image picker for admin form fields.
 *
 * Three tabs over the W1 media API:
 *   - Library: image-only grid from GET /api/v1/admin/media?type=image
 *     with search + folder filter + load-more. Single mode: a click
 *     returns the asset URL and closes. Multi mode: clicks toggle a
 *     selection, confirmed with the footer button. The query carries
 *     scope=picker, so the API forces public-only results (wave M9)
 *     — private assets are never pickable into a public field.
 *   - Upload: dropzone + file input → uploadFilesToLibrary() (W1
 *     client helper, progress per file). When every file succeeds the
 *     uploaded asset(s) are returned immediately; partial failures
 *     stay on the tab with honest counts. When storage is not
 *     configured the tab shows the not-configured message while the
 *     Library and URL tabs keep working.
 *   - URL: paste a URL — http(s):// or root-relative (/…) — validated
 *     client-side and returned as-is, so the long-standing paste
 *     behaviour of every wired field keeps working.
 *
 * Shell: the shared Modal caps at 560px (too narrow for a grid), so
 * this mirrors its exact a11y pattern — focus trap, focus returned to
 * the opener, body scroll lock, backdrop click — in a wider panel,
 * rendered through a portal at z-[60] so it stacks ABOVE the admin
 * Drawer/Modal (z-50) it is often opened from (brand/category forms).
 * Escape is handled in the CAPTURE phase and stopped, so closing the
 * picker never also closes the drawer underneath it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Toast } from "@/components/ui/toast";
import {
  uploadFilesToLibrary,
  type MediaLibraryAsset,
  type MediaUploadFileResult,
} from "@/media/upload-client";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MEDIA_PICKER_STRINGS, type MediaPickerStrings } from "./picker-strings";

export interface MediaPickerProps {
  open: boolean;
  onClose: () => void;
  /** Single mode: receives the chosen image URL. */
  onSelect: (url: string) => void;
  mode?: "single" | "multi";
  /** Multi mode: receives every chosen image URL, in click order. */
  onSelectMulti?: (urls: string[]) => void;
  title?: string;
}

const PAGE_SIZE = 24;
const STORAGE_HINT_BN = "স্টোরেজ কনফিগার করা হয়নি";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const selectClass =
  "min-h-[44px] rounded-xl border border-border bg-card px-3 text-sm text-text-main focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";

interface FolderEntry {
  folder: string | null;
  count: number;
}

interface ListResponse {
  items: MediaLibraryAsset[];
  total: number;
  page: number;
  pageSize: number;
}

interface UploadRow {
  key: string;
  filename: string;
  percent: number;
  state: "uploading" | "done" | "error";
  error?: string;
}

type PickerTab = "library" | "upload" | "url";

function isValidImageUrl(value: string): boolean {
  const v = value.trim();
  if (v === "") return false;
  if (/^https?:\/\/\S+$/i.test(v)) return true;
  // Root-relative path on this site (but not protocol-relative //host).
  return v.startsWith("/") && !v.startsWith("//");
}

export function MediaPicker({ open, onClose, onSelect, mode = "single", onSelectMulti, title }: MediaPickerProps) {
  const { locale } = useLocale();
  const s = pick(locale, MEDIA_PICKER_STRINGS);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const panel = panelRef.current;
    const focusables = () =>
      panel
        ? Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null)
        : [];
    (focusables()[0] ?? panel)?.focus();
    // Capture phase: the picker sits above Drawer/Modal shells that
    // ALSO close on Escape — stopping the event here keeps an Escape
    // meant for the picker from closing the surface underneath.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      if (!panel || !panel.contains(document.activeElement)) return;
      e.stopPropagation();
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
      opener?.focus();
    };
  }, [open ]);

  if (!open) return null;

  const resolvedTitle = title ?? (mode === "multi" ? s.titleMulti : s.titleSingle);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={resolvedTitle}
      className="anim-fade-in fixed inset-0 z-[60] flex items-end justify-center overscroll-contain bg-overlay/60 p-4 backdrop-blur-sm sm:items-center"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="animate-fade-slide-in flex max-h-[calc(100dvh-2rem)] w-full max-w-3xl flex-col overflow-hidden rounded-3xl bg-surface-raised shadow-xl outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border/70 px-5 py-4">
          <h2 className="font-display text-lg font-semibold text-text-main">{resolvedTitle}</h2>
          <button
            type="button"
            aria-label={s.close}
            onClick={onClose}
            className="focus-ring flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-text-muted transition duration-fast ease-smooth hover:bg-surface-2 hover:text-text-main"
          >
            <Icon name="x" size={20} />
          </button>
        </div>
        {/* PickerBody mounts fresh on every open, so tab / selection /
         *  upload state never leaks between fields. */}
        <PickerBody s={s} mode={mode} onSelect={onSelect} onSelectMulti={onSelectMulti} onClose={onClose} />
      </div>
    </div>,
    document.body,
  );
}

function PickerBody({
  s,
  mode,
  onSelect,
  onSelectMulti,
  onClose,
}: {
  s: MediaPickerStrings;
  mode: "single" | "multi";
  onSelect: (url: string) => void;
  onSelectMulti?: (urls: string[]) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<PickerTab>("library");

  // Library state
  const [items, setItems] = useState<MediaLibraryAsset[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [folders, setFolders] = useState<FolderEntry[]>([]);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [folderFilter, setFolderFilter] = useState("");
  const [selected, setSelected] = useState<Map<string, string>>(new Map());
  const requestSeq = useRef(0);

  // Upload state
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // URL state
  const [urlValue, setUrlValue] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);

  const multi = mode === "multi";

  const deliverSingle = useCallback(
    (url: string) => {
      onSelect(url);
      onClose();
    },
    [onSelect, onClose],
  );

  const deliverMulti = useCallback(
    (urls: string[]) => {
      if (urls.length === 0) return;
      if (onSelectMulti) onSelectMulti(urls);
      else onSelect(urls[0] as string);
      onClose();
    },
    [onSelect, onSelectMulti, onClose],
  );

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query.trim()), 350);
    return () => window.clearTimeout(t);
  }, [query]);

  const loadFolders = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/admin/media/folders");
      if (!res.ok) return;
      const body = (await res.json().catch(() => ({}))) as { data?: { folders?: FolderEntry[] } };
      setFolders(body.data?.folders ?? []);
    } catch {
      // Folder list is an enhancement; the picker still works without it.
    }
  }, []);

  const loadPage = useCallback(
    async (targetPage: number, append: boolean) => {
      const seq = ++requestSeq.current;
      if (append) setLoadingMore(true);
      else {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          pageSize: String(PAGE_SIZE),
          type: "image",
          // Wave M9: scope=picker makes the list API force
          // public-only results server-side — private assets can
          // never be picked into a public field.
          scope: "picker",
        });
        if (debouncedQuery) params.set("q", debouncedQuery);
        if (folderFilter) params.set("folder", folderFilter);
        const res = await fetch(`/api/v1/admin/media?${params.toString()}`);
        if (!res.ok) throw new Error(interpolate(s.loadFailed, { status: res.status }));
        const body = (await res.json().catch(() => ({}))) as { data?: ListResponse };
        if (seq !== requestSeq.current) return;
        const next = body.data?.items ?? [];
        setItems((prev) => (append ? [...prev, ...next] : next));
        setTotal(body.data?.total ?? 0);
        setPage(targetPage);
      } catch (e) {
        if (seq !== requestSeq.current) return;
        if (!append) {
          setLoadError(e instanceof Error ? e.message : s.networkError);
          setItems([]);
          setTotal(0);
        }
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [debouncedQuery, folderFilter, s],
  );

  useEffect(() => {
    void loadPage(1, false);
  }, [loadPage]);
  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  const hasFilters = debouncedQuery !== "" || folderFilter !== "";
  const hasMore = items.length < total;

  function onTileClick(asset: MediaLibraryAsset) {
    if (!multi) {
      deliverSingle(asset.url);
      return;
    }
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(asset.id)) next.delete(asset.id);
      else next.set(asset.id, asset.url);
      return next;
    });
  }

  async function startUpload(files: File[]) {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) return;
    setNotice(null);
    const stamp = Date.now();
    const rows: UploadRow[] = imageFiles.map((f, i) => ({
      key: `${stamp}-${i}-${f.name}`,
      filename: f.name,
      percent: 0,
      state: "uploading",
    }));
    setUploads((prev) => [...rows, ...prev]);
    const results: MediaUploadFileResult[] = await uploadFilesToLibrary(imageFiles, {
      onProgress: ({ filename, percent }) => {
        setUploads((prev) =>
          prev.map((row) =>
            row.state === "uploading" && row.filename === filename ? { ...row, percent } : row,
          ),
        );
      },
    });
    const settled = new Map<string, UploadRow>(
      rows.map((row, idx) => {
        const result = results[idx];
        if (!result) return [row.key, row] as const;
        return [
          row.key,
          result.ok
            ? { ...row, state: "done" as const, percent: 100 }
            : { ...row, state: "error" as const, error: result.error },
        ] as const;
      }),
    );
    setUploads((prev) => prev.map((row) => settled.get(row.key) ?? row));
    const okAssets = results.filter((r) => r.ok && r.asset).map((r) => r.asset as MediaLibraryAsset);
    const failCount = results.length - okAssets.length;
    const storageHit = results.some(
      (r) =>
        !r.ok &&
        r.error &&
        (r.error.includes(STORAGE_HINT_BN) || r.error.toLowerCase().includes("storage is not configured")),
    );
    if (storageHit) setStorageBlocked(true);
    if (okAssets.length > 0) {
      // The new assets belong in the library grid too.
      void loadPage(1, false);
      void loadFolders();
    }
    if (failCount === 0 && okAssets.length > 0) {
      // Clean success: return the upload(s) straight into the field.
      if (multi) deliverMulti(okAssets.map((a) => a.url));
      else deliverSingle((okAssets[0] as MediaLibraryAsset).url);
      return;
    }
    if (okAssets.length > 0) {
      setNotice({ tone: "success", text: interpolate(s.uploadSuccessCount, { count: okAssets.length }) });
    }
    if (failCount > 0 && !storageHit) {
      setNotice({ tone: "error", text: interpolate(s.uploadErrorCount, { count: failCount }) });
    }
  }

  function submitUrl() {
    const v = urlValue.trim();
    if (!isValidImageUrl(v)) {
      setUrlError(s.urlInvalid);
      return;
    }
    setUrlError(null);
    if (multi) deliverMulti([v]);
    else deliverSingle(v);
  }

  const tabBtnCls = (active: boolean) =>
    `inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl px-4 text-sm font-semibold transition duration-fast ease-smooth focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 ${
      active ? "bg-brand-600 text-white shadow-md" : "text-text-muted hover:bg-surface-2 hover:text-text-main"
    }`;

  const emptyState = useMemo(
    () =>
      hasFilters || total > 0 ? (
        <EmptyState title={s.noResultsTitle} description={s.noResultsDesc} />
      ) : (
        <EmptyState title={s.emptyTitle} description={s.emptyDesc} />
      ),
    [hasFilters, total, s],
  );

  return (
    <>
      <div className="border-b border-border/70 px-5 pt-4">
        <div role="tablist" aria-label={s.titleSingle} className="flex gap-2 rounded-2xl bg-surface-2/70 p-1.5">
          <button type="button" role="tab" aria-selected={tab === "library"} className={tabBtnCls(tab === "library")} onClick={() => setTab("library")}>
            {s.tabLibrary}
          </button>
          <button type="button" role="tab" aria-selected={tab === "upload"} className={tabBtnCls(tab === "upload")} onClick={() => setTab("upload")}>
            {s.tabUpload}
          </button>
          <button type="button" role="tab" aria-selected={tab === "url"} className={tabBtnCls(tab === "url")} onClick={() => setTab("url")}>
            {s.tabUrl}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4">
        {tab === "library" ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[200px] flex-1">
                <Input
                  label=""
                  aria-label={s.searchAria}
                  name="media-picker-search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={s.searchPlaceholder}
                />
              </div>
              <label className="grid gap-1.5">
                <span className="text-sm font-medium text-text-main">{s.folderLabel}</span>
                <select
                  className={selectClass}
                  value={folderFilter}
                  onChange={(e) => setFolderFilter(e.target.value)}
                >
                  <option value="">{s.folderAll}</option>
                  {folders.map((f) => (
                    <option key={f.folder ?? "__none__"} value={f.folder ?? ""} disabled={f.folder === null}>
                      {f.folder === null ? `${s.folderNone} (${f.count})` : `${f.folder} (${f.count})`}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {loading ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4" aria-label={s.loading}>
                {Array.from({ length: 8 }).map((_, i) => (
                  <Skeleton key={i} className="aspect-[4/3] w-full rounded-2xl" />
                ))}
              </div>
            ) : loadError ? (
              <div role="alert" className="rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3.5 text-sm text-text-main">
                {loadError}
              </div>
            ) : items.length === 0 ? (
              emptyState
            ) : (
              <>
                <p className="text-sm text-text-muted">{interpolate(s.totalLabel, { count: total })}</p>
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                  {items.map((asset) => {
                    const isSelected = selected.has(asset.id);
                    return (
                      <li
                        key={asset.id}
                        className={`relative overflow-hidden rounded-2xl border bg-card shadow-xs transition hover:shadow-sm ${
                          isSelected ? "border-brand-500 ring-2 ring-brand-500/40" : "border-border/60"
                        }`}
                      >
                        <button
                          type="button"
                          className="block w-full text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                          onClick={() => onTileClick(asset)}
                          aria-pressed={multi ? isSelected : undefined}
                          aria-label={interpolate(s.selectAria, { name: asset.title ?? asset.filename })}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={asset.variants?.thumb?.url ?? asset.url}
                            alt={asset.altText ?? ""}
                            loading="lazy"
                            className="aspect-[4/3] w-full bg-surface-2 object-cover"
                          />
                          <span className="block px-3 py-2.5">
                            <span className="block truncate text-sm font-medium text-text-main" title={asset.filename}>
                              {asset.title ?? asset.filename}
                            </span>
                            <span className="tnum block text-xs text-text-muted">
                              {asset.width && asset.height ? `${asset.width}×${asset.height}` : asset.mimeType}
                            </span>
                          </span>
                        </button>
                        {multi && isSelected ? (
                          <span
                            aria-hidden="true"
                            className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-brand-600 text-white shadow-md"
                          >
                            <Icon name="check" size={15} />
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                {hasMore ? (
                  <div className="flex justify-center">
                    <Button type="button" variant="secondary" loading={loadingMore} onClick={() => void loadPage(page + 1, true)}>
                      {s.loadMore}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}

        {tab === "upload" ? (
          <div className="space-y-4">
            {storageBlocked ? (
              <div role="alert" className="flex items-start gap-3 rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3.5">
                <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
                  <Icon name="alert" size={17} />
                </span>
                <p className="flex-1 text-sm leading-relaxed text-text-main">{s.storageNotConfigured}</p>
              </div>
            ) : null}
            {notice ? <Toast tone={notice.tone}>{notice.text}</Toast> : null}
            <div
              className={`rounded-2xl border-2 border-dashed p-5 text-center transition ${
                dragOver ? "border-brand-500 bg-brand-soft/70" : "border-brand-200 bg-brand-soft/40"
              }`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void startUpload(Array.from(e.dataTransfer.files));
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple={multi}
                className="hidden"
                onChange={(e) => {
                  void startUpload(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              <Button type="button" variant="gradient" onClick={() => fileInputRef.current?.click()}>
                <Icon name="plus" size={16} /> {s.uploadBtn}
              </Button>
              <p className="mx-auto mt-3 max-w-md text-xs leading-relaxed text-text-muted">
                {dragOver ? s.dropActive : s.dropHint}
              </p>
            </div>
            {uploads.length > 0 ? (
              <ul className="space-y-2">
                {uploads.slice(0, 12).map((row) => (
                  <li key={row.key} className="flex items-center gap-3 text-sm">
                    <span className="min-w-0 flex-1 truncate text-text-main">{row.filename}</span>
                    {row.state === "uploading" ? (
                      <>
                        <span className="h-2 w-32 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={row.percent} aria-valuemin={0} aria-valuemax={100} aria-label={row.filename}>
                          <span className="block h-full bg-brand-500 transition-all" style={{ width: `${row.percent}%` }} />
                        </span>
                        <span className="tnum w-10 text-right text-xs text-text-muted">{row.percent}%</span>
                      </>
                    ) : row.state === "done" ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                        <Icon name="check" size={14} /> {s.uploadDone}
                      </span>
                    ) : (
                      <span className="max-w-[50%] truncate text-xs font-medium text-danger" title={row.error}>
                        {s.uploadFailed}
                        {row.error ? `: ${row.error}` : ""}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {tab === "url" ? (
          <div className="space-y-3">
            <Input
              label={s.urlLabel}
              name="media-picker-url"
              value={urlValue}
              onChange={(e) => {
                setUrlValue(e.target.value);
                if (urlError) setUrlError(null);
              }}
              placeholder={s.urlPlaceholder}
              error={urlError ?? undefined}
            />
            <p className="text-xs leading-relaxed text-text-muted">{s.urlHint}</p>
            <Button type="button" variant="gradient" onClick={submitUrl} disabled={urlValue.trim() === ""}>
              {s.urlUse}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 px-5 py-4">
        {multi ? (
          <p className="mr-auto text-sm font-medium text-text-main" role="status">
            {selected.size > 0 ? interpolate(s.selectedCount, { count: selected.size }) : ""}
          </p>
        ) : null}
        <Button type="button" variant="outline" onClick={onClose}>
          {s.cancel}
        </Button>
        {multi ? (
          <Button
            type="button"
            disabled={selected.size === 0}
            onClick={() => deliverMulti([...selected.values()])}
          >
            {s.confirmSelection}
          </Button>
        ) : null}
      </div>
    </>
  );
}
