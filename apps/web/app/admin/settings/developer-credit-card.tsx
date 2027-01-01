"use client";

/**
 * Developer Credit card — Settings index (owner request 2027-01-01).
 *
 * `general.show_developer_credit` (default ON) controls the footer
 * bottom-bar credit "Design & Development: Faysal Molla" ->
 * /developers. DEVELOPER-ONLY (owner 2027-01-01): the settings
 * page renders this card only for holders of the developer-only
 * feature_flags.activate permission, and the settings API rejects
 * writes from anyone else — Admin/Owner get no off option. Saves through
 * the standard Settings API (POST /api/v1/admin/settings
 * { key, value, reason }) so the change is audited with a required
 * reason, exactly like the Default Language card. The settings
 * save flushes the storefront cache (wave I1), so the footer
 * updates on the next load.
 */
import { useState } from "react";
import { interpolate, pick } from "@/i18n/locale";
import { useLocale } from "@/i18n/LocaleProvider";
import { SETTINGS_STRINGS } from "./strings";
import { apiErrorText } from "@/admin/api-error";

const CREDIT_KEY = "general.show_developer_credit";

interface DeveloperCreditCardProps {
  /** Effective value right now (DB over the built-in default ON). */
  initial: boolean;
  dbReady: boolean;
}

export function DeveloperCreditCard({ initial, dbReady }: DeveloperCreditCardProps) {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_STRINGS);
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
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
    if (value === saved) {
      setStatusOk(true);
      setStatus(s.devCreditNoChange);
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/v1/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: CREDIT_KEY, value: String(value), reason: reason.trim() }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        setStatusOk(false);
        setStatus(
          interpolate(s.devCreditSaveFailed, {
            key: CREDIT_KEY,
            msg: apiErrorText(data.error, locale, interpolate(s.saveFailedStatus, { status: res.status })),
          }),
        );
        return;
      }
      setSaved(value);
      setStatusOk(true);
      setStatus(value ? s.devCreditSavedOn : s.devCreditSavedOff);
    } catch {
      setStatusOk(false);
      setStatus(s.devCreditNetwork);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-border/60 bg-card shadow-card">
      <div className="bg-primary-strong h-1.5 w-full" aria-hidden="true" />
      <div className="p-5">
        <h2 className="text-base font-semibold text-text-main">{s.devCreditTitle}</h2>
        <p className="mt-1 text-sm text-text-muted">
          {interpolate(s.devCreditBody, { key: CREDIT_KEY })}
        </p>
        {!dbReady ? <p className="mt-2 text-sm text-warning-solid">{s.dbWarningShort}</p> : null}
        <label className="mt-4 flex min-h-[44px] cursor-pointer items-center gap-3 text-sm font-medium text-text-main">
          <input
            type="checkbox"
            checked={value}
            onChange={(e) => setValue(e.target.checked)}
            className="h-5 w-5 accent-primary"
          />
          {s.devCreditShow}
        </label>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={s.devCreditReasonPlaceholder}
            aria-label={s.reasonLabel}
            className="min-h-[44px] flex-1 rounded-lg border border-border bg-background px-3 text-sm text-text-main"
          />
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="min-h-[44px] rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          >
            {saving ? s.devCreditSaving : s.devCreditSave}
          </button>
        </div>
        {status ? (
          <p className={`mt-2 text-sm ${statusOk ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400"}`} role="status">
            {status}
          </p>
        ) : null}
      </div>
    </section>
  );
}
