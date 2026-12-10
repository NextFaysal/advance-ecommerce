"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import {
  invalidateMediaWatermarkConfig,
  type MediaWatermarkPosition,
} from "@/media/watermark";
import { MEDIA_STRINGS } from "./strings";

// Watermark settings card (wave M6) — edits the media.watermark_*
// settings through the canonical POST /api/v1/admin/settings (the
// store-name-card pattern: audited, one POST per changed key, so
// saving requires settings.edit on top of media.manage — a 403 is
// surfaced with that explanation, never swallowed). Initial values
// are resolved server-side by the page. After a successful save the
// upload pipeline's memoised config is invalidated, so the next
// upload in this session already uses the new values.

export interface MediaWatermarkInitial {
  enabled: boolean;
  /** Opacity as a percent, 5..100 (the setting stores 0..1). */
  opacityPercent: number;
  position: MediaWatermarkPosition;
  /** Mark width as a percent of the rendition width, 5..50 (the
   *  stored setting's own shape). */
  scalePercent: number;
}

const selectClass =
  "min-h-[44px] rounded-xl border border-border bg-card px-3 text-sm text-text-main focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";

export function MediaWatermarkCard({
  initial,
  canManage,
}: {
  initial: MediaWatermarkInitial;
  canManage: boolean;
}) {
  const { locale } = useLocale();
  const s = pick(locale, MEDIA_STRINGS);
  const isBn = locale === "bn";

  const [enabled, setEnabled] = useState(initial.enabled);
  const [opacityPercent, setOpacityPercent] = useState(initial.opacityPercent);
  const [position, setPosition] = useState<MediaWatermarkPosition>(initial.position);
  const [scalePercent, setScalePercent] = useState(initial.scalePercent);
  const [saved, setSaved] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const disabled = !canManage || saving;

  async function handleSave() {
    const fields: { key: string; value: string; changed: boolean }[] = [
      { key: "media.watermark_enabled", value: enabled ? "true" : "false", changed: enabled !== saved.enabled },
      {
        key: "media.watermark_opacity",
        value: String(Number((opacityPercent / 100).toFixed(2))),
        changed: opacityPercent !== saved.opacityPercent,
      },
      { key: "media.watermark_position", value: position, changed: position !== saved.position },
      { key: "media.watermark_scale", value: String(scalePercent), changed: scalePercent !== saved.scalePercent },
    ];
    const changed = fields.filter((f) => f.changed);
    if (changed.length === 0) {
      setStatus({ tone: "success", text: s.watermarkSaved });
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const reason = isBn ? "মিডিয়া ওয়াটারমার্ক সেটিংস আপডেট" : "Media watermark settings update";
      const results = await Promise.all(
        changed.map(async (field) => {
          const res = await fetch("/api/v1/admin/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: field.key, value: field.value, reason }),
          });
          return res.status;
        }),
      );
      const forbidden = results.includes(403);
      const failed = results.find((code) => code < 200 || code >= 300);
      if (failed !== undefined) {
        setStatus({
          tone: "error",
          text: forbidden ? s.watermarkNeedSettingsEdit : interpolate(s.watermarkSaveFailed, { status: failed }),
        });
        return;
      }
      const next = { enabled, opacityPercent, position, scalePercent };
      setSaved(next);
      invalidateMediaWatermarkConfig();
      setStatus({ tone: "success", text: s.watermarkSaved });
    } catch {
      setStatus({ tone: "error", text: interpolate(s.watermarkSaveFailed, { status: 0 }) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-2xl border border-border/60 bg-card p-4 shadow-xs">
      <h2 className="text-sm font-semibold text-text-main">{s.watermarkTitle}</h2>
      <p className="mt-1 max-w-3xl text-xs leading-relaxed text-text-muted">{s.watermarkDesc}</p>
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-text-main">
          <input
            type="checkbox"
            className="h-5 w-5 accent-brand-600"
            checked={enabled}
            disabled={disabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          {s.watermarkEnabled}
        </label>
        <label className="grid gap-1.5">
          <span className="text-sm font-medium text-text-main">
            {s.watermarkOpacity} — <span className="tnum">{opacityPercent}%</span>
          </span>
          <input
            type="range"
            min={5}
            max={100}
            step={5}
            value={opacityPercent}
            disabled={disabled}
            onChange={(e) => setOpacityPercent(Number(e.target.value))}
            className="h-11 w-44 accent-brand-600"
            aria-label={s.watermarkOpacity}
          />
        </label>
        <label className="grid gap-1.5">
          <span className="text-sm font-medium text-text-main">{s.watermarkPosition}</span>
          <select
            className={selectClass}
            value={position}
            disabled={disabled}
            onChange={(e) => setPosition(e.target.value as MediaWatermarkPosition)}
          >
            <option value="bottom-right">{s.watermarkPosBottomRight}</option>
            <option value="bottom-left">{s.watermarkPosBottomLeft}</option>
            <option value="centre">{s.watermarkPosCentre}</option>
          </select>
        </label>
        <label className="grid gap-1.5">
          <span className="text-sm font-medium text-text-main">{s.watermarkScale}</span>
          <input
            type="number"
            min={5}
            max={50}
            step={1}
            value={scalePercent}
            disabled={disabled}
            onChange={(e) => {
              const next = Number(e.target.value);
              setScalePercent(Number.isFinite(next) ? Math.min(50, Math.max(5, Math.round(next))) : 22);
            }}
            className="min-h-[44px] w-24 rounded-xl border border-border bg-card px-3 text-sm text-text-main focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
          />
        </label>
        {canManage ? (
          <Button type="button" variant="secondary" disabled={saving} onClick={() => void handleSave()}>
            {saving ? s.watermarkSaving : s.watermarkSave}
          </Button>
        ) : null}
      </div>
      <p className="mt-2 text-xs text-text-muted">{s.watermarkScaleHelper}</p>
      {status ? (
        <p role="status" className={`mt-3 text-sm ${status.tone === "success" ? "text-success" : "text-danger"}`}>
          {status.text}
        </p>
      ) : null}
    </section>
  );
}
