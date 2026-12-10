"use client";

/**
 * API টোকেন card for /account (customer API tokens — the bearer
 * auth seam in src/customer-auth/api-tokens.ts).
 *
 * Self-fetching like the downloads section: the list comes from GET
 * /api/v1/public/account/api-tokens (hash-free views — a stored
 * token can never be shown again), creating POSTs the same route,
 * revoking POSTs …/api-tokens/[id]/revoke. All three are
 * cookie-session only on the server, which is what this page's
 * browser session provides.
 *
 * The plaintext token appears EXACTLY ONCE — in the amber box right
 * after creation — and is dropped from component state the moment
 * the customer dismisses it ("সংরক্ষণ করেছি"). A reload can never
 * show it again; the copy says so before the customer creates one.
 *
 * Unlike the downloads section this card ALWAYS renders, even with
 * zero tokens: it is an action surface (creating the first token is
 * the whole point), not a record list.
 */
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { formatDisplayDate } from "@/lib/format-date";
import { useLocale } from "@/i18n/LocaleProvider";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "./strings";

interface ApiTokenView {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: "active" | "revoked";
}

export default function ApiTokensSection() {
  const { locale } = useLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const [tokens, setTokens] = useState<ApiTokenView[] | null>(null);
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/public/account/api-tokens");
      const json = (await res.json()) as { data?: { tokens: ApiTokenView[] } };
      setTokens(json.data?.tokens ?? []);
    } catch {
      setTokens([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const activeCount = tokens?.filter((t) => t.status === "active").length ?? 0;

  async function create() {
    const trimmed = label.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setError(null);
    setFlash(null);
    try {
      const res = await fetch("/api/v1/public/account/api-tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: trimmed }),
      });
      const json = (await res.json()) as {
        data?: { token?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.data?.token) {
        setError(json.error?.message ?? s.apiTokenCreateFailed);
        return;
      }
      setFreshToken(json.data.token);
      setCopied(false);
      setLabel("");
      await load();
    } catch {
      setError(s.apiTokenCreateFailedConn);
    } finally {
      setCreating(false);
    }
  }

  async function copyFreshToken() {
    if (freshToken === null) return;
    try {
      await navigator.clipboard.writeText(freshToken);
      setCopied(true);
    } catch {
      // Clipboard can be unavailable (permissions / insecure context):
      // the token stays visible for manual copy — no fake success.
    }
  }

  async function revoke(id: string) {
    setRevokingId(id);
    setError(null);
    setFlash(null);
    try {
      const res = await fetch(`/api/v1/public/account/api-tokens/${id}/revoke`, {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setError(json.error?.message ?? s.apiTokenRevokeFailed);
        return;
      }
      setFlash(s.apiTokenRevokedFlash);
      setConfirmRevokeId(null);
      await load();
    } catch {
      setError(s.apiTokenRevokeFailedConn);
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <section
      className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-card"
      aria-label={s.apiTokensTitle}
    >
      <h2 className="flex items-center gap-2.5 text-base font-bold text-text-main">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white"
        >
          <Icon name="shield" size={18} />
        </span>
        {s.apiTokensTitle}
      </h2>
      <p className="mt-1.5 text-sm leading-6 text-text-muted">
        {s.apiTokensDesc}
      </p>

      {flash !== null ? (
        <p className="mt-3 rounded-lg bg-brand-50 px-3.5 py-2.5 text-sm leading-6 text-brand-700">
          {flash}
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" className="mt-3 rounded-lg bg-danger-soft px-3.5 py-2.5 text-sm leading-6 text-danger">
          {error}
        </p>
      ) : null}

      {freshToken !== null ? (
        <div className="mt-4 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3.5">
          <p className="text-sm font-semibold text-warning-solid">
            {s.apiTokenFreshHeading}
          </p>
          <p className="mt-1 text-xs leading-5 text-warning-solid">
            {s.apiTokenFreshNote}
          </p>
          <p className="mt-2.5 break-all rounded-lg bg-white/70 px-3 py-2 font-mono text-sm text-text-main">
            {freshToken}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void copyFreshToken()}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
            >
              {copied ? s.apiTokenCopied : s.apiTokenCopy}
            </button>
            <button
              type="button"
              onClick={() => {
                setFreshToken(null);
                setCopied(false);
              }}
              className="rounded-lg border border-warning/40 bg-card/60 px-4 py-2 text-sm font-semibold text-warning-solid hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
            >
              {s.apiTokenSaved}
            </button>
          </div>
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-end gap-2">
        <label className="min-w-52 flex-1">
          <span className="text-xs font-medium text-text-muted">
            {s.apiTokenLabelField}
          </span>
          <input
            type="text"
            maxLength={60}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={s.apiTokenLabelPlaceholder}
            className="mt-1 w-full rounded-md border border-border bg-card px-2.5 py-2 text-sm text-text-main"
          />
        </label>
        <button
          type="button"
          disabled={creating || label.trim() === ""}
          onClick={() => void create()}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        >
          {creating ? s.apiTokenCreating : s.apiTokenCreate}
        </button>
      </div>
      <p className="mt-1.5 text-xs leading-5 text-text-subtle">
        {interpolate(s.apiTokenMaxNote, { count: activeCount })}
      </p>

      {tokens === null ? (
        <p className="mt-4 text-sm text-text-muted">{s.apiTokensLoading}</p>
      ) : tokens.length === 0 ? (
        <p className="mt-4 text-sm leading-6 text-text-muted">
          {s.apiTokensNone}
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {tokens.map((t) => (
            <li key={t.id} className="rounded-xl border border-border px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-text-main">{t.label}</p>
                  <p className="mt-1 text-xs leading-5 text-text-muted">
                    {interpolate(s.apiTokenCreated, { date: formatDisplayDate(t.createdAt, locale) })} ·{" "}
                    {t.lastUsedAt
                      ? interpolate(s.apiTokenLastUsed, { date: formatDisplayDate(t.lastUsedAt, locale) })
                      : s.apiTokenNeverUsed}
                    {t.revokedAt
                      ? ` · ${interpolate(s.apiTokenRevokedAt, { date: formatDisplayDate(t.revokedAt, locale) })}`
                      : ""}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${
                    t.status === "active"
                      ? "bg-success-soft text-success-solid"
                      : "bg-danger-soft text-danger"
                  }`}
                >
                  {t.status === "active" ? s.apiTokenActive : s.apiTokenRevoked}
                </span>
              </div>
              {t.status === "active" ? (
                <div className="mt-2.5">
                  {confirmRevokeId === t.id ? (
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-text-main">
                        {s.apiTokenRevokeConfirm}
                      </span>
                      <button
                        type="button"
                        disabled={revokingId === t.id}
                        onClick={() => void revoke(t.id)}
                        className="rounded-lg bg-danger px-3 py-1.5 text-sm font-semibold text-white hover:brightness-95 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/60"
                      >
                        {revokingId === t.id ? s.apiTokenRevoking : s.apiTokenRevokeYes}
                      </button>
                      <button
                        type="button"
                        disabled={revokingId === t.id}
                        onClick={() => setConfirmRevokeId(null)}
                        className="rounded-lg border border-border px-3 py-1.5 text-sm font-semibold text-text-main hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
                      >
                        {s.apiTokenGoBack}
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRevokeId(t.id)}
                      className="rounded-lg border border-border px-3 py-1.5 text-sm font-semibold text-danger hover:bg-danger-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
                    >
                      {s.apiTokenRevoke}
                    </button>
                  )}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
