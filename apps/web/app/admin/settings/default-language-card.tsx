"use client";

/**
 * Default Language card — Settings index (doc 30).
 *
 * `general.locale` is the STORE-WIDE default language: every visitor who
 * has not chosen their own language sees the whole store (storefront +
 * admin) in this language. It saves through the standard Settings API
 * (POST /api/v1/admin/settings { key, value, reason }) so the change is
 * audited with a required reason, exactly like the Store Name card.
 * A visitor's own language choice (header switcher, stored in the
 * `ae-locale` cookie) always overrides this default for that visitor.
 */
import { useState } from "react";
import { Icon } from "@/components/ui/icon";
import { LOCALES, LOCALE_SELF_NAMES, interpolate, pick, type Locale } from "@/i18n/locale";
import { useLocale } from "@/i18n/LocaleProvider";
import { SETTINGS_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

const LOCALE_KEY = "general.locale";

interface DefaultLanguageCardProps {
  /** Effective default right now (DB value over the built-in "bn"). */
  initial: Locale;
  dbReady: boolean;
}

export function DefaultLanguageCard({ initial, dbReady }: DefaultLanguageCardProps) {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_STRINGS);
  const [value, setValue] = useState<Locale>(initial);
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState("");
  const [statusOk, setStatusOk] = useState(false);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    setStatus("");
    if (reason.trim() === "") {
      setStatusOk(false);
      setStatus(s.reasonRequired);
      return;
    }
    if (value === initial) {
      setStatusOk(true);
      setStatus(s.defLangNoChange);
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/v1/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: LOCALE_KEY, value, reason: reason.trim() }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        setStatusOk(false);
        setStatus(
          interpolate(s.defLangSaveFailed, {
            key: LOCALE_KEY,
            msg: apiErrorText(data.error, locale, interpolate(s.saveFailedStatus, { status: res.status })),
          }),
        );
        return;
      }
      setStatusOk(true);
      setStatus(pick(value, SETTINGS_STRINGS).defLangSaved);
    } catch {
      setStatusOk(false);
      setStatus(s.defLangNetwork);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-card">
      <div className="bg-primary-strong h-1.5 w-full" aria-hidden="true" />
      <div className="p-5">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="bg-brand-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-brand-ink shadow-md">
            <Icon name="globe" size={20} />
          </span>
          <h2 className="font-display text-base font-semibold text-text-main">{s.defLangTitle}</h2>
        </div>

        <p className="mt-3 text-sm leading-relaxed text-text-muted">
          {interpolate(s.defLangBody, { key: LOCALE_KEY })}
          {!dbReady && (
            <span className="mt-1.5 block text-rose-600">
              {s.defLangDbWarning}
            </span>
          )}
        </p>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <fieldset className="block grow basis-64">
            <legend className="text-sm font-medium">{s.defLangLegend}</legend>
            <div className="mt-1 inline-flex items-center rounded-full border border-border bg-card p-0.5 shadow-sm">
              {LOCALES.map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setValue(option)}
                  aria-pressed={option === value}
                  disabled={saving}
                  className={`min-h-[36px] rounded-full px-4 text-sm font-medium transition motion-fast ${
                    option === value ? "bg-primary-strong text-white shadow" : "text-text-muted hover:text-text-main"
                  }`}
                >
                  {LOCALE_SELF_NAMES[option]}
                </button>
              ))}
            </div>
          </fieldset>
          <label className="block grow basis-56">
            <span className="text-sm font-medium">{s.reasonLabel}</span>
            <input
              type="text"
              placeholder={s.defLangReasonPlaceholder}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={saving}
              className="mt-1 block min-h-[44px] w-full max-w-md rounded-lg border border-border bg-card px-3 text-sm shadow-sm outline-none transition motion-fast focus:border-ring focus:ring-[3px] focus:ring-ring/30"
            />
          </label>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="brand-gradient inline-flex min-h-[44px] items-center rounded-md px-5 text-sm font-semibold text-white shadow-md transition motion-fast hover:shadow-lift hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? s.defLangSaving : s.defLangSave}
          </button>
        </div>

        {status && (
          <div
            role="status"
            className={`anim-pop-in mt-4 flex items-start gap-3 rounded-lg border px-4 py-3.5 text-sm ${
              statusOk ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-800"
            }`}
          >
            <span
              aria-hidden="true"
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                statusOk ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"
              }`}
            >
              <Icon name={statusOk ? "check" : "alert"} size={16} />
            </span>
            <p className="leading-relaxed">{status}</p>
          </div>
        )}
      </div>
    </section>
  );
}

// NOTE: no non-component exports from this client module — the settings
// page (a server component) used to import a parseDefaultLocale helper
// from here and call it during server render, which throws
// "x is not a function" (client-module exports are component references,
// not callable functions, on the server). The page now resolves the
// locale itself with isLocale() from "@/i18n/locale".
