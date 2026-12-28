"use client";

// Admin > Settings > SEO — editable card (SEO wave, 2026-12-06).
// Saves the four seo.* keys through POST /api/v1/admin/settings
// (settings.edit enforced server-side; reason required for the
// settings.update audit row — a default reason is used when the
// field is left empty, same convention as the store-name card).

import { useState } from "react";
import { Icon } from "@/components/ui/icon";
import { MediaFieldButton } from "@/media/MediaFieldButton";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { SETTINGS_STRINGS } from "../strings";

interface SeoFormProps {
  initialDescBn: string;
  initialDescEn: string;
  initialOgImage: string;
  initialGsc: string;
  dbReady: boolean;
}

export function SeoForm({ initialDescBn, initialDescEn, initialOgImage, initialGsc, dbReady }: SeoFormProps) {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_STRINGS);
  const isBn = locale === "bn";

  const [descBn, setDescBn] = useState(initialDescBn);
  const [descEn, setDescEn] = useState(initialDescEn);
  const [ogImage, setOgImage] = useState(initialOgImage);
  const [gsc, setGsc] = useState(initialGsc);
  const [saved, setSaved] = useState({ descBn: initialDescBn, descEn: initialDescEn, ogImage: initialOgImage, gsc: initialGsc });
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState("");
  const [statusOk, setStatusOk] = useState(false);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    setStatus("");
    const fields = [
      { key: "seo.default_description_bn", value: descBn.trim(), old: saved.descBn },
      { key: "seo.default_description_en", value: descEn.trim(), old: saved.descEn },
      { key: "seo.default_og_image", value: ogImage.trim(), old: saved.ogImage },
      { key: "seo.gsc_verification", value: gsc.trim(), old: saved.gsc },
    ];
    const changed = fields.filter((f) => f.value !== f.old);
    if (changed.length === 0) {
      setStatusOk(true);
      setStatus(isBn ? "কোনো পরিবর্তন করা হয়নি।" : "No changes were made.");
      return;
    }
    setSaving(true);
    try {
      const auditReason = reason.trim() || (isBn ? "SEO সেটিংস আপডেট" : "SEO settings update");
      const results = await Promise.all(
        changed.map(async (field) => {
          const res = await fetch("/api/v1/admin/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: field.key, value: field.value, reason: auditReason }),
          });
          return { field, ok: res.ok, status: res.status };
        }),
      );
      const failed = results.filter((r) => !r.ok);
      if (failed.length > 0) {
        setStatusOk(false);
        setStatus(`${s.saveFailedStatus.replace("{status}", String(failed[0]!.status))}`);
      } else {
        setSaved({ descBn: descBn.trim(), descEn: descEn.trim(), ogImage: ogImage.trim(), gsc: gsc.trim() });
        setStatusOk(true);
        setStatus(s.seoSaved);
      }
    } catch {
      setStatusOk(false);
      setStatus(s.networkNothingSaved);
    } finally {
      setSaving(false);
    }
  }

  const inputCls =
    "mt-1.5 w-full rounded-md border border-border bg-card px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30";
  const labelCls = "block text-sm font-medium text-text-main";

  return (
    <section className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-card">
      <div className="bg-primary-strong h-1.5 w-full" aria-hidden="true" />
      <div className="p-5 sm:p-6">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="bg-brand-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-brand-ink shadow-md">
            <Icon name="search" size={20} />
          </span>
          <h2 className="font-display text-base font-semibold text-text-main">{s.cardSeoTitle}</h2>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-text-muted">{s.seoPageDesc}</p>
        {!dbReady && <p className="mt-2 text-sm text-danger-ink">{s.snDbWarning}</p>}
        <div className="mt-4 grid gap-4">
          <label className={labelCls}>
            {s.seoFLDescBn}
            <textarea value={descBn} onChange={(e) => setDescBn(e.target.value)} rows={2} maxLength={320} className={inputCls} />
            <span className="mt-1 block text-xs font-normal text-text-subtle">{descBn.length} / ~160</span>
          </label>
          <label className={labelCls}>
            {s.seoFLDescEn}
            <textarea value={descEn} onChange={(e) => setDescEn(e.target.value)} rows={2} maxLength={320} className={inputCls} />
            <span className="mt-1 block text-xs font-normal text-text-subtle">{descEn.length} / ~160</span>
          </label>
          <label className={labelCls}>
            {s.seoFLOgImage}
            <input value={ogImage} onChange={(e) => setOgImage(e.target.value)} className={inputCls} placeholder="https://…" />
          </label>
          <div className="-mt-2">
            <MediaFieldButton onSelect={setOgImage} />
          </div>
          <label className={labelCls}>
            {s.seoFLGsc}
            <input value={gsc} onChange={(e) => setGsc(e.target.value)} className={inputCls} placeholder={s.seoFLGscPh} />
          </label>
          <label className={labelCls}>
            {s.reasonLabel}
            <input value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} />
          </label>
        </div>
        {status && (
          <p role="status" className={`mt-3 text-sm ${statusOk ? "text-success-ink" : "text-danger-ink"}`}>
            {status}
          </p>
        )}
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="mt-4 inline-flex min-h-[44px] items-center rounded-md bg-primary-strong px-5 text-sm font-semibold text-white shadow-sm transition duration-fast ease-smooth hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? (isBn ? "সংরক্ষণ হচ্ছে..." : "Saving...") : s.seoSaveBtn}
        </button>
      </div>
    </section>
  );
}
