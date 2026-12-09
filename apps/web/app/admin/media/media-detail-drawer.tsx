"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { Toast } from "@/components/ui/toast";
import type { MediaLibraryAsset } from "@/media/upload-client";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MEDIA_STRINGS } from "./strings";
import { MediaImageEditor } from "./media-image-editor";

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
    }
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
      setNotice({ tone: "error", text: e instanceof Error ? e.message : s.networkError });
    } finally {
      setBusy(null);
    }
  }

  async function doDelete() {
    setBusy("delete");
    try {
      const res = await fetch(`/api/v1/admin/media/${current.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(interpolate(s.deleteFailed, { status: res.status }));
      setConfirmDelete(false);
      onClose();
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : s.networkError });
      setConfirmDelete(false);
    } finally {
      setBusy(null);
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
      setNotice({ tone: "error", text: e instanceof Error ? e.message : s.networkError });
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
      setNotice({ tone: "error", text: e instanceof Error ? e.message : s.networkError });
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
      setFocalNotice({ tone: "error", text: e instanceof Error ? e.message : s.networkError });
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
                    <span className="block h-4 w-4 rounded-full border-2 border-white bg-brand-600 shadow ring-1 ring-black/30" />
                  </span>
                ) : null}
              </span>
            </div>
          ) : (
            <div className="flex h-40 flex-col items-center justify-center gap-2 rounded-2xl bg-surface-2 ring-1 ring-border">
              <span className="rounded-md bg-brand-soft px-2.5 py-1 font-mono text-xs font-semibold uppercase text-brand-600">
                {current.mimeType.split("/")[1] ?? current.mimeType}
              </span>
              <span className="max-w-full truncate px-4 text-sm text-text-muted">{current.filename}</span>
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
            <div>
              <dt className="text-xs font-medium text-text-muted">{s.fieldUploaded}</dt>
              <dd className="text-text-main">{dateText}</dd>
            </div>
          </dl>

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
