"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";
import { Toast } from "@/components/ui/toast";
import { uploadFilesToLibrary, type MediaLibraryAsset } from "@/media/upload-client";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { MEDIA_STRINGS } from "./strings";

// Media image editor (wave M1) — crop (freeform + aspect presets),
// rotate in 90° steps, flip horizontal/vertical, all on canvas in
// the browser: uploads are presigned direct-to-storage, so the
// server never sees bytes and NO server-side editing exists. The
// source is fetched back from its public URL (needs read CORS on
// the bucket — the same CORS the direct uploads already require;
// a failure surfaces as an honest load error, never a silent no-op).
//
// Saving NEVER touches the original: the edited result uploads as
// a brand-new asset through the normal ticket/confirm flow (so it
// gets thumb + medium renditions from the standard pipeline),
// titled "<original title> (edited)".

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const FULL_CROP: CropRect = { x: 0, y: 0, w: 1, h: 1 };
const MIN_SIZE = 0.05;

const ASPECTS: { key: string; label: string; ratio: number | null }[] = [
  { key: "free", label: "", ratio: null },
  { key: "1:1", label: "1:1", ratio: 1 },
  { key: "4:5", label: "4:5", ratio: 4 / 5 },
  { key: "16:9", label: "16:9", ratio: 16 / 9 },
  { key: "og", label: "1200×630", ratio: 1200 / 630 },
];

type DragMode =
  | { kind: "move"; startX: number; startY: number; rect: CropRect }
  | { kind: "nw" | "ne" | "sw" | "se"; startX: number; startY: number; rect: CropRect };

function clampRect(r: CropRect): CropRect {
  const w = Math.min(1, Math.max(MIN_SIZE, r.w));
  const h = Math.min(1, Math.max(MIN_SIZE, r.h));
  const x = Math.min(1 - w, Math.max(0, r.x));
  const y = Math.min(1 - h, Math.max(0, r.y));
  return { x, y, w, h };
}

/** Largest rect of the given ratio (w/h, in IMAGE pixels) that fits
 *  inside `within`, centred on `within`'s centre. Fractions are of
 *  the image's own width/height, so the ratio is computed through
 *  the image's pixel dimensions. */
function fitAspect(within: CropRect, ratio: number, imgW: number, imgH: number): CropRect {
  const targetWpx = ratio * (within.h * imgH);
  let w = within.w;
  let h = within.h;
  if (within.w * imgW > targetWpx) {
    w = targetWpx / imgW;
  } else {
    h = (within.w * imgW) / ratio / imgH;
  }
  const cx = within.x + within.w / 2;
  const cy = within.y + within.h / 2;
  return clampRect({ x: cx - w / 2, y: cy - h / 2, w, h });
}

export function MediaImageEditor({ asset, onClose, onCreated }: {
  asset: MediaLibraryAsset;
  onClose: () => void;
  /** Called with the NEW asset after a successful save. */
  onCreated: (asset: MediaLibraryAsset) => void;
}) {
  const { locale } = useLocale();
  const s = pick(locale, MEDIA_STRINGS);

  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [turns, setTurns] = useState(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [crop, setCrop] = useState<CropRect>(FULL_CROP);
  const [aspect, setAspect] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const bitmapRef = useRef<ImageBitmap | null>(null);
  const workRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragMode | null>(null);
  const [, setWorkTick] = useState(0);

  /* Load the source bytes (public URL → blob → bitmap). */
  useEffect(() => {
    let cancelled = false;
    setLoadState("loading");
    (async () => {
      try {
        const res = await fetch(asset.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const bitmap = await createImageBitmap(blob);
        if (cancelled) {
          bitmap.close();
          return;
        }
        bitmapRef.current?.close();
        bitmapRef.current = bitmap;
        setTurns(0);
        setFlipH(false);
        setFlipV(false);
        setCrop(FULL_CROP);
        setAspect(null);
        setLoadState("ready");
      } catch {
        if (!cancelled) setLoadState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asset.url]);

  useEffect(
    () => () => {
      bitmapRef.current?.close();
      bitmapRef.current = null;
    },
    [],
  );

  /* Rebuild the working canvas whenever orientation changes. The
   * working canvas IS the stage image (rendered directly), and the
   * crop output is drawn from it — one source of truth. */
  useEffect(() => {
    const bitmap = bitmapRef.current;
    const canvas = workRef.current;
    if (loadState !== "ready" || !bitmap || !canvas) return;
    const swap = turns % 2 === 1;
    canvas.width = swap ? bitmap.height : bitmap.width;
    canvas.height = swap ? bitmap.width : bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((turns * Math.PI) / 2);
    ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
    ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    ctx.restore();
    setWorkTick((t) => t + 1);
  }, [loadState, turns, flipH, flipV]);

  const workSize = (() => {
    const canvas = workRef.current;
    return canvas ? { w: canvas.width, h: canvas.height } : { w: 0, h: 0 };
  })();

  function applyAspect(ratio: number | null) {
    setAspect(ratio);
    if (ratio !== null && workSize.w > 0) {
      setCrop((prev) => fitAspect(prev, ratio, workSize.w, workSize.h));
    }
  }

  function resetCrop() {
    if (aspect !== null && workSize.w > 0) setCrop(fitAspect(FULL_CROP, aspect, workSize.w, workSize.h));
    else setCrop(FULL_CROP);
  }

  /* ---- crop pointer interactions (fractions of the stage box) ---- */

  function stageFraction(e: React.PointerEvent): { fx: number; fy: number } {
    const box = stageRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return { fx: 0, fy: 0 };
    return {
      fx: (e.clientX - box.left) / box.width,
      fy: (e.clientY - box.top) / box.height,
    };
  }

  function onDragStart(mode: DragMode["kind"]) {
    return (e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const { fx, fy } = stageFraction(e);
      dragRef.current = { kind: mode, startX: fx, startY: fy, rect: crop } as DragMode;
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    };
  }

  function onDragMove(e: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const { fx, fy } = stageFraction(e);
    const dx = fx - drag.startX;
    const dy = fy - drag.startY;
    const r = drag.rect;
    if (drag.kind === "move") {
      setCrop(clampRect({ ...r, x: r.x + dx, y: r.y + dy }));
      return;
    }
    // Resize from a corner; the opposite corner stays anchored.
    let { x, y, w, h } = r;
    if (drag.kind === "se" || drag.kind === "ne") w = r.w + dx;
    if (drag.kind === "sw" || drag.kind === "nw") {
      x = r.x + dx;
      w = r.w - dx;
    }
    if (drag.kind === "se" || drag.kind === "sw") h = r.h + dy;
    if (drag.kind === "ne" || drag.kind === "nw") {
      y = r.y + dy;
      h = r.h - dy;
    }
    if (w < MIN_SIZE) {
      if (drag.kind === "sw" || drag.kind === "nw") x = r.x + r.w - MIN_SIZE;
      w = MIN_SIZE;
    }
    if (h < MIN_SIZE) {
      if (drag.kind === "ne" || drag.kind === "nw") y = r.y + r.h - MIN_SIZE;
      h = MIN_SIZE;
    }
    if (aspect !== null && workSize.w > 0) {
      // Keep the dragged corner on the pointer's dominant axis and
      // derive the other dimension from the ratio.
      const ratioPx = (aspect * workSize.h) / workSize.w; // h-fraction per w-fraction
      const anchoredBottom = drag.kind === "ne" || drag.kind === "nw";
      const newH = w * ratioPx;
      y = anchoredBottom ? r.y + r.h - newH : r.y;
      h = newH;
      if (h > 1 || y < 0 || y + h > 1) {
        // Ratio-preserving height overflows: derive from height instead.
        const fullH = anchoredBottom ? r.y + r.h : 1 - r.y;
        h = Math.min(h, fullH);
        w = h / ratioPx;
        y = anchoredBottom ? r.y + r.h - h : r.y;
        if (drag.kind === "sw" || drag.kind === "nw") x = r.x + r.w - w;
        else x = r.x;
      }
    }
    setCrop(clampRect({ x, y, w, h }));
  }

  function onDragEnd() {
    dragRef.current = null;
  }

  /* ---- save: render the crop at natural resolution, upload new ---- */

  async function saveAsNew() {
    const work = workRef.current;
    if (!work || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const sx = Math.round(crop.x * work.width);
      const sy = Math.round(crop.y * work.height);
      const sw = Math.max(1, Math.round(crop.w * work.width));
      const sh = Math.max(1, Math.round(crop.h * work.height));
      const out = document.createElement("canvas");
      out.width = sw;
      out.height = sh;
      const ctx = out.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.drawImage(work, sx, sy, sw, sh, 0, 0, sw, sh);
      const encode = (type: string, quality?: number): Promise<Blob | null> =>
        new Promise((resolve) => out.toBlob(resolve, type, quality));
      let blob = await encode("image/webp", 0.9);
      let ext = "webp";
      let type = "image/webp";
      if (!blob && asset.mimeType === "image/png") {
        blob = await encode("image/png");
        ext = "png";
        type = "image/png";
      }
      if (!blob) throw new Error("encode failed");
      const stem = asset.filename.replace(/\.[^.]+$/, "") || "image";
      const file = new File([blob], `${stem}-edited.${ext}`, { type });
      const baseTitle = asset.title ?? stem;
      const [result] = await uploadFilesToLibrary([file], {
        folder: asset.folder,
        meta: { title: `${baseTitle} ${s.editedSuffix}`, altText: asset.altText },
      });
      if (!result || !result.ok || !result.asset) {
        throw new Error(result?.error ?? s.editorSaveFailed);
      }
      onCreated(result.asset);
    } catch (e) {
      setNotice({
        tone: "error",
        text: e instanceof Error && e.message !== "encode failed" && e.message !== "no 2d context"
          ? e.message
          : s.editorSaveFailed,
      });
    } finally {
      setSaving(false);
    }
  }

  const toolBtn =
    "inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-sm font-medium text-text-main transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";
  const handleCls =
    "absolute z-20 flex h-11 w-11 items-center justify-center touch-none";
  const handleDot = "block h-4 w-4 rounded-full border-2 border-white bg-primary-strong shadow";

  return (
    <Modal
      open
      onClose={onClose}
      title={interpolate(s.editorTitle, { name: asset.title ?? asset.filename })}
    >
      <div className="grid gap-4">
        {loadState === "loading" ? (
          <p className="py-10 text-center text-sm text-text-muted">{s.editorLoading}</p>
        ) : loadState === "error" ? (
          <div role="alert" className="rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3.5 text-sm text-text-main">
            {s.editorLoadFailed}
          </div>
        ) : (
          <>
            {/* Stage: the working canvas with the crop overlay. */}
            <div
              ref={stageRef}
              className="relative mx-auto w-full max-w-[520px] select-none overflow-hidden rounded-2xl bg-surface-2 ring-1 ring-border"
              onPointerMove={onDragMove}
              onPointerUp={onDragEnd}
              onPointerCancel={onDragEnd}
            >
              <canvas ref={workRef} className="block h-auto w-full" aria-label={asset.altText ?? asset.filename} />
              {/* Dimmed surround + crop box */}
              <div className="pointer-events-none absolute inset-0 z-10">
                <div
                  className="absolute rounded-sm shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] ring-2 ring-white/90"
                  style={{
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.w * 100}%`,
                    height: `${crop.h * 100}%`,
                  }}
                />
              </div>
              <div
                className="absolute z-10 cursor-move touch-none"
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.w * 100}%`,
                  height: `${crop.h * 100}%`,
                }}
                onPointerDown={onDragStart("move")}
                role="presentation"
              />
              {(
                [
                  ["nw", crop.x, crop.y, "cursor-nwse-resize"],
                  ["ne", crop.x + crop.w, crop.y, "cursor-nesw-resize"],
                  ["sw", crop.x, crop.y + crop.h, "cursor-nesw-resize"],
                  ["se", crop.x + crop.w, crop.y + crop.h, "cursor-nwse-resize"],
                ] as const
              ).map(([kind, fx, fy, cursor]) => (
                <span
                  key={kind}
                  className={`${handleCls} ${cursor}`}
                  style={{ left: `calc(${fx * 100}% - 22px)`, top: `calc(${fy * 100}% - 22px)` }}
                  onPointerDown={onDragStart(kind)}
                  role="presentation"
                >
                  <span className={handleDot} />
                </span>
              ))}
            </div>

            {/* Aspect presets */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-text-main">{s.editorCropLabel}</span>
              {ASPECTS.map((a) => (
                <button
                  key={a.key}
                  type="button"
                  className={`${toolBtn} ${aspect === a.ratio ? "border-primary bg-brand-soft text-primary-strong" : ""}`}
                  aria-pressed={aspect === a.ratio}
                  onClick={() => applyAspect(a.ratio)}
                >
                  {a.key === "free" ? s.editorCropFree : a.label}
                </button>
              ))}
              <Button type="button" variant="secondary" onClick={resetCrop}>
                {s.editorResetCrop}
              </Button>
            </div>

            {/* Orientation tools */}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={toolBtn}
                onClick={() => {
                  setTurns((t) => (t + 1) % 4);
                  setCrop(FULL_CROP);
                }}
              >
                <Icon name="rotate-cw" size={16} /> {s.editorRotate}
              </button>
              <button
                type="button"
                className={`${toolBtn} ${flipH ? "border-primary bg-brand-soft text-primary-strong" : ""}`}
                aria-pressed={flipH}
                onClick={() => setFlipH((v) => !v)}
              >
                <Icon name="flip-horizontal" size={16} /> {s.editorFlipH}
              </button>
              <button
                type="button"
                className={`${toolBtn} ${flipV ? "border-primary bg-brand-soft text-primary-strong" : ""}`}
                aria-pressed={flipV}
                onClick={() => setFlipV((v) => !v)}
              >
                <Icon name="flip-vertical" size={16} /> {s.editorFlipV}
              </button>
            </div>

            <p className="text-xs leading-relaxed text-text-muted">{s.editorHint}</p>
            <p className="text-xs leading-relaxed text-text-muted">{s.editorSavedNote}</p>
          </>
        )}

        {notice ? <Toast tone={notice.tone}>{notice.text}</Toast> : null}

        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {s.cancel}
          </Button>
          <span className="flex-1" />
          <Button
            type="button"
            variant="gradient"
            onClick={() => void saveAsNew()}
            loading={saving}
            disabled={loadState !== "ready" || saving}
          >
            <Icon name="crop" size={16} /> {saving ? s.editorSavingNew : s.editorSaveNew}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
