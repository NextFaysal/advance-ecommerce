"use client";

import { useState } from "react";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { RESELLERS_STRINGS } from "./strings";
import { Button } from "@/components/ui/button";
import { apiErrorText } from "@/admin/api-error";

// Danger zone: revoke ALL reseller portal sessions (doc 23 wave 54-7
// follow-up UI). POSTs to /api/v1/admin/resellers/revoke-sessions
// (resellers.manage + module.reseller gate server-side), which bumps
// the reseller portal's token version — every outstanding portal
// session dies at its next request and resellers log in again.
// A reason is required by the API (the action is audited as
// resellers.sessions.revoke_all). The response reports the version
// bump only — stateless tokens have no live session list, so no
// session count is shown or invented. Errors (including a 403 for
// staff without resellers.manage) surface verbatim from the API.
// Responsive Wave R2: design-system styling, matching the rebuilt page.
export function RevokeResellerSessions() {
  const { locale } = useLocale();
  const s = pick(locale, RESELLERS_STRINGS);
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ previousVersion: number; currentVersion: number } | null>(null);

  async function onRevoke() {
    setBusy(true);
    setError("");
    setDone(null);
    try {
      const res = await fetch("/api/v1/admin/resellers/revoke-sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const body = (await res.json().catch(() => null)) as
        | {
            data?: { previousVersion: number; currentVersion: number };
            error?: { code: string; message: string };
          }
        | null;
      if (res.ok && body?.data) {
        setDone({
          previousVersion: body.data.previousVersion,
          currentVersion: body.data.currentVersion,
        });
        setReason("");
        setConfirming(false);
      } else {
        setError(
          apiErrorText(body?.error, locale, interpolate(s.revokeFailed, { status: res.status })),
        );
      }
    } catch {
      setError(s.networkError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-danger/40 bg-danger-soft/40 p-5 shadow-xs">
      <h2 className="font-display text-base font-semibold text-danger">{s.dangerTitle}</h2>
      <p className="mt-1 text-small text-text-muted">{s.dangerDesc}</p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="min-w-[240px] flex-1 text-small font-semibold text-text-main">
          {s.reasonLabel}
          <input
            className="mt-1 block h-11 w-full rounded-xl border border-border bg-card px-3 text-sm shadow-xs outline-none transition focus:border-brand-500"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={s.reasonPlaceholder}
            maxLength={500}
          />
        </label>
        {!confirming ? (
          <Button
            type="button"
            variant="destructive"
            disabled={reason.trim().length === 0}
            onClick={() => setConfirming(true)}
          >
            {s.revokeBtn}
          </Button>
        ) : (
          <>
            <span className="text-small font-semibold text-danger">
              {s.confirmQ}
            </span>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={onRevoke}
            >
              {busy ? s.revoking : s.yesRevoke}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              {s.goBack}
            </Button>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-small text-danger">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="mt-3 rounded-xl bg-success-soft px-3 py-2 text-small text-success-solid">
          {interpolate(s.doneMsg, { prev: done.previousVersion, curr: done.currentVersion })}
        </p>
      )}
    </section>
  );
}
