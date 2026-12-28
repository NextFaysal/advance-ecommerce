"use client";

/**
 * Sessions & devices (CRM W7): own active CustomerSession rows with
 * revoke-others. Data from GET /api/v1/public/account/sessions
 * (cookie-session only server-side); the current session is flagged
 * by the server and is never revoked by this action.
 */
import { useEffect, useState } from "react";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "./strings";

interface SessionView {
  id: string;
  deviceName: string | null;
  userAgent: string | null;
  ip: string | null;
  lastUsedAt: string;
  current: boolean;
}

export default function SessionsSection() {
  const { locale } = useLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const [sessions, setSessions] = useState<SessionView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/v1/public/account/sessions")
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json().catch(() => null)) as {
          data?: { sessions?: SessionView[] };
        } | null;
        if (!cancelled && json?.data?.sessions) setSessions(json.data.sessions);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function revokeOthers() {
    if (busy) return;
    setBusy(true);
    setFeedback("");
    try {
      const res = await fetch("/api/v1/public/account/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke-others" }),
      });
      const json = (await res.json().catch(() => null)) as {
        data?: { revoked?: number; sessions?: SessionView[] };
      } | null;
      if (res.ok && json?.data) {
        if (json.data.sessions) setSessions(json.data.sessions);
        setFeedback(interpolate(s.sessionsRevoked, { count: json.data.revoked ?? 0 }));
      } else {
        setFeedback(s.sessionsFailed);
      }
    } catch {
      setFeedback(s.sessionsFailed);
    }
    setBusy(false);
  }

  const others = (sessions ?? []).filter((x) => !x.current).length;

  return (
    <section className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card" aria-label={s.sessionsTitle}>
      <h2 className="text-base font-bold text-text-main">{s.sessionsTitle}</h2>
      <p className="mt-1.5 text-sm leading-6 text-text-muted">{s.sessionsDesc}</p>
      {sessions === null ? null : sessions.length === 0 ? (
        <p className="mt-3 text-sm text-text-muted">{s.sessionsEmpty}</p>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {sessions.map((session) => (
            <li key={session.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2.5 text-sm">
              <span className="min-w-0 font-medium text-text-main">
                {session.deviceName ?? session.userAgent ?? "—"}
              </span>
              {session.current ? (
                <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-primary-strong">
                  {s.sessionCurrent}
                </span>
              ) : null}
              <span className="text-text-muted">
                {s.sessionLastUsed}: {session.lastUsedAt.slice(0, 10)}
                {session.ip ? ` · ${session.ip}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {others > 0 ? (
        <button
          type="button"
          onClick={() => void revokeOthers()}
          disabled={busy}
          className="mt-4 min-h-[44px] rounded-xl border border-border bg-surface px-4 py-2.5 text-sm font-semibold text-text-main transition hover:bg-surface-2 disabled:opacity-60"
        >
          {s.sessionsRevokeOthers}
        </button>
      ) : null}
      {feedback ? (
        <p role="status" className="mt-2 text-sm text-text-muted">{feedback}</p>
      ) : null}
    </section>
  );
}
