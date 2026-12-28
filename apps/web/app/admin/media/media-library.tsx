"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Skeleton } from "@/components/ui/skeleton";
import { Toast } from "@/components/ui/toast";
import {
  computeFileHash,
  fetchMediaByHash,
  regenerateMissingVariants,
  uploadFilesToLibrary,
  type MediaLibraryAsset,
  type MediaUploadFileResult,
} from "@/media/upload-client";
import { fetchMediaWatermarkConfig } from "@/media/watermark";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MEDIA_STRINGS } from "./strings";
import { MediaDetailDrawer, formatBytes, formatDuration, isImageAsset, isVideoAsset } from "./media-detail-drawer";
import { MediaOrphanSweep } from "./media-orphan-sweep";
import { apiErrorText } from "@/admin/api-error";

// Media Library (wave W2) — WordPress-style browser over the W1 API:
//   GET    /api/v1/admin/media?q&type&folder&page&pageSize
//   GET    /api/v1/admin/media/folders
//   POST   /api/v1/admin/media/bulk-delete {ids}        (soft delete)
//   upload via uploadFilesToLibrary() (tickets + direct PUT + confirm)
// Wave M3 adds the trash view (?trash=1) with restore +
// permanent-delete, and the orphan sweep (media-orphan-sweep.tsx).
// Wave M5 adds the duplicate prompt (hash check before upload),
// the bulk tools (move / alt template / rename) in the selection
// bar, and import-from-URL in the upload panel.
// Type filter values map onto the API's `type` param: "image" and
// "video" (wave M7) are the prefix filters, "application/pdf" the
// exact mime; "Other" has no API equivalent, so it is applied
// client-side over the fetched page (non-image, non-video, non-PDF)
// and labelled as such by its results only.

const PAGE_SIZE = 24;
const TYPE_ALL = "";
const TYPE_IMAGES = "image";
const TYPE_PDF = "application/pdf";
const TYPE_VIDEO = "video";
const TYPE_OTHER = "__other__";
const STORAGE_HINT_BN = "স্টোরেজ কনফিগার করা হয়নি";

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

/** Wave M5: one file whose hash matched existing library assets,
 *  with the admin's per-file decision (default: keep the existing). */
interface PendingDuplicate {
  file: File;
  existing: MediaLibraryAsset[];
  choice: "existing" | "anyway";
}

const selectClass =
  "min-h-[44px] rounded-xl border border-border bg-card px-3 text-sm text-text-main focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";

function FileTile({ asset, large }: { asset: MediaLibraryAsset; large?: boolean }) {
  if (isVideoAsset(asset)) {
    // Wave M7: the poster frame (the thumb rendition captured from
    // the video at upload) with a play + duration badge; a video the
    // browser could not decode has no poster and falls back to the
    // plain extension tile below.
    if (asset.variants?.thumb?.url) {
      return (
        <span className={`relative block overflow-hidden ${large ? "h-14 w-14 shrink-0 rounded-xl" : "aspect-[4/3] w-full"}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={asset.variants.thumb.url}
            alt={asset.altText ?? ""}
            loading="lazy"
            className="h-full w-full bg-surface-2 object-cover"
          />
          <span
            aria-hidden="true"
            className="absolute bottom-1 right-1 flex items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor" aria-hidden="true">
              <path d="M1.5 0.8v6.4L7 4z" />
            </svg>
            {asset.durationSeconds != null ? formatDuration(asset.durationSeconds) : null}
          </span>
        </span>
      );
    }
  }
  if (isImageAsset(asset)) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={asset.variants?.thumb?.url ?? asset.url}
        alt={asset.altText ?? ""}
        loading="lazy"
        className={`${large ? "h-14 w-14" : "aspect-[4/3] w-full"} bg-surface-2 object-cover`}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`flex ${large ? "h-14 w-14 shrink-0 rounded-xl" : "aspect-[4/3] w-full"} flex-col items-center justify-center gap-1.5 bg-surface-2 text-text-muted`}
    >
      <span className="rounded bg-brand-soft px-2 py-1 font-mono text-xs font-bold uppercase text-primary-strong">
        {(asset.mimeType.split("/")[1] ?? "file").slice(0, 8)}
      </span>
    </span>
  );
}

export function MediaLibrary({ canManage }: { canManage: boolean }) {
  const { locale } = useLocale();
  const s = pick(locale, MEDIA_STRINGS);

  const [items, setItems] = useState<MediaLibraryAsset[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [folders, setFolders] = useState<FolderEntry[]>([]);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState(TYPE_ALL);
  const [folderFilter, setFolderFilter] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<MediaLibraryAsset | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [libraryView, setLibraryView] = useState<"library" | "trash">("library");
  const [confirmPermanentDelete, setConfirmPermanentDelete] = useState(false);
  const [sweepOpen, setSweepOpen] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  // Wave M6: whether the watermark is on — the regenerate action's
  // copy says so, because regenerated medium/large renditions are
  // stamped. Resolved once from the same config the upload pipeline
  // uses; a failed read just hides the note.
  const [watermarkEnabled, setWatermarkEnabled] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  // Wave M5: duplicate prompt (per-file decision), bulk tools, import.
  const [checkingDupes, setCheckingDupes] = useState(false);
  const [dupPrompt, setDupPrompt] = useState<{ files: File[]; dupes: PendingDuplicate[] } | null>(null);
  const [bulkTool, setBulkTool] = useState<"move" | "alt" | "rename" | null>(null);
  const [bulkMoveChoice, setBulkMoveChoice] = useState("");
  const [bulkMoveNew, setBulkMoveNew] = useState("");
  const [bulkAltTemplate, setBulkAltTemplate] = useState("");
  const [bulkRenamePrefix, setBulkRenamePrefix] = useState("");
  const [bulkRenameStart, setBulkRenameStart] = useState("1");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [importUrl, setImportUrl] = useState("");
  const [importing, setImporting] = useState(false);

  // Wave M9: visibility filter ("" = all) + the visibility new
  // uploads are born with (the upload panel's Public/Private toggle).
  const [visibilityFilter, setVisibilityFilter] = useState("");
  const [uploadVisibility, setUploadVisibility] = useState<"public" | "private">("public");

  // Upload state
  const [uploadFolder, setUploadFolder] = useState("");
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const requestSeq = useRef(0);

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
      // Folder list is an enhancement; the library still works without it.
    }
  }, []);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (debouncedQuery) params.set("q", debouncedQuery);
      if (typeFilter === TYPE_IMAGES) params.set("type", "image");
      else if (typeFilter === TYPE_PDF) params.set("type", "application/pdf");
      else if (typeFilter === TYPE_VIDEO) params.set("type", "video");
      if (folderFilter) params.set("folder", folderFilter);
      if (visibilityFilter === "public" || visibilityFilter === "private") {
        params.set("visibility", visibilityFilter);
      }
      if (libraryView === "trash") params.set("trash", "1");
      const res = await fetch(`/api/v1/admin/media?${params.toString()}`);
      if (!res.ok) throw new Error(interpolate(s.loadFailed, { status: res.status }));
      const body = (await res.json().catch(() => ({}))) as { data?: ListResponse };
      if (seq !== requestSeq.current) return;
      setItems(body.data?.items ?? []);
      setTotal(body.data?.total ?? 0);
    } catch (e) {
      if (seq !== requestSeq.current) return;
      setLoadError(apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError));
      setItems([]);
      setTotal(0);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [page, debouncedQuery, typeFilter, folderFilter, visibilityFilter, libraryView, s]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);
  useEffect(() => {
    let live = true;
    void fetchMediaWatermarkConfig().then((config) => {
      if (live) setWatermarkEnabled(config.enabled);
    });
    return () => {
      live = false;
    };
  }, []);

  // "Other" is a client-side view over the current page (see header).
  const visibleItems = useMemo(
    () =>
      typeFilter === TYPE_OTHER
        ? items.filter(
            (a) =>
              !a.mimeType.startsWith("image/") &&
              !a.mimeType.startsWith("video/") &&
              a.mimeType !== "application/pdf",
          )
        : items,
    [items, typeFilter],
  );

  const folderNames = useMemo(
    () => folders.map((f) => f.folder).filter((f): f is string => typeof f === "string" && f !== ""),
    [folders],
  );
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters =
    debouncedQuery !== "" || typeFilter !== TYPE_ALL || folderFilter !== "" || visibilityFilter !== "";
  const allVisibleSelected =
    visibleItems.length > 0 && visibleItems.every((a) => selected.has(a.id));

  function resetToFirstPage() {
    setPage(1);
    setSelected(new Set());
  }

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visibleItems.forEach((a) => next.delete(a.id));
      else visibleItems.forEach((a) => next.add(a.id));
      return next;
    });
  }

  // Wave M5: before uploading, hash each file and ask the library
  // whether that content already exists. A match opens the
  // duplicate prompt (per-file: use existing / upload anyway) —
  // never a silent dedupe and never a block. Files whose hash the
  // browser cannot compute skip the check entirely.
  async function startUpload(files: File[]) {
    if (files.length === 0 || checkingDupes) return;
    setCheckingDupes(true);
    const dupes: PendingDuplicate[] = [];
    try {
      for (const file of files) {
        const hash = await computeFileHash(file);
        if (!hash) continue;
        const matches = await fetchMediaByHash(hash);
        if (matches.length > 0) dupes.push({ file, existing: matches, choice: "existing" });
      }
    } finally {
      setCheckingDupes(false);
    }
    if (dupes.length > 0) {
      setDupPrompt({ files, dupes });
      return;
    }
    await runUpload(files);
  }

  function confirmDuplicates() {
    if (!dupPrompt) return;
    const skipped = new Set(
      dupPrompt.dupes.filter((d) => d.choice === "existing").map((d) => d.file),
    );
    const toUpload = dupPrompt.files.filter((f) => !skipped.has(f));
    setDupPrompt(null);
    if (skipped.size > 0) {
      setNotice({ tone: "success", text: interpolate(s.dupSkippedNotice, { count: skipped.size }) });
    }
    if (toUpload.length > 0) void runUpload(toUpload);
  }

  // Wave M5 bulk tools (move / alt template / rename) — one endpoint,
  // audited server-side. The selection is kept so tools can chain.
  async function runBulkUpdate(payload: Record<string, unknown>) {
    if (bulkBusy) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/v1/admin/media/bulk-update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: [...selected], ...payload }),
      });
      if (!res.ok) throw new Error(interpolate(s.bulkUpdateFailed, { status: res.status }));
      const body = (await res.json().catch(() => ({}))) as { data?: { updated?: number } };
      setNotice({ tone: "success", text: interpolate(s.bulkUpdatedCount, { count: body.data?.updated ?? 0 }) });
      setBulkTool(null);
      void load();
      void loadFolders();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setBulkBusy(false);
    }
  }

  // Wave M5: import an external image by URL (server-side fetch
  // under an SSRF guard; the server's specific refusal reason is
  // shown verbatim).
  async function runImport() {
    const url = importUrl.trim();
    if (url === "" || importing) return;
    setImporting(true);
    try {
      const res = await fetch("/api/v1/admin/media/import-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url,
          folder: uploadFolder.trim() === "" ? null : uploadFolder.trim(),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(apiErrorText(body.error, locale, interpolate(s.importFailed, { status: res.status })));
      }
      setImportUrl("");
      setNotice({ tone: "success", text: s.importSuccess });
      resetToFirstPage();
      void load();
      void loadFolders();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setImporting(false);
    }
  }

  async function runUpload(files: File[]) {
    if (files.length === 0) return;
    const folder = uploadFolder.trim() === "" ? null : uploadFolder.trim();
    const stamp = Date.now();
    const rows: UploadRow[] = files.map((f, i) => ({
      key: `${stamp}-${i}-${f.name}`,
      filename: f.name,
      percent: 0,
      state: "uploading",
    }));
    setUploads((prev) => [...rows, ...prev]);
    const results: MediaUploadFileResult[] = await uploadFilesToLibrary(files, {
      folder,
      visibility: uploadVisibility,
      onProgress: ({ filename, percent }) => {
        setUploads((prev) =>
          prev.map((row) =>
            rows.some((r) => r.filename === filename) && row.state === "uploading" && row.filename === filename
              ? { ...row, percent }
              : row,
          ),
        );
      },
    });
    const okCount = results.filter((r) => r.ok).length;
    const storageHit = results.some(
      (r) =>
        !r.ok &&
        r.error &&
        (r.error.includes(STORAGE_HINT_BN) || r.error.toLowerCase().includes("storage is not configured")),
    );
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
    if (storageHit) setStorageBlocked(true);
    const failCount = results.filter((r) => !r.ok).length;
    if (okCount > 0) {
      setNotice({ tone: "success", text: interpolate(s.uploadSuccessCount, { count: okCount }) });
      resetToFirstPage();
      void load();
      void loadFolders();
    }
    if (failCount > 0 && !storageHit) {
      setNotice({ tone: "error", text: interpolate(s.uploadErrorCount, { count: failCount }) });
    }
  }

  // Wave M2: fill in the renditions selected images are missing
  // (assets uploaded before `large` existed). Sequential on
  // purpose — each asset fetches its original and mints its own
  // ticket batch; one failure never stops the rest.
  async function bulkRegenerateVariants() {
    const targets = items.filter(
      (a) => selected.has(a.id) && isImageAsset(a) && !a.variants?.large,
    );
    if (targets.length === 0) {
      setNotice({ tone: "success", text: s.regenerateNone });
      return;
    }
    setRegenerating(true);
    let okCount = 0;
    let failCount = 0;
    for (const asset of targets) {
      const result = await regenerateMissingVariants(asset);
      if (result.ok) okCount += 1;
      else failCount += 1;
    }
    setRegenerating(false);
    if (failCount > 0) {
      setNotice({ tone: "error", text: interpolate(s.regenerateErrorCount, { count: failCount }) });
    } else if (okCount > 0) {
      setNotice({ tone: "success", text: interpolate(s.regenerateSuccessCount, { count: okCount }) });
    }
    if (okCount > 0) void load();
  }

  async function bulkDelete() {
    const ids = [...selected];
    setConfirmBulkDelete(false);
    try {
      const res = await fetch("/api/v1/admin/media/bulk-delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!res.ok) {
        // Wave M4: a 409 carries the server's usage-guard message
        // naming the in-use files and their usage counts.
        const errBody = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(apiErrorText(errBody.error, locale, interpolate(s.deleteFailed, { status: res.status })));
      }
      const body = (await res.json().catch(() => ({}))) as { data?: { deleted?: number } };
      setNotice({ tone: "success", text: interpolate(s.deletedBulk, { count: body.data?.deleted ?? ids.length }) });
      setSelected(new Set());
      void load();
      void loadFolders();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    }
  }

  // Wave M3: trash view switching + restore / permanent delete.
  function switchView(next: "library" | "trash") {
    if (next === libraryView) return;
    setLibraryView(next);
    setFolderFilter("");
    setDetail(null);
    resetToFirstPage();
  }

  async function bulkRestore() {
    const ids = [...selected];
    try {
      const res = await fetch("/api/v1/admin/media/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!res.ok) throw new Error(interpolate(s.restoreFailed, { status: res.status }));
      const body = (await res.json().catch(() => ({}))) as { data?: { restored?: number } };
      setNotice({ tone: "success", text: interpolate(s.restoredCount, { count: body.data?.restored ?? ids.length }) });
      setSelected(new Set());
      void load();
      void loadFolders();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    }
  }

  async function bulkPermanentDelete() {
    const ids = [...selected];
    setConfirmPermanentDelete(false);
    try {
      const res = await fetch("/api/v1/admin/media/permanent-delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!res.ok) throw new Error(interpolate(s.permanentDeleteFailed, { status: res.status }));
      const body = (await res.json().catch(() => ({}))) as {
        data?: { results?: { id: string; ok: boolean }[]; deleted?: number };
      };
      const results = body.data?.results ?? [];
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.length - okCount;
      if (okCount > 0) {
        setNotice({ tone: "success", text: interpolate(s.permanentlyDeletedCount, { count: okCount }) });
      }
      if (failCount > 0) {
        setNotice({ tone: "error", text: interpolate(s.permanentDeleteFailedCount, { count: failCount }) });
      }
      setSelected(new Set());
      void load();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    }
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (!canManage || libraryView === "trash") return;
    void startUpload(Array.from(e.dataTransfer.files));
  }

  const dateFmt = (iso: string) =>
    new Date(iso).toLocaleDateString(locale === "bn" ? "bn-BD" : "en-GB", { dateStyle: "medium" });

  return (
    <div className="space-y-4">
      {!canManage ? (
        <div role="note" className="rounded-2xl border border-border/60 bg-surface-2 px-4 py-3 text-sm text-text-muted">
          {s.readOnlyNote}
        </div>
      ) : null}
      {notice ? (
        <Toast tone={notice.tone}>{notice.text}</Toast>
      ) : null}
      {storageBlocked ? (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3.5">
          <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
            <Icon name="alert" size={17} />
          </span>
          <p className="flex-1 text-sm leading-relaxed text-text-main">{s.storageNotConfigured}</p>
          <Button type="button" size="sm" variant="secondary" onClick={() => setStorageBlocked(false)}>
            {s.dismiss}
          </Button>
        </div>
      ) : null}

      {/* Library / trash view toggle (wave M3) */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 rounded-xl border border-border bg-card p-1" role="group" aria-label={s.viewLibrary}>
          <Button
            type="button"
            size="sm"
            variant={libraryView === "library" ? "primary" : "ghost"}
            onClick={() => switchView("library")}
            aria-pressed={libraryView === "library"}
          >
            {s.viewLibrary}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={libraryView === "trash" ? "primary" : "ghost"}
            onClick={() => switchView("trash")}
            aria-pressed={libraryView === "trash"}
          >
            {s.viewTrash}
          </Button>
        </div>
        <span className="flex-1" />
        {canManage ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => setSweepOpen(true)}>
            <Icon name="search" size={15} /> {s.sweepBtn}
          </Button>
        ) : null}
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[220px] flex-1">
          <Input
            label=""
            aria-label={s.searchAria}
            name="media-search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              resetToFirstPage();
            }}
            placeholder={s.searchPlaceholder}
          />
        </div>
        <label className="grid gap-1.5">
          <span className="text-sm font-medium text-text-main">{s.typeLabel}</span>
          <select
            className={selectClass}
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value);
              resetToFirstPage();
            }}
          >
            <option value={TYPE_ALL}>{s.typeAll}</option>
            <option value={TYPE_IMAGES}>{s.typeImages}</option>
            <option value={TYPE_PDF}>{s.typePdf}</option>
            <option value={TYPE_VIDEO}>{s.typeVideo}</option>
            <option value={TYPE_OTHER}>{s.typeOther}</option>
          </select>
        </label>
        {libraryView === "library" ? (
          <label className="grid gap-1.5">
            <span className="text-sm font-medium text-text-main">{s.folderLabel}</span>
            <select
              className={selectClass}
              value={folderFilter}
              onChange={(e) => {
                setFolderFilter(e.target.value);
                resetToFirstPage();
              }}
            >
              <option value="">{s.folderAll}</option>
              {folders.map((f) => (
                <option key={f.folder ?? "__none__"} value={f.folder ?? ""} disabled={f.folder === null}>
                  {f.folder === null ? `${s.folderNone} (${f.count})` : `${f.folder} (${f.count})`}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {libraryView === "library" ? (
          <label className="grid gap-1.5">
            <span className="text-sm font-medium text-text-main">{s.visibilityLabel}</span>
            <select
              className={selectClass}
              value={visibilityFilter}
              onChange={(e) => {
                setVisibilityFilter(e.target.value);
                resetToFirstPage();
              }}
            >
              <option value="">{s.visibilityAll}</option>
              <option value="public">{s.visibilityPublic}</option>
              <option value="private">{s.visibilityPrivate}</option>
            </select>
          </label>
        ) : null}
        <div className="flex gap-2" role="group" aria-label={s.viewGrid}>
          <Button
            type="button"
            variant={view === "grid" ? "primary" : "secondary"}
            onClick={() => setView("grid")}
            aria-pressed={view === "grid"}
            aria-label={s.viewGrid}
          >
            <Icon name="grid" size={17} />
          </Button>
          <Button
            type="button"
            variant={view === "list" ? "primary" : "secondary"}
            onClick={() => setView("list")}
            aria-pressed={view === "list"}
            aria-label={s.viewList}
          >
            <Icon name="menu" size={17} />
          </Button>
          <Button type="button" variant="secondary" onClick={() => void load()} aria-label={s.refresh}>
            <Icon name="refresh-ccw" size={17} />
          </Button>
        </div>
      </div>

      {/* Upload panel (library view only — the trash takes no uploads) */}
      {canManage && libraryView === "library" ? (
        <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-border/60 bg-card p-4 shadow-xs">
          <div className="min-w-[220px] flex-1">
            <Input
              label={s.uploadFolderLabel}
              name="upload-folder"
              value={uploadFolder}
              onChange={(e) => setUploadFolder(e.target.value)}
              placeholder={s.uploadFolderPh}
              list="media-upload-folder-options"
              maxLength={128}
            />
            <datalist id="media-upload-folder-options">
              {folderNames.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </div>
          <label className="grid gap-1.5">
            <span className="text-sm font-medium text-text-main">{s.uploadVisibilityLabel}</span>
            <select
              className={selectClass}
              value={uploadVisibility}
              onChange={(e) => setUploadVisibility(e.target.value === "private" ? "private" : "public")}
            >
              <option value="public">{s.uploadVisibilityPublic}</option>
              <option value="private">{s.uploadVisibilityPrivate}</option>
            </select>
          </label>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void startUpload(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="gradient"
            disabled={checkingDupes}
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="plus" size={16} /> {checkingDupes ? s.dupChecking : s.uploadBtn}
          </Button>
          <p className="w-full text-xs text-text-muted">{s.dropHint}</p>
          <p className="w-full text-xs text-text-muted">{s.uploadKindsNote}</p>
          {/* Import from URL (wave M5) — lands in the upload folder above */}
          <div className="w-full space-y-2 border-t border-border/60 pt-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[220px] flex-1">
                <Input
                  label={s.importLabel}
                  name="media-import-url"
                  value={importUrl}
                  onChange={(e) => setImportUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void runImport();
                    }
                  }}
                  placeholder={s.importUrlPh}
                  maxLength={2048}
                  inputMode="url"
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                disabled={importing || importUrl.trim() === ""}
                onClick={() => void runImport()}
              >
                {importing ? s.importRunning : s.importBtn}
              </Button>
            </div>
            <p className="text-xs text-text-muted">{s.importNote}</p>
          </div>
          {uploads.length > 0 ? (
            <ul className="w-full space-y-2">
              {uploads.slice(0, 12).map((row) => (
                <li key={row.key} className="flex items-center gap-3 text-sm">
                  <span className="min-w-0 flex-1 truncate text-text-main">{row.filename}</span>
                  {row.state === "uploading" ? (
                    <>
                      <span className="h-2 w-32 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={row.percent} aria-valuemin={0} aria-valuemax={100} aria-label={row.filename}>
                        <span className="block h-full bg-primary-strong transition-all" style={{ width: `${row.percent}%` }} />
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

      {/* Selection bar */}
      {canManage && selected.size > 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-border/60 bg-brand-soft px-4 py-2.5">
          <p className="text-sm font-medium text-text-main">{interpolate(s.selectedCount, { count: selected.size })}</p>
          <span className="flex-1" />
          <Button type="button" size="sm" variant="secondary" onClick={() => setSelected(new Set())}>
            {s.clearSelection}
          </Button>
          {libraryView === "trash" ? (
            <>
              <Button type="button" size="sm" variant="secondary" onClick={() => void bulkRestore()}>
                {s.restoreSelected}
              </Button>
              <Button type="button" size="sm" variant="destructive" onClick={() => setConfirmPermanentDelete(true)}>
                {s.permanentDeleteSelected}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  setBulkMoveChoice("");
                  setBulkMoveNew("");
                  setBulkTool("move");
                }}
              >
                {s.bulkMove}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  setBulkAltTemplate("");
                  setBulkTool("alt");
                }}
              >
                {s.bulkAlt}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  setBulkRenamePrefix("");
                  setBulkRenameStart("1");
                  setBulkTool("rename");
                }}
              >
                {s.bulkRename}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={regenerating}
                onClick={() => void bulkRegenerateVariants()}
              >
                {regenerating ? s.regenerateRunning : s.regenerateVariants}
              </Button>
              {watermarkEnabled ? (
                <p className="w-full text-xs text-text-muted">{s.regenerateWatermarkNote}</p>
              ) : null}
              <Button type="button" size="sm" variant="destructive" onClick={() => setConfirmBulkDelete(true)}>
                {s.bulkDelete}
              </Button>
            </>
          )}
        </div>
      ) : null}

      {/* Library body (dropzone) */}
      <div
        className={`relative rounded-2xl ${dragOver ? "outline-dashed outline-2 outline-offset-4 outline-primary" : ""}`}
        onDragOver={(e) => {
          if (!canManage || libraryView === "trash") return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        {dragOver ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-brand-soft/80">
            <p className="text-base font-semibold text-primary-strong">{s.dropActive}</p>
          </div>
        ) : null}

        {loading ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6" aria-label={s.loading}>
            {Array.from({ length: 12 }).map((_, i) => (
              <Skeleton key={i} className="aspect-[4/3] w-full rounded-2xl" />
            ))}
          </div>
        ) : loadError ? (
          <div role="alert" className="rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3.5 text-sm text-text-main">
            {loadError}
          </div>
        ) : visibleItems.length === 0 ? (
          libraryView === "trash" && !hasFilters ? (
            <EmptyState title={s.trashEmptyTitle} description={s.trashEmptyDesc} />
          ) : hasFilters || total > 0 ? (
            <EmptyState title={s.noResultsTitle} description={s.noResultsDesc} />
          ) : (
            <EmptyState
              title={s.emptyTitle}
              description={s.emptyDesc}
              actionLabel={canManage ? s.uploadBtn : undefined}
              onAction={canManage ? () => fileInputRef.current?.click() : undefined}
            />
          )
        ) : view === "grid" ? (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-4">
              <p className="text-sm text-text-muted">
                {interpolate(libraryView === "trash" ? s.trashTotalLabel : s.totalLabel, { count: total })}
              </p>
              {canManage ? (
                <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-text-main">
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-primary"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAll}
                  />
                  {s.selectAll}
                </label>
              ) : null}
            </div>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              {visibleItems.map((asset) => (
                <li
                  key={asset.id}
                  className={`group relative overflow-hidden rounded-2xl border bg-card shadow-xs transition hover:shadow-sm ${
                    selected.has(asset.id) ? "border-primary ring-2 ring-primary/40" : "border-border/60"
                  }`}
                >
                  {canManage ? (
                    <label className="absolute left-2 top-2 z-10 flex h-11 w-11 cursor-pointer items-center justify-center">
                      <input
                        type="checkbox"
                        className="h-5 w-5 accent-primary"
                        checked={selected.has(asset.id)}
                        onChange={() => toggleSelected(asset.id)}
                        aria-label={interpolate(s.selectAria, { name: asset.filename })}
                      />
                    </label>
                  ) : null}
                  <button
                    type="button"
                    className="block w-full text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                    onClick={() => setDetail(asset)}
                  >
                    <FileTile asset={asset} />
                    <span className="block px-3 py-2.5">
                      <span className="block truncate text-sm font-medium text-text-main" title={asset.filename}>
                        {asset.title ?? asset.filename}
                      </span>
                      <span className="tnum block text-xs text-text-muted">
                        {formatBytes(asset.sizeBytes)}
                        {asset.width && asset.height ? ` · ${asset.width}×${asset.height}` : ""}
                      </span>
                      {asset.visibility === "private" ? (
                        <span className="mt-1 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                          {s.privateBadge}
                        </span>
                      ) : null}
                      {libraryView === "trash" && asset.deletedAt ? (
                        <span className="block text-xs text-danger">
                          {interpolate(s.deletedAtLabel, { date: dateFmt(asset.deletedAt) })}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card shadow-xs">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-surface-2/80">
                <tr className="text-left">
                  {canManage ? (
                    <th className="px-3 py-3">
                      <input
                        type="checkbox"
                        className="h-5 w-5 accent-primary"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAll}
                        aria-label={s.selectAll}
                      />
                    </th>
                  ) : null}
                  <th className="px-4 py-3 text-xs font-semibold text-text-muted">{s.colFile}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-text-muted">{s.colDims}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-text-muted">{s.colSize}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-text-muted">{s.colFolder}</th>
                  <th className="px-4 py-3 text-xs font-semibold text-text-muted">{s.colDate}</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((asset) => (
                  <tr key={asset.id} className="border-t border-border/60 first:border-t-0 hover:bg-brand-soft/60">
                    {canManage ? (
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          className="h-5 w-5 accent-primary"
                          checked={selected.has(asset.id)}
                          onChange={() => toggleSelected(asset.id)}
                          aria-label={interpolate(s.selectAria, { name: asset.filename })}
                        />
                      </td>
                    ) : null}
                    <td className="px-4 py-2.5">
                      <button type="button" className="flex min-h-[44px] items-center gap-3 text-left" onClick={() => setDetail(asset)}>
                        <span className="h-14 w-14 shrink-0 overflow-hidden rounded-xl ring-1 ring-border">
                          <FileTile asset={asset} large />
                        </span>
                        <span className="min-w-0">
                          <span className="block max-w-[280px] truncate font-medium text-text-main" title={asset.filename}>
                            {asset.title ?? asset.filename}
                          </span>
                          <span className="block font-mono text-xs text-text-muted">{asset.mimeType}</span>
                          {asset.visibility === "private" ? (
                            <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                              {s.privateBadge}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </td>
                    <td className="tnum px-4 py-2.5 text-text-muted">
                      {asset.width && asset.height ? `${asset.width}×${asset.height}` : "—"}
                    </td>
                    <td className="tnum px-4 py-2.5 text-text-muted">{formatBytes(asset.sizeBytes)}</td>
                    <td className="px-4 py-2.5 text-text-muted">{asset.folder ?? "—"}</td>
                    <td className="px-4 py-2.5 text-text-muted">
                      {dateFmt(libraryView === "trash" && asset.deletedAt ? asset.deletedAt : asset.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pagination */}
      {!loading && total > PAGE_SIZE ? (
        <div className="flex items-center justify-center gap-3">
          <Button
            type="button"
            variant="secondary"
            disabled={page <= 1}
            onClick={() => {
              setPage((p) => Math.max(1, p - 1));
              setSelected(new Set());
            }}
          >
            {s.prevPage}
          </Button>
          <span className="tnum text-sm text-text-muted">{interpolate(s.pageOf, { page, pages: totalPages })}</span>
          <Button
            type="button"
            variant="secondary"
            disabled={page >= totalPages}
            onClick={() => {
              setPage((p) => Math.min(totalPages, p + 1));
              setSelected(new Set());
            }}
          >
            {s.nextPage}
          </Button>
        </div>
      ) : null}

      <MediaDetailDrawer
        asset={detail}
        folders={folderNames}
        canManage={canManage}
        trashed={libraryView === "trash"}
        onClose={() => setDetail(null)}
        onChanged={() => {
          void load();
          void loadFolders();
        }}
        onAssetCreated={(created) => {
          // The editor's derived asset becomes the open detail (its
          // own row tops the refreshed, newest-first list).
          setDetail(created);
          void load();
          void loadFolders();
        }}
      />

      <Modal open={confirmBulkDelete} onClose={() => setConfirmBulkDelete(false)} title={s.deleteBulkTitle} onConfirm={() => void bulkDelete()}>
        <div className="flex gap-3">
          <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger ring-1 ring-inset ring-danger/20">
            <Icon name="alert" size={20} />
          </span>
          <p className="text-sm leading-relaxed text-text-muted">
            {interpolate(s.deleteBulkBody, { count: selected.size })}
          </p>
        </div>
      </Modal>

      <Modal
        open={confirmPermanentDelete}
        onClose={() => setConfirmPermanentDelete(false)}
        title={s.permanentDeleteBulkTitle}
        onConfirm={() => void bulkPermanentDelete()}
      >
        <div className="flex gap-3">
          <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger ring-1 ring-inset ring-danger/20">
            <Icon name="alert" size={20} />
          </span>
          <p className="text-sm leading-relaxed text-text-muted">
            {interpolate(s.permanentDeleteBulkBody, { count: selected.size })}
          </p>
        </div>
      </Modal>

      {/* Duplicate prompt (wave M5) — per-file decision, no silent dedupe */}
      <Modal
        open={dupPrompt !== null}
        onClose={() => setDupPrompt(null)}
        title={s.dupTitle}
        onConfirm={confirmDuplicates}
      >
        <div className="space-y-3">
          <p className="text-sm leading-relaxed text-text-muted">{s.dupIntro}</p>
          <ul className="space-y-2">
            {(dupPrompt?.dupes ?? []).map((dupe, idx) => {
              const existing = dupe.existing[0] as MediaLibraryAsset;
              return (
                <li key={`${dupe.file.name}-${idx}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-card px-3 py-2.5">
                  <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg ring-1 ring-border">
                    <FileTile asset={existing} large />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-text-main" title={dupe.file.name}>
                      {dupe.file.name}
                    </span>
                    <span className="block truncate text-xs text-text-muted" title={existing.filename}>
                      ≈ {existing.title ?? existing.filename}
                    </span>
                  </span>
                  <select
                    className={selectClass}
                    value={dupe.choice}
                    aria-label={dupe.file.name}
                    onChange={(e) => {
                      const choice = e.target.value as PendingDuplicate["choice"];
                      setDupPrompt((prev) =>
                        prev
                          ? { ...prev, dupes: prev.dupes.map((d, i) => (i === idx ? { ...d, choice } : d)) }
                          : prev,
                      );
                    }}
                  >
                    <option value="existing">{s.dupUseExisting}</option>
                    <option value="anyway">{s.dupUploadAnyway}</option>
                  </select>
                </li>
              );
            })}
          </ul>
        </div>
      </Modal>

      {/* Bulk tools (wave M5) */}
      <Modal
        open={bulkTool === "move"}
        onClose={() => setBulkTool(null)}
        title={s.bulkMoveTitle}
        onConfirm={() => {
          const folder = bulkMoveNew.trim() !== "" ? bulkMoveNew.trim() : bulkMoveChoice === "" ? null : bulkMoveChoice;
          void runBulkUpdate({ folder });
        }}
      >
        <div className="space-y-3">
          <label className="grid gap-1.5">
            <span className="text-sm font-medium text-text-main">{s.bulkMoveFolderLabel}</span>
            <select
              className={selectClass}
              value={bulkMoveChoice}
              onChange={(e) => setBulkMoveChoice(e.target.value)}
            >
              <option value="">{s.bulkMoveNone}</option>
              {folderNames.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
          <Input
            label={s.uploadFolderLabel}
            name="bulk-move-new-folder"
            value={bulkMoveNew}
            onChange={(e) => setBulkMoveNew(e.target.value)}
            placeholder={s.uploadFolderPh}
            maxLength={128}
          />
          <p className="text-xs text-text-muted">{s.folderEditHelper}</p>
        </div>
      </Modal>

      <Modal
        open={bulkTool === "alt"}
        onClose={() => setBulkTool(null)}
        title={s.bulkAltTitle}
        onConfirm={() => {
          if (bulkAltTemplate.trim() === "") {
            setNotice({ tone: "error", text: s.bulkAltHelper });
            return;
          }
          void runBulkUpdate({ altTextTemplate: bulkAltTemplate });
        }}
      >
        <div className="space-y-3">
          <Input
            label={s.bulkAltLabel}
            name="bulk-alt-template"
            value={bulkAltTemplate}
            onChange={(e) => setBulkAltTemplate(e.target.value)}
            placeholder={s.bulkAltPh}
            maxLength={500}
          />
          <p className="text-xs text-text-muted">{s.bulkAltHelper}</p>
        </div>
      </Modal>

      <Modal
        open={bulkTool === "rename"}
        onClose={() => setBulkTool(null)}
        title={s.bulkRenameTitle}
        onConfirm={() => {
          if (bulkRenamePrefix.trim() === "") {
            setNotice({ tone: "error", text: s.bulkRenameHelper });
            return;
          }
          const start = Number.parseInt(bulkRenameStart, 10);
          void runBulkUpdate({
            rename: { prefix: bulkRenamePrefix, start: Number.isFinite(start) ? start : 1 },
          });
        }}
      >
        <div className="space-y-3">
          <Input
            label={s.bulkRenamePrefixLabel}
            name="bulk-rename-prefix"
            value={bulkRenamePrefix}
            onChange={(e) => setBulkRenamePrefix(e.target.value)}
            placeholder={s.bulkRenamePrefixPh}
            maxLength={100}
          />
          <Input
            label={s.bulkRenameStartLabel}
            name="bulk-rename-start"
            type="number"
            value={bulkRenameStart}
            onChange={(e) => setBulkRenameStart(e.target.value)}
          />
          <p className="text-xs text-text-muted">{s.bulkRenameHelper}</p>
        </div>
      </Modal>

      {canManage ? <MediaOrphanSweep open={sweepOpen} onClose={() => setSweepOpen(false)} /> : null}
    </div>
  );
}
