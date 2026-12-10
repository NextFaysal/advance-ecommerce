"use client";

// Web Push (VAPID) settings card — Settings > Notifications.
// Built in wave 3A (2026-10-31): until now the VAPID keys existed
// ONLY as server env (WEB_PUSH_VAPID_*), so push could never be
// configured from the admin UI — the same trap the email wave fixed
// for Resend. This card edits exactly the keys
// src/platform/push-server.ts resolveVapidConfig() reads at send
// time (Settings-first, env fallback, per field):
//   notification.web_push.public_key  (plain — served to browsers)
//   notification.web_push.private_key (SECRET — write-only here)
//   notification.web_push.subject     (plain)
// The private key never reaches this page's props: the server sends
// a PRESENCE boolean only, and a blank input keeps the stored value.
// The public key is not a secret (GET /api/v1/public/push/config
// serves it to every visitor), so it is shown and edited as text.
// Saves go through the standard Settings API (reason required,
// audited), only-changed-keys — the same mechanics as
// EmailSettingsCard on this page. Configured state shown in the
// badge counts Settings OR env (the resolver's own verdict).
import { useState } from "react";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/i18n/LocaleProvider";
import { apiErrorText } from "../../../../src/admin/api-error";
import { interpolate, pick } from "@/i18n/locale";
import { SETTINGS_B_STRINGS } from "../strings-b";

export interface PushSettingsInitial {
  /** Settings-stored public key ("" when only env provides one). */
  publicKey: string;
  /** True when a private key exists in Settings OR env. */
  privateKeyPresent: boolean;
  /** True when a public key exists in Settings OR env. */
  publicKeyPresent: boolean;
  subject: string;
  /** Resolver verdict (Settings-first/env-fallback): both keys exist. */
  configured: boolean;
}

interface PushSettingsCardProps {
  initial: PushSettingsInitial;
  dbReady: boolean;
}

export function PushSettingsCard({ initial, dbReady }: PushSettingsCardProps) {
  const { locale } = useLocale();
  const s = pick(locale, SETTINGS_B_STRINGS);
  const [publicKey, setPublicKey] = useState(initial.publicKey);
  const [privateKey, setPrivateKey] = useState("");
  const [subject, setSubject] = useState(initial.subject);
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState("");
  const [statusOk, setStatusOk] = useState(false);
  const [saving, setSaving] = useState(false);

  async function postSetting(key: string, value: string): Promise<string | null> {
    const res = await fetch("/api/v1/admin/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, value, reason: reason.trim() }),
    });
    if (res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    return apiErrorText(data.error, locale, interpolate(s.saveFailedStatus, { status: res.status }));
  }

  async function handleSave() {
    setStatus("");
    if (reason.trim() === "") {
      setStatusOk(false);
      setStatus(s.reasonRequired);
      return;
    }
    const writes: { key: string; value: string }[] = [];
    if (publicKey.trim() !== initial.publicKey) {
      writes.push({ key: "notification.web_push.public_key", value: publicKey.trim() });
    }
    if (privateKey.trim() !== "") {
      writes.push({ key: "notification.web_push.private_key", value: privateKey.trim() });
    }
    if (subject.trim() !== initial.subject) {
      writes.push({ key: "notification.web_push.subject", value: subject.trim() });
    }
    if (writes.length === 0) {
      setStatusOk(true);
      setStatus(s.noChanges);
      return;
    }
    setSaving(true);
    const savedKeys: string[] = [];
    try {
      for (const w of writes) {
        const failure = await postSetting(w.key, w.value);
        if (failure !== null) {
          setStatusOk(false);
          setStatus(
            savedKeys.length > 0
              ? interpolate(s.partialSave, { key: w.key, failure, count: savedKeys.length, keys: savedKeys.join(", ") })
              : interpolate(s.singleSaveFailed, { key: w.key, failure }),
          );
          return;
        }
        savedKeys.push(w.key);
      }
      setStatusOk(true);
      setStatus(interpolate(s.pushSavedMany, { count: savedKeys.length }));
      setPrivateKey("");
    } catch {
      setStatusOk(false);
      setStatus(s.networkUncertainSettings);
    } finally {
      setSaving(false);
    }
  }

  const inputClass =
    "mt-1 block min-h-[44px] w-full rounded-lg border border-border bg-card px-3 text-sm shadow-sm outline-none transition motion-fast focus:border-brand-500 focus:ring-[3px] focus:ring-brand-100";

  return (
    <section className="mt-6 overflow-hidden rounded-2xl border border-border/60 bg-card shadow-card">
      <div className="brand-gradient h-1.5 w-full" aria-hidden="true" />
      <div className="p-5">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="brand-gradient flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-md">
            <Icon name="bell" size={20} />
          </span>
          <h2 className="font-display text-base font-semibold text-text-main">{s.notifPushTitle}</h2>
          <span
            className={`ml-1 rounded-full px-2 py-0.5 text-xs font-medium ${
              initial.configured ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
            }`}
          >
            {initial.configured ? s.readyReal : s.notReady}
          </span>
        </div>

        <div className="mt-4 rounded-xl border border-border bg-surface-2 px-4 py-3.5 text-sm">
          <p className="leading-relaxed">{s.pushIntro}</p>
          {!dbReady && <span className="mt-1.5 block leading-relaxed text-rose-600">{s.smsDbWarning}</span>}
        </div>

        <div className="mt-6 grid gap-5 md:grid-cols-2">
          <label className="block">
            <span className="text-sm font-medium">
              {s.pushPublicKey}
              {initial.publicKeyPresent ? (
                <span className="ml-2 text-xs font-normal text-emerald-700">{s.secretSet}</span>
              ) : (
                <span className="ml-2 text-xs font-normal text-rose-600">{s.secretNotSet}</span>
              )}
            </span>
            <input
              type="text"
              value={publicKey}
              onChange={(e) => setPublicKey(e.target.value)}
              disabled={saving}
              autoComplete="off"
              className={inputClass}
            />
          </label>
          <label className="block">
            <span className="text-sm font-medium">
              {s.pushPrivateKey}
              {initial.privateKeyPresent ? (
                <span className="ml-2 text-xs font-normal text-emerald-700">{s.secretSet}</span>
              ) : (
                <span className="ml-2 text-xs font-normal text-rose-600">{s.secretNotSet}</span>
              )}
            </span>
            <input
              type="password"
              value={privateKey}
              onChange={(e) => setPrivateKey(e.target.value)}
              disabled={saving}
              autoComplete="off"
              placeholder="••••••••"
              className={inputClass}
            />
            <span className="mt-1 block text-xs leading-relaxed text-text-muted">{s.secretNeverShown}</span>
          </label>
          <label className="block">
            <span className="text-sm font-medium">{s.pushSubject}</span>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              disabled={saving}
              placeholder={s.pushSubjectPlaceholder}
              className={inputClass}
            />
          </label>
        </div>

        <div className="mt-6 flex flex-wrap items-end gap-3">
          <label className="block grow basis-56">
            <span className="text-sm font-medium">{s.reasonRequiredShort}</span>
            <input
              type="text"
              placeholder={s.pushReasonPlaceholder}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={saving}
              className="mt-1 block min-h-[44px] w-full max-w-md rounded-lg border border-border bg-card px-3 text-sm shadow-sm outline-none transition motion-fast focus:border-brand-500 focus:ring-[3px] focus:ring-brand-100"
            />
          </label>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            aria-busy={saving || undefined}
            className="brand-gradient inline-flex min-h-[44px] items-center gap-2 rounded-md px-5 text-sm font-semibold text-white shadow-md transition motion-fast hover:shadow-lift hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? <Icon name="spinner" size={16} className="motion-safe:animate-spin" /> : null}
            {saving ? s.saving : s.saveSettings}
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
