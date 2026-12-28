"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { Toast } from "@/components/ui/toast";
import { uploadFilesToLibrary, type MediaLibraryAsset } from "@/media/upload-client";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MEDIA_STRINGS } from "./strings";
import { MediaImageEditor } from "./media-image-editor";
import { apiErrorText } from "@/admin/api-error";

// Media detail drawer — preview + metadata + editable
// altText/title/caption/folder (PATCH /api/v1/admin/media/[id]) and
// soft delete (DELETE same route). In trash mode (wave M3) the edit
// form is replaced by restore / permanent-delete actions. The
// shared Drawer traps focus and returns it to the opener on close.

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0] as string;
  for (let i = 1; i < units.length && value >= 1024; i += 1) {
    value /= 1024;
    unit = units[i] as string;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

export function isImageAsset(asset: Pick<MediaLibraryAsset, "mimeType">): boolean {
  return asset.mimeType.startsWith("image/");
}

export function isVideoAsset(asset: Pick<MediaLibraryAsset, "mimeType">): boolean {
  return asset.mimeType.startsWith("video/");
}

/** "m:ss" (or "h:mm:ss" past an hour) for a duration in seconds. */
export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "—";
  const rounded = Math.round(totalSeconds);
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const sec = rounded % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** One usage row as returned by GET /api/v1/admin/media/[id]/usage
 *  (wave M4) — mirrors src/media/usage.ts MediaUsage. */
export interface MediaUsageItem {
  kind: string;
  id: string;
  label: string;
  field: string;
  url: string;
  href: string | null;
}

function CopyField({ label, value, copyLabel, copiedLabel }: {
  label: string;
  value: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Clipboard API can be unavailable (permissions/insecure ctx):
      // fall back to selecting via a temporary textarea.
      const ta = document.createElement("textarea");
      ta.value = value;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }
  return (
    <div>
      <span className="mb-1.5 block text-sm font-medium text-text-main">{label}</span>
      <div className="flex gap-2">
        <input
          readOnly
          value={value}
          aria-label={label}
          onFocus={(e) => e.target.select()}
          className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-border bg-surface-2 px-3 font-mono text-xs text-text-main"
        />
        <Button type="button" variant="secondary" onClick={copy} className="shrink-0">
          {copied ? <Icon name="check" size={15} /> : null}
          {copied ? copiedLabel : copyLabel}
        </Button>
      </div>
    </div>
  );
}

export function MediaDetailDrawer({ asset, folders, canManage, trashed, onClose, onChanged, onAssetCreated }: {
  asset: MediaLibraryAsset | null;
  folders: string[];
  canManage: boolean;
  /** Wave M3: the asset is being viewed from the trash — metadata
   *  editing is replaced by restore / permanent-delete actions. */
  trashed?: boolean;
  onClose: () => void;
  /** Called after a successful save or delete so the grid refreshes. */
  onChanged: () => void;
  /** Called when the image editor creates a NEW derived asset, so
   *  the parent can refresh and open the new asset's details. */
  onAssetCreated?: (asset: MediaLibraryAsset) => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, MEDIA_STRINGS);
  const [altText, setAltText] = useState("");
  const [title, setTitle] = useState("");
  const [caption, setCaption] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState<"save" | "delete" | "restore" | "permanent" | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmPermanent, setConfirmPermanent] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  // Focal point (wave M1): `focalSaved` mirrors the persisted value,
  // `focalDraft` is the unsaved click position (null draft = follow
  // the saved value).
  const [focalSaved, setFocalSaved] = useState<{ x: number; y: number } | null>(null);
  const [focalDraft, setFocalDraft] = useState<{ x: number; y: number } | null>(null);
  const [focalBusy, setFocalBusy] = useState<"save" | "clear" | null>(null);
  const [focalNotice, setFocalNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  // Usage tracking + replace (wave M4).
  const [usage, setUsage] = useState<{ count: number; usages: MediaUsageItem[] } | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageFailed, setUsageFailed] = useState(false);
  const [replaceBusy, setReplaceBusy] = useState(false);
  const [replaceResult, setReplaceResult] = useState<{
    updated: number;
    skipped: number;
    newAsset: MediaLibraryAsset;
  } | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  // AI tools (wave M8): configured-ness comes from GET
  // /api/v1/admin/media/ai — when neither feature is configured the
  // section below renders NOTHING (the seam stays hidden, per the
  // wave's honesty contract). Suggestions are never auto-saved: a
  // suggestion lands only when the admin clicks "use" on it.
  const [aiStatus, setAiStatus] = useState<{ altText: boolean; bgRemove: boolean } | null>(null);
  const [aiBusy, setAiBusy] = useState<"alt" | "bg" | null>(null);
  const [altSuggestion, setAltSuggestion] = useState<{ bn: string; en: string } | null>(null);
  const [aiNotice, setAiNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [bgResultAsset, setBgResultAsset] = useState<MediaLibraryAsset | null>(null);

  async function loadAiStatus() {
    try {
      const res = await fetch("/api/v1/admin/media/ai");
      if (!res.ok) throw new Error("ai status failed");
      const body = (await res.json().catch(() => ({}))) as {
        data?: { altText?: { configured?: boolean }; bgRemove?: { configured?: boolean } };
      };
      setAiStatus({
        altText: body.data?.altText?.configured === true,
        bgRemove: body.data?.bgRemove?.configured === true,
      });
    } catch {
      // A failed status read hides the AI actions — never show a
      // button whose backing configuration is unknown.
      setAiStatus({ altText: false, bgRemove: false });
    }
  }

  async function loadUsage(assetId: string) {
    setUsageLoading(true);
    setUsageFailed(false);
    try {
      const res = await fetch(`/api/v1/admin/media/${assetId}/usage`);
      if (!res.ok) throw new Error("usage lookup failed");
      const body = (await res.json().catch(() => ({}))) as {
        data?: { count: number; usages: MediaUsageItem[] };
      };
      setUsage(body.data ?? { count: 0, usages: [] });
    } catch {
      setUsage(null);
      setUsageFailed(true);
    } finally {
      setUsageLoading(false);
    }
  }

  useEffect(() => {
    if (asset) {
      setAltText(asset.altText ?? "");
      setTitle(asset.title ?? "");
      setCaption(asset.caption ?? "");
      setFolder(asset.folder ?? "");
      setNotice(null);
      setConfirmDelete(false);
      setConfirmPermanent(false);
      setEditorOpen(false);
      setFocalSaved(
        asset.focalX !== null && asset.focalY !== null ? { x: asset.focalX, y: asset.focalY } : null,
      );
      setFocalDraft(null);
      setFocalNotice(null);
      setUsage(null);
      setUsageFailed(false);
      setReplaceResult(null);
      setAiStatus(null);
      setAltSuggestion(null);
      setAiNotice(null);
      setBgResultAsset(null);
      void loadUsage(asset.id);
      if (isImageAsset(asset)) void loadAiStatus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset]);

  if (!asset) return null;
  const current = asset;

  async function save() {
    setBusy("save");
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/admin/media/${current.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          altText: altText.trim() === "" ? null : altText.trim(),
          title: title.trim() === "" ? null : title.trim(),
          caption: caption.trim() === "" ? null : caption.trim(),
          folder: folder.trim() === "" ? null : folder.trim(),
        }),
      });
      if (!res.ok) throw new Error(interpolate(s.saveFailed, { status: res.status }));
      setNotice({ tone: "success", text: s.saved });
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setBusy(null);
    }
  }

  async function doDelete() {
    setBusy("delete");
    try {
      const res = await fetch(`/api/v1/admin/media/${current.id}`, { method: "DELETE" });
      if (!res.ok) {
        // Wave M4: a 409 carries the server's usage-guard message
        // ("…is used in N place(s) — unlink it before deleting.").
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(apiErrorText(body.error, locale, interpolate(s.deleteFailed, { status: res.status })));
      }
      setConfirmDelete(false);
      onClose();
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
      setConfirmDelete(false);
    } finally {
      setBusy(null);
    }
  }

  // Replace (wave M4): upload the picked file as a NEW library
  // asset through the normal flow, then ask the server to re-point
  // every known usage of this asset at it. The result (updated /
  // skipped) is shown verbatim — skipped references keep pointing
  // at this (now trashed) file, whose storage objects remain.
  async function onReplaceFile(file: File) {
    setReplaceBusy(true);
    setNotice(null);
    setReplaceResult(null);
    try {
      const [uploaded] = await uploadFilesToLibrary([file], { folder: current.folder });
      if (!uploaded || !uploaded.ok || !uploaded.asset) {
        throw new Error(uploaded?.error ?? s.replaceUploadFailed);
      }
      const res = await fetch(`/api/v1/admin/media/${current.id}/replace`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ newAssetId: uploaded.asset.id }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        data?: { updated?: unknown[]; skipped?: unknown[] };
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(apiErrorText(body.error, locale, interpolate(s.replaceFailed, { status: res.status })));
      }
      setReplaceResult({
        updated: body.data?.updated?.length ?? 0,
        skipped: body.data?.skipped?.length ?? 0,
        newAsset: uploaded.asset,
      });
      onChanged();
      void loadUsage(current.id);
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setReplaceBusy(false);
    }
  }

  // AI alt text (wave M8): fetch a suggestion, show both locales,
  // and save ONLY the one the admin clicks "use" on — through the
  // ordinary asset PATCH, exactly like a hand-typed save.
  async function suggestAlt() {
    setAiBusy("alt");
    setAiNotice(null);
    setAltSuggestion(null);
    try {
      const res = await fetch(`/api/v1/admin/media/${current.id}/ai-alt`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as {
        data?: { bn: string; en: string };
        error?: { message?: string };
      };
      if (!res.ok || !body.data) {
        throw new Error(apiErrorText(body.error, locale, interpolate(s.aiAltFailed, { status: res.status })));
      }
      setAltSuggestion(body.data);
    } catch (e) {
      setAiNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setAiBusy(null);
    }
  }

  async function applyAlt(value: string) {
    setAiBusy("alt");
    setAiNotice(null);
    try {
      const res = await fetch(`/api/v1/admin/media/${current.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ altText: value }),
      });
      if (!res.ok) throw new Error(interpolate(s.saveFailed, { status: res.status }));
      setAltText(value);
      setAiNotice({ tone: "success", text: s.aiAltApplied });
      onChanged();
    } catch (e) {
      setAiNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setAiBusy(null);
    }
  }

  // AI background removal (wave M8): the server stores the result
  // as a NEW asset; this asset is untouched. The result is offered
  // through the same "view new asset" path as replace/editor.
  async function runBgRemove() {
    setAiBusy("bg");
    setAiNotice(null);
    setBgResultAsset(null);
    try {
      const res = await fetch(`/api/v1/admin/media/${current.id}/ai-bg`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as {
        data?: { asset: MediaLibraryAsset };
        error?: { message?: string };
      };
      if (!res.ok || !body.data?.asset) {
        throw new Error(apiErrorText(body.error, locale, interpolate(s.aiBgFailed, { status: res.status })));
      }
      setBgResultAsset(body.data.asset);
      setAiNotice({ tone: "success", text: s.aiBgDone });
      onChanged();
    } catch (e) {
      setAiNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setAiBusy(null);
    }
  }

  function kindLabel(kind: string): string {
    switch (kind) {
      case "product": return s.usageKindProduct;
      case "category": return s.usageKindCategory;
      case "brand": return s.usageKindBrand;
      case "review": return s.usageKindReview;
      case "setting": return s.usageKindSetting;
      case "heroSlide": return s.usageKindHeroSlide;
      case "landing": return s.usageKindLanding;
      case "vendorDocument": return s.usageKindVendorDocument;
      default: return kind;
    }
  }

  function fieldLabel(field: string): string {
    switch (field) {
      case "gallery": return s.usageFieldGallery;
      case "ogImage": return s.usageFieldOgImage;
      case "variantImage": return s.usageFieldVariantImage;
      case "image": return s.usageFieldImage;
      case "logo": return s.usageFieldLogo;
      case "favicon": return s.usageFieldFavicon;
      case "photo": return s.usageFieldPhoto;
      case "hero": return s.usageFieldHero;
      case "banner": return s.usageFieldBanner;
      case "kycDocument": return s.usageFieldKycDocument;
      default: return field;
    }
  }

  // Wave M3: trash actions. Restore clears the soft delete;
  // permanent delete removes the storage objects + the row (the
  // API reports per-asset outcomes — a failed object delete keeps
  // the row in the trash and surfaces here as an error).
  async function doRestore() {
    setBusy("restore");
    setNotice(null);
    try {
      const res = await fetch("/api/v1/admin/media/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: [current.id] }),
      });
      if (!res.ok) throw new Error(interpolate(s.restoreFailed, { status: res.status }));
      onClose();
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setBusy(null);
    }
  }

  async function doPermanentDelete() {
    setBusy("permanent");
    setNotice(null);
    try {
      const res = await fetch("/api/v1/admin/media/permanent-delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: [current.id] }),
      });
      if (!res.ok) throw new Error(interpolate(s.permanentDeleteFailed, { status: res.status }));
      const body = (await res.json().catch(() => ({}))) as {
        data?: { results?: { id: string; ok: boolean; failedKeys?: { key: string }[]; error?: string | null }[] };
      };
      const outcome = (body.data?.results ?? []).find((r) => r.id === current.id);
      if (!outcome?.ok) {
        const failedKeys = outcome?.failedKeys?.map((f) => f.key).join(", ");
        throw new Error(
          failedKeys
            ? `${interpolate(s.permanentDeleteFailedCount, { count: 1 })} ${failedKeys}`
            : (outcome?.error ?? s.networkError),
        );
      }
      setConfirmPermanent(false);
      onClose();
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
      setConfirmPermanent(false);
    } finally {
      setBusy(null);
    }
  }

  const focalShown = focalDraft ?? focalSaved;

  async function patchFocal(body: { focalX: number | null; focalY: number | null }, mode: "save" | "clear") {
    setFocalBusy(mode);
    setFocalNotice(null);
    try {
      const res = await fetch(`/api/v1/admin/media/${current.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(interpolate(s.saveFailed, { status: res.status }));
      if (mode === "save" && focalDraft) setFocalSaved(focalDraft);
      if (mode === "clear") {
        setFocalSaved(null);
        setFocalDraft(null);
      } else {
        setFocalDraft(null);
      }
      setFocalNotice({ tone: "success", text: mode === "save" ? s.focalSaved : s.focalCleared });
      onChanged();
    } catch (e) {
      setFocalNotice({ tone: "error", text: apiErrorText(e instanceof Error ? e : undefined, locale, s.networkError)});
    } finally {
      setFocalBusy(null);
    }
  }

  function onPreviewClick(e: React.MouseEvent<HTMLSpanElement>) {
    if (!canManage || trashed) return;
    // The span hugs the rendered image exactly (the img keeps its
    // natural aspect), so element fractions ARE image fractions.
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    const y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
    setFocalDraft({ x, y });
    setFocalNotice(null);
  }

  const dims = current.width && current.height ? `${current.width} × ${current.height}` : "—";
  const dateText = new Date(current.createdAt).toLocaleString(locale === "bn" ? "bn-BD" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  return (
    <>
      <Drawer
        open
        onClose={onClose}
        title={s.detailTitle}
        footer={
          canManage ? (
            trashed ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="destructive" onClick={() => setConfirmPermanent(true)} disabled={busy !== null}>
                  {s.permanentDelete}
                </Button>
                <span className="flex-1" />
                <Button type="button" variant="gradient" onClick={() => void doRestore()} loading={busy === "restore"}>
                  {s.restore}
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="destructive" onClick={() => setConfirmDelete(true)} disabled={busy !== null}>
                  {s.deleteBtn}
                </Button>
                {isImageAsset(current) ? (
                  <Button type="button" variant="secondary" onClick={() => setEditorOpen(true)} disabled={busy !== null}>
                    <Icon name="crop" size={15} /> {s.editImageBtn}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => replaceInputRef.current?.click()}
                  disabled={busy !== null || replaceBusy || replaceResult !== null}
                  loading={replaceBusy}
                >
                  <Icon name="refresh-ccw" size={15} /> {replaceBusy ? s.replaceRunning : s.replaceBtn}
                </Button>
                <span className="flex-1" />
                <Button type="button" variant="gradient" onClick={save} loading={busy === "save"}>
                  {busy === "save" ? s.saving : s.save}
                </Button>
              </div>
            )
          ) : undefined
        }
      >
        <div className="grid gap-4">
          {isImageAsset(current) ? (
            <div className="flex justify-center rounded-2xl bg-surface-2 ring-1 ring-border">
              <span
                className={`relative inline-block ${canManage ? "cursor-crosshair" : ""}`}
                onClick={onPreviewClick}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={current.variants?.medium?.url ?? current.url}
                  alt={current.altText ?? current.filename}
                  draggable={false}
                  className="block max-h-72 w-auto max-w-full rounded-2xl"
                />
                {focalShown ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute z-10 flex h-8 w-8 items-center justify-center"
                    style={{
                      left: `${focalShown.x * 100}%`,
                      top: `${focalShown.y * 100}%`,
                      transform: "translate(-50%, -50%)",
                    }}
                  >
                    <span className="block h-4 w-4 rounded-full border-2 border-white bg-primary-strong shadow ring-1 ring-black/30" />
                  </span>
                ) : null}
              </span>
            </div>
          ) : isVideoAsset(current) ? (
            <div className="flex justify-center rounded-2xl bg-black ring-1 ring-border">
              <video
                src={current.url}
                poster={current.variants?.medium?.url ?? current.variants?.thumb?.url ?? undefined}
                controls
                preload="metadata"
                className="block max-h-72 w-full rounded-2xl"
              />
            </div>
          ) : (
            <div className="flex h-40 flex-col items-center justify-center gap-2 rounded-2xl bg-surface-2 ring-1 ring-border">
              <span className="rounded-md bg-brand-soft px-2.5 py-1 font-mono text-xs font-semibold uppercase text-primary-strong">
                {current.mimeType.split("/")[1] ?? current.mimeType}
              </span>
              <span className="max-w-full truncate px-4 text-sm text-text-muted">{current.filename}</span>
              <a
                href={current.url}
                target="_blank"
                rel="noreferrer"
                download={current.filename}
                className="text-sm font-medium text-primary-strong hover:underline"
              >
                {s.openFile}
              </a>
            </div>
          )}

          {trashed ? (
            <div role="note" className="rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm leading-relaxed text-text-main">
              {interpolate(s.trashedNotice, {
                date: current.deletedAt
                  ? new Date(current.deletedAt).toLocaleString(locale === "bn" ? "bn-BD" : "en-GB", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })
                  : "—",
              })}
            </div>
          ) : null}

          {isImageAsset(current) && !trashed ? (
            <div className="grid gap-2 rounded-2xl border border-border/60 bg-card px-4 py-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-text-main">
                <Icon name="map-pin" size={15} /> {s.focalTitle}
                {focalShown ? (
                  <span className="tnum text-xs font-normal text-text-muted">
                    {interpolate(s.focalCurrent, {
                      x: Math.round(focalShown.x * 100),
                      y: Math.round(focalShown.y * 100),
                    })}
                  </span>
                ) : null}
              </p>
              <p className="text-xs leading-relaxed text-text-muted">{s.focalHint}</p>
              {canManage ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={focalDraft === null || focalBusy !== null}
                    loading={focalBusy === "save"}
                    onClick={() => focalDraft && void patchFocal({ focalX: focalDraft.x, focalY: focalDraft.y }, "save")}
                  >
                    {s.focalSave}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={focalSaved === null || focalBusy !== null}
                    loading={focalBusy === "clear"}
                    onClick={() => void patchFocal({ focalX: null, focalY: null }, "clear")}
                  >
                    {s.focalClear}
                  </Button>
                </div>
              ) : null}
              {focalNotice ? <Toast tone={focalNotice.tone}>{focalNotice.text}</Toast> : null}
            </div>
          ) : null}

          {notice ? <Toast tone={notice.tone}>{notice.text}</Toast> : null}

          {/* Usage tracking (wave M4): where this file's URL is
              referenced, from GET /api/v1/admin/media/[id]/usage. */}
          <div className="grid gap-2 rounded-2xl border border-border/60 bg-card px-4 py-3">
            <p className="flex items-center gap-1.5 text-sm font-medium text-text-main">
              {s.usageTitle}
              {usage ? (
                <span className="tnum text-xs font-normal text-text-muted">
                  {interpolate(s.usageCount, { count: usage.count })}
                </span>
              ) : null}
            </p>
            {usageLoading ? <p className="text-xs text-text-muted">{s.usageLoading}</p> : null}
            {usageFailed ? <p className="text-xs text-danger">{s.usageFailed}</p> : null}
            {usage && usage.count === 0 ? (
              <p className="text-xs leading-relaxed text-text-muted">{s.usageNone}</p>
            ) : null}
            {usage && usage.count > 0 ? (
              <ul className="grid gap-1.5">
                {usage.usages.map((u, i) => (
                  <li key={`${u.kind}-${u.id}-${u.field}-${i}`} className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate text-text-main" title={u.label}>
                      <span className="text-text-muted">
                        {kindLabel(u.kind)} · {fieldLabel(u.field)}:{" "}
                      </span>
                      {u.label}
                    </span>
                    {u.href ? (
                      <a href={u.href} className="shrink-0 text-xs font-medium text-primary-strong hover:underline">
                        {s.usageOpen}
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-xs leading-relaxed text-text-muted">{s.usageNote}</p>
            {replaceResult ? (
              <div className="grid gap-1.5 border-t border-border/60 pt-2">
                <Toast tone="success">
                  {interpolate(s.replaceDone, { count: replaceResult.updated })}
                </Toast>
                {replaceResult.skipped > 0 ? (
                  <Toast tone="error">
                    {interpolate(s.replaceSkippedLine, { count: replaceResult.skipped })}
                  </Toast>
                ) : null}
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => onAssetCreated?.(replaceResult.newAsset)}
                  >
                    {s.replaceViewNew}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          <input
            ref={replaceInputRef}
            type="file"
            className="hidden"
            accept={isImageAsset(current) ? "image/*" : isVideoAsset(current) ? "video/mp4,video/webm" : undefined}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void onReplaceFile(file);
            }}
          />

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <div className="col-span-2 min-w-0">
              <dt className="text-xs font-medium text-text-muted">{s.fieldFilename}</dt>
              <dd className="truncate font-medium text-text-main" title={current.filename}>{current.filename}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-text-muted">{s.fieldMime}</dt>
              <dd className="font-mono text-xs text-text-main">{current.mimeType}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-text-muted">{s.fieldDims}</dt>
              <dd className="tnum text-text-main">{dims}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-text-muted">{s.fieldSize}</dt>
              <dd className="tnum text-text-main">{formatBytes(current.sizeBytes)}</dd>
            </div>
            {current.durationSeconds != null ? (
              <div>
                <dt className="text-xs font-medium text-text-muted">{s.fieldDuration}</dt>
                <dd className="tnum text-text-main">{formatDuration(current.durationSeconds)}</dd>
              </div>
            ) : null}
            <div>
              <dt className="text-xs font-medium text-text-muted">{s.fieldUploaded}</dt>
              <dd className="text-text-main">{dateText}</dd>
            </div>
          </dl>

          {current.visibility === "private" ? (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
              <span className="font-bold uppercase tracking-wide">{s.privateBadge}</span> — {s.privateNote}
            </p>
          ) : null}
          <CopyField label={s.fieldUrl} value={current.url} copyLabel={s.copy} copiedLabel={s.copied} />
          {current.variants?.thumb ? (
            <CopyField label={s.fieldThumbUrl} value={current.variants.thumb.url} copyLabel={s.copy} copiedLabel={s.copied} />
          ) : null}
          {current.variants?.medium ? (
            <CopyField label={s.fieldMediumUrl} value={current.variants.medium.url} copyLabel={s.copy} copiedLabel={s.copied} />
          ) : null}
          {current.variants?.large ? (
            <CopyField label={s.fieldLargeUrl} value={current.variants.large.url} copyLabel={s.copy} copiedLabel={s.copied} />
          ) : null}

          {/* AI tools (wave M8): rendered ONLY when the status
              endpoint reports a configured provider — with no key
              set, this section does not exist in the drawer at
              all. Private assets are excluded here too (and the
              API refuses them): their bytes never leave for an
              external provider. */}
          {canManage &&
          !trashed &&
          isImageAsset(current) &&
          current.visibility !== "private" &&
          aiStatus &&
          (aiStatus.altText || aiStatus.bgRemove) ? (
            <div className="grid gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3">
              <p className="text-sm font-medium text-text-main">{s.aiToolsTitle}</p>
              {aiStatus.altText ? (
                <div className="grid gap-2">
                  <div>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={aiBusy !== null}
                      loading={aiBusy === "alt"}
                      onClick={() => void suggestAlt()}
                    >
                      {aiBusy === "alt" ? s.aiAltRunning : s.aiAltSuggestBtn}
                    </Button>
                  </div>
                  {altSuggestion ? (
                    <div className="grid gap-2">
                      {(
                        [
                          { label: s.aiAltBnLabel, value: altSuggestion.bn },
                          { label: s.aiAltEnLabel, value: altSuggestion.en },
                        ] as const
                      ).map((row) => (
                        <div key={row.label} className="grid gap-1 rounded-xl bg-surface-2 px-3 py-2 ring-1 ring-border">
                          <span className="text-xs font-medium text-text-muted">{row.label}</span>
                          <span className="text-sm leading-relaxed text-text-main">{row.value}</span>
                          <div>
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={aiBusy !== null}
                              onClick={() => void applyAlt(row.value)}
                            >
                              {s.aiAltUseBtn}
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {aiStatus.bgRemove ? (
                <div className="grid gap-2 border-t border-border/60 pt-3">
                  <div>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={aiBusy !== null}
                      loading={aiBusy === "bg"}
                      onClick={() => void runBgRemove()}
                    >
                      {aiBusy === "bg" ? s.aiBgRunning : s.aiBgBtn}
                    </Button>
                  </div>
                  <p className="text-xs leading-relaxed text-text-muted">{s.aiBgNote}</p>
                  {bgResultAsset ? (
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => onAssetCreated?.(bgResultAsset)}
                      >
                        {s.aiBgViewResult}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {aiNotice ? <Toast tone={aiNotice.tone}>{aiNotice.text}</Toast> : null}
            </div>
          ) : null}

          {!trashed ? (
          <div className="grid gap-3 border-t border-border/60 pt-4">
            <Input
              label={s.altTextLabel}
              name="altText"
              value={altText}
              disabled={!canManage}
              onChange={(e) => setAltText(e.target.value)}
              placeholder={s.altTextPh}
              maxLength={500}
            />
            <Input
              label={s.titleLabel}
              name="title"
              value={title}
              disabled={!canManage}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={s.titlePh}
              maxLength={500}
            />
            <Textarea
              label={s.captionLabel}
              name="caption"
              rows={2}
              value={caption}
              disabled={!canManage}
              onChange={(e) => setCaption(e.target.value)}
              placeholder={s.captionPh}
              maxLength={1000}
            />
            <div>
              <Input
                label={s.folderEditLabel}
                name="folder"
                value={folder}
                disabled={!canManage}
                onChange={(e) => setFolder(e.target.value)}
                placeholder={s.folderEditPh}
                helper={s.folderEditHelper}
                maxLength={128}
                list="media-folder-options"
              />
              <datalist id="media-folder-options">
                {folders.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </div>
          </div>
          ) : null}
        </div>
      </Drawer>

      {editorOpen ? (
        <MediaImageEditor
          asset={current}
          onClose={() => setEditorOpen(false)}
          onCreated={(created) => {
            setEditorOpen(false);
            onAssetCreated?.(created);
          }}
        />
      ) : null}

      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} title={s.deleteOneTitle} onConfirm={doDelete}>
        <div className="flex gap-3">
          <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger ring-1 ring-inset ring-danger/20">
            <Icon name="alert" size={20} />
          </span>
          <p className="text-sm leading-relaxed text-text-muted">
            {interpolate(s.deleteBody, { name: current.filename })}
            {usage && usage.count > 0 ? (
              <>
                {" "}
                <span className="font-medium text-danger">
                  {interpolate(s.deleteInUseWarning, { count: usage.count })}
                </span>
              </>
            ) : null}
          </p>
        </div>
      </Modal>

      <Modal
        open={confirmPermanent}
        onClose={() => setConfirmPermanent(false)}
        title={s.permanentDeleteOneTitle}
        onConfirm={() => void doPermanentDelete()}
      >
        <div className="flex gap-3">
          <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger ring-1 ring-inset ring-danger/20">
            <Icon name="alert" size={20} />
          </span>
          <p className="text-sm leading-relaxed text-text-muted">
            {interpolate(s.permanentDeleteBody, { name: current.filename })}
          </p>
        </div>
      </Modal>
    </>
  );
}
